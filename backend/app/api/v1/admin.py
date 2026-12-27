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
    AuditLog,
    CounterAssignment,
    Department,
    NotificationPreference,
    Organization,
    OrganizationMembership,
    Queue,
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
    status: Literal["ACTIVE", "INACTIVE"] = "ACTIVE"


class ServiceIn(BaseModel):
    department_id: uuid.UUID
    name: str = Field(min_length=2, max_length=120)
    service_code: str = Field(min_length=2, max_length=6, pattern=r"^[A-Z0-9]+$")
    description: str | None = Field(None, max_length=500)
    service_configuration: dict = Field(default_factory=dict)
    status: Literal["ACTIVE", "INACTIVE"] = "ACTIVE"
    # queue settings (one queue per service in this MVP)
    maximum_capacity: int = Field(100, ge=1, le=2000)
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
    rows = db.execute(select(Organization).join(OrganizationMembership)
                      .where(OrganizationMembership.user_id == user.id, OrganizationMembership.role == "ADMIN")).scalars().all()
    return {"items": [{"id": str(o.id), "name": o.name, "type": o.organization_type} for o in rows]}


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
        .where(Department.organization_id == org_id)
        .order_by(Department.name, Service.name)
    ).all()
    counters = db.scalars(select(ServiceCounter).join(Department).where(Department.organization_id == org_id)).all()
    today = local_service_date(o.timezone)
    return {
        "organization": {"id": str(o.id), "name": o.name, "type": o.organization_type, "is_demo": o.is_demo, "timezone": o.timezone},
        "active_departments": len({d.id for _, _, d in queues if d.status == "ACTIVE"}),
        "active_queues": sum(1 for q, _, _ in queues if q.status == "OPEN"),
        "open_counters": sum(1 for c in counters if c.status == "OPEN"), "total_counters": len(counters),
        "queues": [{"id": str(q.id), "name": q.name, "service": s.name, "department": d.name,
                    "summary": queue_summary(db, q, o.timezone)} for q, s, d in queues],
        "today": org_analytics(db, org_id, o.timezone, today, today, today),
    }


# ---------- departments ----------
@router.get("/orgs/{org_id}/departments")
def list_departments(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.scalars(select(Department).where(Department.organization_id == org_id).order_by(Department.name)).all()
    return {"items": [{c.name: getattr(d, c.key) for c in Department.__table__.columns} for d in rows]}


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
    audit(db, user.id, org_id, "department.created", "department", d.id)
    _invalidate(db)
    db.commit()
    return {"id": str(d.id)}


@router.put("/orgs/{org_id}/departments/{dept_id}")
def update_department(org_id: uuid.UUID, dept_id: uuid.UUID, body: DeptIn, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    d = _dept_in_org(db, org_id, dept_id)
    for k, v in body.model_dump().items():
        setattr(d, k, v)
    audit(db, user.id, org_id, "department.updated", "department", d.id)
    _invalidate(db)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("Department code already used.", code="duplicate_code") from exc
    return {"id": str(d.id)}


# ---------- services + queues ----------
def _service_out(s: Service, q: Queue, d: Department) -> dict:
    cfg = q.priority_configuration or {}
    return {"id": str(s.id), "department_id": str(d.id), "department": d.name, "name": s.name, "service_code": s.service_code,
            "description": s.description, "service_configuration": s.service_configuration, "status": s.status,
            "queue": {"id": str(q.id), "name": q.name, "status": q.status, "token_prefix": q.token_prefix,
                      "maximum_capacity": q.maximum_capacity, "default_service_duration": q.default_service_duration,
                      "check_in_buffer": q.check_in_buffer, "no_show_grace_period": q.no_show_grace_period,
                      "requires_check_in": q.requires_check_in, "priority_enabled": bool(cfg.get("enabled")),
                      "priority_categories": cfg.get("categories", []), "priority_max_consecutive": cfg.get("max_consecutive", 2)}}


def _apply_queue(q: Queue, body: ServiceIn) -> None:
    q.maximum_capacity, q.default_service_duration = body.maximum_capacity, body.default_service_duration
    q.check_in_buffer, q.no_show_grace_period = body.check_in_buffer, body.no_show_grace_period
    q.requires_check_in = body.requires_check_in
    q.priority_configuration = {"enabled": body.priority_enabled, "categories": body.priority_categories,
                                "max_consecutive": body.priority_max_consecutive}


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
    audit(db, user.id, org_id, "counter.created", "counter", c.id)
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
    audit(db, user.id, org_id, "counter.updated", "counter", c.id)
    _invalidate(db)
    db.commit()
    return {"id": str(c.id)}


# ---------- staff ----------
@router.get("/orgs/{org_id}/staff")
def list_staff(org_id: uuid.UUID, user: CurrentUser, db: DB):
    _org(db, user, org_id)
    rows = db.execute(select(OrganizationMembership, User).join(User)
                      .where(OrganizationMembership.organization_id == org_id).order_by(User.full_name)).all()
    return {"items": [{"user_id": str(u.id), "full_name": u.full_name, "email": u.email, "role": m.role,
                       "status": m.status} for m, u in rows]}


@router.post("/orgs/{org_id}/staff", status_code=201)
def create_staff(org_id: uuid.UUID, body: StaffIn, user: CurrentUser, db: DB):
    """Creates a new account (or attaches an existing one) with a role in *this* organization only."""
    _org(db, user, org_id)
    email = body.email.lower()
    u = db.scalar(select(User).where(User.email == email))
    if u is None:
        u = User(full_name=body.full_name, email=email, password_hash=hash_password(body.password))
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
    _org(db, user, org_id)
    if user_id == user.id:
        raise Conflict("You cannot change your own access.", code="self_change")
    m = db.scalar(select(OrganizationMembership).where(OrganizationMembership.organization_id == org_id,
                                                       OrganizationMembership.user_id == user_id))
    if not m:
        raise NotFound("Member not found.")
    m.status = status
    audit(db, user.id, org_id, f"staff.{status.lower()}", "user", user_id)
    db.commit()
    return {"user_id": str(user_id), "status": status}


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
    w.writerow(["token_number", "service_date", "department", "service", "status", "created_at", "called_at",
                "service_started_at", "completed_at"])
    for t, sn, dn in rows:  # no customer PII in exports
        w.writerow([t.token_number, t.service_date, dn, sn, t.status, t.created_at, t.called_at, t.service_started_at, t.completed_at])
    audit(db, user.id, org_id, "analytics.exported", "organization", org_id)
    db.commit()
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="queueless-{s}-{e}.csv"'})


@router.get("/orgs/{org_id}/audit-logs")
def audit_logs(org_id: uuid.UUID, user: CurrentUser, db: DB, limit: int = 50, offset: int = 0, action: str | None = None):
    _org(db, user, org_id)
    limit = min(max(limit, 1), 100)
    stmt = select(AuditLog, User.full_name).outerjoin(User, User.id == AuditLog.actor_id).where(AuditLog.organization_id == org_id)
    if action:
        stmt = stmt.where(AuditLog.action.startswith(action))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.execute(stmt.order_by(AuditLog.created_at.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [{"id": a.id, "actor": n or "System", "action": a.action, "resource_type": a.resource_type,
                                       "resource_id": a.resource_id, "metadata": a.audit_metadata, "created_at": a.created_at}
                                      for a, n in rows]}
