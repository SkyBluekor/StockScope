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
