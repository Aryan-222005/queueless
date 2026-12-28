"""Real-world establishment discovery (Overpass API), deterministic categorization,
multi-signal deduplication, and Nominatim geocoding.

Strict zero-cost & honesty guarantees:
  * Uses public OpenStreetMap Overpass mirrors and Nominatim with a descriptive
    User-Agent and Valkey caching.
  * Never fabricates missing fields (phone, website, opening hours, address,
    city, state, postal_code): absent OSM tags remain None.
  * Deterministic tag-driven categorization with strict exclusions for grounds,
    playgrounds, locality/place records, and private courier companies.
  * Multi-signal deduplication merges overlapping node/way/relation duplicates
    without ever merging distinct branches of the same bank or organization.
"""

import hashlib
import logging
import re
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.industries import canonical_category
from app.infrastructure.redis_client import cache_get, cache_set
from app.services.routing import haversine_m

log = logging.getLogger("queueless.places")

# Overpass tag queries per canonical main category (6 primary sectors)
CATEGORY_FILTERS: dict[str, list[tuple[str, str]]] = {
    "HEALTHCARE": [
        ("amenity", "hospital"),
        ("amenity", "clinic"),
        ("amenity", "dentist"),
        ("amenity", "doctors"),
        ("amenity", "pharmacy"),
        ("healthcare", "laboratory"),
        ("healthcare", "diagnostic"),
        ("healthcare", "optometrist"),
    ],
    "BANK": [("amenity", "bank")],
    "GOVERNMENT": [
        ("office", "government"),
        ("amenity", "courthouse"),
        ("amenity", "townhall"),
        ("amenity", "post_office"),
    ],
    "UTILITIES": [
        ("office", "energy_supplier"),
        ("office", "water_utility"),
        ("office", "utility"),
        ("shop", "gas"),
        ("office", "company"),
    ],
    "EDUCATION": [
        ("amenity", "university"),
        ("amenity", "college"),
        ("amenity", "school"),
        ("office", "educational_institution"),
    ],
    "SERVICE_CENTRE": [
        ("office", "telecommunication"),
        ("shop", "mobile_phone"),
        ("shop", "electronics"),
        ("shop", "computer"),
        ("shop", "car_repair"),
        ("shop", "motorcycle_repair"),
        ("shop", "appliance"),
    ],
}

EXCLUDED_POWER = {
    "substation", "transformer", "line", "minor_line", "cable", "tower",
    "pole", "portal", "generator", "plant", "switch", "switchgear", "compensator",
}
EXCLUDED_MAN_MADE = {
    "water_tower", "water_works", "reservoir_covered", "pumping_station",
    "wastewater_plant", "storage_tank", "pipeline", "tower", "mast",
}

EXCLUDED_LEISURE = {
    "pitch", "park", "playground", "stadium", "sports_centre", "garden",
    "track", "recreation_ground", "common", "swimming_pool",
}
EXCLUDED_LANDUSE = {"recreation_ground", "grass", "meadow", "farmland", "forest", "cemetery", "orchard"}
EXCLUDED_PLACE = {
    "suburb", "neighbourhood", "locality", "quarter", "city", "town",
    "village", "hamlet", "district", "county", "state", "region", "isolated_dwelling",
}

PRIVATE_COURIER_TOKENS = (
    "dhl", "fedex", "ups", "dtdc", "blue dart", "bluedart", "delhivery",
    "aramex", "trackon", "ecom express", "xpressbees", "professional couriers",
    "first flight", "skynet", "tnt express", "shree maruti", "shree tirupati",
    "overseas courier", "courier",
)

UTILITY_INFRA_TOKENS = (
    "substation", "sub station", "sub-station", "transformer", "grid station",
    "132kv", "33kv", "11kv", "power house", "powerhouse", "switching station",
    "pump house", "water tank", "overhead tank", "oht ",
)

UTILITY_ELECTRICITY_TOKENS = (
    "torrent power", "uppcl", "dakshinanchal", "dvvnl", "electricity", "electric supply",
    "power corporation", "power office", "vidyut", "bijli",
)
UTILITY_WATER_TOKENS = (
    "jal nigam", "jal sansthan", "jal kal", "jalkal", "water works office",
    "water supply", "water board", "water department",
)
UTILITY_GAS_TOKENS = (
    "green gas", "png", "city gas", "gas agency", "gas service", "indane",
    "bharat gas", "hp gas", "lpg", "gas distributor",
)


def _norm_text(val: str | None) -> str:
    if not val:
        return ""
    return re.sub(r"[^a-z0-9]+", " ", val.lower()).strip()


def _norm_phone(val: str | None) -> str:
    if not val:
        return ""
    digits = re.sub(r"\D+", "", val)
    return digits[-10:] if len(digits) >= 7 else ""


def _is_private_courier(tags: dict[str, str], name: str) -> bool:
    if tags.get("post_office:type") in ("courier", "parcel_locker") or tags.get("shop") == "courier":
        return True
    if tags.get("office") in ("courier", "logistics"):
        return True
    haystack = " ".join(
        filter(None, [tags.get("brand"), tags.get("operator"), name])
    ).lower()
    # Genuine India Post / government post offices stay public post offices
    if "india post" in haystack or "indian post" in haystack or "bhartiya dak" in haystack:
        return False
    return any(tok in haystack for tok in PRIVATE_COURIER_TOKENS)


def _should_exclude(tags: dict[str, str], name: str = "") -> bool:
    """Exclude grounds, playgrounds, sports pitches, utility infrastructure, fuel stations, and locality records."""
    if tags.get("place") in EXCLUDED_PLACE:
        return True
    if tags.get("boundary"):
        return True
    if tags.get("leisure") in EXCLUDED_LEISURE or tags.get("sport"):
        return True
    if tags.get("landuse") in EXCLUDED_LANDUSE and not tags.get("building"):
        return True
    if (tags.get("amenity") or "").lower() == "fuel":
        return True
    if (tags.get("power") or "").lower() in EXCLUDED_POWER:
        return True
    if (tags.get("man_made") or "").lower() in EXCLUDED_MAN_MADE:
        return True
    if name:
        low = name.lower()
        if any(tok in low for tok in UTILITY_INFRA_TOKENS) and not any(
            k in low for k in ("customer care", "customer service", "bill", "office", "centre", "center")
        ):
            return True
    return False


def classify_osm_tags(tags: dict[str, str], name: str = "") -> tuple[str | None, str | None]:
    """Deterministic tag-driven classification returning (category, subcategory).

    Returns (None, None) when an element is irrelevant/excluded or too ambiguous.
    Never classifies solely by name; uses reliable OSM tags first.
    """
    if _should_exclude(tags, name):
        return None, None

    amenity = (tags.get("amenity") or "").lower()
    healthcare = (tags.get("healthcare") or "").lower()
    speciality = (tags.get("healthcare:speciality") or "").lower()
    office = (tags.get("office") or "").lower()
    shop = (tags.get("shop") or "").lower()
    government = (tags.get("government") or "").lower()
    utility = (tags.get("utility") or "").lower()
    low_name = f"{name} {tags.get('operator') or ''} {tags.get('brand') or ''}".lower()

    # --- HEALTHCARE (check specific subcategories before generic hospital/clinic) ---
    is_pharmacy_store = any(
        k in low_name for k in ("medical shop", "medical store", "chemist", "pharmacy", "druggist", "medicos")
    ) and not any(k in low_name for k in ("hospital", "nursing home", "medical college"))

    if amenity == "pharmacy" or healthcare == "pharmacy" or shop == "chemist":
        return "HEALTHCARE", "Pharmacies"
    if amenity == "dentist" or healthcare == "dentist" or "dental" in speciality:
        return "HEALTHCARE", "Dental clinics"
    if healthcare in ("laboratory", "diagnostic", "sample_collection", "blood_donation"):
        return "HEALTHCARE", "Diagnostic centres"
    if healthcare == "optometrist" or "ophthalmology" in speciality or "optometry" in speciality:
        return "HEALTHCARE", "Eye care centres"
    if amenity == "clinic" or amenity == "doctors" or healthcare in ("clinic", "doctor", "centre"):
        return ("HEALTHCARE", "Pharmacies") if is_pharmacy_store else ("HEALTHCARE", "Clinics")
    if amenity == "hospital" or healthcare == "hospital":
        if shop or is_pharmacy_store:
            return "HEALTHCARE", "Pharmacies"
        return "HEALTHCARE", "Hospitals"

    # --- BANKING ---
    if amenity == "bank":
        if any(k in low_name for k in ("cooperative", "co-operative", "sahkari")):
            return "BANK", "Cooperative banks"
        return "BANK", None

    # --- UTILITIES (public-facing customer service centres only) ---
    if office in ("energy_supplier", "water_utility", "utility") or shop == "gas":
        if office == "water_utility" or "water" in utility or any(t in low_name for t in UTILITY_WATER_TOKENS):
            return "UTILITIES", "Water supply customer service centres"
        if shop == "gas" or "gas" in utility or any(t in low_name for t in UTILITY_GAS_TOKENS):
            return "UTILITIES", "Gas distribution customer service centres"
        return "UTILITIES", "Electricity customer service centres"
    if office == "company":
        if any(t in low_name for t in UTILITY_WATER_TOKENS):
            return "UTILITIES", "Water supply customer service centres"
        if any(t in low_name for t in UTILITY_GAS_TOKENS):
            return "UTILITIES", "Gas distribution customer service centres"
        if any(t in low_name for t in UTILITY_ELECTRICITY_TOKENS):
            return "UTILITIES", "Electricity customer service centres"
        return None, None

    # --- EDUCATION ---
    if office == "educational_institution":
        return "EDUCATION", "Educational administrative offices"
    if amenity == "school":
        return "EDUCATION", "Schools"
    if amenity == "college":
        return "EDUCATION", "Colleges"
    if amenity == "university":
        return "EDUCATION", "Universities"

    # --- GOVERNMENT (strictly exclude private couriers & ambiguous locality nodes) ---
    if amenity == "post_office":
        if _is_private_courier(tags, name):
            return None, None
        return "GOVERNMENT", "Citizen service centres"
    if amenity == "courthouse":
        return "GOVERNMENT", "Citizen service centres"
    if amenity == "townhall" or government in ("municipality", "local_authority", "city"):
        return "GOVERNMENT", "Municipal offices"
    if office == "government":
        if any(t in low_name for t in UTILITY_WATER_TOKENS):
            return "UTILITIES", "Water supply customer service centres"
        if any(t in low_name for t in UTILITY_ELECTRICITY_TOKENS):
            return "UTILITIES", "Electricity customer service centres"
        if "rto" in low_name or "transport" in low_name:
            return "GOVERNMENT", "RTO offices"
        if "aadhaar" in low_name or "aadhar" in low_name or "uidai" in low_name:
            return "GOVERNMENT", "Aadhaar service centres"
        if "passport" in low_name or government == "passport":
            return "GOVERNMENT", "Passport service centres"
        if "tehsil" in low_name:
            return "GOVERNMENT", "Tehsil offices"
        return "GOVERNMENT", "Citizen service centres"

    # --- SERVICE CENTRES ---
    if office == "telecommunication":
        return "SERVICE_CENTRE", "Telecom service centres"
    if shop == "mobile_phone":
        return "SERVICE_CENTRE", "Mobile repair centres"
    if shop in ("car_repair", "motorcycle_repair"):
        return "SERVICE_CENTRE", "Automobile service centres"
    if shop in ("electronics", "computer", "appliance"):
        return "SERVICE_CENTRE", "Electronics service centres"
    if office in ("repair", "service"):
        return "SERVICE_CENTRE", "Authorized product repair centres"

    # Legacy generic offices are excluded from primary customer discovery
    return None, None


def _extract_address(tags: dict[str, str]) -> dict[str, str | None]:
    city = tags.get("addr:city") or tags.get("addr:town") or None
    district = tags.get("addr:district") or None
    state = tags.get("addr:state") or None
    postal_code = tags.get("addr:postcode") or None
    country = tags.get("addr:country") or None
    locality = tags.get("addr:suburb") or tags.get("addr:neighbourhood") or tags.get("addr:place") or city
    if tags.get("addr:full"):
        full = tags["addr:full"].strip()
    else:
        parts = [
            tags.get("addr:housenumber"),
            tags.get("addr:street"),
            tags.get("addr:place"),
            tags.get("addr:suburb") or tags.get("addr:neighbourhood"),
            city,
            district,
            state,
            postal_code,
        ]
        cleaned = [p.strip() for p in parts if p and p.strip()]
        full = ", ".join(dict.fromkeys(cleaned)) if cleaned else None
        # Do not treat a city-only string as a full street address
        if full and city and full.lower() == city.strip().lower():
            full = None
    return {
        "address": full,
        "city": city.strip() if city else None,
        "district": district.strip() if district else None,
        "state": state.strip() if state else None,
        "postal_code": postal_code.strip() if postal_code else None,
        "country": country.strip() if country else None,
        "locality": locality.strip() if locality else None,
    }


def _build_overpass_query(lat: float, lng: float, radius_m: int, category: str | None) -> str:
    canon = canonical_category(category)
    if canon and canon in CATEGORY_FILTERS:
        filters = CATEGORY_FILTERS[canon]
    else:
        filters = [pair for pairs in CATEGORY_FILTERS.values() for pair in pairs]

    clauses = []
    for key, val in filters:
        clauses.append(f'nwr["{key}"="{val}"]["name"](around:{radius_m},{lat:.5f},{lng:.5f});')
    body = "\n  ".join(clauses)
    return f"[out:json][timeout:12];\n(\n  {body}\n);\nout center 80;"


def _merge_place_metadata(primary: dict, duplicate: dict) -> dict:
    """Merge complementary non-null metadata from a duplicate OSM element into the primary record."""
    merged = dict(primary)
    for field in ("address", "city", "state", "postal_code", "locality", "opening_hours", "website", "phone", "operator", "subcategory"):
        if not merged.get(field) and duplicate.get(field):
            merged[field] = duplicate[field]
    # Prefer the longer/more detailed address if both exist
    if duplicate.get("address") and merged.get("address") and len(duplicate["address"]) > len(merged["address"]):
        merged["address"] = duplicate["address"]
    return merged


def _are_duplicates(a: dict, b: dict) -> bool:
    """Determine if two discovery records represent the same physical establishment.

    Never merges distinct branches (e.g., two SBI branches >120m apart with different
    addresses/phones) merely because they share the same organization name.
    """
    if a["osm_id"] == b["osm_id"]:
        return True
    if a["type"] != b["type"]:
        return False

    name_a, name_b = _norm_text(a["name"]), _norm_text(b["name"])
    if not name_a or name_a != name_b:
        return False

    dist_m = haversine_m(a["latitude"], a["longitude"], b["latitude"], b["longitude"])
    phone_a, phone_b = _norm_phone(a.get("phone")), _norm_phone(b.get("phone"))
    addr_a, addr_b = _norm_text(a.get("address")), _norm_text(b.get("address"))

    # Conflicting non-empty phones or conflicting non-empty addresses beyond 40m => distinct branches
    if phone_a and phone_b and phone_a != phone_b and dist_m > 40:
        return False
    if addr_a and addr_b and addr_a != addr_b and dist_m > 60:
        return False

    # Overlapping OSM node + way/relation or very close identical name
    if dist_m <= 120:
        return True

    # Slightly further (up to 250m) ONLY if phone or address also matches identically
    if dist_m <= 250 and ((phone_a and phone_a == phone_b) or (addr_a and addr_a == addr_b)):
        return True

    return False


def _deduplicate_places(items: list[dict]) -> list[dict]:
    deduped: list[dict] = []
    for item in items:
        matched_idx: int | None = None
        for idx, existing in enumerate(deduped):
            if _are_duplicates(existing, item):
                matched_idx = idx
                break
        if matched_idx is None:
            deduped.append(item)
        else:
            existing = deduped[matched_idx]
            # Prefer way/relation over bare node if they are equally rich, else merge into existing
            if existing["osm_element_type"] == "node" and item["osm_element_type"] != "node":
                deduped[matched_idx] = _merge_place_metadata(item, existing)
            else:
                deduped[matched_idx] = _merge_place_metadata(existing, item)
    return deduped


def _parse_elements(
    elements: list[dict[str, Any]],
    origin_lat: float,
    origin_lng: float,
    q: str | None,
    *,
    category: str | None = None,
    subcategory: str | None = None,
) -> list[dict]:
    items: list[dict] = []
    needle = q.lower().strip() if q else ""
    wanted_cat = canonical_category(category)
    wanted_sub = subcategory.lower().strip() if subcategory else None

    for el in elements:
        tags = el.get("tags") or {}
        name = (tags.get("name") or "").strip()
        if not name:
            continue
        lat = el.get("lat") if el.get("lat") is not None else (el.get("center") or {}).get("lat")
        lng = el.get("lon") if el.get("lon") is not None else (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue

        cat, subcat = classify_osm_tags(tags, name)
        if not cat:
            continue
        if wanted_cat and cat != wanted_cat:
            continue
        if wanted_sub and (subcat or "").lower() != wanted_sub:
            continue

        addr_info = _extract_address(tags)
        if needle and not any(
            needle in (field or "").lower()
            for field in (name, addr_info["address"], addr_info["locality"], subcat, tags.get("operator"))
        ):
            continue

        el_type = el.get("type", "node")
        raw_id = el.get("id")
        dist = round(haversine_m(origin_lat, origin_lng, float(lat), float(lng)))
        items.append({
            "osm_element_type": el_type,
            "osm_raw_id": str(raw_id),
            "osm_id": f"{el_type}/{raw_id}",
            "venue_tier": "DISCOVERY_ONLY",
            "source": "openstreetmap",
            "name": name,
            "official_name": tags.get("official_name") or None,
            "type": cat,
            "subcategory": subcat,
            "address": addr_info["address"],
            "city": addr_info["city"],
            "district": addr_info["district"],
            "state": addr_info["state"],
            "postal_code": addr_info["postal_code"],
            "country": addr_info["country"],
            "locality": addr_info["locality"],
            "latitude": round(float(lat), 6),
            "longitude": round(float(lng), 6),
            "straight_line_distance_m": dist,
            "opening_hours": tags.get("opening_hours") or None,
            "website": tags.get("website") or tags.get("contact:website") or None,
            "phone": tags.get("phone") or tags.get("contact:phone") or None,
            "email": tags.get("email") or tags.get("contact:email") or None,
            "wikidata": tags.get("wikidata") or None,
            "operator": tags.get("operator") or None,
        })

    deduped = _deduplicate_places(items)
    deduped.sort(key=lambda x: x["straight_line_distance_m"])
    return deduped[:40]


def discover_nearby_places(
    lat: float,
    lng: float,
    *,
    radius_m: int = 5000,
    category: str | None = None,
    subcategory: str | None = None,
    q: str | None = None,
    fresh: bool = False,
) -> dict[str, Any]:
    """Fetch real-world establishments from OpenStreetMap Overpass API with mirror failover & caching."""
    s = get_settings()
    radius_m = min(max(radius_m, 500), 15_000)
    canon = canonical_category(category)
    grid_lat, grid_lng = round(lat, 3), round(lng, 3)
    cache_key = f"places:v3:{grid_lat:.3f}:{grid_lng:.3f}:{radius_m}:{canon or 'ALL'}"
    cached_raw = None if fresh else cache_get(cache_key)

    if cached_raw is not None:
        items = _parse_elements(cached_raw, lat, lng, q, category=canon, subcategory=subcategory)
        return {"available": True, "cached": True, "source": "openstreetmap", "items": items}

    query = _build_overpass_query(lat, lng, radius_m, canon)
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
                    "items": _parse_elements(elements, lat, lng, q, category=canon, subcategory=subcategory),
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
    """Resolve coordinates to street/neighbourhood + city using Nominatim zoom=18."""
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
            "district": addr.get("state_district") or addr.get("county"),
            "state": state,
            "postal_code": addr.get("postcode"),
            "country": addr.get("country"),
            "address": addr,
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
