from datetime import date,timedelta
from app.prospective.saved_loss_review import diagnose

D=[date(2026,9,1)+timedelta(days=i) for i in range(25)]


def pair(i,signal,exit_day,pnl,ticker="005930",stamp=None,status="CLOSED",reason="STOP"):
    cap={"id":str(i),"actual_data_date":D[signal].isoformat(),"completed_at":stamp or D[signal].isoformat()+"T16:00:00+09:00"}
    row={"capture_id":str(i),"sample_index":0,"market":"KOSPI","ticker":ticker,"strategy":"BREAKOUT",
         "action":"ENTRY_CANDIDATE","signal_date":D[signal].isoformat(),"entry_date":D[signal+1].isoformat(),
         "exit_date":D[exit_day].isoformat() if exit_day is not None else None,
         "status":status,"net_pnl_won":pnl,"timing_eligible":True,"snapshot_hash":"hash"+str(i),
         "gross_return_pct":-1 if pnl is not None and pnl<0 else 1,"exit_reason":reason}
    return row,cap


def run(*pairs):
    return diagnose([r for r,c in pairs],[c for r,c in pairs],D)


def test_prior_loss_known_only_after_exit_and_blocked_loss_never_extends():
    result=run(pair(1,0,2,-100),pair(2,2,4,50),pair(3,3,5,-80),
               pair(4,4,6,120),pair(5,8,9,60))
    comp=result["comparisons"][0]
    assert result["status"]=="READY"
    assert [x["capture_id"] for x in comp["blocked"]]==["3","4"]
    assert comp["avoided_loss_won"]==80
    assert comp["missed_gain_won"]==120
    assert comp["net_difference_won"]==-40
    assert comp["baseline_closed_pnl_won"]==50
    assert comp["restricted_closed_pnl_won"]==10
    assert result["production_change_allowed"] is False


def test_incomplete_blocked_candidate_not_zero():
    result=run(pair(1,0,2,-100),pair(2,3,None,None,status="CENSORED"))
    comp=result["comparisons"][0]
    assert comp["unknown_blocked_count"]==1
    assert comp["net_difference_won"] is None
    assert comp["restricted_closed_pnl_won"] is None
    assert comp["status"]=="PARTIAL_DESCRIPTIVE_ONLY"


def test_other_ticker_and_late_release_not_blocked():
    result=run(pair(1,0,2,-100,reason="STOP_GAP"),pair(2,3,4,30,ticker="000660"),
               pair(3,3,5,-100,stamp=D[4].isoformat()+"T10:00:00+09:00"))
    assert result["losses"][0]["classification"]=="GAP_STOP"
    assert result["comparisons"][0]["blocked_count"]==0
    assert result["coverage"]["excluded"]["LATE_OR_UNVERIFIED_RELEASE"]==1


def test_cost_loss_and_no_snapshot_excluded():
    a,cap=pair(1,0,2,-5)
    a["gross_return_pct"]=0.1
    b,cap2=pair(2,3,5,-40)
    b["snapshot_hash"]=None
    result=run((a,cap),(b,cap2))
    assert result["losses"][0]["classification"]=="COST_ERODED_GAIN"
    assert result["coverage"]["closed_eligible_count"]==1


def test_loss_diagnosis_distinguishes_gap_cost_and_relative_market_context():
    row,cap=pair(1,0,2,-120,reason="STOP_GAP")
    row.update(signal_close=100,entry_price=105,stop_price=98,exit_price=94,
               target1_price=115,gross_return_pct=-10,net_return_pct=-10.3,modeled_cost_won=3)
    result=diagnose([row],[cap],D,index_closes={("KOSPI",D[0]):300,("KOSPI",D[2]):294},
        close_reader=lambda market,ticker,day:{D[0]:100,D[2]:94}.get(day))
    d=result["losses"][0]["diagnosis"]
    assert d["entry_gap_pct"]==5
    assert d["stop_to_exit_pct"]<0
    assert d["cost_drag_pp"]==.3
    assert d["market_close_return_pct"]==-2
    assert d["stock_close_return_pct"]==-6
    assert d["relative_close_return_pp"]==-4
    assert d["recommendation_verdict"]=="NOT_ESTABLISHED"
    assert result["strategies"][0]["distinct_signal_days"]==1
    assert result["strategies"][0]["average_loss_won"]==120


def test_missing_context_does_not_invent_zero_or_blame():
    d=run(pair(1,0,2,-100))["losses"][0]["diagnosis"]
    assert d["entry_gap_pct"] is None
    assert d["relative_close_return_pp"] is None
    assert d["recommendation_verdict"]=="NOT_ESTABLISHED"
