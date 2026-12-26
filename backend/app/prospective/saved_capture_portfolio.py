"""Shared-capital replay of immutable saved signals, not a live or research approval."""
from __future__ import annotations

from collections import Counter, defaultdict
from contextlib import closing
from functools import lru_cache
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
import sqlite3
import json
from typing import Any

from app.prospective.capture_observation_journal import KST, _base, _conn
from app.prospective.capture_paper_review import _date, _number, _release_timing, review_capture_series
from app.prospective.models import digest_json
from app.jev.prospective_incremental_s22 import IncrementalObservationError, _market_days, _market_row, _close
from app.jev.decision_reviewer_offline import DecisionReviewContractError
from app.simulation.research_walk_forward import _calendar

VERSION = "STOCKSCOPE_SAVED_PORTFOLIO_V1"
MAX_CAPTURES = 30
MAX_CANDIDATES = 1000
FIXED_MAX_DAYS = 365
FIXED_MAX_CAPTURES = 120
FIXED_MAX_CANDIDATES = 3000


def _out(reason=None, detail=None, **extra):
    return _base("READY" if reason is None else "INSUFFICIENT_EVIDENCE",
                 contract=VERSION, reason=reason, detail=detail, portfolio_simulated=reason is None,
                 performance_conclusion_allowed=False, **extra)


def _stamp(value):
    stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("timestamp")
    return stamp


def _cash(value):
    return float(value.quantize(Decimal("0.0001")))


def allocate_saved_signals(rows, captures, sessions, *, initial_capital_won, position_limit, round_trip_cost_pct, close_reader=None):
    """Allocate by signal/creation/rank order only; future return never chooses a buy.

    Charge the complete modeled round-trip fee at entry. For multi-leg policies,
    freeze capital until the final modeled exit and settle the total gross proceeds
    T+2. This is a conservative cash-availability approximation, not leg execution.
    """
    if not sessions or sessions != sorted(set(sessions)):
        return _out("EMPTY_CALENDAR")
    capital = Decimal(initial_capital_won)
    fee = Decimal(str(round_trip_cost_pct))/100
    slot_budget = capital/position_limit
    idx = {d:i for i,d in enumerate(sessions)}
    capture_by_id = {c["id"]:c for c in captures}
    queue = defaultdict(list)
    ledger = []
    seen = set()
    for row in rows:
        key = (row["capture_id"], row["sample_index"])
        if key in seen or key[0] not in capture_by_id:
            return _out("INVALID_SIGNAL","추천 식별자가 중복되거나 누락되었습니다.")
        seen.add(key)
        cap = capture_by_id[key[0]]
        signal = _date(row["signal_date"])
        stock = (row.get("market"),row.get("ticker"))
        if signal != _date(cap["actual_data_date"]) or stock[0] not in {"KOSPI","KOSDAQ"} or not isinstance(stock[1],str) or len(stock[1])!=6 or not stock[1].isdigit():
            return _out("INVALID_SIGNAL","추천일 또는 종목 식별 근거가 일치하지 않습니다.")
        trade = {k:row.get(k) for k in ("capture_id","sample_index","market","ticker","name","strategy")}
        trade.update(signal_date=signal.isoformat(),state="NON_ENTRY",reason=row.get("reason"))
        ledger.append(trade)
        if row["action"] != "ENTRY_CANDIDATE":
            continue
        if signal > sessions[-1] or signal == sessions[-1]:
            trade.update(state="PENDING_NEXT_SESSION")
            continue
        if signal not in idx:
            return _out("INVALID_SIGNAL","추천 기준일이 확인된 거래일이 아닙니다.")
        entry = sessions[idx[signal]+1]
        timing = _release_timing(cap["completed_at"],entry.isoformat())
        if timing == "AFTER_ASSUMED_ENTRY":
            trade.update(state=timing)
            continue
        if timing != "BEFORE_ASSUMED_ENTRY":
            return _out("SIGNAL_EVIDENCE_UNAVAILABLE","추천 생성 시각을 확인할 수 없습니다.")
        if row["status"]=="RISK_PLAN_BLOCKED" and row.get("reason")=="PRODUCTION_EXECUTION_UNAVAILABLE":
            trade.update(state="NO_ENTRY")
            continue
        if row["status"]=="NOT_EXECUTED" and row.get("reason")=="BUDGET_BELOW_ONE_SHARE":
            trade.update(state="INSUFFICIENT_AVAILABLE_CASH")
            continue
        if row["status"] not in {"CLOSED","CENSORED"} or not row.get("timing_eligible"):
            return _out("SIGNAL_EVIDENCE_UNAVAILABLE",f"{signal} {stock[1]}: {row.get('reason') or row['status']}")
        price,gross,net = (_number(row.get(k)) for k in ("entry_price","gross_return_pct","net_return_pct"))
        if (_date(row["entry_date"])!=entry or price is None or price<=0 or gross is None or net is None
                or gross < -100 or abs(gross-net-fee*100)>Decimal("0.0001")):
            return _out("INVALID_SIGNAL","진입일·수익률·비용 근거가 일치하지 않습니다.")
        exit_day = _date(row["exit_date"]) if row["status"]=="CLOSED" else None
        if exit_day is not None and (exit_day not in idx or exit_day<entry):
            return _out("INVALID_SIGNAL","청산 거래일을 확인할 수 없습니다.")
        if exit_day is None and _date(row["evaluated_through"])!=sessions[-1]:
            return _out("MARK_UNAVAILABLE",f"{stock[1]}의 보유 평가일이 공통 확정 평가일과 다릅니다.")
        rank = row.get("rank")
        order = (signal,_stamp(cap["completed_at"]),rank if type(rank) is int and rank>0 else 10**9,key[0],key[1])
        queue[entry].append((order,stock,trade,price,gross,exit_day,row.get("exit_reason")))
    cash=capital
    held={}
    receivables=[]
    realized=Decimal(0)
    total_cost=Decimal(0)
    closed=[]
    equity_curve=[]
    peak=capital
    max_drawdown=Decimal(0)
    final_marks={}
    for i,day in enumerate(sessions):
        cash+=sum((value for due,value in receivables if due<=i),Decimal(0))
        receivables=[(due,value) for due,value in receivables if due>i]
        for _,stock,trade,price,gross,exit_day,exit_reason in sorted(queue[day],key=lambda x:x[0]):
            trade["entry_date"]=day.isoformat()
            if stock in held:
                trade["state"]="ALREADY_HELD"
                continue
            if len(held)>=position_limit:
                trade["state"]="POSITION_LIMIT"
                continue
            shares=int(min(cash,slot_budget)//(price*(1+fee)))
            if shares<=0:
                trade["state"]="INSUFFICIENT_AVAILABLE_CASH"
                continue
            principal=price*shares
            cost=principal*fee
            cash-=principal+cost
            total_cost+=cost
            trade.update(state="OPEN",shares=shares,entry_price=_cash(price),
                         principal_won=_cash(principal),cost_won=_cash(cost))
            held[stock]=(trade,principal,cost,gross,exit_day,exit_reason)
        for stock,(trade,principal,cost,gross,exit_day,reason) in list(held.items()):
            if exit_day!=day:
                continue
            proceeds=principal*(1+gross/100)
            pnl=proceeds-principal-cost
            realized+=pnl
            closed.append(pnl)
            due=i+2
            receivables.append((due,proceeds))
            trade.update(state="CLOSED",exit_date=day.isoformat(),reason=reason,
                         settlement_date=sessions[due].isoformat() if due<len(sessions) else None,
                         net_pnl_won=_cash(pnl))
            del held[stock]
        if close_reader is not None:
            daily_mark=Decimal(0)
            for stock,(trade,principal,cost,gross,exit_day,reason) in held.items():
                price=_number(close_reader(*stock,day))
                if price is None or price<=0:
                    return _out("DAILY_MARK_UNAVAILABLE",f"{day.isoformat()} {stock[1]}: 보유 중 확정 종가를 확인할 수 없습니다.")
                value=price*trade["shares"]
                if i==len(sessions)-1:
                    if abs((value/principal-1)*100-gross)>Decimal("0.0001"):
                        return _out("MARK_UNAVAILABLE",f"{stock[1]}: 재생 평가수익률과 확정 종가가 일치하지 않습니다.")
                    final_marks[stock]=value
                daily_mark+=value
            pending=sum((value for _,value in receivables),Decimal(0))
            daily_equity=cash+pending+daily_mark
            if daily_equity<0 or cash<0:
                return _out("INVALID_SIGNAL","일별 원장 대사가 일치하지 않습니다.")
            peak=max(peak,daily_equity)
            drawdown=(peak-daily_equity)/peak*100
            max_drawdown=max(max_drawdown,drawdown)
            equity_curve.append({"date":day.isoformat(),"available_cash_won":_cash(cash),
                "unsettled_won":_cash(pending),"open_mark_won":_cash(daily_mark),
                "equity_won":_cash(daily_equity),"return_pct":_cash((daily_equity/capital-1)*100),
                "drawdown_pct":_cash(drawdown),"open_count":len(held),
                "realized_net_pnl_won":_cash(realized)})
    mark=Decimal(0)
    open_pnl=Decimal(0)
    for stock,(trade,principal,cost,gross,_,_) in held.items():
        value=final_marks[stock] if close_reader is not None else principal*(1+gross/100)
        pnl=value-principal-cost
        trade["net_pnl_won"]=_cash(pnl)
        mark+=value
        open_pnl+=pnl
    unsettled=sum((v for _,v in receivables),Decimal(0))
    equity=cash+unsettled+mark
    if cash<0 or equity<0 or abs(equity-capital-realized-open_pnl)>Decimal("0.0001"):
        return _out("INVALID_SIGNAL","가상 자산 원장 대사가 일치하지 않습니다.")
    wins=[p for p in closed if p>0]
    losses=[p for p in closed if p<0]
    profit=sum(wins,Decimal(0))
    loss=-sum(losses,Decimal(0))
    if equity_curve and equity_curve[-1]["equity_won"]!=_cash(equity):
        return _out("INVALID_SIGNAL","최종 자산과 일별 자산이 일치하지 않습니다.")
    return _out(summary={"available_cash_won":_cash(cash),"unsettled_won":_cash(unsettled),
                         "open_mark_won":_cash(mark),"final_equity_won":_cash(equity),
                         "net_pnl_won":_cash(equity-capital),"net_return_pct":_cash((equity/capital-1)*100),
                         "realized_net_pnl_won":_cash(realized),"open_net_pnl_won":_cash(open_pnl),
                         "cost_won":_cash(total_cost),"open_count":len(held),"closed_count":len(closed),
                         "wins":len(wins),"losses":len(losses),"flat":len(closed)-len(wins)-len(losses),
                         "closed_win_rate_pct":_cash(Decimal(len(wins))/len(closed)*100) if closed else None,
                         "gross_profit_won":_cash(profit) if closed else None,
                         "gross_loss_won":_cash(loss) if closed else None,
                         "average_win_won":_cash(profit/len(wins)) if wins else None,
                         "average_loss_won":_cash(-loss/len(losses)) if losses else None,
                         "profit_factor":_cash(profit/loss) if loss>0 else None,
                         "profit_factor_status":"AVAILABLE" if loss>0 else "NO_LOSS_DENOMINATOR" if closed else "NO_CLOSED_TRADES"},
                states=dict(Counter(t["state"] for t in ledger)),trades=ledger,
                equity_curve=equity_curve,daily_equity_curve_available=close_reader is not None,
                max_drawdown_pct=_cash(max_drawdown) if close_reader is not None else None)


def compare_saved_strategy(rows, captures, sessions, baseline, *, excluded_strategy,
                           initial_capital_won, position_limit, round_trip_cost_pct, close_reader):
    """Same frozen signals, dates and capital; remove one selected strategy.

    This is descriptive selection ablation, NOT a regenerated Scanner ranking,
    an independently validated strategy, a manifest result or policy approval.
    """
    options=sorted({r["strategy"] for r in rows if r.get("action")=="ENTRY_CANDIDATE"
                    and isinstance(r.get("strategy"),str) and r["strategy"].strip()})
    def arm_summary(report):
        trades=report["trades"]
        summary=report["summary"]
        entered=[t for t in trades if t["state"] in {"OPEN","CLOSED"}]
        entered_dates={t["signal_date"] for t in entered}
        signal_dates={_date(c["actual_data_date"]).isoformat() for c in captures
                      if _date(c["actual_data_date"]) in sessions[:-1]}
        closed=[t for t in entered if t["state"]=="CLOSED"]
        return {**summary,"max_drawdown_pct":report["max_drawdown_pct"],
                "entered_count":len(entered),"entry_signal_day_count":len(entered_dates),
                "observed_signal_day_count":len(signal_dates),
                "no_entry_signal_day_count":len(signal_dates-entered_dates),
                "average_closed_net_pnl_won":_cash(Decimal(str(summary["realized_net_pnl_won"]))/len(closed)) if closed else None,
                "states":report["states"]}
    base={"strategy_options":options,"excluded_strategy":excluded_strategy,
          "baseline":arm_summary(baseline),"candidate":None,"delta":None,
          "production_change_allowed":False,"independent_validation_completed":False,
          "comparison_basis":"SAVED_SIGNAL_EXCLUSION_NO_RERANK",
          "decision":"RESEARCH_ONLY_NOT_VALIDATED","changed_trades":[],"paired_daily":[]}
    if excluded_strategy=="":
        return {**base,"status":"SELECT_STRATEGY"}
    if excluded_strategy not in options:
        return {**base,"status":"INSUFFICIENT_EVIDENCE","reason":"STRATEGY_NOT_IN_SAVED_SIGNALS"}
    excluded=[r for r in rows if r.get("action")=="ENTRY_CANDIDATE" and r.get("strategy")==excluded_strategy]
    filtered=[{**r,"action":"NO_TRADE","reason":"RESEARCH_STRATEGY_EXCLUDED"}
              if r.get("action")=="ENTRY_CANDIDATE" and r.get("strategy")==excluded_strategy else r for r in rows]
    candidate=allocate_saved_signals(filtered,captures,sessions,initial_capital_won=initial_capital_won,
                                    position_limit=position_limit,round_trip_cost_pct=round_trip_cost_pct,
                                    close_reader=close_reader)
    if candidate["status"]!="READY":
        return {**base,"status":"INSUFFICIENT_EVIDENCE","reason":candidate.get("reason"),
                "detail":candidate.get("detail")}
    b=base["baseline"]
    a=arm_summary(candidate)
    bmap={(t["capture_id"],t["sample_index"]):t for t in baseline["trades"]}
    changed=[]
    for t in candidate["trades"]:
        before=bmap[(t["capture_id"],t["sample_index"])]
        if (t["state"],t.get("shares"),t.get("net_pnl_won"))!=(before["state"],before.get("shares"),before.get("net_pnl_won")):
            changed.append({k:t.get(k) for k in ("capture_id","sample_index","market","ticker","name","strategy","signal_date")}
                           | {"baseline_state":before["state"],"candidate_state":t["state"],
                              "candidate_reason":t.get("reason"),
                              "baseline_shares":before.get("shares"),"candidate_shares":t.get("shares"),
                              "baseline_net_pnl_won":before.get("net_pnl_won"),"candidate_net_pnl_won":t.get("net_pnl_won")})
    paired=[]
    if ([p["date"] for p in baseline["equity_curve"]] != [p["date"] for p in candidate["equity_curve"]]):
        return {**base,"status":"INSUFFICIENT_EVIDENCE","reason":"PAIRED_DATES_MISMATCH"}
    for left,right in zip(baseline["equity_curve"],candidate["equity_curve"]):
        paired.append({"date":left["date"],"baseline_return_pct":left["return_pct"],
                       "candidate_return_pct":right["return_pct"]})
    def delta(k):
        return _cash(Decimal(str(a[k]))-Decimal(str(b[k]))) if a[k] is not None and b[k] is not None else None
    return {**base,"status":"READY","candidate":a,
            "excluded_signal_count":len(excluded),"changed_trades":changed,"paired_daily":paired,
            "delta":{"net_pnl_won":delta("net_pnl_won"),"net_return_pp":delta("net_return_pct"),
                     "max_drawdown_pp":delta("max_drawdown_pct"),
                     "closed_win_rate_pp":delta("closed_win_rate_pct"),
                     "profit_factor":delta("profit_factor")},
            "cash_only_candidate":a["entered_count"]==0}


def review_saved_portfolio(simulation_db: Path, market_db: Path, *,
                           initial_capital_won=10_000_000, position_limit=5,
                           holding_days=20, round_trip_cost_pct=0.3, window_days=30,
                           reference_date=None, comparison_strategy=None, fixed_start=None):
    today=datetime.now(KST).date()
    cost=_number(round_trip_cost_pct)
    if (type(initial_capital_won) is not int or not 1<=initial_capital_won<=100_000_000
        or type(position_limit) is not int or not 1<=position_limit<=20
        or holding_days not in {5,10,20} or window_days not in {7,30,90}
        or cost is None or not 0<=cost<=5
        or (reference_date is not None and (type(reference_date) is not date or reference_date>today))):
        return _out("INVALID_QUERY")
    reference=reference_date or today
    cutoff=min(reference,today-timedelta(days=1))
    if fixed_start is not None and (type(fixed_start) is not date or fixed_start>cutoff
        or not 0 <= (reference-fixed_start).days < FIXED_MAX_DAYS or comparison_strategy is not None):
        return _out("INVALID_FIXED_START","고정 시작일은 평가일 이전, 최대 365일 범위여야 합니다.")
    lower=fixed_start if fixed_start is not None else reference-timedelta(days=window_days-1)
    capture_limit=FIXED_MAX_CAPTURES if fixed_start is not None else MAX_CAPTURES
    candidate_limit=FIXED_MAX_CANDIDATES if fixed_start is not None else MAX_CANDIDATES
    try:
        with closing(_conn(simulation_db)) as sim, closing(_conn(market_db)) as market:
            versions=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]
            raw=sim.execute("SELECT id,actual_data_date,returned_candidate_count FROM prospective_capture_run WHERE status='COMPLETE'").fetchall()
            selected=[]
            for cap in raw:
                try:
                    d=_date(cap["actual_data_date"])
                except (ValueError,TypeError):
                    return _out("CAPTURE_UNAVAILABLE","기준일을 확인할 수 없는 저장 추천이 있습니다.")
                if lower<=d<=reference:
                    selected.append(cap)
            if not selected:
                return _out("NO_CAPTURES")
            if len(selected)>capture_limit:
                return _out("CAPTURE_LIMIT",f"선택 기간에 {len(selected)}회차가 있습니다. 최대 {capture_limit}회차입니다.")
            if any(type(c["returned_candidate_count"]) is not int or not 0<=c["returned_candidate_count"]<=500 for c in selected):
                return _out("CAPTURE_UNAVAILABLE","추천 후보 수 근거 오류")
            if sum(c["returned_candidate_count"] for c in selected)>candidate_limit:
                return _out("CANDIDATE_LIMIT")
            cal=_calendar(market,lower,cutoff)
            if cal["status"]!="CONFIRMED":
                return _out("CALENDAR_UNRESOLVED","선택 기간의 KOSPI·KOSDAQ 확정 주식/지수 일봉 또는 휴장 근거가 부족합니다.")
            sessions=cal["days"]
            if not sessions:
                return _out("EMPTY_CALENDAR")
            rows=[];captures=[];offset=0
            while True:
                page=review_capture_series(simulation_db,market_db,purchase_budget_won=initial_capital_won,
                    holding_days=holding_days,round_trip_cost_pct=float(cost),window_days=window_days,
                    reference_date=reference,limit=10,offset=offset,**({"fixed_start":fixed_start} if fixed_start is not None else {}))
                if (page["status"]!="READY" or page["coverage"]["capture_total"]!=len(selected)
                    or page["coverage"]["failed_capture_count"] or page["coverage"]["invalid_capture_date_count"]):
                    return _out("CAPTURE_UNAVAILABLE","선택 기간의 모든 추천 원본을 확인하지 못했습니다.")
                rows.extend(page["rows"]);captures.extend(page["captures"])
                next_offset=page["coverage"]["next_offset"]
                if next_offset is None:
                    break
                if next_offset<=offset or next_offset>=capture_limit:
                    return _out("SOURCE_CHANGED")
                offset=next_offset
            if ({c["id"] for c in selected}!={c["id"] for c in captures} or len(captures)!=len(selected)
                or len(rows)!=sum(c["returned_candidate_count"] for c in selected)
                or versions!=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]):
                return _out("SOURCE_CHANGED")
            @lru_cache(maxsize=4096)
            def read_close(m,t,d):
                return _close(_market_row(market,m,t,d),d,t)
            result=allocate_saved_signals(rows,captures,sessions,initial_capital_won=initial_capital_won,
                                          position_limit=position_limit,round_trip_cost_pct=cost,
                                          close_reader=read_close)
            if result["status"]!="READY":
                return result
            benchmarks={}
            for code in ("KOSPI","KOSDAQ"):
                index_rows=_market_days(market,code,sessions[0]-timedelta(days=1),sessions[-1])
                if [d for d,_ in index_rows]!=sessions:
                    return _out("CALENDAR_UNRESOLVED","시장 지수 비교 거래일이 일치하지 않습니다.")
                closes=[_number(json.loads(raw)["close"]) for _,raw in index_rows]
                if any(p is None or p<=0 for p in closes):
                    return _out("CALENDAR_UNRESOLVED","시장 지수 종가 근거가 부족합니다.")
                returns=[_cash((p/closes[0]-1)*100) for p in closes]
                benchmarks[code]={"return_pct":returns[-1],
                    "excess_return_pp":_cash(Decimal(str(result["summary"]["net_return_pct"]))-Decimal(str(returns[-1]))),
                    "basis":"PRICE_INDEX_FIRST_TO_LAST_CONFIRMED_CLOSE"}
                for point,value in zip(result["equity_curve"],returns):
                    point[code.lower()+"_return_pct"]=value
            comparison=None
            if comparison_strategy is not None:
                comparison=compare_saved_strategy(rows,captures,sessions,result,excluded_strategy=comparison_strategy,
                    initial_capital_won=initial_capital_won,position_limit=position_limit,round_trip_cost_pct=cost,
                    close_reader=read_close)
            if versions!=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]:
                return _out("SOURCE_CHANGED")
            return {**result,**({"strategy_comparison":comparison} if comparison is not None else {}),"benchmarks":benchmarks,"assumptions":{"initial_capital_won":initial_capital_won,"position_limit":position_limit,
                "holding_days":holding_days,"round_trip_cost_pct":float(cost),"window_days":window_days,
                "reference_date":reference.isoformat(),"cutoff":sessions[-1].isoformat(),
                **({"fixed_start":fixed_start.isoformat(),"span_days":(reference-fixed_start).days+1,
                    "account_basis":"FIXED_START_REPLAY_NOT_IMMUTABLE_LEDGER"} if fixed_start is not None else {}),
                "slot_budget_won":_cash(Decimal(initial_capital_won)/position_limit),
                "settlement_days":2,"interim_exit_proceeds_reusable":False},
                "coverage":{"capture_count":len(captures),"candidate_count":len(rows),"session_count":len(sessions)},
                "source_evidence":{"capture_replay_hash":digest_json({"captures":captures,"rows":rows}),
                    "session_dates_hash":digest_json([d.isoformat() for d in sessions]),
                    "scope":"FROZEN_REPLAY_OUTPUT_AND_SESSION_DATES_NOT_FULL_SOURCE_DB"},
                "equity_basis":"CONFIRMED_EOD_CASH_PLUS_RECEIVABLES_PLUS_OPEN_CLOSE_VALUE",
                "benchmark_basis":"FIRST_TO_LAST_COMMON_CONFIRMED_CLOSE_PRICE_INDEX_ONLY"}
    except (DecisionReviewContractError,IncrementalObservationError,sqlite3.Error,OSError,ValueError,TypeError,KeyError,OverflowError,InvalidOperation):
        return _out("SOURCE_UNAVAILABLE","저장 자료 또는 실행 근거를 확인할 수 없습니다.")
