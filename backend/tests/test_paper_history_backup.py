import sqlite3
import pytest
from app.prospective.paper_history import PaperHistory
from tools.data.paper_history_backup import copy_verified,verify
def fixture():
    inputs={"initial_capital_won":1000,"position_limit":1,"holding_days":20,"round_trip_cost_pct":0.3,"window_days":30}
    report={"contract":"STOCKSCOPE_SAVED_PORTFOLIO_V1","status":"READY","read_only":True,"performance_conclusion_allowed":False,
        "assumptions":{**inputs,"reference_date":"2026-09-15","cutoff":"2026-09-14"},
        "summary":{"final_equity_won":1000,"net_pnl_won":0,"net_return_pct":0,"available_cash_won":1000,"unsettled_won":0,"open_mark_won":0},
        "trades":[],"equity_curve":[{"date":"2026-09-14","equity_won":1000}],
        "source_evidence":{"capture_replay_hash":"a"*64,"session_dates_hash":"b"*64}}
    return inputs,report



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
