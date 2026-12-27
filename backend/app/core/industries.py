"""Industry configuration for QueueLess's 6 main categories and contextual subcategories.

Backward-compatible aliases: legacy DB values HOSPITAL -> HEALTHCARE and
UNIVERSITY -> EDUCATION map cleanly without altering existing database rows.
"""

_HEALTHCARE = {
    "label": "Healthcare", "short": "Healthcare", "icon": "stethoscope",
    "customer": "patient", "provider": "doctor", "department": "department", "counter": "room",
    "service_fields": ["provider_name", "room"],
    "subcategories": ["Hospitals", "Clinics", "Diagnostic centres", "Dental clinics", "Eye care centres", "Pharmacies"],
    "notice": "Not for emergencies. For urgent care go directly to the emergency department. "
              "Clinical priority is decided only by authorized healthcare staff.",
    "priority_categories": ["Senior citizen", "Pregnancy", "Clinician referral"],
}

_EDUCATION = {
    "label": "Education", "short": "Education", "icon": "graduation-cap",
    "customer": "student", "provider": "officer", "department": "office", "counter": "desk",
    "service_fields": ["documents_hint"],
    "subcategories": ["Universities", "Colleges", "Schools", "Administrative offices"],
    "notice": None,
    "priority_categories": ["Person with disability"],
}

INDUSTRIES: dict[str, dict] = {
    "HEALTHCARE": _HEALTHCARE,
    "HOSPITAL": _HEALTHCARE,
    "BANK": {
        "label": "Banks", "short": "Banks", "icon": "landmark",
        "customer": "customer", "provider": "officer", "department": "section", "counter": "counter",
        "service_fields": ["documents_hint"],
        "subcategories": [],
        "notice": None,
        "priority_categories": ["Senior citizen", "Person with disability"],
    },
    "EDUCATION": _EDUCATION,
    "UNIVERSITY": _EDUCATION,
    "GOVERNMENT": {
        "label": "Government", "short": "Government", "icon": "building-2",
        "customer": "applicant", "provider": "officer", "department": "section", "counter": "window",
        "service_fields": ["documents_hint"],
        "subcategories": ["Government offices", "Courts", "Public post offices", "Municipal offices", "Citizen service centres"],
        "notice": "Carry original documents for verification.",
        "priority_categories": ["Senior citizen", "Person with disability"],
    },
    "OFFICE": {
        "label": "Offices & service centres", "short": "Offices", "icon": "briefcase",
        "customer": "visitor", "provider": "representative", "department": "desk", "counter": "counter",
        "service_fields": ["documents_hint"],
        "subcategories": [],
        "notice": None,
        "priority_categories": ["Appointment holder", "Person with disability"],
    },
    "OTHER": {
        "label": "Other services", "short": "Other", "icon": "store",
        "customer": "visitor", "provider": "agent", "department": "department", "counter": "desk",
        "service_fields": [],
        "subcategories": [],
        "notice": None,
        "priority_categories": [],
    },
}


def canonical_category(cat: str | None) -> str | None:
    if not cat:
        return None
    upper = cat.upper()
    if upper == "HOSPITAL":
        return "HEALTHCARE"
    if upper == "UNIVERSITY":
        return "EDUCATION"
    return upper
