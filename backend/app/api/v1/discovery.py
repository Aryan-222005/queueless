import re
import uuid
from datetime import UTC, datetime
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.api.deps import DB, CurrentUser, client_ip, rate_limit
from app.core.config import get_settings
from app.core.errors import Conflict, Forbidden, NotFound
from app.core.industries import INDUSTRIES, canonical_category
from app.infrastructure.redis_client import cache_delete_prefix, cache_get, cache_set
from app.models import Department, Organization, OrganizationMembership, Queue, Service
from app.services.notifications import audit
from app.services.places import discover_nearby_places, reverse_geocode, search_locations
from app.services.queue_read import queue_summary
from app.services.routing import RoutingUnavailable, get_route, haversine_m, supported_profiles

router = APIRouter(tags=["discovery"])
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


class RoutePreviewIn(BaseModel):
    origin_lat: float = Field(ge=-90, le=90)
    origin_lng: float = Field(ge=-180, le=180)
    dest_lat: float = Field(ge=-90, le=90)
    dest_lng: float = Field(ge=-180, le=180)
    profile: Literal["driving", "walking", "cycling"] = "driving"


class RegisterOrgIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    organization_type: Literal["HEALTHCARE", "HOSPITAL", "BANK", "GOVERNMENT", "UTILITIES", "EDUCATION", "UNIVERSITY", "SERVICE_CENTRE", "OFFICE", "OTHER"]
    description: str | None = Field(None, max_length=800)
    physical_address: str = Field(min_length=5, max_length=300)
    locality: str | None = Field(None, max_length=120)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    timezone: str = Field("Asia/Kolkata", max_length=64)
    contact_phone: str | None = Field(None, max_length=32)
    website: str | None = Field(None, max_length=300)


class VerifyOrgIn(BaseModel):
    decision: Literal["VERIFIED", "REJECTED"]


def is_open_now(hours: dict, tz: str, now: datetime | None = None) -> bool:
    local = (now or datetime.now(UTC)).astimezone(ZoneInfo(tz))
    span = (hours or {}).get(DAYS[local.weekday()])
    if not span:
        return False
    hhmm = local.strftime("%H:%M")
    return span[0] <= hhmm < span[1]


def org_structure(db, org_id: uuid.UUID | None = None, *, include_demo: bool = False) -> list[dict]:
    """Static verified org -> department -> service -> queue tree. Cached 5 min."""
    key = f"orgs:tree:{org_id or 'all'}:demo={int(include_demo)}"
    cached = cache_get(key)
    if cached is not None:
        return cached
    stmt = (
        select(Organization)
        .where(Organization.status == "ACTIVE", Organization.verification_status == "VERIFIED")
        .options(selectinload(Organization.departments).selectinload(Department.services).selectinload(Service.queues))
        .order_by(Organization.name)
    )
    if org_id:
        stmt = stmt.where(Organization.id == org_id)
    elif not include_demo:
        stmt = stmt.where(Organization.is_demo.is_(False))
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
            "venue_tier": "DEMO" if org.is_demo else "PARTICIPATING",
            "verification_status": org.verification_status,
            "description": org.description, "address": org.physical_address, "locality": org.locality,
            "latitude": org.latitude, "longitude": org.longitude, "timezone": org.timezone, "is_demo": org.is_demo,
            # Demo venues never expose real-world callable phone numbers
            "contact_phone": None if org.is_demo else org.contact_phone,
            "website": None if org.is_demo else org.website,
            "osm_id": org.osm_id,
            "services": services,
        })
    cache_set(key, out, 300)
    return out


def hydrate(db, org: dict, lat: float | None, lng: float | None) -> dict:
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
    type: str | None = Query(None, description="HEALTHCARE | BANK | EDUCATION | GOVERNMENT | OFFICE | OTHER"),
    q: str | None = Query(None, max_length=80),
    lat: float | None = Query(None, ge=-90, le=90),
    lng: float | None = Query(None, ge=-180, le=180),
    sort: Literal["name", "distance", "wait"] = "name",
    include_demo: bool = Query(False, description="Include fictional demo venues (explicit demo mode only)"),
):
    orgs = org_structure(db, include_demo=include_demo)
    if type:
        wanted = canonical_category(type)
        orgs = [o for o in orgs if canonical_category(o["type"]) == wanted]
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


@router.post("/organizations/register", status_code=201)
def register_organization(body: RegisterOrgIn, user: CurrentUser, db: DB):
    """Submit a real organization for verification. Cannot accept customer bookings until VERIFIED."""
    try:
        ZoneInfo(body.timezone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise Conflict("Unknown time zone.", code="invalid_timezone") from exc

    base_slug = re.sub(r"[^a-z0-9]+", "-", body.name.lower()).strip("-")[:50] or "org"
    slug = f"{base_slug}-{uuid.uuid4().hex[:6]}"
    org = Organization(
        name=body.name.strip(),
        slug=slug,
        organization_type=body.organization_type,
        description=body.description.strip() if body.description else None,
        physical_address=body.physical_address.strip(),
        locality=body.locality.strip() if body.locality else None,
        latitude=body.latitude,
        longitude=body.longitude,
        timezone=body.timezone,
        contact_phone=body.contact_phone.strip() if body.contact_phone else None,
        website=body.website.strip() if body.website else None,
        status="ACTIVE",
        is_demo=False,
        verification_status="PENDING",
        submitted_by=user.id,
    )
    db.add(org)
    db.flush()
    db.add(OrganizationMembership(organization_id=org.id, user_id=user.id, role="ADMIN", status="ACTIVE"))
    audit(db, user.id, org.id, "organization.registered", "organization", org.id, verification="PENDING")
    db.commit()
    return {
        "id": str(org.id),
        "name": org.name,
        "verification_status": org.verification_status,
        "message": "Organization submitted for verification. Live token booking activates once verified.",
    }


@router.get("/organizations/my-submissions")
def my_submissions(user: CurrentUser, db: DB):
    rows = db.scalars(
        select(Organization).where(Organization.submitted_by == user.id).order_by(Organization.created_at.desc())
    ).all()
    return {
        "items": [
            {
                "id": str(o.id),
                "name": o.name,
                "type": o.organization_type,
                "address": o.physical_address,
                "verification_status": o.verification_status,
                "created_at": o.created_at,
            }
            for o in rows
        ]
    }


@router.post("/organizations/{org_id}/verify")
def verify_organization(org_id: uuid.UUID, body: VerifyOrgIn, user: CurrentUser, db: DB):
    """Verification endpoint: requires an existing verified ADMIN account."""
    is_verified_admin = db.scalar(
        select(OrganizationMembership.id)
        .join(Organization, Organization.id == OrganizationMembership.organization_id)
        .where(
            OrganizationMembership.user_id == user.id,
            OrganizationMembership.role == "ADMIN",
            OrganizationMembership.status == "ACTIVE",
            Organization.verification_status == "VERIFIED",
        )
        .limit(1)
    )
    if not is_verified_admin:
        raise Forbidden("Only verified administrators can verify organization submissions.")
    org = db.get(Organization, org_id)
    if not org:
        raise NotFound("Organization not found.")
    org.verification_status = body.decision
    audit(db, user.id, org.id, f"organization.{body.decision.lower()}", "organization", org.id)
    db.commit()
    cache_delete_prefix("orgs:")
    return {"id": str(org.id), "name": org.name, "verification_status": org.verification_status}


@router.get("/organizations/{org_id}")
def get_organization(org_id: uuid.UUID, db: DB):
    orgs = org_structure(db, org_id, include_demo=True)
    if not orgs:
        raise NotFound("Organization not found.")
    return hydrate(db, orgs[0], None, None)


# ---------- Real-world OSM discovery & geocoding ----------
@router.get("/places/nearby")
def nearby_places(
    request: Request,
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    radius_m: int = Query(5000, ge=500, le=15000),
    type: str | None = Query(None),
    subcategory: str | None = Query(None, max_length=64),
    q: str | None = Query(None, max_length=80),
    fresh: bool = Query(False),
):
    rate_limit("places", client_ip(request), 30, 60)
    return discover_nearby_places(lat, lng, radius_m=radius_m, category=type, subcategory=subcategory, q=q, fresh=fresh)


@router.get("/places/reverse")
def reverse_place(
    request: Request,
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    fresh: bool = Query(False),
):
    rate_limit("geocode", client_ip(request), 30, 60)
    return reverse_geocode(lat, lng, fresh=fresh)


@router.get("/places/geocode")
def geocode_place(request: Request, q: str = Query(..., min_length=2, max_length=120)):
    rate_limit("geocode", client_ip(request), 30, 60)
    return search_locations(q)


class EnrichPlaceIn(BaseModel):
    name: str | None = Field(None, max_length=180)
    osm_id: str | None = Field(None, max_length=64)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    osm_tags: dict[str, str] = Field(default_factory=dict)


@router.post("/places/enrich")
def enrich_place(body: EnrichPlaceIn, request: Request, db: DB):
    """Enrich a selected establishment using its OWN coordinates (never customer coordinates)."""
    from app.services.enrichment import enrich_establishment

    rate_limit("enrich", client_ip(request), 20, 60)
    verified_org = None
    if body.osm_id:
        org = db.scalar(
            select(Organization).where(Organization.osm_id == body.osm_id, Organization.verification_status == "VERIFIED")
        )
        if org:
            verified_org = {
                "name": org.name,
                "address": org.physical_address,
                "locality": org.locality,
                "contact_phone": org.contact_phone,
                "website": org.website,
            }
    return enrich_establishment(
        latitude=body.latitude,
        longitude=body.longitude,
        osm_tags=body.osm_tags,
        verified_org=verified_org,
        name=body.name,
    )


@router.post("/routing/preview")
def route_preview(body: RoutePreviewIn, request: Request):
    """Public road-based route preview for discovery-only venues & pre-booking checks."""
    rate_limit("route_preview", client_ip(request), 30, 60)
    origin = (body.origin_lat, body.origin_lng)
    dest = (body.dest_lat, body.dest_lng)
    straight = round(haversine_m(*origin, *dest))
    try:
        route, cached = get_route(origin, dest, body.profile)
    except RoutingUnavailable as exc:
        return {"available": False, "reason": exc.reason, "straight_line_distance_m": straight}
    return {"available": True, "cached": cached, "straight_line_distance_m": straight, **route.__dict__}


@router.get("/meta")
def meta():
    s = get_settings()
    return {
        "industries": INDUSTRIES,
        "routing": {"provider": s.routing_provider, "profiles": supported_profiles(),
                    "is_simulated": s.routing_provider == "simulation", "traffic_aware": False},
    }
