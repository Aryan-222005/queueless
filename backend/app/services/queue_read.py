"""Read-side queue computations: summaries, positions and wait estimates."""

import uuid
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.infrastructure.redis_client import cache_get, cache_set
from app.models import CounterAssignment, Queue, ServiceCounter, Token
from app.services import queue_index
from app.services.estimator import WaitEstimate, build_estimate

HISTORY_MIN_SAMPLES = 5
HISTORY_WINDOW = 30


def local_service_date(tz: str, now: datetime | None = None) -> date:
    return (now or datetime.now(UTC)).astimezone(ZoneInfo(tz)).date()


def avg_service_minutes(db: Session, queue: Queue) -> tuple[float, str]:
    import statistics

    key = f"qs:{queue.id}:avg"
    cached = cache_get(key)
    if cached:
        return cached[0], cached[1]
    since = datetime.now(UTC) - timedelta(days=14)
    raw_durations = db.execute(
        select(func.extract("epoch", Token.completed_at - Token.service_started_at))
        .where(
            Token.queue_id == queue.id,
            Token.status == "COMPLETED",
            Token.completed_at >= since,
            Token.service_started_at.is_not(None),
        )
        .order_by(Token.completed_at.desc())
        .limit(HISTORY_WINDOW)
    ).scalars().all()
    # Filter unrealistic outlier completions (< 30s or > 4h) so quick test clicks never distort live wait estimates
    durations = [float(d) for d in raw_durations if d is not None and 30.0 <= float(d) <= 14400.0]
    if len(durations) >= HISTORY_MIN_SAMPLES:
        value, basis = statistics.median(durations) / 60.0, "historical"
    else:
        value, basis = float(queue.default_service_duration), "default"
    cache_set(key, [value, basis], 120)
    return value, basis


def open_counters_for_queue(db: Session, queue_id: uuid.UUID) -> list[ServiceCounter]:
    return list(
        db.scalars(
            select(ServiceCounter)
            .join(CounterAssignment, CounterAssignment.counter_id == ServiceCounter.id)
            .where(CounterAssignment.queue_id == queue_id, CounterAssignment.assignment_status == "ACTIVE",
                   ServiceCounter.status == "OPEN")
            .distinct()
        ).all()
    )


def in_progress_elapsed(db: Session, queue_id: uuid.UUID, counter_ids: list[uuid.UUID]) -> list[float]:
    if not counter_ids:
        return []
    now = datetime.now(UTC)
    starts = db.scalars(
        select(Token.service_started_at).where(
            Token.assigned_counter_id.in_(counter_ids), Token.status == "SERVING", Token.queue_id == queue_id
        )
    ).all()
    return [(now - s).total_seconds() / 60 for s in starts if s]


def now_serving(db: Session, queue_id: uuid.UUID, service_date: date) -> list[str]:
    return list(
        db.scalars(
            select(Token.token_number)
            .where(Token.queue_id == queue_id, Token.service_date == service_date,
                   Token.status.in_(("CALLED", "CHECKED_IN", "SERVING")))
            .order_by(Token.called_at.desc())
        ).all()
    )


def waiting_count(db: Session, queue_id: uuid.UUID, service_date: date) -> int:
    return db.scalar(
        select(func.count()).select_from(Token)
        .where(Token.queue_id == queue_id, Token.service_date == service_date, Token.status == "WAITING")
    ) or 0


def people_ahead(db: Session, token: Token) -> int:
    if token.status != "WAITING":
        return 0
    r = queue_index.rank(token)
    if r is not None:
        return r
    # Cache miss or Redis down: authoritative DB count, then repair the index.
    ahead = db.scalar(
        select(func.count()).select_from(Token).where(
            Token.queue_id == token.queue_id, Token.service_date == token.service_date, Token.status == "WAITING",
            or_(Token.priority > token.priority,
                and_(Token.priority == token.priority,
                     or_(Token.queue_position_key < token.queue_position_key,
                         and_(Token.queue_position_key == token.queue_position_key, Token.id < token.id)))),
        )
    ) or 0
    queue_index.rebuild_queue(db, token.queue_id, token.service_date)
    return ahead


def estimate_for(db: Session, queue: Queue, ahead: int) -> WaitEstimate:
    counters = open_counters_for_queue(db, queue.id)
    avg, basis = avg_service_minutes(db, queue)
    return build_estimate(
        queue_status=queue.status, people_ahead=ahead, open_counters=len(counters), avg_service_minutes=avg,
        basis=basis, in_progress_elapsed=in_progress_elapsed(db, queue.id, [c.id for c in counters]),
    )


def queue_summary(db: Session, queue: Queue, tz: str) -> dict:
    """Public, PII-free summary. Cached for 15 s and invalidated on every queue event."""
    key = f"qs:{queue.id}:summary"
    cached = cache_get(key)
    if cached:
        return cached
    sd = local_service_date(tz)
    waiting = waiting_count(db, queue.id, sd)
    est = estimate_for(db, queue, waiting)
    active = db.scalar(
        select(func.count()).select_from(Token).where(
            Token.queue_id == queue.id, Token.service_date == sd,
            Token.status.in_(("WAITING", "CALLED", "CHECKED_IN", "SERVING")))
    ) or 0
    daily_issued = db.scalar(
        select(func.count()).select_from(Token).where(
            Token.queue_id == queue.id, Token.service_date == sd)
    ) or 0
    raw_policy = (queue.priority_configuration or {}).get("booking_policy") or {}
    daily_limit = int(raw_policy["daily_limit"]) if raw_policy.get("daily_limit") is not None else None
    auto_reopen = bool(raw_policy.get("auto_reopen_enabled", True))
    raw_thresh = raw_policy.get("reopen_threshold")
    reopen_threshold = (
        min(max(int(raw_thresh), 0), max(queue.maximum_capacity - 1, 0))
        if raw_thresh is not None else max(queue.maximum_capacity - 1, 0)
    )
    booking_paused = bool(raw_policy.get("booking_paused", False))
    pause_reason = raw_policy.get("booking_pause_reason")
    if queue.status != "OPEN":
        booking_available, pause_reason = False, pause_reason or "queue_closed"
    elif booking_paused and pause_reason in ("manual_pause", "manual_close"):
        booking_available = False
    elif daily_limit is not None and daily_issued >= daily_limit:
        booking_available, pause_reason = False, "daily_limit"
    elif active >= queue.maximum_capacity:
        booking_available, pause_reason = False, "capacity_reached"
    elif booking_paused and pause_reason == "capacity_reached" and active > reopen_threshold:
        booking_available = False
    else:
        booking_available, pause_reason = True, None
    remaining_to_reopen = max(active - reopen_threshold, 0) if pause_reason == "capacity_reached" else 0
    summary = {
        "queue_id": str(queue.id),
        "status": queue.status,
        "waiting": waiting,
        "now_serving": now_serving(db, queue.id, sd),
        "open_counters": est.active_counters,
        "estimated_wait_minutes": est.minutes,
        "estimate_unavailable_reason": est.reason,
        "estimate_basis": est.basis,
        "avg_service_minutes": round(est.avg_service_minutes, 1),
        "active_tokens": int(active),
        "maximum_capacity": queue.maximum_capacity,
        "capacity_remaining": max(queue.maximum_capacity - active, 0),
        "daily_issued": int(daily_issued),
        "daily_limit": daily_limit,
        "auto_reopen_enabled": auto_reopen,
        "reopen_threshold": reopen_threshold,
        "booking_available": booking_available,
        "booking_pause_reason": pause_reason,
        "remaining_to_reopen": int(remaining_to_reopen),
        "check_in_buffer": queue.check_in_buffer,
    }
    cache_set(key, summary, 15)
    return summary
