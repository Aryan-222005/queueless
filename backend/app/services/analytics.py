"""Organization analytics computed from tokens/token timestamps (never fabricated).

Definitions (tokens whose service_date is within [start, end], organization-local):
  avg_wait_minutes     mean(called_at - created_at)          over tokens with called_at
  median_wait_minutes  median of the same population
  avg_service_minutes  mean(completed_at - service_started_at) over COMPLETED tokens
  completed/cancelled/no_show/expired  counts by final status
  no_show_rate         NO_SHOW / (COMPLETED + NO_SHOW)          (tokens that were called and resolved)
  current_waiting      WAITING tokens for today (live)
  peak_hours           tokens created per organization-local hour
"""

import uuid
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Department, Queue, Service, Token


def _scope(org_id: uuid.UUID, start: date, end: date):
    return (
        select(Token)
        .join(Queue, Queue.id == Token.queue_id).join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id)
        .where(Department.organization_id == org_id, Token.service_date >= start, Token.service_date <= end)
    )


def org_analytics(db: Session, org_id: uuid.UUID, tz: str, start: date, end: date, today: date) -> dict:
    base = _scope(org_id, start, end).subquery()
    wait = func.extract("epoch", base.c.called_at - base.c.created_at) / 60
    svc = func.extract("epoch", base.c.completed_at - base.c.service_started_at) / 60
    row = db.execute(select(
        func.count(),
        func.avg(wait).filter(base.c.called_at.is_not(None)),
        func.percentile_cont(0.5).within_group(wait).filter(base.c.called_at.is_not(None)),
        func.avg(svc).filter(base.c.status == "COMPLETED"),
        func.count().filter(base.c.status == "COMPLETED"),
        func.count().filter(base.c.status == "CANCELLED"),
        func.count().filter(base.c.status == "NO_SHOW"),
        func.count().filter(base.c.status == "EXPIRED"),
    ).select_from(base)).one()
    total, avg_w, med_w, avg_s, completed, cancelled, no_show, expired = row
    resolved = completed + no_show

    dept_rows = db.execute(
        select(Department.name, func.count(Token.id),
               func.avg(func.extract("epoch", Token.called_at - Token.created_at) / 60),
               func.count(Token.id).filter(Token.status == "COMPLETED"))
        .select_from(Token).join(Queue, Queue.id == Token.queue_id).join(Service, Service.id == Queue.service_id)
        .join(Department, Department.id == Service.department_id)
        .where(Department.organization_id == org_id, Token.service_date >= start, Token.service_date <= end)
        .group_by(Department.name).order_by(Department.name)
    ).all()

    local_hour = func.extract("hour", func.timezone(tz, base.c.created_at))
    hours = {int(k): v for k, v in db.execute(select(local_hour, func.count()).select_from(base).group_by(local_hour)).all()}

    daily = db.execute(
        select(base.c.service_date, func.count(), func.count().filter(base.c.status == "COMPLETED"))
        .select_from(base).group_by(base.c.service_date).order_by(base.c.service_date)
    ).all()

    current = db.scalar(
        select(func.count()).select_from(_scope(org_id, today, today).where(Token.status == "WAITING").subquery())
    )
    r = lambda v: round(float(v), 1) if v is not None else None  # noqa: E731
    return {
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "total_tokens": total, "avg_wait_minutes": r(avg_w), "median_wait_minutes": r(med_w),
        "avg_service_minutes": r(avg_s), "completed": completed, "cancelled": cancelled, "no_show": no_show,
        "expired": expired, "no_show_rate": round(no_show / resolved, 3) if resolved else None,
        "current_waiting": current,
        "departments": [{"name": n, "tokens": c, "avg_wait_minutes": r(w), "completed": done} for n, c, w, done in dept_rows],
        "peak_hours": [{"hour": h, "tokens": int(hours.get(h, 0))} for h in range(6, 22)],
        "daily": [{"date": d.isoformat(), "tokens": c, "completed": done} for d, c, done in daily],
    }
