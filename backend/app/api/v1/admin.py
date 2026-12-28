"""Organization administration. Every route is scoped by org_id and checked with require_admin,
so an administrator can never read or modify another organization's data."""

import csv
import io
import uuid
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.api.deps import DB, CurrentUser
from app.core.errors import Conflict, NotFound
from app.core.security import hash_password
from app.infrastructure.redis_client import cache_delete_prefix
from app.models import (
    ACTIVE_TOKEN_STATES,
    AuditLog,
    CounterAssignment,
    Department,
    LateRequest,
    NotificationPreference,
    Organization,
    OrganizationMembership,
    Queue,
    RefreshSession,
    Service,
    ServiceCounter,
    Token,
    User,
)
from app.services import queue_engine
from app.services.analytics import org_analytics
from app.services.authz import require_admin
from app.services.events import after_commit
from app.services.notifications import audit
from app.services.queue_read import local_service_date, queue_summary

router = APIRouter(prefix="/admin", tags=["admin"])
Hours = dict[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"], tuple[str, str]]
HHMM = r"^([01]\d|2[0-3]):[0-5]\d$"


def _csv_safe(val) -> str:
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


class OrgIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    description: str | None = Field(None, max_length=1000)
    physical_address: str = Field(min_length=3, max_length=300)
    locality: str | None = Field(None, max_length=120)
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)
    timezone: str = Field(max_length=64)
    contact_phone: str | None = Field(None, max_length=32)
    late_policy: dict = Field(default_factory=dict)


class DeptIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    department_code: str = Field(min_length=1, max_length=12, pattern=r"^[A-Z0-9]+$")
    description: str | None = Field(None, max_length=500)
    operating_hours: Hours = Field(default_factory=dict)
    location_note: str | None = Field(None, max_length=200)
    destination_latitude: float | None = Field(None, ge=-90, le=90)
    destination_longitude: float | None = Field(None, ge=-180, le=180)
    status: Literal["ACTIVE", "INACTIVE", "ARCHIVED"] = "ACTIVE"


class ServiceIn(BaseModel):
    department_id: uuid.UUID
    name: str = Field(min_length=2, max_length=120)
    service_code: str = Field(min_length=2, max_length=6, pattern=r"^[A-Z0-9]+$")
    description: str | None = Field(None, max_length=500)
    service_configuration: dict = Field(default_factory=dict)
    status: Literal["ACTIVE", "INACTIVE", "ARCHIVED"] = "ACTIVE"
    # queue settings (one queue per service in this MVP)
    maximum_capacity: int = Field(100, ge=1, le=2000)
    daily_limit: int | None = Field(None, ge=1, le=5000)
    auto_reopen_enabled: bool = True
    reopen_threshold: int | None = Field(None, ge=0, le=1999)
    booking_paused: bool = False
    default_service_duration: int = Field(8, ge=1, le=240)
    check_in_buffer: int = Field(5, ge=0, le=60)
    no_show_grace_period: int = Field(5, ge=0, le=60)
    requires_check_in: bool = True
    priority_enabled: bool = False
    priority_categories: list[str] = Field(default_factory=list)
    priority_max_consecutive: int = Field(2, ge=1, le=10)


class CounterIn(BaseModel):
    department_id: uuid.UUID
    counter_name: str = Field(min_length=1, max_length=60)
    queue_ids: list[uuid.UUID] = Field(default_factory=list)
    staff_ids: list[uuid.UUID] = Field(default_factory=list)


class StaffIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    role: Literal["STAFF", "ADMIN"] = "STAFF"


class StaffRoleIn(BaseModel):
    role: Literal["STAFF", "ADMIN"]


class ResetPasswordIn(BaseModel):
    temporary_password: str = Field(min_length=8, max_length=128)


class ResourceStatusIn(BaseModel):
    status: Literal["ACTIVE", "INACTIVE", "ARCHIVED"]


class CounterLifecycleIn(BaseModel):
    status: Literal["OPEN", "PAUSED", "CLOSED", "ARCHIVED"]


class QueueStatusIn(BaseModel):
    status: Literal["OPEN", "PAUSED", "CLOSED"]


def _org(db, user, org_id) -> Organization:
    require_admin(db, user, org_id)
    org = db.get(Organization, org_id)
    if not org:
        raise NotFound("Organization not found.")
    return org


def _invalidate(db):
    after_commit(db, lambda: (cache_delete_prefix("orgs:"), cache_delete_prefix("qs:")))


def _dept_in_org(db, org_id, dept_id) -> Department:
    d = db.get(Department, dept_id)
    if not d or d.organization_id != org_id:
        raise NotFound("Department not found.")
    return d


@router.get("/orgs")
def my_orgs(user: CurrentUser, db: DB):
    rows = db.execute(
        select(Organization)
        .join(OrganizationMembership)
        .where(
            OrganizationMembership.user_id == user.id,
            OrganizationMembership.role == "ADMIN",
            OrganizationMembership.status == "ACTIVE",
            Organization.status != "SUSPENDED",
        )
        .order_by(Organization.name)
    ).scalars().all()
    return {"items": [{"id": str(o.id), "name": o.name, "type": o.organization_type, "status": o.status, "is_demo": o.is_demo} for o in rows]}


@router.get("/orgs/{org_id}")
def get_org(org_id: uuid.UUID, user: CurrentUser, db: DB):
    o = _org(db, user, org_id)
    return {c.name: getattr(o, c.key) for c in Organization.__table__.columns} | {"id": str(o.id)}


@router.put("/orgs/{org_id}")
def update_org(org_id: uuid.UUID, body: OrgIn, user: CurrentUser, db: DB):
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    o = _org(db, user, org_id)
    try:
        ZoneInfo(body.timezone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise Conflict("Unknown time zone.", code="invalid_timezone") from exc
    for k, v in body.model_dump().items():
        setattr(o, k, v)
    audit(db, user.id, org_id, "organization.updated", "organization", org_id)
    _invalidate(db)
    db.commit()
    return get_org(org_id, user, db)


@router.get("/orgs/{org_id}/overview")
def overview(org_id: uuid.UUID, user: CurrentUser, db: DB):
    o = _org(db, user, org_id)
    queues = db.execute(
        select(Queue, Service, Department)
        .select_from(Queue)
        .join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id)
        .where(Department.organization_id == org_id, Department.status != "ARCHIVED", Service.status != "ARCHIVED")
        .order_by(Department.name, Service.name)
    ).all()
    counters = db.scalars(
        select(ServiceCounter)
        .join(Department)
        .where(Department.organization_id == org_id, ServiceCounter.status != "ARCHIVED")
    ).all()
    all_depts = db.scalars(
        select(Department).where(Department.organization_id == org_id, Department.status == "ACTIVE")
    ).all()
    today = local_service_date(o.timezone)
    q_items = []
    alerts = []
    for q, s, d in queues:
        summ = queue_summary(db, q, o.timezone)
        q_items.append({"id": str(q.id), "name": q.name, "service": s.name, "department": d.name, "summary": summ})
        if q.status == "OPEN" and summ["open_counters"] == 0:
            alerts.append({"level": "warning", "message": f"{q.name} ({d.name}) is OPEN with no available counters.", "tab": "counters"})
        if q.status == "OPEN" and summ["capacity_remaining"] == 0:
            alerts.append({"level": "error", "message": f"{q.name} has reached maximum queue capacity.", "tab": "services"})

    dept_with_services = {d.id for _, _, d in queues}
    for d in all_depts:
        if d.id not in dept_with_services:
            alerts.append({"level": "info", "message": f"Department '{d.name}' has no active services configured.", "tab": "services"})

    pending_late = db.scalar(
        select(func.count()).select_from(LateRequest)
        .join(Token, Token.id == LateRequest.token_id)
        .join(Queue, Queue.id == Token.queue_id)
        .join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id)
        .where(Department.organization_id == org_id, LateRequest.status == "PENDING")
    ) or 0
    if pending_late > 0:
        alerts.append({"level": "warning", "message": f"{pending_late} running-late request(s) awaiting staff decision.", "tab": "overview"})

    return {
        "organization": {"id": str(o.id), "name": o.name, "type": o.organization_type, "is_demo": o.is_demo, "timezone": o.timezone},
        "active_departments": len(all_depts),
        "active_queues": sum(1 for q, _, _ in queues if q.status == "OPEN"),
        "open_counters": sum(1 for c in counters if c.status == "OPEN"),
        "paused_counters": sum(1 for c in counters if c.status == "PAUSED"),
        "closed_counters": sum(1 for c in counters if c.status == "CLOSED"),
        "total_counters": len(counters),
        "pending_late_requests": pending_late,
        "alerts": alerts,
        "queues": q_items,
        "today": org_analytics(db, org_id, o.timezone, today, today, today),
    }


# ---------- departments ----------
@router.get("/orgs/{org_id}/departments")
def list_departments(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.scalars(select(Department).where(Department.organization_id == org_id).order_by(Department.name)).all()
    items = []
    for d in rows:
        svc_count = db.scalar(select(func.count()).select_from(Service).where(Service.department_id == d.id, Service.status != "ARCHIVED")) or 0
        ctr_count = db.scalar(select(func.count()).select_from(ServiceCounter).where(ServiceCounter.department_id == d.id, ServiceCounter.status != "ARCHIVED")) or 0
        active_toks = db.scalar(
            select(func.count()).select_from(Token)
            .join(Queue, Queue.id == Token.queue_id)
            .join(Service, Service.id == Queue.service_id)
            .where(Service.department_id == d.id, Token.status.in_(ACTIVE_TOKEN_STATES))
        ) or 0
        items.append(
            {c.name: getattr(d, c.key) for c in Department.__table__.columns}
            | {"id": str(d.id), "services_count": svc_count, "counters_count": ctr_count, "active_tokens": active_toks}
        )
    return {"items": items}


@router.post("/orgs/{org_id}/departments", status_code=201)
def create_department(org_id: uuid.UUID, body: DeptIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = Department(organization_id=org_id, **body.model_dump())
    db.add(d)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Department code already used.", code="duplicate_code") from exc
    audit(db, user.id, org_id, "department.created", "department", d.id, name=d.name)
    _invalidate(db)
    db.commit()
    return {"id": str(d.id)}


@router.put("/orgs/{org_id}/departments/{dept_id}")
def update_department(org_id: uuid.UUID, dept_id: uuid.UUID, body: DeptIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, dept_id)
    for k, v in body.model_dump().items():
        setattr(d, k, v)
    audit(db, user.id, org_id, "department.updated", "department", d.id, name=d.name)
    _invalidate(db)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Department code already used.", code="duplicate_code") from exc
    return {"id": str(d.id)}


@router.post("/orgs/{org_id}/departments/{dept_id}/status")
def set_department_status(org_id: uuid.UUID, dept_id: uuid.UUID, body: ResourceStatusIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, dept_id)
    if body.status == "ARCHIVED":
        active_toks = db.scalar(
            select(func.count()).select_from(Token)
            .join(Queue, Queue.id == Token.queue_id)
            .join(Service, Service.id == Queue.service_id)
            .where(Service.department_id == d.id, Token.status.in_(ACTIVE_TOKEN_STATES))
        ) or 0
        if active_toks > 0:
            raise Conflict(f"Cannot archive department while {active_toks} active token(s) remain.", code="active_tokens_exist")
    prev = d.status
    d.status = body.status
    audit(db, user.id, org_id, f"department.{body.status.lower()}", "department", d.id, name=d.name, previous=prev)
    _invalidate(db)
    db.commit()
    return {"id": str(d.id), "status": d.status}


@router.delete("/orgs/{org_id}/departments/{dept_id}")
def delete_department(org_id: uuid.UUID, dept_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, dept_id)
    deps = (
        (db.scalar(select(func.count()).select_from(Service).where(Service.department_id == d.id)) or 0)
        + (db.scalar(select(func.count()).select_from(ServiceCounter).where(ServiceCounter.department_id == d.id)) or 0)
    )
    if deps > 0:
        raise Conflict("Cannot delete a department that has services or counters. Archive it instead.", code="has_dependents")
    name = d.name
    db.delete(d)
    audit(db, user.id, org_id, "department.deleted", "department", dept_id, name=name)
    _invalidate(db)
    db.commit()
    return {"deleted": True, "id": str(dept_id)}


# ---------- services + queues ----------
def _service_out(s: Service, q: Queue, d: Department) -> dict:
    cfg = q.priority_configuration or {}
    bp = queue_engine.get_booking_policy(q)
    return {"id": str(s.id), "department_id": str(d.id), "department": d.name, "name": s.name, "service_code": s.service_code,
            "description": s.description, "service_configuration": s.service_configuration, "status": s.status,
            "queue": {"id": str(q.id), "name": q.name, "status": q.status, "token_prefix": q.token_prefix,
                      "maximum_capacity": q.maximum_capacity, "daily_limit": bp["daily_limit"],
                      "auto_reopen_enabled": bp["auto_reopen_enabled"], "reopen_threshold": bp["reopen_threshold"],
                      "booking_paused": bp["booking_paused"], "booking_pause_reason": bp["booking_pause_reason"],
                      "default_service_duration": q.default_service_duration,
                      "check_in_buffer": q.check_in_buffer, "no_show_grace_period": q.no_show_grace_period,
                      "requires_check_in": q.requires_check_in, "priority_enabled": bool(cfg.get("enabled")),
                      "priority_categories": cfg.get("categories", []), "priority_max_consecutive": cfg.get("max_consecutive", 2)}}


def _apply_queue(q: Queue, body: ServiceIn) -> None:
    if body.reopen_threshold is not None and body.reopen_threshold >= body.maximum_capacity:
        raise Conflict("Reopen threshold must be less than maximum active capacity.", code="invalid_threshold")
    prev_bp = queue_engine.get_booking_policy(q)
    pause_reason = "manual_pause" if body.booking_paused else (
        None if prev_bp["booking_pause_reason"] == "manual_pause" else prev_bp["booking_pause_reason"]
    )
    q.maximum_capacity, q.default_service_duration = body.maximum_capacity, body.default_service_duration
    q.check_in_buffer, q.no_show_grace_period = body.check_in_buffer, body.no_show_grace_period
    q.requires_check_in = body.requires_check_in
    q.priority_configuration = {
        "enabled": body.priority_enabled,
        "categories": body.priority_categories,
        "max_consecutive": body.priority_max_consecutive,
        "booking_policy": {
            "daily_limit": body.daily_limit,
            "auto_reopen_enabled": body.auto_reopen_enabled,
            "reopen_threshold": body.reopen_threshold if body.reopen_threshold is not None else max(body.maximum_capacity - 1, 0),
            "booking_paused": body.booking_paused or (pause_reason is not None),
            "booking_pause_reason": pause_reason,
        },
    }


@router.get("/orgs/{org_id}/services")
def list_services(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.execute(select(Service, Queue, Department).join(Queue, Queue.service_id == Service.id).join(Department)
                      .where(Department.organization_id == org_id).order_by(Department.name, Service.name)).all()
    return {"items": [_service_out(s, q, d) for s, q, d in rows]}


@router.post("/orgs/{org_id}/services", status_code=201)
def create_service(org_id: uuid.UUID, body: ServiceIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, body.department_id)
    s = Service(department_id=d.id, name=body.name, service_code=body.service_code, description=body.description,
                service_configuration=body.service_configuration, status=body.status)
    db.add(s)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Service code already used in this department.", code="duplicate_code") from exc
    q = Queue(service_id=s.id, name=body.name, token_prefix=body.service_code[:6], status="OPEN")
    _apply_queue(q, body)
    db.add(q)
    audit(db, user.id, org_id, "service.created", "service", s.id)
    _invalidate(db)
    db.commit()
    return _service_out(s, q, d)


@router.put("/orgs/{org_id}/services/{service_id}")
def update_service(org_id: uuid.UUID, service_id: uuid.UUID, body: ServiceIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    s = db.get(Service, service_id)
    if not s:
        raise NotFound("Service not found.")
    _dept_in_org(db, org_id, s.department_id)
    d = _dept_in_org(db, org_id, body.department_id)
    s.department_id, s.name, s.description = d.id, body.name, body.description
    s.service_configuration, s.status = body.service_configuration, body.status
    q = db.scalar(select(Queue).where(Queue.service_id == s.id).with_for_update())
    _apply_queue(q, body)
    audit(db, user.id, org_id, "service.updated", "service", s.id)
    _invalidate(db)
    db.commit()
    return _service_out(s, q, d)


@router.post("/orgs/{org_id}/queues/{queue_id}/status")
def queue_status(org_id: uuid.UUID, queue_id: uuid.UUID, body: QueueStatusIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    q = queue_engine.set_queue_status(db, user, queue_id, body.status)
    return {"id": str(q.id), "status": q.status}


@router.post("/orgs/{org_id}/services/{service_id}/status")
def set_service_status(org_id: uuid.UUID, service_id: uuid.UUID, body: ResourceStatusIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    s = db.get(Service, service_id)
    if not s:
        raise NotFound("Service not found.")
    _dept_in_org(db, org_id, s.department_id)
    if body.status == "ARCHIVED":
        active_toks = db.scalar(
            select(func.count()).select_from(Token)
            .join(Queue, Queue.id == Token.queue_id)
            .where(Queue.service_id == s.id, Token.status.in_(ACTIVE_TOKEN_STATES))
        ) or 0
        if active_toks > 0:
            raise Conflict(f"Cannot archive service while {active_toks} active token(s) remain.", code="active_tokens_exist")
    s.status = body.status
    audit(db, user.id, org_id, f"service.{body.status.lower()}", "service", s.id, name=s.name)
    _invalidate(db)
    db.commit()
    return {"id": str(s.id), "status": s.status}


@router.delete("/orgs/{org_id}/services/{service_id}")
def delete_service(org_id: uuid.UUID, service_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    s = db.get(Service, service_id)
    if not s:
        raise NotFound("Service not found.")
    _dept_in_org(db, org_id, s.department_id)
    has_toks = db.scalar(
        select(func.count()).select_from(Token).join(Queue, Queue.id == Token.queue_id).where(Queue.service_id == s.id)
    ) or 0
    if has_toks > 0:
        raise Conflict("Cannot delete a service that has token history. Archive it instead.", code="has_history")
    name = s.name
    db.delete(s)
    audit(db, user.id, org_id, "service.deleted", "service", service_id, name=name)
    _invalidate(db)
    db.commit()
    return {"deleted": True, "id": str(service_id)}


# ---------- counters ----------
@router.get("/orgs/{org_id}/counters")
def list_counters(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.execute(select(ServiceCounter, Department).join(Department)
                      .where(Department.organization_id == org_id).order_by(Department.name, ServiceCounter.counter_name)).all()
    out = []
    for c, d in rows:
        asg = db.execute(select(CounterAssignment, User.full_name, Queue.name).join(User, User.id == CounterAssignment.staff_id)
                         .join(Queue, Queue.id == CounterAssignment.queue_id)
                         .where(CounterAssignment.counter_id == c.id, CounterAssignment.assignment_status == "ACTIVE")).all()
        out.append({"id": str(c.id), "counter_name": c.counter_name, "status": c.status, "department_id": str(d.id),
                    "department": d.name,
                    "queue_ids": sorted({str(a.queue_id) for a, _, _ in asg}), "queues": sorted({qn for _, _, qn in asg}),
                    "staff_ids": sorted({str(a.staff_id) for a, _, _ in asg}), "staff": sorted({n for _, n, _ in asg})})
    return {"items": out}


def _sync_assignments(db, org_id, counter: ServiceCounter, queue_ids, staff_ids):
    for qid in queue_ids:
        if db.scalar(select(Department.organization_id).join(Service).join(Queue).where(Queue.id == qid)) != org_id:
            raise NotFound("Queue not found.")
    for sid in staff_ids:
        if not db.scalar(select(OrganizationMembership.id).where(OrganizationMembership.organization_id == org_id,
                                                                 OrganizationMembership.user_id == sid)):
            raise NotFound("Staff member not found.")
    existing = db.scalars(select(CounterAssignment).where(CounterAssignment.counter_id == counter.id)).all()
    wanted = {(q, s) for q in queue_ids for s in staff_ids}
    for a in existing:
        a.assignment_status = "ACTIVE" if (a.queue_id, a.staff_id) in wanted else "INACTIVE"
    have = {(a.queue_id, a.staff_id) for a in existing}
    for q, s in wanted - have:
        db.add(CounterAssignment(counter_id=counter.id, queue_id=q, staff_id=s))


@router.post("/orgs/{org_id}/counters", status_code=201)
def create_counter(org_id: uuid.UUID, body: CounterIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, body.department_id)
    c = ServiceCounter(department_id=d.id, counter_name=body.counter_name, status="CLOSED")
    db.add(c)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("A counter with this name already exists.", code="duplicate_name") from exc
    _sync_assignments(db, org_id, c, body.queue_ids, body.staff_ids)
    audit(db, user.id, org_id, "counter.created", "counter", c.id, name=c.counter_name)
    _invalidate(db)
    db.commit()
    return {"id": str(c.id)}


@router.put("/orgs/{org_id}/counters/{counter_id}")
def update_counter(org_id: uuid.UUID, counter_id: uuid.UUID, body: CounterIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    c = db.get(ServiceCounter, counter_id)
    if not c:
        raise NotFound("Counter not found.")
    _dept_in_org(db, org_id, c.department_id)
    c.counter_name = body.counter_name
    _sync_assignments(db, org_id, c, body.queue_ids, body.staff_ids)
    audit(db, user.id, org_id, "counter.updated", "counter", c.id, name=c.counter_name)
    _invalidate(db)
    db.commit()
    return {"id": str(c.id)}


@router.post("/orgs/{org_id}/counters/{counter_id}/status")
def set_counter_status_admin(org_id: uuid.UUID, counter_id: uuid.UUID, body: CounterLifecycleIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    c = db.get(ServiceCounter, counter_id)
    if not c:
        raise NotFound("Counter not found.")
    _dept_in_org(db, org_id, c.department_id)
    if body.status == "ARCHIVED":
        active_tok = db.scalar(
            select(Token.id).where(Token.assigned_counter_id == c.id, Token.status.in_(("CALLED", "CHECKED_IN", "SERVING")))
        )
        if active_tok:
            raise Conflict("Cannot archive a counter that is currently serving a customer.", code="counter_busy")
    c.status = body.status
    audit(db, user.id, org_id, f"counter.{body.status.lower()}", "counter", c.id, name=c.counter_name)
    _invalidate(db)
    db.commit()
    return {"id": str(c.id), "status": c.status}


@router.delete("/orgs/{org_id}/counters/{counter_id}")
def delete_counter(org_id: uuid.UUID, counter_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    c = db.get(ServiceCounter, counter_id)
    if not c:
        raise NotFound("Counter not found.")
    _dept_in_org(db, org_id, c.department_id)
    has_toks = db.scalar(select(func.count()).select_from(Token).where(Token.assigned_counter_id == c.id)) or 0
    if has_toks > 0:
        raise Conflict("Cannot delete a counter with token history. Archive it instead.", code="has_history")
    name = c.counter_name
    db.delete(c)
    audit(db, user.id, org_id, "counter.deleted", "counter", counter_id, name=name)
    _invalidate(db)
    db.commit()
    return {"deleted": True, "id": str(counter_id)}


# ---------- staff ----------
@router.get("/orgs/{org_id}/staff")
def list_staff(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.execute(select(OrganizationMembership, User).join(User)
                      .where(OrganizationMembership.organization_id == org_id).order_by(User.full_name)).all()
    return {"items": [{"user_id": str(u.id), "full_name": u.full_name, "email": u.email, "role": m.role,
                       "status": m.status, "must_change_password": bool(u.must_change_password)} for m, u in rows]}


@router.post("/orgs/{org_id}/staff", status_code=201)
def create_staff(org_id: uuid.UUID, body: StaffIn, user: CurrentUser, db: DB):
    """Creates a new account (or attaches an existing one) with a role in *this* organization only."""
    _org(db, user, org_id)
    email = body.email.lower()
    u = db.scalar(select(User).where(User.email == email))
    if u is None:
        u = User(full_name=body.full_name, email=email, password_hash=hash_password(body.password), must_change_password=True)
        db.add(u)
        db.flush()
        db.add(NotificationPreference(user_id=u.id))
    if db.scalar(select(OrganizationMembership.id).where(OrganizationMembership.organization_id == org_id,
                                                         OrganizationMembership.user_id == u.id)):
        raise Conflict("This person is already a member.", code="already_member")
    db.add(OrganizationMembership(organization_id=org_id, user_id=u.id, role=body.role))
    audit(db, user.id, org_id, "staff.added", "user", u.id, role=body.role)
    db.commit()
    return {"user_id": str(u.id)}


@router.post("/orgs/{org_id}/staff/{user_id}/status")
def staff_status(org_id: uuid.UUID, user_id: uuid.UUID, user: CurrentUser, db: DB,
                 status: Literal["ACTIVE", "DISABLED"] = Query(...)):
    from datetime import UTC, datetime

    _org(db, user, org_id)
    if user_id == user.id:
        raise Conflict("You cannot change your own access.", code="self_change")
    m = db.scalar(select(OrganizationMembership).where(OrganizationMembership.organization_id == org_id,
                                                       OrganizationMembership.user_id == user_id))
    if not m:
        raise NotFound("Member not found.")
    if status == "DISABLED" and m.role == "ADMIN":
        active_admins = db.scalar(
            select(func.count()).select_from(OrganizationMembership).where(
                OrganizationMembership.organization_id == org_id,
                OrganizationMembership.role == "ADMIN",
                OrganizationMembership.status == "ACTIVE",
            )
        ) or 0
        if active_admins <= 1:
            raise Conflict("Cannot deactivate the last active organization administrator.", code="last_admin")
    m.status = status
    if status == "DISABLED":
        # Revoke active refresh sessions immediately on deactivation
        sessions = db.scalars(select(RefreshSession).where(RefreshSession.user_id == user_id, RefreshSession.revoked_at.is_(None))).all()
        now = datetime.now(UTC)
        for sess in sessions:
            sess.revoked_at = now
    audit(db, user.id, org_id, f"staff.{status.lower()}", "user", user_id)
    db.commit()
    return {"user_id": str(user_id), "status": status}


@router.post("/orgs/{org_id}/staff/{user_id}/role")
def staff_role(org_id: uuid.UUID, user_id: uuid.UUID, body: StaffRoleIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    m = db.scalar(select(OrganizationMembership).where(OrganizationMembership.organization_id == org_id,
                                                       OrganizationMembership.user_id == user_id))
    if not m:
        raise NotFound("Member not found.")
    if m.role == "ADMIN" and body.role != "ADMIN":
        active_admins = db.scalar(
            select(func.count()).select_from(OrganizationMembership).where(
                OrganizationMembership.organization_id == org_id,
                OrganizationMembership.role == "ADMIN",
                OrganizationMembership.status == "ACTIVE",
            )
        ) or 0
        if active_admins <= 1:
            raise Conflict("Cannot demote the last active organization administrator.", code="last_admin")
    m.role = body.role
    audit(db, user.id, org_id, "staff.role_changed", "user", user_id, role=body.role)
    db.commit()
    return {"user_id": str(user_id), "role": m.role}


@router.post("/orgs/{org_id}/staff/{user_id}/reset-password")
def reset_staff_password(org_id: uuid.UUID, user_id: uuid.UUID, body: ResetPasswordIn, user: CurrentUser, db: DB):
    from datetime import UTC, datetime

    _org(db, user, org_id)
    m = db.scalar(select(OrganizationMembership).where(OrganizationMembership.organization_id == org_id,
                                                       OrganizationMembership.user_id == user_id))
    if not m:
        raise NotFound("Member not found.")
    target = db.get(User, user_id)
    if not target:
        raise NotFound("User not found.")
    target.password_hash = hash_password(body.temporary_password)
    target.must_change_password = True
    sessions = db.scalars(select(RefreshSession).where(RefreshSession.user_id == user_id, RefreshSession.revoked_at.is_(None))).all()
    now = datetime.now(UTC)
    for sess in sessions:
        sess.revoked_at = now
    audit(db, user.id, org_id, "staff.password_reset", "user", user_id)
    db.commit()
    return {"user_id": str(user_id), "must_change_password": True}


# ---------- analytics + audit ----------
def _range(o: Organization, start: date | None, end: date | None) -> tuple[date, date, date]:
    today = local_service_date(o.timezone)
    end = end or today
    start = start or end - timedelta(days=6)
    if start > end or (end - start).days > 366:
        raise Conflict("Invalid date range.", code="invalid_range")
    return start, end, today


@router.get("/orgs/{org_id}/analytics")
def analytics(org_id: uuid.UUID, user: CurrentUser, db: DB, start: date | None = None, end: date | None = None):
    o = _org(db, user, org_id)
    s, e, today = _range(o, start, end)
    return org_analytics(db, org_id, o.timezone, s, e, today) | {"is_demo": o.is_demo}


@router.get("/orgs/{org_id}/analytics/export.csv")
def export_csv(org_id: uuid.UUID, user: CurrentUser, db: DB, start: date | None = None, end: date | None = None):
    o = _org(db, user, org_id)
    s, e, _ = _range(o, start, end)
    rows = db.execute(select(Token, Service.name, Department.name).join(Queue, Queue.id == Token.queue_id)
                      .join(Service, Service.id == Queue.service_id).join(Department)
                      .where(Department.organization_id == org_id, Token.service_date.between(s, e))
                      .order_by(Token.created_at)).all()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["token_number", "service_date", "department", "service", "status", "is_walk_in", "created_at", "called_at",
                "service_started_at", "completed_at"])
    for t, sn, dn in rows:  # no customer PII; formula-injection safe
        w.writerow([
            _csv_safe(t.token_number),
            _csv_safe(t.service_date),
            _csv_safe(dn),
            _csv_safe(sn),
            _csv_safe(t.status),
            _csv_safe("yes" if t.is_walk_in else "no"),
            _csv_safe(t.created_at),
            _csv_safe(t.called_at),
            _csv_safe(t.service_started_at),
            _csv_safe(t.completed_at),
        ])
    audit(db, user.id, org_id, "analytics.exported", "organization", org_id)
    db.commit()
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="queueless-{s}-{e}.csv"'})


@router.get("/orgs/{org_id}/audit-logs")
def audit_logs(
    org_id: uuid.UUID,
    user: CurrentUser,
    db: DB,
    limit: int = 50,
    offset: int = 0,
    action: str | None = None,
    q: str | None = None,
):
    _org(db, user, org_id)
    limit = min(max(limit, 1), 100)
    stmt = select(AuditLog, User.full_name).outerjoin(User, User.id == AuditLog.actor_id).where(AuditLog.organization_id == org_id)
    if action:
        stmt = stmt.where(AuditLog.action.startswith(action))
    if q and q.strip():
        needle = f"%{q.strip().lower()}%"
        stmt = stmt.where(func.lower(AuditLog.action).like(needle) | func.lower(AuditLog.resource_type).like(needle))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(stmt.order_by(AuditLog.created_at.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [{"id": a.id, "actor": n or "System", "action": a.action, "resource_type": a.resource_type,
                                       "resource_id": a.resource_id, "metadata": a.audit_metadata, "created_at": a.created_at}
                                      for a, n in rows]}


# ---------- operational readiness & Go Live ----------
def compute_readiness(db, org: Organization) -> dict:
    """Compute operational readiness checklist and customer-facing status without extra DB tables."""
    dept_count = db.scalar(
        select(func.count()).select_from(Department)
        .where(Department.organization_id == org.id, Department.status == "ACTIVE")
    ) or 0
    svc_count = db.scalar(
        select(func.count()).select_from(Service)
        .join(Department, Department.id == Service.department_id)
        .where(Department.organization_id == org.id, Department.status == "ACTIVE", Service.status == "ACTIVE")
    ) or 0
    ctr_count = db.scalar(
        select(func.count()).select_from(ServiceCounter)
        .join(Department, Department.id == ServiceCounter.department_id)
        .where(Department.organization_id == org.id, ServiceCounter.status != "ARCHIVED")
    ) or 0
    staff_count = db.scalar(
        select(func.count()).select_from(OrganizationMembership)
        .where(OrganizationMembership.organization_id == org.id, OrganizationMembership.status == "ACTIVE")
    ) or 0
    checks = [
        {"key": "org_info", "label": "Organization name & category confirmed", "passed": bool(org.name and org.organization_type)},
        {"key": "address", "label": "Physical address confirmed", "passed": bool(org.physical_address and len(org.physical_address.strip()) >= 8)},
        {"key": "entrance_pin", "label": "Customer entrance pin confirmed", "passed": org.latitude is not None and org.longitude is not None},
        {"key": "public_contact", "label": "Public contact phone configured", "passed": bool(org.is_demo or (org.contact_phone and org.contact_phone.strip()))},
        {"key": "department", "label": "At least one active department", "passed": dept_count >= 1},
        {"key": "service", "label": "At least one active service & queue", "passed": svc_count >= 1},
        {"key": "counter", "label": "At least one eligible service counter", "passed": ctr_count >= 1},
        {"key": "staff", "label": "At least one active staff/admin member", "passed": staff_count >= 1},
    ]
    ready = all(c["passed"] for c in checks) and org.verification_status == "VERIFIED" and org.status != "SUSPENDED"
    if org.status == "SUSPENDED":
        customer_state = "SUSPENDED"
    elif org.verification_status != "VERIFIED":
        customer_state = "PENDING_VERIFICATION"
    elif org.status == "ACTIVE":
        customer_state = "VERIFIED_AND_OPERATIONAL"
    elif ready:
        customer_state = "READY_TO_GO_LIVE"
    else:
        customer_state = "VERIFIED_SETUP_INCOMPLETE"
    return {
        "organization_id": str(org.id),
        "verification_status": org.verification_status,
        "status": org.status,
        "is_live": org.verification_status == "VERIFIED" and org.status == "ACTIVE",
        "ready": ready,
        "customer_state": customer_state,
        "checks": checks,
    }


@router.get("/orgs/{org_id}/readiness")
def get_readiness(org_id: uuid.UUID, user: CurrentUser, db: DB):
    org = _org(db, user, org_id)
    return compute_readiness(db, org)


@router.post("/orgs/{org_id}/go-live")
def go_live(org_id: uuid.UUID, user: CurrentUser, db: DB):
    org = _org(db, user, org_id)
    if org.status == "SUSPENDED":
        raise Conflict("Suspended organizations cannot go live.", code="org_suspended")
    if org.verification_status != "VERIFIED":
        raise Conflict("Organization must be verified by a platform administrator before going live.", code="org_unverified")
    report = compute_readiness(db, org)
    missing = [c["label"] for c in report["checks"] if not c["passed"]]
    if missing:
        raise Conflict(f"Complete setup before going live: {', '.join(missing)}.", code="setup_incomplete",
                       details={"missing": missing})
    org.status = "ACTIVE"
    audit(db, user.id, org_id, "organization.went_live", "organization", org_id)
    _invalidate(db)
    db.commit()
    return compute_readiness(db, org)


@router.post("/orgs/{org_id}/pause-bookings")
def pause_bookings(org_id: uuid.UUID, user: CurrentUser, db: DB):
    org = _org(db, user, org_id)
    if org.status == "SUSPENDED":
        raise Conflict("Organization is suspended.", code="org_suspended")
    org.status = "INACTIVE"
    audit(db, user.id, org_id, "organization.bookings_paused", "organization", org_id)
    _invalidate(db)
    db.commit()
    return compute_readiness(db, org)


# ---------- secure single-use staff invitations (24h TTL, SHA-256 hashed) ----------
class StaffInviteIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    role: Literal["STAFF", "ADMIN"] = "STAFF"
    department_id: uuid.UUID | None = None


@router.post("/orgs/{org_id}/invitations", status_code=201)
def create_invitation(org_id: uuid.UUID, body: StaffInviteIn, user: CurrentUser, db: DB):
    """Generate a cryptographically secure, 24h, single-use invitation link (manual copy fallback)."""
    import hashlib
    import secrets
    from datetime import UTC, datetime

    from app.infrastructure.redis_client import cache_get, cache_set

    org = _org(db, user, org_id)
    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    invite_id = str(uuid.uuid4())
    now = datetime.now(UTC)
    expires_at = (now + timedelta(hours=24)).isoformat()
    record = {
        "id": invite_id,
        "token_hash": token_hash,
        "organization_id": str(org.id),
        "organization_name": org.name,
        "full_name": body.full_name.strip(),
        "email": body.email.lower(),
        "role": body.role,
        "department_id": str(body.department_id) if body.department_id else None,
        "status": "PENDING",
        "created_at": now.isoformat(),
        "expires_at": expires_at,
        "created_by": str(user.id),
    }
    cache_set(f"invite:tok:{token_hash}", record, 86400)
    index_key = f"invite:org:{org.id}"
    existing = cache_get(index_key) or []
    existing.append({k: v for k, v in record.items() if k != "token_hash"})
    cache_set(index_key, existing[-50:], 86400 * 7)
    audit(db, user.id, org_id, "staff.invited", "invitation", invite_id, email=body.email.lower(), role=body.role)
    db.commit()
    return {
        "id": invite_id,
        "email": record["email"],
        "full_name": record["full_name"],
        "role": record["role"],
        "status": "PENDING",
        "expires_at": expires_at,
        "invite_path": f"/register?invite={raw_token}",
        "email_delivery": "manual_copy_fallback",
    }


@router.get("/orgs/{org_id}/invitations")
def list_invitations(org_id: uuid.UUID, user: CurrentUser, db: DB):
    from app.infrastructure.redis_client import cache_get

    _org(db, user, org_id)
    return {"items": cache_get(f"invite:org:{org_id}") or []}


@router.delete("/orgs/{org_id}/invitations/{invite_id}")
def revoke_invitation(org_id: uuid.UUID, invite_id: str, user: CurrentUser, db: DB):
    from app.infrastructure.redis_client import cache_get, cache_set

    _org(db, user, org_id)
    index_key = f"invite:org:{org_id}"
    items = cache_get(index_key) or []
    found = False
    for it in items:
        if it.get("id") == invite_id and it.get("status") == "PENDING":
            it["status"] = "REVOKED"
            found = True
    if not found:
        raise NotFound("Pending invitation not found.")
    cache_set(index_key, items, 86400 * 7)
    audit(db, user.id, org_id, "staff.invitation_revoked", "invitation", invite_id)
    db.commit()
    return {"id": invite_id, "status": "REVOKED"}

