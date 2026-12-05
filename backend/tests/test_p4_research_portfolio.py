from datetime import date,timedelta
from pathlib import Path
import runpy
import sqlite3

import pytest

from app.prospective.models import digest_json
from app.jev.prospective_incremental_s22 import _market_days,_market_row
from app.simulation.research_manifest import ResearchError
from app.simulation.research_portfolio import simulate_arm,evaluate_portfolio
from app.simulation.research_trade import VERSION as TRADE_VERSION


def sessions(n=8):
    return [date(2026,11,2)+timedelta(days=i) for i in range(n)]


def row(days,signal,entry,exit,ticker="005930",price=100,exit_price=100):
    return {"market":"KOSPI","ticker":ticker,"strategy":"pullback","rank":1,
            "status":"HYPOTHETICAL_CLOSED","trade":{"signal_date":days[signal].isoformat(),
            "entry_date":days[entry].isoformat(),"exit_date":days[exit].isoformat(),
            "entry_price":price,"exit_price":exit_price}}


def attempt(days,signal,rows):
    return {"signal_date":days[signal].isoformat(),"status":"AVAILABLE",
            "arms":{"baseline":{"rows":rows},"candidate":{"rows":rows}}}


def test_no_same_day_reuse_or_unsettled_cash_and_position_limit():
    d=sessions()
    first=[row(d,0,1,2,ticker=f"{i:06d}") for i in range(1,16)]
    days=[attempt(d,0,first),attempt(d,1,[row(d,1,2,3,ticker="000001"),row(d,1,2,3,ticker="000016")]),
          attempt(d,2,[row(d,2,3,4,ticker="000017")]),attempt(d,3,[row(d,3,4,5,ticker="000018")])]
    a=simulate_arm(days,d,"baseline",15000,0,lambda *args:100)
    assert a["states"]["ENTERED"]==16
    assert a["states"]["ALREADY_HELD"]==1
    assert a["states"]["POSITION_LIMIT"]==1
    assert a["states"]["INSUFFICIENT_AVAILABLE_CASH"]==1
    assert a["equity_curve"][1]["available_cash"]==0
    assert a["equity_curve"][2]["unsettled_proceeds"]==15000
    assert a["equity_curve"][3]["available_cash"]==0
    assert a["equity_curve"][4]["available_cash"]==14000
    assert a["net_return_pct"]==0 and a["max_drawdown_pct"]==0
    assert all(r["available_cash"]>=0 and r["positions"]<=15 for r in a["equity_curve"])


def test_equity_drawdown_cost_and_no_future_exit_selection():
    d=sessions()
    days=[attempt(d,0,[row(d,0,1,3,exit_price=110)])]
    marks=lambda m,t,day:80 if day==d[2] else 100
    a=simulate_arm(days,d,"baseline",1515,1,marks)
    assert a["events"][0]["quantity"]==1
    assert a["events"][0]["cost"]==1
    assert a["equity_curve"][2]["equity"]==1494
    assert a["max_drawdown_pct"]==pytest.approx(21/1515*100,abs=1e-6)
    assert a["final_equity"]==1524
    assert a["net_return_pct"]==pytest.approx(9/1515*100,abs=1e-6)
    days[0]["arms"]["baseline"]["rows"][0]["trade"]["exit_price"]=50
    changed=simulate_arm(days,d,"baseline",1515,1,marks)
    assert changed["events"][0]==a["events"][0]
    assert changed["equity_curve"][:3]==a["equity_curve"][:3]
    assert changed["final_equity"]==1464


def test_unknown_evidence_never_cash_or_zero_return():
    d=sessions()
    known=attempt(d,0,[row(d,0,1,3)])
    for days in ([known,{"signal_date":d[1].isoformat(),"status":"UNAVAILABLE"}],
                 [attempt(d,0,[{"market":"KOSPI","ticker":"005930","status":"FUTURE_PATH_UNAVAILABLE"}])]):
        a=simulate_arm(days,d,"baseline",1500,0,lambda *args:100)
        assert a["status"]=="INSUFFICIENT_EVIDENCE"
        assert a["equity_curve"]==[] and a["net_return_pct"] is None
    a=simulate_arm([known],d,"baseline",1500,0,lambda *args:None)
    assert a["reason"]=="MARK_PRICE_UNAVAILABLE"
    with pytest.raises(ResearchError,match="경계"):
        simulate_arm([attempt(d,0,[row(d,0,2,3)])],d,"baseline",1500,0,lambda *args:100)


def hashed(body):
    return {**body,"report_hash":digest_json(body)}


def test_saved_trade_paths_and_full_schedule_required(tmp_path):
    helper=runpy.run_path(str(Path(__file__).with_name("test_p4_research_performance.py")))
    db,d,manifest,plan,pair=helper["fixture"](tmp_path)
    manifest["criteria"]["development_end"]=d[-1].isoformat()
    expected=[x.isoformat() for x in d[:2]]
    attempts=[];trade_days=[]
    with sqlite3.connect(db) as conn:
        for i in range(2):
            p=pair(i)
            for arm in ("baseline","candidate"):
                p[arm]["candidates"][0]["rank"]=1
            p=hashed({k:v for k,v in p.items() if k!="report_hash"})
            attempts.append({"signal_date":expected[i],"status":"AVAILABLE","result":{"pair":p}})
            arms={}
            for arm in ("baseline","candidate"):
                c=p[arm]["candidates"][0]
                r=row(d,i,i+1,i+2,ticker=c["ticker"],price=100,exit_price=100)
                r["strategy"]=c["strategy"]
                future=_market_days(conn,"KOSPI",d[i],d[i+20])
                r["future_path_hash"]=digest_json([[day.isoformat(),_market_row(conn,"KOSPI",r["ticker"],day)] for day,_ in future])
                arms[arm]={"rows":[r]}
            trade_days.append({"signal_date":expected[i],"status":"AVAILABLE","pair_hash":p["report_hash"],"arms":arms})
        batch=hashed({"manifest_id":"m","manifest_hash":"mh","development_source_hash":"source",
                      "holdout_accessed":False,"cost":{"round_trip_cost_pct":0},"complete_schedule":True,
                      "expected_signal_dates":expected,"attempts":attempts})
        trade=hashed({"version":TRADE_VERSION,"status":"DEVELOPMENT_HYPOTHETICAL_BASKETS_ONLY",
                      "manifest_id":"m","manifest_hash":"mh","development_source_hash":"source",
                      "source_batch_hash":batch["report_hash"],"holdout_accessed":False,
                      "complete_schedule":True,"round_trip_cost_pct_assumption":0,
                      "capital_per_signal_day":1500,"days":trade_days})
        result=evaluate_portfolio(manifest,batch,trade,conn)
        assert result["status"]=="HYPOTHETICAL_COMPARISON_AVAILABLE"
        assert result["hypothetical_net_delta_pp"]==0
        assert result["verified_net_delta_pp"] is None
        assert result["production_change_allowed"] is False
        assert result["report_hash"]==digest_json({k:v for k,v in result.items() if k!="report_hash"})
        partial=hashed({**{k:v for k,v in batch.items() if k!="report_hash"},"complete_schedule":False,"attempts":attempts[:1]})
        partial_trade=hashed({**{k:v for k,v in trade.items() if k!="report_hash"},"complete_schedule":False,
                              "source_batch_hash":partial["report_hash"],"days":trade_days[:1]})
        result=evaluate_portfolio(manifest,partial,partial_trade,conn)
        assert result["status"]=="INSUFFICIENT_EVIDENCE"
        assert result["hypothetical_net_delta_pp"] is None
        conn.execute("DELETE FROM stock_daily WHERE market='KOSPI' AND stock_code='005930' AND bas_dd=?",(d[5].strftime("%Y%m%d"),))
        with pytest.raises(ResearchError,match="경로 지문"):
            evaluate_portfolio(manifest,batch,trade,conn)
