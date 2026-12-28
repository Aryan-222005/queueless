"""Regression tests for operational readiness, Go Live validation, and single-use staff invitations."""

import hashlib
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.api.v1 import admin, auth
from app.core.errors import Conflict, Forbidden, Unauthorized


def test_readiness_and_customer_state_distinguish_verification_from_live():
    org = SimpleNamespace(
        id=uuid.uuid4(),
        name="Test Clinic",
        organization_type="HEALTHCARE",
        physical_address="123 Main Road, Agra 282005",
        latitude=27.21,
        longitude=78.01,
        contact_phone="+91-562-2221111",
        is_demo=False,
        verification_status="PENDING",
        status="INACTIVE",
    )
    db = MagicMock()
    db.scalar.return_value = 0

    r = admin.compute_readiness(db, org)
    assert r["ready"] is False
    assert r["is_live"] is False
    assert r["customer_state"] == "PENDING_VERIFICATION"

    org.verification_status = "VERIFIED"
    r2 = admin.compute_readiness(db, org)
    assert r2["ready"] is False
    assert r2["customer_state"] == "VERIFIED_SETUP_INCOMPLETE"

    # Once all operational checks pass (dept/service/counter/staff >= 1)
    db.scalar.return_value = 1
    r3 = admin.compute_readiness(db, org)
    assert r3["ready"] is True
    assert r3["is_live"] is False
    assert r3["customer_state"] == "READY_TO_GO_LIVE"

    # After Go Live
    org.status = "ACTIVE"
    r4 = admin.compute_readiness(db, org)
    assert r4["is_live"] is True
    assert r4["customer_state"] == "VERIFIED_AND_OPERATIONAL"

    # Suspended overrides verification
    org.status = "SUSPENDED"
    r5 = admin.compute_readiness(db, org)
    assert r5["ready"] is False
    assert r5["customer_state"] == "SUSPENDED"


def test_invitation_lifecycle_single_use_and_email_match(monkeypatch):
    store: dict[str, dict] = {}
    monkeypatch.setattr("app.infrastructure.redis_client.cache_get", lambda k: store.get(k))
    monkeypatch.setattr("app.infrastructure.redis_client.cache_set", lambda k, v, ttl=0: store.__setitem__(k, v))
    monkeypatch.setattr("app.api.v1.admin.audit", lambda *a, **k: None)
    monkeypatch.setattr("app.api.v1.admin._org", lambda db, u, oid: SimpleNamespace(id=oid, name="Demo Org"))
    monkeypatch.setattr("app.api.v1.auth.rate_limit", lambda *a, **k: None)

    org_id = uuid.uuid4()
    db = MagicMock()
    admin_user = SimpleNamespace(id=uuid.uuid4())
    body = admin.StaffInviteIn(full_name="Staff One", email="staff1@example.com", role="STAFF")

    res = admin.create_invitation(org_id, body, admin_user, db)
    assert res["status"] == "PENDING"
    assert res["invite_path"].startswith("/register?invite=")
    raw_token = res["invite_path"].split("invite=")[1]
    token_hash = hashlib.sha256(raw_token.encode()).hexdigest()

    # Raw token is NOT stored in org invitation list
    listed = admin.list_invitations(org_id, admin_user, db)["items"]
    assert len(listed) == 1
    assert "token_hash" not in listed[0]
    assert raw_token not in str(listed[0])

    # Email mismatch rejected
    req = MagicMock()
    resp = MagicMock()
    with pytest.raises(Forbidden) as exc_email:
        auth.accept_invitation(
            auth.AcceptInviteIn(token=raw_token, email="attacker@example.com", password="Password123!"),
            req,
            resp,
            db,
        )
    assert exc_email.value.code == "invite_email_mismatch"

    # Expired invitation rejected
    store[f"invite:tok:{token_hash}"]["expires_at"] = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    with pytest.raises(Unauthorized) as exc_exp:
        auth.accept_invitation(
            auth.AcceptInviteIn(token=raw_token, email="staff1@example.com", password="Password123!"),
            req,
            resp,
            db,
        )
    assert exc_exp.value.code == "invite_expired"

    # Restore expiry, revoke, and confirm revoked invitation cannot be redeemed
    store[f"invite:tok:{token_hash}"]["expires_at"] = (datetime.now(UTC) + timedelta(hours=24)).isoformat()
    admin.revoke_invitation(org_id, res["id"], admin_user, db)
    with pytest.raises(Conflict) as exc_rev:
        auth.accept_invitation(
            auth.AcceptInviteIn(token=raw_token, email="staff1@example.com", password="Password123!"),
            req,
            resp,
            db,
        )
    assert exc_rev.value.code == "invite_revoked"
