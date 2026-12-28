"""Production-safe idempotent demo provisioning script.

Unlike scripts/seed.py (which refuses to run in ENVIRONMENT=production), this
script ONLY provisions the 6 canonical fictional Agra demo organizations,
departments, services, queues, and counters.

Security guarantees:
  * NEVER creates publicly known demo passwords.
  * NEVER creates a Super Admin account.
  * NEVER modifies or deletes genuine organizations or customer records.
  * 100% idempotent — safe to run repeatedly on startup or deploy.

Usage:
  docker compose exec backend python -m scripts.provision_prod_demo
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import select  # noqa: E402

from app.core.db import SessionLocal  # noqa: E402
from app.models import ServiceCounter  # noqa: E402
from app.workers.tasks import reconcile_redis  # noqa: E402
from scripts.seed import ensure_dept, ensure_org, ensure_service_and_queue  # noqa: E402


def _ensure_counter_only(db, dept_id, name: str) -> ServiceCounter:
    c = db.scalar(select(ServiceCounter).where(ServiceCounter.department_id == dept_id, ServiceCounter.counter_name == name))
    if not c:
        c = ServiceCounter(department_id=dept_id, counter_name=name, status="OPEN")
        db.add(c)
        db.flush()
    return c


def main() -> None:
    with SessionLocal() as db:
        specs = [
            (
                "QueueLess Demo Multispeciality Hospital",
                "queueless-demo-hospital-agra",
                "HEALTHCARE",
                "Fictional demonstration multispeciality outpatient hospital near Agra (demo only — not for emergencies).",
                "Demo Sector 4, Fatehabad Road, Agra 282001 (Fictional)",
                "Fatehabad Road, Agra (Demo)",
                27.1635,
                78.0421,
                "OPD",
                "Outpatient Department",
                [("OPD", "General OPD", 10), ("SPC", "Specialist Consultation", 12), ("LAB", "Blood Collection", 7), ("PHM", "Pharmacy", 5)],
                "Consultation Room 1",
            ),
            (
                "QueueLess Demo Bank",
                "queueless-demo-bank-agra",
                "BANK",
                "Fictional demonstration retail banking branch near Agra (demo only).",
                "Demo Block 12, Sanjay Place, Agra 282002 (Fictional)",
                "Sanjay Place, Agra (Demo)",
                27.1982,
                78.0085,
                "TEL",
                "Branch Services",
                [("CSH", "Cash Deposit and Withdrawal", 6), ("KYC", "KYC Update", 9), ("ACC", "Account Opening", 14), ("LON", "Loan Enquiries", 12)],
                "Teller Counter 1",
            ),
            (
                "QueueLess Demo Citizen Service Centre",
                "queueless-demo-gov-agra",
                "GOVERNMENT",
                "Fictional demonstration citizen service centre near Agra (demo only — not an official government office).",
                "Demo Civic Bhawan, MG Road, Agra 282002 (Fictional)",
                "MG Road, Agra (Demo)",
                27.1856,
                78.0042,
                "DOC",
                "Citizen Services",
                [("DOC", "Document Verification", 9), ("CRT", "Certificate Collection", 5), ("REG", "Registration", 11), ("SUP", "Citizen Support", 6)],
                "Window 1",
            ),
            (
                "QueueLess Demo Electricity Service Centre",
                "queueless-demo-utilities-agra",
                "UTILITIES",
                "Fictional demonstration electricity customer service centre near Agra (demo only).",
                "Demo Power Bhawan, Kamla Nagar, Agra 282005 (Fictional)",
                "Kamla Nagar, Agra (Demo)",
                27.2098,
                78.0275,
                "BIL",
                "Billing & Connections",
                [("BIL", "Bill Payment", 4), ("MTR", "Meter Complaints", 9), ("CON", "New Connections", 15), ("CMP", "Billing Complaints", 10)],
                "Utility Counter 1",
            ),
            (
                "QueueLess Demo University",
                "queueless-demo-university-agra",
                "EDUCATION",
                "Fictional demonstration university student services near Agra (demo only).",
                "Demo Academic Block, Dayalbagh Road, Agra 282005 (Fictional)",
                "Dayalbagh Road, Agra (Demo)",
                27.2245,
                78.0124,
                "ADM",
                "Student Admin Office",
                [("ADM", "Admissions", 10), ("FEE", "Fee Submission", 6), ("DOC", "Document Verification", 8), ("CRT", "Certificate Collection", 5)],
                "Admin Window 1",
            ),
            (
                "QueueLess Demo Electronics Service Centre",
                "queueless-demo-service-centre-agra",
                "SERVICE_CENTRE",
                "Fictional demonstration electronics & device repair service centre near Agra (demo only).",
                "Demo Block C, Sikandra Industrial Area, Agra 282007 (Fictional)",
                "Sikandra, Agra (Demo)",
                27.2160,
                77.9510,
                "REP",
                "Repair & Support",
                [("REP", "Device Repair", 10), ("WAR", "Warranty Claims", 12), ("COL", "Device Collection", 5), ("TEC", "Technical Support", 8)],
                "Service Desk 1",
            ),
        ]

        for name, slug, otype, desc, addr, loc, lat, lng, dcode, dname, services, cname in specs:
            org = ensure_org(
                db,
                name=name,
                slug=slug,
                organization_type=otype,
                description=desc,
                physical_address=addr,
                locality=loc,
                latitude=lat,
                longitude=lng,
                timezone="Asia/Kolkata",
                contact_phone=None,
            )
            dept = ensure_dept(db, org.id, dcode, dname, "Demo Hall", desc)
            for scode, sname, dur in services:
                ensure_service_and_queue(db, dept.id, scode, sname, f"Demo {sname.lower()} queue", duration=dur)
            _ensure_counter_only(db, dept.id, cname)

        db.commit()

    rebuilt = reconcile_redis()
    print(f"Production-safe demo provisioning complete: 6 fictional Agra demo organizations ready (no privileged accounts created; {rebuilt} queues synced).")


if __name__ == "__main__":
    main()
