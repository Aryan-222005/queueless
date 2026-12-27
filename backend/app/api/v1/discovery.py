import uuid
from datetime import UTC, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.api.deps import DB
from app.core.config import get_settings
from app.core.industries import INDUSTRIES
from app.infrastructure.redis_client import cache_get, cache_set
from app.models import Department, Organization, Service
from app.services.queue_read import queue_summary
from app.services.routing import haversine_m, supported_profiles

router = APIRouter(tags=["discovery"])
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def is_open_now(hours: dict, tz: str, now: datetime | None = None) -> bool:
    local = (now or datetime.now(UTC)).astimezone(ZoneInfo(tz))
    span = (hours or {}).get(DAYS[local.weekday()])
    if not span:
        return False
    hhmm = local.strftime("%H:%M")
    return span[0] <= hhmm < span[1]


def org_structure(db, org_id: uuid.UUID | None = None) -> list[dict]:
    """Static org → department → service → queue tree. Cached 5 min; invalidated on admin edits."""
    key = f"orgs:tree:{org_id or 'all'}"
    cached = cache_get(key)
    if cached is not None:
        return cached
    stmt = (
        select(Organization)
        .where(Organization.status == "ACTIVE")
        .options(selectinload(Organization.departments).selectinload(Department.services).selectinload(Service.queues))
        .order_by(Organization.name)
    )
    if org_id:
        stmt = stmt.where(Organization.id == org_id)
    out = []
    for org in db.scalars(stmt).all():
        services = []
        for d in org.departments:
            if d.status != "ACTIVE":
                continue
            for s in d.services:
                if s.status != "ACTIVE" or not s.queues:
                    continue
                q = s.queues[0]
                services.append({
                    "service_id": str(s.id), "name": s.name, "code": s.service_code, "description": s.description,
                    "config": s.service_configuration or {}, "department": d.name, "department_id": str(d.id),
                    "location_note": d.location_note, "hours": d.operating_hours, "queue_id": str(q.id),
                })
        out.append({
            "id": str(org.id), "name": org.name, "slug": org.slug, "type": org.organization_type,
            "description": org.description, "address": org.physical_address, "locality": org.locality,
            "latitude": org.latitude, "longitude": org.longitude, "timezone": org.timezone, "is_demo": org.is_demo,
            "contact_phone": org.contact_phone, "services": services,
        })
    cache_set(key, out, 300)
    return out


def hydrate(db, org: dict, lat: float | None, lng: float | None) -> dict:
    from app.models import Queue

    services = []
    for s in org["services"]:
        queue = db.get(Queue, uuid.UUID(s["queue_id"]))
        summ = queue_summary(db, queue, org["timezone"])
        services.append(s | {"summary": summ, "open_now": is_open_now(s["hours"], org["timezone"]) and summ["status"] == "OPEN"})
    distance = None
    if lat is not None and lng is not None and org["latitude"] is not None:
        distance = round(haversine_m(lat, lng, org["latitude"], org["longitude"]))
    return org | {"services": services, "straight_line_distance_m": distance,
                  "open_now": any(s["open_now"] for s in services)}


@router.get("/organizations")
def list_organizations(
    db: DB,
    type: str | None = Query(None, description="HOSPITAL | BANK | UNIVERSITY | GOVERNMENT | OTHER"),
    q: str | None = Query(None, max_length=80),
    lat: float | None = Query(None, ge=-90, le=90),
    lng: float | None = Query(None, ge=-180, le=180),
    sort: Literal["name", "distance", "wait"] = "name",
):
    orgs = org_structure(db)
    if type:
        orgs = [o for o in orgs if o["type"] == type]
    if q:
        needle = q.lower().strip()
        filtered = []
        for o in orgs:
            if needle in o["name"].lower() or needle in (o["locality"] or "").lower():
                filtered.append(o)
                continue
            matched = [s for s in o["services"] if needle in s["name"].lower() or needle in s["department"].lower()
                       or needle in str(s["config"].get("provider_name", "")).lower()]
            if matched:
                filtered.append(o | {"services": matched})
        orgs = filtered
    items = [hydrate(db, o, lat, lng) for o in orgs]
    if sort == "distance":
        items.sort(key=lambda o: (o["straight_line_distance_m"] is None, o["straight_line_distance_m"] or 0))
    elif sort == "wait":
        def best(o):
            waits = [s["summary"]["estimated_wait_minutes"] for s in o["services"] if s["summary"]["estimated_wait_minutes"] is not None]
            return (not waits, min(waits) if waits else 0)
        items.sort(key=best)
    return {"items": items, "total": len(items)}


@router.get("/organizations/{org_id}")
def get_organization(org_id: uuid.UUID, db: DB):
    from app.core.errors import NotFound

    orgs = org_structure(db, org_id)
    if not orgs:
        raise NotFound("Organization not found.")
    return hydrate(db, orgs[0], None, None)


@router.get("/meta")
def meta():
    s = get_settings()
    return {
        "industries": INDUSTRIES,
        "routing": {"provider": s.routing_provider, "profiles": supported_profiles(),
                    "is_simulated": s.routing_provider == "simulation", "traffic_aware": False},
    }
