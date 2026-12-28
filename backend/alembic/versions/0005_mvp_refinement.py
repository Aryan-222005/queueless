"""MVP refinement: Claim Venue enrichment columns, private verification documents,
counter archival, staff temp-password flag, and walk-in token support.

All changes are strictly non-destructive and preserve existing records.

Revision ID: 0005_mvp_refinement
Revises: 0004_mvp_completion
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_mvp_refinement"
down_revision = "0004_mvp_completion"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("must_change_password", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )

    op.add_column("venue_claims", sa.Column("district", sa.String(length=120), nullable=True))
    op.add_column("venue_claims", sa.Column("country", sa.String(length=80), nullable=True))
    op.add_column("venue_claims", sa.Column("establishment_email", sa.String(length=254), nullable=True))
    op.add_column("venue_claims", sa.Column("registration_number", sa.String(length=120), nullable=True))

    op.drop_constraint("ck_claim_status", "venue_claims", type_="check")
    op.create_check_constraint(
        "ck_claim_status",
        "venue_claims",
        "status IN ('DRAFT','PENDING','UNDER_REVIEW','APPROVED','REJECTED','CORRECTIONS_REQUESTED')",
    )

    op.drop_index("uq_active_claim_per_osm", table_name="venue_claims")
    op.create_index(
        "uq_active_claim_per_osm",
        "venue_claims",
        ["osm_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('PENDING','UNDER_REVIEW','APPROVED')"),
    )

    op.create_table(
        "venue_claim_documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "claim_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("venue_claims.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "uploaded_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("doc_type", sa.String(length=48), nullable=False, server_default="OTHER"),
        sa.Column("original_filename", sa.String(length=200), nullable=False),
        sa.Column("stored_filename", sa.String(length=120), nullable=False, unique=True),
        sa.Column("content_type", sa.String(length=64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_venue_claim_documents_claim_id", "venue_claim_documents", ["claim_id"])

    op.drop_constraint("ck_counter_status", "service_counters", type_="check")
    op.create_check_constraint(
        "ck_counter_status",
        "service_counters",
        "status IN ('OPEN','PAUSED','CLOSED','ARCHIVED')",
    )

    op.alter_column("tokens", "user_id", existing_type=postgresql.UUID(as_uuid=True), nullable=True)
    op.add_column("tokens", sa.Column("is_walk_in", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.add_column("tokens", sa.Column("walk_in_label", sa.String(length=80), nullable=True))


def downgrade() -> None:
    op.drop_column("tokens", "walk_in_label")
    op.drop_column("tokens", "is_walk_in")
    op.alter_column("tokens", "user_id", existing_type=postgresql.UUID(as_uuid=True), nullable=False)

    op.drop_constraint("ck_counter_status", "service_counters", type_="check")
    op.create_check_constraint(
        "ck_counter_status",
        "service_counters",
        "status IN ('OPEN','PAUSED','CLOSED')",
    )

    op.drop_index("ix_venue_claim_documents_claim_id", table_name="venue_claim_documents")
    op.drop_table("venue_claim_documents")

    op.drop_index("uq_active_claim_per_osm", table_name="venue_claims")
    op.create_index(
        "uq_active_claim_per_osm",
        "venue_claims",
        ["osm_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('PENDING','APPROVED')"),
    )

    op.drop_constraint("ck_claim_status", "venue_claims", type_="check")
    op.create_check_constraint(
        "ck_claim_status",
        "venue_claims",
        "status IN ('PENDING','APPROVED','REJECTED','CORRECTIONS_REQUESTED')",
    )

    op.drop_column("venue_claims", "registration_number")
    op.drop_column("venue_claims", "establishment_email")
    op.drop_column("venue_claims", "country")
    op.drop_column("venue_claims", "district")
    op.drop_column("users", "must_change_password")
