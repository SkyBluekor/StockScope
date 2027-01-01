"""Read completed Prospective evaluation reports as frozen descriptive references.

One reference per run, not one trade or independent observation. Do not
recompute with current prices, aggregate overlapping captures, or feed unverified
simulated returns into the older generic realized-return metrics.
"""
from __future__ import annotations

import json
import sqlite3

from .models import EvidenceSelector, FeedbackEvidence, digest_json


class ProspectiveReferenceError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _require(condition, code, message):
    if not condition:
        raise ProspectiveReferenceError(code, message)


def _verified_hash(value, key):
    return (isinstance(value, dict) and isinstance(value.get(key), str)
            and value[key] == digest_json({k:v for k,v in value.items() if k!=key}))


def read_prospective_reference(conn: sqlite3.Connection, selector: EvidenceSelector):
    _require(bool(selector.source_id) and selector.source_id.upper()!="ALL",
             "FEEDBACK_PROSPECTIVE_RUN_REQUIRED", "완료된 평가 run ID를 지정하세요.")
    _require(not any((selector.date_from,selector.date_to,selector.market,selector.strategy)),
             "FEEDBACK_PROSPECTIVE_FILTER_UNSUPPORTED",
             "고정된 전체 평가 근거는 부분 필터링하지 않습니다. 새 평가 기준을 사용하세요.")
    tables={r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    _require({"prospective_evaluation_run","prospective_evaluation_report",
              "prospective_evaluation_protocol"}<=tables,
             "FEEDBACK_PROSPECTIVE_SCHEMA_UNAVAILABLE", "전향 평가 저장소가 준비되지 않았습니다.")
    run=conn.execute("SELECT * FROM prospective_evaluation_run WHERE id=?",(selector.source_id,)).fetchone()
    _require(run is not None,"FEEDBACK_PROSPECTIVE_NOT_FOUND","평가 run을 찾을 수 없습니다.")
    _require(run["status"]=="COMPLETED" and bool(run["completed_at"]),
             "FEEDBACK_PROSPECTIVE_NOT_COMPLETED","완료된 평가만 연결할 수 있습니다.")
    reports=conn.execute("SELECT * FROM prospective_evaluation_report WHERE evaluation_run_id=?",
                         (selector.source_id,)).fetchall()
    protocol=conn.execute("SELECT * FROM prospective_evaluation_protocol WHERE id=?",
                          (run["protocol_id"],)).fetchone()
    _require(len(reports)==1 and protocol is not None,
             "FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID","평가 보고서 또는 기준 연결이 불완전합니다.")
    report=reports[0]
    try:
        summary=json.loads(report["summary_json"])
        spec=json.loads(protocol["spec_json"])
        frozen=summary.get("p3_frozen_reference")
        _require(isinstance(frozen,dict),
                 "FEEDBACK_PROSPECTIVE_REFERENCE_NOT_RECORDED",
                 "이 평가에는 P3 고정 근거가 없습니다. 원본을 소급 변경하지 않습니다.")
        _require(_verified_hash(frozen,"manifest_hash")
                 and frozen.get("version")=="P3_FROZEN_EVALUATION_REFERENCE_V1"
                 and frozen.get("run_id")==run["id"]
                 and frozen.get("protocol_spec_hash")==protocol["spec_hash"]
                 and digest_json(spec)==protocol["spec_hash"]
                 and frozen.get("unit_count")==run["source_sample_count"]==len(frozen["units"])
                 and frozen.get("learning_eligible") is False
                 and frozen.get("policy_change_allowed") is False
                 and frozen.get("verified_executable_count")==0,
                 "FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID","고정 근거 지문·식별자·분모가 일치하지 않습니다.")
        diagnosis=frozen.get("diagnosis")
        if diagnosis is not None:
            _require(_verified_hash(diagnosis,"diagnosis_hash")
                     and diagnosis.get("evaluation_run_id")==run["id"]
                     and diagnosis.get("causal_conclusion_allowed") is False
                     and diagnosis.get("learning_eligible") is False,
                     "FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID","원인 조사 근거 지문이 일치하지 않습니다.")
        comparisons=frozen["comparisons"]
        _require(isinstance(comparisons["reports"],list),
                 "FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID","비교 보고서 구조가 유효하지 않습니다.")
        # Preserve the stored bytes' meaning and bind the entire source report,
        # not just its ID. Re-opening never consults Market/Tracking providers.
        source={"run_id":run["id"],"completed_at":run["completed_at"],
                "report_id":report["id"],"report_version":report["report_version"],
                "source_set_hash":report["source_set_hash"],"protocol_id":protocol["id"],
                "protocol_hash":protocol["spec_hash"],"summary":summary}
        source_hash=digest_json(source)
    except ProspectiveReferenceError:
        raise
    except (ValueError,KeyError,TypeError,AttributeError,IndexError) as exc:
        raise ProspectiveReferenceError("FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID",
                                        "저장된 평가 근거를 해석할 수 없습니다.") from exc
    return [FeedbackEvidence(
        source_type="PROSPECTIVE",source_owner="prospective_evaluation_report",
        source_id=run["id"],source_item_id=report["id"],source_hash=source_hash,
        durability="DURABLE",origin_kind="PROSPECTIVE_FROZEN_REFERENCE",
        market=spec.get("market_scope"),ticker=None,name=protocol["name"],signal_date=None,
        strategy=spec.get("strategy"),decision_status=None,scanner_version=None,scanner_baseline=None,
        horizon_intent="MULTI_WINDOW_REFERENCE",horizon_policy_version=None,
        metric_definition="P3_FROZEN_REFERENCE_ONLY",execution_policy_version=None,
        exit_policy_token=None,fee_pct=None,tax_pct=None,slippage_pct=None,
        maturity_status="REFERENCE_ONLY",inclusion_status="INCLUDED",exclusion_reason=None,
        available_trading_days=None,metrics={},source_observed_at=run["completed_at"],
        metadata={"selection_method":"COMPLETED_EVALUATION_RUN_WHOLE_REFERENCE",
                  "evaluation_window":"5d/10d/20d","source_period_start":spec.get("development_start"),
                  "source_period_end":spec.get("holdout_end"),"market_scope":spec.get("market_scope"),
                  "market_data_cutoff_date":frozen["observation_cutoff"],"report_id":report["id"],
                  "protocol_id":protocol["id"],"frozen_reference":frozen,
                  "reference_only":True,"learning_eligible":False})]
