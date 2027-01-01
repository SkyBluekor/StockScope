"""Descriptive P3 investigation hypotheses, never a causal or promotion verdict.

One capture/market/horizon/role is one comparison context. No independent-day
claim, outcome-based sample selection, current news, or historical reconstruction.
"""
from __future__ import annotations

from collections import Counter
from fractions import Fraction
import math

from .models import digest_json

VERSION = "P3_DIAGNOSIS_V1"
RETURNED = {"RETURNED_TOP", "RETURNED_MORE"}
UNEVALUATED = {"QUICK_LIMIT_UNEVALUATED", "DEEP_LIMIT_UNEVALUATED",
               "QUICK_NO_RESULT", "DEEP_NO_RESULT"}


def _number(v):
    return type(v) in (int,float) and math.isfinite(v)


def _ref(c):
    return {k:c.get(k) for k in ("market","ticker","role","reason","action","sample_index",
        "raw_close_pct","market_close_pct","market_excess_pp","target_date",
        "revision_id","evidence_hash","member_hash")}


def _weight(c):
    n,d=c.get("inclusion_num"),c.get("inclusion_den")
    if type(n) is not int or type(d) is not int or not 0<n<=d:
        raise ValueError("DIAGNOSIS_WEIGHT_INVALID")
    return Fraction(d,n)


def _pattern(c):
    stock,market,excess=(c.get(k) for k in ("raw_close_pct","market_close_pct","market_excess_pp"))
    if not all(_number(v) for v in (stock,market,excess)) or abs(stock-market-excess)>0.00021:
        raise ValueError("DIAGNOSIS_PRICE_INCONSISTENT")
    if stock<0 and market<0 and excess>=0:
        return "DECLINE_WITH_MARKET_NOT_RELATIVE_WEAKNESS"
    if stock<0 and excess<0:
        return "DECLINE_AND_RELATIVE_WEAKNESS"
    if stock>0 and excess>0:
        return "GAIN_AND_RELATIVE_STRENGTH"
    if stock>0:
        return "GAIN_WITHOUT_RELATIVE_STRENGTH"
    return "FLAT_OR_OTHER"


def _investigation(role, support, counter, group):
    # A hypothesis is deliberately not a measured causal effect. Observed
    # outcome signs define the cases; their difference cannot validate a cause.
    if role in RETURNED:
        code="RETURNED_RELATIVE_WEAKNESS_REVIEW"
        question="Review whether frozen strategy, entry or risk conditions explain underperformance."
        alternative="Market regime, sector exposure, price basis, or subsequent events may explain the difference."
        falsifier="Matched pre-decision conditions and independent periods show no persistent weakness."
    elif role in UNEVALUATED:
        code="UNEVALUATED_COVERAGE_REVIEW"
        question="Review whether limited evaluation coverage or missing inputs merit investigation."
        alternative="Unassessed stocks may be ineligible or untradeable; gains do not prove a missed trade."
        falsifier="On the same historical inputs, comparable feasible candidates show no net benefit after costs and displaced capital."
    else:
        code="NONRETURNED_SELECTION_REVIEW"
        question="Review the recorded policy, deep decision, or display limit before investigating a missed opportunity."
        alternative="The filter may have avoided losses elsewhere or excluded an untradeable stock."
        falsifier="Matched feasible candidates fail the predefined risk/cost-adjusted comparison."
    weights=[_weight(c) for c in support+counter]
    observed_weight=sum(weights,Fraction(0))
    support_weight=sum((_weight(c) for c in support),Fraction(0))
    return {"code":code,"question":question,"alternative":alternative,"falsifier":falsifier,
            "evidence_level":"SINGLE_CAPTURE_DESCRIPTIVE","causal_status":"UNTESTED",
            "support_count":len(support),"counterexample_count":len(counter),
            "conditional_weighted_support_share":round(float(support_weight/observed_weight),6) if weights else None,
            "population":group["population"],"sampled":group["sampled"],"eligible":group["eligible"],
            "weighted_coverage":group.get("weighted_coverage"),
            "support_examples":[_ref(c) for c in support[:2]],
            "counterexamples":[_ref(c) for c in counter[:2]],
            "effect_estimate":None,"uncertainty_interval":None,"independent_validation":False,
            "execution_eligible":False,"post_signal_events_status":"NOT_ASSESSED"}


def build_diagnosis(*, run_id, comparisons, units):
    groups=[]
    unavailable=[]
    for entry in comparisons.get("reports",[]):
        cid,report=entry["capture_id"],entry["report"]
        if report.get("status")!="AVAILABLE":
            unavailable.append({"capture_id":cid,"reason":report.get("status","UNKNOWN")})
            continue
        if report.get("version")!="P3_COHORT_RAW_OBSERVATION_V2":
            unavailable.append({"capture_id":cid,"reason":"DIAGNOSIS_SOURCE_VERSION_UNSUPPORTED"})
            continue
        for horizon,data in sorted(report["horizons"].items()):
            by_role={}
            for c in data["cases"]:
                by_role.setdefault((c["market"],c["role"]),[]).append(c)
            seen=set()
            for row in data["market_roles"]:
                key=(row["market"],row["role"])
                if key in seen:
                    raise ValueError("DIAGNOSIS_DUPLICATE_GROUP")
                seen.add(key)
                cases=sorted(by_role.get(key,[]),key=lambda c:c["ticker"])
                if len(cases)!=row["eligible"] or len({c["ticker"] for c in cases})!=len(cases):
                    raise ValueError("DIAGNOSIS_CASE_DENOMINATOR_MISMATCH")
                patterns=Counter(_pattern(c) for c in cases)
                # Include zero and opposite sign as counterexamples. Do not
                # select only successful omissions or failed recommendations.
                def supports(c):
                    return c["market_excess_pp"]<0 if key[1] in RETURNED else c["market_excess_pp"]>0
                support=[c for c in cases if supports(c)]
                counter=[c for c in cases if not supports(c)]
                investigation=_investigation(key[1],support,counter,row)
                investigation["status"]=("NO_ELIGIBLE_OBSERVATIONS" if not cases else
                     "NO_SUPPORT_IN_OBSERVED_SAMPLE" if not support else
                     "INVESTIGATE_NOT_CONFIRMED")
                groups.append({"capture_id":cid,"signal_date":report["signal_date"],
                    "report_hash":report["report_hash"],"market":key[0],"role":key[1],
                    "horizon":horizon,"population":row["population"],"sampled":row["sampled"],
                    "eligible":row["eligible"],"pending":row["pending"],"other_unusable":row["other_unusable"],
                    "patterns":dict(sorted(patterns.items())),"hypothesis":investigation})
            if set(by_role)-seen:
                raise ValueError("DIAGNOSIS_UNKNOWN_CASE_GROUP")
    execution_counts=Counter()
    execution_reasons=Counter()
    for unit in units:
        e=unit["execution"]
        execution_counts[e["category"]]+=1
        execution_reasons.update(e["reasons"])
    body={"version":VERSION,"evaluation_run_id":run_id,
          "status":"DESCRIPTIVE_CASES_AVAILABLE" if any(g["eligible"] for g in groups) else "INSUFFICIENT_EVIDENCE",
          "comparison_status":comparisons["status"],"unavailable_captures":unavailable,
          "groups":groups,"execution_categories":dict(sorted(execution_counts.items())),
          "execution_limitations":dict(sorted(execution_reasons.items())),
          "causal_conclusion_allowed":False,"learning_eligible":False,
          "independent_validation":False,"policy_change_allowed":False,
          "limits":["RAW_PRICE_ONLY","NO_SECTOR_PIT","NO_VERIFIED_EXECUTION",
                    "OUTCOME_DEFINED_CASES_NOT_CAUSAL_EFFECT","NO_INDEPENDENT_DAY_INFERENCE"]}
    return {**body,"diagnosis_hash":digest_json(body)}
