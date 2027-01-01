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


def fixed_fixture():
    inputs,report=fixture()
    inputs["fixed_start"]="2026-09-14"
    report["assumptions"].update(fixed_start="2026-09-14",span_days=2,account_basis="FIXED_START_REPLAY_NOT_IMMUTABLE_LEDGER")
    return inputs,report


def test_fixed_checkpoint_protects_past_and_allows_new_day(tmp_path):
    from copy import deepcopy
    from contextlib import closing
    from app.prospective.paper_history import verify_checkpoint_chain
    store=PaperHistory(tmp_path/"history.sqlite3")
    inputs,report=fixed_fixture()
    first=store.save(inputs,report)
    assert first["status"]=="SAVED"
    assert first["account_checkpoint"]
    later=deepcopy(report)
    later["assumptions"].update(reference_date="2026-09-16",cutoff="2026-09-15",span_days=3)
    later["equity_curve"].append({"date":"2026-09-15","equity_won":1000})
    assert store.save(inputs,later)["status"]=="SAVED"
    changed=deepcopy(later)
    changed["equity_curve"][0]["equity_won"]=999
    assert store.save(inputs,changed)["reason"]=="ACCOUNT_HISTORY_CHANGED"
    assert store.save(inputs,report)["reason"]=="ACCOUNT_DATE_REGRESSION"
    assert len(store.list()["items"])==2
    with closing(store._read()) as conn:
        assert verify_checkpoint_chain(conn)==2


def test_checkpoint_open_to_closed_and_late_new_signal():
    from copy import deepcopy
    from app.prospective.paper_history import checkpoint_conflict
    _,before=fixed_fixture()
    trade={"capture_id":"a","sample_index":0,"market":"KOSPI","ticker":"005930","signal_date":"2026-09-13",
           "state":"OPEN","entry_date":"2026-09-14","entry_price":100,"shares":5,"principal_won":500,"cost_won":1.5,"net_pnl_won":-1.5}
    before["trades"]=[trade]
    after=deepcopy(before)
    after["assumptions"]["cutoff"]="2026-09-15"
    after["equity_curve"].append({"date":"2026-09-15","equity_won":1010})
    after["trades"][0].update(state="CLOSED",exit_date="2026-09-15",net_pnl_won=10)
    assert checkpoint_conflict(before,after) is None
    after["trades"][0]["shares"]=4
    assert checkpoint_conflict(before,after)=="ACCOUNT_HISTORY_CHANGED"
    after["trades"][0]["shares"]=5
    after["trades"].append({**trade,"capture_id":"late"})
    assert checkpoint_conflict(before,after)=="ACCOUNT_HISTORY_CHANGED"
