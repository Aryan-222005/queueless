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
