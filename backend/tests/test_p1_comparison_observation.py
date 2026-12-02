from __future__ import annotations

from datetime import date,timedelta
import json
import sqlite3

from app.prospective.comparison_observation import (
    evaluate_comparison_capture, persist_comparison_capture, refresh_comparison_batch, TABLE,
)
from app.prospective.decision_ledger import (
    build_decision_ledger, migrate_decision_ledger, persist_decision_ledger,
)
from pathlib import Path
import runpy

_helpers = runpy.run_path(str(Path(__file__).with_name("test_p1_decision_ledger.py")), run_name="p1_ledger_helpers")
_fixture, _db = _helpers["_fixture"], _helpers["_db"]
from app.prospective.models import canonical_json, digest_json


def _sources(tmp_path):
    sim=_db(tmp_path/"sim.db")
    with sqlite3.connect(sim) as c:
        c.execute("ALTER TABLE prospective_capture_run ADD COLUMN completed_at TEXT")
        c.execute("UPDATE prospective_capture_run SET completed_at='2026-12-02T00:00:00Z'")
        c.execute("ALTER TABLE prospective_recommendation_sample ADD COLUMN signal_date TEXT")
        c.execute("ALTER TABLE prospective_recommendation_sample ADD COLUMN snapshot_json TEXT")
        c.execute("ALTER TABLE prospective_recommendation_sample ADD COLUMN snapshot_hash TEXT")
        body={"current_price":100}
        c.execute("UPDATE prospective_recommendation_sample SET signal_date='2026-12-01',snapshot_json=?,snapshot_hash=?",
                  (canonical_json(body),digest_json(body)))
    args=_fixture()
    ledger=build_decision_ledger(**args)
    migrate_decision_ledger(sim)
    assert persist_decision_ledger(db_path=sim,capture={"status":"COMPLETE","capture_id":"cap"},
        source_job_id="job",ledger=ledger,result=args["result"])["status"]=="STORED"
    market=tmp_path/"market.db"
    signal=date(2026,12,1)
    days=[]
    cursor=signal
    while len(days)<21:
        if cursor.weekday()<5: days.append(cursor)
        cursor+=timedelta(days=1)
    with sqlite3.connect(market) as c:
        c.executescript("""
            CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT);
            CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT);
            CREATE TABLE stock_daily(market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT);
        """)
        for i,day in enumerate(days):
            dd=day.strftime("%Y%m%d")
            c.executemany("INSERT INTO day_status VALUES('KOSPI',?,?, 'data')",[(dd,"stock"),(dd,"index")])
            c.execute("INSERT INTO main_index_daily VALUES('KOSPI',?,?)",
                      (dd,json.dumps({"date":dd,"name":"코스피","close":1000+i*4},ensure_ascii=False)))
            for m in ledger["members"]:
                if m["sampled"]:
                    ticker=m["ticker"]
                    c.execute("INSERT INTO stock_daily VALUES('KOSPI',?,?,?)",
                              (dd,ticker,json.dumps({"date":dd,"code":ticker,"close":100+i})))
    return sim,market,days,ledger


def test_observation_maturity_read_only_and_revision(tmp_path):
    sim,market,days,ledger=_sources(tmp_path)
    today=days[-1]+timedelta(days=2)
    before=sim.read_bytes(),market.read_bytes()
    early=evaluate_comparison_capture(sim,market,capture_id="cap",as_of=days[4].isoformat(),today=today)
    assert early["status"]=="AVAILABLE"
    assert all(w["status"]=="AWAITING_FUTURE_DAYS" for m in early["members"] for w in m["windows"].values())
    obs=evaluate_comparison_capture(sim,market,capture_id="cap",as_of=days[-1].isoformat(),today=today)
    assert obs["status"]=="AVAILABLE"
    assert len(obs["members"])==ledger["sampled_count"]
    assert (sim.read_bytes(),market.read_bytes())==before
    for m in obs["members"]:
        five=m["windows"]["5d"]
        assert (five["signal_close_change_pct"],five["market_close_change_pct"],five["excess_close_change_pp"])==(5,2,3)
    saved=persist_comparison_capture(sim,obs)
    assert saved["simulation_db_writes"]==ledger["sampled_count"]*3
    assert persist_comparison_capture(sim,obs)["status"]=="UNCHANGED"
    member=obs["members"][0]
    with sqlite3.connect(market) as c:
        dd=days[5].strftime("%Y%m%d")
        c.execute("UPDATE stock_daily SET row_json=? WHERE market='KOSPI' AND stock_code=? AND bas_dd=?",
                  (json.dumps({"date":dd,"code":member["ticker"],"close":110}),member["ticker"],dd))
    corrected=evaluate_comparison_capture(sim,market,capture_id="dup",as_of=days[-1].isoformat(),today=today)
    row=next(m for m in corrected["members"] if m["ticker"]==member["ticker"])
    assert row["windows"]["5d"]["signal_close_change_pct"]==10
    assert row["windows"]["5d"]["saved_revision_id"] is None
    assert row["windows"]["5d"]["latest_saved_revision_id"] is not None
    assert persist_comparison_capture(sim,corrected)["revised_observations"]==3
    with sqlite3.connect(sim) as c:
        assert c.execute(f"SELECT COUNT(*) FROM {TABLE} WHERE previous_revision_id IS NOT NULL").fetchone()[0]==3


def test_gap_is_not_skipped(tmp_path):
    sim,market,days,ledger=_sources(tmp_path)
    with sqlite3.connect(market) as c:
        c.execute("DELETE FROM day_status WHERE bas_dd=?",(days[2].strftime("%Y%m%d"),))
    obs=evaluate_comparison_capture(sim,market,capture_id="cap",as_of=days[-1].isoformat(),today=days[-1]+timedelta(days=1))
    assert obs["status"]=="AVAILABLE"
    assert obs["counts"]=={"UNVERIFIED_CALENDAR_OR_DATA_GAP":ledger["sampled_count"]*3}
    assert persist_comparison_capture(sim,obs)["status"]=="NO_MATURE_OBSERVATIONS"
    with sqlite3.connect(sim) as c:
        assert not c.execute("SELECT 1 FROM sqlite_master WHERE name=?",(TABLE,)).fetchone()


def test_paged_and_recent_batch(tmp_path):
    sim,market,days,ledger=_sources(tmp_path)
    kw={"as_of":days[-1].isoformat(),"today":days[-1]+timedelta(days=1)}
    before=sim.read_bytes()
    plan=refresh_comparison_batch(sim,market,limit_captures=1,**kw)
    assert plan["counts"]=={"AVAILABLE":1}
    assert plan["simulation_db_writes"]==0 and sim.read_bytes()==before
    assert refresh_comparison_batch(sim,market,recent=True,apply=True,**kw)["simulation_db_writes"]==ledger["sampled_count"]*3
    assert refresh_comparison_batch(sim,market,recent=True,apply=True,**kw)["simulation_db_writes"]==0


def test_paged_refresh_reports_remaining_cursor_and_partial_failure(monkeypatch,tmp_path):
    from tools.data import prospective_incremental_s22 as cli
    def base(*a,**kw):
        return {"next_cursor":"next" if kw["after"] is None else None,
                "counts":{"new_observation":1},"simulation_db_writes":1}
    def comparison(*a,**kw):
        return {"status":"COMPLETE_PAGE","next_cursor":"next" if kw["after"] is None else None,
                "counts":{"AVAILABLE":1,"WRITE_SAVED":1},"simulation_db_writes":2}
    monkeypatch.setattr(cli,"apply_batch",base)
    monkeypatch.setattr(cli,"refresh_comparison_batch",comparison)
    p=tmp_path/"unused.db"
    first=cli.refresh_observation_pages(p,p,max_pages=1,apply=True)
    assert first["status"]=="MORE_PAGES" and first["next_cursor"]=="next"
    all_pages=cli.refresh_observation_pages(p,p,max_pages=2,apply=True)
    assert all_pages["status"]=="COMPLETE"
    assert all_pages["s22_writes"]==2 and all_pages["comparison_writes"]==4
    monkeypatch.setattr(cli,"refresh_comparison_batch",
                        lambda *a,**kw:{"status":"COMPARISON_MIGRATION_REQUIRED"})
    error=cli.refresh_observation_pages(p,p,max_pages=2,apply=True)
    assert error["status"]=="COMPARISON_PAGE_INCOMPLETE"
    assert error["s22_writes"]==1
