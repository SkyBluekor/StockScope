"""P4 development-only, frozen-input simulated execution reference.

Reuse production Risk/Exit engines, but never bootstrap/activate a mapping.
Capital is reset per signal-day basket. Overlapping baskets are not a portfolio.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from datetime import date,timedelta
from decimal import Decimal
import json
import math

from app.backtest.engine import BacktestEngine
from app.backtest.models import BacktestConfig
from app.backtest.production_exit_policy import (
    ProductionExitPolicyEngine, ProductionExitPolicyRegistry, HOLDING_TRAILING_HORIZON,
)
from app.backtest.scanner import StockScannerService
from app.jev.prospective_incremental_s22 import _market_days,_market_row
from app.prospective.models import digest_json
from app.strategy.models import StrategyName
from .research_manifest import require
from .research_performance import _open,_matches_open,ARMS

VERSION="MASTER_P4_TRADE_REFERENCE_V1"
SLOTS=15  # 5 top + 10 additional, equal budget in both arms.
HORIZON=20


class FrozenExitRegistry(ProductionExitPolicyRegistry):
    """Only a copied mapping is resolved. No file lookup after construction."""
    def __init__(self,mapping):
        self.mapping=deepcopy(mapping)

    def ensure_mapping(self):
        return deepcopy(self.mapping)

    def activate_from_latest_validation(self,**kwargs):
        raise RuntimeError("RESEARCH_EXIT_ACTIVATION_FORBIDDEN")


def read_exit_mapping(runtime_dir):
    registry=ProductionExitPolicyRegistry(runtime_dir=runtime_dir)
    mapping=registry.load_mapping()
    require(mapping is not None or not registry.mapping_path.exists(),
            "RESEARCH_EXIT_MAPPING_INVALID","기존 종료 정책 파일 형식 오류")
    return {"mapping":mapping,"mapping_hash":digest_json(mapping),
            "basis":"EXISTING_MAPPING_READ_ONLY" if mapping is not None else "SAFE_BASELINE_FALLBACK_NO_MAPPING"}


def _history(conn,market,ticker,first,last):
    bounds=(market,first.strftime("%Y%m%d"),last.strftime("%Y%m%d"))
    stocks=conn.execute("SELECT bas_dd,row_json FROM stock_daily WHERE market=? AND bas_dd>=? AND bas_dd<=? AND stock_code=? ORDER BY bas_dd",(*bounds,ticker)).fetchall()
    indices=conn.execute("SELECT bas_dd,row_json FROM main_index_daily WHERE market=? AND bas_dd>=? AND bas_dd<=? ORDER BY bas_dd",bounds).fetchall()
    def rows(source,stock):
        result=[]
        for dd,raw in source:
            r=json.loads(raw)
            require(isinstance(r,dict) and str(r.get("date"))==dd and (not stock or str(r.get("code"))==ticker),
                    "RESEARCH_TRADE_HISTORY_INVALID","과거 입력 식별 오류")
            result.append(r)
        return result
    return rows(stocks,True),rows(indices,False)


def _state(status,**kwargs):
    return {"status":status,"trade":None,**kwargs}


def simulate_candidate(conn,scanner,pin,candidate,signal,endpoint,cost_pct,registry):
    if candidate.get("action")!="ENTRY_CANDIDATE":
        return _state("NOT_ENTRY_CANDIDATE")
    if candidate.get("risk_warning") is not False:
        return _state("RISK_NOT_CLEAR")
    strategy=StrategyName(candidate["strategy"])
    resolution=registry.resolve(strategy)
    if resolution.holding_policy==HOLDING_TRAILING_HORIZON:
        return _state("EXIT_HORIZON_UNSUPPORTED",exit_policy=resolution.to_dict())
    market,ticker=candidate["market"],candidate["ticker"]
    first=signal-timedelta(days=StockScannerService.FAST_HISTORY_CALENDAR_DAYS)
    history,indices=_history(conn,market,ticker,first,signal)
    if not history or str(history[-1]["date"])!=signal.strftime("%Y%m%d"):
        return _state("SIGNAL_HISTORY_MISSING")
    # Rebuild using only signal-day-or-earlier data and the exact arm pin.
    quick=scanner._quick_current_candidate(market=market,latest_date=signal.strftime("%Y%m%d"),
        row=history[-1],stock_rows=history,index_rows=indices,sector_input=None,selection_policy_pin=pin)
    rebuilt=scanner._current_candidate(quick) if quick is not None else None
    if not rebuilt or any(rebuilt.get(k)!=candidate.get(k) for k in
            ("action","strategy","candidate_state","entry_risk_guide","current_price")) or (rebuilt.get("risk") or {}).get("warning") is not False:
        return _state("SIGNAL_PARITY_MISMATCH")
    config=BacktestConfig(code=ticker,market=market,start_date=signal.isoformat(),end_date=endpoint.isoformat(),
                          max_holding_days=HORIZON,round_trip_cost_pct=cost_pct)
    frozen=scanner.engine._signal_snapshot(stock_rows=history,index_rows=indices,index=len(history)-1,
        config=config,sector_input=None,allowed_strategies=scanner._allowed_strategy_names(pin))
    if not frozen or frozen.get("risk_gate_active") or (frozen.get("audit_context") or {}).get("future_data_used") is not False:
        return _state("SIGNAL_RISK_OR_TIME_UNVERIFIED")
    evaluation=frozen["evaluations"].get(strategy.value)
    if evaluation is None:
        return _state("STRATEGY_EVALUATION_MISSING")
    frozen["strategy_score"]=int(evaluation.score)
    frozen["strategy_eligible"]=bool(evaluation.eligible)
    future=_market_days(conn,market,signal,endpoint)
    if len(future)!=HORIZON or future[-1][0]!=endpoint:
        return _state("FUTURE_PATH_UNAVAILABLE")
    raw=[_market_row(conn,market,ticker,d) for d,_ in future]
    # Require complete valid tradable OHLC path, even when a simulated early
    # exit could occur. Missing paths remain unknown, not a lucky exclusion.
    if any(_open(r,d,ticker) is None for r,(d,_) in zip(raw,future)):
        return _state("FUTURE_PATH_UNAVAILABLE")
    opening=_open(raw[0],future[0][0],ticker)
    match=_matches_open(candidate.get("entry_risk_guide"),opening)
    if match is not True:
        return _state("ENTRY_RULE_UNAVAILABLE" if match is None else "NEXT_OPEN_RULE_NOT_MET")
    bars=history+[json.loads(r) for r in raw]
    engine=ProductionExitPolicyEngine(scanner.engine,registry=registry)
    trade,exit_index,selected=engine.simulate_trade(signal=frozen,stock_rows=bars,config=config,strategy=strategy)
    if trade is None:
        return _state("RISK_PLAN_OR_EXECUTION_UNAVAILABLE",exit_policy=selected.to_dict())
    record=trade.to_dict()
    entry_date=str(record["entry_date"]).replace("-","")
    exit_date=str(record["exit_date"]).replace("-","")
    if (entry_date!=future[0][0].strftime("%Y%m%d") or exit_date<entry_date or
            exit_date>endpoint.strftime("%Y%m%d") or exit_index is None or
            record.get("exit_reason")=="END_OF_DATA" or not all(math.isfinite(float(record[k])) for k in
            ("entry_price","exit_price","gross_return_pct","net_return_pct"))):
        return _state("TRADE_BOUNDARY_UNVERIFIED")
    return {"status":"HYPOTHETICAL_CLOSED","trade":record,"exit_policy":selected.to_dict(),
            "same_day_order_assumed":record.get("exit_reason")=="STOP_SAME_DAY_PRIORITY",
            "signal_input_hash":digest_json({"stock":history,"index":indices}),
            "future_path_hash":digest_json([[d.isoformat(),r] for (d,_),r in zip(future,raw)])}


def basket(rows,capital,cost_pct):
    """Fixed slots, integer shares, cost reserved before entry; no reinvestment."""
    require(type(capital) in (int,float) and math.isfinite(capital) and 0<capital<=1e12,
            "RESEARCH_CAPITAL_INVALID","양의 가상 자본을 지정하세요.")
    require(type(cost_pct) in (int,float) and math.isfinite(cost_pct) and 0<=cost_pct<=10,
            "RESEARCH_COST_INVALID","비용 가정 오류")
    require(len(rows)<=SLOTS,"RESEARCH_BASKET_LIMIT","반환 후보 수 초과")
    budget=Decimal(str(capital))/SLOTS
    cost=Decimal(str(cost_pct))/100
    pnl=Decimal(0);invested=Decimal(0);trades=0;unknown=0
    details=[]
    no_entry={"NOT_ENTRY_CANDIDATE","RISK_NOT_CLEAR","NEXT_OPEN_RULE_NOT_MET"}
    for row in rows:
        detail={**row,"quantity":None,"hypothetical_pnl":None}
        if row["status"]=="HYPOTHETICAL_CLOSED":
            t=row["trade"]
            entry=Decimal(str(t["entry_price"]));exit=Decimal(str(t["exit_price"]))
            require(entry>0 and exit>0,"RESEARCH_TRADE_PRICE_INVALID","가상 거래 가격 오류")
            quantity=int(budget/(entry*(1+cost)))
            if quantity:
                amount=entry*quantity
                fee=amount*cost
                profit=(exit-entry)*quantity-fee
                pnl+=profit;invested+=amount+fee;trades+=1
                detail.update(quantity=quantity,hypothetical_pnl=float(profit),reserved_cost=float(fee))
            else:
                detail.update(status="INSUFFICIENT_SLOT_CAPITAL",quantity=0,hypothetical_pnl=0)
        elif row["status"] in no_entry:
            detail.update(quantity=0,hypothetical_pnl=0)
        else:
            unknown+=1
        details.append(detail)
    require(invested<=Decimal(str(capital)),"RESEARCH_CAPITAL_EXCEEDED","가상 예산 초과")
    # Do not imply missing trades held cash. Only explicitly known no-entry
    # slots and unused slots are cash; the full basket stays unknown otherwise.
    return {"capital":capital,"slot_count":SLOTS,"returned":len(rows),"trades":trades,
            "unknown_slots":unknown,"states":dict(Counter(r["status"] for r in details)),
            "known_reserved_capital":float(invested),
            "known_partial_pnl":float(pnl),
            "basket_net_pct":round(float(pnl/Decimal(str(capital))*100),4) if not unknown else None,
            "portfolio_drawdown_pct":None,"rows":details}


def summarize_baskets(days):
    values=[]
    for row in days:
        if row["status"]!="AVAILABLE":
            continue
        a,b=(row["arms"][arm]["basket_net_pct"] for arm in ARMS)
        if a is not None and b is not None:
            values.append(b-a)
    return {"paired_complete_baskets":len(values),
            "mean_paired_basket_delta_pp":round(sum(values)/len(values),4) if values else None,
            "portfolio_max_drawdown_pct":None,"verified_net_delta_pp":None,
            "independent_trials_verified":False}
