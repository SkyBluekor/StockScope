"""Development-only, paired raw-price observations and explicit cost scenarios.

No portfolio equity curve, verified execution, total-return or causal claim.
All returned candidates and all selected dates stay in the denominator.
"""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from datetime import date
from decimal import Decimal
import json
import math

from app.jev.prospective_incremental_s22 import _db, _market_days, _market_row, _close, _number, _closure_conflicts
from app.market.session_calendar_s21 import unresolved_weekdays
from app.prospective.models import digest_json
from .research_manifest import require
from .research_pair import VERSION as PAIR_VERSION

VERSION="MASTER_P4_DEVELOPMENT_PERFORMANCE_V1"
HORIZONS=(5,10,20)
ARMS=("baseline","candidate")


def cost_contract(cost):
    require(type(cost) in (int,float) and math.isfinite(cost) and 0<=cost<=10,
            "RESEARCH_COST_INVALID","왕복 총비용 가정 0~10%를 명시하세요.")
    return {"round_trip_cost_pct":float(cost),"basis":"USER_SCENARIO_NOT_VERIFIED",
            "method":"NEXT_SESSION_OPEN_IF_FROZEN_RULE_MATCHES_TO_HORIZON_CLOSE_MINUS_COST_PP",
            "stop_target_execution":"NOT_SIMULATED","portfolio_allocation":"NOT_SIMULATED"}


def _pct(a,b):
    return round(float((a/b-1)*100),4)


def _open(raw,day,ticker):
    if _close(raw,day,ticker) is None:
        return None
    row=json.loads(raw)
    o,h,l,c=(_number(row.get(k)) for k in ("open","high","low","close"))
    if not all(v is not None for v in (o,h,l,c)) or not l<=min(o,c)<=max(o,c)<=h:
        return None
    if _number(row.get("volume")) is None:
        return None
    return o


def _matches_open(guide,opening):
    if not isinstance(guide,dict) or not isinstance(guide.get("price_rule"),dict):
        return None
    r=guide["price_rule"]
    kind=str(r.get("kind","")).upper()
    if kind=="RANGE":
        lo,hi=_number(r.get("range_low")),_number(r.get("range_high"))
        return lo<=opening<=hi if lo is not None and hi is not None and lo<=hi else None
    if kind in {"ABOVE","AT_OR_BELOW"}:
        trigger=_number(r.get("trigger_price"))
        if trigger is not None:
            return opening>=trigger if kind=="ABOVE" else opening<=trigger
    return None


def _observe(conn,candidate,signal,endpoint,market_rows,cost):
    ticker,market=candidate["ticker"],candidate["market"]
    refday,refindex=market_rows[0]
    future=market_rows[1:]
    raw=[_market_row(conn,market,ticker,d) for d,_ in market_rows]
    closes=[_close(r,d,ticker) for r,(d,_) in zip(raw,market_rows)]
    source_hash=digest_json({"signal":signal.isoformat(),"ticker":ticker,"market":market,
                    "sessions":[[d.isoformat(),idx,r] for (d,idx),r in zip(market_rows,raw)]})
    result={}
    for h in HORIZONS:
        evidence={"status":"PATH_UNAVAILABLE","target_date":None,"raw_close_pct":None,
             "market_excess_pp":None,"close_path_max_drawdown_pct":None,
             "scenario":{"status":"NOT_ASSESSED","gross_pct":None,"net_pct":None,
                         "adverse_close_from_entry_pct":None}}
        result[str(h)]=evidence
        if len(future)<h or any(v is None for v in closes[:h+1]):
            continue
        end=future[h-1][0]
        ref=_number(json.loads(refindex)["close"])
        idx=_number(json.loads(future[h-1][1])["close"])
        change=_pct(closes[h],closes[0])
        peak=closes[0]
        dd=0.0
        for v in closes[1:h+1]:
            peak=max(peak,v)
            dd=max(dd,-_pct(v,peak))
        evidence.update(status="RAW_OBSERVED",target_date=end.isoformat(),raw_close_pct=change,
                        market_excess_pp=round(change-_pct(idx,ref),4),close_path_max_drawdown_pct=dd)
        scenario=evidence["scenario"]
        if candidate.get("action")!="ENTRY_CANDIDATE":
            scenario["status"]="NOT_ENTRY_CANDIDATE"
            continue
        if candidate.get("risk_warning") is not False:
            scenario["status"]="RISK_NOT_CLEAR"
            continue
        opening=_open(raw[1],future[0][0],ticker)
        if opening is None:
            scenario["status"]="NEXT_OPEN_UNAVAILABLE"
            continue
        match=_matches_open(candidate.get("entry_risk_guide"),opening)
        if match is None:
            scenario["status"]="ENTRY_RULE_UNAVAILABLE"
            continue
        if not match:
            scenario["status"]="NEXT_OPEN_RULE_NOT_MET"
            continue
        gross=_pct(closes[h],opening)
        scenario.update(status="HYPOTHETICAL_FIXED_EXIT",gross_pct=gross,
                        net_pct=round(gross-cost["round_trip_cost_pct"],4),
                        adverse_close_from_entry_pct=max(0.0,-min(_pct(v,opening) for v in closes[1:h+1])))
    return {"market":market,"ticker":ticker,"group":candidate["group"],"action":candidate.get("action"),
            "strategy":candidate["strategy"],"path_hash":source_hash,"windows":result}


def observe_pair(pair,market_db,cost):
    require(pair.get("version")==PAIR_VERSION and pair.get("status")=="PAIRED_DECISION_REPLAY_REFERENCE"
            and pair.get("report_hash")==digest_json({k:v for k,v in pair.items() if k!="report_hash"}),
            "RESEARCH_PAIR_INVALID","비교 결과 지문 불일치")
    signal=date.fromisoformat(pair["signal"]["signal_date"])
    endpoint=date.fromisoformat(pair["signal"]["last_label_date"])
    require(signal<endpoint,"RESEARCH_LABEL_BOUNDARY_INVALID","관측 경계 오류")
    with closing(_db(market_db)) as conn:
        markets={}
        for m in ("KOSPI","KOSDAQ"):
            rows=_market_days(conn,m,signal.fromordinal(signal.toordinal()-1),endpoint)
            require(len(rows)==21 and rows[0][0]==signal and rows[-1][0]==endpoint
                    and not unresolved_weekdays(signal,endpoint,[d for d,_ in rows[1:]])
                    and not _closure_conflicts(conn,m,signal.fromordinal(signal.toordinal()-1),endpoint),
                    "RESEARCH_OBSERVATION_CALENDAR_INVALID","20거래일 관측 경계 불일치")
            markets[m]=rows
        require([d for d,_ in markets["KOSPI"]]==[d for d,_ in markets["KOSDAQ"]],
                "RESEARCH_OBSERVATION_CALENDAR_INVALID","시장별 관측 거래일 불일치")
        arms={arm:[_observe(conn,c,signal,endpoint,markets[c["market"]],cost)
                   for c in pair[arm]["candidates"]] for arm in ARMS}
    body={"pair":pair,"observations":arms,"cost":cost}
    return {**body,"observation_hash":digest_json(body)}


def _mean(values):
    return round(sum(values)/len(values),4) if values else None


def summarize(days):
    # Equal weight to each eligible *signal day*, not the number of returned
    # tickers. Overlapping forward windows are not independent trials.
    result={}
    for h in map(str,HORIZONS):
        groups={}
        paired={"raw":[],"scenario":[]}
        for arm in ARMS:
            raw,excess,scenario,drawdowns,adverse=[],[],[],[],[]
            raw_states=Counter();scenario_states=Counter()
            daily={}
            total=0
            for day in days:
                key=day["pair"]["signal"]["signal_date"]
                windows=[r["windows"][h] for r in day["observations"][arm]]
                total+=len(windows)
                raw_states.update(w["status"] for w in windows)
                scenario_states.update(w["scenario"]["status"] for w in windows)
                a=[w for w in windows if w["status"]=="RAW_OBSERVED"]
                s=[w["scenario"] for w in windows if w["scenario"]["status"]=="HYPOTHETICAL_FIXED_EXIT"]
                # Do not turn an empty list or missing path into zero return.
                # Raw day means require all returned paths present.
                raw_day=_mean([w["raw_close_pct"] for w in a]) if a and len(a)==len(windows) else None
                ex_day=_mean([w["market_excess_pp"] for w in a]) if raw_day is not None else None
                # Scenario means are conditional on qualifying hypothetical
                # opens; denominator differs from an invested portfolio.
                sc_day=_mean([w["net_pct"] for w in s])
                if raw_day is not None:
                    raw.append(raw_day);excess.append(ex_day)
                if sc_day is not None:
                    scenario.append(sc_day)
                drawdowns.extend(w["close_path_max_drawdown_pct"] for w in a)
                adverse.extend(w["adverse_close_from_entry_pct"] for w in s)
                daily[key]={"raw":raw_day,"scenario":sc_day}
            groups[arm]={"returned":total,"raw_states":dict(raw_states),"scenario_states":dict(scenario_states),
                "complete_raw_signal_days":len(raw),"conditional_scenario_signal_days":len(scenario),
                "mean_daily_raw_pct":_mean(raw),"mean_daily_excess_pp":_mean(excess),
                "mean_daily_conditional_net_pct":_mean(scenario),
                "worst_single_stock_close_path_drawdown_pct":max(drawdowns,default=None),
                "worst_single_stock_adverse_close_pct":max(adverse,default=None),"daily":daily}
        for key in groups["baseline"]["daily"]:
            for metric in paired:
                a=groups["baseline"]["daily"][key][metric];b=groups["candidate"]["daily"][key][metric]
                if a is not None and b is not None:
                    paired[metric].append(round(b-a,4))
        result[h]={"arms":groups,"paired_raw_days":len(paired["raw"]),
                   "paired_raw_delta_pp":_mean(paired["raw"]),
                   "paired_conditional_scenario_days":len(paired["scenario"]),
                   "paired_conditional_scenario_delta_pp":_mean(paired["scenario"]),
                   "portfolio_max_drawdown_pct":None,"verified_net_delta_pp":None}
    return result


def development_schedule(manifest,plan):
    require(plan.get("plan_hash")==digest_json({k:v for k,v in plan.items() if k!="plan_hash"})
            and plan.get("manifest_id")==manifest["id"] and plan.get("manifest_hash")==manifest["manifest_hash"]
            and plan.get("development_status")=="CALENDAR_SPLIT_READY"
            and plan.get("holdout",{}).get("calendar") is None,
            "RESEARCH_SPLIT_NOT_READY","개발 전용 검증 구간 확인 필요")
    dates=[s["signal_date"] for f in plan["folds"] for s in f["test"]["signals"]]
    require(dates==sorted(set(dates)) and bool(dates),"RESEARCH_BATCH_RANGE_INVALID","검증일 중복 또는 누락")
    return dates


def batch_report(manifest,plan,source_hash,cost,expected,offset,attempts):
    require(expected==development_schedule(manifest,plan)
            and cost==cost_contract(cost["round_trip_cost_pct"]),
            "RESEARCH_BATCH_CONTRACT_INVALID","개발 일정 또는 비용 계약 불일치")
    require(expected==sorted(set(expected)) and type(offset) is int and 0<=offset<len(expected)
            and 0<len(attempts)<=len(expected)-offset,"RESEARCH_BATCH_RANGE_INVALID","검증일 범위 오류")
    require([a["signal_date"] for a in attempts]==expected[offset:offset+len(attempts)],
            "RESEARCH_BATCH_COVERAGE_INVALID","검증일 누락 또는 순서 오류")
    days=[]
    for a in attempts:
        if a["status"]!="AVAILABLE":
            continue
        o=a["result"]
        require(o["observation_hash"]==digest_json({k:v for k,v in o.items() if k!="observation_hash"})
                and o["pair"]["signal"]["signal_date"]==a["signal_date"]
                and o["pair"]["manifest_hash"]==manifest["manifest_hash"]
                and o["pair"]["manifest_id"]==manifest["id"]
                and o["pair"]["plan_hash"]==plan["plan_hash"] and o["cost"]==cost,
                "RESEARCH_BATCH_EVIDENCE_INVALID","검증 결과 연결 오류")
        days.append(o)
    next_offset=offset+len(attempts)
    body={"version":VERSION,"manifest_id":manifest["id"],"manifest_hash":manifest["manifest_hash"],
          "plan_hash":plan["plan_hash"],"development_plan":plan,"development_source_hash":source_hash,"cost":cost,
          "expected_signal_dates":expected,"offset":offset,"next_offset":next_offset if next_offset<len(expected) else None,
          "attempts":attempts,"available_signal_days":len(days),"expected_signal_day_count":len(expected),
          "status":"DEVELOPMENT_REFERENCE_ONLY","metrics":summarize(days),
          "complete_schedule":offset==0 and next_offset==len(expected),
          "minimum_signal_days":manifest["criteria"]["minimum_signal_days"],
          "decision":"INSUFFICIENT_VERIFIED_EVIDENCE","holdout_accessed":False,
          "learning_eligible":False,"production_change_allowed":False,
          "limitations":["CURRENT_LOCAL_VINTAGE","CONDITIONAL_SCENARIO_NOT_ACTUAL_FILL",
                         "NO_STOP_TARGET_OR_PORTFOLIO_SIMULATION","OVERLAPPING_LABELS_NOT_INDEPENDENT",
                         "COST_ASSUMPTION_NOT_VERIFIED","NO_HOLDOUT_OR_SHADOW_VALIDATION"]}
    return {**body,"report_hash":digest_json(body)}


def merge_pages(manifest,plan,pages):
    require(bool(pages),"RESEARCH_BATCH_EMPTY","저장된 페이지 필요")
    pages=sorted(pages,key=lambda p:p["offset"])
    first=pages[0]
    require(first["manifest_id"]==manifest["id"] and first["manifest_hash"]==manifest["manifest_hash"]
            and first["plan_hash"]==plan["plan_hash"],"RESEARCH_BATCH_PAGE_MISMATCH","연구 식별자 불일치")
    expected=first["expected_signal_dates"]
    attempts=[]
    for p in pages:
        require(p.get("version")==VERSION and p.get("report_hash")==digest_json({k:v for k,v in p.items() if k!="report_hash"})
                and all(p[k]==first[k] for k in ("manifest_id","manifest_hash","plan_hash","development_source_hash","cost","expected_signal_dates"))
                and p["offset"]==len(attempts),
                "RESEARCH_BATCH_PAGE_MISMATCH","페이지 중복·누락 또는 입력 판본 불일치")
        attempts.extend(p["attempts"])
    return batch_report(manifest,plan,first["development_source_hash"],first["cost"],expected,0,attempts)
