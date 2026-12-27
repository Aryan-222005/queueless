"""Dedicated Claim Venue workflow for onboarding real OpenStreetMap establishments.

Separate from generic organization registration:
  * Preserves OSM element type, canonical OSM ID, and source metadata.
  * Validates authorization declaration and establishment coordinates server-side.
  * Prevents duplicate active claims (PENDING or APPROVED) via partial unique index.
  * All claims remain PENDING until approved by a verified platform administrator.
"""

import re
import uuid
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api.deps import DB, CurrentUser
from app.core.errors import Conflict, Forbidden, NotFound
from app.infrastructure.redis_client import cache_delete_prefix
from app.models import Organization, OrganizationMembership, VenueClaim
from app.services.notifications import audit

router = APIRouter(prefix="/claims", tags=["claims"])

ALLOWED_CATEGORIES = ("HEALTHCARE", "HOSPITAL", "BANK", "EDUCATION", "UNIVERSITY", "GOVERNMENT", "OFFICE", "OTHER")


class ClaimVenueIn(BaseModel):
    osm_element_type: Literal["node", "way", "relation"]
    osm_id: str = Field(min_length=3, max_length=64, pattern=r"^(node|way|relation)/\d+$")
    source: str = Field("openstreetmap", max_length=32)
    organization_name: str = Field(min_length=2, max_length=180)
    category: Literal["HEALTHCARE", "HOSPITAL", "BANK", "EDUCATION", "UNIVERSITY", "GOVERNMENT", "OFFICE", "OTHER"]
    subcategory: str | None = Field(None, max_length=64)
    physical_address: str | None = Field(None, max_length=350)
    city: str | None = Field(None, max_length=120)
    state: str | None = Field(None, max_length=120)
    postal_code: str | None = Field(None, max_length=32)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    phone: str | None = Field(None, max_length=64)
    website: str | None = Field(None, max_length=300)
    representative_name: str = Field(min_length=2, max_length=120)
    designation: str = Field(min_length=2, max_length=120)
    official_email: EmailStr
    contact_phone: str = Field(min_length=6, max_length=32)
    authorization_declared: bool


class ReviewClaimIn(BaseModel):
    decision: Literal["APPROVED", "REJECTED"]


def _serialize(c: VenueClaim) -> dict:
    return {
        "id": str(c.id),
        "osm_element_type": c.osm_element_type,
        "osm_id": c.osm_id,
        "source": c.source,
        "organization_name": c.organization_name,
        "category": c.category,
        "subcategory": c.subcategory,
        "physical_address": c.physical_address,
        "city": c.city,
        "state": c.state,
        "postal_code": c.postal_code,
        "latitude": c.latitude,
        "longitude": c.longitude,
        "phone": c.phone,
        "website": c.website,
        "representative_name": c.representative_name,
        "designation": c.designation,
        "official_email": c.official_email,
        "contact_phone": c.contact_phone,
        "status": c.status,
        "organization_id": str(c.organization_id) if c.organization_id else None,
        "created_at": c.created_at,
    }


@router.post("", status_code=201)
def submit_claim(body: ClaimVenueIn, user: CurrentUser, db: DB):
    if not body.authorization_declared:
        raise Conflict("You must confirm authorization to represent this establishment.", code="authorization_required")
    if not body.osm_id.startswith(f"{body.osm_element_type}/"):
        raise Conflict("OSM element type does not match OSM identifier.", code="osm_id_mismatch")

    existing_org = db.scalar(
        select(Organization.id).where(Organization.osm_id == body.osm_id, Organization.verification_status == "VERIFIED")
    )
    if existing_org:
        raise Conflict("This establishment is already a verified participating venue.", code="already_claimed")

    claim = VenueClaim(
        osm_element_type=body.osm_element_type,
        osm_id=body.osm_id,
        source=body.source,
        organization_name=body.organization_name.strip(),
        category=body.category,
        subcategory=body.subcategory.strip() if body.subcategory else None,
        physical_address=body.physical_address.strip() if body.physical_address else None,
        city=body.city.strip() if body.city else None,
        state=body.state.strip() if body.state else None,
        postal_code=body.postal_code.strip() if body.postal_code else None,
        latitude=body.latitude,
        longitude=body.longitude,
        phone=body.phone.strip() if body.phone else None,
        website=body.website.strip() if body.website else None,
        representative_name=body.representative_name.strip(),
        designation=body.designation.strip(),
        official_email=body.official_email.lower(),
        contact_phone=body.contact_phone.strip(),
        authorization_declared=True,
        status="PENDING",
        submitted_by=user.id,
    )
    db.add(claim)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise Conflict("An active claim already exists for this establishment.", code="duplicate_claim") from exc

    audit(db, user.id, None, "venue_claim.submitted", "venue_claim", claim.id, osm_id=claim.osm_id)
    db.commit()
    return _serialize(claim) | {
        "message": "Claim submitted and pending administrator verification. Live queues will activate only after approval."
    }


@router.get("/mine")
def my_claims(user: CurrentUser, db: DB):
    rows = db.scalars(
        select(VenueClaim).where(VenueClaim.submitted_by == user.id).order_by(VenueClaim.created_at.desc())
    ).all()
    return {"items": [_serialize(c) for c in rows]}


@router.post("/{claim_id}/review")
def review_claim(claim_id: uuid.UUID, body: ReviewClaimIn, user: CurrentUser, db: DB):
    """Approve or reject a pending venue claim. Only verified platform admins may review."""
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
        raise Forbidden("Only verified administrators can review venue claims.")

    claim = db.scalar(select(VenueClaim).where(VenueClaim.id == claim_id).with_for_update())
    if not claim:
        raise NotFound("Venue claim not found.")
    if claim.status != "PENDING":
        raise Conflict(f"Claim has already been {claim.status.lower()}.", code="already_reviewed")

    claim.status = body.decision
    claim.reviewed_by = user.id
    claim.reviewed_at = datetime.now(UTC)

    if body.decision == "APPROVED":
        base_slug = re.sub(r"[^a-z0-9]+", "-", claim.organization_name.lower()).strip("-")[:50] or "venue"
        addr_parts = [p for p in (claim.physical_address, claim.city, claim.state, claim.postal_code) if p]
        org = Organization(
            name=claim.organization_name,
            slug=f"{base_slug}-{uuid.uuid4().hex[:6]}",
            organization_type=claim.category,
            physical_address=", ".join(addr_parts) if addr_parts else claim.organization_name,
            locality=claim.city,
            latitude=claim.latitude,
            longitude=claim.longitude,
            timezone="Asia/Kolkata",
            contact_phone=claim.phone or claim.contact_phone,
            website=claim.website,
            osm_id=claim.osm_id,
            source=claim.source,
            status="ACTIVE",
            is_demo=False,
            verification_status="VERIFIED",
            submitted_by=claim.submitted_by,
        )
        db.add(org)
        db.flush()
        claim.organization_id = org.id
        db.add(OrganizationMembership(organization_id=org.id, user_id=claim.submitted_by, role="ADMIN", status="ACTIVE"))
        audit(db, user.id, org.id, "venue_claim.approved", "venue_claim", claim.id, osm_id=claim.osm_id)
    else:
        audit(db, user.id, None, "venue_claim.rejected", "venue_claim", claim.id, osm_id=claim.osm_id)

    db.commit()
    cache_delete_prefix("orgs:")
    return _serialize(claim)
