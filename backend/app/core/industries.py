"""Industry configuration for QueueLess's 6 primary sectors and contextual subcategories.

Backward-compatible aliases: legacy DB values HOSPITAL -> HEALTHCARE,
UNIVERSITY -> EDUCATION, and OFFICE -> kept for existing records without deleting
or mutating rows.
"""

_HEALTHCARE = {
    "label": "Healthcare", "short": "Healthcare", "icon": "stethoscope",
    "customer": "patient", "provider": "doctor", "department": "department", "counter": "consultation room",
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
    "subcategories": ["Universities", "Colleges", "Admission centres", "Educational administrative offices"],
    "notice": None,
    "priority_categories": ["Person with disability"],
}

_BANK = {
    "label": "Banking", "short": "Banking", "icon": "landmark",
    "customer": "customer", "provider": "teller", "department": "section", "counter": "counter",
    "service_fields": ["documents_hint"],
    "subcategories": ["Public sector banks", "Private sector banks", "Cooperative banks", "Financial service branches"],
    "notice": "Do not share banking PINs, OTPs, or account credentials when booking a token.",
    "priority_categories": ["Senior citizen", "Person with disability"],
}

_GOVERNMENT = {
    "label": "Government", "short": "Government", "icon": "building-2",
    "customer": "applicant", "provider": "officer", "department": "section", "counter": "window",
    "service_fields": ["documents_hint"],
    "subcategories": [
        "RTO offices",
        "Aadhaar service centres",
        "Passport service centres",
        "Municipal offices",
        "Tehsil offices",
        "Citizen service centres",
    ],
    "notice": "Carry original documents for verification. QueueLess is not officially affiliated with any government agency.",
    "priority_categories": ["Senior citizen", "Person with disability"],
}

_UTILITIES = {
    "label": "Utilities", "short": "Utilities", "icon": "zap",
    "customer": "consumer", "provider": "representative", "department": "customer service desk", "counter": "counter",
    "service_fields": ["documents_hint"],
    "subcategories": [
        "Electricity customer service centres",
        "Water supply customer service centres",
        "Gas distribution customer service centres",
    ],
    "notice": "Public customer service centres only. Carry your consumer/account number if required.",
    "priority_categories": ["Senior citizen", "Person with disability"],
}

_SERVICE_CENTRE = {
    "label": "Service Centres", "short": "Service Centres", "icon": "wrench",
    "customer": "customer", "provider": "technician", "department": "service desk", "counter": "counter",
    "service_fields": ["documents_hint"],
    "subcategories": [
        "Telecom service centres",
        "Mobile repair centres",
        "Electronics service centres",
        "Automobile service centres",
        "Authorized product repair centres",
    ],
    "notice": None,
    "priority_categories": ["Appointment holder", "Senior citizen", "Person with disability"],
}

PRIMARY_SECTORS: tuple[str, ...] = (
    "HEALTHCARE",
    "BANK",
    "GOVERNMENT",
    "UTILITIES",
    "EDUCATION",
    "SERVICE_CENTRE",
)

INDUSTRIES: dict[str, dict] = {
    "HEALTHCARE": _HEALTHCARE,
    "HOSPITAL": _HEALTHCARE,
    "BANK": _BANK,
    "GOVERNMENT": _GOVERNMENT,
    "UTILITIES": _UTILITIES,
    "EDUCATION": _EDUCATION,
    "UNIVERSITY": _EDUCATION,
    "SERVICE_CENTRE": _SERVICE_CENTRE,
    # Legacy alias kept so existing DB records (e.g. demo office hub) remain intact
    "OFFICE": {
        "label": "Service Centres (Legacy Office)", "short": "Service Centres", "icon": "briefcase",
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
    if upper in ("SERVICE_CENTER", "SERVICE_CENTERS", "SERVICE_CENTRES"):
        return "SERVICE_CENTRE"
    return upper

