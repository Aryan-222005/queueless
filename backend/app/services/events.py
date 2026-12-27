"""Post-commit side effects: Redis pub/sub events, cache invalidation, Celery jobs.

Side effects registered with `after_commit(db, fn)` run only if the surrounding
transaction commits, so subscribers never see events for rolled-back changes.
Delivery is at-most-once (Redis Pub/Sub is not durable); clients re-fetch
authoritative REST state on reconnect.
"""

import logging
import time
import uuid
from collections.abc import Callable

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core.db import SessionLocal
from app.infrastructure.redis_client import cache_delete_prefix, publish

log = logging.getLogger("queueless.events")
_KEY = "ql_after_commit"


def after_commit(db: Session, fn: Callable[[], None]) -> None:
    db.info.setdefault(_KEY, []).append(fn)


@event.listens_for(SessionLocal, "after_commit")
def _run(session: Session) -> None:
    callbacks = session.info.pop(_KEY, [])
    for fn in callbacks:
        try:
            fn()
        except Exception:  # side effects must never break the request
            log.exception("post-commit side effect failed")


@event.listens_for(SessionLocal, "after_rollback")
def _clear(session: Session) -> None:
    session.info.pop(_KEY, None)


def queue_channel(queue_id) -> str:
    return f"ql:queue:{queue_id}"


def user_channel(user_id) -> str:
    return f"ql:user:{user_id}"


def emit_queue_event(db: Session, queue_id: uuid.UUID, kind: str, data: dict | None = None) -> None:
    payload = {"id": uuid.uuid4().hex, "type": kind, "queue_id": str(queue_id), "ts": time.time(), "data": data or {}}

    def _go():
        cache_delete_prefix(f"qs:{queue_id}")
        cache_delete_prefix("orgs:")
        publish(queue_channel(queue_id), payload)

    after_commit(db, _go)


def emit_user_event(db: Session, user_id: uuid.UUID, kind: str, data: dict | None = None) -> None:
    payload = {"id": uuid.uuid4().hex, "type": kind, "ts": time.time(), "data": data or {}}
    after_commit(db, lambda: publish(user_channel(user_id), payload))
