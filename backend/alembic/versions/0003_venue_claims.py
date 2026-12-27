"""Add venue_claims table and osm_id/source columns on organizations

Revision ID: 0003_venue_claims
Revises: 181dc13e12cd
Create Date: 2026-12-27 11:16:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_venue_claims"
down_revision: str | None = "181dc13e12cd"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("organizations", sa.Column("osm_id", sa.String(length=64), nullable=True))
    op.add_column("organizations", sa.Column("source", sa.String(length=32), nullable=True))
    op.create_index("ix_organizations_osm_id", "organizations", ["osm_id"], unique=False)

    op.create_table(
        "venue_claims",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("osm_element_type", sa.String(length=16), nullable=False),
        sa.Column("osm_id", sa.String(length=64), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("organization_name", sa.String(length=180), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("subcategory", sa.String(length=64), nullable=True),
        sa.Column("physical_address", sa.String(length=350), nullable=True),
        sa.Column("city", sa.String(length=120), nullable=True),
        sa.Column("state", sa.String(length=120), nullable=True),
        sa.Column("postal_code", sa.String(length=32), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("phone", sa.String(length=64), nullable=True),
        sa.Column("website", sa.String(length=300), nullable=True),
        sa.Column("representative_name", sa.String(length=120), nullable=False),
        sa.Column("designation", sa.String(length=120), nullable=False),
        sa.Column("official_email", sa.String(length=254), nullable=False),
        sa.Column("contact_phone", sa.String(length=32), nullable=False),
        sa.Column("authorization_declared", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("submitted_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("reviewed_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("osm_element_type IN ('node','way','relation')", name="ck_claim_osm_type"),
        sa.CheckConstraint("status IN ('PENDING','APPROVED','REJECTED')", name="ck_claim_status"),
        sa.CheckConstraint("latitude BETWEEN -90 AND 90", name="ck_claim_lat"),
        sa.CheckConstraint("longitude BETWEEN -180 AND 180", name="ck_claim_lng"),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["reviewed_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["submitted_by"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_venue_claims_submitted_by", "venue_claims", ["submitted_by"], unique=False)
    op.create_index(
        "uq_active_claim_per_osm",
        "venue_claims",
        ["osm_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('PENDING','APPROVED')"),
    )


def downgrade() -> None:
    op.drop_index("uq_active_claim_per_osm", table_name="venue_claims")
    op.drop_index("ix_venue_claims_submitted_by", table_name="venue_claims")
    op.drop_table("venue_claims")
    op.drop_index("ix_organizations_osm_id", table_name="organizations")
    op.drop_column("organizations", "source")
    op.drop_column("organizations", "osm_id")
