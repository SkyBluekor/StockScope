from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.core.config import PROJECT_ROOT
from app.jev.review_models import (
    BASELINE_WITH_JEV,
    JEV_USER_FEATURE_DISABLED,
)
from app.jev.decision_reviewer_offline import DecisionReviewContractError
from app.jev.scanner_shadow_s7 import load_frozen_candidates
from app.jev.live_04r_p5_batch import inspect_frozen_entry_batch
from app.jev.independent_event_reference_p6 import inspect_frozen_event_reference
from app.jev.independent_assertion_p6b import inspect_frozen_event_assertions
from app.jev.real_event_audit_p6d import audit_existing_capture
from app.jev.event_v5 import route_event_v5
from app.jev import synthetic_event_v5_demo as v5_demo
from app.jev.scanner_integrity_s7_1 import assess_frozen_candidate
from app.jev.scanner_v4_readiness_s7_5 import diagnose_candidate as diagnose_v4_candidate
from app.jev.scanner_eligibility_s8 import diagnose_candidate as diagnose_s8_candidate
from app.jev.scanner_outbound_gate_live_03 import diagnose_outbound_candidate
from app.horizon import HorizonPolicyError, resolve_horizon_context
from app.jev.review_service import JevManualReviewService
from app.jev.stock_choice_execution import StockChoiceService, StockChoiceExecutionError
from app.jev.stock_choice_catalog import StockChoiceStorageError
from app.jev.stock_choice_authored_b4 import (
    AuthoredEvidenceStore, MODEL_REGISTRY, ChoiceCostPolicy,
)
from app.jev import choice_setup
from app.jev.typesafe_provider import discover_typesafe_models, TypeSafeJevProviderError

from app.jev import synthetic_live_04_demo as live04_demo
from app.jev.typesafe_catalog import (
    TypeSafeJevCatalog,
    TypeSafeJevCatalogError,
)
from app.jev.typesafe_evaluation_catalog import (
    TypeSafeJevEvaluationCatalog,
    TypeSafeJevEvaluationCatalogError,
)


router = APIRouter(
    prefix="/simulation/jev",
    tags=["simulation-jev"],
)

DEFAULT_SIMULATION_DB = (
    PROJECT_ROOT / "backend" / "runtime" / "simulation" / "simulation.db"
)


def _db() -> Path:
    return Path(os.getenv("STOCKSCOPE_SIM_DB") or DEFAULT_SIMULATION_DB)


def _catalog() -> TypeSafeJevCatalog:
    return TypeSafeJevCatalog(_db())


def _evaluation_catalog() -> TypeSafeJevEvaluationCatalog:
    return TypeSafeJevEvaluationCatalog(_db())


@router.get("/status")
def jev_status():
    try:
        return _catalog().monitor_status()
    except TypeSafeJevCatalogError as error:
        if error.code in {
            "JEV_TYPESAFE_MIGRATION_REQUIRED",
            "JEV_TYPESAFE_SCHEMA_UNSUPPORTED",
        }:
            return {
                "available": False,
                "engine": "TYPESAFE_V2",
                "core_status": "NOT_READY",
                "trial_status": "TRIAL_NOT_FROZEN",
                "enabled": False,
                "network_enabled": False,
                "protocol_id": None,
                "protocol_status": None,
                "recruitment": {"total": 0, "callable": 0, "skipped": 0},
                "review_status": {
                    "pending": 0,
                    "valid": 0,
                    "error": 0,
                    "late": 0,
                    "interrupted": 0,
                },
                "disposition": {
                    "pass_through": 0,
                    "review_required": 0,
                    "abstain": 0,
                },
                "cost": {
                    "known_cost_usd": 0.0,
                    "unknown_cost_count": 0,
                    "reserved_exposure_usd": 0.0,
                },
                "code": error.code,
            }
        raise HTTPException(
            status_code=422,
            detail={"code": error.code, "message": error.message},
        ) from error


@router.get("/reviews")
def jev_reviews(
    capture_id: str = Query(min_length=1, max_length=200),
):
    try:
        items = _catalog().list_monitor_items(capture_id)
        statuses = {
            key: sum(
                1 for item in items
                if item["operational_status"] == key
            )
            for key in ("PENDING", "VALID", "ERROR", "LATE", "SKIPPED", "INTERRUPTED")
        }
        dispositions = {
            key: sum(
                1 for item in items
                if item["operational_status"] == "VALID"
                and item["disposition"] == key
            )
            for key in ("PASS_THROUGH", "REVIEW_REQUIRED", "ABSTAIN")
        }
        return {
            "available": True,
            "engine": "TYPESAFE_V2",
            "capture_id": capture_id,
            "summary": {
                "total": len(items),
                "pending": statuses["PENDING"],
                "complete": statuses["VALID"],
                "review_required": dispositions["REVIEW_REQUIRED"],
                "abstain": dispositions["ABSTAIN"],
                "error": statuses["ERROR"],
                "late": statuses["LATE"],
                "skipped": statuses["SKIPPED"],
                "interrupted": statuses["INTERRUPTED"],
            },
            "items": items,
        }
    except TypeSafeJevCatalogError as error:
        if error.code in {
            "JEV_TYPESAFE_MIGRATION_REQUIRED",
            "JEV_TYPESAFE_SCHEMA_UNSUPPORTED",
        }:
            return {
                "available": False,
                "engine": "TYPESAFE_V2",
                "capture_id": capture_id,
                "summary": {
                    "total": 0,"pending": 0,"complete": 0,
                    "review_required": 0,"abstain": 0,
                    "error": 0,"late": 0,"skipped": 0,"interrupted": 0,
                },
                "items": [],
                "code": error.code,
            }
        raise HTTPException(
            status_code=422,
            detail={"code": error.code, "message": error.message},
        ) from error


@router.get("/evaluation/latest")
def latest_jev_evaluation():
    try:
        return {
            "available": True,
            "engine": "TYPESAFE_V2",
            "evaluation": _evaluation_catalog().latest_completed(),
        }
    except TypeSafeJevEvaluationCatalogError as error:
        if error.code in {
            "JEV_TYPESAFE_EVALUATION_MIGRATION_REQUIRED",
            "JEV_TYPESAFE_EVALUATION_SCHEMA_UNSUPPORTED",
        }:
            return {
                "available": False,
                "engine": "TYPESAFE_V2",
                "evaluation": None,
                "code": error.code,
            }
        raise HTTPException(
            status_code=422,
            detail={"code": error.code, "message": error.message},
        ) from error


@router.get("/evaluation-runs/{run_id}")
def get_jev_evaluation_run(run_id: str):
    try:
        return {
            "available": True,
            "engine": "TYPESAFE_V2",
            "evaluation": _evaluation_catalog().detail(run_id),
        }
    except TypeSafeJevEvaluationCatalogError as error:
        status = (
            404
            if error.code == "JEV_TYPESAFE_EVALUATION_RUN_NOT_FOUND"
            else 422
        )
        raise HTTPException(
            status_code=status,
            detail={"code": error.code, "message": error.message},
        ) from error



class JevManualReviewRequest(BaseModel):
    capture_id: str = Field(..., min_length=1, max_length=200)
    sample_index: int = Field(default=0, ge=0, le=100)
    review_epoch: int = Field(default=0, ge=0, le=1_000_000)


def _captured_horizon_status(capture: dict[str, object]) -> tuple[str, str | None]:
    """Interpret stored policy only; do not backfill, activate or write."""
    try:
        context = resolve_horizon_context(
            capture.get("horizon_intent"),
            policy_version=capture.get("horizon_policy_version"),
        )
        return context.support_status, context.reason_code
    except HorizonPolicyError:
        return "UNSUPPORTED", "HORIZON_INTENT_INVALID"


@router.get("/local-readiness")
def jev_local_readiness(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    """LIVE-02 read-only diagnostics of one immutable Scanner sample.

    Never authorizes TypeSafe transmission, initializes a provider, or changes
    the canonical Scanner capture. User-facing review POST stays disabled.
    """
    try:
        pairs = load_frozen_candidates(
            _db(), capture_id=capture_id, limit=500,
        )
        match = next(
            ((capture, sample) for capture, sample in pairs
             if sample["sample_index"] == sample_index),
            None,
        )
        if match is None:
            raise HTTPException(
                status_code=404,
                detail={"code": "JEV_LIVE02_SAMPLE_NOT_FOUND",
                        "message": "저장된 COMPLETE 캡처에서 해당 후보를 찾지 못했습니다."},
            )
        capture, sample = match
        v4 = diagnose_v4_candidate(capture, sample)
        s8 = diagnose_s8_candidate(capture, sample)
        integrity = assess_frozen_candidate(capture, sample)
        horizon_status, horizon_reason = _captured_horizon_status(capture)
    except DecisionReviewContractError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": exc.code, "message": "저장된 후보의 검토 준비도 확인 불가"},
        ) from exc

    local = v4["local_v4_status"]
    if v4["category"] == "REFERENCE_ONLY":
        status = "NOT_ENTRY_CANDIDATE"
        local_readiness = "NOT_APPLICABLE"
    elif local == "LOCAL_V4_PROJECTABLE":
        status = "SOURCE_RIGHTS_HOLD"
        local_readiness = "LOCAL_READY"
    elif local == "SKIPPED_LOCAL":
        # A local semantic match/conflict is resolved without a model.
        # Incomplete or ambiguous evidence is NOT a completed local review;
        # keep the public status enums and fail closed to NEEDS_EVIDENCE.
        if v4["v4_local_semantic_status"] in ("LOCAL_INCOMPLETE", "LOCAL_AMBIGUOUS"):
            status = "NEEDS_EVIDENCE"
            local_readiness = "NEEDS_EVIDENCE"
        else:
            status = "LOCAL_ONLY"
            local_readiness = "LOCAL_ONLY"
    else:
        status = "NEEDS_EVIDENCE"
        local_readiness = "NEEDS_EVIDENCE"

    return {
        "version": "JEV_LIVE_02_LOCAL_READINESS_V1",
        "capture_id": capture["id"],
        "sample_index": int(sample["sample_index"]),
        "identity": {
            "snapshot_hash": sample["snapshot_hash"],
            "signal_date": sample["signal_date"],
            "market": sample["market"],
            "ticker": sample["ticker"],
            "rank": sample["rank"],
            "strategy": sample["strategy"],
            "action": sample["action"],
        },
        "status": status,
        "local_readiness": local_readiness,
        "local_v4_status": local,
        "v4_semantic_status": v4["v4_local_semantic_status"],
        "input_contract": {
            "horizon_intent": capture["horizon_intent"],
            "horizon_policy_version": capture["horizon_policy_version"],
            "horizon_support_status": horizon_status,
            "horizon_reason_code": horizon_reason,
            "strategy_identity_status": integrity["strategy"]["status"],
            "original_strategy_identity": (
                "CAPTURED_ORIGINAL"
                if (
                    integrity["strategy"]["status"] == "PASS"
                    and integrity["policy"]["status"] == "PASS"
                    and integrity["engine"]["status"] == "PASS"
                )
                else "LEGACY_DERIVED_NOT_ORIGINAL"
                if integrity["strategy"]["status"] == "LEGACY_DERIVED"
                else "NOT_VERIFIED"
            ),
            "capture_created_at": capture["created_at"],
            "capture_started_at": capture["started_at"],
            "capture_completed_at": capture["completed_at"],
            "source_first_published_at": None,
            "source_publication_evidence": "UNVERIFIED",
        },
        "integrity_reason_codes": v4["integrity_reason_codes"],
        "baseline_checks": {
            name: {
                "status": integrity[name]["status"],
                "code": integrity[name]["code"],
            }
            for name in ("rank", "strategy", "policy", "engine", "risk", "dates")
        },
        "lineage_analysis_status": v4["lineage_analysis_status"],
        "v4_outbound_lineage_status": s8["v4_outbound_lineage_status"],
        "source_origin_status": s8["source_origin_status"],
        "source_revision_status": s8["source_revision_status"],
        "publication_time_status": s8["publication_time_status"],
        "rights_status": s8["rights_status"],
        "transmission_decision": s8["transmission_decision"],
        "reason_codes": s8["reason_codes"],
        "model_review_executed": False,
        "provider_eligible": False,
        "actual_provider_calls": 0,
        "db_writes": 0,
    }


@router.get("/entry-routing")
def jev_entry_routing(
    capture_id: str = Query(min_length=1, max_length=200),
) -> dict[str, object]:
    """P5 aggregate of frozen ENTRY candidates; no new scan or model request.

    The same canonical P4/S7 read-only checks are used per sample.
    A residual review classification NEVER grants actual market-data transport.
    """
    try:
        return inspect_frozen_entry_batch(_db(), capture_id=capture_id)
    except DecisionReviewContractError as exc:
        status = 404 if exc.code == "S7_CAPTURE_NOT_COMPLETE" else 422
        raise HTTPException(
            status_code=status,
            detail={"code": exc.code, "message": "저장된 분석 후보의 로컬 분기 결과를 확인할 수 없습니다."},
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": str(exc) if str(exc).startswith("P4_") or str(exc).startswith("P5_") else "P5_ENTRY_INSPECTION_FAILED",
                    "message": "저장된 후보의 입력 계약을 확인할 수 없습니다."},
        ) from exc


@router.get("/independent-event-reference")
def jev_independent_event_reference(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    """P6-A: frozen candidate + observed EventEvidence, no JEV/model requests.

    Missing EventEvidence schema is reported as NOT_USABLE, never as a fake
    independent contradiction. This route has no source-permit override.
    """
    try:
        return inspect_frozen_event_reference(
            _db(), capture_id=capture_id, sample_index=sample_index,
        )
    except DecisionReviewContractError as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code,
            "message": "동결된 후보의 원본 근거를 읽을 수 없습니다.",
        }) from exc
    except ValueError as exc:
        code = str(exc)
        raise HTTPException(
            status_code=404 if code == "P6_SAMPLE_NOT_FOUND" else 422,
            detail={
                "code": code if code.startswith("P6_") else "P6_INPUT_INVALID",
                "message": "지정한 저장 후보를 확인할 수 없습니다.",
            },
        ) from exc


@router.get("/independent-event-assessment")
def jev_independent_event_assessment(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    """P6-B: operator-authored local assertions only; never sends TypeSafe data."""
    try:
        return inspect_frozen_event_assertions(
            _db(), capture_id=capture_id, sample_index=sample_index,
        )
    except DecisionReviewContractError as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code,
            "message": "원본 Scanner 후보 신원 검증 실패",
        }) from exc
    except ValueError as exc:
        code = str(exc)
        raise HTTPException(
            status_code=404 if code == "P6_SAMPLE_NOT_FOUND" else 422,
            detail={"code": code if code.startswith("P6_") else "P6B_INPUT_INVALID",
                    "message": "독립 이벤트 검토 대상을 확인할 수 없습니다."},
        ) from exc


@router.get("/event-data-audit")
def jev_event_data_audit(
    capture_id: str = Query(min_length=1, max_length=200),
) -> dict[str, object]:
    """P6-D: count existing real EventEvidence + Scanner links, read-only.

    Unlike the synthetic V5 demo, this never constructs a provider or alters
    the user's database. Missing schema does not imply an empty dataset.
    """
    try:
        return audit_existing_capture(
            _db(), capture_id=capture_id,
        )
    except DecisionReviewContractError as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code, "message": "저장된 정본 Scanner 캡처가 준비되지 않았습니다.",
        }) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail={
            "code": "P6D_SIMULATION_DB_NOT_FOUND",
            "message": "기존 SQLite 파일을 찾지 못했습니다. 새 DB를 생성하지 않습니다.",
        }) from exc
    except (ValueError, sqlite3.Error) as exc:
        raise HTTPException(status_code=422, detail={
            "code": "P6D_REAL_AUDIT_FAILED",
            "message": "실제 이벤트 저장 자료의 상태를 확인할 수 없습니다.",
        }) from exc


@router.get("/event-v5-routing")
def jev_event_v5_routing(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    """Read-only P6-C independent-event eligibility; never builds provider wire."""
    try:
        assessment = inspect_frozen_event_assertions(
            _db(), capture_id=capture_id, sample_index=sample_index,
        )
        return route_event_v5(assessment)
    except DecisionReviewContractError as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code, "message": "저장된 이벤트 검토 후보를 읽을 수 없습니다.",
        }) from exc
    except ValueError as exc:
        code = str(exc)
        raise HTTPException(
            status_code=404 if code == "P6_SAMPLE_NOT_FOUND" else 422,
            detail={"code": code if code.startswith("P6_") else "P6C_INPUT_INVALID",
                    "message": "대상 후보를 확인할 수 없습니다."},
        ) from exc


@router.get("/event-v5-demo/status")
def jev_event_v5_demo_status(request: Request) -> dict[str, object]:
    client = request.client.host if request.client else None
    if not v5_demo.demo_enabled(client, request.url.hostname):
        return {"enabled": False, "synthetic_only": True, "status": "DISABLED",
                "actual_provider_calls": 0}
    try:
        return v5_demo.status()
    except (ValueError, OSError):
        raise HTTPException(status_code=409, detail={
            "code": "P6C_DEMO_STATUS_INVALID", "message": "격리된 합성 결과를 읽을 수 없습니다.",
        })


@router.post("/event-v5-demo/start", status_code=202)
def jev_event_v5_demo_start(request: Request, tasks: BackgroundTasks) -> dict[str, object]:
    client = request.client.host if request.client else None
    if not v5_demo.demo_enabled(client, request.url.hostname):
        raise HTTPException(status_code=403, detail={
            "code": "P6C_DEMO_DISABLED", "message": "로컬 개발용 합성 검토만 지원합니다.",
        })
    if request.headers.get("X-StockScope-V5-Synthetic") != "confirmed":
        raise HTTPException(status_code=403, detail={
            "code": "P6C_EXPLICIT_CONFIRMATION_REQUIRED",
            "message": "합성 전용 실행 확인이 필요합니다.",
        })
    try:
        result = v5_demo.start()
    except (ValueError, OSError):
        raise HTTPException(status_code=409, detail={
            "code": "P6C_DEMO_ALREADY_CLAIMED",
            "message": "합성 실행을 중복 요청할 수 없습니다.",
        })
    if not result["reused"]:
        tasks.add_task(v5_demo.run_mock)
    return result


@router.get("/outbound-preflight")
def jev_outbound_preflight(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    """LIVE-03: read-only external disclosure gate, always HOLD for real data.

    No caller-provided rights or approval fields.  No provider or market
    store can be instantiated from this route.
    """
    try:
        pairs = load_frozen_candidates(_db(), capture_id=capture_id, limit=500)
        match = next(
            ((capture, sample) for capture, sample in pairs
             if sample["sample_index"] == sample_index),
            None,
        )
        if match is None:
            raise HTTPException(
                status_code=404,
                detail={"code": "JEV_LIVE03_SAMPLE_NOT_FOUND",
                        "message": "동결된 COMPLETE 후보를 찾지 못했습니다."},
            )
        capture, sample = match
        diagnostic = diagnose_outbound_candidate(capture, sample)
    except DecisionReviewContractError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": exc.code, "message": "실제 시장 자료의 전송 자격 검사 불가"},
        ) from exc
    return {
        "capture_id": capture["id"],
        "sample_index": int(sample["sample_index"]),
        "snapshot_hash": sample["snapshot_hash"],
        "market": sample["market"],
        "ticker": sample["ticker"],
        **diagnostic,
    }


@router.get("/synthetic-demo/status")
def jev_synthetic_demo_status(request: Request) -> dict[str, object]:
    """Only a locally enabled, authored-synthetic development demonstration."""
    client = request.client.host if request.client else None
    if not live04_demo.demo_enabled(client, request.url.hostname):
        return {
            "enabled": False, "status": "DISABLED",
            "synthetic_only": True, "actual_provider_calls": 0,
        }
    try:
        return live04_demo.status()
    except (OSError, ValueError):
        raise HTTPException(status_code=409, detail={
            "code": "JEV04_DEMO_STATE_INVALID",
            "message": "격리된 합성 체험 작업 상태를 확인할 수 없습니다.",
        })


@router.post("/synthetic-demo/start", status_code=202)
def jev_synthetic_demo_start(request: Request, tasks: BackgroundTasks) -> dict[str, object]:
    """Explicit click only; no candidate data, credentials or real TypeSafe HTTP."""
    client = request.client.host if request.client else None
    if not live04_demo.demo_enabled(client, request.url.hostname):
        raise HTTPException(status_code=403, detail={
            "code": "JEV04_SYNTHETIC_DEMO_DISABLED",
            "message": "합성 체험은 로컬 개발 서버에서만 사용할 수 있습니다.",
        })
    if request.headers.get("X-StockScope-Synthetic-Demo") != "confirmed":
        raise HTTPException(status_code=403, detail={
            "code": "JEV04_DEMO_EXPLICIT_ACTION_REQUIRED",
            "message": "합성 체험 요청 확인이 필요합니다.",
        })
    try:
        result = live04_demo.start()
    except (OSError, ValueError):
        raise HTTPException(status_code=409, detail={
            "code": "JEV04_DEMO_SINGLE_SHOT_UNAVAILABLE",
            "message": "이전 합성 체험을 다시 실행할 수 없습니다. 자동 재시도하지 않습니다.",
        })
    if not result["reused"]:
        tasks.add_task(live04_demo.run_mock, result["job_id"])
    return result


def _single_stock_review_fit(v4: dict[str, object]) -> tuple[str, str]:
    """V4 question fit only; NEVER an approval for provider transmission."""
    local = str(v4.get("local_v4_status") or "")
    semantic = str(v4.get("v4_local_semantic_status") or "")
    if str(v4.get("category") or "") == "REFERENCE_ONLY":
        return "NOT_ENTRY_CANDIDATE", "NOT_ENTRY_CANDIDATE"
    if local == "SKIPPED_LOCAL":
        if semantic == "LOCAL_MATCH":
            return "LOCAL_ALREADY_RESOLVED", "NO_RESIDUAL_SEMANTIC_REVIEW"
        if semantic == "LOCAL_CONFLICT":
            return "LOCAL_ALREADY_RESOLVED", "LOCAL_CONFLICT_ALREADY_DETERMINED"
        return "INPUT_CONTRACT_MISMATCH", "LOCAL_SEMANTIC_STATE_NOT_REVIEWABLE"
    if local == "LOCAL_V4_PROJECTABLE":
        # Even a valid *shape* contains unverified third-party parents.
        return "SOURCE_RIGHTS_HOLD", "SOURCE_RIGHTS_AND_TIMING_UNVERIFIED"
    return "INPUT_CONTRACT_MISMATCH", "V4_SEMANTIC_INPUT_NOT_READY"


@router.get("/review-feature")
def jev_review_feature_status(
    capture_id: str | None = Query(default=None, min_length=1, max_length=200),
    sample_index: int | None = Query(default=None, ge=0, le=499),
) -> dict[str, object]:
    """Existing global feature contract, optionally one read-only B scope check.

    Neither a caller-provided flag nor a valid local V4 semantic projection
    grants external data rights or activates TypeSafe. The unqualified GET
    is unchanged; candidate inspection happens only on explicit request.
    """
    result: dict[str, object] = {
        "execution_mode": BASELINE_WITH_JEV,
        "feature_status": JEV_USER_FEATURE_DISABLED,
        "available": False,
        "reason": "FEATURE_NOT_ACTIVATED",
    }
    if capture_id is None and sample_index is None:
        return result
    if capture_id is None or sample_index is None:
        raise HTTPException(status_code=422, detail={
            "code": "JEV_B_CAPTURE_AND_SAMPLE_REQUIRED",
            "message": "실제 저장 캡처와 후보 번호를 함께 지정해야 합니다.",
        })
    try:
        pairs = load_frozen_candidates(_db(), capture_id=capture_id, limit=500)
        match = next(
            ((capture, sample) for capture, sample in pairs
             if sample["sample_index"] == sample_index),
            None,
        )
        if match is None:
            raise HTTPException(status_code=404, detail={
                "code": "JEV_B_SAMPLE_NOT_FOUND",
                "message": "선택한 저장 후보를 찾지 못했습니다.",
            })
        capture, sample = match
        v4 = diagnose_v4_candidate(capture, sample)
    except DecisionReviewContractError as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code,
            "message": "저장 후보의 검토 범위를 확인할 수 없습니다.",
        }) from exc
    status, reason_code = _single_stock_review_fit(v4)
    result["candidate_review"] = {
        "capture_id": capture["id"],
        "sample_index": int(sample["sample_index"]),
        "market": sample["market"],
        "ticker": sample["ticker"],
        "snapshot_hash": sample["snapshot_hash"],
        "question_scope": "V4_STRATEGY_RELATION_CONFLICT_ONLY",
        "status": status,
        "reason_code": reason_code,
        "provider_eligible": False,
        "external_model_calls": 0,
        "db_writes": 0,
        "historical_pit_verified": False,
        "source_rights_approved": False,
        "requires_new_question_contract": status in {"INPUT_CONTRACT_MISMATCH", "LOCAL_ALREADY_RESOLVED"},
    }
    return result


@router.post("/reviews")
async def request_jev_manual_review(
    payload: JevManualReviewRequest,
) -> dict[str, object]:
    service = JevManualReviewService(_db())
    return await service.request_review(
        capture_id=payload.capture_id,
        sample_index=payload.sample_index,
        review_epoch=payload.review_epoch,
    )


@router.get("/stock-choice/setup")
def stock_choice_setup_status(request: Request) -> dict[str, object]:
    """Read-only local capability. No model lookup, key material or external permissions."""
    result = choice_setup.setup_status(_db())
    alerts = getattr(request.app.state, "price_alerts", None)
    if alerts is not None:
        counts = alerts.diagnostics.counts
        result["local_triage"] = {"price_events": counts["local_ai_review_price"],
                                  "context_events": counts["local_ai_review_context"],
                                  "automatic_calls": 0, "reason": "SOURCE_RIGHTS_HOLD"}
    return result


class LocalChoiceSetting(BaseModel):
    enabled: bool = Field(strict=True)
    confirm_local_setup: bool = Field(strict=True)


@router.post("/stock-choice/setup")
def configure_stock_choice(payload: LocalChoiceSetting, request: Request) -> dict[str, object]:
    origin = request.headers.get("origin")
    local = {"127.0.0.1", "localhost", "::1"}
    if (not payload.confirm_local_setup or not request.client or request.client.host not in local
            or request.url.hostname not in local
            or (origin and (not origin.startswith(("http://", "https://")) or urlsplit(origin).hostname not in local))):
        raise HTTPException(403, detail={"code": "B4_LOCAL_CONFIRMATION_REQUIRED"})
    try:
        return choice_setup.configure(_db(), payload.enabled)
    except StockChoiceStorageError as exc:
        raise HTTPException(409, detail={"code": exc.code, "message": "Jev 설정을 확인하세요."}) from exc


# The opt-in applies only to user-authored notes, never to V4 market data.
def _stock_choice_service() -> StockChoiceService:
    if choice_setup.enabled(_db()):
        return StockChoiceService(
            _db(), resolver=AuthoredEvidenceStore(_db()).resolver,
            model_id=MODEL_REGISTRY.active() or "jev-1.14.0",
            cost_policy=ChoiceCostPolicy(MODEL_REGISTRY),
        )
    return StockChoiceService(_db())


class StockChoiceExecuteRequest(BaseModel):
    capture_id: str = Field(min_length=1, max_length=200)
    sample_index: int = Field(ge=0, le=499)
    approval_token: str = Field(min_length=1, max_length=750)
    request_body_sha256: str = Field(min_length=64, max_length=64)
    explicit_approval: bool


@router.get("/stock-choice/preview")
def get_stock_choice_preview(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
    service: StockChoiceService = Depends(_stock_choice_service),
) -> dict[str, object]:
    try:
        return service.preflight(capture_id, sample_index)
    except (StockChoiceExecutionError, StockChoiceStorageError) as exc:
        raise HTTPException(status_code=404 if exc.code == "CHOICE_SAMPLE_NOT_FOUND" else 422,
                            detail={"code": exc.code, "message": "저장 종목 검토를 확인할 수 없습니다."}) from exc


@router.post("/stock-choice/reviews")
async def post_stock_choice_review(
    payload: StockChoiceExecuteRequest,
    service: StockChoiceService = Depends(_stock_choice_service),
) -> dict[str, object]:
    try:
        return await service.execute_once(
            capture_id=payload.capture_id,
            sample_index=payload.sample_index,
            approval_token=payload.approval_token,
            request_body_sha256=payload.request_body_sha256,
            explicit_approval=payload.explicit_approval,
        )
    except (StockChoiceExecutionError, StockChoiceStorageError) as exc:
        raise HTTPException(status_code=409, detail={
            "code": exc.code,
            "message": "입력 출처·실행 승인·기존 기록 상태를 확인해야 합니다.",
        }) from exc



class StockChoiceAuthoredRequest(BaseModel):
    capture_id: str = Field(min_length=1, max_length=200)
    sample_index: int = Field(ge=0, le=499)
    note: str = Field(min_length=24, max_length=380)
    original_authorship_attested: bool
    no_third_party_material_attested: bool
    external_ai_transfer_attested: bool


@router.get("/stock-choice/authored")
def get_stock_choice_authored(
    capture_id: str = Query(min_length=1, max_length=200),
    sample_index: int = Query(ge=0, le=499),
) -> dict[str, object]:
    if not choice_setup.enabled(_db()):
        return {"available": False, "status": "B4_LOCAL_AUTHORING_DISABLED"}
    try:
        capture, sample = StockChoiceService(_db())._candidate(capture_id, sample_index)
        identity = StockChoiceService._identity(capture, sample)
        record = AuthoredEvidenceStore(_db()).latest(identity)
        return {
            "available": True,
            "status": "STORED" if record else "NOT_REGISTERED",
            "candidate": identity,
            "note_version": record["note_version"] if record else None,
            "note": record["authored_note"] if record else None,
            "authored_at_utc": record["authored_at_utc"] if record else None,
            "original_authorship_self_attested": bool(record) if record else False,
            "third_party_transfer_approved": False,
            "provider_calls": 0,
        }
    except (StockChoiceExecutionError, StockChoiceStorageError) as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code, "message": "선택한 저장 종목 또는 로컬 저장소를 확인할 수 없습니다.",
        }) from exc


@router.post("/stock-choice/authored")
def save_stock_choice_authored(payload: StockChoiceAuthoredRequest) -> dict[str, object]:
    if not choice_setup.enabled(_db()):
        raise HTTPException(status_code=403, detail={
            "code": "B4_LOCAL_AUTHORING_DISABLED",
            "message": "로컬 직접 작성 입력 경로가 활성화되지 않았습니다.",
        })
    try:
        capture, sample = StockChoiceService(_db())._candidate(
            payload.capture_id, payload.sample_index,
        )
        identity = StockChoiceService._identity(capture, sample)
        return AuthoredEvidenceStore(_db()).save(
            identity, payload.note,
            original_authorship_attested=payload.original_authorship_attested,
            no_third_party_material_attested=payload.no_third_party_material_attested,
            external_ai_transfer_attested=payload.external_ai_transfer_attested,
        )
    except (StockChoiceExecutionError, StockChoiceStorageError) as exc:
        raise HTTPException(status_code=422, detail={
            "code": exc.code,
            "message": "직접 작성 여부·외부 자료 포함 여부 또는 종목 연결을 확인해 주세요.",
        }) from exc


@router.post("/stock-choice/models/verify")
async def verify_stock_choice_model() -> dict[str, object]:
    """Only an explicit user button triggers read-only GET /v1/models."""
    if not choice_setup.enabled(_db()):
        raise HTTPException(status_code=403, detail={
            "code": "B4_LOCAL_AUTHORING_DISABLED",
            "message": "로컬 직접 작성 경로가 활성화되지 않았습니다.",
        })
    # A failed explicit refresh cannot keep the previous model marked ready.
    generation = MODEL_REGISTRY.invalidate()
    try:
        tag = MODEL_REGISTRY.credential_tag()
        if not tag:
            raise TypeSafeJevProviderError("JEV_API_KEY_MISSING")
        models = await discover_typesafe_models()
        if tag != MODEL_REGISTRY.credential_tag():
            raise StockChoiceExecutionError("B4_CREDENTIAL_CHANGED")
        return MODEL_REGISTRY.confirm_from_provider(models, generation=generation, key_tag=tag)
    except (TypeSafeJevProviderError, StockChoiceExecutionError) as exc:
        # Readiness was cleared before the request. Do not invalidate a
        # newer successful refresh or let an older response restore it.
        raise HTTPException(status_code=422, detail={
            "code": exc.code,
            "message": "TypeSafe 계정의 사용 가능한 모델을 확인하지 못했습니다.",
        }) from exc
