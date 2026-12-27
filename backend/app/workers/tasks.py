"""Background jobs. All are idempotent and safe with multiple workers:
row locks use SKIP LOCKED, transitions re-check state, notifications are deduplicated
by a unique (user_id, dedupe_key) constraint."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.core.db import SessionLocal
from app.infrastructure.redis_client import safe
from app.models import ACTIVE_TOKEN_STATES, Department, Organization, Queue, Service, Token, TokenEvent
from app.services import queue_engine, queue_index
from app.services.arrival import calculate_arrival
from app.services.notifications import notify
from app.services.queue_read import estimate_for, local_service_date, people_ahead
from app.workers.celery_app import celery_app

log = logging.getLogger("queueless.worker")


@celery_app.task
def enforce_no_show(token_id: str) -> str:
    with SessionLocal() as db:
        t = queue_engine.mark_no_show(db, None, uuid.UUID(token_id))
        return t.status if t else "skipped"


@celery_app.task
def sweep_no_shows() -> int:
    """Fallback for lost countdown tasks (e.g. broker restart)."""
    count = 0
    with SessionLocal() as db:
        ids = db.scalars(select(Token.id).where(Token.status == "CALLED")).all()
    for tid in ids:
        with SessionLocal() as db:
            if queue_engine.mark_no_show(db, None, tid):
                count += 1
    return count


@celery_app.task
def expire_stale_tokens() -> int:
    """Active tokens from a previous organization-local service day become EXPIRED."""
    expired = 0
    with SessionLocal() as db:
        rows = db.execute(
            select(Token, Organization.timezone)
            .join(Queue, Queue.id == Token.queue_id).join(Service, Service.id == Queue.service_id)
            .join(Department, Department.id == Service.department_id)
            .join(Organization, Organization.id == Department.organization_id)
            .where(Token.status.in_(ACTIVE_TOKEN_STATES))
            .with_for_update(of=Token, skip_locked=True)
        ).all()
        for token, tz in rows:
            if token.service_date < local_service_date(tz) and token.status != "SERVING":
                prev = token.status
                token.status, token.expired_at = "EXPIRED", datetime.now(UTC)
                db.add(TokenEvent(token_id=token.id, previous_status=prev, new_status="EXPIRED", event_metadata={"auto": True}))
                notify(db, token.user_id, "TOKEN_EXPIRED", f"{token.token_number} expired",
                       "The service day ended before your token was served.", dedupe_key=f"expired:{token.id}")
                expired += 1
        db.commit()
    return expired


@celery_app.task
def reconcile_redis() -> int:
    """Rebuild every active queue's sorted set from PostgreSQL (source of truth)."""
    rebuilt = 0
    with SessionLocal() as db:
        pairs = db.execute(
            select(Queue.id, Organization.timezone).join(Service, Service.id == Queue.service_id)
            .join(Department, Department.id == Service.department_id)
            .join(Organization, Organization.id == Department.organization_id)
        ).all()
        for qid, tz in pairs:
            if queue_index.rebuild_queue(db, qid, local_service_date(tz)):
                rebuilt += 1
    return rebuilt


def arrival_plan_key(token_id) -> str:
    return f"arrival:{token_id}"


@celery_app.task
def arrival_reminders() -> int:
    """Turn-approaching and departure notifications.

    The client shares only its latest travel duration (minutes, no coordinates)
    via POST /tokens/{id}/arrival-plan; it is kept in Redis for 30 minutes.
    """
    sent = 0
    with SessionLocal() as db:
        rows = db.execute(
            select(Token, Queue).join(Queue, Queue.id == Token.queue_id).where(Token.status == "WAITING")
        ).all()
        for token, queue in rows:
            ahead = people_ahead(db, token)
            est = estimate_for(db, queue, ahead)
            if ahead <= 3 and est.minutes is not None:
                sent += notify(db, token.user_id, "TURN_APPROACHING", f"{token.token_number}: almost your turn",
                               f"{ahead} ahead of you · about {est.minutes} min.", link=f"/token/{token.id}",
                               dedupe_key=f"approach:{token.id}:{token.recall_count}")
            travel = safe(lambda r, t=token: r.get(arrival_plan_key(t.id)))
            if travel is None or est.minutes is None:
                continue
            res = calculate_arrival(datetime.now(UTC), est.minutes, float(travel), queue.check_in_buffer)
            copy = {
                "LEAVE_NOW": ("Leave now", "Leave now to keep your check-in buffer."),
                "AT_RISK": ("You may be late", "You may arrive after your recommended reporting time."),
                "LIKELY_LATE": ("Likely to miss your turn", "Consider requesting more time or contacting the desk."),
            }.get(res.status)
            if res.status == "ON_TRACK" and res.leave_by and res.leave_by - datetime.now(UTC) <= timedelta(minutes=10):
                copy = ("Departure in 10 minutes", f"Leave by {res.leave_by.strftime('%H:%M')} UTC to arrive on time.")
                res_key = "DEPART_SOON"
            else:
                res_key = res.status
            if copy:
                sent += notify(db, token.user_id, "ARRIVAL_" + res_key, f"{token.token_number}: {copy[0]}", copy[1],
                               link=f"/token/{token.id}", dedupe_key=f"arrival:{token.id}:{res_key}")
        db.commit()
    return sent
