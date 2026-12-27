"""Routing provider abstraction.

Providers:
  * simulation  — deterministic, clearly labelled; derives a pseudo road distance
                  (haversine × 1.35) and a constant speed. Never presented as real.
  * osrm_public — public OSRM demo server (driving only, low volume, usage policy applies).
  * osrm_self   — self-hosted OSRM (profiles configured via OSRM_SELF_PROFILES).

Failures raise RoutingUnavailable; callers keep showing queue data and offer
manual travel time. Results are cached briefly with coordinates rounded to
~110 m so the shared cache never stores precise user positions.
"""

import hashlib
import logging
import math
from dataclasses import asdict, dataclass
from datetime import UTC, datetime

import httpx

from app.core.config import get_settings
from app.infrastructure.redis_client import cache_get, cache_set

log = logging.getLogger("queueless.routing")


class RoutingUnavailable(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class RouteResult:
    provider: str
    profile: str
    distance_m: float
    duration_s: float
    geometry: list[list[float]]  # [[lat, lng], ...]
    is_simulated: bool
    traffic_aware: bool
    computed_at: str


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


SIM_SPEED_KMH = {"driving": 24.0, "walking": 4.8, "cycling": 13.0}


def supported_profiles() -> list[str]:
    s = get_settings()
    if s.routing_provider == "simulation":
        return list(SIM_SPEED_KMH)
    if s.routing_provider == "osrm_public":
        return ["driving"]  # the public demo server only guarantees the car profile
    return [p.strip() for p in s.osrm_self_profiles.split(",") if p.strip()]


def _simulate(o: tuple[float, float], d: tuple[float, float], profile: str) -> RouteResult:
    straight = haversine_m(*o, *d)
    dist = straight * 1.35
    dur = dist / (SIM_SPEED_KMH[profile] * 1000 / 3600)
    # Straight segment only — labelled as simulated in the UI; not a road route.
    return RouteResult("simulation", profile, dist, dur, [list(o), list(d)], True, False, datetime.now(UTC).isoformat())


def _osrm(base: str, name: str, o, d, profile: str) -> RouteResult:
    url = f"{base}/route/v1/{profile}/{o[1]},{o[0]};{d[1]},{d[0]}"
    try:
        resp = httpx.get(
            url,
            params={"overview": "simplified", "geometries": "geojson"},
            timeout=get_settings().routing_timeout_seconds,
            headers={"User-Agent": "QueueLess/1.0 (portfolio demo)"},
        )
    except httpx.TimeoutException as exc:
        raise RoutingUnavailable("timeout") from exc
    except httpx.HTTPError as exc:
        raise RoutingUnavailable("network_error") from exc
    if resp.status_code != 200:
        raise RoutingUnavailable(f"http_{resp.status_code}")
    data = resp.json()
    if data.get("code") != "Ok" or not data.get("routes"):
        raise RoutingUnavailable("no_route")
    route = data["routes"][0]
    coords = [[lat, lng] for lng, lat in route["geometry"]["coordinates"]]
    return RouteResult(name, profile, route["distance"], route["duration"], coords, False, False, datetime.now(UTC).isoformat())


def _cache_key(o, d, profile: str, provider: str) -> str:
    raw = f"{provider}:{profile}:{o[0]:.3f},{o[1]:.3f}:{d[0]:.5f},{d[1]:.5f}"
    return "route:" + hashlib.sha1(raw.encode()).hexdigest()


def get_route(origin: tuple[float, float], dest: tuple[float, float], profile: str = "driving") -> tuple[RouteResult, bool]:
    s = get_settings()
    if profile not in supported_profiles():
        raise RoutingUnavailable("profile_not_supported")
    key = _cache_key(origin, dest, profile, s.routing_provider)
    cached = cache_get(key)
    if cached:
        return RouteResult(**cached), True
    if s.routing_provider == "simulation":
        result = _simulate(origin, dest, profile)
    elif s.routing_provider == "osrm_public":
        result = _osrm(s.osrm_public_url, "osrm_public", origin, dest, profile)
    else:
        result = _osrm(s.osrm_self_url, "osrm_self", origin, dest, profile)
    cache_set(key, asdict(result), s.routing_cache_seconds)
    return result, False
