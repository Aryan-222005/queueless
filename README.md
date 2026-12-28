# QueueLess

**Know when to leave, not just when it's your turn.**

*Join remotely. Track your turn. Arrive on time.*

QueueLess is a full-stack, location-aware real-time virtual queue and arrival management platform built as a responsive web application and installable Progressive Web App (PWA). It pairs deterministic queue management with a **Smart Arrival Assistant** that combines live queue wait times, travel duration, and check-in buffers to tell customers exactly when to leave — without mandatory paid APIs or AI/ML dependencies.

---

## Core Differentiators

1. **Minimal-click token booking (≤ 3 primary interactions)** — Returning customers filter by category, select a service inline, and tap **Get Token** to land directly on their live token screen. Favourites and recently used services enable 1-click repeat booking.
2. **Concurrency-safe real-time queue engine** — PostgreSQL row-level locking (`SELECT ... FOR UPDATE`, `SKIP LOCKED`), partial unique indexes, optimistic versioning, and idempotency keys prevent duplicate tokens, capacity breaches, and double counter assignments under concurrent load.
3. **Smart Arrival Assistant** — Dynamically computes expected service time, recommended reporting time, recommended departure time, available buffer, and status (`ON_TRACK`, `LEAVE_NOW`, `AT_RISK`, `LIKELY_LATE`, `ESTIMATE_UNAVAILABLE`) with interactive OpenStreetMap/Leaflet routing and manual fallbacks.
4. **Industry-specific adaptive UI (6 sectors)** — One shared React codebase adapts terminology, metadata fields, priority rules, and notices for **Healthcare**, **Banking**, **Government**, **Utilities**, **Education**, and **Service Centres** via backend configuration (`/api/v1/meta`). See [DEPLOYMENT.md](DEPLOYMENT.md) for zero-mandatory-cost deployment instructions.

---

## Architecture Overview

```mermaid
flowchart LR
    Client["React + Vite + TS PWA<br/>(Leaflet + WebSocket)"]
    API["FastAPI Modular Monolith<br/>(REST + WebSocket Hub)"]
    PG[("PostgreSQL 16<br/>(Authoritative Store)")]
    Valkey[("Valkey / Redis 8<br/>(ZSET, Cache, Pub/Sub, Rate Limit)")]
    Worker["Celery Worker & Beat<br/>(No-show, Reminders, Reconcile)"]
    OSRM["Routing Provider<br/>(Simulation / Public OSRM / Self-hosted OSRM)"]

    Client -->|HTTPS REST / WSS| API
    API -->|ACID Transactions| PG
    API -->|ZSET / Cache / PubSub| Valkey
    API -->|Route Estimates| OSRM
    Worker -->|Jobs & Reconcile| PG
    Worker -->|Broker & ZSET| Valkey
```

---

## Token Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> WAITING: Join Queue
    WAITING --> CALLED: Staff Call Next
    WAITING --> CANCELLED: Customer Cancel
    WAITING --> EXPIRED: End of Service Day

    CALLED --> CHECKED_IN: Staff Confirm Check-in
    CALLED --> SERVING: Start Service (if check-in not required)
    CALLED --> NO_SHOW: Grace Period Elapsed
    CALLED --> WAITING: Staff Requeue
    CALLED --> CANCELLED: Customer Cancel

    CHECKED_IN --> SERVING: Staff Start Service
    CHECKED_IN --> WAITING: Staff Requeue
    CHECKED_IN --> CANCELLED: Customer Cancel

    SERVING --> COMPLETED: Staff Complete Service
    NO_SHOW --> WAITING: Staff Recall (max once, same day)

    COMPLETED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

---

## Database Schema (ER Overview)

```mermaid
erDiagram
    users ||--o{ organization_memberships : has
    users ||--o{ refresh_sessions : holds
    users ||--o{ tokens : books
    users ||--o{ notifications : receives
    users ||--o{ favourites : saves
    organizations ||--o{ organization_memberships : scopes
    organizations ||--o{ departments : contains
    organizations ||--o{ audit_logs : records
    departments ||--o{ services : offers
    departments ||--o{ service_counters : operates
    services ||--o{ queues : serves
    queues ||--o{ tokens : issues
    queues ||--o{ token_sequences : numbers
    service_counters ||--o{ counter_assignments : maps
    tokens ||--o{ token_events : logs
    tokens ||--o{ late_requests : requests
```

---

## Smart Arrival Assistant Algorithm

Given current time $T_{\text{now}}$, estimated queue wait $T_{\text{queue}}$, travel duration $T_{\text{travel}}$, and check-in buffer $T_{\text{buffer}}$ (default 5 min):

- $T_{\text{service}} = T_{\text{now}} + T_{\text{queue}}$ (Expected turn)
- $T_{\text{report}} = T_{\text{service}} - T_{\text{buffer}}$ (Recommended reporting time)
- $T_{\text{departure}} = T_{\text{report}} - T_{\text{travel}}$ (Recommended departure time)
- $S = T_{\text{queue}} - T_{\text{travel}} - T_{\text{buffer}}$ (Available buffer / slack)
- $T_{\text{arrival}} = T_{\text{now}} + T_{\text{travel}}$ (Estimated arrival if leaving now)

| Condition | Status |
|---|---|
| Missing/negative wait or travel estimate | `ESTIMATE_UNAVAILABLE` |
| $T_{\text{arrival}} \ge T_{\text{service}}$ | `LIKELY_LATE` |
| $S < 0$ (and $T_{\text{arrival}} < T_{\text{service}}$) | `AT_RISK` |
| $0 \le S < 5$ min | `LEAVE_NOW` |
| $S \ge 5$ min | `ON_TRACK` |

---

## Tech Stack

- **Frontend:** React 18, Vite, TypeScript, Tailwind CSS, React Router, TanStack Query, Zustand, React Hook Form, Zod, Recharts, Lucide React, Leaflet (OpenStreetMap), Vitest, React Testing Library, ESLint
- **Backend:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.x, Alembic, WebSockets, PyJWT, Argon2id (`argon2-cffi`), Celery + Beat, Ruff, Pytest
- **Data & Realtime:** PostgreSQL 16 (authoritative persistence), Valkey 8 / Redis-compatible (Sorted Sets, cache, Pub/Sub, rate limiting, Celery broker)
- **DevOps & Load Testing:** Docker, Docker Compose (with optional `osrm` profile), GitHub Actions CI, Locust

---

## Zero Mandatory Paid APIs

- **Location:** Native browser Geolocation API (requested contextually, never on page load).
- **Maps:** Leaflet with OpenStreetMap tiles (attributed; production deployments should use a dedicated tile host or respect OSM tile usage policy).
- **Routing:** Configurable backend provider (`ROUTING_PROVIDER`):
  - `simulation` (default for local dev/tests) — deterministic Haversine × 1.35 estimate, explicitly badged as simulated.
  - `osrm_public` — public OSRM demo server (`driving` only, low-volume dev use).
  - `osrm_self` — self-hosted OSRM via `docker compose --profile osrm up`.
- **Notifications:** Persistent in-app notifications stored in PostgreSQL with unique deduplication keys. No paid SMS/WhatsApp/email services required.
- *Note on hosting:* Zero paid API dependencies do not mean permanently free production hosting — you still need compute/database hosting for production deployments.

---

## Quick Start

### Option A: Docker Compose (full stack)

```bash
cp .env.example .env
docker compose up --build
```

In a second terminal, seed fictional development demo data (idempotent):

```bash
docker compose exec backend python scripts/seed.py
```

Open `http://localhost:8080` (API docs at `http://localhost:8000/api/docs`).

### Option B: Local Development (with Dockerized Postgres + Valkey)

```bash
# 1. Start PostgreSQL & Valkey
docker compose up -d postgres valkey

# 2. Backend
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/alembic upgrade head
.venv/bin/python scripts/seed.py
.venv/bin/uvicorn app.main:app --reload --port 8000

# 3. Frontend (new terminal)
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`.

---

## Development-Only Demo Accounts

Password for all seeded development accounts: **`DemoPass123!`**

| Role | Email | Scope |
|---|---|---|
| Customer | `customer@demo.queueless.dev` | Service discovery, booking, arrival assistant |
| Hospital Staff | `staff.hospital@demo.queueless.dev` | St. Jude Community Hospital (Demo) counters |
| Hospital Admin | `admin.hospital@demo.queueless.dev` | St. Jude Community Hospital (Demo) admin |
| Bank Staff | `staff.bank@demo.queueless.dev` | Deccan Metro Bank — Indiranagar (Demo) counters |
| Bank Admin | `admin.bank@demo.queueless.dev` | Deccan Metro Bank — Indiranagar (Demo) admin |

*The seed script refuses to run when `ENVIRONMENT=production`.*

---

## Running Tests & Quality Checks

```bash
# Backend (unit, integration against real PostgreSQL/Valkey, concurrency, lint)
cd backend
.venv/bin/ruff check app scripts tests
.venv/bin/pytest -v

# Frontend (typecheck, ESLint, Vitest + RTL, production build)
cd frontend
npm run typecheck
npm run lint
npm test
npm run build

# Load testing (requires locust installed)
locust -f load_tests/locustfile.py --host http://localhost:8000 --headless -u 30 -r 5 -t 30s
```

---

## Screenshot

![QueueLess Admin Analytics Dashboard](docs/screenshots/admin-analytics.png)

---

## Documentation

- [Architecture, Concurrency & Design Decisions](docs/ARCHITECTURE.md)
- [Interview Preparation Guide (50+ Q&A & Dry Runs)](INTERVIEW_GUIDE.md)

---

## Known Limitations & Future Improvements

- Standard OSRM routing is not live traffic-aware; travel durations are estimates and labelled as such.
- Web Push notifications while the browser is closed are not enabled by default (requires VAPID key setup).
- QR-based counter check-in and multi-queue services per department are deferred to post-MVP iterations.
