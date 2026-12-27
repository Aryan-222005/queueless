"""Smart Arrival Assistant calculation (spec §21).

    T_service   = T_now + T_queue
    T_report    = T_service - T_buffer
    T_departure = T_report - T_travel
    S           = T_queue - T_travel - T_buffer
    T_arrival   = T_now + T_travel

Status precedence: ESTIMATE_UNAVAILABLE / stale handling first, then
LIKELY_LATE (arrival >= service) > AT_RISK (S < 0) > LEAVE_NOW (0 <= S < 5) > ON_TRACK (S >= 5).

The same function is mirrored in frontend/src/features/arrival/arrival.ts so the
client can recompute instantly on every queue event without a network call.
Both implementations share the boundary test table in docs/arrival-algorithm.md.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

ON_TRACK_THRESHOLD_MIN = 5.0


@dataclass(frozen=True)
class ArrivalResult:
    status: str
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
            "ESTIMATE_UNAVAILABLE", None, None, None, None, None,
            "Travel estimate unavailable. You can still track your token.",
        )
    service = now + timedelta(minutes=queue_minutes)
    report = service - timedelta(minutes=buffer_minutes)
    depart = report - timedelta(minutes=travel_minutes)
    arrival = now + timedelta(minutes=travel_minutes)
    slack = queue_minutes - travel_minutes - buffer_minutes

    if arrival >= service:
        status, msg = "LIKELY_LATE", "You are likely to miss your turn. Consider contacting the service desk or rescheduling."
    elif slack < 0:
        status, msg = "AT_RISK", "You may arrive after your recommended reporting time."
    elif slack < ON_TRACK_THRESHOLD_MIN:
        status, msg = "LEAVE_NOW", "Leave now to preserve your recommended check-in buffer."
    else:
        status, msg = "ON_TRACK", f"You are on schedule. Leave within {int(slack)} minutes."
    return ArrivalResult(status, service, report, depart, arrival, slack, msg)
