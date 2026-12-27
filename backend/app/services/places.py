"""Real-world establishment discovery (Overpass API) and geocoding (Nominatim).

Strict zero-cost & honesty guarantees:
  * Uses public OpenStreetMap Overpass mirrors and Nominatim with a descriptive
    User-Agent and Valkey caching so public servers are never hammered.
  * Never fabricates missing fields (phone, website, opening hours, address):
    any attribute absent in OSM tags is returned as None.
  * Every returned place is explicitly tagged `venue_tier = "DISCOVERY_ONLY"`
    and `source = "openstreetmap"` so it is never confused with a verified
    participating QueueLess partner.
"""

import hashlib
import logging
from typing import Any

import httpx

from app.core.config import get_settings
from app.infrastructure.redis_client import cache_get, cache_set
from app.services.routing import haversine_m

log = logging.getLogger("queueless.places")

# Mapping from QueueLess category -> Overpass tag filters
CATEGORY_FILTERS: dict[str, list[tuple[str, str]]] = {
    "HOSPITAL": [("amenity", "hospital"), ("amenity", "clinic")],
    "BANK": [("amenity", "bank")],
    "UNIVERSITY": [("amenity", "university"), ("amenity", "college")],
    "GOVERNMENT": [("office", "government"), ("amenity", "courthouse"), ("amenity", "townhall"), ("amenity", "post_office")],
    "OFFICE": [("office", "company"), ("office", "administrative"), ("office", "telecommunication"), ("office", "insurance")],
}


def _classify(tags: dict[str, str]) -> str:
    amenity = tags.get("amenity", "")
    office = tags.get("office", "")
    if amenity in ("hospital", "clinic"):
        return "HOSPITAL"
    if amenity == "bank":
        return "BANK"
    if amenity in ("university", "college"):
        return "UNIVERSITY"
    if office == "government" or amenity in ("courthouse", "townhall", "post_office"):
        return "GOVERNMENT"
    if office:
        return "OFFICE"
    return "OTHER"


def _build_address(tags: dict[str, str]) -> str | None:
    if tags.get("addr:full"):
        return tags["addr:full"]
    parts = [
        tags.get("addr:housenumber"),
        tags.get("addr:street"),
        tags.get("addr:suburb") or tags.get("addr:neighbourhood"),
        tags.get("addr:city") or tags.get("addr:town") or tags.get("addr:district"),
        tags.get("addr:state"),
        tags.get("addr:postcode"),
    ]
    cleaned = [p.strip() for p in parts if p and p.strip()]
    return ", ".join(cleaned) if cleaned else None


def _build_overpass_query(lat: float, lng: float, radius_m: int, category: str | None) -> str:
    if category and category in CATEGORY_FILTERS:
        filters = CATEGORY_FILTERS[category]
    else:
        filters = [pair for pairs in CATEGORY_FILTERS.values() for pair in pairs]

    clauses = []
    for key, val in filters:
        clauses.append(f'nwr["{key}"="{val}"]["name"](around:{radius_m},{lat:.5f},{lng:.5f});')
    body = "\n  ".join(clauses)
    return f"[out:json][timeout:12];\n(\n  {body}\n);\nout center 60;"


def _parse_elements(elements: list[dict[str, Any]], origin_lat: float, origin_lng: float, q: str | None) -> list[dict]:
    seen: set[str] = set()
    items: list[dict] = []
    needle = q.lower().strip() if q else ""

    for el in elements:
        tags = el.get("tags") or {}
        name = (tags.get("name") or "").strip()
        if not name:
            continue
        lat = el.get("lat") if el.get("lat") is not None else (el.get("center") or {}).get("lat")
        lng = el.get("lon") if el.get("lon") is not None else (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue

        dedupe_key = f"{name.lower()}:{round(float(lat), 4)}:{round(float(lng), 4)}"
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        address = _build_address(tags)
        locality = tags.get("addr:suburb") or tags.get("addr:city") or tags.get("addr:town") or None
        if needle and needle not in name.lower() and needle not in (address or "").lower() and needle not in (locality or "").lower():
            continue

        dist = round(haversine_m(origin_lat, origin_lng, float(lat), float(lng)))
        items.append({
            "osm_id": f"{el.get('type', 'node')}/{el.get('id')}",
            "venue_tier": "DISCOVERY_ONLY",
            "source": "openstreetmap",
            "name": name,
            "type": _classify(tags),
            "address": address,
            "locality": locality,
            "latitude": round(float(lat), 6),
            "longitude": round(float(lng), 6),
            "straight_line_distance_m": dist,
            "opening_hours": tags.get("opening_hours") or None,
            "website": tags.get("website") or tags.get("contact:website") or None,
            "phone": tags.get("phone") or tags.get("contact:phone") or None,
            "operator": tags.get("operator") or None,
        })

    items.sort(key=lambda x: x["straight_line_distance_m"])
    return items[:40]


def discover_nearby_places(
    lat: float,
    lng: float,
    *,
    radius_m: int = 5000,
    category: str | None = None,
    q: str | None = None,
    fresh: bool = False,
) -> dict[str, Any]:
    """Fetch real-world establishments from OpenStreetMap Overpass API with mirror failover & caching."""
    s = get_settings()
    radius_m = min(max(radius_m, 500), 15_000)
    # Round to 3 decimals (~110m) so cache keys stay tight while avoiding exact-point keys
    grid_lat, grid_lng = round(lat, 3), round(lng, 3)
    cache_key = f"places:v2:{grid_lat:.3f}:{grid_lng:.3f}:{radius_m}:{category or 'ALL'}"
    cached_raw = None if fresh else cache_get(cache_key)

    if cached_raw is not None:
        items = _parse_elements(cached_raw, lat, lng, q)
        return {"available": True, "cached": True, "source": "openstreetmap", "items": items}

    query = _build_overpass_query(lat, lng, radius_m, category)
    headers = {"User-Agent": s.osm_user_agent}
    last_err = "overpass_unavailable"

    for url in s.overpass_url_list:
        try:
            resp = httpx.post(url, data={"data": query}, headers=headers, timeout=12.0)
            if resp.status_code == 200:
                payload = resp.json()
                elements = payload.get("elements") or []
                cache_set(cache_key, elements, s.places_cache_seconds)
                return {
                    "available": True,
                    "cached": False,
                    "source": "openstreetmap",
                    "items": _parse_elements(elements, lat, lng, q),
                }
            last_err = f"http_{resp.status_code}"
        except httpx.TimeoutException:
            last_err = "timeout"
        except httpx.HTTPError:
            last_err = "network_error"
        except ValueError:
            last_err = "invalid_response"
        log.warning("overpass mirror failed url=%s reason=%s", url, last_err)

    return {"available": False, "reason": last_err, "source": "openstreetmap", "items": []}


def reverse_geocode(lat: float, lng: float, *, fresh: bool = False) -> dict[str, Any]:
    """Resolve coordinates to street/neighbourhood + city using Nominatim zoom=18.

    Uses zoom=18 (instead of 14) so Nominatim resolves the actual street/neighbourhood
    rather than snapping to a distant city-level suburb node (which can be 5-8 km off).
    Always echoes the exact requested lat/lng back so callers never drift to cached coords.
    """
    s = get_settings()
    key = f"revgeo:v2:{lat:.4f}:{lng:.4f}"
    cached = None if fresh else cache_get(key)
    if cached is not None:
        return cached | {"latitude": lat, "longitude": lng}
    try:
        resp = httpx.get(
            f"{s.nominatim_url}/reverse",
            params={"lat": f"{lat:.6f}", "lon": f"{lng:.6f}", "format": "jsonv2", "zoom": 18, "addressdetails": 1},
            headers={"User-Agent": s.osm_user_agent},
            timeout=8.0,
        )
        if resp.status_code != 200:
            return {"available": False, "reason": f"http_{resp.status_code}"}
        data = resp.json()
        addr = data.get("address") or {}
        # Prefer fine-grained street / residential / neighbourhood before coarse suburb
        fine = (
            addr.get("neighbourhood")
            or addr.get("residential")
            or addr.get("road")
            or addr.get("quarter")
            or addr.get("suburb")
            or addr.get("town")
            or addr.get("village")
        )
        city = addr.get("city") or addr.get("town") or addr.get("state_district") or addr.get("county")
        state = addr.get("state")
        label_parts = [p for p in (fine, city) if p]
        label = ", ".join(dict.fromkeys(label_parts)) or data.get("display_name", "").split(",")[0] or "Selected location"
        result = {
            "available": True,
            "label": label,
            "locality": fine,
            "city": city,
            "state": state,
            "country": addr.get("country"),
            "display_name": data.get("display_name"),
            "latitude": lat,
            "longitude": lng,
        }
        cache_set(key, result, 600)
        return result
    except httpx.TimeoutException:
        return {"available": False, "reason": "timeout"}
    except (httpx.HTTPError, ValueError):
        return {"available": False, "reason": "network_error"}


def search_locations(query: str, limit: int = 5) -> dict[str, Any]:
    """Forward geocode a city/locality name using Nominatim (cached)."""
    s = get_settings()
    cleaned = query.strip()
    if len(cleaned) < 2:
        return {"available": True, "items": []}
    key = "fwdgeo:" + hashlib.sha1(cleaned.lower().encode()).hexdigest()
    cached = cache_get(key)
    if cached is not None:
        return cached
    try:
        resp = httpx.get(
            f"{s.nominatim_url}/search",
            params={"q": cleaned, "format": "jsonv2", "addressdetails": 1, "limit": min(limit, 8)},
            headers={"User-Agent": s.osm_user_agent},
            timeout=6.0,
        )
        if resp.status_code != 200:
            return {"available": False, "reason": f"http_{resp.status_code}", "items": []}
        raw = resp.json()
        items = []
        for row in raw:
            addr = row.get("address") or {}
            city = addr.get("city") or addr.get("town") or addr.get("state_district") or addr.get("state")
            items.append({
                "label": row.get("name") or (row.get("display_name", "").split(",")[0]),
                "display_name": row.get("display_name"),
                "city": city,
                "latitude": round(float(row["lat"]), 6),
                "longitude": round(float(row["lon"]), 6),
            })
        result = {"available": True, "items": items}
        cache_set(key, result, 3600)
        return result
    except httpx.TimeoutException:
        return {"available": False, "reason": "timeout", "items": []}
    except (httpx.HTTPError, ValueError):
        return {"available": False, "reason": "network_error", "items": []}
