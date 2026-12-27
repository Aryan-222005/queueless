"""Phase 8 tests: real OSM discovery, separate OSRM routing profiles, human-readable durations,
long-distance pre-booking warnings, demo isolation, and organization registration/verification."""

import uuid

import httpx

from app.core.config import get_settings
from app.services.arrival import calculate_arrival, format_duration, pre_booking_warning
from app.services.places import _parse_elements, discover_nearby_places, reverse_geocode
from app.services.routing import RoutingUnavailable, get_route


def _auth(client, email: str, password: str = "DemoPass123!") -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_parse_osm_elements_never_fabricates_missing_fields():
    # Agra coordinates (near Taj Mahal / S.N. Medical College)
    raw = [
        {
            "type": "node",
            "id": 101,
            "lat": 27.1812,
            "lon": 78.0098,
            "tags": {"name": "S.N. Medical College Hospital", "amenity": "hospital", "addr:city": "Agra"},
        },
        {
            "type": "way",
            "id": 202,
            "center": {"lat": 27.1767, "lon": 78.0081},
            "tags": {
                "name": "State Bank of India — Sanjay Place",
                "amenity": "bank",
                "phone": "+91-562-2520000",
                "opening_hours": "Mo-Fr 10:00-16:00",
                "website": "https://sbi.co.in",
            },
        },
        {"type": "node", "id": 303, "lat": 27.17, "lon": 78.01, "tags": {"amenity": "bank"}},  # unnamed -> skipped
    ]
    items = _parse_elements(raw, 27.1767, 78.0081, None)
    assert len(items) == 2
    bank = items[0]
    hosp = items[1]
    assert bank["venue_tier"] == "DISCOVERY_ONLY"
    assert bank["phone"] == "+91-562-2520000"
    assert bank["opening_hours"] == "Mo-Fr 10:00-16:00"
    # Missing tags on hospital must remain None (never fabricated)
    assert hosp["phone"] is None
    assert hosp["website"] is None
    assert hosp["opening_hours"] is None


def test_overpass_timeout_degrades_gracefully(monkeypatch):
    def fake_post(*args, **kwargs):
        raise httpx.TimeoutException("timed out")

    monkeypatch.setattr(httpx, "post", fake_post)
    res = discover_nearby_places(27.4924, 77.6737, radius_m=3000, category="HOSPITAL")  # Mathura
    assert res["available"] is False
    assert res["reason"] == "timeout"
    assert res["items"] == []


def test_reverse_geocode_timeout_degrades_gracefully(monkeypatch):
    def fake_get(*args, **kwargs):
        raise httpx.TimeoutException("timed out")

    monkeypatch.setattr(httpx, "get", fake_get)
    res = reverse_geocode(27.4911, 77.6711, fresh=True)
    assert res["available"] is False
    assert res["reason"] == "timeout"


def test_reverse_geocode_uses_zoom_18_and_fine_locality(monkeypatch):
    seen_params: list[dict] = []

    class FakeResp:
        status_code = 200

        def json(self):
            return {
                "display_name": "Kamla Nagar, Civil Lines, Agra, Uttar Pradesh, India",
                "address": {
                    "neighbourhood": "Kamla Nagar",
                    "suburb": "Civil Lines",
                    "city": "Agra",
                    "state": "Uttar Pradesh",
                },
            }

    def fake_get(url, **kwargs):
        seen_params.append(kwargs.get("params") or {})
        return FakeResp()

    monkeypatch.setattr(httpx, "get", fake_get)
    res = reverse_geocode(27.215678, 78.021234, fresh=True)
    assert res["available"] is True
    assert seen_params[0]["zoom"] == 18
    assert res["label"] == "Kamla Nagar, Agra"
    assert res["latitude"] == 27.215678
    assert res["longitude"] == 78.021234


def test_osrm_uses_distinct_endpoints_per_profile(monkeypatch):
    called_urls: list[str] = []

    class FakeResp:
        status_code = 200

        def json(self):
            return {
                "code": "Ok",
                "routes": [
                    {
                        "distance": 4200.0,
                        "duration": 600.0,
                        "geometry": {"coordinates": [[78.0081, 27.1767], [78.0421, 27.1751]]},
                    }
                ],
            }

    def fake_get(url, **kwargs):
        called_urls.append(url)
        return FakeResp()

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setenv("ROUTING_PROVIDER", "osrm_public")
    get_settings.cache_clear()
    try:
        for prof in ("driving", "walking", "cycling"):
            route, _ = get_route((27.1767, 78.0081), (27.1751, 78.0421), prof)
            assert route.is_simulated is False
            assert route.traffic_aware is False
            assert route.profile == prof
        assert any("routed-car/route/v1/driving" in u for u in called_urls)
        assert any("routed-foot/route/v1/foot" in u for u in called_urls)
        assert any("routed-bike/route/v1/bike" in u for u in called_urls)
    finally:
        monkeypatch.setenv("ROUTING_PROVIDER", "simulation")
        get_settings.cache_clear()


def test_osrm_timeout_raises_routing_unavailable(monkeypatch):
    def fake_get(*args, **kwargs):
        raise httpx.TimeoutException("timeout")

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setenv("ROUTING_PROVIDER", "osrm_public")
    get_settings.cache_clear()
    try:
        try:
            get_route((27.1700, 78.0000), (27.1900, 78.0200), "driving")
            raise AssertionError("Expected RoutingUnavailable")
        except RoutingUnavailable as exc:
            assert exc.reason == "timeout"
    finally:
        monkeypatch.setenv("ROUTING_PROVIDER", "simulation")
        get_settings.cache_clear()


def test_duration_formatting_and_long_distance_warning():
    assert format_duration(12) == "12 min"
    assert format_duration(75) == "1 hr 15 min"
    assert format_duration(1560) == "1d 2 hr"
    assert format_duration(None) == "—"

    w_high = pre_booking_warning(queue_minutes=15, travel_minutes=45, buffer_minutes=5)
    assert w_high is not None and w_high["severity"] == "high"
    w_med = pre_booking_warning(queue_minutes=20, travel_minutes=18, buffer_minutes=5)
    assert w_med is not None and w_med["severity"] == "medium"
    assert pre_booking_warning(queue_minutes=40, travel_minutes=10, buffer_minutes=5) is None

    from datetime import UTC, datetime
    r = calculate_arrival(datetime(2026, 12, 27, 10, 0, tzinfo=UTC), 30, 15, 5)
    assert r.label == "Safe to wait"


def test_demo_isolation_and_org_verification_workflow(client):
    # Default real-world query excludes fictional demo venues
    real_only = client.get("/api/v1/organizations").json()["items"]
    assert all(not o["is_demo"] for o in real_only)

    # Explicit demo mode returns demo venues without real-world phone numbers
    with_demo = client.get("/api/v1/organizations", params={"include_demo": "true"}).json()["items"]
    demo_orgs = [o for o in with_demo if o["is_demo"]]
    assert len(demo_orgs) >= 4
    assert all(o["venue_tier"] == "DEMO" and o["contact_phone"] is None for o in demo_orgs)

    # Register a new real organization -> starts PENDING
    cust_hdr = _auth(client, "customer@demo.queueless.dev")
    reg = client.post(
        "/api/v1/organizations/register",
        json={
            "name": f"Agra Heart Clinic {uuid.uuid4().hex[:5]}",
            "organization_type": "HOSPITAL",
            "physical_address": "MG Road, Sanjay Place, Agra 282002",
            "locality": "Sanjay Place, Agra",
            "latitude": 27.1995,
            "longitude": 78.0065,
            "timezone": "Asia/Kolkata",
        },
        headers=cust_hdr,
    )
    assert reg.status_code == 201, reg.text
    org_id = reg.json()["id"]
    assert reg.json()["verification_status"] == "PENDING"

    # Pending org is NOT visible in public discovery
    pub_ids = {o["id"] for o in client.get("/api/v1/organizations").json()["items"]}
    assert org_id not in pub_ids

    # Submitter sees it in my-submissions
    subs = client.get("/api/v1/organizations/my-submissions", headers=cust_hdr).json()["items"]
    assert any(s["id"] == org_id and s["verification_status"] == "PENDING" for s in subs)

    # Non-verified-admin cannot verify it
    assert client.post(f"/api/v1/organizations/{org_id}/verify", json={"decision": "VERIFIED"}, headers=cust_hdr).status_code == 403

    # Verified admin verifies it -> now appears as PARTICIPATING
    admin_hdr = _auth(client, "admin.hospital@demo.queueless.dev")
    ver = client.post(f"/api/v1/organizations/{org_id}/verify", json={"decision": "VERIFIED"}, headers=admin_hdr)
    assert ver.status_code == 200 and ver.json()["verification_status"] == "VERIFIED"

    pub_after = client.get("/api/v1/organizations").json()["items"]
    matched = next((o for o in pub_after if o["id"] == org_id), None)
    assert matched is not None and matched["venue_tier"] == "PARTICIPATING"
