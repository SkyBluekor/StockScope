from datetime import date
from pathlib import Path
from types import SimpleNamespace
import json
import runpy
import sqlite3

import pytest

from app.backtest.production_exit_policy import PRODUCTION_EXIT_POLICY_VERSION
from app.simulation.research_trade import (
    FrozenExitRegistry,read_exit_mapping,simulate_candidate,basket,summarize_baskets,
)
from app.simulation.research_manifest import ResearchError


def test_mapping_read_only_and_no_automatic_bootstrap(tmp_path):
    helper=runpy.run_path(str(Path(__file__).with_name("test_production_exit_policy_v0214b21.py")))
    (tmp_path/"exit_policy_validation_report.json").write_text(json.dumps(helper["_report"]()),encoding="utf-8")
    reference=read_exit_mapping(tmp_path)
    registry=FrozenExitRegistry(reference["mapping"])
    assert registry.resolve("BREAKOUT").policy_id=="TARGET1_FULL_EXIT"
    assert registry.cache_token().endswith("-baseline")
    assert not (tmp_path/"exit_policy_production.json").exists()
    with pytest.raises(RuntimeError,match="ACTIVATION_FORBIDDEN"):
        registry.activate_from_latest_validation()
    mapping={"schema_version":1,"policy_version":PRODUCTION_EXIT_POLICY_VERSION,
             "strategies":{"BREAKOUT":{"policy_id":"ATR_TRAIL_2_0","holding_policy":"TRAILING_HORIZON_AFTER_TARGET2"}}}
    (tmp_path/"exit_policy_production.json").write_text(json.dumps(mapping),encoding="utf-8")
    frozen=FrozenExitRegistry(read_exit_mapping(tmp_path)["mapping"])
    mapping["strategies"]["BREAKOUT"]["policy_id"]="TARGET1_FULL_EXIT"
    (tmp_path/"exit_policy_production.json").write_text(json.dumps(mapping),encoding="utf-8")
    assert frozen.resolve("BREAKOUT").policy_id=="ATR_TRAIL_2_0"


def setup_trade(tmp_path,monkeypatch):
    source=runpy.run_path(str(Path(__file__).with_name("test_p4_research_performance.py")))
    db,days,*_=source["fixture"](tmp_path)
    helper=runpy.run_path(str(Path(__file__).with_name("test_production_exit_policy_v0214b21.py")))
    base=helper["_base"](monkeypatch)
    frozen=helper["_signal"]()
    frozen["signal_date"]=days[0].strftime("%Y%m%d")
    frozen["audit_context"]={"future_data_used":False}
    frozen["evaluations"]={"pullback":SimpleNamespace(score=80,eligible=True)}
    monkeypatch.setattr(base,"_signal_snapshot",lambda **kw:frozen)
    c={"market":"KOSPI","ticker":"005930","strategy":"pullback","action":"ENTRY_CANDIDATE",
       "candidate_state":"READY","current_price":100,"risk_warning":False,
       "entry_risk_guide":{"price_rule":{"kind":"RANGE","range_low":90,"range_high":110}}}
    scanner=SimpleNamespace(engine=base,
        _quick_current_candidate=lambda **kw:{"ready":True},
        _current_candidate=lambda q:{**c,"risk":{"warning":False}},
        _allowed_strategy_names=lambda pin:set())
    return db,days,c,scanner


def change_bar(db,day,**patch):
    with sqlite3.connect(db) as conn:
        key=("KOSPI",day.strftime("%Y%m%d"),"005930")
        raw=conn.execute("SELECT row_json FROM stock_daily WHERE market=? AND bas_dd=? AND stock_code=?",key).fetchone()[0]
        row={**json.loads(raw),**patch}
        conn.execute("UPDATE stock_daily SET row_json=? WHERE market=? AND bas_dd=? AND stock_code=?",(json.dumps(row),*key))


def test_same_day_stop_priority_reuses_actual_exit_engine(tmp_path,monkeypatch):
    db,days,c,scanner=setup_trade(tmp_path,monkeypatch)
    change_bar(db,days[1],open=100,high=115,low=85,close=105)
    before=db.read_bytes()
    with sqlite3.connect(db) as conn:
        result=simulate_candidate(conn,scanner,None,c,days[0],days[20],0.5,FrozenExitRegistry(None))
    assert result["status"]=="HYPOTHETICAL_CLOSED"
    assert result["same_day_order_assumed"]
    assert result["trade"]["exit_reason"]=="STOP_SAME_DAY_PRIORITY"
    assert result["trade"]["exit_price"]==90
    assert result["trade"]["net_return_pct"]==-10.5
    assert db.read_bytes()==before


def test_gap_stop_and_missing_path(tmp_path,monkeypatch):
    db,days,c,scanner=setup_trade(tmp_path,monkeypatch)
    change_bar(db,days[1],open=100,high=105,low=95,close=101)
    change_bar(db,days[2],open=85,high=88,low=80,close=84)
    with sqlite3.connect(db) as conn:
        result=simulate_candidate(conn,scanner,None,c,days[0],days[20],0.5,FrozenExitRegistry(None))
        assert result["trade"]["exit_reason"]=="STOP_GAP"
        assert result["trade"]["exit_price"]==85
        conn.execute("DELETE FROM stock_daily WHERE market='KOSPI' AND stock_code='005930' AND bas_dd=?",(days[10].strftime("%Y%m%d"),))
        assert simulate_candidate(conn,scanner,None,c,days[0],days[20],0.5,FrozenExitRegistry(None))["status"]=="FUTURE_PATH_UNAVAILABLE"


def test_signal_mismatch_and_extended_horizon_are_not_trades(tmp_path,monkeypatch):
    db,days,c,scanner=setup_trade(tmp_path,monkeypatch)
    with sqlite3.connect(db) as conn:
        assert simulate_candidate(conn,scanner,None,{**c,"current_price":999},days[0],days[20],0,FrozenExitRegistry(None))["status"]=="SIGNAL_PARITY_MISMATCH"
        reg=FrozenExitRegistry({"strategies":{"pullback":{"policy_id":"ATR_TRAIL_2_0","holding_policy":"TRAILING_HORIZON_AFTER_TARGET2"}}})
        assert simulate_candidate(conn,scanner,None,c,days[0],days[20],0,reg)["status"]=="EXIT_HORIZON_UNSUPPORTED"


def test_same_capital_fixed_slots_integer_shares_and_unknown_slots():
    row={"status":"HYPOTHETICAL_CLOSED","trade":{"entry_price":100,"exit_price":110}}
    cash={"status":"NEXT_OPEN_RULE_NOT_MET","trade":None}
    result=basket([row,cash],15000,1)
    assert result["rows"][0]["quantity"]==9
    assert result["known_reserved_capital"]==909
    assert result["known_partial_pnl"]==81
    assert result["basket_net_pct"]==0.54
    assert basket([],15000,1)["basket_net_pct"]==0
    incomplete=basket([row,{"status":"FUTURE_PATH_UNAVAILABLE","trade":None}],15000,1)
    assert incomplete["unknown_slots"]==1 and incomplete["basket_net_pct"] is None
    summary=summarize_baskets([
        {"status":"AVAILABLE","arms":{"baseline":result,"candidate":basket([],15000,1)}},
        {"status":"AVAILABLE","arms":{"baseline":incomplete,"candidate":result}},
        {"status":"UNAVAILABLE"}])
    assert summary["paired_complete_baskets"]==1
    assert summary["mean_paired_basket_delta_pp"]==-0.54
    assert summary["portfolio_max_drawdown_pct"] is None
    assert summary["verified_net_delta_pp"] is None
    with pytest.raises(ResearchError):
        basket([cash]*16,15000,1)
