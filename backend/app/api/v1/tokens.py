import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Header
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.deps import DB, CurrentUser, rate_limit
from app.core.errors import NotFound
from app.infrastructure.redis_client import safe
from app.models import Department, LateRequest, Organization, Queue, Service, ServiceCounter, Token
from app.services import queue_engine
from app.services.queue_read import estimate_for, now_serving, people_ahead
from app.services.routing import RoutingUnavailable, get_route, haversine_m
from app.workers.tasks import arrival_plan_key

router = APIRouter(tags=["tokens"])


class JoinIn(BaseModel):
    queue_id: uuid.UUID


class LateIn(BaseModel):
    minutes: int = Field(ge=1, le=60)
    message: str | None = Field(None, max_length=300)


class ArrivalPlanIn(BaseModel):
    travel_minutes: float | None = Field(None, ge=0, le=600)


class RouteIn(BaseModel):
    token_id: uuid.UUID
    origin_lat: float = Field(ge=-90, le=90)
    origin_lng: float = Field(ge=-180, le=180)
    profile: Literal["driving", "walking", "cycling"] = "driving"


def token_view(db, token: Token) -> dict:
    queue, service, dept, org = db.execute(
        select(Queue, Service, Department, Organization)
        .join(Service, Service.id == Queue.service_id).join(Department, Department.id == Service.department_id)
        .join(Organization, Organization.id == Department.organization_id).where(Queue.id == token.queue_id)
    ).one()
    active = token.status in ("WAITING", "CALLED", "CHECKED_IN", "SERVING")
    ahead = people_ahead(db, token) if token.status == "WAITING" else 0
    est = estimate_for(db, queue, ahead) if token.status == "WAITING" else None
    counter = db.get(ServiceCounter, token.assigned_counter_id) if token.assigned_counter_id else None
    grace_deadline = None
    if token.status == "CALLED" and token.called_at:
        grace_deadline = token.called_at + timedelta(minutes=queue.no_show_grace_period + token.grace_extension_minutes)
    late = db.scalar(select(LateRequest).where(LateRequest.token_id == token.id).order_by(LateRequest.created_at.desc()))
    lat = dept.destination_latitude if dept.destination_latitude is not None else org.latitude
    lng = dept.destination_longitude if dept.destination_longitude is not None else org.longitude
    return {
        "id": str(token.id), "token_number": token.token_number, "status": token.status, "active": active,
        "service_date": token.service_date.isoformat(), "created_at": token.created_at, "called_at": token.called_at,
        "completed_at": token.completed_at, "priority_category": token.priority_category,
        "people_ahead": ahead,
        "estimated_wait_minutes": (0 if token.status in ("CALLED", "CHECKED_IN") else est.minutes if est else None),
        "estimate_unavailable_reason": est.reason if est else None,
        "estimate_basis": est.basis if est else None,
        "open_counters": est.active_counters if est else None,
        "now_serving": now_serving(db, queue.id, token.service_date) if active else [],
        "counter": counter.counter_name if counter else None,
        "grace_deadline": grace_deadline,
        "late_request": ({"status": late.status, "minutes": late.requested_minutes} if late else None),
        "queue": {"id": str(queue.id), "name": queue.name, "status": queue.status, "check_in_buffer": queue.check_in_buffer,
                  "no_show_grace_period": queue.no_show_grace_period, "requires_check_in": queue.requires_check_in},
        "service": {"id": str(service.id), "name": service.name, "config": service.service_configuration or {}},
        "department": {"name": dept.name, "location_note": dept.location_note},
        "organization": {"id": str(org.id), "name": org.name, "type": org.organization_type, "address": org.physical_address,
                         "timezone": org.timezone, "is_demo": org.is_demo,
                         "venue_tier": "DEMO" if org.is_demo else "PARTICIPATING",
                         "contact_phone": None if org.is_demo else org.contact_phone, "late_policy": org.late_policy or {}},
        "destination": {"latitude": lat, "longitude": lng} if lat is not None else None,
        "server_time": datetime.now(UTC),
    }


def _own(db, user, token_id) -> Token:
    token = db.get(Token, token_id)
    if not token or token.user_id != user.id:
        raise NotFound("Token not found.")
    return token


@router.post("/tokens", status_code=201)
def join(body: JoinIn, user: CurrentUser, db: DB, idempotency_key: str | None = Header(None, max_length=80)):
    rate_limit("join", str(user.id), 20, 60)
    token = queue_engine.join_queue(db, user, body.queue_id, idempotency_key)
    return token_view(db, token)


@router.get("/tokens/active")
def active_tokens(user: CurrentUser, db: DB):
    tokens = db.scalars(select(Token).where(Token.user_id == user.id,
                                            Token.status.in_(("WAITING", "CALLED", "CHECKED_IN", "SERVING")))
                        .order_by(Token.created_at)).all()
    return {"items": [token_view(db, t) for t in tokens]}


@router.get("/tokens/history")
def history(user: CurrentUser, db: DB, limit: int = 20, offset: int = 0):
    limit = min(max(limit, 1), 50)
    rows = db.execute(
        select(Token, Service.name, Organization.name, Service.id)
        .join(Queue, Queue.id == Token.queue_id).join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id).join(Organization, Organization.id == Department.organization_id)
        .where(Token.user_id == user.id).order_by(Token.created_at.desc()).limit(limit + 1).offset(offset)
    ).all()
    items = [{"id": str(t.id), "token_number": t.token_number, "status": t.status, "service": s, "organization": o,
              "service_id": str(sid), "queue_id": str(t.queue_id), "created_at": t.created_at, "completed_at": t.completed_at}
             for t, s, o, sid in rows[:limit]]
    return {"items": items, "has_more": len(rows) > limit, "offset": offset}


@router.get("/tokens/{token_id}")
def get_token(token_id: uuid.UUID, user: CurrentUser, db: DB):
    return token_view(db, _own(db, user, token_id))


@router.post("/tokens/{token_id}/cancel")
def cancel(token_id: uuid.UUID, user: CurrentUser, db: DB):
    rate_limit("cancel", str(user.id), 10, 60)
    return token_view(db, queue_engine.cancel_token(db, user, token_id))


@router.post("/tokens/{token_id}/late-requests", status_code=201)
def late(token_id: uuid.UUID, body: LateIn, user: CurrentUser, db: DB):
    req = queue_engine.request_late(db, user, token_id, body.minutes, body.message)
    return {"id": str(req.id), "status": req.status, "minutes": req.requested_minutes}


@router.post("/tokens/{token_id}/arrival-plan", status_code=204)
def arrival_plan(token_id: uuid.UUID, body: ArrivalPlanIn, user: CurrentUser, db: DB):
    """Stores only the travel duration (no coordinates) so the worker can send departure reminders."""
    _own(db, user, token_id)
    key = arrival_plan_key(token_id)
    if body.travel_minutes is None:
        safe(lambda r: r.delete(key))
    else:
        safe(lambda r: r.set(key, body.travel_minutes, ex=1800))


@router.get("/tokens/{token_id}/checkin-code")
def checkin_code(token_id: uuid.UUID, user: CurrentUser, db: DB):
    from app.core.errors import Conflict
    from app.core.security import create_checkin_code

    token = _own(db, user, token_id)
    if token.status not in ("WAITING", "CALLED"):
        raise Conflict("Check-in code is only available for waiting or called tokens.", code="invalid_state")
    code, expires_at = create_checkin_code(token.id, ttl_seconds=300)
    return {"code": code, "expires_at": expires_at, "token_number": token.token_number}


@router.post("/routing/estimate")
def route_estimate(body: RouteIn, user: CurrentUser, db: DB):
    """Coordinates are used for this request only; they are not persisted or logged."""
    rate_limit("route", str(user.id), 20, 60)
    view = token_view(db, _own(db, user, body.token_id))
    dest = view["destination"]
    if not dest:
        return {"available": False, "reason": "destination_missing"}
    origin = (body.origin_lat, body.origin_lng)
    straight = round(haversine_m(*origin, dest["latitude"], dest["longitude"]))
    try:
        route, cached = get_route(origin, (dest["latitude"], dest["longitude"]), body.profile)
    except RoutingUnavailable as exc:
        return {"available": False, "reason": exc.reason, "straight_line_distance_m": straight}
    return {"available": True, "cached": cached, "straight_line_distance_m": straight, **route.__dict__}
