"""P4 continuous hypothetical portfolio, on an explicitly registered schedule.

The entry/exit simulator already froze each candidate path. Allocation uses
only signal order, next open, current cash and occupied slots; never exit return.
No shorting, leverage, same-day reuse, or retrospective choice of winners.
"""
from collections import Counter, defaultdict
from datetime import date,timedelta
from decimal import Decimal
import math

from app.prospective.models import digest_json
from app.jev.prospective_incremental_s22 import _market_days,_market_row,_close
from app.simulation.research_walk_forward import _calendar
from app.simulation.research_manifest import require
from app.simulation.research_trade import VERSION as TRADE_VERSION,SLOTS
from app.simulation.research_performance import ARMS, cost_contract

VERSION="MASTER_P4_CONTINUOUS_PORTFOLIO_V1"
KNOWN_NO_ENTRY={"NOT_ENTRY_CANDIDATE","RISK_NOT_CLEAR","NEXT_OPEN_RULE_NOT_MET"}
TRADE_STATES={"HYPOTHETICAL_CLOSED","INSUFFICIENT_SLOT_CAPITAL"}


def _day(value):
    return date.fromisoformat(value) if len(value)==10 else date.fromisoformat(value[:4]+"-"+value[4:6]+"-"+value[6:8])


def _d(v):
    require(type(v) in (int,float,Decimal) and math.isfinite(float(v)),
            "RESEARCH_PORTFOLIO_NUMBER_INVALID","가상 자본 또는 가격 오류")
    return Decimal(str(v))


def _hash_ok(row):
    return row.get("report_hash")==digest_json({k:v for k,v in row.items() if k!="report_hash"})


def _unknown(reason,**extra):
    return {"status":"INSUFFICIENT_EVIDENCE","reason":reason,"equity_curve":[],
            "net_return_pct":None,"max_drawdown_pct":None,**extra}


def _validate_trade(row,signal,sessions,index):
    t=row["trade"]
    require(isinstance(t,dict),"RESEARCH_PORTFOLIO_TRADE_INVALID","가상 거래 누락")
    entry,exit=_day(t["entry_date"]),_day(t["exit_date"])
    require(_day(t["signal_date"])==signal and entry in index and exit in index
            and index[entry]==index[signal]+1 and entry<=exit
            and index[exit]-index[entry]<20,
            "RESEARCH_PORTFOLIO_TRADE_BOUNDARY","가상 거래 경계 불일치")
    require(_d(t["entry_price"])>0 and _d(t["exit_price"])>0,
            "RESEARCH_PORTFOLIO_TRADE_INVALID","가상 거래 가격 오류")
    return entry,exit


def simulate_arm(days,sessions,arm,capital,cost_pct,close_reader,settlement_days=2):
    """Daily-close hypothetical equity, with fixed initial-capital slot sizing."""
    capital=_d(capital);cost=_d(cost_pct)/100
    require(capital>0 and capital<=Decimal("1e12") and 0<=cost<=Decimal(".1")
            and settlement_days==2,"RESEARCH_PORTFOLIO_CONTRACT_INVALID","가상 자본 계약 오류")
    require(sessions==sorted(set(sessions)) and bool(sessions),"RESEARCH_PORTFOLIO_CALENDAR_INVALID","거래일 오류")
    index={d:i for i,d in enumerate(sessions)}
    entries=defaultdict(list);states=Counter();seen=set()
    # Fail closed on missing signal evidence rather than quietly holding cash
    # on those dates. Do not choose an alternative based on its future return.
    for day in days:
        signal=_day(day["signal_date"])
        require(signal in index and signal not in seen,"RESEARCH_PORTFOLIO_SIGNAL_INVALID","신호일 오류")
        seen.add(signal)
        if day["status"]!="AVAILABLE":
            return _unknown("SIGNAL_DAY_UNAVAILABLE",missing_signal=day["signal_date"])
        rows=day["arms"][arm]["rows"]
        ids=[(r["market"],r["ticker"]) for r in rows]
        require(len(ids)==len(set(ids)) and len(rows)<=SLOTS,"RESEARCH_PORTFOLIO_CANDIDATE_INVALID","후보 중복 또는 한도 초과")
        for order,row in enumerate(rows):
            status=row["status"]
            if status in KNOWN_NO_ENTRY:
                states[status]+=1
                continue
            if status not in TRADE_STATES:
                return _unknown("CANDIDATE_EXECUTION_UNAVAILABLE",missing_signal=day["signal_date"],
                                missing_ticker=row["ticker"],candidate_status=status)
            entry,exit=_validate_trade(row,signal,sessions,index)
            entries[entry].append((order,row,exit,signal))
    cash=capital;positions={};receivables=[];equity=[];events=[];peak=capital;worst=Decimal(0)
    slot_budget=capital/SLOTS
    for i,day in enumerate(sessions):
        released=sum((amount for due,amount in receivables if due<=i),Decimal(0))
        cash+=released
        receivables=[(due,amount) for due,amount in receivables if due>i]
        # Enter before processing any same-day exits. This deliberately does
        # not spend a same-day exit or assume a gap exit freed a slot.
        for _,row,exit,signal in entries.get(day,[]):
            key=(row["market"],row["ticker"])
            t=row["trade"];price=_d(t["entry_price"])
            if key in positions:
                state="ALREADY_HELD"
            elif len(positions)>=SLOTS:
                state="POSITION_LIMIT"
            else:
                budget=min(slot_budget,cash)
                quantity=int(budget/(price*(1+cost)))
                if quantity<=0:
                    state="INSUFFICIENT_AVAILABLE_CASH"
                else:
                    amount=price*quantity;fee=amount*cost
                    cash-=amount+fee
                    positions[key]={"quantity":quantity,"entry_price":price,"cost":fee,
                                    "exit":exit,"exit_price":_d(t["exit_price"])}
                    state="ENTERED"
                    events.append({"date":day.isoformat(),"market":key[0],"ticker":key[1],"signal_date":signal.isoformat(),
                                   "type":"BUY","quantity":quantity,"price":float(price),"cost":float(fee)})
            states[state]+=1
        for key,p in list(positions.items()):
            if p["exit"]!=day:
                continue
            proceeds=p["exit_price"]*p["quantity"]
            receivables.append((i+settlement_days,proceeds))
            events.append({"date":day.isoformat(),"market":key[0],"ticker":key[1],"type":"SELL",
                           "quantity":p["quantity"],"price":float(p["exit_price"]),
                           "net_pnl":float(proceeds-p["entry_price"]*p["quantity"]-p["cost"])})
            del positions[key]
            states["EXITED"]+=1
        value=Decimal(0)
        for (market,ticker),p in positions.items():
            mark=close_reader(market,ticker,day)
            if mark is None:
                return _unknown("MARK_PRICE_UNAVAILABLE",missing_signal=day.isoformat(),missing_ticker=ticker)
            price=_d(mark)
            require(price>0,"RESEARCH_PORTFOLIO_PRICE_INVALID","평가 가격 오류")
            value+=price*p["quantity"]
        unsettled=sum((amount for _,amount in receivables),Decimal(0))
        total=cash+unsettled+value
        require(cash>=0 and len(positions)<=SLOTS,"RESEARCH_PORTFOLIO_CAPITAL_INVALID","자본 또는 보유 한도 오류")
        peak=max(peak,total);dd=(peak-total)/peak*100
        worst=max(worst,dd)
        equity.append({"date":day.isoformat(),"available_cash":float(cash),"unsettled_proceeds":float(unsettled),
                       "stock_value":float(value),"equity":float(total),"drawdown_pct":round(float(dd),6),
                       "positions":len(positions)})
    require(not positions,"RESEARCH_PORTFOLIO_UNCLOSED","검증 종료일 이후 보유 발생")
    return {"status":"HYPOTHETICAL_COMPLETE","states":dict(states),"equity_curve":equity,"events":events,
            "net_return_pct":round(float((total/capital-1)*100),6),
            "max_drawdown_pct":round(float(worst),6),"final_equity":float(total)}


def evaluate_portfolio(manifest,batch,trade,conn):
    require(_hash_ok(batch) and _hash_ok(trade) and trade.get("version")==TRADE_VERSION
            and trade.get("status")=="DEVELOPMENT_HYPOTHETICAL_BASKETS_ONLY"
            and trade.get("source_batch_hash")==batch["report_hash"]
            and all(trade.get(k)==batch.get(k) for k in ("manifest_id","manifest_hash","development_source_hash"))
            and trade["manifest_id"]==manifest["id"] and trade["manifest_hash"]==manifest["manifest_hash"]
            and trade["holdout_accessed"] is False and batch["holdout_accessed"] is False,
            "RESEARCH_PORTFOLIO_SOURCE_INVALID","고정 개발 근거 연결 오류")
    require(trade["round_trip_cost_pct_assumption"]==batch["cost"]["round_trip_cost_pct"]
            and trade["complete_schedule"]==batch["complete_schedule"],
            "RESEARCH_PORTFOLIO_SOURCE_INVALID","비용 또는 일정 불일치")
    cost=trade["round_trip_cost_pct_assumption"]
    cost_contract(cost)
    capital=trade["capital_per_signal_day"]
    require(0<_d(capital)<=Decimal("1e12"),"RESEARCH_CAPITAL_INVALID","가상 자본 오류")
    days=trade["days"]
    attempts=batch["attempts"]
    require(len(days)==len(attempts),"RESEARCH_PORTFOLIO_SOURCE_INVALID","신호일 분모 불일치")
    for day,a in zip(days,attempts):
        require(day["signal_date"]==a["signal_date"] and day["status"]==a["status"],
                "RESEARCH_PORTFOLIO_SOURCE_INVALID","신호일 식별 오류")
        if day["status"]!="AVAILABLE":
            continue
        pair=a["result"]["pair"]
        require(_hash_ok(pair) and day["pair_hash"]==pair["report_hash"],
                "RESEARCH_PORTFOLIO_SOURCE_INVALID","후보 판단 지문 불일치")
        for arm in ARMS:
            rows=day["arms"][arm]["rows"]
            candidates=pair[arm]["candidates"]
            require([(r["market"],r["ticker"],r["strategy"],r["rank"]) for r in rows]==
                    [(r["market"],r["ticker"],r["strategy"],r["rank"]) for r in candidates],
                    "RESEARCH_PORTFOLIO_SOURCE_INVALID","후보 분모 또는 순서 불일치")
            for r in rows:
                if r["status"] not in TRADE_STATES:
                    continue
                signal=_day(day["signal_date"]);end=_day(pair["signal"]["last_label_date"])
                future=_market_days(conn,r["market"],signal,end)
                require(len(future)==20 and future[-1][0]==end and
                    r.get("future_path_hash")==digest_json([[d.isoformat(),_market_row(conn,r["market"],r["ticker"],d)] for d,_ in future]),
                    "RESEARCH_PORTFOLIO_PATH_CHANGED","가상 거래 경로 지문 불일치")
                require(_day(r["trade"]["exit_date"])<=end,"RESEARCH_PORTFOLIO_TRADE_BOUNDARY","라벨 경계 초과")
    expected=batch["expected_signal_dates"]
    complete=batch["complete_schedule"] and [d["signal_date"] for d in days]==expected
    arms={}
    calendar=None
    if not complete or not expected:
        arms={a:_unknown("COMPLETE_DEVELOPMENT_SCHEDULE_REQUIRED") for a in ARMS}
    else:
        start=_day(expected[0])
        # Use the entire remaining registered development period, including
        # days without a selected signal; never cross into holdout.
        end=_day(manifest["criteria"]["development_end"])
        cal=_calendar(conn,start,end)
        calendar={k:v for k,v in cal.items() if k!="days"}
        if cal["status"]!="CONFIRMED":
            arms={a:_unknown("CALENDAR_UNRESOLVED") for a in ARMS}
        else:
            def close_reader(m,t,d):
                return _close(_market_row(conn,m,t,d),d,t)
            arms={a:simulate_arm(days,cal["days"],a,capital,cost,close_reader) for a in ARMS}
    usable=all(a["status"]=="HYPOTHETICAL_COMPLETE" for a in arms.values())
    body={"version":VERSION,"status":"HYPOTHETICAL_COMPARISON_AVAILABLE" if usable else "INSUFFICIENT_EVIDENCE",
          "manifest_id":manifest["id"],"manifest_hash":manifest["manifest_hash"],
          "source_batch_hash":batch["report_hash"],"source_trade_hash":trade["report_hash"],
          "development_source_hash":batch["development_source_hash"],"calendar":calendar,
          "initial_capital":capital,"slot_count":SLOTS,"settlement_days_assumption":2,
          "round_trip_cost_pct_assumption":cost,"arms":arms,
          "hypothetical_net_delta_pp":round(arms["candidate"]["net_return_pct"]-arms["baseline"]["net_return_pct"],6) if usable else None,
          "hypothetical_drawdown_delta_pp":round(arms["candidate"]["max_drawdown_pct"]-arms["baseline"]["max_drawdown_pct"],6) if usable else None,
          "verified_net_delta_pp":None,"verified_max_drawdown_pct":None,
          "decision":"INSUFFICIENT_VERIFIED_EVIDENCE","holdout_accessed":False,
          "production_change_allowed":False,"learning_eligible":False,
          "limitations":["CURRENT_LOCAL_VINTAGE","DAILY_CLOSE_DRAWDOWN_ONLY","T_PLUS_TWO_CASH_ASSUMPTION",
              "FIXED_INITIAL_CAPITAL_SLOT_BUDGET","NO_INTRADAY_REINVESTMENT","COST_FILL_AND_CORPORATE_ACTION_UNVERIFIED",
              "DEVELOPMENT_SCHEDULE_NOT_FULL_DAILY_LIVE_POLICY","NO_INDEPENDENT_SHADOW","Q7_UNAPPROVED"]}
    return {**body,"report_hash":digest_json(body)}
