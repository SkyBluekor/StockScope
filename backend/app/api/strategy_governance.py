from __future__ import annotations

import os
import json
from datetime import date, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from app.core.config import PROJECT_ROOT
from app.simulation.strategy_change import StrategyChangeError, StrategyChangeService
from app.simulation.strategy_evidence import (
    SOURCE_PROSPECTIVE_REPORT,
    StrategyEvidenceError,
    StrategyEvidenceService,
)
from app.simulation.strategy_governance_query import (
    StrategyGovernanceQueryError,
    StrategyGovernanceQueryService,
)
from app.strategy.production_selection_policy import (
    DEFAULT_RUNTIME_DIR,
    SelectionPolicyError,
)
from app.simulation.selection_policy_management import (
    ManagedSelectionRegistry as ProductionStrategySelectionRegistry,
)


router = APIRouter(
    prefix="/simulation/strategy-governance",
    tags=["strategy-governance"],
)


def _simulation_db() -> Path:
    return Path(
        os.getenv("STOCKSCOPE_SIM_DB")
        or PROJECT_ROOT
        / "backend"
        / "runtime"
        / "simulation"
        / "simulation.db"
    )


def _runtime_dir() -> Path:
    return Path(
        os.getenv("STOCKSCOPE_STRATEGY_SELECTION_RUNTIME_DIR")
        or DEFAULT_RUNTIME_DIR
    )


def _query_service() -> StrategyGovernanceQueryService:
    return StrategyGovernanceQueryService(
        _simulation_db(),
        runtime_dir=_runtime_dir(),
    )


def _change_service() -> StrategyChangeService:
    return StrategyChangeService(_simulation_db())


def _evidence_service() -> StrategyEvidenceService:
    return StrategyEvidenceService(_simulation_db())


def _selection_registry() -> ProductionStrategySelectionRegistry:
    return ProductionStrategySelectionRegistry(
        simulation_db=_simulation_db(),
        runtime_dir=_runtime_dir(),
    )


def _http_error(error: Exception) -> None:
    code = str(getattr(error, "code", "STRATEGY_GOVERNANCE_ERROR"))
    message = str(getattr(error, "message", str(error)))

    if "NOT_FOUND" in code or code == "APPROVAL_ARTIFACT_NOT_AVAILABLE":
        status = 404
    elif code in {
        "STRATEGY_GOVERNANCE_SCHEMA_NOT_READY",
        "STRATEGY_EVIDENCE_MIGRATION_REQUIRED",
        "STRATEGY_CHANGE_MIGRATION_REQUIRED",
        "STRATEGY_GOVERNANCE_STORE_NOT_FOUND",
    }:
        status = 409
    elif code in {
        "ACTIVE_POLICY_CONFLICT",
        "SELECTION_POLICY_WRITER_BUSY",
        "SELECTION_POLICY_LOCK_UNAVAILABLE",
        "PROPOSAL_STALE",
        "Q7_APPROVAL_PROTOCOL_UNAPPROVED",
        "Q7_APPROVAL_PROTOCOL_NOT_PRECOMMITTED",
        "PROPOSAL_NOT_APPROVAL_ELIGIBLE",
        "APPROVAL_PROTOCOL_CHANGED_SINCE_PROPOSAL",
        "ACTIVE_REFERENCE_CORRUPT",
        "ACTIVE_POLICY_CORRUPT",
        "ACTIVE_REFERENCE_NOT_AVAILABLE",
        "ROLLBACK_POLICY_NOT_AVAILABLE",
        "STRATEGY_IDENTITY_UNPROVEN",
        "SOURCE_SAMPLE_MISMATCH",
        "MIXED_STRATEGY_VERSION",
        "STRATEGY_KEY_MISMATCH",
        "STRATEGY_VERSION_KEY_MISMATCH",
        "STRATEGY_DEFINITION_MISMATCH",
        "STRATEGY_VERSION_MISMATCH",
        "PROSPECTIVE_PROMOTION_GUARD_VIOLATION",
        "STRATEGY_EVIDENCE_SOURCE_NOT_ENABLED",
    }:
        status = 409
    else:
        status = 422
    raise HTTPException(
        status_code=status,
        detail={"code": code, "message": message},
    )


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EvidenceCreateRequest(StrictModel):
    source_kind: str = Field(min_length=1, max_length=80)
    source_report_id: str = Field(min_length=1, max_length=200)
    strategy_version_id: str = Field(min_length=1, max_length=200)


class ProposalRequest(StrictModel):
    client_request_id: str = Field(min_length=1, max_length=200)
    changes: list[dict[str, Any]]
    evidence_artifact_ids: list[str]
    affected_horizons: list[str]
    affected_regimes: list[str]


class ApprovalRequest(StrictModel):
    approved_by: str = Field(
        default="LOCAL_USER",
        min_length=1,
        max_length=120,
    )


class ActivationRequest(StrictModel):
    approval_artifact_id: str = Field(min_length=1)
    expected_active_policy_id: str | None = None


class RollbackRequest(StrictModel):
    expected_active_policy_id: str = Field(min_length=1)


class ResearchManifestRequest(StrictModel):
    request_id: str = Field(min_length=1,max_length=200)
    hypothesis: str = Field(min_length=1,max_length=2000)
    expected_policy_hash: str = Field(min_length=1,max_length=200)
    candidate_keys: list[str] = Field(min_length=1,max_length=10)
    source_run_id: str | None = Field(default=None,max_length=200)
    development_start: str
    development_end: str
    holdout_start: str
    holdout_end: str
    minimum_delta_pp: float
    maximum_drawdown_pct: float
    minimum_signal_days: int
    walk_forward_folds: int


@router.get("/research-manifests")
def list_research_manifests():
    from app.simulation.research_manifest import ResearchManifestStore, ResearchError
    try:
        return ResearchManifestStore(_simulation_db()).list()
    except ResearchError as exc:
        raise HTTPException(status_code=409,detail={"code":exc.code,"message":exc.message}) from exc


@router.post("/research-manifests",status_code=201)
def create_research_manifest(request: ResearchManifestRequest):
    from app.simulation.research_manifest import ResearchManifestStore, ResearchError
    from app.feedback.adapter import FeedbackEvidenceAdapter, FeedbackAdapterError
    from app.feedback.models import EvidenceSelector

    def reference(run_id):
        if not run_id:
            return None
        row=FeedbackEvidenceAdapter(simulation_db=_simulation_db()).resolve(
            EvidenceSelector(source_type="PROSPECTIVE",source_id=run_id))[0]
        return {"run_id":run_id,"report_id":row.source_item_id,"source_hash":row.source_hash,
                "purpose":"HYPOTHESIS_REFERENCE_ONLY","learning_eligible":False}

    try:
        return ResearchManifestStore(_simulation_db()).create(
            request.model_dump(),baseline_reader=_query_service().production_policy,source_reader=reference)
    except (ResearchError,FeedbackAdapterError,StrategyGovernanceQueryError,SelectionPolicyError) as exc:
        raise HTTPException(status_code=409,detail={"code":exc.code,"message":str(exc)}) from exc


@router.get("/research-manifests/{manifest_id}/walk-forward")
def research_walk_forward(manifest_id: str):
    from app.simulation.research_manifest import ResearchManifestStore, ResearchError
    from app.simulation.research_walk_forward import plan_walk_forward
    market_db=Path(os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB")
                   or PROJECT_ROOT/"backend"/"runtime"/"market_history"/"market_history.db")
    try:
        manifest=ResearchManifestStore(_simulation_db()).get(manifest_id)
        return plan_walk_forward(manifest,market_db,current_baseline=_query_service().production_policy())
    except ResearchError as exc:
        raise HTTPException(status_code=404 if exc.code=="RESEARCH_NOT_FOUND" else 409,
                            detail={"code":exc.code,"message":exc.message}) from exc
    except (StrategyGovernanceQueryError,SelectionPolicyError) as exc:
        _http_error(exc)


MAX_RESEARCH_REFERENCE_BYTES = 8_000_000


def _readiness_reference(manifest_id, as_of, observation=None, portfolio=None):
    from app.simulation.research_manifest import ResearchManifestStore, ResearchError, KST
    from app.simulation.research_readiness import assess_readiness
    try:
        manifest=ResearchManifestStore(_simulation_db()).get(manifest_id)
        result=assess_readiness(manifest,as_of=as_of or datetime.now(KST).date(),
                                observation=observation,portfolio=portfolio)
        return {"contract":"STOCKSCOPE_RESEARCH_READINESS_VIEW_V1",
                "report":result,"read_only":True,"source_db_writes":0,
                "production_change_allowed":False,
                "input_origin":"CLIENT_REFERENCE_REPORTS" if observation is not None else "REGISTERED_MANIFEST_ONLY",
                "source_execution_verified":False}
    except ResearchError as exc:
        raise HTTPException(status_code=404 if exc.code=="RESEARCH_NOT_FOUND" else 409,
                            detail={"code":exc.code,"message":exc.message}) from exc
    except (ValueError,TypeError,KeyError,AttributeError,OverflowError,RecursionError,IndexError) as exc:
        raise HTTPException(status_code=409,detail={"code":"RESEARCH_REFERENCE_INVALID",
                            "message":"연구 참고 보고서 형식 또는 근거 연결이 올바르지 않습니다."}) from exc


@router.get("/research-manifests/{manifest_id}/readiness")
def research_readiness(manifest_id: str, as_of: date | None = Query(default=None)):
    """Registered manifest only; never manufactures an observation."""
    return _readiness_reference(manifest_id,as_of)


def _reject_nonfinite_reference(value):
    raise ValueError("Nonfinite JSON number")


@router.post("/research-manifests/{manifest_id}/readiness")
async def inspect_research_reference(manifest_id: str, request: Request):
    """Read-only inspection of caller-selected JSON artifacts, no path access.

    Not evidence registration, verification of execution origin, or policy mutation.
    """
    body=bytearray()
    async for chunk in request.stream():
        if len(body)+len(chunk)>MAX_RESEARCH_REFERENCE_BYTES:
            raise HTTPException(status_code=413,detail={"code":"RESEARCH_REFERENCE_LIMIT","message":"보고서 합계 8MB 제한을 초과했습니다."})
        body.extend(chunk)
    try:
        data=json.loads(body,parse_constant=_reject_nonfinite_reference)
        if (not isinstance(data,dict) or set(data)!={"as_of","observation","portfolio"}
                or not isinstance(data["as_of"],str) or len(data["as_of"])!=10
                or not isinstance(data["observation"],dict)
                or (data["portfolio"] is not None and not isinstance(data["portfolio"],dict))):
            raise ValueError("invalid reference envelope")
        as_of=date.fromisoformat(data["as_of"])
    except (ValueError,TypeError,UnicodeError,RecursionError) as exc:
        raise HTTPException(status_code=422,detail={"code":"RESEARCH_REFERENCE_INVALID",
                            "message":"관측 기준일과 JSON 보고서 형식을 확인하세요."}) from exc
    return await run_in_threadpool(_readiness_reference,manifest_id,as_of,data["observation"],data["portfolio"])


@router.get("/overview")
def governance_overview():
    try:
        return _query_service().overview()
    except (
        StrategyGovernanceQueryError,
        StrategyEvidenceError,
        StrategyChangeError,
        SelectionPolicyError,
    ) as error:
        _http_error(error)


@router.get("/registry")
def governance_registry(
    strategy_key: str | None = Query(default=None),
    operational_status: str | None = Query(default=None),
    validation_status: str | None = Query(default=None),
):
    try:
        return _query_service().registry(
            strategy_key=strategy_key,
            operational_status=operational_status,
            validation_status=validation_status,
        )
    except StrategyGovernanceQueryError as error:
        _http_error(error)


@router.get("/evidence")
def governance_evidence(
    strategy_version_id: str | None = Query(default=None),
    verify_source: bool = Query(default=False),
):
    try:
        return _query_service().evidence(
            strategy_version_id=strategy_version_id,
            verify_source=verify_source,
        )
    except (StrategyGovernanceQueryError, StrategyEvidenceError) as error:
        _http_error(error)


@router.get("/evidence/eligibility")
def governance_evidence_eligibility(
    source_kind: str = Query(..., min_length=1, max_length=80),
    source_report_id: str = Query(..., min_length=1, max_length=200),
):
    try:
        return _query_service().evidence_eligibility(
            source_kind=source_kind,
            source_report_id=source_report_id,
        )
    except (StrategyGovernanceQueryError, StrategyEvidenceError) as error:
        _http_error(error)


@router.post("/evidence", status_code=201)
def create_governance_evidence(request: EvidenceCreateRequest):
    try:
        source_kind = request.source_kind.strip().upper()
        if source_kind != SOURCE_PROSPECTIVE_REPORT:
            raise StrategyEvidenceError(
                "STRATEGY_EVIDENCE_SOURCE_NOT_ENABLED",
                "현재 제품 동선에서는 Prospective Report만 P5 근거 등록 대상으로 지원합니다.",
            )
        return _evidence_service().create_from_prospective(
            strategy_version_id=request.strategy_version_id,
            report_id=request.source_report_id,
        )
    except StrategyEvidenceError as error:
        _http_error(error)


@router.get("/evidence/{artifact_id}")
def governance_evidence_item(
    artifact_id: str,
    verify_source: bool = Query(default=True),
):
    try:
        return _query_service().evidence_item(
            artifact_id,
            verify_source=verify_source,
        )
    except (StrategyGovernanceQueryError, StrategyEvidenceError) as error:
        _http_error(error)


@router.get("/proposals")
def governance_proposals(
    limit: int = Query(default=100, ge=1, le=500),
    verify: bool = Query(default=False),
):
    try:
        return _query_service().proposals(limit=limit, verify=verify)
    except (StrategyGovernanceQueryError, StrategyChangeError) as error:
        _http_error(error)


@router.post("/proposals", status_code=201)
def create_governance_proposal(request: ProposalRequest):
    try:
        return _change_service().create_proposal(
            client_request_id=request.client_request_id,
            changes=request.changes,
            evidence_artifact_ids=request.evidence_artifact_ids,
            affected_horizons=request.affected_horizons,
            affected_regimes=request.affected_regimes,
        )
    except StrategyChangeError as error:
        _http_error(error)


@router.get("/proposals/{proposal_id}")
def governance_proposal_item(
    proposal_id: str,
    verify: bool = Query(default=True),
):
    try:
        return _query_service().proposal_item(
            proposal_id,
            verify=verify,
        )
    except (StrategyGovernanceQueryError, StrategyChangeError) as error:
        _http_error(error)


@router.post("/proposals/{proposal_id}/approve")
def approve_governance_proposal(
    proposal_id: str,
    request: ApprovalRequest | None = None,
):
    try:
        return _change_service().approve_proposal(
            proposal_id=proposal_id,
            approved_by=(
                request.approved_by if request is not None else "LOCAL_USER"
            ),
        )
    except StrategyChangeError as error:
        _http_error(error)


@router.get("/approvals")
def governance_approvals(
    limit: int = Query(default=100, ge=1, le=500),
):
    try:
        return _query_service().approvals(limit=limit)
    except (StrategyGovernanceQueryError, StrategyChangeError) as error:
        _http_error(error)


@router.get("/approvals/{approval_id}")
def governance_approval_item(approval_id: str):
    try:
        return _query_service().approval_item(approval_id)
    except (StrategyGovernanceQueryError, StrategyChangeError) as error:
        _http_error(error)


@router.get("/production-policy")
def governance_production_policy():
    try:
        return _query_service().production_policy()
    except (StrategyGovernanceQueryError, SelectionPolicyError) as error:
        _http_error(error)


@router.post("/production-policy/activate")
def activate_governance_policy(request: ActivationRequest):
    try:
        return _selection_registry().activate_approved_policy(
            approval_artifact_id=request.approval_artifact_id,
            expected_active_policy_id=request.expected_active_policy_id,
        )
    except (StrategyChangeError, SelectionPolicyError) as error:
        _http_error(error)


@router.post("/production-policy/rollback")
def rollback_governance_policy(request: RollbackRequest):
    try:
        return _selection_registry().rollback_selection_policy(
            expected_active_policy_id=request.expected_active_policy_id,
        )
    except SelectionPolicyError as error:
        _http_error(error)
