import sqlite3
import pytest
from app.prospective.paper_history import PaperHistory
from tools.data.paper_history_backup import copy_verified,verify
from test_paper_history import fixture


def test_backup_restore_without_overwrite(tmp_path):
    src=tmp_path/"archive.sqlite3"
    inputs,report=fixture()
    ident=PaperHistory(src).save(inputs,report)["id"]
    backup=tmp_path/"backup.sqlite3";restored=tmp_path/"restored.sqlite3"
    assert copy_verified(src,backup)==1
    assert copy_verified(backup,restored)==1
    assert PaperHistory(restored).get(ident)["item"]["report"]==report
    with pytest.raises(ValueError):copy_verified(backup,restored)
    assert verify(restored)==1


def test_corrupt_archive_not_published(tmp_path):
    src=tmp_path/"archive.sqlite3"
    inputs,report=fixture()
    PaperHistory(src).save(inputs,report)
    with sqlite3.connect(src) as conn:
        conn.execute("UPDATE paper_history SET payload='{}'")
    target=tmp_path/"backup.sqlite3"
    with pytest.raises(ValueError):copy_verified(src,target)
    assert not target.exists()
