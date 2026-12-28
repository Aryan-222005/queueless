"""Regression tests for Utilities discovery (Torrent Power/Jal Nigam/LPG), Service Centres, and exclusions."""

from app.services.places import classify_osm_tags


def test_utilities_india_consumer_offices_and_exclusions():
    assert classify_osm_tags({"office": "company"}, "Torrent Power Customer Care Centre") == (
        "UTILITIES",
        "Electricity customer service centres",
    )
    assert classify_osm_tags({"office": "government"}, "UP Jal Nigam Consumer Office") == (
        "UTILITIES",
        "Water supply customer service centres",
    )
    assert classify_osm_tags({"shop": "gas"}, "Indane Gas Agency") == (
        "UTILITIES",
        "Gas distribution customer service centres",
    )
    assert classify_osm_tags({"office": "company"}, "Green Gas Limited PNG Office") == (
        "UTILITIES",
        "Gas distribution customer service centres",
    )
    # Generic company unrelated to utilities must NOT appear under UTILITIES
    assert classify_osm_tags({"office": "company"}, "Acme Software Pvt Ltd") == (None, None)
    # Fuel stations and substations must NEVER appear under UTILITIES
    assert classify_osm_tags({"amenity": "fuel", "brand": "Green Gas"}, "Green Gas Fuel Station") == (None, None)
    assert classify_osm_tags({"power": "substation", "operator": "Torrent Power"}, "Torrent Power 33kV Substation") == (
        None,
        None,
    )
    assert classify_osm_tags({"shop": "appliance"}, "LG Home Appliance Service") == (
        "SERVICE_CENTRE",
        "Electronics service centres",
    )
