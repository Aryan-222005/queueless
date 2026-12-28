"""Reusable establishment data enrichment service (zero paid APIs).

Deterministic field-level merging priority:
  1. Previously verified QueueLess organization metadata
  2. Establishment-specific OpenStreetMap tags (Overpass API)
  3. Wikidata public entity facts (only when a `wikidata` tag exists)
  4. Reverse-geocoded address components at the ESTABLISHMENT's coordinates (Nominatim zoom=18)

Strict honesty guarantees:
  * Never fabricates missing phone numbers, emails, websites, or postal codes.
  * Preserves field-level provenance internally (`provenance`).
  * Uses Valkey caching, timeouts, and graceful failure handling.
"""

from typing import Any

import httpx

from app.core.config import get_settings
from app.infrastructure.redis_client import cache_get, cache_set
from app.services.places import _extract_address, reverse_geocode


def _fetch_wikidata_website(qid: str | None) -> str | None:
    if not qid or not qid.startswith("Q") or not qid[1:].isdigit():
        return None
    s = get_settings()
    key = f"enrich:wd:{qid}"
    cached = cache_get(key)
    if cached is not None:
        return cached.get("website")
    try:
        resp = httpx.get(
            s.wikidata_url,
            params={"action": "wbgetentities", "ids": qid, "props": "claims", "format": "json"},
            headers={"User-Agent": s.osm_user_agent},
            timeout=5.0,
        )
        if resp.status_code != 200:
            return None
        entity = (resp.json().get("entities") or {}).get(qid) or {}
        claims = entity.get("claims") or {}
        website = None
        if "P856" in claims and claims["P856"]:
            val = claims["P856"][0].get("mainsnak", {}).get("datavalue", {}).get("value")
            if isinstance(val, str) and val.startswith(("http://", "https://")):
                website = val
        cache_set(key, {"website": website}, 86_400)
        return website
    except (httpx.HTTPError, ValueError):
        return None


def _compose_address_from_nominatim(rev: dict[str, Any]) -> dict[str, str | None]:
    """Build structured address fields strictly from Nominatim response."""
    raw = rev.get("address") or {}
    if not isinstance(raw, dict):
        return {}
    house = raw.get("house_number") or raw.get("building") or None
    street = raw.get("road") or raw.get("pedestrian") or raw.get("neighbourhood") or None
    locality = raw.get("suburb") or raw.get("quarter") or raw.get("neighbourhood") or None
    city = raw.get("city") or raw.get("town") or raw.get("village") or None
    district = raw.get("state_district") or raw.get("county") or None
    state = raw.get("state") or None
    postal_code = raw.get("postcode") or None
    country = raw.get("country") or None

    parts = [p for p in (house, street, locality, city, district, state, postal_code) if p and str(p).strip()]
    full = ", ".join(dict.fromkeys(str(p).strip() for p in parts)) if parts else None
    return {
        "address": full,
        "locality": locality,
        "city": city,
        "district": district,
        "state": state,
        "postal_code": postal_code,
        "country": country,
    }


def enrich_establishment(
    *,
    latitude: float,
    longitude: float,
    osm_tags: dict[str, str] | None = None,
    verified_org: dict[str, Any] | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    """Enrich an establishment using its own coordinates and public metadata.

    Returns `{fields, provenance, completeness}` without inventing missing values.
    """
    cache_key = f"enrich:v1:{latitude:.5f}:{longitude:.5f}:{(osm_tags or {}).get('wikidata', '')}"
    fields: dict[str, Any] = {
        "organization_name": None,
        "address": None,
        "locality": None,
        "city": None,
        "district": None,
        "state": None,
        "postal_code": None,
        "country": None,
        "phone": None,
        "website": None,
        "email": None,
        "opening_hours": None,
    }
    provenance: dict[str, str] = {}

    def apply(source_name: str, values: dict[str, Any]) -> None:
        for k, v in values.items():
            if k in fields and not fields[k] and v and str(v).strip():
                fields[k] = str(v).strip()
                provenance[k] = source_name

    # Priority 1: Previously verified QueueLess organization metadata
    if verified_org:
        apply(
            "verified_queueless",
            {
                "organization_name": verified_org.get("name"),
                "address": verified_org.get("address"),
                "locality": verified_org.get("locality"),
                "phone": verified_org.get("contact_phone"),
                "website": verified_org.get("website"),
            },
        )

    # Priority 2: Establishment-specific OpenStreetMap tags
    if osm_tags:
        osm_addr = _extract_address(osm_tags)
        apply(
            "openstreetmap",
            {
                "organization_name": osm_tags.get("official_name") or osm_tags.get("name"),
                "address": osm_addr.get("address"),
                "locality": osm_addr.get("locality"),
                "city": osm_addr.get("city"),
                "district": osm_tags.get("addr:district"),
                "state": osm_addr.get("state"),
                "postal_code": osm_addr.get("postal_code"),
                "country": osm_tags.get("addr:country"),
                "phone": osm_tags.get("phone") or osm_tags.get("contact:phone"),
                "website": osm_tags.get("website") or osm_tags.get("contact:website"),
                "email": osm_tags.get("email") or osm_tags.get("contact:email"),
                "opening_hours": osm_tags.get("opening_hours"),
            },
        )

        # Priority 3: Wikidata official website when a wikidata tag is present
        if not fields["website"] and osm_tags.get("wikidata"):
            wd_site = _fetch_wikidata_website(osm_tags.get("wikidata"))
            if wd_site:
                apply("wikidata", {"website": wd_site})

    # Priority 4: Reverse geocode strictly at the ESTABLISHMENT's coordinates
    if any(not fields[k] for k in ("address", "city", "district", "state", "postal_code", "country")):
        cached_rev = cache_get(cache_key)
        if cached_rev is None:
            rev = reverse_geocode(latitude, longitude)
            if rev.get("available"):
                cached_rev = rev
                cache_set(cache_key, rev, 1800)
        if cached_rev and cached_rev.get("available"):
            apply("nominatim_reverse", _compose_address_from_nominatim(cached_rev))

    # Fallback name from caller if not already set by verified_org or OSM tags
    if not fields["organization_name"] and name:
        apply("discovery", {"organization_name": name})

    # Avoid treating city-only string as a full street address
    if fields["address"] and fields["city"] and fields["address"].strip().lower() == fields["city"].strip().lower():
        fields["address"] = None
        provenance.pop("address", None)

    return {"fields": fields, "provenance": provenance}
