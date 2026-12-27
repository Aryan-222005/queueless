"""Add is_superadmin, SUSPENDED org status, and VenueClaim evidence/review_notes

Revision ID: 0004_mvp_completion
Revises: 0003_venue_claims
Create Date: 2026-12-27 11:40:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_mvp_completion"
down_revision: str | None = "0003_venue_claims"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("is_superadmin", sa.Boolean(), server_default=sa.text("false"), nullable=False))

    op.drop_constraint("ck_org_status", "organizations", type_="check")
    op.create_check_constraint("ck_org_status", "organizations", "status IN ('ACTIVE','INACTIVE','SUSPENDED')")

    op.add_column("venue_claims", sa.Column("supporting_evidence", sa.String(length=500), nullable=True))
    op.add_column("venue_claims", sa.Column("original_osm_metadata", sa.JSON(), server_default=sa.text("'{}'::json"), nullable=False))
    op.add_column("venue_claims", sa.Column("review_notes", sa.String(length=500), nullable=True))
    op.alter_column("venue_claims", "status", type_=sa.String(length=24))
    op.drop_constraint("ck_claim_status", "venue_claims", type_="check")
    op.create_check_constraint(
        "ck_claim_status", "venue_claims", "status IN ('PENDING','APPROVED','REJECTED','CORRECTIONS_REQUESTED')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_claim_status", "venue_claims", type_="check")
    op.create_check_constraint("ck_claim_status", "venue_claims", "status IN ('PENDING','APPROVED','REJECTED')")
    op.alter_column("venue_claims", "status", type_=sa.String(length=16))
    op.drop_column("venue_claims", "review_notes")
    op.drop_column("venue_claims", "original_osm_metadata")
    op.drop_column("venue_claims", "supporting_evidence")

    op.drop_constraint("ck_org_status", "organizations", type_="check")
    op.create_check_constraint("ck_org_status", "organizations", "status IN ('ACTIVE','INACTIVE')")

    op.drop_column("users", "is_superadmin")
