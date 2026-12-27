# QueueLess — Technical Interview Preparation Guide

This guide explains **QueueLess** in plain English for computer science students preparing for campus placements, technical interviews, and system design discussions. Every file path, function name, and behavior below matches the actual implemented repository.

---

## 1. Elevator Pitch & Workflow

QueueLess solves a gap in virtual queue apps: knowing your token number (`OPD-024`) does not tell you **when to leave home**. QueueLess combines:
1. **3-click token booking** (`frontend/src/pages/HomePage.tsx` -> `POST /api/v1/tokens`)
2. **ACID-safe queue engine** (`backend/app/services/queue_engine.py`)
3. **Real-time WebSocket updates** (`backend/app/websocket/hub.py`)
4. **Smart Arrival Assistant** (`backend/app/services/arrival.py` + `frontend/src/features/arrival/arrival.ts`) that combines live queue wait + travel time + check-in buffer to show **Leave by**, **Report by**, **Expected turn**, and late-arrival warnings.

---

## 2. Technology-by-Technology Breakdown

### PostgreSQL 16 (`backend/app/models/__init__.py`)
- **Why used:** Authoritative relational store with ACID transactions, row-level locks (`FOR UPDATE`, `SKIP LOCKED`), and partial unique indexes.
- **Problem solved:** Prevents duplicate active tokens, double counter assignments, and queue capacity overruns under concurrent load.
- **Implementation:** Partial unique indexes `uq_active_token_per_user_queue` and `uq_counter_single_active`, plus `token_sequences` for gap-free daily token numbers (`OPD-001`, `OPD-002`).
- **If removed:** No durable source of truth; in-memory stores like Redis could lose tokens on crash.
- **Alternatives & trade-offs:** MySQL (fewer partial-index capabilities) or MongoDB (harder multi-table relational integrity). Chosen for strict correctness and SQL expressiveness.

### Valkey / Redis 8 (`backend/app/infrastructure/redis_client.py`, `backend/app/services/queue_index.py`)
- **Why used:** Fast in-memory data structures for queue position lookups (Sorted Sets), response caching, WebSocket event fan-out (Pub/Sub), rate limiting, and Celery broker.
- **Problem solved:** Avoids running `COUNT(*)` over PostgreSQL on every customer poll and enables multi-instance WebSocket broadcasting.
- **Implementation:** ZSET key `q:{queue_id}:{service_date}:w` with score `(9 - priority) * 1e13 + position_key_epoch_ms`. Wrapped in `safe()` so failures log warnings and fall back to PostgreSQL.
- **If removed:** System still works for persistence, but position lookups hit PostgreSQL directly and multiple API processes could not share WebSocket events.
- **Trade-offs:** Redis Pub/Sub is fire-and-forget (at-most-once), so clients re-fetch authoritative REST state on WebSocket reconnect.

### FastAPI + SQLAlchemy 2.x + Alembic (`backend/app/main.py`, `backend/alembic/`)
- **Why used:** Typed Python API with automatic OpenAPI docs (`/api/docs`), Pydantic v2 validation, native WebSocket support, and schema migrations.
- **If removed:** Manual validation, serialization, and schema drift between environments.

### Celery + Beat (`backend/app/workers/tasks.py`)
- **Why used:** Offloads delayed and periodic work (`enforce_no_show`, `sweep_no_shows`, `arrival_reminders`, `reconcile_redis`, `expire_stale_tokens`).
- **Implementation:** Every task is idempotent (row locks with `SKIP LOCKED` + unique notification `dedupe_key`).
- **If removed:** No-show expirations and departure reminders would require blocking HTTP requests or external cron scripts.

### React + TypeScript + TanStack Query + Zustand + Leaflet (`frontend/src/`)
- **Why used:** Mobile-first SPA/PWA with strict type safety, automatic query caching/invalidation on WebSocket events, lightweight auth state, and zero-cost OpenStreetMap maps via lazy-loaded `RouteMap.tsx`.

---

## 3. Seven Practical System Dry Runs

### Dry Run 1: Two customers join simultaneously when 1 slot remains
1. Both requests enter `join_queue()` (`backend/app/services/queue_engine.py`).
2. Both execute `SELECT * FROM queues WHERE id = :qid FOR UPDATE`. PostgreSQL grants the row lock to Request A; Request B blocks.
3. Request A counts active tokens (`9 < 10`), increments `token_sequences`, inserts `OPD-010`, commits, and releases the lock.
4. Request B acquires the lock, reads committed state (`10 >= 10`), raises `Conflict(code="queue_full")` -> HTTP 409. Capacity is never violated.

### Dry Run 2: Two staff counters press "Call Next" simultaneously
1. Counter 1 and Counter 2 each lock their own `service_counters` row (`FOR UPDATE`).
2. Both run `SELECT ... FROM tokens WHERE status = 'WAITING' ORDER BY priority DESC, queue_position_key, id LIMIT 1 FOR UPDATE SKIP LOCKED`.
3. Counter 1 locks `OPD-001`. Counter 2 skips `OPD-001` (because of `SKIP LOCKED`) and locks `OPD-002` — zero blocking, zero double-assignment.

### Dry Run 3: Customer cancels while staff clicks "Call Next"
1. Both `cancel_token()` and `call_next()` lock the `tokens` row (`FOR UPDATE`).
2. Whichever acquires the lock first transitions the token (`WAITING -> CANCELLED` or `WAITING -> CALLED`) and commits.
3. The second sees the updated status (`CANCELLED` is no longer `WAITING`, or `CALLED -> CANCELLED` is a valid customer cancellation) — no inconsistent state.

### Dry Run 4: Redis (Valkey) crashes or flushes mid-day
1. `redis_client.safe()` catches `RedisError` and returns fallback `None`.
2. `people_ahead()` in `queue_read.py` misses Redis ZSET, executes the authoritative PostgreSQL `COUNT(*)` query, and calls `rebuild_queue()` once Redis is back.
3. FastAPI startup and Celery Beat's `reconcile_redis` task rebuild all ZSETs atomically using `MULTI/EXEC`. Zero tokens are lost.

### Dry Run 5: Customer's WebSocket disconnects on a flaky mobile network
1. `useQueueSocket()` (`frontend/src/services/ws.ts`) detects `onclose`, switches status badge to `Reconnecting…`, and retries with exponential backoff (1s -> 2s -> 4s ... max 15s).
2. Meanwhile, TanStack Query's 30s `refetchInterval` keeps polling REST.
3. When WS reconnects and receives `ready`, `onReconnect()` immediately refetches `GET /api/v1/tokens/:id` so missed Pub/Sub events are reconciled.

### Dry Run 6: Queue wait time drops from 25 min to 15 min while customer is at home (15 min away)
1. Staff completes a service -> backend emits `token.completed` via Redis Pub/Sub after DB commit.
2. Customer's WebSocket receives the event -> refetches `GET /api/v1/tokens/:id` (updated `estimated_wait_minutes = 15`).
3. `ActiveTokenPage.tsx` recomputes `calculateArrival(now, 15, 15, 5)` locally in <1ms (without calling OSRM!).
4. `arrival (now + 15) >= service (now + 15)` -> status flips immediately from `ON_TRACK` to `LIKELY_LATE` with warning banner.

### Dry Run 7: OSRM routing provider times out
1. `POST /api/v1/routing/estimate` catches `httpx.TimeoutException` and raises `RoutingUnavailable("timeout")`.
2. Endpoint returns HTTP 200 `{ "available": false, "reason": "timeout", "straight_line_distance_m": 3710 }`.
3. UI keeps showing the token number, people ahead, and wait time; displays a clear routing-unavailable notice with straight-line distance (explicitly labelled not road distance) and lets the user enter manual travel minutes.

---

## 4. Fifty Project-Specific Interview Questions & Answers

### Beginner (1–17)
1. **What problem does QueueLess solve?** It solves both physical queue waiting and arrival-time coordination by telling users *when to leave* based on live wait + travel time + check-in buffer.
2. **Why build a PWA instead of native Android/iOS apps?** One responsive React codebase works across phones and desktops without app-store friction, while still supporting installability and an offline fallback page (`public/sw.js`).
3. **How does QueueLess achieve 3-click booking?** Category filter (click 1) -> inline service row selection (click 2) -> `Get Token` button (click 3), eliminating separate org/department/confirmation pages (`HomePage.tsx`).
4. **Why is PostgreSQL the source of truth instead of Redis?** PostgreSQL provides ACID durability, foreign keys, and partial unique indexes; Redis is an in-memory accelerator that can be flushed and rebuilt.
5. **What is the difference between `WAITING`, `CALLED`, `CHECKED_IN`, and `SERVING`?** Waiting in line -> summoned to a counter -> physically verified at desk -> actively being served (`state_machine.py`).
6. **Why store timestamps in UTC and compute `service_date` in organization timezone?** UTC prevents DST/offset bugs in arithmetic, while local `service_date` resets daily token numbers (`OPD-001`) at the venue's local midnight (`local_service_date()`).
7. **How are passwords stored?** Hashed with Argon2id via `argon2-cffi` (`core/security.py`); plaintext passwords are never stored or logged.
8. **Why does QueueLess use both an access token and a refresh token?** Short-lived JWT access tokens (15 min) limit exposure if leaked; long-lived opaque refresh tokens live in `HttpOnly; SameSite=Strict` cookies and can be revoked in PostgreSQL (`refresh_sessions`).
9. **How does the app support hospitals, banks, and universities with one frontend?** Backend `/api/v1/meta` returns industry metadata (`core/industries.py`: labels, icons, notices, priority categories) that React renders dynamically.
10. **Why not ask for GPS location on the landing page?** Privacy-by-design: users only see a location prompt when they explicitly click "Nearby registered venues" or "Use my location".
11. **What happens if a user denies location permission?** Booking and live queue tracking still work; they can click a starting point on the map or enter manual travel minutes.
12. **What is the Haversine formula used for?** Computing straight-line great-circle distance between two lat/lng points for nearby sorting and routing-failure fallbacks (`routing.py`).
13. **Why shouldn't straight-line distance be presented as road distance?** Roads curve and have one-ways; QueueLess explicitly labels Haversine output as "straight-line" and never fabricates road geometry.
14. **Why is there no AI/ML in the wait estimator?** Deterministic multi-counter list scheduling is explainable, predictable, requires no training pipeline, and handles edge cases cleanly (`estimator.py`).
15. **What happens if all counters close or a queue is paused?** The estimator returns `None` with an explicit reason (`no_open_counters` / `queue_paused`) instead of a misleading `0 min`.
16. **How do you prevent double-clicking "Get Token" from creating two tokens?** Frontend disables the button while pending AND sends a stable `Idempotency-Key` header; backend also enforces a partial unique index per user/queue.
17. **What does the PWA service worker cache?** Only static shell/assets (`/offline.html`, `/icon.svg`, `/assets/*`); it explicitly skips `/api/` so private or stale auth/queue responses are never cached.

### Intermediate (18–35)
18. **Explain how `SELECT ... FOR UPDATE` works in `join_queue`.** It locks the target `queues` row for the duration of the transaction, serializing concurrent joins to that specific queue while allowing other queues to run in parallel.
19. **Why use `SKIP LOCKED` in `call_next`?** When two counters call next at the same millisecond, Counter 2 skips the token row locked by Counter 1 and immediately claims the next waiting token instead of waiting.
20. **What is a partial unique index and where do you use it?** A unique index with a `WHERE` clause: `uq_active_token_per_user_queue` enforces uniqueness only for active statuses (`WAITING`, `CALLED`, `CHECKED_IN`, `SERVING`), allowing the same user to book again after `COMPLETED` or `CANCELLED`.
21. **How is refresh-token reuse detected?** Refresh tokens are rotated on every `/auth/refresh` call (`revoked_at` set). If a previously revoked token is presented again, all sessions in that `family_id` are immediately revoked (`api/v1/auth.py`).
22. **Why require `X-Requested-With: queueless` on `/auth/refresh` and `/auth/logout`?** Defense-in-depth CSRF protection for cookie-authenticated endpoints; simple cross-site HTML forms cannot attach custom headers.
23. **How do you prevent WebSocket JWTs from leaking into access logs?** The client opens `/api/v1/ws` without query params and sends `{"type":"auth","token":"..."}` as the first WebSocket frame (`websocket/hub.py`).
24. **Why publish Redis Pub/Sub events in an `after_commit` SQLAlchemy hook?** If published before `db.commit()`, a rolled-back transaction would broadcast ghost events to connected clients (`services/events.py`).
25. **How does Redis Sorted Set scoring preserve both priority and FIFO order?** Score = `(9 - priority) * 1e13 + queue_position_key_epoch_ms`. Higher priority produces a smaller score (earlier rank), and equal priorities sort strictly by timestamp (`queue_index.py`).
26. **How do you prevent priority tokens from starving regular customers?** `call_next()` tracks `consecutive_priority_calls` on the queue; once it reaches `max_consecutive` (default 2), it explicitly selects the oldest regular token (`priority == 0`).
27. **How does notification deduplication work?** `notifications` has `UniqueConstraint("user_id", "dedupe_key")` and `notify()` uses PostgreSQL `INSERT ... ON CONFLICT DO NOTHING`, making retried Celery jobs idempotent (`services/notifications.py`).
28. **Why separate local arrival calculation from backend routing calls?** Queue events can fire every few seconds; recalculating `T_service`, `T_report`, and `T_departure` in JavaScript (`arrival.ts`) takes <1ms and avoids hammering OSRM.
29. **How is organization-level tenant isolation enforced?** Every admin route extracts `org_id` from the URL, calls `require_admin(db, user, org_id)`, and verifies child entities (`Department`, `Service`, `Counter`) belong to that `org_id` (`api/v1/admin.py`).
30. **Why did you round origin coordinates in the routing cache key?** Rounding to 3 decimal places (~110 m) increases cache hits while avoiding storing exact user GPS coordinates in shared Redis memory (`routing.py`).
31. **How does the multi-counter wait estimator handle a long-running service?** Each busy counter's remaining time is `max(avg - elapsed, 1.0)` — a 1-minute floor so a service running past average never claims 0 minutes remaining.
32. **What happens when a staff member requeues a `NO_SHOW` token?** Allowed at most once (`MAX_RECALLS = 1`) on the same service date, placing the token behind the next 2 waiting customers (`REQUEUE_OFFSET = 2`) by adjusting `queue_position_key` without mutating `created_at`.
33. **How does the frontend avoid loading Leaflet before showing the token number?** `RouteMap` is dynamically imported via `React.lazy` and wrapped in `<Suspense>`, producing a separate JS chunk (`RouteMap-*.js`).
34. **Why does the Admin CSV export use authenticated `fetch()` instead of `<a href>`?** Browser navigation links do not send `Authorization: Bearer` headers; fetching with the bearer token and creating a Blob URL keeps exports authenticated.
35. **How are analytics metrics calculated?** Directly from PostgreSQL aggregates over `tokens` timestamps (`called_at - created_at`, `completed_at - service_started_at`, `NO_SHOW / (COMPLETED + NO_SHOW)`), never fabricated (`services/analytics.py`).

### Advanced (36–50)
36. **What is the subtle race condition with idempotency keys under concurrent retries, and how did you fix it?** If two identical retries check `idempotency_records` *before* locking `queues FOR UPDATE`, both miss; when Thread 1 commits, Thread 2 would hit `already_in_queue` unless it re-checks `idempotency_records` *inside* the `FOR UPDATE` lock (`queue_engine.py`).
37. **Why did `SELECT DISTINCT queues.*` fail on PostgreSQL during integration testing?** PostgreSQL does not define an equality operator for `JSON` columns (`priority_configuration`). Switching to PostgreSQL `DISTINCT ON (queues.id)` (`.distinct(Queue.id)`) resolved it (`staff.py`).
38. **How would QueueLess scale horizontally across 5 FastAPI instances?** API instances are stateless; PostgreSQL handles write concurrency via row locks; each API instance runs one Redis `PSUBSCRIBE ql:*` loop to fan out Pub/Sub events to its local WebSockets.
39. **What is the bottleneck of `SELECT queues ... FOR UPDATE` at extreme scale, and how would you evolve it?** It serializes joins *per queue*. For a single mega-queue receiving thousands of joins/sec, you could shard sequence generation or accept joins into a bounded stream/partition, trading strict instant capacity count for throughput.
40. **Why not use Redis Redlock instead of PostgreSQL row locks?** Redlock does not protect against GC pauses, clock skew, or split-brain writes to PostgreSQL. Since the token must be persisted in PostgreSQL anyway, PostgreSQL's own row lock + unique constraints are simpler and strictly stronger.
41. **What consistency guarantee does Redis ZSET have with PostgreSQL?** Eventual consistency with self-healing: mutations update Redis post-commit, cache misses fall back to PostgreSQL, and `reconcile_redis` atomically rebuilds ZSETs via `MULTI/EXEC` every 60 s.
42. **Why is Redis Pub/Sub not enough for guaranteed event delivery?** Pub/Sub drops messages when no subscriber is connected (e.g., during a client's 3-second reconnect). QueueLess solves this by treating WebSocket messages as invalidation hints and refetching authoritative REST state on reconnect.
43. **How do you prevent optimistic concurrency conflicts on tokens?** `Token` defines `__mapper_args__ = {"version_id_col": version}` alongside `SELECT ... FOR UPDATE`, catching stale updates at the ORM layer as well as the database layer.
44. **How do you make Celery background tasks safe when running multiple workers?** `enforce_no_show` and `expire_stale_tokens` use `FOR UPDATE SKIP LOCKED`, re-check token status and grace deadlines inside the transaction, and deduplicate notifications via unique constraints.
45. **How would you add a new organization category (e.g. "Salon")?** Add a `"SALON"` entry to `backend/app/core/industries.py` and seed/register organizations with `organization_type="SALON"`; the frontend reads `/api/v1/meta` dynamically.
46. **How do you protect against WebSocket memory exhaustion?** Unauthenticated sockets close after 5 s; subscriptions validate that `queue_id` exists in PostgreSQL and cap tracked channels; disconnects always clean up socket references in `finally: hub.drop(ws)`.
47. **What are the trade-offs of fixed-window vs sliding-window rate limiting?** Fixed-window (`INCR` + `EXPIRE`) uses O(1) memory and 1 Redis round-trip, at the cost of a possible 2× burst right across a window boundary — acceptable for login/join protection in an MVP.
48. **Why keep `arrival.ts` and `arrival.py` synchronized?** Backend needs arrival math for Celery departure reminders; frontend needs it for instant 0-latency recomputation when queue wait changes. Both share identical boundary test cases.
49. **How would you add live traffic-aware routing without changing the rest of the app?** Implement a new provider branch in `backend/app/services/routing.py` returning `RouteResult(..., traffic_aware=True)`; the rest of the backend and frontend already inspect `traffic_aware`.
50. **What security improvements would you add before a public internet production launch?** Enable HTTPS (`COOKIE_SECURE=true`), rotate `JWT_SECRET` via a secret manager, add CSP headers, configure PostgreSQL connection pooling (PgBouncer), and run a dedicated OSM tile/OSRM server.

---

## 5. Truthful ATS-Friendly Resume Bullet Points

- Engineered **QueueLess**, a full-stack location-aware virtual queue and arrival management PWA using **FastAPI, PostgreSQL 16, Valkey (Redis), Celery, React, TypeScript, and Leaflet/OSRM** with zero mandatory paid API dependencies.
- Designed a concurrency-safe queue engine using **PostgreSQL row-level locking (`SELECT ... FOR UPDATE`, `SKIP LOCKED`)**, partial unique indexes, and idempotency keys, verified via multi-threaded concurrency tests (0 capacity violations or double counter assignments).
- Implemented real-time queue tracking and a deterministic **Smart Arrival Assistant** using **Redis Sorted Sets**, **Redis Pub/Sub**, authenticated **WebSockets** with reconnect resynchronization, and multi-counter heap-based wait estimation.
- Built role-based customer, staff, and multi-tenant admin interfaces with Argon2id password hashing, rotating HttpOnly refresh tokens with reuse revocation, real-time Recharts analytics, Docker Compose orchestration, and GitHub Actions CI.
