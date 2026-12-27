from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.errors import RateLimited, Unauthorized
from app.core.security import decode_access_token
from app.infrastructure.redis_client import hit_rate_limit
from app.models import User

DB = Annotated[Session, Depends(get_db)]


def current_user(request: Request, db: DB) -> User:
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise Unauthorized("Sign in to continue.")
    user_id = decode_access_token(header[7:])
    if not user_id:
        raise Unauthorized("Your session has expired.", code="token_expired")
    user = db.get(User, user_id)
    if not user or user.account_status != "ACTIVE":
        raise Unauthorized("Account unavailable.")
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def rate_limit(bucket: str, identity: str, limit: int, window: int) -> None:
    if hit_rate_limit(f"{bucket}:{identity}", limit, window):
        raise RateLimited("Too many requests. Please wait a moment and try again.")
