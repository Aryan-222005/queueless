"""Write-side queue engine. Every operation is one PostgreSQL transaction.

Concurrency strategy (see docs/concurrency.md):
  * join      — `SELECT queues ... FOR UPDATE` serializes joins per queue, so the
                capacity check and sequence increment are race-free. Partial unique
                index `uq_active_token_per_user_queue` is the final duplicate guard.
  * call next — counter row `FOR UPDATE` (one call per counter at a time) +
                candidate token `FOR UPDATE SKIP LOCKED` (parallel counters never
                block on or double-claim the same token). Partial unique index
                `uq_counter_single_active` guarantees one active token per counter.
  * per-token — `SELECT tokens ... FOR UPDATE` before every transition; the
                `version` column additionally rejects stale ORM writes.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Forbidden, NotFound
from app.models import (
    ACTIVE_TOKEN_STATES,
    CounterAssignment,
    Department,
    IdempotencyRecord,
    LateRequest,
    Organization,
    Queue,
    Service,
    ServiceCounter,
    Token,
    TokenEvent,
    User,
)
from app.services import authz, queue_index
from app.services.events import after_commit, emit_queue_event, emit_user_event
from app.services.notifications import audit, notify
from app.services.queue_read import local_service_date
from app.services.state_machine import apply_transition

REQUEUE_OFFSET = 2  # a requeued token is placed behind the next 2 waiting tokens
MAX_RECALLS = 1


def _record(db: Session, token: Token, previous: str | None, actor: uuid.UUID | None, **meta) -> None:
    db.add(TokenEvent(token_id=token.id, previous_status=previous, new_status=token.status, performed_by=actor,
                      event_metadata=meta))


def _queue_context(db: Session, queue_id: uuid.UUID) -> tuple[Queue, Organization]:
    row = db.execute(
        select(Queue, Organization)
        .join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id)
        .join(Organization, Organization.id == Department.organization_id)
        .where(Queue.id == queue_id)
    ).first()
    if not row:
        raise NotFound("Queue not found.")
    return row[0], row[1]


def _lock_token(db: Session, token_id: uuid.UUID) -> Token:
    token = db.scalar(select(Token).where(Token.id == token_id).with_for_update())
    if not token:
        raise NotFound("Token not found.")
    return token


def _public(token: Token) -> dict:
    return {"token_id": str(token.id), "token_number": token.token_number, "status": token.status}


# ---------------------------------------------------------------- booking policy helpers
def get_booking_policy(queue: Queue) -> dict:
    """Read configurable booking policy from existing Queue.priority_configuration JSON (zero DB migration)."""
    cfg = queue.priority_configuration or {}
    raw = cfg.get("booking_policy") or {}
    raw_daily = raw.get("daily_limit")
    daily_limit = int(raw_daily) if raw_daily is not None else None
    raw_thresh = raw.get("reopen_threshold")
    if raw_thresh is not None:
        reopen_threshold = min(max(int(raw_thresh), 0), max(queue.maximum_capacity - 1, 0))
    else:
        reopen_threshold = max(queue.maximum_capacity - 1, 0)
    return {
        "daily_limit": daily_limit,
        "auto_reopen_enabled": bool(raw.get("auto_reopen_enabled", True)),
        "reopen_threshold": reopen_threshold,
        "booking_paused": bool(raw.get("booking_paused", False)),
        "booking_pause_reason": raw.get("booking_pause_reason"),
    }


def update_booking_policy(queue: Queue, **updates) -> dict:
    """Mutate a fresh copy of priority_configuration so SQLAlchemy persists JSON changes."""
    cfg = dict(queue.priority_configuration or {})
    policy = dict(get_booking_policy(queue))
    policy.update(updates)
    cfg["booking_policy"] = policy
    queue.priority_configuration = cfg
    return policy


def _counts_for_day(db: Session, queue_id: uuid.UUID, sd) -> tuple[int, int]:
    """Return (active_count, daily_issued_count) for the queue's local service date."""
    active = db.scalar(
        select(text("count(*)")).select_from(Token)
        .where(Token.queue_id == queue_id, Token.service_date == sd, Token.status.in_(ACTIVE_TOKEN_STATES))
    ) or 0
    issued = db.scalar(
        select(text("count(*)")).select_from(Token)
        .where(Token.queue_id == queue_id, Token.service_date == sd)
    ) or 0
    return int(active), int(issued)


def check_booking_allowed(db: Session, queue: Queue, sd) -> tuple[int, int, dict]:
    """Enforce queue status, manual pause, daily limit, and active capacity under lock."""
    policy = get_booking_policy(queue)
    if queue.status != "OPEN":
        raise Conflict(f"This queue is {queue.status.lower()} and not accepting new tokens.", code="queue_unavailable")
    if policy["booking_paused"] and policy["booking_pause_reason"] in ("manual_pause", "manual_close"):
        raise Conflict("New token bookings are currently paused by the desk.", code="booking_paused")
    active, issued = _counts_for_day(db, queue.id, sd)
    if policy["daily_limit"] is not None and issued >= policy["daily_limit"]:
        if not policy["booking_paused"] or policy["booking_pause_reason"] != "daily_limit":
            update_booking_policy(queue, booking_paused=True, booking_pause_reason="daily_limit")
        raise Conflict("Today's token limit has been reached. Bookings reopen tomorrow.", code="daily_limit_reached")
    if active >= queue.maximum_capacity:
        if not policy["booking_paused"] or policy["booking_pause_reason"] != "capacity_reached":
            update_booking_policy(queue, booking_paused=True, booking_pause_reason="capacity_reached")
        raise Conflict("This queue is full for now. New bookings will reopen automatically when space frees up.", code="queue_full")
    if policy["booking_paused"] and policy["booking_pause_reason"] == "capacity_reached":
        # Stay paused until active count drops to or below reopen_threshold
        if active > policy["reopen_threshold"]:
            raise Conflict("This queue is temporarily paused at capacity. Bookings reopen when active tokens drop.", code="queue_full")
    return active, issued, policy


def mark_capacity_after_issue(queue: Queue, active_after: int, issued_after: int, policy: dict) -> None:
    """Auto-pause new bookings (without stopping staff service) when hitting daily limit or active capacity."""
    if policy["daily_limit"] is not None and issued_after >= policy["daily_limit"]:
        update_booking_policy(queue, booking_paused=True, booking_pause_reason="daily_limit")
    elif active_after >= queue.maximum_capacity:
        update_booking_policy(queue, booking_paused=True, booking_pause_reason="capacity_reached")


def maybe_auto_reopen_queue(db: Session, queue: Queue, tz: str) -> bool:
    """Auto-reopen bookings only if paused by capacity_reached and threshold is met."""
    policy = get_booking_policy(queue)
    if not policy["booking_paused"] or policy["booking_pause_reason"] != "capacity_reached":
        return False
    if not policy["auto_reopen_enabled"] or queue.status != "OPEN":
        return False
    sd = local_service_date(tz)
    active, issued = _counts_for_day(db, queue.id, sd)
    if policy["daily_limit"] is not None and issued >= policy["daily_limit"]:
        update_booking_policy(queue, booking_paused=True, booking_pause_reason="daily_limit")
        return False
    if active <= policy["reopen_threshold"]:
        update_booking_policy(queue, booking_paused=False, booking_pause_reason=None)
        emit_queue_event(db, queue.id, "queue.reopened", {"booking_available": True, "active_tokens": active})
        return True
    return False


# ---------------------------------------------------------------- customer
def join_queue(db: Session, user: User, queue_id: uuid.UUID, idempotency_key: str | None) -> Token:
    if idempotency_key:
        rec = db.get(IdempotencyRecord, (user.id, idempotency_key))
        if rec and rec.resource_id:
            existing = db.get(Token, rec.resource_id)
            if existing:
                return existing

    queue = db.scalar(select(Queue).where(Queue.id == queue_id).with_for_update())
    if not queue:
        raise NotFound("Queue not found.")
    # Re-check after acquiring the queue lock in case a racing request with the same key just committed.
    if idempotency_key:
        rec = db.get(IdempotencyRecord, (user.id, idempotency_key))
        if rec and rec.resource_id:
            existing = db.get(Token, rec.resource_id)
            if existing:
                return existing
    _, org = _queue_context(db, queue_id)
    if org.status != "ACTIVE" or org.verification_status != "VERIFIED":
        raise Conflict("This organization is not yet verified to accept live bookings.", code="org_inactive")

    sd = local_service_date(org.timezone)
    existing = db.scalar(
        select(Token).where(Token.queue_id == queue.id, Token.user_id == user.id, Token.status.in_(ACTIVE_TOKEN_STATES))
    )
    if existing:
        raise Conflict("You already hold an active token in this queue.", code="already_in_queue",
                       details={"token_id": str(existing.id), "token_number": existing.token_number})

    active, issued, policy = check_booking_allowed(db, queue, sd)

    seq = db.execute(
        text(
            "INSERT INTO token_sequences (queue_id, service_date, last_value) VALUES (:q, :d, 1) "
            "ON CONFLICT (queue_id, service_date) DO UPDATE SET last_value = token_sequences.last_value + 1 "
            "RETURNING last_value"
        ),
        {"q": queue.id, "d": sd},
    ).scalar_one()

    now = datetime.now(UTC)
    token = Token(
        id=uuid.uuid4(), queue_id=queue.id, user_id=user.id, token_number=f"{queue.token_prefix}-{seq:03d}",
        sequence_number=seq, service_date=sd, status="WAITING", queue_position_key=now, created_at=now,
    )
    db.add(token)
    mark_capacity_after_issue(queue, active + 1, issued + 1, policy)
    _record(db, token, None, user.id, source="remote_join")
    if idempotency_key:
        db.add(IdempotencyRecord(user_id=user.id, key=idempotency_key, endpoint="join_queue", resource_id=token.id))
    notify(db, user.id, "TOKEN_CREATED", f"Token {token.token_number} confirmed",
           f"You joined {queue.name}. We'll keep your arrival plan updated.", link=f"/token/{token.id}",
           dedupe_key=f"created:{token.id}")
    emit_queue_event(db, queue.id, "token.joined", {"token_number": token.token_number})
    audit(db, user.id, org.id, "token.issued", "token", token.id, token_number=token.token_number, queue=queue.name)
    after_commit(db, lambda: queue_index.add(token))
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # Two racing requests with the same idempotency key, or a duplicate active token.
        if idempotency_key:
            rec = db.get(IdempotencyRecord, (user.id, idempotency_key))
            if rec and rec.resource_id and (t := db.get(Token, rec.resource_id)):
                return t
        raise Conflict("You already hold an active token in this queue.", code="already_in_queue") from exc
    return token


def cancel_token(db: Session, user: User, token_id: uuid.UUID) -> Token:
    token = _lock_token(db, token_id)
    if token.user_id != user.id:
        raise NotFound("Token not found.")
    if token.status == "CANCELLED":
        return token
    queue, org = _queue_context(db, token.queue_id)
    previous = apply_transition(token, "CANCELLED")
    _record(db, token, previous, user.id, by="customer")
    emit_queue_event(db, token.queue_id, "token.cancelled", _public(token))
    emit_user_event(db, user.id, "token.updated", _public(token))
    audit(db, user.id, org.id, "token.cancelled", "token", token.id, token_number=token.token_number)
    db.flush()
    maybe_auto_reopen_queue(db, queue, org.timezone)
    after_commit(db, lambda: queue_index.remove(token))
    db.commit()
    return token


def request_late(db: Session, user: User, token_id: uuid.UUID, minutes: int, message: str | None) -> LateRequest:
    token = _lock_token(db, token_id)
    if token.user_id != user.id:
        raise NotFound("Token not found.")
    if token.status not in ("WAITING", "CALLED"):
        raise Conflict("Running-late requests are only possible while waiting or called.", code="invalid_state")
    queue, org = _queue_context(db, token.queue_id)
    policy = {"allow_extension_requests": True, "max_extension_minutes": 15} | (org.late_policy or {})
    if not policy["allow_extension_requests"]:
        raise Conflict("This organization does not accept extension requests. Please contact the desk.",
                       code="late_requests_disabled")
    if minutes > policy["max_extension_minutes"]:
        raise Conflict(f"Maximum extension is {policy['max_extension_minutes']} minutes.", code="extension_too_long")
    req = LateRequest(token_id=token.id, requested_minutes=minutes, message=(message or None))
    db.add(req)
    emit_queue_event(db, token.queue_id, "late_request.created", {"token_number": token.token_number})
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("You already have a pending request for this token.", code="late_request_pending") from exc
    return req


# ---------------------------------------------------------------- staff
def call_next(db: Session, staff: User, counter_id: uuid.UUID) -> Token | None:
    authz.require_counter_operator(db, staff, counter_id)
    counter = db.scalar(select(ServiceCounter).where(ServiceCounter.id == counter_id).with_for_update())
    if counter.status != "OPEN":
        raise Conflict("Open the counter before calling customers.", code="counter_not_open")
    busy = db.scalar(
        select(Token.token_number).where(Token.assigned_counter_id == counter_id,
                                         Token.status.in_(("CALLED", "CHECKED_IN", "SERVING")))
    )
    if busy:
        raise Conflict(f"Finish {busy} before calling the next customer.", code="counter_busy")

    queue_ids = db.scalars(
        select(CounterAssignment.queue_id).where(CounterAssignment.counter_id == counter_id,
                                                 CounterAssignment.assignment_status == "ACTIVE").distinct()
    ).all()
    queues = db.scalars(select(Queue).where(Queue.id.in_(queue_ids), Queue.status == "OPEN")).all()
    if not queues:
        return None
    _, org = _queue_context(db, queues[0].id)
    sd = local_service_date(org.timezone)

    def candidate(qids, regular_only=False):
        stmt = select(Token).where(Token.queue_id.in_(qids), Token.status == "WAITING", Token.service_date == sd)
        if regular_only:
            stmt = stmt.where(Token.priority == 0)
        stmt = stmt.order_by(Token.priority.desc(), Token.queue_position_key, Token.id)
        return db.scalar(stmt.limit(1).with_for_update(skip_locked=True))

    token = candidate([q.id for q in queues])
    if token is None:
        return None
    queue = next(q for q in queues if q.id == token.queue_id)
    # Anti-starvation: after N consecutive priority calls, serve the oldest regular token.
    max_consecutive = int((queue.priority_configuration or {}).get("max_consecutive", 2))
    if token.priority > 0 and queue.consecutive_priority_calls >= max_consecutive:
        regular = candidate([queue.id], regular_only=True)
        if regular is not None:
            token = regular
    queue.consecutive_priority_calls = queue.consecutive_priority_calls + 1 if token.priority > 0 else 0

    previous = apply_transition(token, "CALLED")
    token.assigned_counter_id = counter.id
    _record(db, token, previous, staff.id, counter=counter.counter_name)
    if token.user_id:
        notify(db, token.user_id, "TOKEN_CALLED", f"{token.token_number}: it's your turn",
               f"Please proceed to {counter.counter_name}. Grace period: {queue.no_show_grace_period + token.grace_extension_minutes} min.",
               link=f"/token/{token.id}", dedupe_key=f"called:{token.id}:{int(token.called_at.timestamp())}")
    emit_queue_event(db, queue.id, "token.called", _public(token) | {"counter": counter.counter_name})
    if token.user_id:
        emit_user_event(db, token.user_id, "token.updated", _public(token))
    audit(db, staff.id, org.id, "token.called", "token", token.id, token_number=token.token_number, counter=counter.counter_name)
    after_commit(db, lambda: queue_index.remove(token))
    grace_s = (queue.no_show_grace_period + token.grace_extension_minutes) * 60

    def _schedule():
        from app.workers.tasks import enforce_no_show

        try:
            enforce_no_show.apply_async(args=[str(token.id)], countdown=grace_s + 2)
        except Exception:  # broker down: the beat sweep still enforces grace periods
            pass

    after_commit(db, _schedule)
    db.commit()
    return token


def _staff_token(db: Session, staff: User, token_id: uuid.UUID) -> tuple[Token, Queue, Organization]:
    token = _lock_token(db, token_id)
    authz.require_queue_operator(db, staff, token.queue_id)
    queue, org = _queue_context(db, token.queue_id)
    return token, queue, org


def staff_transition(db: Session, staff: User, token_id: uuid.UUID, target: str) -> Token:
    """check-in / start / complete. Repeating the same action is idempotent (no error, no duplicate event)."""
    token, queue, org = _staff_token(db, staff, token_id)
    if token.status == target:
        return token
    previous = apply_transition(token, target, requires_check_in=queue.requires_check_in)
    _record(db, token, previous, staff.id)
    kind = {"CHECKED_IN": "token.checked_in", "SERVING": "token.serving", "COMPLETED": "token.completed"}[target]
    if target == "COMPLETED":
        if token.user_id:
            notify(db, token.user_id, "SERVICE_COMPLETED", f"{token.token_number} completed",
                   "Thanks for using QueueLess.", link="/history", dedupe_key=f"completed:{token.id}")
    audit(db, staff.id, org.id, kind, "token", token.id, token_number=token.token_number)
    emit_queue_event(db, queue.id, kind, _public(token))
    if token.user_id:
        emit_user_event(db, token.user_id, "token.updated", _public(token))
    if target == "COMPLETED":
        db.flush()
        maybe_auto_reopen_queue(db, queue, org.timezone)
    db.commit()
    return token


def mark_no_show(db: Session, actor: User | None, token_id: uuid.UUID, *, enforce_grace: bool = True) -> Token | None:
    if actor is not None:
        token, queue, org = _staff_token(db, actor, token_id)
    else:
        token = db.scalar(select(Token).where(Token.id == token_id).with_for_update(skip_locked=True))
        if token is None:
            return None
        queue, org = _queue_context(db, token.queue_id)
    if token.status != "CALLED":
        if actor is None:
            db.rollback()
            return None
        apply_transition(token, "NO_SHOW")  # raises invalid_transition
    deadline = token.called_at + timedelta(minutes=queue.no_show_grace_period + token.grace_extension_minutes)
    if enforce_grace and datetime.now(UTC) < deadline:
        if actor is None:
            db.rollback()
            return None
        raise Conflict("The grace period has not elapsed yet.", code="grace_not_elapsed",
                       details={"deadline": deadline.isoformat()})
    previous = apply_transition(token, "NO_SHOW")
    _record(db, token, previous, actor.id if actor else None, auto=actor is None)
    if token.user_id:
        notify(db, token.user_id, "TOKEN_NO_SHOW", f"{token.token_number} marked as no-show",
               "You were not present when called. Ask the desk if you can be recalled.", link=f"/token/{token.id}",
               dedupe_key=f"noshow:{token.id}:{token.recall_count}")
    audit(db, actor.id if actor else None, org.id, "token.no_show", "token", token.id,
          token_number=token.token_number, auto=actor is None)
    emit_queue_event(db, queue.id, "token.no_show", _public(token))
    if token.user_id:
        emit_user_event(db, token.user_id, "token.updated", _public(token))
    db.flush()
    maybe_auto_reopen_queue(db, queue, org.timezone)
    db.commit()
    return token


def requeue(db: Session, staff: User, token_id: uuid.UUID) -> Token:
    """CALLED/CHECKED_IN → WAITING (customer not ready) or NO_SHOW → WAITING (recall, max once).

    The token is placed behind the next REQUEUE_OFFSET waiting tokens so customers
    already waiting are not pushed back unfairly.
    """
    token, queue, org = _staff_token(db, staff, token_id)
    if token.service_date != local_service_date(org.timezone):
        raise Conflict("Only tokens from today can be requeued.", code="stale_token")
    if token.status == "NO_SHOW":
        if token.recall_count >= MAX_RECALLS:
            raise Conflict("This token has already been recalled once.", code="recall_limit")
        token.recall_count += 1
    previous = apply_transition(token, "WAITING")
    keys = db.scalars(
        select(Token.queue_position_key).where(Token.queue_id == queue.id, Token.service_date == token.service_date,
                                               Token.status == "WAITING", Token.id != token.id, Token.priority == 0)
        .order_by(Token.queue_position_key).limit(REQUEUE_OFFSET)
    ).all()
    now = datetime.now(UTC)
    token.queue_position_key = (keys[-1] + timedelta(milliseconds=1)) if len(keys) == REQUEUE_OFFSET else now
    token.assigned_counter_id = None
    token.called_at = None
    _record(db, token, previous, staff.id, action="recall" if previous == "NO_SHOW" else "requeue")
    audit(db, staff.id, org.id, "token.requeued", "token", token.id, previous=previous)
    emit_queue_event(db, queue.id, "token.requeued", _public(token))
    emit_user_event(db, token.user_id, "token.updated", _public(token))
    after_commit(db, lambda: queue_index.add(token))
    db.commit()
    return token


def set_priority(db: Session, staff: User, token_id: uuid.UUID, category: str | None) -> Token:
    token, queue, org = _staff_token(db, staff, token_id)
    if token.status != "WAITING":
        raise Conflict("Priority can only be changed while the token is waiting.", code="invalid_state")
    cfg = queue.priority_configuration or {}
    categories = cfg.get("categories", [])
    if category and (not cfg.get("enabled") or category not in categories):
        raise Forbidden("This priority category is not permitted for the queue.")
    token.priority = 1 if category else 0
    token.priority_category = category
    _record(db, token, token.status, staff.id, priority=category)
    audit(db, staff.id, org.id, "token.priority_set", "token", token.id, category=category)
    emit_queue_event(db, queue.id, "token.priority", _public(token))
    after_commit(db, lambda: queue_index.add(token))
    db.commit()
    return token


def decide_late_request(db: Session, staff: User, request_id: uuid.UUID, approve: bool) -> LateRequest:
    req = db.scalar(select(LateRequest).where(LateRequest.id == request_id).with_for_update())
    if not req:
        raise NotFound("Request not found.")
    token, queue, org = _staff_token(db, staff, req.token_id)
    if req.status != "PENDING":
        return req
    req.status = "APPROVED" if approve else "DECLINED"
    req.decided_by = staff.id
    req.decided_at = datetime.now(UTC)
    if approve:
        token.grace_extension_minutes += req.requested_minutes
    notify(db, token.user_id, "LATE_REQUEST_" + req.status,
           f"Extension {'approved' if approve else 'declined'}",
           (f"Your grace period was extended by {req.requested_minutes} min." if approve
            else "The desk could not extend your grace period. Please arrive as soon as possible."),
           link=f"/token/{token.id}", dedupe_key=f"late:{req.id}")
    audit(db, staff.id, org.id, "late_request." + req.status.lower(), "late_request", req.id)
    emit_user_event(db, token.user_id, "token.updated", _public(token))
    emit_queue_event(db, queue.id, "late_request.decided", {})
    db.commit()
    return req


def set_counter_status(db: Session, staff: User, counter_id: uuid.UUID, status: str) -> ServiceCounter:
    authz.require_counter_operator(db, staff, counter_id)
    counter = db.scalar(select(ServiceCounter).where(ServiceCounter.id == counter_id).with_for_update())
    if status == "CLOSED":
        busy = db.scalar(select(Token.token_number).where(
            Token.assigned_counter_id == counter_id, Token.status.in_(("CALLED", "CHECKED_IN", "SERVING"))))
        if busy:
            raise Conflict(f"Finish or requeue {busy} before closing the counter.", code="counter_busy")
    counter.status = status
    org_id = authz.org_id_for_counter(db, counter_id)
    audit(db, staff.id, org_id, f"counter.{status.lower()}", "counter", counter.id)
    for qid in db.scalars(select(CounterAssignment.queue_id).where(CounterAssignment.counter_id == counter_id)).all():
        emit_queue_event(db, qid, "counter.status", {"counter": counter.counter_name, "status": status})
    db.commit()
    return counter


def set_queue_status(db: Session, admin: User, queue_id: uuid.UUID, status: str) -> Queue:
    """PAUSED: existing tokens keep their place, no new joins, no calls.
    CLOSED: no new joins; existing tokens remain valid (staff may still serve them
    after reopening) and expire at end of the service day. Tokens are never discarded."""
    org_id = authz.require_queue_operator(db, admin, queue_id)
    queue = db.scalar(select(Queue).where(Queue.id == queue_id).with_for_update())
    if queue.status == status:
        return queue
    queue.status = status
    audit(db, admin.id, org_id, f"queue.{status.lower()}", "queue", queue.id)
    if status in ("PAUSED", "CLOSED"):
        users = db.scalars(select(Token.user_id).where(Token.queue_id == queue_id, Token.status == "WAITING")).all()
        stamp = datetime.now(UTC).strftime("%Y%m%d%H%M")
        for uid in users:
            notify(db, uid, "QUEUE_" + status, f"{queue.name} is {status.lower()}",
                   "Your token is kept. Estimates will resume when the queue reopens.",
                   dedupe_key=f"queue:{queue.id}:{status}:{stamp}")
    emit_queue_event(db, queue.id, "queue.status", {"status": status})
    db.commit()
    return queue
