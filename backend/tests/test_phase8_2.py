"""Phase 8.2 regression tests: categorization, deduplication, arrival safety buffer, and Claim Venue."""

from datetime import UTC, datetime, timedelta

from app.services.arrival import calculate_arrival_plan
from app.services.places import _parse_elements, classify_osm_tags


class TestCategorizationRegressions:
    def test_medical_shop_is_pharmacy_not_hospital(self):
        cat, sub = classify_osm_tags({"amenity": "pharmacy", "name": "Sharma Medical Shop"}, "Sharma Medical Shop")
        assert (cat, sub) == ("HEALTHCARE", "Pharmacies")

        cat2, sub2 = classify_osm_tags({"amenity": "hospital", "shop": "chemist", "name": "City Medical Shop"}, "City Medical Shop")
        assert (cat2, sub2) == ("HEALTHCARE", "Pharmacies")

    def test_inter_college_is_college_not_university(self):
        cat, sub = classify_osm_tags({"amenity": "college", "name": "Beni Singh Vedic Inter College"}, "Beni Singh Vedic Inter College")
        assert (cat, sub) == ("EDUCATION", "Colleges")

    def test_college_ground_excluded_from_education(self):
        cat, sub = classify_osm_tags(
            {"amenity": "university", "leisure": "pitch", "sport": "cricket", "name": "D.E.I. College Ground"},
            "D.E.I. College Ground",
        )
        assert (cat, sub) == (None, None)

    def test_dhl_excluded_from_government(self):
        cat, sub = classify_osm_tags({"amenity": "post_office", "brand": "DHL", "name": "DHL Express"}, "DHL Express")
        assert cat != "GOVERNMENT"
        assert cat is None

        cat_pub, sub_pub = classify_osm_tags(
            {"amenity": "post_office", "operator": "India Post", "name": "Agra Head Post Office"},
            "Agra Head Post Office",
        )
        assert (cat_pub, sub_pub) == ("GOVERNMENT", "Citizen service centres")

    def test_ambiguous_locality_node_excluded(self):
        cat, sub = classify_osm_tags({"place": "suburb", "office": "government", "name": "Civil Lines"}, "Civil Lines")
        assert (cat, sub) == (None, None)

    def test_eye_care_centre_classified_under_healthcare(self):
        cat, sub = classify_osm_tags(
            {"healthcare": "optometrist", "name": "Netra Kendra"},
            "Netra Kendra",
        )
        assert (cat, sub) == ("HEALTHCARE", "Eye care centres")


class TestDeduplicationRegressions:
    def test_respo_products_overlapping_node_and_way_merged(self):
        elements = [
            {
                "type": "node",
                "id": 1001,
                "lat": 27.1850,
                "lon": 78.0120,
                "tags": {
                    "name": "Respo Products",
                    "office": "telecommunication",
                    "addr:street": "MG Road",
                    "addr:city": "Agra",
                    "phone": "+91-562-1234567",
                },
            },
            {
                "type": "way",
                "id": 2002,
                "center": {"lat": 27.1852, "lon": 78.0121},  # ~24m away
                "tags": {
                    "name": "Respo Products",
                    "office": "telecommunication",
                    "addr:street": "MG Road",
                    "addr:city": "Agra",
                    "addr:postcode": "282002",
                    "website": "https://respo.example.com",
                },
            },
        ]
        items = _parse_elements(elements, 27.1850, 78.0120, None)
        assert len(items) == 1
        merged = items[0]
        assert merged["name"] == "Respo Products"
        assert merged["phone"] == "+91-562-1234567"
        assert merged["website"] == "https://respo.example.com"
        assert merged["postal_code"] == "282002"

    def test_distinct_bank_branches_never_merged(self):
        elements = [
            {
                "type": "node",
                "id": 3001,
                "lat": 27.1767,
                "lon": 78.0081,
                "tags": {
                    "name": "State Bank of India",
                    "amenity": "bank",
                    "addr:street": "MG Road",
                    "phone": "+91-562-1111111",
                },
            },
            {
                "type": "node",
                "id": 3002,
                "lat": 27.1825,  # ~650m away
                "lon": 78.0090,
                "tags": {
                    "name": "State Bank of India",
                    "amenity": "bank",
                    "addr:street": "Sanjay Place",
                    "phone": "+91-562-2222222",
                },
            },
        ]
        items = _parse_elements(elements, 27.1767, 78.0081, None)
        assert len(items) == 2


class TestArrivalPlanWithSafetyBuffer:
    NOW = datetime(2026, 12, 27, 10, 0, tzinfo=UTC)

    def test_all_six_states_and_exact_math(self):
        # Queue=40, baseTravel=15, safety=5 (adjusted=20), checkIn=5 -> remaining=15 -> SAFE_TO_WAIT
        p1 = calculate_arrival_plan(self.NOW, 40, 15, check_in_buffer_minutes=5, safety_buffer_minutes=5)
        assert p1.status == "SAFE_TO_WAIT"
        assert p1.adjusted_travel_minutes == 20
        assert p1.report_by == self.NOW + timedelta(minutes=35)
        assert p1.leave_by == self.NOW + timedelta(minutes=15)

        # Queue=30, baseTravel=15, safety=5 (adjusted=20), checkIn=5 -> remaining=5 -> PREPARE_TO_LEAVE
        p2 = calculate_arrival_plan(self.NOW, 30, 15, check_in_buffer_minutes=5, safety_buffer_minutes=5)
        assert p2.status == "PREPARE_TO_LEAVE"

        # Queue=26, baseTravel=15, safety=5 (adjusted=20), checkIn=5 -> remaining=1 -> LEAVE_NOW
        p3 = calculate_arrival_plan(self.NOW, 26, 15, check_in_buffer_minutes=5, safety_buffer_minutes=5)
        assert p3.status == "LEAVE_NOW"

        # Queue=20, baseTravel=15, safety=5 (adjusted=20), checkIn=5 -> remaining=-5 -> POTENTIALLY_LATE (5 min)
        p4 = calculate_arrival_plan(self.NOW, 20, 15, check_in_buffer_minutes=5, safety_buffer_minutes=5)
        assert p4.status == "POTENTIALLY_LATE"
        assert p4.potential_lateness_minutes == 5.0

        # Missing travel -> ROUTING_UNAVAILABLE
        p5 = calculate_arrival_plan(self.NOW, 20, None)
        assert p5.status == "ROUTING_UNAVAILABLE"

        # Missing queue wait -> QUEUE_UNAVAILABLE
        p6 = calculate_arrival_plan(self.NOW, None, 15)
        assert p6.status == "QUEUE_UNAVAILABLE"

        # Few people ahead & not late -> YOUR_TURN_APPROACHING
        p7 = calculate_arrival_plan(self.NOW, 40, 15, check_in_buffer_minutes=5, safety_buffer_minutes=5, people_ahead=1)
        assert p7.status == "YOUR_TURN_APPROACHING"


class TestMVPCompletion:
    def test_medical_shop_mistagged_as_hospital_is_pharmacy(self):
        cat, sub = classify_osm_tags({"amenity": "hospital", "name": "Shree Ganesh Medical Shop"}, "Shree Ganesh Medical Shop")
        assert cat == "HEALTHCARE"
        assert sub == "Pharmacies"

    def test_expiring_hmac_checkin_code_verifies_and_rejects_tampering(self):
        import uuid

        from app.core.security import create_checkin_code, verify_checkin_code

        tok_id = uuid.UUID("11111111-2222-3333-4444-555555555555")
        other_id = uuid.UUID("00000000-0000-0000-0000-000000000000")
        code, _exp = create_checkin_code(tok_id, ttl_seconds=120)
        assert verify_checkin_code(code, tok_id) is True
        assert verify_checkin_code(code, other_id) is False
        assert verify_checkin_code(code + "x", tok_id) is False
        expired, _exp2 = create_checkin_code(tok_id, ttl_seconds=-10)
        assert verify_checkin_code(expired, tok_id) is False

