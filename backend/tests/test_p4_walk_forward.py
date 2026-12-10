from datetime import date, timedelta
from copy import deepcopy
import json
import sqlite3

import pytest

from app.market.session_calendar_s21 import closure_evidence
from app.simulation.research_walk_forward import _calendar, development_folds, plan_walk_forward
from app.prospective.models import digest_json


def sessions(start,end):
    return [start+timedelta(days=i) for i in range((end-start).days+1)
            if not closure_evidence(start+timedelta(days=i))]


def source(tmp_path):
    db=tmp_path/"market.db"
    ds,de=date(2026,5,1),date(2026,11,30)
    hs,he=date(2026,12,4),date(2027,3,31)
    with sqlite3.connect(db) as conn:
        conn.executescript("""
          CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT,
            PRIMARY KEY(market,bas_dd,kind));
          CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT,
            PRIMARY KEY(market,bas_dd));
          CREATE TABLE stock_daily(market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT,
            PRIMARY KEY(market,bas_dd,stock_code));
        """)
        for day in sessions(ds,de)+sessions(hs,he):
            raw=day.strftime("%Y%m%d")
            for market,name in (("KOSPI","코스피"),("KOSDAQ","코스닥")):
                conn.executemany("INSERT INTO day_status VALUES(?,?,?,?)",
                                 [(market,raw,kind,"data") for kind in ("stock","index")])
                conn.execute("INSERT INTO main_index_daily VALUES(?,?,?)",
                             (market,raw,json.dumps({"date":raw,"name":name,"close":"100"})))
                conn.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,raw,"005930","{}"))
    base={"policy_id":"base","policy_hash":"hash","policy_hash_valid":True,
          "scanner_baseline":{"baseline_id":"s"},"operating_strategies":[{"strategy_key":"a"}]}
    manifest={"id":"study","manifest_hash":"manifest","registered_kst_date":"2026-12-03",
              "baseline":deepcopy(base),"criteria":{
                "development_start":ds.isoformat(),"development_end":de.isoformat(),
                "holdout_start":hs.isoformat(),"holdout_end":he.isoformat(),
                "walk_forward_folds":3,"purge_trading_days":20,"max_label_horizon_days":20,
                "minimum_signal_days":20}}
    return db,manifest,base


def test_purge_and_test_labels_do_not_cross_boundaries():
    days=sessions(date(2026,5,1),date(2026,11,30))
    folds=development_folds(days,3,20,20)
    assert len(folds)==3
    all_test=[]
    for f in folds:
        assert f["status"]=="CALENDAR_SPLIT_READY"
        assert len(f["purged_before_test"])==20
        assert len(f["test"]["excluded_tail_dates"])==20
        assert all(s["last_label_date"]<f["test"]["start"] for s in f["train"]["signals"])
        assert all(s["last_label_date"]<=f["test"]["end"] for s in f["test"]["signals"])
        for s in f["train"]["signals"]+f["test"]["signals"]:
            assert days.index(date.fromisoformat(s["last_label_date"]))-days.index(date.fromisoformat(s["signal_date"]))==20
        all_test.extend(s["signal_date"] for s in f["test"]["signals"])
    assert len(all_test)==len(set(all_test))
    assert all_test==sorted(all_test)


def test_holdout_not_read_even_when_future_rows_exist(tmp_path):
    db,m,b=source(tmp_path)
    before=db.read_bytes()
    result=plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))
    assert result["development_status"]=="CALENDAR_SPLIT_READY"
    assert result["holdout"]["status"]=="AWAITING_FUTURE_PERIOD"
    assert result["holdout"]["calendar"] is None and result["holdout"]["window"] is None
    assert result["status"]=="INSUFFICIENT_EVIDENCE"
    assert result["actual_eligible_signal_days"] is None
    assert result["performance"] is None and not result["production_change_allowed"]
    assert result["plan_hash"]==digest_json({k:v for k,v in result.items() if k!="plan_hash"})
    assert db.read_bytes()==before
    # Corrupt a future index row; it must not affect the pre-holdout plan.
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE main_index_daily SET row_json='broken' WHERE bas_dd='20261204'")
    assert plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))==result


def test_missing_market_session_blocks_split(tmp_path):
    db,m,b=source(tmp_path)
    with sqlite3.connect(db) as conn:
        conn.execute("DELETE FROM day_status WHERE market='KOSDAQ' AND bas_dd='20261130' AND kind='stock'")
    result=plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))
    assert result["development_status"]=="CALENDAR_UNRESOLVED"
    assert result["development_calendar"]["unresolved"]["KOSDAQ"]==["2026-11-30"]
    assert result["folds"]==[]


def test_complete_holdout_calendar_is_not_performance_evidence(tmp_path):
    db,m,b=source(tmp_path)
    result=plan_walk_forward(m,db,current_baseline=b,today=date(2027,4,1))
    assert result["status"]=="CALENDAR_PLAN_READY_EVIDENCE_REQUIRED"
    assert result["holdout"]["status"]=="CALENDAR_SPLIT_READY"
    assert result["holdout"]["window"]["signals"][-1]["last_label_date"]<="2027-03-31"
    assert result["comparison_status"]=="NOT_RUN"
    assert result["learning_eligible"] is False
    assert result["performance"] is None


def test_baseline_change_blocks_even_missing_database(tmp_path):
    db,m,b=source(tmp_path)
    b["policy_hash"]="changed"
    result=plan_walk_forward(m,tmp_path/"absent.db",current_baseline=b,today=date(2026,12,3))
    assert result["status"]=="BASELINE_CHANGED"
    assert result["folds"]==[]


def test_verified_closure_empty_markers_do_not_block_but_actual_rows_do(tmp_path):
    db,m,b=source(tmp_path)
    with sqlite3.connect(db) as conn:
        for market in ("KOSPI","KOSDAQ"):
            for kind in ("stock","index"):
                conn.execute("INSERT INTO day_status VALUES(?,?,?,?)",
                             (market,"20261009",kind,"empty"))
    before=db.read_bytes()
    result=plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))
    assert result["development_status"]=="CALENDAR_SPLIT_READY"
    assert result["development_calendar"]["conflicts"]==[]
    assert db.read_bytes()==before
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",
                     ("KOSPI","20261009","005930","{}"))
    blocked=plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))
    assert blocked["development_status"]=="CALENDAR_UNRESOLVED"
    assert blocked["development_calendar"]["conflicts"]==["KOSPI"]
    assert blocked["folds"]==[]


def test_empty_marker_on_unverified_weekday_does_not_prove_closure(tmp_path):
    db,m,b=source(tmp_path)
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE day_status SET status='empty' WHERE bas_dd='20261130'")
        conn.execute("DELETE FROM main_index_daily WHERE bas_dd='20261130'")
        conn.execute("DELETE FROM stock_daily WHERE bas_dd='20261130'")
    result=plan_walk_forward(m,db,current_baseline=b,today=date(2026,12,3))
    assert result["development_status"]=="CALENDAR_UNRESOLVED"
    assert result["development_calendar"]["unresolved"]=={
        "KOSPI":["2026-11-30"],"KOSDAQ":["2026-11-30"]}


def test_reported_calendar_span_confirms_only_with_complete_sessions_and_no_conflicts(tmp_path):
    db=tmp_path/"reported-window.db"
    start,end=date(2025,12,11),date(2026,12,4)
    closed={
        "20251225","20251231","20260101","20260216","20260217","20260218",
        "20260302","20260501","20260505","20260525","20260603","20260717",
        "20260817","20260924","20260925","20261005","20261009",
    }
    with sqlite3.connect(db) as conn:
        conn.executescript("""
          CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT);
          CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT);
          CREATE TABLE stock_daily(market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT);
        """)
        day=start
        while day<=end:
            raw=day.strftime("%Y%m%d")
            for market,name in (("KOSPI","코스피"),("KOSDAQ","코스닥")):
                if raw in closed:
                    conn.executemany("INSERT INTO day_status VALUES(?,?,?,?)",
                                     [(market,raw,k,"empty") for k in ("stock","index")])
                elif day.weekday()<5:
                    conn.executemany("INSERT INTO day_status VALUES(?,?,?,?)",
                                     [(market,raw,k,"data") for k in ("stock","index")])
                    conn.execute("INSERT INTO main_index_daily VALUES(?,?,?)",
                                 (market,raw,json.dumps({"date":raw,"name":name,"close":"100"})))
                    conn.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,raw,"005930","{}"))
            day+=timedelta(days=1)
        result=_calendar(conn,start,end)
        assert result["status"]=="CONFIRMED"
        assert len(result["days"])==240
        assert result["unresolved"]=={"KOSPI":[],"KOSDAQ":[]}
        conn.execute("DELETE FROM stock_daily WHERE market='KOSDAQ' AND bas_dd='20260716'")
        assert _calendar(conn,start,end)["unresolved"]["KOSDAQ"]==["2026-07-16"]
        conn.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",("KOSPI","20260717","005930","{}"))
        assert _calendar(conn,start,end)["conflicts"]==["KOSPI"]
