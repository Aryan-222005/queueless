"""Redis Sorted Set index of WAITING tokens per queue and service date.

key   q:{queue_id}:{service_date}:w
score (9 - priority) * 1e13 + position_key_epoch_ms   → priority first, then FIFO
member token_id

The index is a read accelerator for position lookups. It is rebuilt from
PostgreSQL by `rebuild_queue` (on startup, by Celery beat every minute, and
lazily whenever a lookup misses).
"""

import logging
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.infrastructure.redis_client import safe
from app.models import Token

log = logging.getLogger("queueless.queue_index")


def _key(queue_id, service_date: date) -> str:
    return f"q:{queue_id}:{service_date.isoformat()}:w"


def score(token: Token) -> float:
    return (9 - token.priority) * 1e13 + token.queue_position_key.timestamp() * 1000


def add(token: Token) -> None:
    safe(lambda r: r.zadd(_key(token.queue_id, token.service_date), {str(token.id): score(token)}))


def remove(token: Token) -> None:
    safe(lambda r: r.zrem(_key(token.queue_id, token.service_date), str(token.id)))


def rank(token: Token) -> int | None:
    return safe(lambda r: r.zrank(_key(token.queue_id, token.service_date), str(token.id)))


def size(queue_id, service_date: date) -> int | None:
    return safe(lambda r: r.zcard(_key(queue_id, service_date)))


def rebuild_queue(db: Session, queue_id, service_date: date) -> bool:
    tokens = db.scalars(
        select(Token).where(Token.queue_id == queue_id, Token.service_date == service_date, Token.status == "WAITING")
    ).all()
    key = _key(queue_id, service_date)

    def _rebuild(r):
        pipe = r.pipeline(transaction=True)  # MULTI/EXEC → readers never see a half-built set
        pipe.delete(key)
        if tokens:
            pipe.zadd(key, {str(t.id): score(t) for t in tokens})
        pipe.expire(key, 60 * 60 * 36)
        pipe.execute()
        return True

    return bool(safe(_rebuild, default=False))
