# QueueLess — Architecture & Engineering Design

## 1. High-Level Design (HLD)
QueueLess is a **modular monolith** (FastAPI) paired with an asynchronous Celery worker/beat process, PostgreSQL 16 as the single authoritative datastore, and Valkey 8 (Redis-compatible) as a read/realtime accelerator.

### Why a Modular Monolith?
- Keeps transactional boundaries simple (single PostgreSQL database, ACID transactions across queues, tokens, events, and notifications).
- Avoids distributed-transaction complexity, network hops, and operational overhead of premature microservices.
- Modules are cleanly separated under `backend/app/` (`api/v1/`, `services/`, `models/`, `websocket/`, `workers/`, `infrastructure/`), enabling straightforward extraction later if traffic warrants it.

---

## 2. Concurrency & Race-Condition Strategy (`backend/app/services/queue_engine.py`)

PostgreSQL transactions + row-level locks + database constraints guarantee all critical invariants. Redis is **never** used as the sole lock for persistent correctness.

| Scenario | Mechanism | Guarantee |
|---|---|---|
| Simultaneous joins near capacity | `SELECT queues ... FOR UPDATE` serializes joins per queue; `token_sequences` upserted atomically in the same transaction | Exact capacity enforcement; gap-free unique `token_number` per `(queue_id, service_date)` |
| Duplicate active token by same user | App check + PostgreSQL partial unique index `uq_active_token_per_user_queue` on `(queue_id, user_id) WHERE status IN ('WAITING','CALLED','CHECKED_IN','SERVING')` | At most one active token per user per queue |
| Client retry after timeout | `idempotency_records(user_id, key)` checked before and **after** acquiring `Queue FOR UPDATE` | Same token returned; no duplicate row |
| Two counters calling next simultaneously | Counter row `FOR UPDATE` + candidate token `FOR UPDATE SKIP LOCKED` + partial unique index `uq_counter_single_active` | No customer assigned to two counters; parallel counters never block each other |
| Customer cancels while staff calls | Both lock the token row (`FOR UPDATE`); optimistic `version` column rejects stale writes | Clean serializable outcome (either `CANCELLED` or `CALLED`, never both) |
| Double-click "Complete Service" | Idempotent transition check (`if token.status == target: return token`) inside `FOR UPDATE` | Single `COMPLETED` event, 200 OK |

---

## 3. Redis (Valkey) Strategy & Recovery

- **Sorted Sets (`q:{queue_id}:{service_date}:w`)**: Score `(9 - priority) * 1e13 + queue_position_key_epoch_ms` gives $O(\log N)$ `ZRANK` position lookups while matching PostgreSQL's `ORDER BY priority DESC, queue_position_key ASC, id ASC`.
- **Caching**: Organization trees (`orgs:tree:*`, 5 min TTL), queue summaries (`qs:{queue_id}:summary`, 15 s TTL), average service durations (`qs:{queue_id}:avg`, 120 s TTL), and routing estimates (`route:*`, 5 min TTL). Invalidated post-commit via `after_commit` hooks.
- **Pub/Sub**: `ql:queue:{queue_id}` (PII-free public updates) and `ql:user:{user_id}` (private token/notification updates), published **only after** PostgreSQL commits (`app/services/events.py`).
- **Rate Limiting**: Fixed-window atomic `INCR` + `EXPIRE` on login, registration, token join/cancel, and routing endpoints. Fails open if Redis is temporarily unreachable.
- **Recovery**: If Valkey restarts or flushes:
  1. `people_ahead()` in `queue_read.py` transparently falls back to an authoritative PostgreSQL `COUNT(*)` query and triggers `rebuild_queue()`.
  2. `reconcile_redis()` runs on FastAPI startup and every 60 seconds via Celery Beat using `MULTI/EXEC` pipelines so readers never observe half-built sets.

---

## 4. WebSocket Architecture (`backend/app/websocket/hub.py`)
- Clients authenticate via the **first WebSocket message** (`{"type":"auth","token":"<JWT>"}`) rather than query parameters so JWTs never appear in server/proxy access logs.
- One background Redis `PSUBSCRIBE ql:*` loop per API worker fans events out to local sockets, enabling horizontal scaling of FastAPI instances.
- Heartbeat pings run every 25 s; clients deduplicate events by `event.id` and refetch authoritative REST state immediately after reconnecting (since Redis Pub/Sub is at-most-once, not a durable log).

---

## 5. Waiting-Time Estimation (`backend/app/services/estimator.py`)
Deterministic multi-counter list scheduling using a min-heap:
1. Initialize heap with each open counter's remaining time: `max(avg - elapsed, 1.0)` for busy counters (1-minute floor prevents 0-minute glitches on long-running services) and `0.0` for idle counters.
2. Assign each customer ahead to the earliest-free counter, adding `avg` minutes.
3. Return the heap minimum. If the queue is `PAUSED`/`CLOSED` or `open_counters == 0`, return `None` with an explicit reason.

---

## 6. Routing Abstraction & Location Privacy
- **Privacy**: Geolocation is requested only on explicit user action. Coordinates are never stored in PostgreSQL or logged in HTTP request logs (query strings are omitted from structured logs). Route cache keys round origin coordinates to 3 decimal places (~110 m). Only the scalar travel duration (minutes) is shared temporarily in Redis (`arrival:{token_id}`, 30 min TTL) for departure reminders.
- **Fallbacks**: When routing fails or permission is declined, queue tracking continues uninterrupted; users can click a starting point on the map or enter travel duration manually.

---

## 7. Security Design
- Passwords hashed with **Argon2id** (`argon2-cffi`).
- Short-lived JWT access tokens (15 min) + opaque SHA-256 hashed refresh tokens in `HttpOnly; SameSite=Strict` cookies with **rotation and family revocation on reuse**.
- Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) require `X-Requested-With: queueless` CSRF header.
- Strict backend RBAC (`app/services/authz.py`) and organization-level tenant isolation on every staff/admin endpoint.
- Sensitive operations write to `audit_logs`.
