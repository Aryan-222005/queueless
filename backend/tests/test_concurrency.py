"""Concurrency tests against real PostgreSQL row-level locking and constraints."""

import uuid
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.core.security import hash_password
from app.models import (
    CounterAssignment,
    Department,
    Organization,
    OrganizationMembership,
    Queue,
    Service,
    ServiceCounter,
    Token,
    User,
)
from app.services import queue_engine


def _setup_isolated_queue(capacity: int = 10, num_counters: int = 2):
    with SessionLocal() as db:
        slug = f"conc-{uuid.uuid4().hex[:8]}"
        org = Organization(name="Concurrency Lab", slug=slug, organization_type="OTHER", physical_address="Lab", timezone="UTC")
        db.add(org)
        db.flush()
        dept = Department(organization_id=org.id, name="Main", department_code="MAIN")
        db.add(dept)
        db.flush()
        svc = Service(department_id=dept.id, name="Test Svc", service_code="TST")
        db.add(svc)
        db.flush()
        queue = Queue(service_id=svc.id, name="Test Queue", token_prefix="TST", status="OPEN",
                      maximum_capacity=capacity, requires_check_in=False)
        db.add(queue)
        db.flush()
        staff = User(full_name="Staff", email=f"staff-{slug}@example.com", password_hash=hash_password("Pass1234!"))
        db.add(staff)
        db.flush()
        db.add(OrganizationMembership(organization_id=org.id, user_id=staff.id, role="STAFF"))
        counters = []
        for i in range(num_counters):
            c = ServiceCounter(department_id=dept.id, counter_name=f"C{i+1}", status="OPEN")
            db.add(c)
            db.flush()
            db.add(CounterAssignment(counter_id=c.id, staff_id=staff.id, queue_id=queue.id))
            counters.append(c.id)
        db.commit()
        return queue.id, staff.id, counters


def _make_users(n: int) -> list[uuid.UUID]:
    ids = []
    pw = hash_password("Pass1234!")
    with SessionLocal() as db:
        for _ in range(n):
            u = User(full_name="Tester", email=f"u-{uuid.uuid4().hex[:10]}@example.com", password_hash=pw)
            db.add(u)
            db.flush()
            ids.append(u.id)
        db.commit()
    return ids


def test_simultaneous_joins_respect_capacity_and_unique_numbers():
    queue_id, _, _ = _setup_isolated_queue(capacity=8, num_counters=1)
    user_ids = _make_users(16)

    def _join(uid):
        with SessionLocal() as db:
            u = db.get(User, uid)
            try:
                t = queue_engine.join_queue(db, u, queue_id, None)
                return ("ok", t.token_number)
            except Exception as exc:
                return ("err", getattr(exc, "code", str(exc)))

    with ThreadPoolExecutor(max_workers=16) as pool:
        results = list(pool.map(_join, user_ids))

    ok = [num for status, num in results if status == "ok"]
    errs = [code for status, code in results if status == "err"]
    assert len(ok) == 8
    assert len(set(ok)) == 8  # every token number unique
    assert all(c == "queue_full" for c in errs)


def test_concurrent_idempotent_retries_create_single_token():
    queue_id, _, _ = _setup_isolated_queue(capacity=10, num_counters=1)
    uid = _make_users(1)[0]
    key = f"retry-{uuid.uuid4().hex}"

    def _join(_):
        with SessionLocal() as db:
            return queue_engine.join_queue(db, db.get(User, uid), queue_id, key).id

    with ThreadPoolExecutor(max_workers=6) as pool:
        token_ids = list(pool.map(_join, range(6)))

    assert len(set(token_ids)) == 1
    with SessionLocal() as db:
        count = db.scalar(select(func.count()).select_from(Token).where(Token.queue_id == queue_id))
        assert count == 1


def test_two_counters_calling_next_simultaneously_never_double_assign():
    queue_id, staff_id, counters = _setup_isolated_queue(capacity=10, num_counters=2)
    uid = _make_users(1)[0]
    with SessionLocal() as db:
        queue_engine.join_queue(db, db.get(User, uid), queue_id, None)

    def _call(cid):
        with SessionLocal() as db:
            t = queue_engine.call_next(db, db.get(User, staff_id), cid)
            return t.id if t else None

    with ThreadPoolExecutor(max_workers=2) as pool:
        claimed = list(pool.map(_call, counters))

    non_none = [c for c in claimed if c is not None]
    assert len(non_none) == 1  # exactly one counter claimed the single waiting token


def test_concurrent_cancel_vs_call_next_and_double_complete():
    queue_id, staff_id, counters = _setup_isolated_queue(capacity=10, num_counters=1)
    uid = _make_users(1)[0]
    with SessionLocal() as db:
        tok = queue_engine.join_queue(db, db.get(User, uid), queue_id, None)

    def _cancel():
        with SessionLocal() as db:
            try:
                return queue_engine.cancel_token(db, db.get(User, uid), tok.id).status
            except Exception as exc:
                return getattr(exc, "code", "err")

    def _call():
        with SessionLocal() as db:
            t = queue_engine.call_next(db, db.get(User, staff_id), counters[0])
            return t.status if t else "none"

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_cancel)
        f2 = pool.submit(_call)
        r1, r2 = f1.result(), f2.result()

    with SessionLocal() as db:
        final = db.get(Token, tok.id)
        assert final.status in ("CANCELLED", "CALLED")
        assert (r1, r2) != ("none", "none")

    # Double complete test on a fresh token
    uid2 = _make_users(1)[0]
    with SessionLocal() as db:
        t2 = queue_engine.join_queue(db, db.get(User, uid2), queue_id, None)
        if db.get(Token, tok.id).status == "CALLED":
            queue_engine.cancel_token(db, db.get(User, uid), tok.id)
        called = queue_engine.call_next(db, db.get(User, staff_id), counters[0])
        assert called and called.id == t2.id
        queue_engine.staff_transition(db, db.get(User, staff_id), t2.id, "SERVING")

    def _complete(_):
        with SessionLocal() as db:
            return queue_engine.staff_transition(db, db.get(User, staff_id), t2.id, "COMPLETED").status

    with ThreadPoolExecutor(max_workers=4) as pool:
        statuses = list(pool.map(_complete, range(4)))
    assert all(s == "COMPLETED" for s in statuses)
