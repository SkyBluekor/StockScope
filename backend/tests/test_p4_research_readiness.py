from copy import deepcopy
from datetime import date
from pathlib import Path
import runpy

import pytest

from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchError, VERSION as MANIFEST_VERSION
from app.simulation.research_readiness import assess_readiness
from app.simulation.research_shadow_observation import shadow_report


def rehash(row, key="report_hash", excluded=()):
    row[key] = digest_json({k: v for k, v in row.items() if k not in {key, *excluded}})
    return row


def fixture(tmp_path):
    helpers = runpy.run_path(str(Path(__file__).with_name("test_p4_research_shadow_portfolio.py")))
    db, days, manifest, record, pins = helpers["setup"](tmp_path)
    manifest.update(version=MANIFEST_VERSION, scope="L1_EXISTING_STRATEGY_SUBSET",
                    status="PREREGISTERED_RESEARCH_ONLY", q7_approved=False,
                    production_change_allowed=False)
    manifest["criteria"].update(metric="VERIFIED_COST_ADJUSTED_NET_RETURN_DELTA_PP",
        max_label_horizon_days=20, require_independent_shadow=True, require_same_inputs=True,
        require_verified_costs=True, require_immutable_point_in_time_inputs=True)
    rehash(manifest, "manifest_hash", ("id",))
    record["manifest_hash"] = manifest["manifest_hash"]
    rehash(record, "record_hash")
    obs = shadow_report(manifest, [record], db, days[20], 0)
    port = helpers["run"](db, days, manifest, [record], pins, observation=obs)
    return manifest, days, obs, port


def test_before_holdout_and_no_reports_is_not_rejected_or_adopted(tmp_path):
    m, days, obs, port = fixture(tmp_path)
    result = assess_readiness(m, as_of=date.fromisoformat(m["registered_kst_date"]))
    assert result["holdout_period_ended"] is False
    assert "HOLDOUT_PERIOD_NOT_ENDED" in result["decision_blockers"]
    assert result["reference_screen"] == "NOT_ASSESSABLE"
    assert result["verified_independent_sample_count"] is None
    assert result["decision"] == "INSUFFICIENT_VERIFIED_EVIDENCE"
    assert result["production_change_allowed"] is False


def test_real_report_linkage_mature_count_and_reference_thresholds(tmp_path):
    m, days, obs, port = fixture(tmp_path)
    result = assess_readiness(m, as_of=days[20], observation=obs, portfolio=port)
    assert result["mature_signal_days"] == 1
    assert result["paired_raw_signal_days"] == 1
    assert result["nonoverlapping_raw_windows_reference_count"] == 1
    assert result["changed_mature_projection_days"] == 1
    assert result["reference_checks"]["hypothetical_net_delta"]["observed"] == 0
    assert result["reference_checks"]["hypothetical_candidate_drawdown"]["status"] == "MEETS_REFERENCE_THRESHOLD"
    assert result["reference_screen"] == "REFERENCE_THRESHOLDS_MISSED"
    assert result["confidence_interval_pp"] is None
    assert result["decision"] == "INSUFFICIENT_VERIFIED_EVIDENCE"
    assert result["report_hash"] == digest_json({k: v for k, v in result.items() if k != "report_hash"})


def test_favorable_hypothetical_return_cannot_promote(tmp_path):
    m, days, obs, port = fixture(tmp_path)
    # This intentionally tests a self-rehashed reference artifact, not trusted
    # execution evidence. Integrity alone cannot authorize anything.
    port["arms"]["candidate"]["net_return_pct"] = 50
    port["hypothetical_net_delta_pp"] = 50
    rehash(port)
    result = assess_readiness(m, as_of=days[20], observation=obs, portfolio=port)
    assert result["reference_checks"]["hypothetical_net_delta"]["status"] == "MEETS_REFERENCE_THRESHOLD"
    assert result["decision"] == "INSUFFICIENT_VERIFIED_EVIDENCE"
    assert result["verified_net_delta_pp"] is None
    assert result["learning_eligible"] is False
    assert result["production_change_allowed"] is False


def test_reject_invalid_links_and_evidence_authority_flags(tmp_path):
    m, days, obs, port = fixture(tmp_path)
    with pytest.raises(ResearchError):
        assess_readiness(m, as_of=days[20], portfolio=port)
    with pytest.raises(ResearchError):
        assess_readiness(m, as_of=days[19], observation=obs)
    bad = deepcopy(port)
    bad["source_observation_hash"] = "wrong"
    rehash(bad)
    with pytest.raises(ResearchError):
        assess_readiness(m, as_of=days[20], observation=obs, portfolio=bad)
    bad = deepcopy(port)
    bad["production_change_allowed"] = True
    rehash(bad)
    with pytest.raises(ResearchError):
        assess_readiness(m, as_of=days[20], observation=obs, portfolio=bad)
    bad = deepcopy(port)
    bad["hypothetical_net_delta_pp"] = 999
    rehash(bad)
    with pytest.raises(ResearchError):
        assess_readiness(m, as_of=days[20], observation=obs, portfolio=bad)


def test_observation_only_keeps_portfolio_and_verified_metrics_unknown(tmp_path):
    m, days, obs, port = fixture(tmp_path)
    result = assess_readiness(m, as_of=days[20], observation=obs)
    assert result["reference_checks"]["hypothetical_net_delta"]["status"] == "NOT_ASSESSABLE"
    assert result["reference_screen"] == "NOT_ASSESSABLE"
    assert "HYPOTHETICAL_PORTFOLIO_NOT_AVAILABLE" in result["decision_blockers"]
    assert result["verified_max_drawdown_pct"] is None


def test_readiness_http_reference_only_and_rejects_tampered_report(tmp_path,monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api import strategy_governance as api
    from app.simulation.research_manifest import ResearchManifestStore
    m,days,obs,port=fixture(tmp_path)
    monkeypatch.setattr(ResearchManifestStore,"get",lambda self,ident:m if ident==m["id"] else (_ for _ in ()).throw(ResearchError("RESEARCH_NOT_FOUND","missing")))
    source=tmp_path/"unmodified.db"
    source.write_bytes(b"unchanged")
    monkeypatch.setattr(api,"_simulation_db",lambda:source)
    app=FastAPI()
    app.include_router(api.router,prefix="/api")
    client=TestClient(app)
    url="/api/simulation/strategy-governance/research-manifests/"+m["id"]+"/readiness"
    only=client.get(url,params={"as_of":m["registered_kst_date"]})
    assert only.status_code==200
    assert only.json()["input_origin"]=="REGISTERED_MANIFEST_ONLY"
    assert only.json()["report"]["reference_screen"]=="NOT_ASSESSABLE"
    body={"as_of":days[20].isoformat(),"observation":obs,"portfolio":port}
    response=client.post(url,json=body)
    assert response.status_code==200
    view=response.json()
    assert view["report"]==assess_readiness(m,as_of=days[20],observation=obs,portfolio=port)
    assert view["source_db_writes"]==0 and view["source_execution_verified"] is False
    assert view["production_change_allowed"] is False
    bad=deepcopy(body)
    bad["portfolio"]["hypothetical_net_delta_pp"]=999
    assert client.post(url,json=bad).status_code==409
    assert client.post(url,json={**body,"path":"C:/arbitrary.json"}).status_code==422
    assert client.post(url,json={**body,"observation":None}).status_code==422
    monkeypatch.setattr(api,"MAX_RESEARCH_REFERENCE_BYTES",32)
    assert client.post(url,json=body).status_code==413
    assert source.read_bytes()==b"unchanged"
