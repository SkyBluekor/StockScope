from copy import deepcopy
import pytest
from app.prospective.frozen_report import build_frozen_reference
from app.prospective.models import digest_json


def fixture():
    sample={"capture_run_id":"cap","sample_index":0,"market":"KOSPI","ticker":"005930",
            "signal_date":"2026-12-02","action":"ENTRY_CANDIDATE","snapshot":{"action":"ENTRY_CANDIDATE"}}
    sample["snapshot_hash"]=digest_json(sample["snapshot"])
    unit={**{k:sample[k] for k in ("capture_run_id","sample_index","market","ticker","signal_date")},
          "split":"HOLDOUT","maturity_status":"MATURE","execution_status":"CLOSED",
          "entry_date":"2026-12-03","exit_date":"2026-12-04","entry_price":100,"exit_price":105,
          "net_return_pct":5,"gross_return_pct":5,"computed_at":"2026-12-05T00:00:00Z"}
    protocol={"spec_hash":"protocol-hash","spec":{"round_trip_cost_pct":0,"fee_pct":0,"tax_pct":0,"slippage_pct":0}}
    return dict(run_id="run",protocol=protocol,samples=[sample],units=[unit],
                capture_reader=lambda cid:{"status":"COMPLETE","completed_at":"2026-12-03T03:06:00Z"},
                comparison_reader=lambda cid,cutoff:{"status":"NOT_RECORDED"},
                observation_cutoff="2026-12-05")


def test_late_capture_and_zero_cost_never_become_verified_execution():
    args=fixture()
    result=build_frozen_reference(**args)
    u=result["units"][0]["execution"]
    assert u["category"]=="SIMULATED_CLOSED_UNVERIFIED"
    assert "ENTRY_NOT_PROVEN_AFTER_CAPTURE" in u["reasons"]
    assert "COST_SCHEDULE_UNVERIFIED" in u["reasons"]
    assert u["hypothetical_net_pct"]==5
    assert u["verified_executable_return_pct"] is None
    assert u["actual_holdings_return_pct"] is None
    assert result["actual_holdings_count"] is None
    assert result["manifest_hash"]==digest_json({k:v for k,v in result.items() if k!="manifest_hash"})
    args["units"][0]["computed_at"]="2026-12-06T00:00:00Z"
    assert build_frozen_reference(**args)["manifest_hash"]==result["manifest_hash"]


def test_pending_and_non_entry_are_not_losses():
    args=fixture()
    args["units"][0].update(execution_status="CENSORED",mark_return_pct=-2)
    u=build_frozen_reference(**args)["units"][0]["execution"]
    assert u["hypothetical_net_pct"] is None
    assert u["hypothetical_open_mark_pct"]==-2
    args["samples"][0]["action"]="WAIT"
    u=build_frozen_reference(**args)["units"][0]["execution"]
    assert u["category"]=="NOT_ENTRY_CANDIDATE"
    assert u["hypothetical_open_mark_pct"] is None


def test_reject_cross_capture_and_identity_mismatch():
    args=fixture()
    args["units"][0]["ticker"]="000660"
    with pytest.raises(ValueError,match="IDENTITY"):
        build_frozen_reference(**args)
    args=fixture()
    args["comparison_reader"]=lambda cid,cutoff:{"status":"AVAILABLE","capture_id":"other"}
    with pytest.raises(ValueError,match="CAPTURE_MISMATCH"):
        build_frozen_reference(**args)


def test_frozen_comparison_manifest_changes_when_evidence_changes():
    args=fixture()
    current={"status":"AVAILABLE","capture_id":"cap","report_hash":"original"}
    args["comparison_reader"]=lambda cid,cutoff:deepcopy(current)
    first=build_frozen_reference(**args)
    current["report_hash"]="corrected"
    second=build_frozen_reference(**args)
    assert first["comparisons"]["reports"][0]["report"]["report_hash"]=="original"
    assert first["manifest_hash"]!=second["manifest_hash"]

def test_diagnosis_is_included_in_manifest_even_without_comparison():
    result=build_frozen_reference(**fixture())
    diagnosis=result["diagnosis"]
    assert diagnosis["status"]=="INSUFFICIENT_EVIDENCE"
    assert diagnosis["execution_categories"]=={"SIMULATED_CLOSED_UNVERIFIED":1}
    assert diagnosis["unavailable_captures"]==[{"capture_id":"cap","reason":"NOT_RECORDED"}]
    assert diagnosis["causal_conclusion_allowed"] is False
    assert result["manifest_hash"]==digest_json({k:v for k,v in result.items() if k!="manifest_hash"})
