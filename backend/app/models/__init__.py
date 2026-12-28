import uuid
from datetime import date, datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base

ACTIVE_TOKEN_STATES = ("WAITING", "CALLED", "CHECKED_IN", "SERVING")
ACTIVE_SQL = "status IN ('WAITING','CALLED','CHECKED_IN','SERVING')"


def _id() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _ts() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _id()
    full_name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    phone: Mapped[str | None] = mapped_column(String(32))
    password_hash: Mapped[str] = mapped_column(String(255))
    account_status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    is_superadmin: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    must_change_password: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    memberships: Mapped[list["OrganizationMembership"]] = relationship(back_populates="user")
    __table_args__ = (CheckConstraint("account_status IN ('ACTIVE','DISABLED')", name="ck_user_status"),)


class RefreshSession(Base):
    """Refresh tokens are opaque random strings; only their SHA-256 hash is stored."""

    __tablename__ = "refresh_sessions"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    family_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _ts()


class NotificationPreference(Base):
    __tablename__ = "notification_preferences"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    turn_approaching: Mapped[bool] = mapped_column(default=True)
    departure_reminders: Mapped[bool] = mapped_column(default=True)
    browser_notifications: Mapped[bool] = mapped_column(default=False)
    approaching_threshold: Mapped[int] = mapped_column(SmallInteger, default=3)


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[uuid.UUID] = _id()
    name: Mapped[str] = mapped_column(String(160))
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    organization_type: Mapped[str] = mapped_column(String(32), index=True)
    description: Mapped[str | None] = mapped_column(Text)
    physical_address: Mapped[str] = mapped_column(String(300))
    locality: Mapped[str | None] = mapped_column(String(120))
    latitude: Mapped[float | None] = mapped_column(Float)
    longitude: Mapped[float | None] = mapped_column(Float)
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Kolkata")
    contact_phone: Mapped[str | None] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    is_demo: Mapped[bool] = mapped_column(default=False)
    verification_status: Mapped[str] = mapped_column(String(16), default="VERIFIED", server_default="VERIFIED")
    submitted_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    website: Mapped[str | None] = mapped_column(String(300))
    osm_id: Mapped[str | None] = mapped_column(String(64), index=True)
    source: Mapped[str | None] = mapped_column(String(32))
    late_policy: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = _ts()
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    departments: Mapped[list["Department"]] = relationship(back_populates="organization", order_by="Department.name")
    __table_args__ = (
        CheckConstraint("status IN ('ACTIVE','INACTIVE','SUSPENDED')", name="ck_org_status"),
        CheckConstraint("verification_status IN ('VERIFIED','PENDING','REJECTED')", name="ck_org_verification"),
        CheckConstraint("latitude IS NULL OR (latitude BETWEEN -90 AND 90)", name="ck_org_lat"),
        CheckConstraint("longitude IS NULL OR (longitude BETWEEN -180 AND 180)", name="ck_org_lng"),
    )


class VenueClaim(Base):
    """Dedicated claim workflow for onboarding a real OpenStreetMap establishment.

    Claims always start PENDING and require authorized platform admin approval
    before creating/activating a verified participating organization.
    """

    __tablename__ = "venue_claims"
    id: Mapped[uuid.UUID] = _id()
    osm_element_type: Mapped[str] = mapped_column(String(16))
    osm_id: Mapped[str] = mapped_column(String(64))
    source: Mapped[str] = mapped_column(String(32), default="openstreetmap")
    organization_name: Mapped[str] = mapped_column(String(180))
    category: Mapped[str] = mapped_column(String(32))
    subcategory: Mapped[str | None] = mapped_column(String(64))
    physical_address: Mapped[str | None] = mapped_column(String(350))
    city: Mapped[str | None] = mapped_column(String(120))
    district: Mapped[str | None] = mapped_column(String(120))
    state: Mapped[str | None] = mapped_column(String(120))
    postal_code: Mapped[str | None] = mapped_column(String(32))
    country: Mapped[str | None] = mapped_column(String(80))
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    phone: Mapped[str | None] = mapped_column(String(64))
    website: Mapped[str | None] = mapped_column(String(300))
    establishment_email: Mapped[str | None] = mapped_column(String(254))
    registration_number: Mapped[str | None] = mapped_column(String(120))
    representative_name: Mapped[str] = mapped_column(String(120))
    designation: Mapped[str] = mapped_column(String(120))
    official_email: Mapped[str] = mapped_column(String(254))
    contact_phone: Mapped[str] = mapped_column(String(32))
    supporting_evidence: Mapped[str | None] = mapped_column(String(500))
    original_osm_metadata: Mapped[dict] = mapped_column(JSON, default=dict)
    authorization_declared: Mapped[bool] = mapped_column(default=False)
    status: Mapped[str] = mapped_column(String(24), default="PENDING")
    review_notes: Mapped[str | None] = mapped_column(String(500))
    submitted_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    organization_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("organizations.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = _ts()

    __table_args__ = (
        CheckConstraint("osm_element_type IN ('node','way','relation')", name="ck_claim_osm_type"),
        CheckConstraint(
            "status IN ('DRAFT','PENDING','UNDER_REVIEW','APPROVED','REJECTED','CORRECTIONS_REQUESTED')",
            name="ck_claim_status",
        ),
        CheckConstraint("latitude BETWEEN -90 AND 90", name="ck_claim_lat"),
        CheckConstraint("longitude BETWEEN -180 AND 180", name="ck_claim_lng"),
        Index(
            "uq_active_claim_per_osm",
            "osm_id",
            unique=True,
            postgresql_where=text("status IN ('PENDING','UNDER_REVIEW','APPROVED')"),
        ),
    )


class VenueClaimDocument(Base):
    """Private verification evidence attached to a venue claim (no public URLs)."""

    __tablename__ = "venue_claim_documents"
    id: Mapped[uuid.UUID] = _id()
    claim_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_claims.id", ondelete="CASCADE"), index=True)
    uploaded_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    doc_type: Mapped[str] = mapped_column(String(48), default="OTHER")
    original_filename: Mapped[str] = mapped_column(String(200))
    stored_filename: Mapped[str] = mapped_column(String(120), unique=True)
    content_type: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = _ts()


class OrganizationMembership(Base):
    __tablename__ = "organization_memberships"
    id: Mapped[uuid.UUID] = _id()
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    created_at: Mapped[datetime] = _ts()
    user: Mapped[User] = relationship(back_populates="memberships")
    organization: Mapped[Organization] = relationship()
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id", name="uq_membership"),
        CheckConstraint("role IN ('ADMIN','STAFF')", name="ck_membership_role"),
    )


class Department(Base):
    __tablename__ = "departments"
    id: Mapped[uuid.UUID] = _id()
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    department_code: Mapped[str] = mapped_column(String(12))
    description: Mapped[str | None] = mapped_column(Text)
    # {"mon": ["09:00","17:00"], ...}; missing day = closed
    operating_hours: Mapped[dict] = mapped_column(JSON, default=dict)
    location_note: Mapped[str | None] = mapped_column(String(200))
    destination_latitude: Mapped[float | None] = mapped_column(Float)
    destination_longitude: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    organization: Mapped[Organization] = relationship(back_populates="departments")
    services: Mapped[list["Service"]] = relationship(back_populates="department", order_by="Service.name")
    __table_args__ = (UniqueConstraint("organization_id", "department_code", name="uq_dept_code"),)


class Service(Base):
    __tablename__ = "services"
    id: Mapped[uuid.UUID] = _id()
    department_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("departments.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    service_code: Mapped[str] = mapped_column(String(8))
    description: Mapped[str | None] = mapped_column(Text)
    # e.g. {"provider_name": "Dr. A. Rao", "requires_check_in": true}
    service_configuration: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    department: Mapped[Department] = relationship(back_populates="services")
    queues: Mapped[list["Queue"]] = relationship(back_populates="service")
    __table_args__ = (UniqueConstraint("department_id", "service_code", name="uq_service_code"),)


class Queue(Base):
    __tablename__ = "queues"
    id: Mapped[uuid.UUID] = _id()
    service_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    token_prefix: Mapped[str] = mapped_column(String(6))
    status: Mapped[str] = mapped_column(String(16), default="OPEN")
    maximum_capacity: Mapped[int] = mapped_column(Integer, default=100)
    default_service_duration: Mapped[int] = mapped_column(Integer, default=8)  # minutes
    check_in_buffer: Mapped[int] = mapped_column(Integer, default=5)  # minutes
    no_show_grace_period: Mapped[int] = mapped_column(Integer, default=5)  # minutes
    requires_check_in: Mapped[bool] = mapped_column(default=True)
    priority_configuration: Mapped[dict] = mapped_column(JSON, default=dict)
    consecutive_priority_calls: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = _ts()
    service: Mapped[Service] = relationship(back_populates="queues")
    __table_args__ = (
        CheckConstraint("status IN ('OPEN','PAUSED','CLOSED')", name="ck_queue_status"),
        CheckConstraint("maximum_capacity > 0", name="ck_queue_capacity"),
        CheckConstraint("default_service_duration > 0", name="ck_queue_duration"),
        CheckConstraint("check_in_buffer >= 0 AND no_show_grace_period >= 0", name="ck_queue_buffers"),
    )


class ServiceCounter(Base):
    __tablename__ = "service_counters"
    id: Mapped[uuid.UUID] = _id()
    department_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("departments.id", ondelete="CASCADE"), index=True)
    counter_name: Mapped[str] = mapped_column(String(60))
    status: Mapped[str] = mapped_column(String(16), default="CLOSED")
    created_at: Mapped[datetime] = _ts()
    __table_args__ = (
        CheckConstraint("status IN ('OPEN','PAUSED','CLOSED','ARCHIVED')", name="ck_counter_status"),
        UniqueConstraint("department_id", "counter_name", name="uq_counter_name"),
    )


class CounterAssignment(Base):
    __tablename__ = "counter_assignments"
    id: Mapped[uuid.UUID] = _id()
    counter_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("service_counters.id", ondelete="CASCADE"))
    staff_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    queue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("queues.id", ondelete="CASCADE"), index=True)
    assignment_status: Mapped[str] = mapped_column(String(16), default="ACTIVE")
    __table_args__ = (UniqueConstraint("counter_id", "staff_id", "queue_id", name="uq_assignment"),)


class TokenSequence(Base):
    __tablename__ = "token_sequences"
    queue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("queues.id", ondelete="CASCADE"), primary_key=True)
    service_date: Mapped[date] = mapped_column(Date, primary_key=True)
    last_value: Mapped[int] = mapped_column(Integer, default=0)


class Token(Base):
    __tablename__ = "tokens"
    id: Mapped[uuid.UUID] = _id()
    queue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("queues.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    is_walk_in: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    walk_in_label: Mapped[str | None] = mapped_column(String(80))
    assigned_counter_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("service_counters.id"))
    token_number: Mapped[str] = mapped_column(String(16))
    sequence_number: Mapped[int] = mapped_column(Integer)
    service_date: Mapped[date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(16), default="WAITING")
    priority: Mapped[int] = mapped_column(SmallInteger, default=0)
    priority_category: Mapped[str | None] = mapped_column(String(40))
    # Ordering key: requeue moves a token by changing this, never created_at.
    queue_position_key: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = _ts()
    called_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    checked_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    service_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    no_show_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    grace_extension_minutes: Mapped[int] = mapped_column(Integer, default=0)
    recall_count: Mapped[int] = mapped_column(SmallInteger, default=0)
    queue: Mapped[Queue] = relationship()
    user: Mapped[User | None] = relationship()

    __mapper_args__ = {"version_id_col": version}
    __table_args__ = (
        CheckConstraint(
            "status IN ('WAITING','CALLED','CHECKED_IN','SERVING','COMPLETED','CANCELLED','NO_SHOW','EXPIRED')",
            name="ck_token_status",
        ),
        UniqueConstraint("queue_id", "service_date", "token_number", name="uq_token_number"),
        # A user may hold at most one active token per queue.
        Index("uq_active_token_per_user_queue", "queue_id", "user_id", unique=True, postgresql_where=text(ACTIVE_SQL)),
        # A counter may hold at most one called/serving token at a time.
        Index(
            "uq_counter_single_active",
            "assigned_counter_id",
            unique=True,
            postgresql_where=text("status IN ('CALLED','CHECKED_IN','SERVING') AND assigned_counter_id IS NOT NULL"),
        ),
        Index("ix_tokens_waiting_order", "queue_id", "priority", "queue_position_key", postgresql_where=text("status = 'WAITING'")),
        Index("ix_tokens_queue_date_status", "queue_id", "service_date", "status"),
    )


class TokenEvent(Base):
    __tablename__ = "token_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    token_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tokens.id", ondelete="CASCADE"), index=True)
    previous_status: Mapped[str | None] = mapped_column(String(16))
    new_status: Mapped[str] = mapped_column(String(16))
    performed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    event_timestamp: Mapped[datetime] = _ts()
    event_metadata: Mapped[dict] = mapped_column("metadata", JSON, default=dict)


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    endpoint: Mapped[str] = mapped_column(String(80))
    resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = _ts()


class LateRequest(Base):
    __tablename__ = "late_requests"
    id: Mapped[uuid.UUID] = _id()
    token_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tokens.id", ondelete="CASCADE"), index=True)
    requested_minutes: Mapped[int] = mapped_column(Integer)
    message: Mapped[str | None] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(16), default="PENDING")
    decided_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _ts()
    token: Mapped[Token] = relationship()
    __table_args__ = (
        CheckConstraint("status IN ('PENDING','APPROVED','DECLINED')", name="ck_late_status"),
        CheckConstraint("requested_minutes BETWEEN 1 AND 60", name="ck_late_minutes"),
        Index("uq_late_pending", "token_id", unique=True, postgresql_where=text("status = 'PENDING'")),
    )


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    notification_type: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(140))
    message: Mapped[str] = mapped_column(String(500))
    link: Mapped[str | None] = mapped_column(String(200))
    # Deduplication: same (user, dedupe_key) is only ever inserted once.
    dedupe_key: Mapped[str | None] = mapped_column(String(160))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _ts()
    __table_args__ = (
        UniqueConstraint("user_id", "dedupe_key", name="uq_notification_dedupe"),
        Index("ix_notifications_user_created", "user_id", "created_at"),
    )


class Favourite(Base):
    __tablename__ = "favourites"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    service_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = _ts()
    __table_args__ = (UniqueConstraint("user_id", "service_id", name="uq_favourite"),)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    organization_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    action: Mapped[str] = mapped_column(String(60))
    resource_type: Mapped[str] = mapped_column(String(40))
    resource_id: Mapped[str | None] = mapped_column(String(64))
    audit_metadata: Mapped[dict] = mapped_column("metadata", JSON, default=dict)
    created_at: Mapped[datetime] = _ts()
    __table_args__ = (Index("ix_audit_org_created", "organization_id", "created_at"),)
