from copy import deepcopy
import pytest
from app.prospective.diagnosis import build_diagnosis
from app.prospective.models import digest_json


def case(ticker,role,stock,market,den=1):
    return {"ticker":ticker,"market":"KOSPI","role":role,"reason":"frozen_reason",
            "raw_close_pct":stock,"market_close_pct":market,"market_excess_pp":stock-market,
            "inclusion_num":1,"inclusion_den":den,"revision_id":int(ticker),"evidence_hash":"e"*64,
            "member_hash":"m"*64,"target_date":"2026-12-09"}


def group(role,pop,sampled,eligible,pending=0,other=0):
    return {"market":"KOSPI","role":role,"population":pop,"sampled":sampled,
            "eligible":eligible,"pending":pending,"other_unusable":other,
            "weighted_coverage":eligible/sampled if sampled else None}


def fixture():
    rows=[
        case("000001","RETURNED_TOP",-2,-5),
        case("000002","RETURNED_TOP",-8,-5),
        case("000003","RETURNED_TOP",1,-5),
        case("000004","QUICK_LIMIT_UNEVALUATED",5,2,9),
        case("000005","QUICK_LIMIT_UNEVALUATED",-1,2,1),
        case("000006","POLICY_EXCLUDED",1,2),
    ]
    groups=[group("RETURNED_TOP",3,3,3),group("QUICK_LIMIT_UNEVALUATED",10,2,2),
            group("POLICY_EXCLUDED",2,2,1,0,1),group("RETURNED_MORE",1,1,0,1)]
    report={"status":"AVAILABLE","version":"P3_COHORT_RAW_OBSERVATION_V2",
            "signal_date":"2026-12-02","report_hash":"h","horizons":{
            "5d":{"cases":rows,"market_roles":groups}}}
    return {"status":"CAPTURE_REFERENCES_FROZEN","reports":[{"capture_id":"cap","report":report}]}


def test_diagnosis_distinguishes_market_decline_and_relative_weakness():
    source=fixture()
    before=deepcopy(source)
    result=build_diagnosis(run_id="run",comparisons=source,units=[])
    assert source==before
    assert result["status"]=="DESCRIPTIVE_CASES_AVAILABLE"
    assert result["diagnosis_hash"]==digest_json({k:v for k,v in result.items() if k!="diagnosis_hash"})
    top=next(g for g in result["groups"] if g["role"]=="RETURNED_TOP")
    assert top["patterns"]=={"DECLINE_WITH_MARKET_NOT_RELATIVE_WEAKNESS":1,
        "DECLINE_AND_RELATIVE_WEAKNESS":1,"GAIN_AND_RELATIVE_STRENGTH":1}
    hypothesis=top["hypothesis"]
    assert hypothesis["support_count"]==1 and hypothesis["counterexample_count"]==2
    assert hypothesis["support_examples"][0]["ticker"]=="000002"
    assert hypothesis["counterexamples"][0]["ticker"]=="000001"
    assert hypothesis["effect_estimate"] is None
    assert hypothesis["causal_status"]=="UNTESTED"
    assert hypothesis["conditional_weighted_support_share"]==0.333333


def test_unevaluated_is_not_a_rejected_trade_and_pending_is_not_loss():
    result=build_diagnosis(run_id="run",comparisons=fixture(),units=[])
    groups={g["role"]:g for g in result["groups"]}
    h=groups["QUICK_LIMIT_UNEVALUATED"]["hypothesis"]
    assert h["code"]=="UNEVALUATED_COVERAGE_REVIEW"
    assert h["conditional_weighted_support_share"]==0.9
    assert h["execution_eligible"] is False
    assert groups["POLICY_EXCLUDED"]["hypothesis"]["status"]=="NO_SUPPORT_IN_OBSERVED_SAMPLE"
    assert groups["POLICY_EXCLUDED"]["other_unusable"]==1
    assert groups["RETURNED_MORE"]["hypothesis"]["status"]=="NO_ELIGIBLE_OBSERVATIONS"
    assert groups["RETURNED_MORE"]["hypothesis"]["conditional_weighted_support_share"] is None
    assert result["policy_change_allowed"] is False


def test_invalid_denominator_or_prices_are_rejected():
    source=fixture()
    source["reports"][0]["report"]["horizons"]["5d"]["cases"].pop()
    with pytest.raises(ValueError,match="DENOMINATOR"):
        build_diagnosis(run_id="run",comparisons=source,units=[])
    source=fixture()
    source["reports"][0]["report"]["horizons"]["5d"]["cases"][0]["market_excess_pp"]=999
    with pytest.raises(ValueError,match="PRICE_INCONSISTENT"):
        build_diagnosis(run_id="run",comparisons=source,units=[])


def test_legacy_and_missing_sources_are_not_backfilled():
    source=fixture()
    source["reports"][0]["report"]["version"]="P3_COHORT_RAW_OBSERVATION_V1"
    result=build_diagnosis(run_id="run",comparisons=source,units=[])
    assert result["status"]=="INSUFFICIENT_EVIDENCE"
    assert result["groups"]==[]
    assert result["unavailable_captures"][0]["reason"]=="DIAGNOSIS_SOURCE_VERSION_UNSUPPORTED"
