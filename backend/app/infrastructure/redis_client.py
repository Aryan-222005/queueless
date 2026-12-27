"""Redis (Valkey-compatible) client plus helpers that degrade gracefully.

PostgreSQL is authoritative. Every Redis call here is best-effort: failures are
logged and callers fall back to database queries.
"""

import json
import logging
import time
from typing import Any

import redis

from app.core.config import get_settings

log = logging.getLogger("queueless.redis")

_client: redis.Redis | None = None


def get_redis() -> redis.Redis:
    global _client
    if _client is None:
        _client = redis.Redis.from_url(
            get_settings().redis_url, decode_responses=True, socket_timeout=0.5, socket_connect_timeout=0.5
        )
    return _client


def safe(fn, default=None):
    try:
        return fn(get_redis())
    except redis.RedisError as exc:
        log.warning("redis unavailable: %s", exc.__class__.__name__)
        return default


# ---------- cache ----------
def cache_get(key: str) -> Any | None:
    raw = safe(lambda r: r.get(key))
    return json.loads(raw) if raw else None


def cache_set(key: str, value: Any, ttl: int) -> None:
    safe(lambda r: r.set(key, json.dumps(value, default=str), ex=ttl))


def cache_delete_prefix(prefix: str) -> None:
    def _del(r: redis.Redis):
        keys = list(r.scan_iter(f"{prefix}*", count=200))
        if keys:
            r.delete(*keys)

    safe(_del)


# ---------- rate limiting (fixed window, atomic INCR+EXPIRE) ----------
def hit_rate_limit(bucket: str, limit: int, window_seconds: int) -> bool:
    """Returns True when the caller exceeded the limit. Fails open if Redis is down."""
    if not get_settings().rate_limit_enabled:
        return False
    window = int(time.time() // window_seconds)
    key = f"rl:{bucket}:{window}"

    def _hit(r: redis.Redis):
        pipe = r.pipeline()
        pipe.incr(key)
        pipe.expire(key, window_seconds + 1)
        return pipe.execute()[0]

    count = safe(_hit, default=0)
    return count > limit


# ---------- pub/sub ----------
def publish(channel: str, payload: dict) -> None:
    safe(lambda r: r.publish(channel, json.dumps(payload, default=str)))
