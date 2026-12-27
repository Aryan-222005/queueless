"""Explicit token lifecycle.

    WAITING ──call──▶ CALLED ──check-in──▶ CHECKED_IN ──start──▶ SERVING ──complete──▶ COMPLETED
       │                 │  └──start (queue.requires_check_in = False)──▶ SERVING
       │                 ├──no-show──▶ NO_SHOW ──recall (staff, within same day)──▶ WAITING
       │                 └──requeue (staff)──▶ WAITING
       ├──cancel──▶ CANCELLED          (CALLED/CHECKED_IN may also be cancelled by the customer)
       └──expire (end of service day)──▶ EXPIRED

Terminal states: COMPLETED, CANCELLED, EXPIRED. NO_SHOW is terminal unless staff recall it.
A COMPLETED token can never return to WAITING.
"""

from datetime import UTC, datetime

from app.core.errors import Conflict

TRANSITIONS: dict[str, set[str]] = {
    "WAITING": {"CALLED", "CANCELLED", "EXPIRED"},
    "CALLED": {"CHECKED_IN", "SERVING", "NO_SHOW", "CANCELLED", "WAITING", "EXPIRED"},
    "CHECKED_IN": {"SERVING", "CANCELLED", "WAITING", "EXPIRED"},
    "SERVING": {"COMPLETED"},
    "NO_SHOW": {"WAITING"},
    "COMPLETED": set(),
    "CANCELLED": set(),
    "EXPIRED": set(),
}

TIMESTAMP_FIELD = {
    "CALLED": "called_at",
    "CHECKED_IN": "checked_in_at",
    "SERVING": "service_started_at",
    "COMPLETED": "completed_at",
    "CANCELLED": "cancelled_at",
    "EXPIRED": "expired_at",
    "NO_SHOW": "no_show_at",
}


def can_transition(current: str, new: str, *, requires_check_in: bool = True) -> bool:
    if new not in TRANSITIONS.get(current, set()):
        return False
    if current == "CALLED" and new == "SERVING" and requires_check_in:
        return False
    return True


def assert_transition(current: str, new: str, *, requires_check_in: bool = True) -> None:
    if not can_transition(current, new, requires_check_in=requires_check_in):
        raise Conflict(
            f"Cannot move token from {current} to {new}.",
            code="invalid_transition",
            details={"from": current, "to": new},
        )


def apply_transition(token, new: str, *, requires_check_in: bool = True, now: datetime | None = None) -> str:
    """Mutates the token in place; caller records the TokenEvent and commits."""
    previous = token.status
    assert_transition(previous, new, requires_check_in=requires_check_in)
    now = now or datetime.now(UTC)
    token.status = new
    field = TIMESTAMP_FIELD.get(new)
    if field:
        setattr(token, field, now)
    return previous
