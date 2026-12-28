"""MVP refinement regression tests: enrichment, CSV formula injection safety,
address composition, and document magic-byte validation."""

from unittest.mock import patch

from app.api.v1.admin import _csv_safe
from app.api.v1.claims import ALLOWED_DOC_SIGNATURES
from app.services.enrichment import enrich_establishment
from app.services.places import _extract_address


class TestEstablishmentEnrichment:
    def test_merge_priority_verified_over_osm_over_nominatim(self):
        fake_rev = {
            "available": True,
            "address": {
                "house_number": "12",
                "road": "MG Road",
                "suburb": "Sanjay Place",
                "city": "Agra",
                "state_district": "Agra",
                "state": "Uttar Pradesh",
                "postcode": "282002",
                "country": "India",
            },
        }
        with patch("app.services.enrichment.cache_get", return_value=None), \
             patch("app.services.enrichment.cache_set"), \
             patch("app.services.enrichment.reverse_geocode", return_value=fake_rev):
            res = enrich_establishment(
                latitude=27.1991,
                longitude=78.0064,
                name="Netra Kendra",
                osm_tags={"phone": "+91-562-111111", "email": "info@netrakendra.org"},
                verified_org={"name": "Netra Kendra Verified", "contact_phone": "+91-562-999999"},
            )

        assert res["fields"]["organization_name"] == "Netra Kendra Verified"
        assert res["provenance"]["organization_name"] == "verified_queueless"
        assert res["fields"]["phone"] == "+91-562-999999"
        assert res["provenance"]["phone"] == "verified_queueless"
        assert res["fields"]["email"] == "info@netrakendra.org"
        assert res["provenance"]["email"] == "openstreetmap"
        assert res["fields"]["state"] == "Uttar Pradesh"
        assert res["fields"]["postal_code"] == "282002"
        assert res["provenance"]["postal_code"] == "nominatim_reverse"
        assert res["fields"]["website"] is None  # never fabricated!

    def test_city_only_address_is_not_treated_as_full_address(self):
        addr = _extract_address({"addr:city": "Agra"})
        assert addr["city"] == "Agra"
        assert addr["address"] is None


class TestSecurityHelpers:
    def test_csv_formula_injection_is_neutralized(self):
        assert _csv_safe("=cmd|' /C calc'!A0").startswith("'=")
        assert _csv_safe("+1+1").startswith("'+")
        assert _csv_safe("-2+3").startswith("'-")
        assert _csv_safe("@SUM(A1:A2)").startswith("'@")
        assert _csv_safe("OPD-001") == "OPD-001"
        assert _csv_safe(None) == ""

    def test_allowed_document_signatures(self):
        assert ALLOWED_DOC_SIGNATURES["application/pdf"][0] == b"%PDF-"
        assert ALLOWED_DOC_SIGNATURES["image/jpeg"][0] == b"\xff\xd8\xff"
        assert ALLOWED_DOC_SIGNATURES["image/png"][0] == b"\x89PNG\r\n\x1a\n"
