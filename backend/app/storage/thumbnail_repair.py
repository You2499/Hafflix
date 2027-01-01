"""Repair historical dangling entries without retiring a version or removing media."""

from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path

ORPHAN = """NOT EXISTS (
    SELECT 1 FROM thumbnail_sets AS s WHERE s.id = thumbnail_entries.thumbnail_set_id
)"""


def repair_thumbnail_entries(database: Path, backup: Path, expected: int) -> int:
    uri = database.resolve().as_uri()
    with closing(sqlite3.connect(uri + "?mode=rw", uri=True, timeout=5)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE")
        count = db.execute(f"SELECT COUNT(*) FROM thumbnail_entries WHERE {ORPHAN}").fetchone()[0]
        if not count:
            return 0
        if count != expected:
            raise ValueError(f"Expected {expected} dangling entries, found {count}")
        # Keep the write reservation throughout the snapshot and deletion. The
        # second connection includes committed WAL pages in the SQLite backup.
        backup.touch(mode=0o600, exist_ok=False)
        with (
            closing(sqlite3.connect(uri + "?mode=ro", uri=True)) as source,
            closing(sqlite3.connect(backup)) as snapshot,
        ):
            source.backup(snapshot)
            if snapshot.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Backup failed integrity check")
            saved = snapshot.execute(f"SELECT COUNT(*) FROM thumbnail_entries WHERE {ORPHAN}")
            if saved.fetchone()[0] != count:
                raise ValueError("Backup does not match the expected entries")
        removed = db.execute(f"DELETE FROM thumbnail_entries WHERE {ORPHAN}").rowcount
        if removed != count or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Unexpected deletion count or remaining foreign key violations")
        return removed
