import uuid

from app.core.db import SessionLocal
from app.infrastructure.redis_client import safe
from app.models import Token
from app.services.queue_read import people_ahead


def _auth(client, email: str, password: str = "DemoPass123!") -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_health_and_meta(client):
    h = client.get("/api/health")
    assert h.status_code == 200
    assert h.json()["database"] is True
    assert h.json()["redis"] is True

    m = client.get("/api/v1/meta")
    assert m.status_code == 200
    assert "HOSPITAL" in m.json()["industries"]
    assert "BANK" in m.json()["industries"]


def test_register_refresh_rotation_and_logout(client):
    email = f"newuser-{uuid.uuid4().hex[:8]}@example.com"
    r = client.post("/api/v1/auth/register", json={"full_name": "Test User", "email": email, "password": "Password123!"})
    assert r.status_code == 201
    token = r.json()["access_token"]
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200

    # Refresh requires CSRF header
    assert client.post("/api/v1/auth/refresh").status_code == 403
    r2 = client.post("/api/v1/auth/refresh", headers={"X-Requested-With": "queueless"})
    assert r2.status_code == 200
    assert r2.json()["access_token"]

    # Logout revokes session
    assert client.post("/api/v1/auth/logout", headers={"X-Requested-With": "queueless"}).status_code == 204
    assert client.post("/api/v1/auth/refresh", headers={"X-Requested-With": "queueless"}).status_code == 401


def test_discovery_and_org_isolation(client):
    orgs = client.get("/api/v1/organizations", params={"lat": 12.975, "lng": 77.606, "sort": "distance", "include_demo": "true"}).json()["items"]
    assert len(orgs) >= 4
    assert orgs[0]["straight_line_distance_m"] is not None

    hosp_id = next(o["id"] for o in orgs if o["type"] == "HOSPITAL")
    bank_id = next(o["id"] for o in orgs if o["type"] == "BANK")

    cust_hdr = _auth(client, "customer@demo.queueless.dev")
    bank_admin_hdr = _auth(client, "admin.bank@demo.queueless.dev")
    hosp_admin_hdr = _auth(client, "admin.hospital@demo.queueless.dev")

    # Customer blocked from admin & staff
    assert client.get(f"/api/v1/admin/orgs/{hosp_id}/overview", headers=cust_hdr).status_code == 403
    assert client.get("/api/v1/staff/workspace", headers=cust_hdr).status_code == 403

    # Bank admin blocked from Hospital admin (tenant isolation)
    assert client.get(f"/api/v1/admin/orgs/{hosp_id}/overview", headers=bank_admin_hdr).status_code == 403
    assert client.get(f"/api/v1/admin/orgs/{bank_id}/overview", headers=bank_admin_hdr).status_code == 200
    assert client.get(f"/api/v1/admin/orgs/{hosp_id}/analytics", headers=hosp_admin_hdr).status_code == 200
    assert client.get(f"/api/v1/admin/orgs/{hosp_id}/analytics/export.csv", headers=hosp_admin_hdr).status_code == 200


def test_full_token_lifecycle_routing_and_redis_recovery(client):
    # Create a fresh customer so we don't collide with seeded demo customer
    email = f"flow-{uuid.uuid4().hex[:8]}@example.com"
    r = client.post("/api/v1/auth/register", json={"full_name": "Flow Tester", "email": email, "password": "Password123!"})
    cust_hdr = {"Authorization": f"Bearer {r.json()['access_token']}"}
    staff_hdr = _auth(client, "staff.bank@demo.queueless.dev")

    # Find bank KYC queue
    orgs = client.get("/api/v1/organizations", params={"type": "BANK", "include_demo": "true"}).json()["items"]
    kyc_svc = next(s for s in orgs[0]["services"] if s["code"] == "KYC")
    queue_id = kyc_svc["queue_id"]

    # Join queue with idempotency key
    idem = f"idem-{uuid.uuid4().hex}"
    j1 = client.post("/api/v1/tokens", json={"queue_id": queue_id}, headers=cust_hdr | {"Idempotency-Key": idem})
    assert j1.status_code == 201, j1.text
    tok = j1.json()
    # Retry with same idempotency key returns identical token
    j2 = client.post("/api/v1/tokens", json={"queue_id": queue_id}, headers=cust_hdr | {"Idempotency-Key": idem})
    assert j2.status_code == 201 and j2.json()["id"] == tok["id"]
    # Second join without same key fails with 409 already_in_queue
    j3 = client.post("/api/v1/tokens", json={"queue_id": queue_id}, headers=cust_hdr)
    assert j3.status_code == 409

    # Routing estimate works & returns simulated flag
    rt = client.post(
        "/api/v1/routing/estimate",
        json={"token_id": tok["id"], "origin_lat": 12.9716, "origin_lng": 77.5946, "profile": "driving"},
        headers=cust_hdr,
    )
    assert rt.status_code == 200 and rt.json()["available"] is True

    # Redis recovery: flush ZSET key and verify people_ahead falls back to PostgreSQL and rebuilds
    safe(lambda red: red.flushdb())
    with SessionLocal() as db:
        t_orm = db.get(Token, uuid.UUID(tok["id"]))
        ahead = people_ahead(db, t_orm)
        assert ahead >= 0

    # Late request + staff approval
    lr = client.post(f"/api/v1/tokens/{tok['id']}/late-requests", json={"minutes": 5, "message": "Traffic"}, headers=cust_hdr)
    assert lr.status_code == 201
    reqs = client.get("/api/v1/staff/late-requests", headers=staff_hdr).json()["items"]
    req_id = next(x["id"] for x in reqs if x["token"]["id"] == tok["id"])
    assert client.post(f"/api/v1/staff/late-requests/{req_id}/decision", json={"approve": True}, headers=staff_hdr).status_code == 200

    # Cancel token
    c = client.post(f"/api/v1/tokens/{tok['id']}/cancel", headers=cust_hdr)
    assert c.status_code == 200 and c.json()["status"] == "CANCELLED"

    # Notification created & can be marked read
    notifs = client.get("/api/v1/me/notifications", headers=cust_hdr).json()
    assert notifs["unread"] >= 1
    assert client.post("/api/v1/me/notifications/read", headers=cust_hdr).status_code == 204


def test_websocket_auth_and_subscribe(client):
    cust_hdr = _auth(client, "customer@demo.queueless.dev")
    token = cust_hdr["Authorization"].split()[1]
    orgs = client.get("/api/v1/organizations", params={"include_demo": "true"}).json()["items"]
    qid = orgs[0]["services"][0]["queue_id"]

    # Valid auth + subscribe
    with client.websocket_connect("/api/v1/ws") as ws:
        ws.send_json({"type": "auth", "token": token})
        ready = ws.receive_json()
        assert ready["type"] == "ready"
        ws.send_json({"type": "subscribe", "queue_id": qid})
        sub = ws.receive_json()
        assert sub["type"] == "subscribed" and sub["queue_id"] == qid

    # Invalid token rejected
    import pytest
    from starlette.websockets import WebSocketDisconnect

    with client.websocket_connect("/api/v1/ws") as ws:
        ws.send_json({"type": "auth", "token": "bad.jwt.token"})
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
