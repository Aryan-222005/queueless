"""Regression tests for final MVP six-sector categorization and configurable booking policy."""

from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.core.errors import Conflict
from app.core.industries import PRIMARY_SECTORS, canonical_category
from app.services.places import classify_osm_tags
from app.services.queue_engine import (
    check_booking_allowed,
    get_booking_policy,
    mark_capacity_after_issue,
    maybe_auto_reopen_queue,
    update_booking_policy,
)


def test_six_primary_sectors_and_aliases():
    assert set(PRIMARY_SECTORS) == {
        "HEALTHCARE",
        "BANK",
        "GOVERNMENT",
        "UTILITIES",
        "EDUCATION",
        "SERVICE_CENTRE",
    }
    assert canonical_category("HOSPITAL") == "HEALTHCARE"
    assert canonical_category("UNIVERSITY") == "EDUCATION"
    assert canonical_category("service_center") == "SERVICE_CENTRE"


def test_utilities_and_service_centre_classification():
    # Public-facing utility customer centres are included
    assert classify_osm_tags({"office": "energy_supplier"}, "Torrent Power Customer Care") == (
        "UTILITIES",
        "Electricity customer service centres",
    )
    assert classify_osm_tags({"office": "water_utility"}, "Jal Kal Customer Desk") == (
        "UTILITIES",
        "Water supply customer service centres",
    )
    # Infrastructure nodes must be strictly excluded
    assert classify_osm_tags({"power": "substation", "office": "energy_supplier"}, "132kV Substation") == (None, None)
    assert classify_osm_tags({"power": "transformer"}, "Transformer T1") == (None, None)
    assert classify_osm_tags({"power": "line"}, "Main Line") == (None, None)
    assert classify_osm_tags({"man_made": "water_tower"}, "Overhead Water Tank") == (None, None)

    # Service centres
    assert classify_osm_tags({"office": "telecommunication"}, "Airtel Service Centre") == (
        "SERVICE_CENTRE",
        "Telecom service centres",
    )
    assert classify_osm_tags({"shop": "car_repair"}, "Authorized Auto Service") == (
        "SERVICE_CENTRE",
        "Automobile service centres",
    )
    assert classify_osm_tags({"shop": "mobile_phone"}, "Mi Mobile Repair Centre") == (
        "SERVICE_CENTRE",
        "Mobile repair centres",
    )


def test_private_couriers_and_medical_shops_classified_safely():
    assert classify_osm_tags({"amenity": "post_office", "brand": "DHL"}, "DHL Express") == (None, None)
    assert classify_osm_tags({"amenity": "hospital"}, "Shree Medical Shop") == ("HEALTHCARE", "Pharmacies")


def test_booking_policy_defaults_and_threshold_clamping():
    q = SimpleNamespace(id="q1", status="OPEN", maximum_capacity=5, priority_configuration={})
    bp = get_booking_policy(q)
    assert bp["daily_limit"] is None
    assert bp["auto_reopen_enabled"] is True
    assert bp["reopen_threshold"] == 4
    assert bp["booking_paused"] is False

    update_booking_policy(q, daily_limit=10, reopen_threshold=99, auto_reopen_enabled=True)
    bp2 = get_booking_policy(q)
    assert bp2["daily_limit"] == 10
    assert bp2["reopen_threshold"] == 4  # clamped below maximum_capacity


def test_capacity_limit_daily_quota_and_auto_reopen(monkeypatch):
    q = SimpleNamespace(id="q1", status="OPEN", maximum_capacity=5, priority_configuration={})
    update_booking_policy(q, daily_limit=6, reopen_threshold=3, auto_reopen_enabled=True)
    db = MagicMock()
    sd = date(2026, 12, 28)

    # Reaching active capacity pauses new bookings without closing staff service
    policy = get_booking_policy(q)
    mark_capacity_after_issue(q, active_after=5, issued_after=5, policy=policy)
    bp = get_booking_policy(q)
    assert bp["booking_paused"] is True
    assert bp["booking_pause_reason"] == "capacity_reached"

    # While active=4 (> threshold 3), booking remains paused
    monkeypatch.setattr("app.services.queue_engine._counts_for_day", lambda *_: (4, 5))
    with pytest.raises(Conflict) as exc:
        check_booking_allowed(db, q, sd)
    assert exc.value.code == "queue_full"
    assert maybe_auto_reopen_queue(db, q, "Asia/Kolkata") is False

    # Once active drops to 3 (<= threshold 3), auto-reopen triggers
    monkeypatch.setattr("app.services.queue_engine._counts_for_day", lambda *_: (3, 5))
    monkeypatch.setattr("app.services.queue_engine.emit_queue_event", lambda *a, **k: None)
    assert maybe_auto_reopen_queue(db, q, "Asia/Kolkata") is True
    bp_after = get_booking_policy(q)
    assert bp_after["booking_paused"] is False
    assert bp_after["booking_pause_reason"] is None

    # Daily limit reached blocks even if active tokens are 0
    monkeypatch.setattr("app.services.queue_engine._counts_for_day", lambda *_: (0, 6))
    with pytest.raises(Conflict) as exc2:
        check_booking_allowed(db, q, sd)
    assert exc2.value.code == "daily_limit_reached"

    # Manual pause is never overridden by auto-reopen
    update_booking_policy(q, booking_paused=True, booking_pause_reason="manual_pause")
    monkeypatch.setattr("app.services.queue_engine._counts_for_day", lambda *_: (0, 2))
    assert maybe_auto_reopen_queue(db, q, "Asia/Kolkata") is False
