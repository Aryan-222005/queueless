"""Industry configuration. The frontend renders terminology/icons from this payload,
so adding an organization type requires no frontend rewrite."""

INDUSTRIES: dict[str, dict] = {
    "HOSPITAL": {
        "label": "Hospitals & clinics", "short": "Hospitals", "icon": "stethoscope",
        "customer": "patient", "provider": "doctor", "department": "department", "counter": "room",
        "service_fields": ["provider_name", "room"],
        "notice": "Not for emergencies. For urgent care go directly to the emergency department. "
                  "Clinical priority is decided only by hospital staff.",
        "priority_categories": ["Senior citizen", "Pregnancy", "Clinician referral"],
    },
    "BANK": {
        "label": "Banks", "short": "Banks", "icon": "landmark",
        "customer": "customer", "provider": "officer", "department": "section", "counter": "counter",
        "service_fields": ["documents_hint"], "notice": None,
        "priority_categories": ["Senior citizen", "Person with disability"],
    },
    "UNIVERSITY": {
        "label": "Universities", "short": "Universities", "icon": "graduation-cap",
        "customer": "student", "provider": "officer", "department": "office", "counter": "desk",
        "service_fields": ["documents_hint"], "notice": None,
        "priority_categories": ["Person with disability"],
    },
    "GOVERNMENT": {
        "label": "Government offices", "short": "Government", "icon": "building-2",
        "customer": "applicant", "provider": "officer", "department": "section", "counter": "window",
        "service_fields": ["documents_hint"], "notice": "Carry original documents for verification.",
        "priority_categories": ["Senior citizen", "Person with disability"],
    },
    "OFFICE": {
        "label": "Offices & service centres", "short": "Offices", "icon": "briefcase",
        "customer": "visitor", "provider": "representative", "department": "desk", "counter": "counter",
        "service_fields": ["documents_hint"], "notice": None,
        "priority_categories": ["Appointment holder", "Person with disability"],
    },
    "OTHER": {
        "label": "Other services", "short": "Other", "icon": "store",
        "customer": "visitor", "provider": "agent", "department": "department", "counter": "desk",
        "service_fields": [], "notice": None, "priority_categories": [],
    },
}
