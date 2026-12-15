import sqlite3
from app.prospective.paper_history import PaperHistory,history_path


def fixture():
    inputs={"initial_capital_won":1000,"position_limit":1,"holding_days":20,"round_trip_cost_pct":0.3,"window_days":30}
    report={"contract":"STOCKSCOPE_SAVED_PORTFOLIO_V1","status":"READY","read_only":True,"performance_conclusion_allowed":False,
        "assumptions":{**inputs,"reference_date":"2026-09-15","cutoff":"2026-09-14"},
        "summary":{"final_equity_won":1000,"net_pnl_won":0,"net_return_pct":0,"available_cash_won":1000,"unsettled_won":0,"open_mark_won":0},
        "trades":[],"equity_curve":[{"date":"2026-09-14","equity_won":1000}],
        "source_evidence":{"capture_replay_hash":"a"*64,"session_dates_hash":"b"*64}}
    return inputs,report


def test_read_never_creates_and_archive_deduplicates(tmp_path):
    sim=tmp_path/"simulation.db";market=tmp_path/"market.db"
    sim.write_bytes(b"source");market.write_bytes(b"market")
    path=history_path(sim,market)
    assert path!=history_path(sim,tmp_path/"other.db")
    store=PaperHistory(path)
    assert store.list()["items"]==[]
    assert store.get("a"*64)["status"]=="NOT_FOUND"
    assert not path.exists()
    inputs,report=fixture()
    first=store.save(inputs,report)
    assert first["status"]=="SAVED"
    duplicate=store.save(inputs,report)
    assert duplicate["status"]=="EXISTS"
    assert duplicate["id"]==first["id"]
    restored=PaperHistory(path).get(first["id"])
    assert restored["item"]["report"]==report
    assert sim.read_bytes()==b"source" and market.read_bytes()==b"market"


def test_revision_pagination_and_corruption(tmp_path):
    store=PaperHistory(tmp_path/"history.sqlite3")
    inputs,report=fixture()
    first=store.save(inputs,report)
    report["source_evidence"]["capture_replay_hash"]="c"*64
    second=store.save(inputs,report)
    assert second["id"]!=first["id"]
    page=store.list(limit=1)
    assert page["items"][0]["id"]==second["id"]
    assert store.list(limit=1,before=page["next_before"])["items"][0]["id"]==first["id"]
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE paper_history SET payload='{}' WHERE id=?",(second["id"],))
    assert store.get(second["id"])["status"]=="ARCHIVE_INTEGRITY"
    assert store.get(first["id"])["status"]=="READY"


def test_reject_incomplete_or_unreconciled(tmp_path):
    store=PaperHistory(tmp_path/"history.sqlite3")
    inputs,report=fixture()
    report["status"]="INSUFFICIENT_EVIDENCE"
    assert store.save(inputs,report)["status"]=="NOT_SAVED"
    report["status"]="READY"
    report["summary"]["final_equity_won"]=2000
    assert store.save(inputs,report)["status"]=="NOT_SAVED"
    assert not store.path.exists()
