import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select, update

from app.api.deps import DB, CurrentUser, client_ip, rate_limit
from app.core.config import get_settings
from app.core.errors import Conflict, Forbidden, Unauthorized
from app.core.security import create_access_token, hash_password, hash_refresh_token, new_refresh_token, verify_password
from app.models import NotificationPreference, OrganizationMembership, RefreshSession, User

router = APIRouter(prefix="/auth", tags=["auth"])
COOKIE = "ql_refresh"
COOKIE_PATH = "/api/v1/auth"


class RegisterIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


def user_payload(db, user: User) -> dict:
    memberships = db.execute(
        select(OrganizationMembership).where(OrganizationMembership.user_id == user.id,
                                             OrganizationMembership.status == "ACTIVE")
    ).scalars().all()
    return {
        "id": str(user.id), "full_name": user.full_name, "email": user.email, "phone": user.phone,
        "is_superadmin": bool(user.is_superadmin),
        "memberships": [{"organization_id": str(m.organization_id), "organization_name": m.organization.name,
                         "organization_type": m.organization.organization_type, "role": m.role} for m in memberships],
    }


def _issue(db, response: Response, user: User, family: uuid.UUID | None = None) -> dict:
    s = get_settings()
    raw, digest = new_refresh_token()
    db.add(RefreshSession(user_id=user.id, token_hash=digest, family_id=family or uuid.uuid4(),
                          expires_at=datetime.now(UTC) + timedelta(days=s.refresh_token_days)))
    db.commit()
    response.set_cookie(COOKIE, raw, httponly=True, secure=s.cookie_secure, samesite="strict", path=COOKIE_PATH,
                        max_age=s.refresh_token_days * 86400)
    return {"access_token": create_access_token(user.id), "token_type": "bearer",
            "expires_in": s.access_token_minutes * 60, "user": user_payload(db, user)}


def _require_csrf_header(request: Request) -> None:
    # Cookie-authenticated endpoints require a custom header that cross-site forms cannot set.
    if request.headers.get("x-requested-with") != "queueless":
        raise Forbidden("Missing CSRF header.", code="csrf")


@router.post("/register", status_code=201)
def register(body: RegisterIn, request: Request, response: Response, db: DB):
    rate_limit("register", client_ip(request), 10, 3600)
    email = body.email.lower()
    if db.scalar(select(User.id).where(User.email == email)):
        raise Conflict("An account with this email already exists.", code="email_taken")
    user = User(full_name=body.full_name.strip(), email=email, password_hash=hash_password(body.password))
    db.add(user)
    db.flush()
    db.add(NotificationPreference(user_id=user.id))
    return _issue(db, response, user)


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: DB):
    email = body.email.lower()
    rate_limit("login", f"{client_ip(request)}:{email}", 10, 300)
    user = db.scalar(select(User).where(User.email == email))
    if not user or not verify_password(body.password, user.password_hash) or user.account_status != "ACTIVE":
        raise Unauthorized("Incorrect email or password.", code="invalid_credentials")
    return _issue(db, response, user)


@router.post("/refresh")
def refresh(request: Request, response: Response, db: DB):
    _require_csrf_header(request)
    raw = request.cookies.get(COOKIE)
    if not raw:
        raise Unauthorized("No session.", code="no_session")
    sess = db.scalar(select(RefreshSession).where(RefreshSession.token_hash == hash_refresh_token(raw)).with_for_update())
    now = datetime.now(UTC)
    if not sess:
        raise Unauthorized("Session not found.", code="no_session")
    if sess.revoked_at is not None:
        # Reuse of a rotated token → likely theft: revoke the whole family.
        db.execute(update(RefreshSession).where(RefreshSession.family_id == sess.family_id, RefreshSession.revoked_at.is_(None))
                   .values(revoked_at=now))
        db.commit()
        response.delete_cookie(COOKIE, path=COOKIE_PATH)
        raise Unauthorized("Session revoked.", code="session_revoked")
    if sess.expires_at < now:
        raise Unauthorized("Session expired.", code="session_expired")
    sess.revoked_at = now
    user = db.get(User, sess.user_id)
    return _issue(db, response, user, family=sess.family_id)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DB):
    _require_csrf_header(request)
    raw = request.cookies.get(COOKIE)
    if raw:
        db.execute(update(RefreshSession).where(RefreshSession.token_hash == hash_refresh_token(raw))
                   .values(revoked_at=datetime.now(UTC)))
        db.commit()
    response.delete_cookie(COOKIE, path=COOKIE_PATH)
    response.status_code = 204
    return response


@router.get("/me")
def me(user: CurrentUser, db: DB):
    return user_payload(db, user)


class AcceptInviteIn(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


@router.post("/invitations/accept", status_code=201)
def accept_invitation(body: AcceptInviteIn, request: Request, response: Response, db: DB):
    """Redeem a single-use 24h staff/admin invitation link and establish the recipient's own password."""
    import hashlib

    from app.infrastructure.redis_client import cache_get, cache_set

    rate_limit("invite_accept", client_ip(request), 15, 3600)
    token_hash = hashlib.sha256(body.token.strip().encode()).hexdigest()
    key = f"invite:tok:{token_hash}"
    rec = cache_get(key)
    if not rec:
        raise Unauthorized("Invitation is invalid or has expired.", code="invite_invalid")
    if rec.get("status") != "PENDING":
        raise Conflict("This invitation has already been used or revoked.", code="invite_used")
    if datetime.fromisoformat(rec["expires_at"]) < datetime.now(UTC):
        raise Unauthorized("This invitation has expired.", code="invite_expired")
    if rec["email"].lower() != body.email.lower():
        raise Forbidden("Invitation email does not match the submitted email address.", code="invite_email_mismatch")

    org_id = uuid.UUID(rec["organization_id"])
    # Check if org-level index marks this invitation revoked
    index_key = f"invite:org:{org_id}"
    org_items = cache_get(index_key) or []
    for it in org_items:
        if it.get("id") == rec["id"] and it.get("status") != "PENDING":
            raise Conflict("This invitation has been revoked or already used.", code="invite_revoked")

    email = body.email.lower()
    user = db.scalar(select(User).where(User.email == email))
    if not user:
        user = User(full_name=rec["full_name"], email=email, password_hash=hash_password(body.password))
        db.add(user)
        db.flush()
        db.add(NotificationPreference(user_id=user.id))
    elif not verify_password(body.password, user.password_hash):
        raise Conflict("An account with this email already exists. Please enter your existing password.", code="account_exists")

    # Server-controlled organization_id and role (never taken from client body)
    existing_mem = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.organization_id == org_id,
            OrganizationMembership.user_id == user.id,
        )
    )
    if existing_mem:
        existing_mem.role = rec["role"]
        existing_mem.status = "ACTIVE"
    else:
        db.add(OrganizationMembership(organization_id=org_id, user_id=user.id, role=rec["role"], status="ACTIVE"))

    # Mark single-use invitation as ACCEPTED
    rec["status"] = "ACCEPTED"
    cache_set(key, rec, 300)
    for it in org_items:
        if it.get("id") == rec["id"]:
            it["status"] = "ACCEPTED"
    cache_set(index_key, org_items, 86400 * 7)
    return _issue(db, response, user)

