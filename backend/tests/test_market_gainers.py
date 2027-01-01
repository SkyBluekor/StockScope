from datetime import date
from pathlib import Path
import json
import sqlite3
from contextlib import closing

from app.market.gainers import gainers


def test_gainers_use_common_stored_dates_and_exclude_late_scans(tmp_path: Path):
    db = tmp_path / "test.db"
    sim = tmp_path / "sim.db"
    with closing(sqlite3.connect(db)) as c:
        c.executescript("""
            CREATE TABLE day_status(market,bas_dd,kind,status);
            CREATE TABLE main_index_daily(market,bas_dd,row_json);
            CREATE TABLE stock_daily(market,bas_dd,stock_code,row_json);
        """)
        for market in ("KOSPI","KOSDAQ"):
            for day in range(1,8 if market=="KOSPI" else 7):
                key=f"2026110{day}"
                for kind in ["stock","index"]:
                    c.execute("INSERT INTO day_status VALUES(?,?,?,'data')",(market,key,kind))
                c.execute("INSERT INTO main_index_daily VALUES(?,?,?)",(market,key,'{"change_rate":1}'))
                for code,rate in [("000001",12),("000002",7),("000003",-2),("000004",25)]:
                    item=dict(close=110, open=100, change_rate=rate, volume=0 if code=="000004" else 300 if day==6 else 100)
                    c.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,key,code,json.dumps(item)))
        c.commit()
    with closing(sqlite3.connect(sim)) as c:
        c.executescript("""
            CREATE TABLE prospective_capture_run(id,returned_candidate_count,status,canonical_capture_id,market_scope,actual_data_date,completed_at);
            CREATE TABLE prospective_recommendation_sample(capture_run_id,market,ticker,signal_date);
            INSERT INTO prospective_capture_run VALUES('a',1,'COMPLETE',NULL,'KOSPI','2026-11-05','2026-11-05T08:00:00Z'),
               ('b',1,'COMPLETE',NULL,'ALL','2026-11-05','2026-11-05T16:00:00Z');
            INSERT INTO prospective_recommendation_sample VALUES('a','KOSPI','000001','2026-11-05'),('b','KOSPI','000002','2026-11-05');
        """)
    report=gainers(db,sim,date(2026,11,7),"ALL")
    assert report["date"]=="2026-11-06" and report["previous"]=="2026-11-05"
    assert [r["rate"] for r in report["rows"]]==[12,12,7,7]
    assert [r["candidate"] for r in report["rows"]]==[None,True,None,False]
    assert report["rows"][0]["volume_ratio"]==3 and report["rows"][0]["excess"]==11
    assert report["rows"][0]["intraday"]==10
    assert gainers(db,sim,date(2026,11,5),"ALL")["rows"][0]["volume_ratio"] is None
    assert gainers(db,sim,date(2026,11,7),"KOSPI")["date"]=="2026-11-07"
    assert gainers(db,sim,date(2026,10,1),"ALL")["status"]=="EMPTY"


def test_only_preexisting_entry_actions_and_prior_strength_count(tmp_path):
    db, sim = tmp_path/"m.db", tmp_path/"s.db"
    with closing(sqlite3.connect(db)) as c:
        c.executescript("""
            CREATE TABLE day_status(market,bas_dd,kind,status);
            CREATE TABLE main_index_daily(market,bas_dd,row_json);
            CREATE TABLE stock_daily(market,bas_dd,stock_code,row_json);
        """)
        for day, rates in [("20261102", [4,-2,3,0]), ("20261103", [-2,0,10,1])]:
            for kind in ("index","stock"):
                c.execute("INSERT INTO day_status VALUES('KOSPI',?,?,'data')",(day,kind))
            c.execute("INSERT INTO main_index_daily VALUES('KOSPI',?,'{\"change_rate\":1}')",(day,))
            for code,rate in enumerate(rates,1):
                c.execute("INSERT INTO stock_daily VALUES('KOSPI',?,?,?)",
                          (day,f"{code:06}",json.dumps(dict(close=100,open=90,volume=10,change_rate=rate))))
        c.commit()
    with closing(sqlite3.connect(sim)) as c:
        c.executescript("""
            CREATE TABLE prospective_capture_run(id,returned_candidate_count,status,canonical_capture_id,market_scope,actual_data_date,completed_at);
            CREATE TABLE prospective_recommendation_sample(capture_run_id,market,ticker,signal_date,action);
            INSERT INTO prospective_capture_run VALUES('a',3,'COMPLETE',NULL,'KOSPI','2026-11-02','2026-11-02T16:00:00+09:00');
            INSERT INTO prospective_recommendation_sample VALUES
              ('a','KOSPI','000001','20261102','ENTRY_CANDIDATE'),
              ('a','KOSPI','000002','20261102','ENTRY_CANDIDATE'),
              ('a','KOSPI','000004','20261102','WAIT');
        """)
    r = gainers(db,sim,date(2026,11,3),"KOSPI")["reviews"][0]
    assert r["available"] and r["days"] == 1
    assert r["measured"] == r["base"] == {"up":0,"n":2,"mean":-1}
    assert r["strong"] == {"up":0,"n":1,"mean":-2}
    assert r["intraday"]["up"] == 2 and r["benchmark"] == 50
    assert r["missed"] == r["strong_missed"] == 1
