from datetime import UTC, datetime, timedelta

import pytest

from app.core.errors import Conflict
from app.services.arrival import calculate_arrival
from app.services.estimator import build_estimate, estimate_wait_minutes
from app.services.routing import RoutingUnavailable, get_route, haversine_m
from app.services.state_machine import assert_transition, can_transition


class TestStateMachine:
    def test_ordinary_flow(self):
        assert can_transition("WAITING", "CALLED")
        assert can_transition("CALLED", "CHECKED_IN")
        assert can_transition("CHECKED_IN", "SERVING")
        assert can_transition("SERVING", "COMPLETED")

    def test_check_in_required_vs_optional(self):
        assert not can_transition("CALLED", "SERVING", requires_check_in=True)
        assert can_transition("CALLED", "SERVING", requires_check_in=False)

    def test_completed_cannot_reenter(self):
        for target in ("WAITING", "CALLED", "CHECKED_IN", "SERVING", "CANCELLED", "NO_SHOW"):
            assert not can_transition("COMPLETED", target)
            with pytest.raises(Conflict):
                assert_transition("COMPLETED", target)

    def test_no_show_recall_allowed(self):
        assert can_transition("CALLED", "NO_SHOW")
        assert can_transition("NO_SHOW", "WAITING")
        assert not can_transition("WAITING", "NO_SHOW")


class TestEstimator:
    def test_multi_counter_scheduling(self):
        # 4 people ahead, 2 open idle counters, 10 min avg -> 20 min wait
        assert estimate_wait_minutes(4, 2, 10.0) == 20.0
        # 5 people ahead, 2 counters -> counters free at [20, 30], earliest is 20 -> wait 20? Wait:
        # 1st->0->10, 2nd->0->10, 3rd->10->20, 4th->10->20, 5th->20->30 => heap [20, 30] => 20.0
        assert estimate_wait_minutes(5, 2, 10.0) == 20.0

    def test_in_progress_elapsed_and_long_running_floor(self):
        # 1 counter busy for 25 min with avg 10 -> floor 1.0 min remaining
        assert estimate_wait_minutes(0, 1, 10.0, in_progress_elapsed=[25.0]) == 1.0
        # 1 counter busy for 4 min with avg 10 -> 6 min remaining
        assert estimate_wait_minutes(0, 1, 10.0, in_progress_elapsed=[4.0]) == 6.0

    def test_unavailable_states_never_return_zero(self):
        assert build_estimate(queue_status="PAUSED", people_ahead=0, open_counters=2, avg_service_minutes=8, basis="default").minutes is None
        assert build_estimate(queue_status="CLOSED", people_ahead=0, open_counters=2, avg_service_minutes=8, basis="default").reason == "queue_closed"
        assert build_estimate(queue_status="OPEN", people_ahead=0, open_counters=0, avg_service_minutes=8, basis="default").reason == "no_open_counters"


class TestArrivalBoundaries:
    NOW = datetime(2026, 12, 27, 10, 0, tzinfo=UTC)

    def test_spec_examples(self):
        # Example 1: queue=20, travel=15, buffer=5 -> slack=0 -> LEAVE_NOW
        r1 = calculate_arrival(self.NOW, 20, 15, 5)
        assert r1.status == "LEAVE_NOW"
        assert r1.expected_service_at == self.NOW + timedelta(minutes=20)
        assert r1.report_by == self.NOW + timedelta(minutes=15)
        assert r1.leave_by == self.NOW
        assert r1.buffer_minutes == 0

        # Example 2: queue=30, travel=15, buffer=5 -> slack=10 -> ON_TRACK
        r2 = calculate_arrival(self.NOW, 30, 15, 5)
        assert r2.status == "ON_TRACK"
        assert r2.buffer_minutes == 10

        # Example 3: queue=15, travel=25, buffer=5 -> arrival > service -> LIKELY_LATE
        r3 = calculate_arrival(self.NOW, 15, 25, 5)
        assert r3.status == "LIKELY_LATE"

    @pytest.mark.parametrize(
        "queue_min,travel_min,buf,expected",
        [
            (25.0, 15.0, 5.0, "ON_TRACK"),     # slack == 5.0 exactly
            (24.99, 15.0, 5.0, "LEAVE_NOW"),   # slack == 4.99
            (20.0, 15.0, 5.0, "LEAVE_NOW"),    # slack == 0.0
            (19.99, 15.0, 5.0, "AT_RISK"),     # slack == -0.01, arrival < service
            (15.01, 15.0, 5.0, "AT_RISK"),     # arrival < service by 0.01 min
            (15.0, 15.0, 5.0, "LIKELY_LATE"),  # arrival == service
            (None, 15.0, 5.0, "ESTIMATE_UNAVAILABLE"),
            (20.0, None, 5.0, "ESTIMATE_UNAVAILABLE"),
            (-1.0, 10.0, 5.0, "ESTIMATE_UNAVAILABLE"),
        ],
    )
    def test_boundaries(self, queue_min, travel_min, buf, expected):
        assert calculate_arrival(self.NOW, queue_min, travel_min, buf).status == expected


class TestRouting:
    def test_haversine_known_distance(self):
        # MG Road to Indiranagar in Bengaluru (~3.7 km)
        dist = haversine_m(12.9756, 77.6066, 12.9784, 77.6408)
        assert 3400 < dist < 4100

    def test_simulation_provider_labels_simulated(self):
        route, _ = get_route((12.9716, 77.5946), (12.9756, 77.6066), "driving")
        assert route.is_simulated is True
        assert route.traffic_aware is False
        assert route.distance_m > 0 and route.duration_s > 0

    def test_unsupported_profile_raises(self):
        with pytest.raises(RoutingUnavailable):
            get_route((12.97, 77.59), (12.98, 77.60), "teleport")
