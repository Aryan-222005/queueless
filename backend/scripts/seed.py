"""Development-only demo seed script (repeatable & idempotent).

Creates fictional registered organizations, departments, services, queues,
counters, staff/admin/customer demo accounts, historical token records for
analytics, and a small set of live waiting tokens.

Refuses to run when ENVIRONMENT=production.
"""

import os
import sys
import uuid
from datetime import UTC, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import select  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.db import SessionLocal  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.models import (  # noqa: E402
    CounterAssignment,
    Department,
    Favourite,
    NotificationPreference,
    Organization,
    OrganizationMembership,
    Queue,
    Service,
    ServiceCounter,
    Token,
    TokenEvent,
    TokenSequence,
    User,
)
from app.services.queue_read import local_service_date  # noqa: E402
from app.workers.tasks import reconcile_redis  # noqa: E402

DEMO_PASSWORD = "DemoPass123!"
WEEKDAY_HOURS = {d: ["08:00", "21:00"] for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]}


def get_or_create_user(db, email: str, full_name: str, phone: str | None = None) -> User:
    u = db.scalar(select(User).where(User.email == email))
    if u:
        return u
    u = User(full_name=full_name, email=email, phone=phone, password_hash=hash_password(DEMO_PASSWORD))
    db.add(u)
    db.flush()
    db.add(NotificationPreference(user_id=u.id))
    return u


def ensure_membership(db, org_id, user_id, role: str) -> None:
    m = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.organization_id == org_id,
            OrganizationMembership.user_id == user_id,
        )
    )
    if not m:
        db.add(OrganizationMembership(organization_id=org_id, user_id=user_id, role=role))


def ensure_org(db, **kwargs) -> Organization:
    o = db.scalar(select(Organization).where(Organization.slug == kwargs["slug"]))
    if o:
        if o.is_demo:
            for field in ("name", "description", "physical_address", "locality", "latitude", "longitude", "contact_phone"):
                if field in kwargs:
                    setattr(o, field, kwargs[field])
        return o
    o = Organization(**kwargs, is_demo=True)
    db.add(o)
    db.flush()
    return o


def ensure_dept(db, org_id, code: str, name: str, location_note: str, description: str) -> Department:
    d = db.scalar(
        select(Department).where(Department.organization_id == org_id, Department.department_code == code)
    )
    if d:
        return d
    d = Department(
        organization_id=org_id,
        department_code=code,
        name=name,
        location_note=location_note,
        description=description,
        operating_hours=WEEKDAY_HOURS,
    )
    db.add(d)
    db.flush()
    return d


def ensure_service_and_queue(
    db,
    dept_id,
    code: str,
    name: str,
    description: str,
    *,
    config: dict | None = None,
    duration: int = 8,
    capacity: int = 120,
    check_in_buffer: int = 5,
    grace: int = 5,
    requires_check_in: bool = True,
    priority_categories: list[str] | None = None,
) -> tuple[Service, Queue]:
    s = db.scalar(select(Service).where(Service.department_id == dept_id, Service.service_code == code))
    if not s:
        s = Service(
            department_id=dept_id,
            service_code=code,
            name=name,
            description=description,
            service_configuration=config or {},
        )
        db.add(s)
        db.flush()
    q = db.scalar(select(Queue).where(Queue.service_id == s.id))
    if not q:
        q = Queue(
            service_id=s.id,
            name=name,
            token_prefix=code[:6],
            status="OPEN",
            maximum_capacity=capacity,
            default_service_duration=duration,
            check_in_buffer=check_in_buffer,
            no_show_grace_period=grace,
            requires_check_in=requires_check_in,
            priority_configuration={
                "enabled": bool(priority_categories),
                "categories": priority_categories or [],
                "max_consecutive": 2,
            },
        )
        db.add(q)
        db.flush()
    return s, q


def ensure_counter(db, dept_id, name: str, status: str, staff_id, queue_ids: list) -> ServiceCounter:
    c = db.scalar(
        select(ServiceCounter).where(ServiceCounter.department_id == dept_id, ServiceCounter.counter_name == name)
    )
    if not c:
        c = ServiceCounter(department_id=dept_id, counter_name=name, status=status)
        db.add(c)
        db.flush()
    for qid in queue_ids:
        a = db.scalar(
            select(CounterAssignment).where(
                CounterAssignment.counter_id == c.id,
                CounterAssignment.staff_id == staff_id,
                CounterAssignment.queue_id == qid,
            )
        )
        if not a:
            db.add(CounterAssignment(counter_id=c.id, staff_id=staff_id, queue_id=qid))
    return c


def seed_history(db, queue: Queue, counter: ServiceCounter, customers: list[User], staff: User, tz: str) -> None:
    """Seed deterministic historical completed/cancelled/no-show tokens for analytics (idempotent)."""
    existing = db.scalar(select(Token.id).where(Token.queue_id == queue.id).limit(1))
    if existing:
        return
    now = datetime.now(UTC)
    today = local_service_date(tz, now)
    # 5 past days of history
    for days_ago in range(5, 0, -1):
        day = today - timedelta(days=days_ago)
        base_dt = datetime(day.year, day.month, day.day, 4, 30, tzinfo=UTC)  # ~10:00 IST
        seq = 0
        for i, cust in enumerate(customers):
            seq += 1
            created = base_dt + timedelta(minutes=i * 18 + (days_ago * 7) % 25)
            wait_min = 6 + (i * 3 + days_ago) % 14
            svc_min = max(3, queue.default_service_duration - 2 + (i + days_ago) % 5)
            status = "COMPLETED"
            if i == len(customers) - 1 and days_ago % 2 == 0:
                status = "NO_SHOW"
            elif i == len(customers) - 2 and days_ago == 3:
                status = "CANCELLED"

            called = created + timedelta(minutes=wait_min) if status != "CANCELLED" else None
            checked = called + timedelta(minutes=1) if status == "COMPLETED" else None
            started = checked + timedelta(seconds=30) if status == "COMPLETED" else None
            completed = started + timedelta(minutes=svc_min) if status == "COMPLETED" else None
            cancelled = created + timedelta(minutes=4) if status == "CANCELLED" else None
            no_show = called + timedelta(minutes=queue.no_show_grace_period) if status == "NO_SHOW" else None

            tok = Token(
                id=uuid.uuid4(),
                queue_id=queue.id,
                user_id=cust.id,
                assigned_counter_id=counter.id if status != "CANCELLED" else None,
                token_number=f"{queue.token_prefix}-{seq:03d}",
                sequence_number=seq,
                service_date=day,
                status=status,
                queue_position_key=created,
                created_at=created,
                called_at=called,
                checked_in_at=checked,
                service_started_at=started,
                completed_at=completed,
                cancelled_at=cancelled,
                no_show_at=no_show,
            )
            db.add(tok)
            db.flush()
            db.add(
                TokenEvent(
                    token_id=tok.id,
                    previous_status=None,
                    new_status="WAITING",
                    performed_by=cust.id,
                    event_timestamp=created,
                    event_metadata={"demo_seed": True},
                )
            )
            if status != "WAITING":
                db.add(
                    TokenEvent(
                        token_id=tok.id,
                        previous_status="WAITING",
                        new_status=status,
                        performed_by=staff.id if status != "CANCELLED" else cust.id,
                        event_timestamp=completed or no_show or cancelled or created,
                        event_metadata={"demo_seed": True},
                    )
                )
        db.merge(TokenSequence(queue_id=queue.id, service_date=day, last_value=seq))

    # Today: 3 waiting customers (not the primary demo customer so they can book cleanly!)
    seq_today = 0
    for i, cust in enumerate(customers[:3]):
        seq_today += 1
        created = now - timedelta(minutes=18 - i * 5)
        tok = Token(
            id=uuid.uuid4(),
            queue_id=queue.id,
            user_id=cust.id,
            token_number=f"{queue.token_prefix}-{seq_today:03d}",
            sequence_number=seq_today,
            service_date=today,
            status="WAITING",
            queue_position_key=created,
            created_at=created,
        )
        db.add(tok)
        db.flush()
        db.add(
            TokenEvent(
                token_id=tok.id,
                previous_status=None,
                new_status="WAITING",
                performed_by=cust.id,
                event_timestamp=created,
                event_metadata={"demo_seed": True},
            )
        )
    db.merge(TokenSequence(queue_id=queue.id, service_date=today, last_value=seq_today))


def main() -> None:
    if get_settings().environment == "production":
        print("Refusing to run demo seed in production environment.", file=sys.stderr)
        sys.exit(1)

    with SessionLocal() as db:
        # Local-only platform super-administrator (never seeded in production)
        superadmin = get_or_create_user(db, "superadmin@demo.queueless.dev", "Platform Super Admin")
        superadmin.is_superadmin = True

        # Primary demo accounts
        customer = get_or_create_user(db, "customer@demo.queueless.dev", "Aarav Sharma", "+91-9876543210")
        hosp_staff = get_or_create_user(db, "staff.hospital@demo.queueless.dev", "Meera Nair")
        hosp_admin = get_or_create_user(db, "admin.hospital@demo.queueless.dev", "Dr. Vikram Deshmukh")
        bank_staff = get_or_create_user(db, "staff.bank@demo.queueless.dev", "Rohan Kulkarni")
        bank_admin = get_or_create_user(db, "admin.bank@demo.queueless.dev", "Priya Menon")
        uni_staff = get_or_create_user(db, "staff.university@demo.queueless.dev", "Suresh Iyer")
        gov_staff = get_or_create_user(db, "staff.gov@demo.queueless.dev", "Kavita Joshi")
        gov_admin = get_or_create_user(db, "admin.gov@demo.queueless.dev", "Rajesh Verma")
        uni_admin = get_or_create_user(db, "admin.university@demo.queueless.dev", "Dr. Sunita Sharma")
        office_staff = get_or_create_user(db, "staff.office@demo.queueless.dev", "Deepak Verma")

        util_staff = get_or_create_user(db, "staff.utilities@demo.queueless.dev", "Anil Kumar")
        util_admin = get_or_create_user(db, "admin.utilities@demo.queueless.dev", "Neha Agarwal")
        svc_admin = get_or_create_user(db, "admin.service@demo.queueless.dev", "Vikash Gupta")

        # Safely reconcile obsolete legacy demo organizations (preserve all historical rows!)
        legacy_slugs = (
            "deccan-metro-bank-demo",
            "st-jude-hospital-demo",
            "ktu-campus-demo",
            "civic-seva-koramangala-demo",
            "sikandra-demo-office",
        )
        legacy_orgs = db.scalars(
            select(Organization).where(Organization.is_demo.is_(True), Organization.slug.in_(legacy_slugs))
        ).all()
        for leg in legacy_orgs:
            leg.status = "SUSPENDED"
            for m in db.scalars(
                select(OrganizationMembership).where(
                    OrganizationMembership.organization_id == leg.id,
                    OrganizationMembership.status == "ACTIVE",
                )
            ).all():
                m.status = "INACTIVE"
            for ca in db.scalars(
                select(CounterAssignment)
                .join(ServiceCounter, ServiceCounter.id == CounterAssignment.counter_id)
                .join(Department, Department.id == ServiceCounter.department_id)
                .where(Department.organization_id == leg.id, CounterAssignment.assignment_status == "ACTIVE")
            ).all():
                ca.assignment_status = "INACTIVE"

        # Background customers for active queues & history
        bg_customers = [
            get_or_create_user(db, f"visitor{i}@demo.queueless.dev", name)
            for i, name in enumerate(
                ["Neha Verma", "Karthik Reddy", "Anjali Gupta", "Siddharth Rao", "Divya Patel", "Rahul Bhat"], start=1
            )
        ]

        # 1. Healthcare — QueueLess Demo Multispeciality Hospital
        hosp = ensure_org(
            db,
            name="QueueLess Demo Multispeciality Hospital",
            slug="queueless-demo-hospital-agra",
            organization_type="HEALTHCARE",
            description="Fictional demonstration multispeciality outpatient hospital near Agra (demo only — not for emergencies).",
            physical_address="Demo Sector 4, Fatehabad Road, Agra 282001 (Fictional)",
            locality="Fatehabad Road, Agra (Demo)",
            latitude=27.1635,
            longitude=78.0421,
            timezone="Asia/Kolkata",
            contact_phone=None,
            late_policy={"allow_extension_requests": True, "max_extension_minutes": 15},
        )
        ensure_membership(db, hosp.id, hosp_admin.id, "ADMIN")
        ensure_membership(db, hosp.id, hosp_staff.id, "STAFF")

        d_opd = ensure_dept(db, hosp.id, "OPD", "Outpatient Department", "Ground Floor, Wing A", "General & specialist consultations")
        d_diag = ensure_dept(db, hosp.id, "DIAG", "Diagnostics", "First Floor, Lab Block", "Blood collection & tests")
        d_phar = ensure_dept(db, hosp.id, "PHAR", "Pharmacy", "Ground Floor, Near Exit", "Outpatient prescription desk")

        s_opd, q_opd = ensure_service_and_queue(
            db, d_opd.id, "OPD", "General OPD", "Outpatient general physician consultation",
            config={"provider_name": "Dr. Ananya Rao", "room": "Consultation Room 2"},
            duration=10, check_in_buffer=5, grace=5,
            priority_categories=["Senior citizen", "Pregnancy", "Clinician referral"],
        )
        _, q_spec = ensure_service_and_queue(
            db, d_opd.id, "SPC", "Specialist Consultation", "Cardiology & internal medicine specialist OPD",
            config={"provider_name": "Dr. Vikram Sen", "room": "Consultation Room 3"},
            duration=12, check_in_buffer=5, grace=5,
            priority_categories=["Senior citizen", "Clinician referral"],
        )
        _, q_diag = ensure_service_and_queue(
            db, d_diag.id, "LAB", "Blood Collection", "Fasting and routine sample collection",
            config={"provider_name": "Lab Desk A", "room": "Lab Bay 1"}, duration=7,
        )
        _, q_phar = ensure_service_and_queue(
            db, d_phar.id, "PHM", "Pharmacy", "Prescription dispensing window",
            config={"room": "Pharmacy Window 1"}, duration=5, requires_check_in=False,
        )
        c_opd1 = ensure_counter(db, d_opd.id, "Consultation Room 2", "OPEN", hosp_staff.id, [q_opd.id])
        ensure_counter(db, d_opd.id, "Consultation Room 3", "OPEN", hosp_admin.id, [q_spec.id])
        c_diag1 = ensure_counter(db, d_diag.id, "Lab Bay 1", "OPEN", hosp_staff.id, [q_diag.id])
        c_phar1 = ensure_counter(db, d_phar.id, "Pharmacy Window 1", "OPEN", hosp_staff.id, [q_phar.id])

        # 2. Banking — QueueLess Demo Bank
        bank = ensure_org(
            db,
            name="QueueLess Demo Bank",
            slug="queueless-demo-bank-agra",
            organization_type="BANK",
            description="Fictional demonstration retail banking branch near Agra (demo only).",
            physical_address="Demo Block 12, Sanjay Place, Agra 282002 (Fictional)",
            locality="Sanjay Place, Agra (Demo)",
            latitude=27.1982,
            longitude=78.0085,
            timezone="Asia/Kolkata",
            contact_phone=None,
            late_policy={"allow_extension_requests": True, "max_extension_minutes": 10},
        )
        ensure_membership(db, bank.id, bank_admin.id, "ADMIN")
        ensure_membership(db, bank.id, bank_staff.id, "STAFF")

        d_teller = ensure_dept(db, bank.id, "TEL", "Teller Operations", "Main Hall, Counters 1–3", "Cash services")
        d_acct = ensure_dept(db, bank.id, "ACC", "Account Services", "Main Hall, Desks 4–6", "KYC, accounts, and loans")

        _, q_cash = ensure_service_and_queue(
            db, d_teller.id, "CSH", "Cash Deposit and Withdrawal", "Over-the-counter cash transactions",
            config={"documents_hint": "Passbook or cheque book"}, duration=6, requires_check_in=False,
            priority_categories=["Senior citizen", "Person with disability"],
        )
        _, q_kyc = ensure_service_and_queue(
            db, d_acct.id, "KYC", "KYC Update", "Address & identity verification",
            config={"documents_hint": "Original photo ID and address proof"}, duration=9,
            priority_categories=["Senior citizen", "Person with disability"],
        )
        _, q_acc = ensure_service_and_queue(
            db, d_acct.id, "ACC", "Account Opening", "New savings & current account desk",
            config={"documents_hint": "PAN, address proof & photo"}, duration=14,
        )
        _, q_loan = ensure_service_and_queue(
            db, d_acct.id, "LON", "Loan Enquiries", "Home, education, and personal loan desk",
            config={"documents_hint": "Income proof"}, duration=12,
        )
        c_cash = ensure_counter(db, d_teller.id, "Teller Counter 1", "OPEN", bank_staff.id, [q_cash.id])
        c_kyc = ensure_counter(db, d_acct.id, "Desk 4", "OPEN", bank_staff.id, [q_kyc.id, q_acc.id, q_loan.id])

        # 3. Government — QueueLess Demo Citizen Service Centre
        gov = ensure_org(
            db,
            name="QueueLess Demo Citizen Service Centre",
            slug="queueless-demo-gov-agra",
            organization_type="GOVERNMENT",
            description="Fictional demonstration citizen service centre near Agra (demo only — not an official government office).",
            physical_address="Demo Civic Bhawan, MG Road, Agra 282002 (Fictional)",
            locality="MG Road, Agra (Demo)",
            latitude=27.1856,
            longitude=78.0042,
            timezone="Asia/Kolkata",
            contact_phone=None,
            late_policy={"allow_extension_requests": False, "max_extension_minutes": 0},
        )
        ensure_membership(db, gov.id, gov_admin.id, "ADMIN")
        ensure_membership(db, gov.id, gov_staff.id, "STAFF")
        d_gdoc = ensure_dept(db, gov.id, "DOC", "Citizen Services", "Hall B, Windows 1–4", "Document, registration & certificate services")
        _, q_gver = ensure_service_and_queue(
            db, d_gdoc.id, "DOC", "Document Verification", "Address and identity verification",
            config={"documents_hint": "Bring original ID + 1 photocopy"}, duration=9,
        )
        _, q_gcer = ensure_service_and_queue(
            db, d_gdoc.id, "CRT", "Certificate Collection", "Collect approved certificates",
            config={"documents_hint": "Acknowledgement slip"}, duration=5, requires_check_in=False,
        )
        _, q_greg = ensure_service_and_queue(
            db, d_gdoc.id, "REG", "Registration", "Citizen application & record registration",
            config={"documents_hint": "Application form + supporting docs"}, duration=11,
        )
        _, q_gsup = ensure_service_and_queue(
            db, d_gdoc.id, "SUP", "Citizen Support", "General public assistance window",
            duration=6, requires_check_in=False,
        )
        c_gov = ensure_counter(db, d_gdoc.id, "Window 1", "OPEN", gov_staff.id, [q_gver.id, q_gcer.id, q_greg.id, q_gsup.id])

        # 4. Utilities — QueueLess Demo Electricity Service Centre
        util = ensure_org(
            db,
            name="QueueLess Demo Electricity Service Centre",
            slug="queueless-demo-utilities-agra",
            organization_type="UTILITIES",
            description="Fictional demonstration electricity customer service centre near Agra (demo only).",
            physical_address="Demo Power Bhawan, Kamla Nagar, Agra 282005 (Fictional)",
            locality="Kamla Nagar, Agra (Demo)",
            latitude=27.2098,
            longitude=78.0275,
            timezone="Asia/Kolkata",
            contact_phone=None,
            late_policy={"allow_extension_requests": True, "max_extension_minutes": 10},
        )
        ensure_membership(db, util.id, util_admin.id, "ADMIN")
        ensure_membership(db, util.id, util_staff.id, "STAFF")
        d_ubil = ensure_dept(db, util.id, "BIL", "Billing & Connections", "Ground Floor, Desks 1–4", "Bills, meters & new connections")
        _, q_ubil = ensure_service_and_queue(
            db, d_ubil.id, "BIL", "Bill Payment", "Monthly electricity bill payment desk",
            config={"documents_hint": "Consumer account number"}, duration=4, requires_check_in=False,
        )
        _, q_umtr = ensure_service_and_queue(
            db, d_ubil.id, "MTR", "Meter Complaints", "Faulty meter & replacement requests",
            config={"documents_hint": "Latest electricity bill"}, duration=9,
        )
        _, q_ucon = ensure_service_and_queue(
            db, d_ubil.id, "CON", "New Connections", "New domestic/commercial connections",
            config={"documents_hint": "ID & premises ownership/lease proof"}, duration=15,
        )
        _, q_ucmp = ensure_service_and_queue(
            db, d_ubil.id, "CMP", "Billing Complaints", "Incorrect bill & load-change enquiries",
            config={"documents_hint": "Previous 2 bills"}, duration=10,
        )
        c_util = ensure_counter(db, d_ubil.id, "Utility Counter 1", "OPEN", util_staff.id, [q_ubil.id, q_umtr.id, q_ucon.id, q_ucmp.id])

        # 5. Education — QueueLess Demo University
        uni = ensure_org(
            db,
            name="QueueLess Demo University",
            slug="queueless-demo-university-agra",
            organization_type="EDUCATION",
            description="Fictional demonstration university student services near Agra (demo only).",
            physical_address="Demo Academic Block, Dayalbagh Road, Agra 282005 (Fictional)",
            locality="Dayalbagh Road, Agra (Demo)",
            latitude=27.2245,
            longitude=78.0124,
            timezone="Asia/Kolkata",
            contact_phone=None,
        )
        ensure_membership(db, uni.id, uni_admin.id, "ADMIN")
        ensure_membership(db, uni.id, uni_staff.id, "STAFF")
        d_uacc = ensure_dept(db, uni.id, "ADM", "Student Admin Office", "Admin Block, Ground Floor", "Admissions, fees, verification & certificates")
        _, q_uadm = ensure_service_and_queue(db, d_uacc.id, "ADM", "Admissions", "New student admissions desk", duration=10)
        _, q_ufee = ensure_service_and_queue(db, d_uacc.id, "FEE", "Fee Submission", "Tuition and scholarship fee desk", duration=6)
        _, q_udoc = ensure_service_and_queue(db, d_uacc.id, "DOC", "Document Verification", "Academic marksheet & ID verification", duration=8)
        _, q_ucrt = ensure_service_and_queue(db, d_uacc.id, "CRT", "Certificate Collection", "Bonafide, migration & degree collection", duration=5, requires_check_in=False)
        c_uni = ensure_counter(db, d_uacc.id, "Admin Window 1", "OPEN", uni_staff.id, [q_uadm.id, q_ufee.id, q_udoc.id, q_ucrt.id])

        # 6. Service Centres — QueueLess Demo Electronics Service Centre
        svc = ensure_org(
            db,
            name="QueueLess Demo Electronics Service Centre",
            slug="queueless-demo-service-centre-agra",
            organization_type="SERVICE_CENTRE",
            description="Fictional demonstration electronics & device repair service centre near Agra (demo only).",
            physical_address="Demo Block C, Sikandra Industrial Area, Agra 282007 (Fictional)",
            locality="Sikandra, Agra (Demo)",
            latitude=27.2160,
            longitude=77.9510,
            timezone="Asia/Kolkata",
            contact_phone=None,
        )
        ensure_membership(db, svc.id, svc_admin.id, "ADMIN")
        ensure_membership(db, svc.id, office_staff.id, "STAFF")
        d_srep = ensure_dept(db, svc.id, "REP", "Repair & Support", "Service Lobby Desks 1–3", "Repairs, warranties & pickup")
        _, q_srep = ensure_service_and_queue(db, d_srep.id, "REP", "Device Repair", "Phone, laptop & electronics repair intake", duration=10)
        _, q_swar = ensure_service_and_queue(db, d_srep.id, "WAR", "Warranty Claims", "Authorized warranty inspection & claims", duration=12)
        _, q_scol = ensure_service_and_queue(db, d_srep.id, "COL", "Device Collection", "Repaired device pickup desk", duration=5, requires_check_in=False)
        _, q_stec = ensure_service_and_queue(db, d_srep.id, "TEC", "Technical Support", "Software & diagnostics helpdesk", duration=8)
        c_svc = ensure_counter(db, d_srep.id, "Service Desk 1", "OPEN", office_staff.id, [q_srep.id, q_swar.id, q_scol.id, q_stec.id])

        # Seed history & today's waiting tokens across all 6 demo sectors
        seed_history(db, q_opd, c_opd1, bg_customers, hosp_staff, hosp.timezone)
        seed_history(db, q_diag, c_diag1, bg_customers, hosp_staff, hosp.timezone)
        seed_history(db, q_phar, c_phar1, bg_customers, hosp_staff, hosp.timezone)
        seed_history(db, q_cash, c_cash, bg_customers, bank_staff, bank.timezone)
        seed_history(db, q_kyc, c_kyc, bg_customers, bank_staff, bank.timezone)
        seed_history(db, q_gver, c_gov, bg_customers, gov_staff, gov.timezone)
        seed_history(db, q_ubil, c_util, bg_customers, util_staff, util.timezone)
        seed_history(db, q_uadm, c_uni, bg_customers, uni_staff, uni.timezone)
        seed_history(db, q_srep, c_svc, bg_customers, office_staff, svc.timezone)

        # Give primary demo customer one favourite for immediate quick-repeat UX
        fav = db.scalar(select(Favourite).where(Favourite.user_id == customer.id, Favourite.service_id == s_opd.id))
        if not fav:
            db.add(Favourite(user_id=customer.id, service_id=s_opd.id))

        db.commit()

    rebuilt = reconcile_redis()
    print(f"Seed complete: 6 Agra demo organizations ready (reconciled {rebuilt} queues in Redis).")


if __name__ == "__main__":
    main()
