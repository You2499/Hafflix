from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0002_worker_engine"
down_revision = "0001_initial_vod_schema"
branch_labels = None
depends_on = None


def _columns(table: str) -> set[str]:
    bind = op.get_bind()
    return {column["name"] for column in sa.inspect(bind).get_columns(table)}


def _indexes(table: str) -> set[str]:
    bind = op.get_bind()
    return {index["name"] for index in sa.inspect(bind).get_indexes(table)}


def upgrade() -> None:
    job_columns = _columns("processing_jobs")
    if "attempt_count" not in job_columns:
        op.add_column(
            "processing_jobs",
            sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
        )
    if "max_attempts" not in job_columns:
        op.add_column(
            "processing_jobs",
            sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="3"),
        )
    if "claimed_by" not in job_columns:
        op.add_column(
            "processing_jobs",
            sa.Column("claimed_by", sa.String(length=128), nullable=True),
        )
    if "lease_expires_at" not in job_columns:
        op.add_column(
            "processing_jobs",
            sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        )

    index_names = _indexes("processing_jobs")
    if "ix_processing_jobs_claimed_by" not in index_names:
        op.create_index(
            "ix_processing_jobs_claimed_by",
            "processing_jobs",
            ["claimed_by"],
            unique=False,
        )
    if "ix_processing_jobs_lease_expires_at" not in index_names:
        op.create_index(
            "ix_processing_jobs_lease_expires_at",
            "processing_jobs",
            ["lease_expires_at"],
            unique=False,
        )

    stage_columns = _columns("job_stages")
    if "checkpoint_json" not in stage_columns:
        op.add_column(
            "job_stages",
            sa.Column("checkpoint_json", sa.Text(), nullable=False, server_default="{}"),
        )


def downgrade() -> None:
    if "checkpoint_json" in _columns("job_stages"):
        op.drop_column("job_stages", "checkpoint_json")

    index_names = _indexes("processing_jobs")
    if "ix_processing_jobs_lease_expires_at" in index_names:
        op.drop_index("ix_processing_jobs_lease_expires_at", table_name="processing_jobs")
    if "ix_processing_jobs_claimed_by" in index_names:
        op.drop_index("ix_processing_jobs_claimed_by", table_name="processing_jobs")

    columns = _columns("processing_jobs")
    if "lease_expires_at" in columns:
        op.drop_column("processing_jobs", "lease_expires_at")
    if "claimed_by" in columns:
        op.drop_column("processing_jobs", "claimed_by")
    if "max_attempts" in columns:
        op.drop_column("processing_jobs", "max_attempts")
    if "attempt_count" in columns:
        op.drop_column("processing_jobs", "attempt_count")
