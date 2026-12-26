from datetime import date, timedelta

from app.prospective.saved_capture_portfolio import allocate_saved_signals


D=[date(2026,9,14)+timedelta(days=n) for n in range(5)]


def candidate(i, signal, entry, exit_day, ticker="005930", gross=10, price=100, status="CLOSED"):
    cap={"id":str(i),"actual_data_date":signal.isoformat(),"completed_at":signal.isoformat()+"T16:00:00+09:00"}
    row={"capture_id":str(i),"sample_index":0,"market":"KOSPI","ticker":ticker,"signal_date":signal.isoformat(),
         "action":"ENTRY_CANDIDATE","status":status,"timing_eligible":True,"rank":1,"entry_date":entry.isoformat(),
         "exit_date":exit_day.isoformat() if exit_day else None,"evaluated_through":D[-1].isoformat(),
         "entry_price":price,"gross_return_pct":gross,"net_return_pct":gross-1,"exit_reason":"TIME_EXIT"}
    return row,cap


def run(*pairs):
    return allocate_saved_signals([r for r,c in pairs],[c for r,c in pairs],D,
                                  initial_capital_won=1000,position_limit=1,round_trip_cost_pct=1)


def test_shared_cash_duplicate_settlement_and_reentry():
    result=run(candidate(1,D[0],D[1],D[1]),candidate(2,D[0],D[1],D[2]),
               candidate(3,D[1],D[2],D[2],ticker="000660"),
               candidate(4,D[2],D[3],D[3],ticker="000660"))
    assert result["status"]=="READY"
    rows=result["trades"]
    assert [r["state"] for r in rows]==["CLOSED","ALREADY_HELD","INSUFFICIENT_AVAILABLE_CASH","CLOSED"]
    assert rows[0]["shares"]==9 and rows[0]["net_pnl_won"]==81
    assert rows[3]["shares"]==9
    assert result["summary"]["final_equity_won"]==1162
    assert result["summary"]["unsettled_won"]==990
    assert result["summary"]["available_cash_won"]==172


def test_open_marks_and_late_signal_excluded():
    late,cap=candidate(2,D[0],D[1],D[3],ticker="000660")
    cap["completed_at"]=D[1].isoformat()+"T10:00:00+09:00"
    result=run(candidate(1,D[0],D[1],None,gross=-10,status="CENSORED"),(late,cap))
    assert result["status"]=="READY"
    assert result["trades"][1]["state"]=="AFTER_ASSUMED_ENTRY"
    assert result["summary"]["open_count"]==1
    assert result["summary"]["net_pnl_won"]==-99
    assert result["summary"]["final_equity_won"]==901


def test_unverified_candidate_withholds_total():
    row,cap=candidate(1,D[0],D[1],D[2])
    row["status"]="NOT_EVALUATED"
    row["reason"]="INCOMPLETE_OHLC"
    result=run((row,cap))
    assert result["reason"]=="SIGNAL_EVIDENCE_UNAVAILABLE"
    assert "summary" not in result


def test_same_day_exit_does_not_free_slot():
    result=run(candidate(1,D[0],D[1],D[2]),candidate(2,D[1],D[2],D[3],ticker="000660"))
    assert result["status"]=="READY"
    assert result["trades"][1]["state"]=="POSITION_LIMIT"



def test_daily_equity_mdd_and_profit_factor():
    pairs=[candidate(1,D[0],D[1],D[2],gross=-10),
           candidate(2,D[3],D[4],D[4],ticker="000660",gross=20)]
    def mark(market,ticker,day):
        assert (ticker,day)==("005930",D[1])
        return 80
    result=allocate_saved_signals([r for r,c in pairs],[c for r,c in pairs],D,
        initial_capital_won=1000,position_limit=1,round_trip_cost_pct=1,close_reader=mark)
    assert result["status"]=="READY"
    assert result["daily_equity_curve_available"]
    assert [r["equity_won"] for r in result["equity_curve"]]==[1000,811,901,901,1053]
    assert result["max_drawdown_pct"]==18.9
    assert result["summary"]["final_equity_won"]==1053
    assert result["summary"]["profit_factor"]==1.5354
    assert result["summary"]["average_win_won"]==152
    assert result["summary"]["average_loss_won"]==-99
    assert result["summary"]["closed_win_rate_pct"]==50


def test_missing_daily_close_and_final_mark_mismatch():
    r,c=candidate(1,D[0],D[1],None,gross=-10,status="CENSORED")
    common=dict(initial_capital_won=1000,position_limit=1,round_trip_cost_pct=1)
    missing=allocate_saved_signals([r],[c],D,**common,close_reader=lambda *args:None)
    assert missing["reason"]=="DAILY_MARK_UNAVAILABLE"
    assert "summary" not in missing
    mismatch=allocate_saved_signals([r],[c],D,**common,close_reader=lambda *args:95)
    assert mismatch["reason"]=="MARK_UNAVAILABLE"
    good=allocate_saved_signals([r],[c],D,**common,close_reader=lambda *args:90)
    assert good["summary"]["final_equity_won"]==901
    assert good["equity_curve"][-1]["equity_won"]==901
    assert good["summary"]["profit_factor"] is None
    assert good["summary"]["profit_factor_status"]=="NO_CLOSED_TRADES"


def test_profit_factor_no_loss_denominator():
    result=run(candidate(1,D[0],D[1],D[1]))
    assert result["summary"]["profit_factor"] is None
    assert result["summary"]["profit_factor_status"]=="NO_LOSS_DENOMINATOR"


def test_saved_strategy_exclusion_reallocates_cash_without_using_future_return():
    from app.prospective.saved_capture_portfolio import compare_saved_strategy
    a,ca=candidate(1,D[0],D[1],D[1],gross=-10)
    b,cb=candidate(2,D[0],D[1],D[1],ticker="000660",gross=20)
    a["strategy"]="BREAKOUT"
    b["strategy"]="TREND"
    rows=[a,b];captures=[ca,cb]
    args=dict(initial_capital_won=1000,position_limit=1,round_trip_cost_pct=1,
              close_reader=lambda *args:None)
    base=allocate_saved_signals(rows,captures,D,**args)
    result=compare_saved_strategy(rows,captures,D,base,excluded_strategy="BREAKOUT",**args)
    assert result["status"]=="READY"
    assert result["baseline"]["net_pnl_won"]==-99
    assert result["candidate"]["net_pnl_won"]==171
    assert result["delta"]["net_pnl_won"]==270
    assert result["delta"]["max_drawdown_pp"]==-9.9
    assert result["excluded_signal_count"]==1
    assert len(result["changed_trades"])==2
    assert result["production_change_allowed"] is False
    assert len(result["paired_daily"])==len(D)
    assert rows[0]["action"]=="ENTRY_CANDIDATE"


def test_saved_strategy_options_and_cash_only_control():
    from app.prospective.saved_capture_portfolio import compare_saved_strategy
    a,ca=candidate(1,D[0],D[1],D[1],gross=10)
    a["strategy"]="BREAKOUT"
    args=dict(initial_capital_won=1000,position_limit=1,round_trip_cost_pct=1,
              close_reader=lambda *args:None)
    base=allocate_saved_signals([a],[ca],D,**args)
    options=compare_saved_strategy([a],[ca],D,base,excluded_strategy="",**args)
    assert options["status"]=="SELECT_STRATEGY"
    assert options["strategy_options"]==["BREAKOUT"]
    unknown=compare_saved_strategy([a],[ca],D,base,excluded_strategy="UNKNOWN",**args)
    assert unknown["reason"]=="STRATEGY_NOT_IN_SAVED_SIGNALS"
    cash=compare_saved_strategy([a],[ca],D,base,excluded_strategy="BREAKOUT",**args)
    assert cash["cash_only_candidate"]
    assert cash["candidate"]["net_pnl_won"]==0
    assert cash["candidate"]["closed_win_rate_pct"] is None
    assert cash["candidate"]["no_entry_signal_day_count"]==1
    assert cash["delta"]["net_pnl_won"]==-81
    assert cash["independent_validation_completed"] is False
