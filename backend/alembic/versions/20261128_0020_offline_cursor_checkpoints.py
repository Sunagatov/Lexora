"""Distinguish offline catalog revisions that reuse numbers after a rewind."""

import sqlalchemy as sa

from alembic import op

revision = "20261128_0020"
down_revision = "20261128_0019"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name != "postgresql":
        return

    # Add the volatile default separately so PostgreSQL does not rewrite the
    # journal. Older clients can still traverse the untouched history.
    op.add_column("offline_catalog_changes", sa.Column("checkpoint", sa.Uuid(), nullable=True))
    op.alter_column("offline_catalog_changes", "checkpoint", server_default=sa.text("gen_random_uuid()"))
    # A new checkpoint cursor can start at the current tip. Only the first row
    # of that revision needs a token because readers use it for the whole revision.
    op.execute("""
        UPDATE offline_catalog_changes
        SET checkpoint = gen_random_uuid()
        WHERE (revision, kind, entity_id) = (
            SELECT revision, kind, entity_id FROM offline_catalog_changes
            WHERE revision = (SELECT max(revision) FROM offline_catalog_changes)
            ORDER BY kind, entity_id LIMIT 1
        )
    """)


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.drop_column("offline_catalog_changes", "checkpoint")
