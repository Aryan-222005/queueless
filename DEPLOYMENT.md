# QueueLess — Deployment Guide (Zero Mandatory API Cost)

QueueLess is a full-stack modular monolith (FastAPI + PostgreSQL 16 + Valkey 8 + Celery + React/Vite/Tailwind PWA).
All core features run locally and in initial MVP deployments with **₹0 in mandatory API fees**.

---

## 1. Six Primary Sectors Supported
1. **Healthcare** (`HEALTHCARE`) — Hospitals, Clinics, Diagnostic centres, Dental clinics, Eye care centres, Pharmacies
2. **Banking** (`BANK`) — Public/Private/Cooperative banks, Financial service branches
3. **Government** (`GOVERNMENT`) — RTO, Aadhaar, Passport, Municipal, Tehsil, Citizen service centres
4. **Utilities** (`UTILITIES`) — Public-facing electricity, water supply & gas customer service centres (substations/transformers excluded)
5. **Education** (`EDUCATION`) — Universities, Colleges, Admission centres, Administrative offices
6. **Service Centres** (`SERVICE_CENTRE`) — Telecom, Mobile, Electronics, Automobile & Authorized repair centres

> Legacy `OFFICE`, `HOSPITAL`, and `UNIVERSITY` database records remain preserved and mapped safely without deleting data.

---

## 2. Environment Variables
Copy `.env.example` to `.env` and replace secrets before any public deployment:

| Variable | Purpose | Production Requirement |
| --- | --- | --- |
| `ENVIRONMENT` | `development` or `production` | Set to `production` |
| `DATABASE_URL` | PostgreSQL SQLAlchemy URL | Managed/persistent PostgreSQL 16+ |
| `REDIS_URL` | Valkey/Redis cache & queue index | Persistent/managed Redis-compatible instance |
| `CELERY_BROKER_URL` | Celery broker URL | Same Redis/Valkey instance (DB 1) |
| `JWT_SECRET` | HS256 signing key | **Random ≥ 32 bytes** (`openssl rand -hex 32`) |
| `COOKIE_SECURE` | Secure refresh cookie flag | **`true` over HTTPS** |
| `CORS_ORIGINS` | Comma-separated allowed origins | Exact deployed frontend URL(s) |
| `ROUTING_PROVIDER` | `osrm_public` \| `osrm_self` \| `simulation` | `osrm_public` for low-volume MVP |
| `UPLOAD_DIR` | Private verification document path | Persistent volume mount (never public static) |
| `MAX_UPLOAD_MB` | Upload size limit | Default `5` (PDF/JPG/PNG magic-byte checked) |

---

## 3. Recommended Low/Zero-Cost MVP Deployment Architecture

- **Frontend (React/Vite PWA):** Deploy `frontend/` as a static site (e.g., Cloudflare Pages / Vercel / Netlify free tier).
  - Build command: `npm ci && npm run build`
  - Output directory: `dist`
  - Configure reverse proxy or `VITE_API_BASE_URL` pointing to your backend `/api/v1` over HTTPS.
- **Backend API (FastAPI + Uvicorn):** Deploy `backend/` on any Docker-capable host (Render, Fly.io, Railway, or a single VPS).
  - Build: `docker build -t queueless-backend ./backend`
  - Start command: `alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000`
  - Health check path: `/api/v1/health`
- **Database & Cache:** PostgreSQL 16 + Valkey/Redis (same host or free/starter tier with backups enabled).
- **WebSockets:** Ensure reverse proxy passes `Upgrade: websocket` and `Connection: upgrade` headers for `/api/v1/ws/*`.

### Free-tier & Public API Limitations
- Public Overpass, Nominatim, and FOSSGIS OSRM endpoints have fair-use rate limits and **no uptime SLA**. Do not assume unlimited traffic.
- Public OpenStreetMap tile servers (`tile.openstreetmap.org`) are suitable for development/low-volume demos only; switch to a compliant tile host or self-hosted tiles as traffic grows.
- Standard OSRM routing is **not live traffic-aware**.
- Never commit `.env` files or run `docker compose down -v` in production.

---

## 4. Database Migrations & Backup / Restore
Apply migrations safely without resetting data:
```bash
docker compose exec backend alembic upgrade head
```

Backup PostgreSQL:
```bash
docker compose exec -T postgres pg_dump -U queueless queueless > backup_$(date +%Y%m%d).sql
```

Restore PostgreSQL:
```bash
cat backup_YYYYMMDD.sql | docker compose exec -T postgres psql -U queueless -d queueless
```

---

## 5. Local Windows PowerShell Update & Run Commands
```powershell
git pull origin feat/phase8-real-world-integration
docker compose up --build -d backend frontend
docker compose exec backend alembic upgrade head
docker compose ps
```
Open: `http://localhost:8080`
