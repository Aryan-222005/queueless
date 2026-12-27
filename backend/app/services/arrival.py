"""Smart Arrival Assistant calculation (spec §21 + Phase 8 §6).

    T_service   = T_now + T_queue
    T_report    = T_service - T_buffer
    T_departure = T_report - T_travel
    S           = T_queue - T_travel - T_buffer
    T_arrival   = T_now + T_travel

Status codes (and human-readable Phase 8 labels):
  * ON_TRACK             -> "Safe to wait"
  * LEAVE_NOW            -> "Leave now"
  * AT_RISK              -> "Likely late"
  * LIKELY_LATE          -> "Unlikely to reach before the turn"
  * ESTIMATE_UNAVAILABLE -> "Travel estimate unavailable"

Mirrored identically in frontend/src/features/arrival/arrival.ts.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

ON_TRACK_THRESHOLD_MIN = 5.0

STATUS_LABELS: dict[str, str] = {
    "ON_TRACK": "Safe to wait",
    "LEAVE_NOW": "Leave now",
    "AT_RISK": "Likely late",
    "LIKELY_LATE": "Unlikely to reach before the turn",
    "ESTIMATE_UNAVAILABLE": "Travel estimate unavailable",
}


def format_duration(minutes: float | None) -> str:
    """Format duration cleanly using minutes, hours, and days."""
    if minutes is None or minutes < 0:
        return "—"
    total = int(round(minutes))
    if total < 60:
        return f"{total} min"
    days, rem_min = divmod(total, 1440)
    hours, mins = divmod(rem_min, 60)
    if days > 0:
        return f"{days}d {hours} hr" if hours else f"{days}d"
    return f"{hours} hr {mins} min" if mins else f"{hours} hr"


@dataclass(frozen=True)
class ArrivalResult:
    status: str
    label: str
    expected_service_at: datetime | None
    report_by: datetime | None
    leave_by: datetime | None
    arrival_if_leave_now: datetime | None
    buffer_minutes: float | None
    message: str


def calculate_arrival(
    now: datetime, queue_minutes: float | None, travel_minutes: float | None, buffer_minutes: float = 5
) -> ArrivalResult:
    if queue_minutes is None or travel_minutes is None or queue_minutes < 0 or travel_minutes < 0:
        return ArrivalResult(
            "ESTIMATE_UNAVAILABLE", STATUS_LABELS["ESTIMATE_UNAVAILABLE"], None, None, None, None, None,
            "Travel estimate unavailable. You can still track your token.",
        )
    service = now + timedelta(minutes=queue_minutes)
    report = service - timedelta(minutes=buffer_minutes)
    depart = report - timedelta(minutes=travel_minutes)
    arrival = now + timedelta(minutes=travel_minutes)
    slack = queue_minutes - travel_minutes - buffer_minutes

    if arrival >= service:
        status = "LIKELY_LATE"
        msg = "You are unlikely to reach before your expected turn. Consider contacting the desk or booking closer to departure."
    elif slack < 0:
        status = "AT_RISK"
        msg = "You may arrive after your recommended reporting deadline."
    elif slack < ON_TRACK_THRESHOLD_MIN:
        status = "LEAVE_NOW"
        msg = "Leave now to preserve your recommended check-in buffer."
    else:
        status = "ON_TRACK"
        msg = f"Safe to wait. Leave within {format_duration(slack)}."
    return ArrivalResult(status, STATUS_LABELS[status], service, report, depart, arrival, slack, msg)


def pre_booking_warning(
    queue_minutes: float | None, travel_minutes: float | None, buffer_minutes: float = 5
) -> dict | None:
    """Soft warning before booking if travel time exceeds expected wait (never a hard block)."""
    if queue_minutes is None or travel_minutes is None:
        return None
    if travel_minutes >= queue_minutes:
        return {
            "severity": "high",
            "title": "Travel time exceeds estimated queue wait",
            "message": (
                f"Estimated travel ({format_duration(travel_minutes)}) is longer than the current queue wait "
                f"({format_duration(queue_minutes)}). You may miss your turn if you book now, but you can still proceed."
            ),
        }
    if travel_minutes + buffer_minutes > queue_minutes:
        return {
            "severity": "medium",
            "title": "Tight arrival window",
            "message": (
                f"With {format_duration(travel_minutes)} of travel and a {int(buffer_minutes)} min check-in buffer, "
                "you will need to leave immediately after booking."
            ),
        }
    return None


PLAN_STATUS_LABELS: dict[str, str] = {
    "SAFE_TO_WAIT": "Safe to wait",
    "PREPARE_TO_LEAVE": "Prepare to leave",
    "LEAVE_NOW": "Leave now",
    "YOUR_TURN_APPROACHING": "Your turn is approaching",
    "POTENTIALLY_LATE": "Potentially late",
    "ROUTING_UNAVAILABLE": "Routing unavailable",
    "QUEUE_UNAVAILABLE": "Queue estimate unavailable",
}


@dataclass(frozen=True)
class ArrivalPlan:
    status: str
    label: str
    queue_wait_minutes: float | None
    base_travel_minutes: float | None
    safety_buffer_minutes: float
    adjusted_travel_minutes: float | None
    check_in_buffer_minutes: float
    expected_service_at: datetime | None
    report_by: datetime | None
    leave_by: datetime | None
    time_until_departure_minutes: float | None
    potential_lateness_minutes: float | None
    message: str


def calculate_arrival_plan(
    now: datetime,
    queue_minutes: float | None,
    base_travel_minutes: float | None,
    *,
    check_in_buffer_minutes: float = 5.0,
    safety_buffer_minutes: float = 5.0,
    people_ahead: int | None = None,
) -> ArrivalPlan:
    """Phase 8.2 / MVP arrival plan with explicit travel safety buffer (not live traffic)."""
    safety = max(float(safety_buffer_minutes), 0.0)
    checkin = max(float(check_in_buffer_minutes), 0.0)

    if queue_minutes is None or queue_minutes < 0:
        adj = (base_travel_minutes + safety) if (base_travel_minutes is not None and base_travel_minutes >= 0) else None
        return ArrivalPlan(
            "QUEUE_UNAVAILABLE", PLAN_STATUS_LABELS["QUEUE_UNAVAILABLE"],
            None, base_travel_minutes, safety, adj, checkin, None, None, None, None, None,
            "Queue waiting-time estimate is currently unavailable. Your place in line is still tracked.",
        )

    service = now + timedelta(minutes=queue_minutes)
    report = service - timedelta(minutes=checkin)

    if base_travel_minutes is None or base_travel_minutes < 0:
        if people_ahead is not None and people_ahead <= 2:
            return ArrivalPlan(
                "YOUR_TURN_APPROACHING", PLAN_STATUS_LABELS["YOUR_TURN_APPROACHING"],
                queue_minutes, None, safety, None, checkin, service, report, None, None, None,
                f"Only {people_ahead} ahead of you. Head to the waiting area and get ready to check in.",
            )
        return ArrivalPlan(
            "ROUTING_UNAVAILABLE", PLAN_STATUS_LABELS["ROUTING_UNAVAILABLE"],
            queue_minutes, None, safety, None, checkin, service, report, None, None, None,
            "Travel route estimate is unavailable. Enter a manual travel duration or pick your starting point.",
        )

    adjusted_travel = base_travel_minutes + safety
    depart = report - timedelta(minutes=adjusted_travel)
    remaining = (depart - now).total_seconds() / 60.0

    if remaining < 0:
        lateness = abs(remaining)
        status = "POTENTIALLY_LATE"
        msg = (
            f"You may arrive about {format_duration(lateness)} after your recommended reporting deadline "
            "(buffered estimate; does not include live traffic)."
        )
    elif people_ahead is not None and people_ahead <= 2:
        lateness = None
        status = "YOUR_TURN_APPROACHING"
        msg = f"Only {people_ahead} ahead of you. Stay nearby and be ready for check-in."
    elif remaining < 2.0:
        lateness = None
        status = "LEAVE_NOW"
        msg = "Leave now to preserve your check-in and travel safety buffers."
    elif remaining < 10.0:
        lateness = None
        status = "PREPARE_TO_LEAVE"
        msg = f"Prepare to leave in {format_duration(remaining)}."
    else:
        lateness = None
        status = "SAFE_TO_WAIT"
        msg = f"Safe to wait. Recommended departure in {format_duration(remaining)}."

    return ArrivalPlan(
        status, PLAN_STATUS_LABELS[status], queue_minutes, base_travel_minutes, safety, adjusted_travel,
        checkin, service, report, depart, remaining, lateness, msg,
    )
