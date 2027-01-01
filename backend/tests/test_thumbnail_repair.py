import sqlite3
from contextlib import closing

import pytest

from app.storage.thumbnail_repair import repair_thumbnail_entries


def test_orphan_repair_is_bounded_backed_up_and_repeatable(tmp_path):
    path, backup = tmp_path / "catalog.db", tmp_path / "before.db"
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE thumbnail_sets(id INTEGER PRIMARY KEY);
            CREATE TABLE thumbnail_entries(thumbnail_set_id INTEGER
                REFERENCES thumbnail_sets(id) ON DELETE CASCADE);
            INSERT INTO thumbnail_sets VALUES(1);
            INSERT INTO thumbnail_entries VALUES(1),(2),(3);
        """)
        with pytest.raises(ValueError):
            repair_thumbnail_entries(path, backup, 1)
        assert not backup.exists()
        assert repair_thumbnail_entries(path, backup, 2) == 2
        assert repair_thumbnail_entries(path, backup, 2) == 0
        assert db.execute("SELECT * FROM thumbnail_entries").fetchall() == [(1,)]
        with closing(sqlite3.connect(backup)) as copy:
            assert copy.execute("SELECT COUNT(*) FROM thumbnail_entries").fetchone() == (3,)
        db.executescript("INSERT INTO thumbnail_entries VALUES(4);")
        with pytest.raises(FileExistsError):
            repair_thumbnail_entries(path, backup, 1)
        assert db.execute("SELECT COUNT(*) FROM thumbnail_entries").fetchone() == (2,)
