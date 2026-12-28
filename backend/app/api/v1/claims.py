"""Dedicated Claim Venue workflow for onboarding real OpenStreetMap establishments.

Separate from generic organization registration:
  * Requires complete physical address (>= 8 chars) and representative details.
  * Normalizes city capitalization and rejects demo emails as official emails.
  * Preserves original OSM metadata and audits representative modifications.
  * Prevents duplicate active claims (PENDING or APPROVED) via partial unique index.
  * Claims remain PENDING until approved by a platform super-administrator (or verified admin).
"""

import hashlib
import os
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api.deps import DB, CurrentUser
from app.core.config import get_settings
from app.core.errors import AppError, Conflict, Forbidden, NotFound
from app.infrastructure.redis_client import cache_delete_prefix
from app.models import Organization, OrganizationMembership, VenueClaim, VenueClaimDocument
from app.services.notifications import audit

router = APIRouter(prefix="/claims", tags=["claims"])

ALLOWED_DOC_SIGNATURES = {
    "application/pdf": (b"%PDF-", ".pdf"),
    "image/jpeg": (b"\xff\xd8\xff", ".jpg"),
    "image/png": (b"\x89PNG\r\n\x1a\n", ".png"),
}


class ClaimVenueIn(BaseModel):
    osm_element_type: Literal["node", "way", "relation"]
    osm_id: str = Field(min_length=3, max_length=64, pattern=r"^(node|way|relation)/\d+$")
    source: str = Field("openstreetmap", max_length=32)
    organization_name: str = Field(min_length=2, max_length=180)
    category: Literal["HEALTHCARE", "HOSPITAL", "BANK", "GOVERNMENT", "UTILITIES", "EDUCATION", "UNIVERSITY", "SERVICE_CENTRE", "OFFICE", "OTHER"]
    subcategory: str | None = Field(None, max_length=64)
    physical_address: str = Field(min_length=8, max_length=350)
    city: str | None = Field(None, max_length=120)
    district: str | None = Field(None, max_length=120)
    state: str | None = Field(None, max_length=120)
    postal_code: str | None = Field(None, max_length=32)
    country: str | None = Field("India", max_length=80)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    phone: str | None = Field(None, max_length=64)
    website: str | None = Field(None, max_length=300)
    establishment_email: str | None = Field(None, max_length=254)
    registration_number: str | None = Field(None, max_length=120)
    representative_name: str = Field(min_length=2, max_length=120)
    designation: str = Field(min_length=2, max_length=120)
    official_email: EmailStr
    contact_phone: str = Field(min_length=7, max_length=32, pattern=r"^[0-9+\-\s()]+$")
    supporting_evidence: str | None = Field(None, max_length=500)
    original_osm_metadata: dict = Field(default_factory=dict)
    authorization_declared: bool


class ReviewClaimIn(BaseModel):
    decision: Literal["UNDER_REVIEW", "APPROVED", "REJECTED", "CORRECTIONS_REQUESTED"]
    review_notes: str | None = Field(None, max_length=500)


def _norm_city(val: str | None) -> str | None:
    if not val or not val.strip():
        return None
    return " ".join(w.capitalize() for w in val.strip().split())


def serialize_claim(c: VenueClaim, db=None) -> dict:
    docs = []
    if db is not None:
        rows = db.scalars(
            select(VenueClaimDocument).where(VenueClaimDocument.claim_id == c.id).order_by(VenueClaimDocument.created_at)
        ).all()
        docs = [
            {
                "id": str(d.id),
                "doc_type": d.doc_type,
                "original_filename": d.original_filename,
                "content_type": d.content_type,
                "size_bytes": d.size_bytes,
                "created_at": d.created_at,
            }
            for d in rows
        ]
    return {
        "id": str(c.id),
        "reference_number": f"QLC-{str(c.id)[:8].upper()}",
        "osm_element_type": c.osm_element_type,
        "osm_id": c.osm_id,
        "source": c.source,
        "organization_name": c.organization_name,
        "category": c.category,
        "subcategory": c.subcategory,
        "physical_address": c.physical_address,
        "city": c.city,
        "district": c.district,
        "state": c.state,
        "postal_code": c.postal_code,
        "country": c.country,
        "latitude": c.latitude,
        "longitude": c.longitude,
        "phone": c.phone,
        "website": c.website,
        "establishment_email": c.establishment_email,
        "registration_number": c.registration_number,
        "representative_name": c.representative_name,
        "designation": c.designation,
        "official_email": c.official_email,
        "contact_phone": c.contact_phone,
        "supporting_evidence": c.supporting_evidence,
        "original_osm_metadata": c.original_osm_metadata or {},
        "documents": docs,
        "status": c.status,
        "review_notes": c.review_notes,
        "organization_id": str(c.organization_id) if c.organization_id else None,
        "created_at": c.created_at,
    }


def apply_claim_review(db, claim: VenueClaim, reviewer, decision: str, review_notes: str | None) -> VenueClaim:
    if claim.status not in ("PENDING", "UNDER_REVIEW", "CORRECTIONS_REQUESTED"):
        raise Conflict(f"Claim has already been {claim.status.lower()}.", code="already_reviewed")

    claim.status = decision
    claim.review_notes = review_notes.strip() if review_notes else None
    claim.reviewed_by = reviewer.id
    claim.reviewed_at = datetime.now(UTC)

    if decision == "APPROVED":
        base_slug = re.sub(r"[^a-z0-9]+", "-", claim.organization_name.lower()).strip("-")[:50] or "venue"
        addr_parts = [p for p in (claim.physical_address, claim.city, claim.state, claim.postal_code) if p]
        org = Organization(
            name=claim.organization_name,
            slug=f"{base_slug}-{uuid.uuid4().hex[:6]}",
            organization_type=claim.category,
            physical_address=", ".join(dict.fromkeys(addr_parts)) if addr_parts else claim.organization_name,
            locality=claim.city,
            latitude=claim.latitude,
            longitude=claim.longitude,
            timezone="Asia/Kolkata",
            contact_phone=claim.phone or claim.contact_phone,
            website=claim.website,
            osm_id=claim.osm_id,
            source=claim.source,
            status="INACTIVE",
            is_demo=False,
            verification_status="VERIFIED",
            submitted_by=claim.submitted_by,
        )
        db.add(org)
        db.flush()
        claim.organization_id = org.id
        db.add(OrganizationMembership(organization_id=org.id, user_id=claim.submitted_by, role="ADMIN", status="ACTIVE"))
        audit(db, reviewer.id, org.id, "venue_claim.approved", "venue_claim", claim.id, osm_id=claim.osm_id)
    else:
        audit(db, reviewer.id, None, f"venue_claim.{decision.lower()}", "venue_claim", claim.id,
              osm_id=claim.osm_id, notes=claim.review_notes)

    db.commit()
    cache_delete_prefix("orgs:")
    return claim


@router.post("", status_code=201)
def submit_claim(body: ClaimVenueIn, user: CurrentUser, db: DB):
    if not body.authorization_declared:
        raise Conflict("You must confirm authorization to represent this establishment.", code="authorization_required")
    if not body.osm_id.startswith(f"{body.osm_element_type}/"):
        raise Conflict("OSM element type does not match OSM identifier.", code="osm_id_mismatch")
    if body.official_email.lower().endswith("@demo.queueless.dev"):
        raise Conflict("Please enter an official organization email rather than a demo account email.", code="invalid_official_email")

    existing_org = db.scalar(
        select(Organization.id).where(Organization.osm_id == body.osm_id, Organization.verification_status == "VERIFIED")
    )
    if existing_org:
        raise Conflict("This establishment is already a verified participating venue.", code="already_claimed")

    norm_city = _norm_city(body.city)
    orig = body.original_osm_metadata or {}
    # Audit any representative modifications compared to original OSM metadata
    changes = {}
    for field, submitted_val in (
        ("name", body.organization_name.strip()),
        ("address", body.physical_address.strip()),
        ("city", norm_city),
        ("latitude", body.latitude),
        ("longitude", body.longitude),
    ):
        if field in orig and orig.get(field) != submitted_val:
            changes[field] = {"from": orig.get(field), "to": submitted_val}

    claim = VenueClaim(
        osm_element_type=body.osm_element_type,
        osm_id=body.osm_id,
        source=body.source,
        organization_name=body.organization_name.strip(),
        category=body.category,
        subcategory=body.subcategory.strip() if body.subcategory else None,
        physical_address=body.physical_address.strip(),
        city=norm_city,
        district=body.district.strip() if body.district else None,
        state=body.state.strip() if body.state else None,
        postal_code=body.postal_code.strip() if body.postal_code else None,
        country=body.country.strip() if body.country else "India",
        latitude=body.latitude,
        longitude=body.longitude,
        phone=body.phone.strip() if body.phone else None,
        website=body.website.strip() if body.website else None,
        establishment_email=body.establishment_email.strip() if body.establishment_email else None,
        registration_number=body.registration_number.strip() if body.registration_number else None,
        representative_name=body.representative_name.strip(),
        designation=body.designation.strip(),
        official_email=body.official_email.lower(),
        contact_phone=body.contact_phone.strip(),
        supporting_evidence=body.supporting_evidence.strip() if body.supporting_evidence else None,
        original_osm_metadata=orig,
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

    audit(db, user.id, None, "venue_claim.submitted", "venue_claim", claim.id, osm_id=claim.osm_id, changes=changes)
    db.commit()
    return serialize_claim(claim, db) | {
        "message": "Claim submitted and pending administrator verification. Live queues will activate only after manual approval."
    }


@router.get("/mine")
def my_claims(user: CurrentUser, db: DB):
    rows = db.scalars(
        select(VenueClaim).where(VenueClaim.submitted_by == user.id).order_by(VenueClaim.created_at.desc())
    ).all()
    return {"items": [serialize_claim(c, db) for c in rows]}


@router.post("/{claim_id}/documents", status_code=201)
async def upload_claim_document(
    claim_id: uuid.UUID,
    user: CurrentUser,
    db: DB,
    file: UploadFile = File(...),
    doc_type: str = Form("OTHER"),
):
    """Upload a private PDF/JPG/PNG supporting document with magic-byte & size checks."""
    claim = db.get(VenueClaim, claim_id)
    if not claim:
        raise NotFound("Venue claim not found.")
    if claim.submitted_by != user.id and not user.is_superadmin:
        raise Forbidden("You can only upload documents to your own claim.")

    settings = get_settings()
    max_bytes = settings.max_upload_mb * 1024 * 1024
    content = await file.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise AppError(f"File exceeds the {settings.max_upload_mb} MB limit.", code="file_too_large")
    if len(content) < 16:
        raise AppError("File is empty or corrupted.", code="invalid_file")

    # Verify magic bytes server-side (never trust client Content-Type or filename extension)
    matched_ct: str | None = None
    matched_ext = ""
    for ct, (sig, ext) in ALLOWED_DOC_SIGNATURES.items():
        if content.startswith(sig):
            matched_ct = ct
            matched_ext = ext
            break
    if not matched_ct:
        raise AppError("Only PDF, JPG, and PNG documents are accepted.", code="unsupported_file_type")

    safe_orig = re.sub(r"[^a-zA-Z0-9._-]+", "_", os.path.basename(file.filename or f"document{matched_ext}"))[:160]
    stored_name = f"{uuid.uuid4().hex}{matched_ext}"
    upload_root = Path(settings.upload_dir).resolve()
    upload_root.mkdir(parents=True, exist_ok=True)
    dest = (upload_root / stored_name).resolve()
    if upload_root not in dest.parents:
        raise AppError("Invalid storage path.", code="invalid_path")

    dest.write_bytes(content)
    doc = VenueClaimDocument(
        claim_id=claim.id,
        uploaded_by=user.id,
        doc_type=doc_type[:48],
        original_filename=safe_orig,
        stored_filename=stored_name,
        content_type=matched_ct,
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
    )
    db.add(doc)
    audit(db, user.id, None, "venue_claim.document_uploaded", "venue_claim_document", doc.id,
          claim_id=str(claim.id), content_type=matched_ct, size_bytes=len(content))
    db.commit()
    return {
        "id": str(doc.id),
        "doc_type": doc.doc_type,
        "original_filename": doc.original_filename,
        "content_type": doc.content_type,
        "size_bytes": doc.size_bytes,
    }


@router.get("/documents/{doc_id}")
def download_claim_document(doc_id: uuid.UUID, user: CurrentUser, db: DB):
    """Authorized private download for claim owner or platform super-admin only."""
    doc = db.get(VenueClaimDocument, doc_id)
    if not doc:
        raise NotFound("Document not found.")
    claim = db.get(VenueClaim, doc.claim_id)
    if not claim or (claim.submitted_by != user.id and not user.is_superadmin):
        raise Forbidden("You do not have permission to access this document.")

    upload_root = Path(get_settings().upload_dir).resolve()
    target = (upload_root / doc.stored_filename).resolve()
    if upload_root not in target.parents or not target.exists():
        raise NotFound("Document file is unavailable.")

    audit(db, user.id, None, "venue_claim.document_downloaded", "venue_claim_document", doc.id, claim_id=str(claim.id))
    db.commit()
    return FileResponse(
        path=str(target),
        media_type=doc.content_type,
        filename=doc.original_filename,
    )


@router.post("/{claim_id}/review")
def review_claim(claim_id: uuid.UUID, body: ReviewClaimIn, user: CurrentUser, db: DB):
    if not user.is_superadmin:
        raise Forbidden("Only platform super-administrators can review venue claims.")
    claim = db.scalar(select(VenueClaim).where(VenueClaim.id == claim_id).with_for_update())
    if not claim:
        raise NotFound("Venue claim not found.")
    return serialize_claim(apply_claim_review(db, claim, user, body.decision, body.review_notes), db)
