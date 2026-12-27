from __future__ import annotations

import asyncio
from datetime import date
import os
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.backtest import BacktestConfig, BacktestService
from app.backtest.jobs import BacktestJobCancelled, backtest_jobs
from app.backtest.exit_policy_selection import ExitPolicySelectionConfig
from app.backtest.exit_policy_validation_runner import (
    ExitPolicyValidationCheckpoint,
    ExitPolicyValidationRunnerConfig,
)
from app.backtest.risk_validation import RiskPolicyValidationService
from app.prospective.scanner_observer import ObservedStockScannerService as StockScannerService
from app.backtest.market_store import HistoricalMarketStore
from app.backtest.scanner_candidate_recheck import (
    attach_recheck_execution_lineage,
    independently_recheck_unreturned_candidate,
)
from app.backtest.data_preparation_plan import plan_scanner_data, plan_scanner_evidence_data
from app.backtest.production_exit_policy import ProductionExitPolicyRegistry
from app.core.config import PROJECT_ROOT, get_settings
from app.prospective import (
    ProspectiveReferenceCaptureService,
    ProspectiveService,
)
from app.jev.review_presentation import enrich_scanner_result_with_ai_presentation
from app.prospective.rank_audit_adapter import extract_rank_evidence_from_audit
from app.prospective.rank_evidence import persist_rank_evidence
from app.prospective.decision_ledger import persist_decision_ledger
from app.horizon import (
    HorizonPolicyError,
    require_horizon_activatable,
    resolve_horizon_context,
)
from app.market.providers import KrxProvider
from app.market.providers.base import ProviderError, ProviderNotConfigured
from app.strategy.production_selection_policy import (
    ProductionStrategySelectionRegistry,
    SelectionPolicyPin,
)

router = APIRouter(prefix="/backtest", tags=["backtest"])


def _scanner_service(api_key: str | None) -> StockScannerService:
    """Use the explicitly configured market DB for UI preview and live Scanner.

    Without an override preserve the pinned production Scanner defaults.
    """
    store_path = os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB")
    if store_path:
        return StockScannerService(
            KrxProvider(api_key),
            market_store=HistoricalMarketStore(Path(store_path)),
        )
    return StockScannerService(KrxProvider(api_key))


def _selection_policy_registry() -> ProductionStrategySelectionRegistry:
    """Use the same policy runtime binding as Strategy Governance.

    No automatic policy activation: missing or invalid refs still resolve to
    the existing verified LEGACY/ROLLBACK fallbacks.
    """
    override = (os.getenv("STOCKSCOPE_STRATEGY_SELECTION_RUNTIME_DIR") or "").strip()
    if override:
        return ProductionStrategySelectionRegistry(runtime_dir=Path(override))
    return ProductionStrategySelectionRegistry()


def _prospective_service() -> ProspectiveService:
    simulation_db = Path(
        os.getenv("STOCKSCOPE_SIM_DB")
        or PROJECT_ROOT / "backend" / "runtime" / "simulation" / "simulation.db"
    )
    market_db = Path(
        (os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB"))
        or PROJECT_ROOT / "backend" / "runtime" / "market_history" / "market_history.db"
    )
    return ProspectiveService(simulation_db, market_db)


def _prospective_reference_capture_service() -> ProspectiveReferenceCaptureService:
    simulation_db = Path(
        os.getenv("STOCKSCOPE_SIM_DB")
        or PROJECT_ROOT / "backend" / "runtime" / "simulation" / "simulation.db"
    )
    market_db = Path(
        (os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB"))
        or PROJECT_ROOT / "backend" / "runtime" / "market_history" / "market_history.db"
    )
    macro_db = Path(
        os.getenv("STOCKSCOPE_MACRO_DB")
        or PROJECT_ROOT / "backend" / "runtime" / "macro" / "macro.db"
    )
    return ProspectiveReferenceCaptureService(
        simulation_db=simulation_db,
        market_db=market_db,
        macro_db=macro_db,
    )



class ScannerRecheckCandidate(BaseModel):
    """Client-supplied reference, not independently verified historical evidence."""
    market: Literal["KOSPI", "KOSDAQ"]
    code: str = Field(..., pattern=r"^[0-9]{6}$")
    name: str = Field(default="", max_length=120)
    source_data_date: date
    source_action: str = Field(default="", max_length=80)
    source_strategy: str = Field(default="", max_length=80)
    source_input_fingerprint_id: str | None = Field(default=None, max_length=128)
    source_policy_id: str | None = Field(default=None, max_length=160)
    source_policy_hash: str | None = Field(default=None, max_length=128)
    source_capture_id: str | None = Field(default=None, max_length=160)


class ScannerRequest(BaseModel):
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    as_of_date: str | None = None
    known_data_date: str | None = None
    candidate_limit: int = Field(default=5, ge=1, le=10)
    force_refresh: bool = False
    expand_review: bool = False
    allow_large_sync: bool = False
    horizon_intent: str | None = None
    # Default preserves the old Scanner execution contract. This explicit
    # mode records a user-selected time horizon for local V4 inspection ONLY.
    horizon_purpose: Literal["PRODUCTION_POLICY", "LOCAL_REVIEW_ONLY"] = "PRODUCTION_POLICY"
    recheck_candidate: ScannerRecheckCandidate | None = None


class ScannerEvidencePrepareRequest(BaseModel):
    market: Literal["KOSPI", "KOSDAQ"]
    code: str = Field(..., min_length=1, max_length=12)
    strategy: str = Field(default="", max_length=80)
    data_end: str = Field(..., min_length=10, max_length=10)
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    candidate_limit: int = Field(default=5, ge=1, le=10)
    allow_large_sync: bool = False


class ScannerFreshnessRequest(BaseModel):
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    known_data_date: str | None = None


class ScannerDataPlanRequest(BaseModel):
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    as_of_date: str | None = None
    candidate_limit: int = Field(default=5, ge=1, le=10)


class ScannerDataIntegrityAuditRequest(BaseModel):
    market_scope: Literal["ALL", "KOSPI", "KOSDAQ"] = "ALL"
    as_of_date: str | None = None
    trace_code: str = Field(default="192820", min_length=1, max_length=12)

class PullbackBacktestRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=12)
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI"
    start_date: str
    end_date: str
    initial_capital: float = Field(default=10_000_000, gt=0, le=1_000_000_000_000)
    max_holding_days: int = Field(default=20, ge=1, le=120)
    round_trip_cost_pct: float = Field(default=0.0, ge=0, le=5)


class ExitPolicySelectionStock(BaseModel):
    code: str = Field(..., min_length=1, max_length=12)
    market: Literal["KOSPI", "KOSDAQ"]


class ExitPolicySelectionRequest(BaseModel):
    stocks: list[ExitPolicySelectionStock]
    start_date: str
    end_date: str
    initial_capital: float = Field(default=10_000_000, gt=0, le=1_000_000_000_000)
    max_holding_days: int = Field(default=20, ge=1, le=120)
    round_trip_cost_pct: float = Field(default=0.0, ge=0, le=5)
    minimum_stock_count: int = Field(default=3, ge=2, le=30)
    minimum_total_trades: int = Field(default=30, ge=10, le=10000)
    post_target2_research_days: int = Field(default=60, ge=1, le=240)


class ExitPolicyValidationRunnerRequest(BaseModel):
    start_date: str
    end_date: str
    markets: list[Literal["KOSPI", "KOSDAQ"]] = Field(default_factory=lambda: ["KOSPI", "KOSDAQ"])
    max_stocks: int = Field(default=20, ge=2, le=30)
    minimum_coverage_pct: float = Field(default=90.0, ge=50, le=100)
    initial_capital: float = Field(default=10_000_000, gt=0, le=1_000_000_000_000)
    max_holding_days: int = Field(default=20, ge=1, le=120)
    round_trip_cost_pct: float = Field(default=0.0, ge=0, le=5)
    minimum_stock_count: int = Field(default=3, ge=2, le=30)
    minimum_total_trades: int = Field(default=30, ge=10, le=10000)
    post_target2_research_days: int = Field(default=60, ge=1, le=240)
    force_refresh: bool = False


def _validation_runner_config(payload: ExitPolicyValidationRunnerRequest) -> ExitPolicyValidationRunnerConfig:
    markets = tuple(dict.fromkeys(payload.markets))
    return ExitPolicyValidationRunnerConfig(
        start_date=payload.start_date,
        end_date=payload.end_date,
        markets=markets,
        max_stocks=payload.max_stocks,
        minimum_coverage_pct=payload.minimum_coverage_pct,
        initial_capital=payload.initial_capital,
        max_holding_days=payload.max_holding_days,
        round_trip_cost_pct=payload.round_trip_cost_pct,
        minimum_stock_count=payload.minimum_stock_count,
        minimum_total_trades=payload.minimum_total_trades,
        post_target2_research_days=payload.post_target2_research_days,
    )


def _selection_configs(payload: ExitPolicySelectionRequest) -> list[BacktestConfig]:
    if len(payload.stocks) < 2 or len(payload.stocks) > 30:
        raise ValueError("Exit 정책 선택 검증 종목은 2~30개여야 합니다.")
    return [
        BacktestConfig(
            code=stock.code,
            market=stock.market,
            start_date=payload.start_date,
            end_date=payload.end_date,
            initial_capital=payload.initial_capital,
            max_holding_days=payload.max_holding_days,
            round_trip_cost_pct=payload.round_trip_cost_pct,
        )
        for stock in payload.stocks
    ]


def _config(payload: PullbackBacktestRequest) -> BacktestConfig:
    return BacktestConfig(
        code=payload.code,
        market=payload.market,
        start_date=payload.start_date,
        end_date=payload.end_date,
        initial_capital=payload.initial_capital,
        max_holding_days=payload.max_holding_days,
        round_trip_cost_pct=payload.round_trip_cost_pct,
    )


@router.post("/pullback")
async def pullback_backtest(payload: PullbackBacktestRequest) -> dict:
    """Compatibility endpoint. New UI uses the cancellable job API below."""
    settings = get_settings()
    service = BacktestService(KrxProvider(settings.krx_api_key))
    try:
        return await service.run_pullback(_config(payload))
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _run_job(job_id: str, config: BacktestConfig, api_key: str | None) -> None:
    service = BacktestService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        # asyncio.to_thread cannot forcibly kill a running Python thread. Raising from
        # its periodic progress callback makes the calculation stop at the next small
        # checkpoint after a user cancellation.
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run_pullback(
            config,
            progress=update_progress,
        )
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover - final containment for background jobs
        backtest_jobs.fail(job_id, f"백테스트 처리 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/pullback/jobs", status_code=202)
async def create_pullback_backtest_job(payload: PullbackBacktestRequest) -> dict:
    settings = get_settings()
    job = backtest_jobs.create()
    task = asyncio.create_task(_run_job(job.job_id, _config(payload), settings.krx_api_key))
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


async def _run_risk_policy_validation_job(job_id: str, config: BacktestConfig, api_key: str | None) -> None:
    service = RiskPolicyValidationService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run(config, progress=update_progress)
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover - final containment for background jobs
        backtest_jobs.fail(job_id, f"Risk 정책 교차검증 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/pullback/risk-policy-validation/jobs", status_code=202)
async def create_risk_policy_validation_job(payload: PullbackBacktestRequest) -> dict:
    """Automatically validate all v0.19.5 Risk-policy experiments on same-market peers."""
    settings = get_settings()
    job = backtest_jobs.create()
    task = asyncio.create_task(
        _run_risk_policy_validation_job(job.job_id, _config(payload), settings.krx_api_key)
    )
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


@router.post("/exit-policy-audit")
async def exit_policy_audit(payload: PullbackBacktestRequest) -> dict:
    """Research-only comparison. Does not change the live/Scanner exit policy."""
    settings = get_settings()
    service = BacktestService(KrxProvider(settings.krx_api_key))
    try:
        return await service.run_exit_policy_audit(_config(payload))
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _run_exit_policy_audit_job(job_id: str, config: BacktestConfig, api_key: str | None) -> None:
    service = BacktestService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run_exit_policy_audit(config, progress=update_progress)
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        backtest_jobs.fail(job_id, f"Exit 정책 연구 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/exit-policy-audit/jobs", status_code=202)
async def create_exit_policy_audit_job(payload: PullbackBacktestRequest) -> dict:
    settings = get_settings()
    job = backtest_jobs.create()
    task = asyncio.create_task(_run_exit_policy_audit_job(job.job_id, _config(payload), settings.krx_api_key))
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


@router.post("/exit-policy-selection")
async def exit_policy_selection(payload: ExitPolicySelectionRequest) -> dict:
    """Research-only multi-stock validation. Production Exit policy stays unchanged."""
    settings = get_settings()
    service = BacktestService(KrxProvider(settings.krx_api_key))
    try:
        return await service.run_exit_policy_selection(
            _selection_configs(payload),
            selection_config=ExitPolicySelectionConfig(
                minimum_stock_count=payload.minimum_stock_count,
                minimum_total_trades=payload.minimum_total_trades,
            ),
            post_target2_research_days=payload.post_target2_research_days,
        )
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _run_exit_policy_selection_job(
    job_id: str,
    configs: list[BacktestConfig],
    selection_config: ExitPolicySelectionConfig,
    post_target2_research_days: int,
    api_key: str | None,
) -> None:
    service = BacktestService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run_exit_policy_selection(
            configs,
            selection_config=selection_config,
            post_target2_research_days=post_target2_research_days,
            progress=update_progress,
        )
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        backtest_jobs.fail(job_id, f"Exit 정책 선택 검증 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/exit-policy-selection/jobs", status_code=202)
async def create_exit_policy_selection_job(payload: ExitPolicySelectionRequest) -> dict:
    settings = get_settings()
    try:
        configs = _selection_configs(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    selection_config = ExitPolicySelectionConfig(
        minimum_stock_count=payload.minimum_stock_count,
        minimum_total_trades=payload.minimum_total_trades,
    )
    job = backtest_jobs.create()
    task = asyncio.create_task(
        _run_exit_policy_selection_job(
            job.job_id,
            configs,
            selection_config,
            payload.post_target2_research_days,
            settings.krx_api_key,
        )
    )
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


async def _run_exit_policy_validation_runner_job(
    job_id: str,
    runner_config: ExitPolicyValidationRunnerConfig,
    force_refresh: bool,
    api_key: str | None,
) -> None:
    service = BacktestService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run_exit_policy_validation_runner(
            runner_config,
            force_refresh=force_refresh,
            progress=update_progress,
        )
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        backtest_jobs.fail(job_id, f"Exit 정책 검증 리포트 처리 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/exit-policy-validation/jobs", status_code=202)
async def create_exit_policy_validation_runner_job(payload: ExitPolicyValidationRunnerRequest) -> dict:
    settings = get_settings()
    try:
        runner_config = _validation_runner_config(payload)
        runner_config.validate()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    job = backtest_jobs.create()
    task = asyncio.create_task(
        _run_exit_policy_validation_runner_job(
            job.job_id,
            runner_config,
            payload.force_refresh,
            settings.krx_api_key,
        )
    )
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


@router.get("/exit-policy-validation/latest")
async def latest_exit_policy_validation_report() -> dict:
    report = ExitPolicyValidationCheckpoint().load_report()
    if report is None:
        return {"available": False, "report": None}
    return {"available": True, "report": report}


@router.get("/exit-policy-production/status")
async def exit_policy_production_status() -> dict:
    return ProductionExitPolicyRegistry().status()


@router.post("/exit-policy-production/activate")
async def activate_exit_policy_production(force: bool = False) -> dict:
    try:
        mapping = ProductionExitPolicyRegistry().activate_from_latest_validation(force=force)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "activated": True,
        "policy_version": mapping.get("policy_version"),
        "production_policy_changed": bool(mapping.get("production_policy_changed")),
        "validation_signature": mapping.get("validation_signature"),
        "strategies": mapping.get("strategies") or {},
    }


@router.post("/multi-strategy")
async def multi_strategy_backtest(payload: PullbackBacktestRequest) -> dict:
    """Compare all supported strategies on one shared historical dataset."""
    settings = get_settings()
    service = BacktestService(KrxProvider(settings.krx_api_key))
    try:
        return await service.run_multi_strategy(_config(payload))
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _run_multi_strategy_job(job_id: str, config: BacktestConfig, api_key: str | None) -> None:
    service = BacktestService(KrxProvider(api_key))

    def update_progress(payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, payload)

    try:
        result = await service.run_multi_strategy(config, progress=update_progress)
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        backtest_jobs.fail(job_id, f"전체 전략 검증 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/multi-strategy/jobs", status_code=202)
async def create_multi_strategy_backtest_job(payload: PullbackBacktestRequest) -> dict:
    settings = get_settings()
    job = backtest_jobs.create()
    task = asyncio.create_task(_run_multi_strategy_job(job.job_id, _config(payload), settings.krx_api_key))
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


async def _run_scanner_job(
    job_id: str,
    payload: ScannerRequest,
    api_key: str | None,
    selection_policy_pin: SelectionPolicyPin,
) -> None:
    service = _scanner_service(api_key)
    prospective = _prospective_service()
    progress_context: dict[str, object] = {
        "completed_stages": [],
        "reused_stages": [],
        "market_scope": payload.market_scope,
    }

    def update_progress(progress_payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        forwarded = dict(progress_payload)
        details = dict(forwarded.get("details") or {})
        for key in (
            "completed_stages",
            "reused_stages",
            "failed_stage",
            "market_scope",
            "resolved_as_of_date",
            "date_changed",
        ):
            if key in details:
                progress_context[key] = details[key]
            elif key in progress_context:
                details[key] = progress_context[key]
        forwarded["details"] = details
        backtest_jobs.update_progress(job_id, forwarded)

    try:
        resolved_as_of_date = payload.as_of_date
        if not resolved_as_of_date:
            freshness = await service.prepare_latest_confirmed_data(
                market_scope=payload.market_scope,
                known_data_date=payload.known_data_date,
                progress=update_progress,
            )
            resolved_as_of_date = freshness.get("resolved_as_of_date")
            if freshness.get("status") not in {"READY", "UPDATED"} or not resolved_as_of_date:
                progress_meta = ((freshness.get("diagnostics") or {}).get("progress") or {})
                update_progress({
                    "stage": "scanner_prepare_failed",
                    "message": freshness.get("message") or "최신 확정 시세 준비에 실패했습니다.",
                    "current": 0,
                    "total": 1,
                    "details": {
                        **progress_meta,
                        "stage_status": "FAILED",
                        "freshness_failure": freshness,
                    },
                })
                message = freshness.get("message") or "최신 확정 시세 준비에 실패했습니다."
                backtest_jobs.fail(job_id, message)
                prospective.try_mark_scanner_capture_terminal(
                    source_job_id=job_id,
                    status="FAILED",
                    error_code="SCANNER_PREPARE_FAILED",
                    error_message=message,
                )
                return
            update_progress({
                "stage": "scanner_prepare_complete",
                "message": freshness.get("message") or "최신 확정 시세 준비 완료",
                "current": 1,
                "total": 1,
                "details": {
                    **(((freshness.get("diagnostics") or {}).get("progress") or {})),
                    "stage_status": "COMPLETED",
                    "resolved_as_of_date": resolved_as_of_date,
                    "date_changed": bool(freshness.get("date_changed")),
                },
            })

        expand = payload.expand_review and payload.recheck_candidate is None
        if expand:
            service.expand_review = True
        result = await service.run(
            market_scope=payload.market_scope,
            as_of_date=resolved_as_of_date,
            candidate_limit=payload.candidate_limit,
            force_refresh=payload.force_refresh or expand,
            allow_large_sync=payload.allow_large_sync,
            progress=update_progress,
            selection_policy_pin=selection_policy_pin,
        )
        if isinstance(result, dict):
            if payload.recheck_candidate is not None:
                previous = payload.recheck_candidate.model_dump(mode="json")
                result["candidate_recheck"] = independently_recheck_unreturned_candidate(
                    service=service,
                    previous=previous,
                    scanner_result=result,
                    selection_policy_pin=selection_policy_pin,
                )
            rank_evidence_rows = extract_rank_evidence_from_audit(result)
            horizon_context = resolve_horizon_context(payload.horizon_intent).to_dict()
            horizon_context["purpose"] = payload.horizon_purpose
            # Record context only; the Scanner's baseline scoring, risk and
            # selection policy remain exactly as they were.
            result["horizon_context"] = horizon_context
            prospective_capture = prospective.try_finalize_scanner_capture(
                source_job_id=job_id,
                payload=payload,
                result=result,
                selection_policy_pin=selection_policy_pin,
            )
            result["prospective_capture"] = prospective_capture
            result["comparison_recording"] = persist_decision_ledger(
                db_path=prospective.catalog.db_path, capture=prospective_capture,
                source_job_id=job_id, ledger=getattr(service, "decision_ledger", None),
                result=result,
            )
            result["rank_evidence_recording"] = persist_rank_evidence(
                db_path=prospective.catalog.db_path,
                capture=prospective_capture,
                evidence_rows=rank_evidence_rows,
            )
            capture_id = prospective_capture.get("capture_id")
            if capture_id:
                result["prospective_reference_capture"] = (
                    _prospective_reference_capture_service().try_capture(
                        str(capture_id)
                    )
                )
            else:
                result["prospective_reference_capture"] = {
                    "status": "SKIPPED_BASE_CAPTURE_NOT_READY",
                    "capture_id": None,
                }

            effective_capture_id = (
                prospective_capture.get("canonical_capture_id")
                or prospective_capture.get("capture_id")
            )
            if payload.recheck_candidate is not None:
                result["candidate_recheck"] = attach_recheck_execution_lineage(
                    recheck=result["candidate_recheck"],
                    source_job_id=job_id,
                    capture=prospective_capture,
                )
            enrich_scanner_result_with_ai_presentation(result)
            result["execution_mode"] = "BASELINE_ONLY"
            result["jev_shadow"] = {
                "status": "NOT_REQUESTED",
                "reason": "BASELINE_ONLY",
                "capture_id": None,
                "source_capture_id": effective_capture_id,
                "baseline_mutated": False,
            }
            result["jev_review"] = {
                "status": "NOT_REQUESTED",
                "reason": "FEATURE_NOT_REQUESTED",
                "capture_id": effective_capture_id,
            }
    except BacktestJobCancelled:
        prospective.try_mark_scanner_capture_terminal(
            source_job_id=job_id,
            status="CANCELLED",
            error_code="SCANNER_CANCELLED",
            error_message="사용자가 Scanner 작업을 취소했습니다.",
        )
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        prospective.try_mark_scanner_capture_terminal(
            source_job_id=job_id,
            status="CANCELLED",
            error_code="SCANNER_CANCELLED",
            error_message="Scanner task가 취소되었습니다.",
        )
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        prospective.try_mark_scanner_capture_terminal(
            source_job_id=job_id,
            status="FAILED",
            error_code="SCANNER_FAILED",
            error_message=str(exc),
        )
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        prospective.try_mark_scanner_capture_terminal(
            source_job_id=job_id,
            status="FAILED",
            error_code="SCANNER_UNEXPECTED_FAILURE",
            error_message=str(exc),
        )
        backtest_jobs.fail(job_id, f"종목 찾기 처리 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        # Only the UI receives these rows. Keep captures and cached results unchanged.
        exploration = getattr(service, "exploration_rows", None)
        if isinstance(result, dict) and isinstance(exploration, list):
            result = {**result, "exploration_rows": exploration}
        if expand and isinstance(result, dict) and not result.get("partial_data"):
            result = {**result, "expanded_review": getattr(service, "expanded_review", None)
                      or {"failed": True, "candidates": []}}
        backtest_jobs.complete(job_id, result)


@router.post("/scanner/data-plan")
def scanner_data_plan(payload: ScannerDataPlanRequest) -> dict:
    """Read-only estimate; does not instantiate providers or write runtime files."""
    try:
        return plan_scanner_data(
            market_scope=payload.market_scope,
            as_of_date=payload.as_of_date,
            candidate_limit=payload.candidate_limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/scanner/evidence/data-plan")
def scanner_evidence_data_plan(payload: ScannerEvidencePrepareRequest) -> dict:
    """Read-only full-window evidence estimate; no provider or runtime writes."""
    try:
        return plan_scanner_evidence_data(
            market=payload.market,
            data_end=payload.data_end,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/scanner/freshness")
async def prepare_scanner_freshness(payload: ScannerFreshnessRequest) -> dict:
    """Resolve and persist the latest confirmed EOD before a user starts Scanner analysis."""
    settings = get_settings()
    service = _scanner_service(settings.krx_api_key)
    try:
        return await service.prepare_latest_confirmed_data(
            market_scope=payload.market_scope,
            known_data_date=payload.known_data_date,
        )
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/scanner/data-integrity-audit")
async def scanner_data_integrity_audit(payload: ScannerDataIntegrityAuditRequest) -> dict:
    """Force-read KRX for one EOD day, compare local cache/store, and correct the exact snapshot."""
    settings = get_settings()
    service = _scanner_service(settings.krx_api_key)
    try:
        return await service.audit_input_data(
            market_scope=payload.market_scope,
            as_of_date=payload.as_of_date,
            trace_code=payload.trace_code.strip().upper(),
        )
    except ProviderNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _run_scanner_evidence_job(
    job_id: str,
    payload: ScannerEvidencePrepareRequest,
    api_key: str | None,
    selection_policy_pin: SelectionPolicyPin,
) -> None:
    service = _scanner_service(api_key)

    def update_progress(progress_payload: dict) -> None:
        if backtest_jobs.is_cancelled(job_id):
            raise BacktestJobCancelled()
        backtest_jobs.update_progress(job_id, progress_payload)

    try:
        preparation = await service.prepare_three_year_evidence_data(
            market=payload.market,
            code=payload.code,
            data_end=payload.data_end,
            progress=update_progress,
        )
        update_progress({
            "stage": "evidence_reanalyze",
            "message": "준비된 3년 데이터를 반영해 후보 분석을 다시 계산하는 중",
            "current": 1,
            "total": 1,
            "details": {
                "overall_percent": 100,
                "market": payload.market,
                "code": payload.code.strip().upper(),
                "strategy": payload.strategy,
                "validation_start": preparation.get("validation_start"),
                "validation_end": preparation.get("validation_end"),
                "evidence_data_ready": preparation.get("status") == "READY",
                "evidence_readiness": preparation.get("readiness"),
            },
        })
        result = await service.run(
            market_scope=payload.market_scope,
            as_of_date=payload.data_end,
            candidate_limit=payload.candidate_limit,
            force_refresh=True,
            allow_large_sync=False,
            progress=update_progress,
            selection_policy_pin=selection_policy_pin,
        )
    except BacktestJobCancelled:
        backtest_jobs.mark_cancelled(job_id)
    except asyncio.CancelledError:
        backtest_jobs.mark_cancelled(job_id)
        raise
    except (ProviderNotConfigured, ProviderError, ValueError) as exc:
        backtest_jobs.fail(job_id, str(exc))
    except Exception as exc:  # pragma: no cover
        backtest_jobs.fail(job_id, f"3년 검증 데이터 준비 중 예상하지 못한 오류가 발생했습니다: {exc}")
    else:
        backtest_jobs.complete(job_id, result)


@router.post("/scanner/evidence/jobs", status_code=202)
async def create_scanner_evidence_job(payload: ScannerEvidencePrepareRequest) -> dict:
    # Server-side gate is mandatory: a client may call this route directly,
    # bypass the UI, or retry after local KRX usage changes. Do not allocate
    # a job, initialize a provider, or start a long historical fetch before
    # a read-only evidence plan passes the explicit approval/budget checks.
    try:
        estimate = plan_scanner_evidence_data(market=payload.market, data_end=payload.data_end)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    status = estimate["status"]
    if status in {"BLOCKED_SCHEMA", "REVIEW_BUDGET"}:
        raise HTTPException(status_code=409, detail={
            "code": "EVIDENCE_DATA_PREFLIGHT_BLOCKED",
            "plan_status": status,
            "message": "3년 자료 준비 전에 저장소와 KRX 일일 예산을 확인해야 합니다.",
        })
    if status == "APPROVAL_REQUIRED" and not payload.allow_large_sync:
        raise HTTPException(status_code=409, detail={
            "code": "EVIDENCE_LARGE_SYNC_APPROVAL_REQUIRED",
            "estimated_missing_krx_slots": estimate["estimated_missing_krx_slots"],
            "message": "3년 과거 데이터 대량 준비에 대한 명시적 동의가 필요합니다.",
        })
    settings = get_settings()
    job = backtest_jobs.create()
    selection_policy_pin = (
        _selection_policy_registry().pin_active_selection_policy()
    )
    task = asyncio.create_task(
        _run_scanner_evidence_job(
            job.job_id,
            payload,
            settings.krx_api_key,
            selection_policy_pin,
        )
    )
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


def _validate_scanner_recheck_request(payload: ScannerRequest) -> None:
    selected = payload.recheck_candidate
    if selected is None:
        return
    if payload.as_of_date is not None or not payload.force_refresh:
        raise HTTPException(status_code=400, detail={
            "code": "RECHECK_REQUIRES_LATEST_EOD",
            "message": "후보 다시 판단은 고정된 과거 날짜가 아니라 최신 확정 EOD 재계산으로만 실행합니다.",
        })
    if payload.market_scope not in ("ALL", selected.market):
        raise HTTPException(status_code=400, detail={
            "code": "RECHECK_MARKET_SCOPE_MISMATCH",
            "message": "선택 후보의 시장이 새로운 Scanner 분석 범위에 포함돼야 합니다.",
        })


@router.post("/scanner/jobs", status_code=202)
async def create_scanner_job(payload: ScannerRequest) -> dict:
    _validate_scanner_recheck_request(payload)
    try:
        horizon = resolve_horizon_context(payload.horizon_intent)
        if payload.horizon_purpose == "LOCAL_REVIEW_ONLY":
            if horizon.is_legacy:
                raise HorizonPolicyError(
                    "HORIZON_LOCAL_REVIEW_REQUIRES_EXPLICIT_INTENT",
                    "로컬 의미 검토에는 단기·중기·장기 중 하나를 명시해야 합니다.",
                )
            # Not activation: unapproved numeric rules must stay pending.
        else:
            require_horizon_activatable(horizon)
    except HorizonPolicyError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": exc.code, "message": exc.message},
        ) from exc

    settings = get_settings()
    job = backtest_jobs.create()
    selection_policy_pin = (
        _selection_policy_registry().pin_active_selection_policy()
    )
    _prospective_service().try_begin_scanner_capture(
        source_job_id=job.job_id,
        payload=payload,
        selection_policy_pin=selection_policy_pin,
    )
    task = asyncio.create_task(
        _run_scanner_job(
            job.job_id,
            payload,
            settings.krx_api_key,
            selection_policy_pin,
        )
    )
    backtest_jobs.attach_task(job.job_id, task)
    return job.public()


@router.get("/jobs/{job_id}")
async def get_backtest_job(job_id: str) -> dict:
    job = backtest_jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="백테스트 작업을 찾을 수 없습니다. 서버가 재시작되었을 수 있습니다.")
    return job.public()


@router.delete("/jobs/{job_id}")
async def cancel_backtest_job(job_id: str) -> dict:
    job = backtest_jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="백테스트 작업을 찾을 수 없습니다.")
    backtest_jobs.cancel(job_id)
    updated = backtest_jobs.get(job_id)
    return updated.public() if updated is not None else {"job_id": job_id, "status": "cancelled"}
