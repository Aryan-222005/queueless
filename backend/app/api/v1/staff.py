import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import func, select

from app.api.deps import DB, CurrentUser
from app.core.errors import Forbidden
from app.models import (
    CounterAssignment,
    Department,
    LateRequest,
    Organization,
    OrganizationMembership,
    Queue,
    Service,
    ServiceCounter,
    Token,
    TokenEvent,
    User,
)
from app.services import authz, queue_engine
from app.services.queue_read import local_service_date, queue_summary

router = APIRouter(prefix="/staff", tags=["staff"])


class CounterStatusIn(BaseModel):
    status: Literal["OPEN", "PAUSED", "CLOSED"]


class PriorityIn(BaseModel):
    category: str | None = None


class DecisionIn(BaseModel):
    approve: bool


def _token_row(t: Token, name: str) -> dict:
    # Staff see first name + initial only: enough to call a person, minimal exposure.
    parts = name.split()
    display = parts[0] + (f" {parts[-1][0]}." if len(parts) > 1 else "")
    return {"id": str(t.id), "token_number": t.token_number, "status": t.status, "customer": display,
            "priority_category": t.priority_category, "created_at": t.created_at, "called_at": t.called_at,
            "checked_in_at": t.checked_in_at, "service_started_at": t.service_started_at,
            "grace_extension_minutes": t.grace_extension_minutes, "recall_count": t.recall_count,
            "assigned_counter_id": str(t.assigned_counter_id) if t.assigned_counter_id else None}


def _accessible_counters(db, user: User):
    """Admins: every counter in their orgs. Staff: counters they are assigned to."""
    admin_orgs = db.scalars(select(OrganizationMembership.organization_id).where(
        OrganizationMembership.user_id == user.id, OrganizationMembership.role == "ADMIN",
        OrganizationMembership.status == "ACTIVE")).all()
    assigned = select(CounterAssignment.counter_id).where(CounterAssignment.staff_id == user.id,
                                                          CounterAssignment.assignment_status == "ACTIVE")
    stmt = (select(ServiceCounter, Department, Organization)
            .join(Department, Department.id == ServiceCounter.department_id)
            .join(Organization, Organization.id == Department.organization_id)
            .where((ServiceCounter.id.in_(assigned)) | (Department.organization_id.in_(admin_orgs)))
            .order_by(Organization.name, Department.name, ServiceCounter.counter_name))
    return db.execute(stmt).all()


@router.get("/workspace")
def workspace(user: CurrentUser, db: DB):
    rows = _accessible_counters(db, user)
    if not rows:
        raise Forbidden("No counters are assigned to you.")
    counters = []
    for c, d, o in rows:
        queues = db.execute(
            select(Queue, Service.name).join(CounterAssignment, CounterAssignment.queue_id == Queue.id)
            .join(Service, Service.id == Queue.service_id)
            .where(CounterAssignment.counter_id == c.id, CounterAssignment.assignment_status == "ACTIVE").distinct(Queue.id)
        ).all()
        current = db.execute(
            select(Token, User.full_name).join(User, User.id == Token.user_id)
            .where(Token.assigned_counter_id == c.id, Token.status.in_(("CALLED", "CHECKED_IN", "SERVING")))
        ).first()
        cur = None
        if current:
            q = db.get(Queue, current[0].queue_id)
            cur = _token_row(*current) | {
                "queue_name": q.name, "requires_check_in": q.requires_check_in,
                "priority_categories": (q.priority_configuration or {}).get("categories", []),
                "grace_deadline": (current[0].called_at + timedelta(minutes=q.no_show_grace_period + current[0].grace_extension_minutes))
                if current[0].called_at else None,
            }
        counters.append({
            "id": str(c.id), "name": c.counter_name, "status": c.status, "department": d.name,
            "organization": {"id": str(o.id), "name": o.name, "type": o.organization_type, "timezone": o.timezone},
            "queues": [{"id": str(q.id), "name": q.name, "service": sname, "status": q.status,
                        "priority_enabled": bool((q.priority_configuration or {}).get("enabled")),
                        "priority_categories": (q.priority_configuration or {}).get("categories", []),
                        "summary": queue_summary(db, q, o.timezone)} for q, sname in queues],
            "current": cur,
        })
    return {"counters": counters}


@router.get("/queues/{queue_id}/waiting")
def waiting(queue_id: uuid.UUID, user: CurrentUser, db: DB):
    org_id = authz.require_queue_operator(db, user, queue_id)
    tz = db.get(Organization, org_id).timezone
    rows = db.execute(
        select(Token, User.full_name).join(User, User.id == Token.user_id)
        .where(Token.queue_id == queue_id, Token.status == "WAITING", Token.service_date == local_service_date(tz))
        .order_by(Token.priority.desc(), Token.queue_position_key, Token.id).limit(100)
    ).all()
    return {"items": [_token_row(t, n) for t, n in rows]}


@router.post("/counters/{counter_id}/call-next")
def call_next(counter_id: uuid.UUID, user: CurrentUser, db: DB):
    token = queue_engine.call_next(db, user, counter_id)
    return {"token": {"id": str(token.id), "token_number": token.token_number, "status": token.status} if token else None}


@router.post("/counters/{counter_id}/status")
def counter_status(counter_id: uuid.UUID, body: CounterStatusIn, user: CurrentUser, db: DB):
    c = queue_engine.set_counter_status(db, user, counter_id, body.status)
    return {"id": str(c.id), "status": c.status}


class CheckInCodeIn(BaseModel):
    code: str


@router.post("/tokens/{token_id}/verify-checkin-code")
def verify_checkin_code_endpoint(token_id: uuid.UUID, body: CheckInCodeIn, user: CurrentUser, db: DB):
    from app.core.errors import AppError
    from app.core.security import verify_checkin_code

    if not verify_checkin_code(body.code, token_id):
        raise AppError("Invalid or expired check-in code.", code="invalid_checkin_code")
    t = queue_engine.staff_transition(db, user, token_id, "CHECKED_IN")
    return {"id": str(t.id), "token_number": t.token_number, "status": t.status}


@router.post("/tokens/{token_id}/priority")
def priority(token_id: uuid.UUID, body: PriorityIn, user: CurrentUser, db: DB):
    t = queue_engine.set_priority(db, user, token_id, body.category)
    return {"id": str(t.id), "priority_category": t.priority_category}


_ACTIONS = {"check-in": "CHECKED_IN", "start": "SERVING", "complete": "COMPLETED"}


@router.post("/tokens/{token_id}/{action}")
def token_action(token_id: uuid.UUID, action: Literal["check-in", "start", "complete", "no-show", "requeue"],
                 user: CurrentUser, db: DB):
    if action == "no-show":
        t = queue_engine.mark_no_show(db, user, token_id)
    elif action == "requeue":
        t = queue_engine.requeue(db, user, token_id)
    else:
        t = queue_engine.staff_transition(db, user, token_id, _ACTIONS[action])
    return {"id": str(t.id), "token_number": t.token_number, "status": t.status}


@router.get("/late-requests")
def late_requests(user: CurrentUser, db: DB):
    queue_ids = {q["id"] for c in workspace(user, db)["counters"] for q in c["queues"]}
    rows = db.execute(
        select(LateRequest, Token, User.full_name, Queue.name)
        .join(Token, Token.id == LateRequest.token_id).join(User, User.id == Token.user_id)
        .join(Queue, Queue.id == Token.queue_id)
        .where(Token.queue_id.in_([uuid.UUID(q) for q in queue_ids]), LateRequest.status == "PENDING")
        .order_by(LateRequest.created_at)
    ).all()
    return {"items": [{"id": str(r.id), "minutes": r.requested_minutes, "message": r.message, "created_at": r.created_at,
                       "queue": qn, "token": _token_row(t, n)} for r, t, n, qn in rows]}


@router.post("/late-requests/{request_id}/decision")
def decide(request_id: uuid.UUID, body: DecisionIn, user: CurrentUser, db: DB):
    r = queue_engine.decide_late_request(db, user, request_id, body.approve)
    return {"id": str(r.id), "status": r.status}


@router.get("/activity")
def activity(user: CurrentUser, db: DB):
    """Today's personal statistics and recent actions, computed from token_events."""
    since = datetime.now(UTC) - timedelta(hours=24)
    events = db.execute(
        select(TokenEvent, Token.token_number).join(Token, Token.id == TokenEvent.token_id)
        .where(TokenEvent.performed_by == user.id, TokenEvent.event_timestamp >= since)
        .order_by(TokenEvent.event_timestamp.desc()).limit(25)
    ).all()
    durations = db.execute(
        select(func.extract("epoch", Token.completed_at - Token.service_started_at))
        .join(TokenEvent, TokenEvent.token_id == Token.id)
        .where(TokenEvent.performed_by == user.id, TokenEvent.new_status == "COMPLETED", TokenEvent.event_timestamp >= since)
    ).scalars().all()
    counts = dict(db.execute(
        select(TokenEvent.new_status, func.count()).where(TokenEvent.performed_by == user.id, TokenEvent.event_timestamp >= since)
        .group_by(TokenEvent.new_status)).all())
    return {
        "window_hours": 24,
        "completed": counts.get("COMPLETED", 0), "called": counts.get("CALLED", 0), "no_shows": counts.get("NO_SHOW", 0),
        "avg_service_minutes": round(sum(float(d) for d in durations) / len(durations) / 60, 1) if durations else None,
        "recent": [{"token_number": num, "from": e.previous_status, "to": e.new_status, "at": e.event_timestamp}
                   for e, num in events],
    }
