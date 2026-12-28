import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError

from app.core.config import get_settings

_hasher = PasswordHasher()  # Argon2id with library-recommended parameters


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def create_access_token(user_id: uuid.UUID) -> str:
    s = get_settings()
    now = datetime.now(UTC)
    payload = {"sub": str(user_id), "iat": now, "exp": now + timedelta(minutes=s.access_token_minutes), "typ": "access"}
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_algorithm)


def decode_access_token(token: str) -> uuid.UUID | None:
    s = get_settings()
    try:
        payload = jwt.decode(token, s.jwt_secret, algorithms=[s.jwt_algorithm])
    except jwt.PyJWTError:
        return None
    if payload.get("typ") != "access":
        return None
    try:
        return uuid.UUID(payload["sub"])
    except (KeyError, ValueError):
        return None


def new_refresh_token() -> tuple[str, str]:
    raw = secrets.token_urlsafe(48)
    return raw, hash_refresh_token(raw)


def hash_refresh_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def create_checkin_code(token_id: uuid.UUID, ttl_seconds: int = 300) -> tuple[str, datetime]:
    """Short-lived HMAC-SHA256 opaque check-in code (contains zero customer PII)."""
    import hmac

    exp_dt = datetime.now(UTC) + timedelta(seconds=ttl_seconds)
    exp = int(exp_dt.timestamp())
    msg = f"{token_id.hex}:{exp}".encode()
    sig = hmac.new(get_settings().jwt_secret.encode(), msg, hashlib.sha256).hexdigest()[:16]
    return f"QLC-{token_id.hex[:8].upper()}-{exp}-{sig.upper()}", exp_dt


def verify_checkin_code(code: str, token_id: uuid.UUID) -> bool:
    import hmac

    parts = code.strip().split("-")
    if len(parts) != 4 or parts[0].upper() != "QLC":
        return False
    _, prefix, exp_str, sig = parts
    if prefix.lower() != token_id.hex[:8]:
        return False
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if int(datetime.now(UTC).timestamp()) > exp:
        return False
    expected = hmac.new(get_settings().jwt_secret.encode(), f"{token_id.hex}:{exp}".encode(), hashlib.sha256).hexdigest()[:16]
    return hmac.compare_digest(sig.lower(), expected.lower())
