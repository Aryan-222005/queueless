# QueueLess — Cost Audit & Zero-Cost Dependency Breakdown

QueueLess is designed to run for **₹0** during local development, evaluation, and initial MVP testing, with **zero mandatory paid APIs, zero credit cards, zero automatic billing, and zero paid trials**.

> **Important honesty note:** Open-source software and zero-cost public APIs do **not** mean unlimited free production hosting or unlimited public-server traffic. Every free public endpoint below has a fair-use policy and should be self-hosted or backed by dedicated infrastructure if scaled to high public traffic.

---

## 1. External Services & Dependencies

| Component | Service / Tool | Dev / MVP Cost | Credit Card Required? | Free Usage Limits & Permitted Use | QueueLess Safeguards | Fallback / Self-Hosted Option | Potential Production Cost |
|---|---|---|---|---|---|---|---|
| **Location Detection** | Browser Geolocation API (`navigator.geolocation`) | ₹0 | No | Unlimited; requires HTTPS in production (`localhost` exempt) and explicit user permission | Contextual request only; never stores continuous location history | Manual city search, quick presets (Agra/Mathura), or map pin click | ₹0 |
| **Map Tiles** | OpenStreetMap Standard Tiles (`tile.openstreetmap.org`) via Leaflet.js | ₹0 | No | Fair-use policy for light/dev usage; **not** for heavy commercial apps; attribution mandatory | Leaflet attribution included; map lazy-loaded | Self-hosted tile server (`openstreetmap-tile-server` / Protomaps PMTiles on object storage) | ₹0 locally; hosting cost if self-hosted or commercial tile provider at scale |
| **Establishment Discovery** | OpenStreetMap Overpass API (`overpass.kumi.systems`, `overpass.openstreetmap.fr`, `maps.mail.ru`, `overpass-api.de`) | ₹0 | No | Public fair-use rate limits (~2 concurrent queries/IP); attribution mandatory | 4-mirror failover, descriptive `User-Agent`, 10-min Valkey cache (rounded ~500 m cell), backend rate limit (30/min/IP) | Graceful "Discovery unavailable" notice; self-hosted Overpass or regional OSM extract | ₹0 locally; VPS RAM/disk if self-hosted |
| **Geocoding (City / Locality)** | OpenStreetMap Nominatim (`nominatim.openstreetmap.org`) | ₹0 | No | Max 1 req/sec, descriptive `User-Agent`, caching required, no bulk geocoding | 1-hour Valkey cache on forward & reverse lookups; backend rate limit (30/min/IP) | Coordinate fallback label + Agra/Mathura presets + map pin picker | ₹0 locally; self-hosted Nominatim / Photon if high volume |
| **Road-Based Routing (Driving, Walking, Cycling)** | FOSSGIS OSRM (`routing.openstreetmap.de/routed-{car,foot,bike}`) | ₹0 | No | Public demo fair-use policy; best-effort uptime; **not** live traffic-aware | Separate car/foot/bike endpoints, 5-min Valkey cache (origin rounded to ~110 m), rate limit (20–30/min), 8 s timeout | Manual travel-time input + straight-line Haversine (explicitly labelled not road distance); self-hosted OSRM via `docker compose --profile osrm up` | ₹0 locally; RAM/CPU for self-hosted regional OSRM (`~2–4 GB` RAM for India extract) |
| **Primary Database** | PostgreSQL 16 (Docker `postgres:16-alpine`) | ₹0 | No | Unlimited locally (PostgreSQL License) | Authoritative ACID persistence | Managed PostgreSQL (e.g., Neon/Supabase/RDS) or self-hosted VPS | ₹0 locally; ~₹400–₹1,500/mo on small VPS in production |
| **Cache, ZSET, Pub/Sub & Broker** | Valkey 8 (Docker `valkey/valkey:8-alpine`, BSD-3-Clause) | ₹0 | No | Unlimited locally (open-source Redis-compatible) | Graceful DB fallback if Valkey restarts; auto-reconciliation | Self-hosted Valkey on same VPS | ₹0 locally; included on VPS |
| **Background Workers** | Celery + Celery Beat | ₹0 | No | Unlimited (BSD License) | Idempotent tasks with `SKIP LOCKED` + notification deduplication | Runs alongside backend container | ₹0 locally |
| **Notifications** | Persistent PostgreSQL In-App Notifications + WebSockets | ₹0 | No | Unlimited (no SMS, WhatsApp, or paid push gateway) | Deduplicated via unique `(user_id, dedupe_key)` | Optional self-managed Web Push (VAPID) in future | ₹0 |
| **CI/CD** | GitHub Actions | ₹0 | No | Free for public repositories (standard GitHub limits) | Lints, typechecks, tests, and builds on push/PR | Local script execution | ₹0 for public repos |

---

## 2. Explicit Non-Dependencies (Avoided Paid Services)
- **No** Google Maps Platform / Places API / Directions API
- **No** Mapbox paid tiers
- **No** Twilio / MSG91 / WhatsApp Business API
- **No** OpenAI / Anthropic / Gemini paid LLM APIs
- **No** Auth0 / Clerk / Firebase / Supabase lock-in

---

## 3. Running Locally for ₹0 vs. Public Deployment

- **Local Development & Portfolio Demos (₹0):** Run `docker compose up --build` on Windows, macOS, or Linux. Every core feature — real Agra/Mathura/global OSM discovery, real OSRM driving/walking/cycling routing, PostgreSQL queue engine, Valkey real-time WebSockets, and dashboards — operates at **₹0** with no API keys or credit cards.
- **Public Production Deployment Considerations:**
  1. Compute + storage hosting (e.g., a single Linux VPS with Docker + HTTPS via Let's Encrypt / Caddy) is typically **not** permanently free without sleep/cold-start limits.
  2. Public Nominatim, Overpass, and FOSSGIS OSRM endpoints must **not** be relied upon for high-traffic production SLAs; deploy regional self-hosted OSRM (`docker compose --profile osrm up`) and a dedicated tile provider when scaling beyond low-volume MVP usage.
