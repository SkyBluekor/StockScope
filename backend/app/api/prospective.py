from __future__ import annotations

import os
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.core.config import PROJECT_ROOT
from app.prospective.rank_comparison import compare_capture_candidates
from app.prospective.decision_ledger import read_decision_ledger
from app.prospective.comparison_observation import evaluate_comparison_capture
from app.prospective.capture_observation_journal import (
    list_journal, capture_journal, virtual_execution_for_sample,
)
from app.prospective.capture_paper_review import review_capture, review_capture_series
from app.prospective.saved_capture_portfolio import review_saved_portfolio
from app.prospective.paper_history import PaperHistory, history_path
from app.prospective.saved_loss_review import review_saved_losses
from app.prospective.saved_capture_comparison import compare_saved_captures
from app.prospective.stock_capture_timeline import stock_capture_timeline
from app.prospective import (
    ProspectiveCatalogError,
    ProspectiveEvaluationError,
    ProspectiveService,
)


router = APIRouter(
    prefix="/simulation/prospective",
    tags=["simulation-prospective"],
)

DEFAULT_SIMULATION_DB = (
    PROJECT_ROOT / "backend" / "runtime" / "simulation" / "simulation.db"
)
DEFAULT_MARKET_DB = (
    PROJECT_ROOT / "backend" / "runtime" / "market_history" / "market_history.db"
)


class ProtocolRequest(BaseModel):
    client_request_id: str = Field(min_length=1, max_length=200)
    name: str = Field(default="Prospective 평가", min_length=1, max_length=160)
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    strategy: str | None = Field(default=None, max_length=100)
    development_start: str | None = None
    development_end: str | None = None
    holdout_start: str | None = None
    holdout_end: str | None = None
    purge_trading_days: int = Field(default=20, ge=1, le=120)
    max_holding_days: int = Field(default=20, ge=1, le=120)
    round_trip_cost_pct: float = Field(default=0.0, ge=0, le=5)
    fee_pct: float = Field(default=0.0, ge=0, le=5)
    tax_pct: float = Field(default=0.0, ge=0, le=5)
    slippage_pct: float = Field(default=0.0, ge=0, le=5)
    execution_mode: Literal["PRODUCTION_POLICY", "OBSERVATION_ONLY"] = (
        "PRODUCTION_POLICY"
    )


class EvaluationRunRequest(BaseModel):
    client_request_id: str = Field(min_length=1, max_length=200)
    protocol_id: str = Field(min_length=1, max_length=200)


def _service() -> ProspectiveService:
    simulation_db = Path(
        os.getenv("STOCKSCOPE_SIM_DB")
        or DEFAULT_SIMULATION_DB
    )
    market_db = Path(
        (os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB"))
        or DEFAULT_MARKET_DB
    )
    return ProspectiveService(simulation_db, market_db)


def _raise(error: Exception) -> None:
    code = getattr(error, "code", "PROSPECTIVE_ERROR")
    message = getattr(error, "message", str(error))
    if code in {
        "PROSPECTIVE_PROTOCOL_NOT_FOUND",
        "PROSPECTIVE_EVALUATION_RUN_NOT_FOUND",
        "PROSPECTIVE_MARKET_STORE_NOT_FOUND",
    }:
        status = 404
    elif code in {
        "PROSPECTIVE_MIGRATION_REQUIRED",
        "PROSPECTIVE_SCHEMA_UNSUPPORTED",
        "PROSPECTIVE_EVALUATION_ALREADY_RUNNING",
        "PROSPECTIVE_EXIT_POLICY_CHANGED",
        "PROSPECTIVE_RUN_REQUEST_CONFLICT",
    }:
        status = 409
    else:
        status = 422
    raise HTTPException(
        status_code=status,
        detail={"code": code, "message": message},
    ) from error


@router.get("/status")
def prospective_status():
    try:
        return _service().catalog.status_summary()
    except ProspectiveCatalogError as error:
        _raise(error)


@router.get("/captures")
def list_prospective_captures(
    limit: int = Query(default=100, ge=1, le=500),
):
    try:
        return _service().catalog.list_captures(limit=limit)
    except ProspectiveCatalogError as error:
        _raise(error)


@router.get("/capture-journal")
def list_scanner_capture_journal(
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = 0,
):
    """User-facing saved Scanner history; never starts another Scanner job."""
    service = _service()
    return list_journal(service.catalog.db_path, limit=limit, offset=offset)


@router.get("/capture-journal/{capture_id}/samples/{sample_index}/virtual-execution")
def get_scanner_capture_virtual_execution(
    capture_id: str,
    sample_index: int,
    as_of: date | None = Query(default=None),
):
    """Compute one frozen-policy virtual replay only when the user expands a saved row."""
    service = _service()
    return virtual_execution_for_sample(
        service.catalog.db_path,
        service.evaluator.market.db_path,
        capture_id=capture_id,
        sample_index=sample_index,
        as_of=as_of,
    )


@router.get("/capture-journal/{capture_id}/paper-review")
def get_scanner_capture_paper_review(
    capture_id: str,
    purchase_budget_won: int = Query(default=1000000, ge=1, le=100000000),
    holding_days: int = Query(default=20, ge=5, le=20),
    round_trip_cost_pct: float = Query(default=0.3, ge=0, le=5),
):
    """Hypothetical independently allocated recommendation outcomes; no writes."""
    service = _service()
    return review_capture(service.catalog.db_path, service.evaluator.market.db_path,
                          capture_id=capture_id, purchase_budget_won=purchase_budget_won,
                          holding_days=holding_days, round_trip_cost_pct=round_trip_cost_pct)


@router.get("/paper-review-series")
def get_scanner_capture_paper_series(
    purchase_budget_won: int = Query(default=1000000, ge=1, le=100000000),
    holding_days: int = Query(default=20, ge=5, le=20),
    round_trip_cost_pct: float = Query(default=0.3, ge=0, le=5),
    window_days: int = Query(default=30, ge=0, le=365),
    limit: int = Query(default=10, ge=1, le=10),
    offset: int = Query(default=0, ge=0, le=100000),
    reference_date: date | None = Query(default=None),
):
    """Read-only bounded page of independent recommendation signals across saved dates."""
    service = _service()
    return review_capture_series(service.catalog.db_path, service.evaluator.market.db_path,
                                 purchase_budget_won=purchase_budget_won, holding_days=holding_days,
                                 round_trip_cost_pct=round_trip_cost_pct, window_days=window_days,
                                 limit=limit, offset=offset, reference_date=reference_date)


@router.get("/paper-portfolio")
def get_saved_capture_portfolio(
    initial_capital_won: int = Query(default=10000000, ge=1, le=100000000),
    position_limit: int = Query(default=5, ge=1, le=20),
    holding_days: int = Query(default=20, ge=5, le=20),
    round_trip_cost_pct: float = Query(default=0.3, ge=0, le=5),
    window_days: int = Query(default=30, ge=7, le=90),
    reference_date: date | None = Query(default=None),
    fixed_start: date | None = Query(default=None),
):
    """Bounded saved-signal shared-capital replay; no writes or real orders."""
    service = _service()
    return review_saved_portfolio(service.catalog.db_path, service.evaluator.market.db_path,
                                  initial_capital_won=initial_capital_won, position_limit=position_limit,
                                  holding_days=holding_days, round_trip_cost_pct=round_trip_cost_pct,
                                  window_days=window_days, reference_date=reference_date,
                                  **({"fixed_start":fixed_start} if fixed_start is not None else {}))


class PaperHistoryRequest(BaseModel):
    initial_capital_won: int = Field(default=10000000, ge=1, le=100000000)
    position_limit: int = Field(default=5, ge=1, le=20)
    holding_days: Literal[5, 10, 20] = 20
    round_trip_cost_pct: float = Field(default=0.3, ge=0, le=5)
    window_days: Literal[7, 30, 90] = 30
    reference_date: date | None = None
    expected_cutoff: date | None = None
    fixed_start: date | None = None


def _paper_history():
    # Resolve the same two source paths as the read-only portfolio route.
    # The archive lives separately from the source stores.
    simulation_db = Path(os.getenv("STOCKSCOPE_SIM_DB") or DEFAULT_SIMULATION_DB)
    market_db = Path(os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB") or DEFAULT_MARKET_DB)
    return PaperHistory(history_path(simulation_db, market_db)), simulation_db, market_db


@router.get("/paper-portfolio-history")
def list_paper_portfolio_history(limit: int = Query(default=20, ge=1, le=50),
                                 before: int | None = Query(default=None, ge=1)):
    archive, _, _ = _paper_history()
    return archive.list(limit=limit, before=before)


@router.get("/paper-portfolio-history/{snapshot_id}")
def get_paper_portfolio_history(snapshot_id: str):
    archive, _, _ = _paper_history()
    return archive.get(snapshot_id)


@router.post("/paper-portfolio-history")
def calculate_and_archive_paper_portfolio(request: PaperHistoryRequest):
    """Explicit archive write only. Never accept client-supplied performance."""
    archive, simulation_db, market_db = _paper_history()
    # expected_cutoff is a precondition on automated writes, not a replay input.
    inputs = request.model_dump(mode="json", exclude_none=True, exclude={"expected_cutoff"})
    report = review_saved_portfolio(simulation_db, market_db, **request.model_dump(exclude={"expected_cutoff"},exclude_none=True))
    if report.get("status") != "READY":
        saved = {"status": "NOT_SAVED", "reason": "EVALUATION_INCOMPLETE"}
    elif request.expected_cutoff is not None and report.get("assumptions", {}).get("cutoff") != request.expected_cutoff.isoformat():
        saved = {"status": "NOT_SAVED", "reason": "CONFIRMED_DATE_CHANGED"}
    else:
        saved = archive.save(inputs, report)
    return {"contract":"STOCKSCOPE_PAPER_HISTORY_WRITE_V1","report":report,"archive":saved,
            "production_change_allowed":False,"source_db_writes":0,"real_orders":0}


@router.get("/paper-strategy-comparison")
def get_saved_strategy_comparison(
    excluded_strategy: str = Query(default="", max_length=100),
    initial_capital_won: int = Query(default=10000000, ge=1, le=100000000),
    position_limit: int = Query(default=5, ge=1, le=20),
    holding_days: int = Query(default=20, ge=5, le=20),
    round_trip_cost_pct: float = Query(default=0.3, ge=0, le=5),
    window_days: int = Query(default=30, ge=7, le=90),
    reference_date: date | None = Query(default=None),
):
    """Compare saved-signal strategy exclusion, on the same read-only source snapshot."""
    service = _service()
    result = review_saved_portfolio(service.catalog.db_path, service.evaluator.market.db_path,
        initial_capital_won=initial_capital_won, position_limit=position_limit,
        holding_days=holding_days, round_trip_cost_pct=round_trip_cost_pct,
        window_days=window_days, reference_date=reference_date, comparison_strategy=excluded_strategy)
    body = {k: result.get(k) for k in ("status","reason","detail","assumptions","coverage","benchmarks")}
    comparison = result.get("strategy_comparison")
    if result["status"] == "READY":
        if comparison is None:
            body.update(status="INSUFFICIENT_EVIDENCE", reason="COMPARISON_UNAVAILABLE")
        else:
            body.update(status=comparison["status"], reason=comparison.get("reason"), detail=comparison.get("detail"))
    return {**body,"contract":"STOCKSCOPE_SAVED_STRATEGY_COMPARISON_V1","read_only":True,
            "production_change_allowed":False,"performance_conclusion_allowed":False,
            "comparison":comparison}


@router.get("/paper-loss-review")
def get_saved_loss_review(
    purchase_budget_won: int = Query(default=1000000, ge=1, le=100000000),
    holding_days: int = Query(default=20, ge=5, le=20),
    round_trip_cost_pct: float = Query(default=0.3, ge=0, le=5),
    window_days: int = Query(default=30, ge=7, le=90),
    reference_date: date | None = Query(default=None),
):
    """Investigate saved hypothetical losses and compare research-only cooldowns."""
    service = _service()
    return review_saved_losses(service.catalog.db_path, service.evaluator.market.db_path,
                               purchase_budget_won=purchase_budget_won, holding_days=holding_days,
                               round_trip_cost_pct=round_trip_cost_pct, window_days=window_days,
                               reference_date=reference_date)


@router.get("/stock-history/{market}/{ticker}")
def get_scanner_stock_timeline(
    market: Literal["KOSPI", "KOSDAQ"],
    ticker: str,
    limit: int = Query(default=20, ge=1, le=30),
    offset: int = Query(default=0, ge=0, le=100000),
):
    """Per-stock, saved-only Scanner timeline. No Scanner/market writes."""
    service = _service()
    return stock_capture_timeline(
        service.catalog.db_path, service.evaluator.market.db_path,
        market=market, ticker=ticker, limit=limit, offset=offset,
    )


@router.get("/captures/{capture_id}/observation-journal")
def get_scanner_capture_observation_journal(capture_id: str):
    """Frozen 5/10/20-session EOD follow-up, read-only and non-executable."""
    service = _service()
    return capture_journal(
        service.catalog.db_path, service.evaluator.market.db_path,
        capture_id=capture_id,
    )


@router.get("/captures/{capture_id}/comparison-ledger")
def get_scanner_comparison_ledger(
    capture_id: str,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    role: str | None = None,
    sampled_only: bool = False,
):
    """P1 saved population and comparison sample; read-only, no reranking."""
    return read_decision_ledger(
        db_path=_service().catalog.db_path, capture_id=capture_id,
        limit=limit, offset=offset, role=role, sampled_only=sampled_only,
    )


@router.get("/captures/{capture_id}/comparison-observations")
def get_scanner_comparison_observations(capture_id: str):
    """Current saved-market comparison observations; never writes or fetches."""
    service = _service()
    return evaluate_comparison_capture(service.catalog.db_path, service.evaluator.market.db_path, capture_id=capture_id)


@router.get("/captures/{capture_id}/cohort-observation")
def get_comparison_cohort_observation(capture_id: str):
    from app.prospective.cohort_observation import comparison_cohort_report
    service = _service()
    return comparison_cohort_report(service.catalog.db_path, service.evaluator.market.db_path,
                                    capture_id=capture_id)


@router.get("/captures/{capture_id}/compare-history")
def compare_scanner_capture_history(
    capture_id: str,
    previous_capture_id: str = Query(min_length=1, max_length=128),
):
    """Compare recorded candidate lists from two COMPLETE Scanner runs."""
    return compare_saved_captures(
        _service().catalog.db_path,
        previous_capture_id=previous_capture_id,
        current_capture_id=capture_id,
    )


@router.get("/captures/{capture_id}/candidate-comparison")
def compare_scanner_candidates(
    capture_id: str,
    left_sample_index: int = Query(ge=0),
    right_sample_index: int = Query(ge=0),
):
    """Explain recorded Scanner order; never modify candidate rankings."""
    result = compare_capture_candidates(
        db_path=_service().catalog.db_path,
        capture_id=capture_id,
        left_sample_index=left_sample_index,
        right_sample_index=right_sample_index,
    )
    if result["status"] in {"INVALID_COMPARISON_PAIR", "SAMPLE_NOT_FOUND"}:
        raise HTTPException(status_code=422, detail={
            "code": result["status"], "message": "유효한 서로 다른 두 후보를 선택하세요.",
        })
    if result["status"] == "CAPTURE_NOT_FOUND":
        raise HTTPException(status_code=404, detail={
            "code": result["status"], "message": "Scanner 캡처를 찾지 못했습니다.",
        })
    return result


@router.get("/protocols")
def list_prospective_protocols():
    try:
        return _service().catalog.list_protocols()
    except ProspectiveCatalogError as error:
        _raise(error)


@router.post("/protocols", status_code=201)
def create_prospective_protocol(request: ProtocolRequest):
    try:
        return _service().create_protocol(
            client_request_id=request.client_request_id,
            name=request.name,
            market_scope=request.market_scope,
            strategy=request.strategy,
            development_start=request.development_start,
            development_end=request.development_end,
            holdout_start=request.holdout_start,
            holdout_end=request.holdout_end,
            purge_trading_days=request.purge_trading_days,
            max_holding_days=request.max_holding_days,
            round_trip_cost_pct=request.round_trip_cost_pct,
            fee_pct=request.fee_pct,
            tax_pct=request.tax_pct,
            slippage_pct=request.slippage_pct,
            execution_mode=request.execution_mode,
        )
    except ProspectiveCatalogError as error:
        _raise(error)


@router.get("/evaluation-runs")
def list_prospective_evaluation_runs(
    limit: int = Query(default=50, ge=1, le=200),
):
    try:
        return _service().catalog.list_evaluation_runs(limit=limit)
    except ProspectiveCatalogError as error:
        _raise(error)


@router.post("/evaluation-runs", status_code=201)
def create_prospective_evaluation_run(request: EvaluationRunRequest):
    try:
        return _service().create_evaluation_run(
            protocol_id=request.protocol_id,
            client_request_id=request.client_request_id,
        )
    except ProspectiveCatalogError as error:
        _raise(error)


@router.post("/evaluation-runs/{run_id}/execute")
def execute_prospective_evaluation_run(run_id: str):
    try:
        return _service().execute_evaluation_run(run_id)
    except (ProspectiveCatalogError, ProspectiveEvaluationError) as error:
        _raise(error)


@router.post("/evaluation-runs/{run_id}/cancel")
def cancel_prospective_evaluation_run(run_id: str):
    try:
        return _service().cancel_evaluation_run(run_id)
    except ProspectiveCatalogError as error:
        _raise(error)


@router.get("/evaluation-runs/{run_id}")
def get_prospective_evaluation_run(run_id: str):
    try:
        return _service().evaluation_detail(run_id)
    except ProspectiveCatalogError as error:
        _raise(error)


# Client diagnostic observations are deliberately separate from the authoritative
# recommendation ledger. They cannot alter captures or promote a strategy.
from app.prospective.quant_decisions import persist_quant_decision, list_quant_decisions
from pydantic import ConfigDict
import sqlite3


class QuantGate(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    code: str = Field(max_length=40)
    state: Literal["PASS", "FAIL", "UNKNOWN", "NOT_RUN"]
    observed: float | None = None
    threshold: float | None = None
    unit: str | None = Field(default=None, max_length=16)
    n: int | None = Field(default=None, ge=0)
    reason: str | None = Field(default=None, max_length=100)


class QuantRow(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    code: str = Field(pattern=r"^\d{6}$")
    market: Literal["KOSPI", "KOSDAQ"]
    strategy: str = Field(max_length=100)
    strategy_version: str | None = Field(default=None, max_length=200)
    sample_index: int | None = Field(default=None, ge=0)
    price: float | None = None
    reason: str = Field(max_length=200)
    action: str = Field(max_length=80)
    shares: int = Field(ge=0)
    shadow_shares: int = Field(ge=0)
    shadow_mean_pct: float | None = None
    shadow_n: int | None = Field(default=None, ge=0)
    gates: list[QuantGate] = Field(max_length=20)
    entry_min: float | None = None
    entry_max: float | None = None


class QuantDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    policy_version: Literal["PHASE3_EOD_COMPAT_V1", "PHASE5A_ENTRY_CONTRACT_V1"]
    capture_id: str | None = Field(default=None, max_length=200)
    generated_at: str = Field(max_length=64)
    as_of: date
    scope: Literal["ALL", "KOSPI", "KOSDAQ"]
    amount: int = Field(gt=0, le=999_999_999_999_999)
    slots: int = Field(ge=1, le=10)
    reserve: int = Field(ge=0, le=100)
    cost_pct: float = Field(ge=0, le=5)
    loss_limit: int | None = Field(default=None, ge=0)
    universe: int = Field(ge=0)
    quick: int = Field(ge=0)
    deep: int = Field(ge=0)
    returned: int = Field(ge=0)
    rows: list[QuantRow] = Field(max_length=500)


def _quant_path():
    return Path(os.getenv("STOCKSCOPE_SIM_DB") or DEFAULT_SIMULATION_DB)


@router.post("/quant-decisions")
def record_quant_decision(payload: QuantDecision):
    try:
        from app.decision.contract import POLICY, validate_snapshot
        body = payload.model_dump(mode="json")
        if body["policy_version"] == POLICY:
            validate_snapshot(body)
        else:
            # Preserve the legacy hash and immutable diagnostic record identity.
            for row in body["rows"]:
                row.pop("entry_min", None)
                row.pop("entry_max", None)
        return persist_quant_decision(_quant_path(), body)
    except (ValueError, sqlite3.Error) as exc:
        raise HTTPException(status_code=503, detail="판정 기록 저장 실패") from exc


@router.get("/quant-decisions")
def quant_decisions(limit: int = Query(10, ge=1, le=30)):
    try:
        return {"revisions": list_quant_decisions(_quant_path(), limit)}
    except sqlite3.Error as exc:
        raise HTTPException(status_code=503, detail="판정 기록 조회 실패") from exc


@router.get("/quant-decisions/{revision_id}/outcomes")
def quant_decision_outcomes(revision_id: str):
    from app.prospective.quant_decisions import read_revision, compare_revision
    if len(revision_id)!=64 or any(c not in "0123456789abcdef" for c in revision_id):
        raise HTTPException(status_code=404, detail="판정 기록 없음")
    rev=read_revision(_quant_path(),revision_id)
    if not rev:
        raise HTTPException(status_code=404,detail="판정 기록 없음")
    d=rev["decision"]
    if not d.get("capture_id"):
        return {"status":"CAPTURE_ID_MISSING"}
    market=Path(os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB") or DEFAULT_MARKET_DB)
    paper=review_capture(_quant_path(),market,capture_id=d["capture_id"],holding_days=20,
                         purchase_budget_won=min(d["amount"],100_000_000),round_trip_cost_pct=d["cost_pct"])
    obs=evaluate_comparison_capture(_quant_path(),market,capture_id=d["capture_id"])
    return {"status":"RESEARCH_ONLY","paper_status":paper.get("status"),"comparison_status":obs.get("status"),
            **compare_revision(rev,paper.get("rows",[]),obs.get("members",[]))}
