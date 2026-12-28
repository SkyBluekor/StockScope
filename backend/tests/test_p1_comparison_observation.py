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
        if cursor.weekday()<5 and cursor != date(2026,12,25): days.append(cursor)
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


def test_p3_cohort_uses_only_current_matching_saved_revisions(tmp_path):
    from app.prospective.cohort_observation import summarize_comparison
    sim, market, days, ledger = _sources(tmp_path)
    kw = {"capture_id":"cap","today":days[-1]+timedelta(days=2)}
    early = evaluate_comparison_capture(sim,market,as_of=days[4].isoformat(),**kw)
    report = summarize_comparison(early)
    assert report["status"]=="AVAILABLE",report
    assert report["horizons"]["5d"]["all"]["pending"]==ledger["sampled_count"]
    assert report["horizons"]["5d"]["all"]["mean_market_excess_pp"] is None
    obs = evaluate_comparison_capture(sim,market,as_of=days[-1].isoformat(),**kw)
    unsaved = summarize_comparison(obs)
    assert unsaved["horizons"]["5d"]["all"]["eligible"]==0
    assert unsaved["horizons"]["5d"]["all"]["states"]=={"OBSERVED_UNSAVED":ledger["sampled_count"]}
    assert persist_comparison_capture(sim,obs)["status"]=="SAVED"
    before=sim.read_bytes(),market.read_bytes()
    saved=evaluate_comparison_capture(sim,market,as_of=days[-1].isoformat(),**kw)
    result=summarize_comparison(saved)
    assert result["status"]=="AVAILABLE",result
    five=result["horizons"]["5d"]
    assert five["all"]["eligible"]==ledger["sampled_count"]
    assert five["all"]["mean_raw_close_pct"]==5
    assert five["all"]["weighted_complete_case_excess_pp"]==3
    from app.prospective.diagnosis import build_diagnosis
    diagnosis=build_diagnosis(run_id="r",comparisons={"status":"CAPTURE_REFERENCES_FROZEN",
        "reports":[{"capture_id":"cap","report":result}]},units=[])
    assert diagnosis["status"]=="DESCRIPTIVE_CASES_AVAILABLE"
    assert sum(g["eligible"] for g in diagnosis["groups"] if g["horizon"]=="5d")==ledger["sampled_count"]
    assert diagnosis["learning_eligible"] is False
    assert all(g["hypothesis"]["causal_status"]=="UNTESTED" for g in diagnosis["groups"])
    assert five["all"]["weighted_coverage"]==1
    assert five["all"]["full_population_estimate_available"]
    assert len(five["cases"])==ledger["sampled_count"]
    assert result["learning_eligible"] is False and result["stored_report"] is False
    assert summarize_comparison(saved)["report_hash"]==result["report_hash"]
    assert (sim.read_bytes(),market.read_bytes())==before
    # An edited market price changes the currently computed evidence, not the
    # prior saved observation; keep the changed record out until S22 refreshes.
    ticker=saved["members"][0]["ticker"]
    dd=days[5].strftime("%Y%m%d")
    with sqlite3.connect(market) as c:
        c.execute("UPDATE stock_daily SET row_json=? WHERE bas_dd=? AND stock_code=?",
                  (json.dumps({"date":dd,"code":ticker,"close":110}),dd,ticker))
    corrected=summarize_comparison(evaluate_comparison_capture(sim,market,as_of=days[-1].isoformat(),**kw))
    metrics=corrected["horizons"]["5d"]["all"]
    assert metrics["eligible"]==ledger["sampled_count"]-1
    assert metrics["states"]["REVISION_CHANGED_OR_UNSAVED"]==1
    assert metrics["full_population_estimate_available"] is False
    assert 0<=metrics["weighted_coverage"]<1
    assert corrected["report_hash"]!=result["report_hash"]


def test_p3_rejects_invalid_sampling_and_separates_missing_path():
    from app.prospective.cohort_observation import summarize_comparison
    import copy
    window={"status":"OBSERVED","saved_revision_id":1,"latest_saved_revision_id":1,
            "evidence_hash":"a"*64,"signal_close_change_pct":5,"market_close_change_pct":2,
            "excess_close_change_pp":3,"missing_intermediate_stock_bars":0}
    rows=[]
    for ticker,role,reason,num,den in [
        ("000001","RETURNED_TOP","TOP_RESULT",1,1),
        ("000002","QUICK_LIMIT_UNEVALUATED","QUICK_POOL_LIMIT",1,9),
    ]:
        rows.append({"market":"KOSPI","ticker":ticker,"role":role,"reason":reason,
                     "member_hash":"b"*64,"inclusion_num":num,"inclusion_den":den,
                     "windows":{h:copy.deepcopy(window) for h in ("5d","10d","20d")}})
    rows[1]["windows"]["5d"].update(signal_close_change_pct=-1,market_close_change_pct=2,excess_close_change_pp=-3)
    source={"status":"AVAILABLE","capture_id":"c","ledger_hash":"h","as_of_eod":"2026-12-10",
            "summary":{"signal_date":"2026-12-01","population_count":10,"sampled_count":2,
                       "role_counts":{"RETURNED_TOP":1,"QUICK_LIMIT_UNEVALUATED":9},
                       "strata":[{"market":"KOSPI","role":"RETURNED_TOP","reason":"TOP_RESULT","N":1,"b":1,"n":0},
                                 {"market":"KOSPI","role":"QUICK_LIMIT_UNEVALUATED","reason":"QUICK_POOL_LIMIT","N":9,"b":0,"n":1}]},
            "members":rows}
    result=summarize_comparison(source)
    assert result["status"]=="AVAILABLE",result
    five=result["horizons"]["5d"]
    assert five["all"]["mean_market_excess_pp"]==0
    assert five["all"]["weighted_complete_case_excess_pp"]==-2.4
    missed=next(c for c in five["cases"] if c["ticker"]=="000002")
    assert missed["classification"]=="UNEVALUATED_BELOW_MARKET"
    assert missed["causal_status"]=="UNTESTED"
    rows[1]["windows"]["5d"]["missing_intermediate_stock_bars"]=1
    incomplete=summarize_comparison(source)["horizons"]["5d"]["all"]
    assert incomplete["states"]["INTERMEDIATE_BAR_MISSING"]==1
    assert incomplete["weighted_coverage"]==0.1
    rows[1]["inclusion_den"]=8
    assert summarize_comparison(source)["status"]=="COHORT_EVIDENCE_INVALID"
