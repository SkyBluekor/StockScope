from copy import deepcopy
from datetime import date,timedelta
import json
import sqlite3

import pytest

from app.market.session_calendar_s21 import closure_evidence
from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchError
from app.simulation.research_pair import VERSION as PAIR_VERSION
from app.simulation.research_performance import (
    cost_contract,observe_pair,summarize,batch_report,merge_pages,
)
from tools.data.research_batch_p4 import write_new_report


def hashed(body,key):
    return {**body,key:digest_json(body)}


def fixture(tmp_path):
    db=tmp_path/"market.db"
    days=[]
    d=date(2026,11,2)
    while len(days)<22:
        if not closure_evidence(d):
            days.append(d)
        d+=timedelta(days=1)
    with sqlite3.connect(db) as c:
        c.executescript("""
        CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT);
        CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT);
        CREATE TABLE stock_daily(market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT);
        """)
        for i,d in enumerate(days):
            dd=d.strftime("%Y%m%d")
            for m,name in (("KOSPI","코스피"),("KOSDAQ","코스닥")):
                c.executemany("INSERT INTO day_status VALUES(?,?,?,?)",[(m,dd,k,"data") for k in ("stock","index")])
                c.execute("INSERT INTO main_index_daily VALUES(?,?,?)",(m,dd,json.dumps({"date":dd,"name":name,"close":100+i})))
                for ticker,price in (("005930",100+2*i),("000660",100-i)):
                    row={"date":dd,"code":ticker,"close":price,"open":price,"high":price+1,"low":price-1,"volume":100}
                    c.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(m,dd,ticker,json.dumps(row)))
    manifest={"id":"m","manifest_hash":"mh","criteria":{"minimum_signal_days":2}}
    signals=[{"signal_date":days[i].isoformat(),"last_label_date":days[i+20].isoformat()} for i in (0,1)]
    plan=hashed({"manifest_id":"m","manifest_hash":"mh","development_status":"CALENDAR_SPLIT_READY",
                "folds":[{"fold":1,"test":{"signals":signals}}],
                "holdout":{"calendar":None}},"plan_hash")
    def candidate(ticker):
        return {"market":"KOSPI","ticker":ticker,"group":"TOP","action":"ENTRY_CANDIDATE","strategy":"x",
                "risk_warning":False,"entry_risk_guide":{"price_rule":{"kind":"RANGE","range_low":90,"range_high":110}}}
    def pair(i):
        return hashed({"version":PAIR_VERSION,"status":"PAIRED_DECISION_REPLAY_REFERENCE","manifest_id":"m","manifest_hash":"mh",
            "plan_hash":plan["plan_hash"],"signal":signals[i],
            "baseline":{"candidates":[candidate("005930")]},"candidate":{"candidates":[candidate("000660")]}},"report_hash")
    return db,days,manifest,plan,pair


def test_raw_and_cost_scenarios_separate_and_read_only(tmp_path):
    db,days,m,p,pair=fixture(tmp_path)
    before=db.read_bytes()
    cost=cost_contract(0.5)
    obs=observe_pair(pair(0),db,cost)
    a=obs["observations"]["baseline"][0]["windows"]["5"]
    b=obs["observations"]["candidate"][0]["windows"]["5"]
    assert a["raw_close_pct"]==10 and a["market_excess_pp"]==5
    assert a["close_path_max_drawdown_pct"]==0
    assert a["scenario"]["status"]=="HYPOTHETICAL_FIXED_EXIT"
    assert a["scenario"]["net_pct"]==pytest.approx(7.3431)
    assert b["raw_close_pct"]==-5 and b["close_path_max_drawdown_pct"]==5
    assert b["scenario"]["adverse_close_from_entry_pct"]==pytest.approx(4.0404)
    metrics=summarize([obs])["5"]
    assert metrics["paired_raw_delta_pp"]==-15
    assert metrics["verified_net_delta_pp"] is None
    assert metrics["portfolio_max_drawdown_pct"] is None
    assert db.read_bytes()==before


def test_missing_path_and_no_entry_not_zero_returns(tmp_path):
    db,days,m,p,pair=fixture(tmp_path)
    with sqlite3.connect(db) as c:
        c.execute("DELETE FROM stock_daily WHERE market='KOSPI' AND stock_code='000660' AND bas_dd=?",
                  (days[3].strftime("%Y%m%d"),))
    source=pair(0)
    source["baseline"]["candidates"][0]["action"]="WAIT"
    source=hashed({k:v for k,v in source.items() if k!="report_hash"},"report_hash")
    obs=observe_pair(source,db,cost_contract(0))
    metrics=summarize([obs])["5"]
    assert metrics["arms"]["candidate"]["raw_states"]=={"PATH_UNAVAILABLE":1}
    assert metrics["arms"]["candidate"]["mean_daily_raw_pct"] is None
    assert metrics["arms"]["baseline"]["scenario_states"]=={"NOT_ENTRY_CANDIDATE":1}
    assert metrics["paired_raw_days"]==0
    assert metrics["paired_raw_delta_pp"] is None


def test_pages_freeze_schedule_cost_and_missing_dates(tmp_path):
    db,days,m,p,pair=fixture(tmp_path)
    cost=cost_contract(0.5)
    expected=[d.isoformat() for d in days[:2]]
    a={"signal_date":expected[0],"status":"AVAILABLE","result":observe_pair(pair(0),db,cost)}
    b={"signal_date":expected[1],"status":"UNAVAILABLE","reason":"RESEARCH_LOOKBACK_INCOMPLETE"}
    first=batch_report(m,p,"source",cost,expected,0,[a])
    second=batch_report(m,p,"source",cost,expected,1,[b])
    assert first["next_offset"]==1
    merged=merge_pages(m,p,[second,first])
    assert merged["complete_schedule"]
    assert merged["available_signal_days"]==1
    assert merged["decision"]=="INSUFFICIENT_VERIFIED_EVIDENCE"
    assert merged["metrics"]["5"]["paired_raw_days"]==1
    assert merged["next_offset"] is None
    with pytest.raises(ResearchError):
        merge_pages(m,p,[first,first])
    with pytest.raises(ResearchError):
        merge_pages(m,p,[second])
    changed=batch_report(m,p,"different",cost,expected,1,[b])
    with pytest.raises(ResearchError):
        merge_pages(m,p,[first,changed])
    altered=deepcopy(first)
    altered["attempts"][0]["signal_date"]=expected[1]
    with pytest.raises(ResearchError):
        merge_pages(m,p,[altered,second])
    out=tmp_path/"page.json"
    write_new_report(out,first)
    assert json.loads(out.read_text(encoding="utf-8"))==first
    with pytest.raises(FileExistsError):
        write_new_report(out,second)
    assert json.loads(out.read_text(encoding="utf-8"))==first


@pytest.mark.parametrize("cost",[-1,11,float("inf"),float("nan"),True])
def test_invalid_cost_rejected(cost):
    with pytest.raises(ResearchError):
        cost_contract(cost)
