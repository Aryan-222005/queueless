"""Platform Super-Admin API for reviewing venue claims, verifying/suspending organizations,
and inspecting platform-wide audit history."""

import uuid
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.deps import DB, CurrentUser
from app.api.v1.claims import ReviewClaimIn, apply_claim_review, serialize_claim
from app.core.errors import Forbidden, NotFound
from app.infrastructure.redis_client import cache_delete_prefix
from app.models import AuditLog, Organization, User, VenueClaim
from app.services.notifications import audit

router = APIRouter(prefix="/superadmin", tags=["superadmin"])


def _require_superadmin(user: User) -> None:
    if not user.is_superadmin:
        raise Forbidden("Platform super-administrator access required.")


class OrgModerationIn(BaseModel):
    verification_status: Literal["VERIFIED", "PENDING", "REJECTED"] | None = None
    status: Literal["ACTIVE", "INACTIVE", "SUSPENDED"] | None = None
    notes: str | None = Field(None, max_length=300)


@router.get("/claims")
def list_claims(user: CurrentUser, db: DB, status: str | None = Query(None)):
    _require_superadmin(user)
    stmt = select(VenueClaim).order_by(VenueClaim.created_at.desc())
    if status:
        stmt = stmt.where(VenueClaim.status == status)
    rows = db.scalars(stmt.limit(100)).all()
    return {"items": [serialize_claim(c, db) for c in rows]}


@router.post("/claims/{claim_id}/review")
def review_claim(claim_id: uuid.UUID, body: ReviewClaimIn, user: CurrentUser, db: DB):
    _require_superadmin(user)
    claim = db.scalar(select(VenueClaim).where(VenueClaim.id == claim_id).with_for_update())
    if not claim:
        raise NotFound("Venue claim not found.")
    return serialize_claim(apply_claim_review(db, claim, user, body.decision, body.review_notes), db)


@router.get("/organizations")
def list_all_organizations(user: CurrentUser, db: DB, include_demo: bool = Query(False)):
    _require_superadmin(user)
    stmt = select(Organization).order_by(Organization.created_at.desc())
    if not include_demo:
        stmt = stmt.where(Organization.is_demo.is_(False))
    rows = db.scalars(stmt.limit(100)).all()
    return {
        "items": [
            {
                "id": str(o.id),
                "name": o.name,
                "type": o.organization_type,
                "address": o.physical_address,
                "locality": o.locality,
                "status": o.status,
                "verification_status": o.verification_status,
                "is_demo": o.is_demo,
                "osm_id": o.osm_id,
                "contact_phone": o.contact_phone,
                "website": o.website,
                "created_at": o.created_at,
            }
            for o in rows
        ]
    }


@router.post("/organizations/{org_id}/moderate")
def moderate_organization(org_id: uuid.UUID, body: OrgModerationIn, user: CurrentUser, db: DB):
    _require_superadmin(user)
    org = db.get(Organization, org_id)
    if not org:
        raise NotFound("Organization not found.")
    if body.verification_status:
        org.verification_status = body.verification_status
    if body.status:
        org.status = body.status
    audit(
        db,
        user.id,
        org.id,
        "superadmin.org_moderated",
        "organization",
        org.id,
        verification_status=org.verification_status,
        status=org.status,
        notes=body.notes,
    )
    db.commit()
    cache_delete_prefix("orgs:")
    return {
        "id": str(org.id),
        "name": org.name,
        "status": org.status,
        "verification_status": org.verification_status,
    }


@router.get("/audit-logs")
def platform_audit_logs(user: CurrentUser, db: DB, limit: int = 50):
    _require_superadmin(user)
    limit = min(max(limit, 1), 100)
    rows = db.execute(
        select(AuditLog, User.full_name)
        .outerjoin(User, User.id == AuditLog.actor_id)
        .order_by(AuditLog.created_at.desc())
        .limit(limit)
    ).all()
    return {
        "items": [
            {
                "id": a.id,
                "actor": name or "System",
                "action": a.action,
                "resource_type": a.resource_type,
                "resource_id": a.resource_id,
                "metadata": a.audit_metadata,
                "created_at": a.created_at,
            }
            for a, name in rows
        ]
    }
