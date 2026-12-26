"""P3 descriptive, revision-bound comparison report for one canonical capture.

This is not a trade evaluation or a trained model. Only currently matched saved
P1 observations enter numerical summaries. Nonresponse stays in the denominator.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from fractions import Fraction
import math
from pathlib import Path
from typing import Any

from app.prospective.comparison_observation import evaluate_comparison_capture
from app.prospective.decision_ledger import ROLES
from app.prospective.models import digest_json

VERSION = "P3_COHORT_RAW_OBSERVATION_V2"
HORIZONS = ("5d", "10d", "20d")
RETURNED = {"RETURNED_TOP", "RETURNED_MORE"}


def _base(status: str, **extra) -> dict:
    return {"version": VERSION, "status": status, "read_only": True,
            "db_writes": 0, "provider_calls": 0, "basis": "RAW_CLOSE_ONLY",
            "corporate_action_adjustment_verified": False,
            "sector_comparison_available": False, "execution_performance_available": False,
            "actual_holdings_performance_available": False,
            "learning_eligible": False, "policy_change_allowed": False, **extra}


def _number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _state(window):
    state = window["status"]
    if state != "OBSERVED":
        return state
    if window.get("saved_revision_id") is None:
        return "REVISION_CHANGED_OR_UNSAVED" if window.get("latest_saved_revision_id") else "OBSERVED_UNSAVED"
    if window.get("saved_revision_id") != window.get("latest_saved_revision_id"):
        return "REVISION_CHANGED_OR_UNSAVED"
    v = [window.get(k) for k in ("signal_close_change_pct", "market_close_change_pct", "excess_close_change_pp")]
    if not all(_number(x) for x in v) or abs(v[0]-v[1]-v[2])>0.00021:
        return "PRICE_METRIC_INVALID"
    if window.get("missing_intermediate_stock_bars") != 0:
        return "INTERMEDIATE_BAR_MISSING"
    if not window.get("evidence_hash"):
        return "EVIDENCE_HASH_MISSING"
    return "SAVED_RAW_OBSERVATION"


def _metrics(rows, horizon, population):
    counts = Counter()
    known = []
    sampled_weight = Fraction(0)
    for member, weight in rows:
        sampled_weight += weight
        w = member["windows"][horizon]
        state = _state(w)
        counts[state] += 1
        if state == "SAVED_RAW_OBSERVATION":
            known.append((w, weight))
    total_weight = sum((weight for _, weight in known), Fraction(0))
    def weighted(key):
        return round(sum(w[key]*float(weight) for w,weight in known)/float(total_weight),4) if known else None
    def plain(key):
        return round(sum(w[key] for w,_ in known)/len(known),4) if known else None
    # The full sampled weights must reproduce the stratum denominators.
    # Partial complete-case estimates are conditional, not full population means.
    complete = len(known)==len(rows) and bool(rows)
    return {
        "population":population, "sampled":len(rows), "eligible":len(known),
        "pending":counts.get("AWAITING_FUTURE_DAYS",0),
        "other_unusable":len(rows)-len(known)-counts.get("AWAITING_FUTURE_DAYS",0),
        "states":dict(sorted(counts.items())),
        "weighted_observed_population":round(float(total_weight),4),
        "weighted_coverage":round(float(total_weight/sampled_weight),6) if sampled_weight else None,
        "mean_raw_close_pct":plain("signal_close_change_pct"),
        "mean_market_excess_pp":plain("excess_close_change_pp"),
        "weighted_complete_case_raw_pct":weighted("signal_close_change_pct"),
        "weighted_complete_case_excess_pp":weighted("excess_close_change_pp"),
        "full_population_estimate_available":complete,
        "effective_sample_size":round(float(total_weight**2/sum((w**2 for _,w in known),Fraction(0))),4) if known else None,
        "above_market":sum(w["excess_close_change_pp"]>0 for w,_ in known),
        "below_market":sum(w["excess_close_change_pp"]<0 for w,_ in known),
        "equal_market":sum(w["excess_close_change_pp"]==0 for w,_ in known),
        "independent_signal_days":1 if known else 0,
    }


def summarize_comparison(observation: dict) -> dict:
    if observation.get("status") != "AVAILABLE":
        return _base(observation.get("status","SOURCE_UNAVAILABLE"), horizons={})
    try:
        summary=observation["summary"]
        members=observation["members"]
        strata={}
        for s in summary["strata"]:
            key=(s["market"],s["role"],s["reason"])
            N,b,n=(s[k] for k in ("N","b","n"))
            if key in strata or key[0] not in {"KOSPI","KOSDAQ"} or key[1] not in ROLES or not all(type(v) is int for v in (N,b,n)) or not (N>0 and 0<=b<=N and 0<=n<=N-b) or (N>b and n==0):
                raise ValueError("INVALID_STRATUM")
            strata[key]=(N,b,n)
        if sum(x[0] for x in strata.values())!=summary["population_count"] or len(members)!=summary["sampled_count"]:
            raise ValueError("POPULATION_MISMATCH")
        grouped=defaultdict(list)
        seen=set()
        for m in members:
            identity=(m["market"],m["ticker"])
            key=(m["market"],m["role"],m["reason"])
            num,den=m["inclusion_num"],m["inclusion_den"]
            if identity in seen or key not in strata or type(num) is not int or type(den) is not int or not 0<num<=den:
                raise ValueError("MEMBER_IDENTITY_OR_WEIGHT")
            seen.add(identity)
            grouped[key].append((m,Fraction(den,num)))
        for key,(N,b,n) in strata.items():
            group=grouped[key]
            if len(group)!=b+n or sum((w for _,w in group),Fraction(0))!=N:
                raise ValueError("WEIGHT_MASS_MISMATCH")
            expected=Counter({Fraction(1):b})
            if n:
                expected[Fraction(N-b,n)]+=n
            if Counter(w for _,w in group)!=+expected:
                raise ValueError("WEIGHT_DESIGN_MISMATCH")
        role_totals=Counter()
        for (_,role,_),(N,_,_) in strata.items():
            role_totals[role]+=N
        if dict(role_totals)!=summary["role_counts"]:
            raise ValueError("ROLE_COUNT_MISMATCH")
        horizons={}
        evidence=[]
        for horizon in HORIZONS:
            roles=[]
            for market,role in sorted({(m,r) for m,r,_ in strata}):
                keys=[k for k in strata if k[:2]==(market,role)]
                rows=[row for k in keys for row in grouped[k]]
                roles.append({"market":market,"role":role,**_metrics(rows,horizon,sum(strata[k][0] for k in keys))})
            all_rows=[row for key in sorted(strata) for row in grouped[key]]
            groups={}
            for name, selected in (("returned",RETURNED),("not_returned",set(ROLES)-RETURNED)):
                keys=[k for k in strata if k[1] in selected]
                groups[name]=_metrics([row for k in keys for row in grouped[k]],horizon,sum(strata[k][0] for k in keys))
            cases=[]
            for m,w in all_rows:
                window=m["windows"][horizon]
                state=_state(window)
                evidence.append({"market":m["market"],"ticker":m["ticker"],"role":m["role"],
                    "member_hash":m["member_hash"],"horizon":horizon,"status":state,
                    "revision":window.get("saved_revision_id"),"latest_revision":window.get("latest_saved_revision_id"),
                    "evidence_hash":window.get("evidence_hash")})
                if state!="SAVED_RAW_OBSERVATION":
                    continue
                excess=window["excess_close_change_pp"]
                if m["role"] in RETURNED:
                    label="RETURNED_ABOVE_MARKET" if excess>0 else "RETURNED_BELOW_MARKET" if excess<0 else "MARKET_EQUAL"
                elif m["role"] in {"QUICK_LIMIT_UNEVALUATED","DEEP_LIMIT_UNEVALUATED","QUICK_NO_RESULT","DEEP_NO_RESULT"}:
                    label="UNEVALUATED_ABOVE_MARKET" if excess>0 else "UNEVALUATED_BELOW_MARKET" if excess<0 else "MARKET_EQUAL"
                else:
                    label="NONRETURNED_ABOVE_MARKET" if excess>0 else "NONRETURNED_BELOW_MARKET" if excess<0 else "MARKET_EQUAL"
                cases.append({"market":m["market"],"ticker":m["ticker"],"name":m.get("name"),
                    "role":m["role"],"reason":m["reason"],"action":m.get("action"),"sample_index":m.get("sample_index"),
                    "classification":label,"raw_close_pct":window["signal_close_change_pct"],
                    "market_close_pct":window["market_close_change_pct"],
                    "market_excess_pp":excess,"revision_id":window["saved_revision_id"],"evidence_hash":window["evidence_hash"],
                    "member_hash":m["member_hash"],"target_date":window.get("target_date"),
                    "inclusion_num":m["inclusion_num"],"inclusion_den":m["inclusion_den"],
                    "causal_status":"UNTESTED","execution_status":"NOT_ASSESSED"})
            horizons[horizon]={"groups":groups,"market_roles":roles,"cases":cases,
                "all":_metrics(all_rows,horizon,summary["population_count"])}
        report={"capture_id":observation["capture_id"],"ledger_hash":observation["ledger_hash"],
                "signal_date":summary["signal_date"],"as_of_eod":observation["as_of_eod"],
                "population":summary["population_count"],"sampled":summary["sampled_count"],
                "horizons":horizons}
        return _base("AVAILABLE",**report,report_hash=digest_json({"version":VERSION,"report":report,"references":evidence}),
                     evidence_references=evidence,stored_report=False,
                     limitations=["SINGLE_SIGNAL_DAY","RAW_CLOSE_NOT_TOTAL_RETURN","EXECUTION_NOT_ASSESSED",
                                  "SECTOR_PIT_UNVERIFIED","COMPLETE_CASE_NOT_CAUSAL"])
    except (ValueError,KeyError,TypeError,ArithmeticError,AttributeError):
        return _base("COHORT_EVIDENCE_INVALID",horizons={})


def comparison_cohort_report(simulation_db: Path, market_db: Path, *, capture_id: str) -> dict:
    return summarize_comparison(evaluate_comparison_capture(simulation_db,market_db,capture_id=capture_id))
