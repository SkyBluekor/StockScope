from __future__ import annotations

import asyncio
import json
import os
import sqlite3
from threading import Lock
from math import isfinite
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.horizon import (
    HorizonPolicyError,
    require_horizon_activatable,
    resolve_horizon_context,
)
from app.horizon_context import get_analysis_horizon

from app.holdings.analysis_history import (
    HoldingAnalysisHistoryService,
    HoldingsAnalysisHistoryError,
    StoredAnalysisResult,
)
from app.holdings.catalog import (
    DEFAULT_HOLDINGS_DB,
    HoldingsCatalog,
    HoldingsCatalogError,
)
from app.holdings.chart import HoldingsChartError, HoldingsChartService
from app.holdings.chart_prepare import (
    HoldingsChartPrepareError,
    HoldingsChartPrepareService,
)
from app.holdings.decision_context import HoldingDecisionContextService
from app.holdings.decision_support import (
    HoldingDecisionSupportService,
    HoldingsDecisionSupportError,
)
from app.holdings.freshness import (
    HoldingsMarketFreshnessError,
    HoldingsMarketFreshnessService,
)
from app.holdings.history_prepare import (
    HoldingsHistoryPrepareError,
    HoldingsHistoryPrepareService,
)
from app.holdings.live_performance import HoldingsLivePerformanceService
from app.holdings.live_management import HoldingsLiveManagementService
from app.holdings.input_proof import (
    HoldingsInputProofError,
    verify_current_analysis_input,
)
from app.holdings.kis_sync import (
    HoldingsKisSyncError,
    KisAccountSyncService,
)
from app.holdings.lifecycle import (
    HoldingsLifecycleError,
    PositionLifecycleResult,
    PositionLifecycleService,
)
from app.holdings.performance import HoldingsPerformanceError, HoldingPerformanceService
from app.holdings.management import HoldingsManagementError, HoldingManagementService
from app.holdings.recovery import HoldingRecoveryService, HoldingsRecoveryError
from app.holdings.exit_review import exit_reviews
from app.holdings.trade_book import sync_trades, trade_book
from app.integrations.kis.trades import TradeReadError
from app.holdings.read_only_catalog import ReadOnlyHoldingsCatalog
from app.holdings.workspace_query import (
    HoldingsWorkspaceQueryError,
    HoldingsWorkspaceQueryService,
)


router = APIRouter(prefix="/holdings", tags=["holdings"])


class WatchStockRequest(BaseModel):
    market: Literal["KOSPI", "KOSDAQ"]
    ticker: str = Field(pattern=r"^\d{6}$")
    name: str = Field(min_length=1, max_length=100)


class HeldStockRegistrationRequest(BaseModel):
    market: Literal["KOSPI", "KOSDAQ"]
    ticker: str = Field(pattern=r"^\d{6}$")
    name: str = Field(min_length=1, max_length=100)
    quantity: str = Field(min_length=1, max_length=80)
    average_price: str = Field(min_length=1, max_length=80)
    effective_at: str = Field(min_length=1, max_length=80)
    account_id: str | None = None


class WatchStateRequest(BaseModel):
    enabled: bool


class ApplyManagementPlanRequest(BaseModel):
    analysis_revision_id: str = Field(min_length=1)
    change_reason: str | None = Field(default=None, max_length=500)


class HoldingDecisionResolutionRequest(BaseModel):
    resolution_type: Literal[
        "KEEP_CURRENT_PLAN",
        "ACKNOWLEDGED",
        "DEFERRED",
    ]
    selected_action: Literal[
        "HOLD","ADD","REDUCE","TAKE_PROFIT","STOP","EXIT"
    ] | None = None
    note: str | None = Field(default=None, max_length=500)


class HoldingDecisionApplyPlanRequest(BaseModel):
    selected_action: Literal[
        "HOLD","ADD","REDUCE","TAKE_PROFIT","STOP","EXIT"
    ] | None = None
    note: str | None = Field(default=None, max_length=500)


class HoldingRecoveryStartRequest(BaseModel):
    note: str | None = Field(default=None, max_length=1000)


class HoldingRecoveryAssessmentRequest(BaseModel):
    thesis_state: Literal["INTACT", "WEAKENED", "BROKEN", "UNKNOWN"]
    review_action: Literal["UNDECIDED", "HOLD", "REDUCE", "EXIT", "ADD_REVIEW"]
    reason_note: str | None = Field(default=None, max_length=2000)
    linked_decision_id: str | None = Field(default=None, min_length=1, max_length=100)


class HoldingRecoveryCloseRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=100)
    note: str | None = Field(default=None, max_length=1000)


class ManualBuyRequest(BaseModel):
    stock_id: str = Field(min_length=1)
    account_id: str | None = None
    quantity: str = Field(min_length=1, max_length=80)
    unit_price: str = Field(min_length=1, max_length=80)
    effective_at: str = Field(min_length=1, max_length=80)
    analysis_revision_id: str | None = None
    note: str | None = Field(default=None, max_length=500)


class ManualSellRequest(BaseModel):
    quantity: str = Field(min_length=1, max_length=80)
    unit_price: str = Field(min_length=1, max_length=80)
    effective_at: str = Field(min_length=1, max_length=80)
    note: str | None = Field(default=None, max_length=500)


class RemovalSnapshot(BaseModel):
    quantity: str = Field(min_length=1, max_length=80)
    average_price: str = Field(min_length=1, max_length=80)
    active_plan_id: str | None


class ManualCorrectionRequest(BaseModel):
    removal_snapshot: RemovalSnapshot | None = None
    quantity: str = Field(min_length=1, max_length=80)
    average_price: str = Field(min_length=1, max_length=80)
    effective_at: str = Field(min_length=1, max_length=80)
    note: str | None = Field(default=None, max_length=500)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _require_analysis_horizon(horizon_intent: str | None) -> None:
    try:
        require_horizon_activatable(resolve_horizon_context(horizon_intent))
    except HorizonPolicyError as error:
        raise HTTPException(
            status_code=409,
            detail={"code": error.code, "message": error.message},
        ) from error


def _catalog() -> HoldingsCatalog:
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    path = Path(raw) if raw else DEFAULT_HOLDINGS_DB
    catalog = HoldingsCatalog(path)
    catalog.initialize()
    return catalog


def _market_store_path() -> Path | None:
    raw = os.getenv("STOCKSCOPE_MARKET_STORE_DB")
    return Path(raw) if raw else None


def _history_service(catalog: HoldingsCatalog) -> HoldingAnalysisHistoryService:
    return HoldingAnalysisHistoryService(
        catalog,
        market_store_db=_market_store_path(),
    )


def _chart_service() -> HoldingsChartService:
    return HoldingsChartService(_market_store_path())


def _performance_service(catalog: HoldingsCatalog) -> HoldingPerformanceService:
    return HoldingPerformanceService(
        catalog,
        market_store_db=_market_store_path(),
    )


def _live_performance_service() -> HoldingsLivePerformanceService:
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    path = Path(raw) if raw else DEFAULT_HOLDINGS_DB
    return HoldingsLivePerformanceService(path)


def _live_management_service() -> HoldingsLiveManagementService:
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    path = Path(raw) if raw else DEFAULT_HOLDINGS_DB
    return HoldingsLiveManagementService(path)


def _management_service(catalog: HoldingsCatalog) -> HoldingManagementService:
    return HoldingManagementService(
        catalog,
        market_store_db=_market_store_path(),
    )


def _chart_prepare_service() -> HoldingsChartPrepareService:
    settings = get_settings()
    return HoldingsChartPrepareService(
        krx_api_key=settings.krx_api_key,
        market_store_db=_market_store_path(),
    )


def _decision_service(catalog: HoldingsCatalog) -> HoldingDecisionContextService:
    return HoldingDecisionContextService(catalog)


def _decision_support_service(
    catalog: HoldingsCatalog,
) -> HoldingDecisionSupportService:
    return HoldingDecisionSupportService(
        catalog,
        market_store_db=_market_store_path(),
    )


def _recovery_service(catalog: HoldingsCatalog) -> HoldingRecoveryService:
    return HoldingRecoveryService(
        catalog,
        market_store_db=_market_store_path(),
    )


def _workspace_query_service() -> HoldingsWorkspaceQueryService:
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    path = Path(raw) if raw else DEFAULT_HOLDINGS_DB
    return HoldingsWorkspaceQueryService(
        path,
        market_store_db=_market_store_path(),
    )


def _freshness_service() -> HoldingsMarketFreshnessService:
    settings = get_settings()
    return HoldingsMarketFreshnessService(
        krx_api_key=settings.krx_api_key,
        market_store_db=_market_store_path(),
    )


def _history_prepare_service() -> HoldingsHistoryPrepareService:
    settings = get_settings()
    return HoldingsHistoryPrepareService(
        krx_api_key=settings.krx_api_key,
        market_store_db=_market_store_path(),
    )


def _lifecycle_service(catalog: HoldingsCatalog) -> PositionLifecycleService:
    return PositionLifecycleService(catalog)


def _kis_sync_service(catalog: HoldingsCatalog) -> KisAccountSyncService:
    return KisAccountSyncService(catalog)


def _http_status(code: str) -> int:
    if "NOT_FOUND" in code:
        return 404
    if code in {
        "HOLD_STOCK_DUPLICATE",
        "HOLD_ACCOUNT_DUPLICATE",
        "HOLD_OPEN_POSITION_DUPLICATE",
        "HOLD_POSITION_ALREADY_CLOSED",
        "HOLD_POSITION_SELL_EXCEEDS_HOLDING",
        "HOLD_POSITION_SOURCE_MANAGED_EXTERNALLY",
        "HOLD_POSITION_EVENT_OUT_OF_ORDER",
        "HOLD_POSITION_REVISION_FROM_FUTURE",
        "HOLD_POSITION_REVISION_MISMATCH",
        "HOLD_POSITION_CONFLICT",
        "HOLD_PLAN_POSITION_CLOSED",
        "HOLD_PLAN_REVISION_MISMATCH",
        "HOLD_PLAN_REVISION_FROM_FUTURE",
        "HOLD_PLAN_STOP_LOOSENING_BLOCKED",
        "HOLD_PLAN_CONFLICT",
        "HOLD_PLAN_HORIZON_NOT_ACTIVE",
        "HOLD_DECISION_MIGRATION_REQUIRED",
        "HOLD_DECISION_SCHEMA_UNSUPPORTED",
        "HOLD_DECISION_CONFLICT",
        "HOLD_DECISION_STALE",
        "HOLD_DECISION_ACTION_BLOCKED",
        "HOLD_DECISION_PLAN_UNAVAILABLE",
        "HOLD_DECISION_PLAN_NOT_READY",
        "HOLD_DECISION_PLAN_UNCHANGED",
        "HOLD_DECISION_RESOLUTION_CONFLICT",
        "HOLD_DECISION_APPLY_CONFLICT",
        "HOLD_RECOVERY_MIGRATION_REQUIRED",
        "HOLD_RECOVERY_SCHEMA_UNSUPPORTED",
        "HOLD_RECOVERY_POSITION_NOT_OPEN",
        "HOLD_RECOVERY_REVIEW_CLOSED",
        "HOLD_RECOVERY_DECISION_POSITION_MISMATCH",
        "HOLD_RECOVERY_SOURCE_CHANGED",
        "HOLD_KIS_SYNC_CONFIGURATION_ERROR",
        "HOLD_KIS_SYNC_ACCOUNT_CONFLICT",
        "HOLD_KIS_SYNC_INCOMPLETE",
        "HOLD_KIS_SYNC_DUPLICATE_TICKER",
        "HOLD_KIS_SYNC_MARKET_UNRESOLVED",
        "HOLD_KIS_SYNC_STORAGE_CONFLICT",
        "HOLD_ANALYSIS_HISTORY_CONFLICT",
        "HOLD_INPUT_PROOF_MIGRATION_REQUIRED",
        "HOLD_INPUT_PROOF_REVISION_CHANGED",
    }:
        return 409
    if code in {
        "HOLD_KIS_SYNC_BALANCE_FAILED",
        "HOLD_MARKET_FRESHNESS_UPDATE_FAILED",
        "HOLD_ANALYSIS_HISTORY_PREPARE_FAILED",
    }:
        return 502
    return 400


def _raise_holdings_error(error: Exception) -> None:
    wrapper_code = str(getattr(error, "code", "HOLD_API_ERROR"))
    cause_code = getattr(error, "cause_code", None)
    code = str(cause_code or wrapper_code)
    cause = getattr(error, "__cause__", None)
    message = getattr(cause, "message", None) if cause_code else None
    if not message:
        message = getattr(error, "message", str(error))
    detail: dict[str, Any] = {"code": code, "message": str(message)}
    if cause_code:
        detail["source_code"] = wrapper_code
    details = getattr(error, "details", None)
    if isinstance(details, dict):
        detail.update(_json_safe(details))
    raise HTTPException(
        status_code=_http_status(code),
        detail=detail,
    ) from error


def _json_safe(value: Any) -> Any:
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return value


def _account_payload(account: Any) -> dict[str, Any]:
    return {
        "id": account.id,
        "provider": account.provider,
        "account_kind": account.account_kind,
        "broker_environment": account.broker_environment,
        "display_name": account.display_name,
        "status": account.status,
    }


def _position_payload(catalog: HoldingsCatalog, position: Any) -> dict[str, Any]:
    account = catalog.get_position_account(position.position_account_id)
    return {
        "position_id": position.id,
        "account_id": account.id,
        "provider": account.provider,
        "account_kind": account.account_kind,
        "broker_environment": account.broker_environment,
        "account_name": account.display_name,
        "status": position.status,
        "opened_at": position.opened_at,
        "closed_at": position.closed_at,
        "quantity": _json_safe(position.current_quantity),
        "average_price": _json_safe(position.current_average_price),
        "cost_basis": _json_safe(position.current_cost_basis),
        "opened_reason": position.opened_reason,
        "last_observed_at": position.last_observed_at,
    }


def _event_payload(event: Any) -> dict[str, Any]:
    return {
        "event_id": event.id,
        "position_id": event.position_id,
        "event_type": event.event_type,
        "quantity_delta": _json_safe(event.quantity_delta),
        "unit_price": _json_safe(event.unit_price),
        "before_quantity": _json_safe(event.before_quantity),
        "after_quantity": _json_safe(event.after_quantity),
        "before_average_price": _json_safe(event.before_average_price),
        "after_average_price": _json_safe(event.after_average_price),
        "observed_at": event.observed_at,
        "effective_at": event.effective_at,
        "analysis_revision_id": event.analysis_revision_id,
        "account_sync_run_id": event.account_sync_run_id,
        "note": event.note,
        "created_at": event.created_at,
    }


def _current_analysis_payload(
    catalog: HoldingsCatalog,
    stock_id: str,
) -> dict[str, Any] | None:
    with catalog.connection() as conn:
        row = conn.execute(
            """
            SELECT
                d.market_date,
                r.id AS revision_id,
                r.revision_no,
                r.strategy_key,
                r.action_state,
                r.risk_state,
                r.reference_price,
                r.stop_price,
                r.target1_price,
                r.target2_price,
                r.scanner_version,
                r.analysis_engine_version,
                r.policy_version,
                r.revision_reason,
                r.computed_at
            FROM stock_analysis_day d
            JOIN stock_analysis_revision r ON r.id=d.current_revision_id
            WHERE d.monitored_stock_id=?
            ORDER BY d.market_date DESC
            LIMIT 1
            """,
            (stock_id,),
        ).fetchone()
        horizon_context = (
            get_analysis_horizon(conn, str(row["revision_id"])).to_dict()
            if row is not None
            else None
        )
    if row is None:
        return None
    return {
        "market_date": row["market_date"],
        "revision_id": row["revision_id"],
        "revision_no": int(row["revision_no"]),
        "strategy_key": row["strategy_key"],
        "action_state": row["action_state"],
        "risk_state": row["risk_state"],
        "reference_price": row["reference_price"],
        "stop_price": row["stop_price"],
        "target1_price": row["target1_price"],
        "target2_price": row["target2_price"],
        "scanner_version": row["scanner_version"],
        "analysis_engine_version": row["analysis_engine_version"],
        "policy_version": row["policy_version"],
        "revision_reason": row["revision_reason"],
        "computed_at": row["computed_at"],
        "horizon_context": horizon_context,
    }


def _stock_payload(
    catalog: HoldingsCatalog,
    stock: Any,
    *,
    include_latest_event: bool = False,
) -> dict[str, Any]:
    positions = catalog.list_positions(stock.id, status="OPEN")
    payload: dict[str, Any] = {
        "stock_id": stock.id,
        "market": stock.market,
        "ticker": stock.ticker,
        "name": stock.name,
        "watch_enabled": stock.watch_enabled,
        "is_held": bool(positions),
        "positions": [_position_payload(catalog, item) for item in positions],
        "current_analysis": _current_analysis_payload(catalog, stock.id),
        "decision_context": _decision_service(catalog).build(stock.id),
    }
    if include_latest_event:
        with catalog.connection() as conn:
            row = conn.execute(
                """
                SELECT e.*
                FROM holding_position_event e
                JOIN holding_position p ON p.id=e.position_id
                WHERE p.monitored_stock_id=?
                ORDER BY e.created_at DESC,e.id DESC
                LIMIT 1
                """,
                (stock.id,),
            ).fetchone()
        payload["latest_position_event"] = (
            _event_payload(catalog._event_from_row(row)) if row else None
        )
    return payload


def _ensure_default_manual_account(catalog: HoldingsCatalog) -> Any:
    with catalog.connection() as conn:
        row = conn.execute(
            """
            SELECT *
            FROM position_account
            WHERE provider='MANUAL'
              AND account_kind='MANUAL'
              AND status='ACTIVE'
            ORDER BY created_at,id
            LIMIT 1
            """
        ).fetchone()
    if row is not None:
        return catalog._account_from_row(row)
    try:
        return catalog.create_position_account(
            provider="MANUAL",
            account_kind="MANUAL",
            display_name="수동 기록",
        )
    except HoldingsCatalogError:
        with catalog.connection() as conn:
            row = conn.execute(
                """
                SELECT *
                FROM position_account
                WHERE provider='MANUAL'
                  AND account_kind='MANUAL'
                  AND status='ACTIVE'
                ORDER BY created_at,id
                LIMIT 1
                """
            ).fetchone()
        if row is None:
            raise
        return catalog._account_from_row(row)


def _lifecycle_payload(result: PositionLifecycleResult) -> dict[str, Any]:
    return {
        "position": {
            "position_id": result.position.id,
            "stock_id": result.position.monitored_stock_id,
            "account_id": result.position.position_account_id,
            "status": result.position.status,
            "quantity": _json_safe(result.position.current_quantity),
            "average_price": _json_safe(result.position.current_average_price),
            "cost_basis": _json_safe(result.position.current_cost_basis),
            "opened_at": result.position.opened_at,
            "closed_at": result.position.closed_at,
        },
        "event": _event_payload(result.event),
    }


def _stored_analysis_payload(
    catalog: HoldingsCatalog,
    stored: StoredAnalysisResult,
) -> dict[str, Any]:
    with catalog.connection() as conn:
        row = conn.execute(
            "SELECT market_date FROM stock_analysis_day WHERE id=?",
            (stored.analysis_day_id,),
        ).fetchone()
        horizon_context = get_analysis_horizon(
            conn,
            stored.revision.id,
        ).to_dict()
    if row is None:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "HOLD_ANALYSIS_HISTORY_CONFLICT",
                "message": "저장된 Analysis Day를 다시 확인할 수 없습니다.",
            },
        )
    revision = stored.revision
    return {
        "market_date": row["market_date"],
        "revision_id": revision.id,
        "revision_no": revision.revision_no,
        "created_revision": stored.created_revision,
        "promoted_current": stored.promoted_current,
        "strategy_key": revision.strategy_key,
        "action_state": revision.action_state,
        "risk_state": revision.risk_state,
        "reference_price": _json_safe(revision.reference_price),
        "stop_price": _json_safe(revision.stop_price),
        "target1_price": _json_safe(revision.target1_price),
        "target2_price": _json_safe(revision.target2_price),
        "revision_reason": revision.revision_reason,
        "computed_at": revision.computed_at,
        "horizon_context": horizon_context,
    }


@router.get("/stocks")
def list_stocks(saved_only: bool = False) -> list[dict[str, Any]]:
    if saved_only:
        # Dashboard snapshot: no initialization, analysis calculation or provider calls.
        raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
        catalog = ReadOnlyHoldingsCatalog(Path(raw) if raw else DEFAULT_HOLDINGS_DB)
        try:
            with catalog.connection() as conn:
                conn.execute("BEGIN")
                rows = conn.execute("""
                    SELECT s.id AS stock_id,s.market,s.ticker,s.name,s.watch_enabled,
                           p.id AS position_id,p.position_account_id AS account_id,p.status,
                           p.current_quantity AS quantity,p.current_average_price AS average_price,
                           p.current_cost_basis AS cost_basis,p.opened_at,p.closed_at,p.opened_reason,
                           p.last_observed_at,a.provider,a.account_kind,a.broker_environment,a.display_name AS account_name
                    FROM monitored_stock s
                    JOIN holding_position p ON p.monitored_stock_id=s.id
                    JOIN position_account a ON a.id=p.position_account_id
                    WHERE p.status='OPEN' AND a.account_kind IN ('MANUAL','BROKER')
                      AND COALESCE(a.broker_environment,'REAL')!='VIRTUAL'
                    ORDER BY s.market,s.ticker,p.id
                """).fetchall()
                result = {}
                for row in rows:
                    stock = result.setdefault(row["stock_id"], {
                        "stock_id": row["stock_id"], "market": row["market"], "ticker": row["ticker"],
                        "name": row["name"], "watch_enabled": bool(row["watch_enabled"]),
                        "is_held": True, "positions": [], "current_analysis": None, "decision_context": None,
                    })
                    stock["positions"].append({k: row[k] for k in (
                        "position_id","account_id","status","quantity","average_price","cost_basis",
                        "opened_at","closed_at","opened_reason","last_observed_at","provider",
                        "account_kind","broker_environment","account_name",
                    )})
                return list(result.values())
        except HoldingsCatalogError as error:
            _raise_holdings_error(error)
        except sqlite3.Error as error:
            raise HTTPException(status_code=409, detail={"code":"HOLD_SAVED_LIST_UNAVAILABLE","message":"저장 보유 원장을 확인할 수 없습니다."}) from error
    catalog = _catalog()
    try:
        targets = _history_service(catalog).list_analysis_targets()
        return [_stock_payload(catalog, stock) for stock in targets]
    except (HoldingsCatalogError, HoldingsAnalysisHistoryError) as error:
        _raise_holdings_error(error)


class TradeSyncRequest(BaseModel):
    account: str = Field(min_length=1, max_length=100)
    start: date
    end: date


def _trade_catalog():
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    return ReadOnlyHoldingsCatalog(Path(raw) if raw else DEFAULT_HOLDINGS_DB)


@router.get("/trade-book")
def actual_history(account: str | None = None, start: date | None = None, end: date | None = None,
                   offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
    catalog = _trade_catalog()
    try:
        return trade_book(catalog, _performance_service(catalog), account, start, end,
                          offset, limit, get_settings())
    except TradeReadError as exc:
        raise HTTPException(422, detail=str(exc)) from None
    except (HoldingsCatalogError, sqlite3.Error, ValueError, ArithmeticError, KeyError):
        raise HTTPException(409, detail="거래 이력과 평가 자료를 확인하세요.") from None


@router.post("/trade-book/kis")
def refresh_actual_history(request: TradeSyncRequest):
    try:
        return sync_trades(_trade_catalog(), get_settings(), request.account, request.start, request.end)
    except TradeReadError as exc:
        raise HTTPException(409, detail=str(exc)) from None
    except Exception:
        # Never return broker exceptions or requests containing account parameters.
        raise HTTPException(503, detail="KIS 체결 조회 실패 · 연결과 저장 공간을 확인하세요.") from None


@router.get("/exit-reviews")
def holding_exit_reviews(limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)):
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    catalog = ReadOnlyHoldingsCatalog(Path(raw) if raw else DEFAULT_HOLDINGS_DB)
    try:
        with catalog.connection() as db:
            return exit_reviews(db, limit, offset)
    except HoldingsCatalogError as error:
        _raise_holdings_error(error)
    except sqlite3.Error as error:
        raise HTTPException(status_code=409, detail="매도 내역과 당시 관리 계획을 확인할 수 없습니다.") from error


@router.get("/stocks/{stock_id}")
def stock_detail(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        stock = catalog.get_monitored_stock(stock_id)
        return _stock_payload(catalog, stock, include_latest_event=True)
    except HoldingsCatalogError as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/workspace-context")
def stock_workspace_context(stock_id: str) -> dict[str, Any]:
    try:
        return _workspace_query_service().build(stock_id)
    except (
        HoldingsCatalogError,
        HoldingsWorkspaceQueryError,
    ) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/decision-support")
def stock_decision_support(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return _decision_support_service(catalog).latest_for_stock(stock_id)
    except (
        HoldingsCatalogError,
        HoldingsDecisionSupportError,
    ) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/decision-trade-history")
def stock_decision_trade_history(
    stock_id: str, limit: int = Query(default=100, ge=1, le=200),
) -> dict[str, Any]:
    # Unlike the legacy _catalog() helper, this GET must not initialize or migrate.
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    catalog = HoldingsCatalog(Path(raw) if raw else DEFAULT_HOLDINGS_DB)
    try:
        return _decision_support_service(catalog).history_for_stock(stock_id, limit=limit)
    except (HoldingsCatalogError, HoldingsDecisionSupportError) as error:
        _raise_holdings_error(error)


class ReviewRequest(BaseModel):
    fee: Decimal = Field(default=Decimal("0"), ge=0, le=5)
    restore: str | None = None
    approval: str | None = None


@router.post("/positions/{position_id}/decisions/evaluate")
def evaluate_holding_decision(position_id: str, request: ReviewRequest | None = None) -> dict[str, Any]:
    from app.holdings.plan_review import review
    catalog = _catalog()
    service = _decision_support_service(catalog)
    try:
        result = {}
        if request is not None:
            result["review"] = review(service, _kis_sync_service(catalog), position_id,
                                      restore=request.restore, approval=request.approval, fee=request.fee)
        return {**result, "decision": service.evaluate(position_id)}
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except HoldingsManagementError as exc:
        _raise_holdings_error(exc)
    except (
        HoldingsCatalogError,
        HoldingsDecisionSupportError,
    ) as error:
        _raise_holdings_error(error)


@router.get("/decisions/{decision_id}")
def holding_decision_detail(decision_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return {
            "decision": _decision_support_service(catalog).get_decision(
                decision_id
            )
        }
    except (
        HoldingsCatalogError,
        HoldingsDecisionSupportError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/decisions/{decision_id}/resolve")
def resolve_holding_decision(
    decision_id: str,
    request: HoldingDecisionResolutionRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return {
            "decision": _decision_support_service(catalog).resolve(
                decision_id=decision_id,
                resolution_type=request.resolution_type,
                selected_action=request.selected_action,
                note=request.note,
            )
        }
    except (
        HoldingsCatalogError,
        HoldingsDecisionSupportError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/decisions/{decision_id}/apply-plan")
def apply_holding_decision_plan(
    decision_id: str,
    request: HoldingDecisionApplyPlanRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return _decision_support_service(catalog).apply_plan(
            decision_id=decision_id,
            selected_action=request.selected_action,
            note=request.note,
        )
    except (
        HoldingsCatalogError,
        HoldingsDecisionSupportError,
        HoldingsManagementError,
    ) as error:
        _raise_holdings_error(error)


@router.get("/positions/{position_id}/recovery")
def holding_recovery_context(position_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return _recovery_service(catalog).get_context(position_id)
    except (
        HoldingsCatalogError,
        HoldingsRecoveryError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/positions/{position_id}/recovery/start")
def start_holding_recovery(
    position_id: str,
    request: HoldingRecoveryStartRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        service = _recovery_service(catalog)
        result = service.start_review(
            position_id=position_id,
            note=request.note,
        )
        return {
            **result,
            "context": service.get_context(position_id),
        }
    except (
        HoldingsCatalogError,
        HoldingsRecoveryError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/recovery/{review_id}/assessments")
def record_holding_recovery_assessment(
    review_id: str,
    request: HoldingRecoveryAssessmentRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        service = _recovery_service(catalog)
        assessment = service.record_current_assessment(
            review_id=review_id,
            thesis_state=request.thesis_state,
            review_action=request.review_action,
            reason_note=request.reason_note,
            linked_decision_id=request.linked_decision_id,
        )
        return {
            "assessment": assessment,
            "context": service.get_context(assessment["position_id"]),
        }
    except (
        HoldingsCatalogError,
        HoldingsRecoveryError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/recovery/{review_id}/close")
def close_holding_recovery(
    review_id: str,
    request: HoldingRecoveryCloseRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        service = _recovery_service(catalog)
        result = service.close_review(
            review_id=review_id,
            reason=request.reason,
            note=request.note,
        )
        return {
            **result,
            "context": service.get_context(result["review"]["position_id"]),
        }
    except (
        HoldingsCatalogError,
        HoldingsRecoveryError,
    ) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/management")
def stock_management(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return _management_service(catalog).build(stock_id)
    except (HoldingsCatalogError, HoldingsManagementError) as error:
        _raise_holdings_error(error)


@router.post(
    "/positions/{position_id}/plans/apply",
    deprecated=True,
)
def apply_management_plan(position_id: str, request: ApplyManagementPlanRequest) -> dict[str, Any]:
    # HOLD.1-G6 legacy route accepted a bare analysis revision and wrote a
    # plan without the P3-S1 current-use decision/evidence review. Do not
    # upgrade this request into an implicit decision (or touch any database).
    # Callers must use the explicit evaluate -> review -> apply-plan flow.
    raise HTTPException(
        status_code=409,
        detail={
            "code": "HOLD_PLAN_DECISION_REVIEW_REQUIRED",
            "message": (
                "이전 직접 계획 적용 API는 더 이상 사용할 수 없습니다. "
                "최신 보유 판단을 생성하고 손절·목표 가격을 확인한 뒤 "
                "결정 ID로 새 관리 계획을 명시 적용하세요."
            ),
        },
    )


@router.get("/stocks/{stock_id}/management/live-proximity")
def stock_live_management_proximity(stock_id: str) -> dict[str, Any]:
    try:
        return _live_management_service().calculate(stock_id).to_dict()
    except (HoldingsCatalogError, HoldingsManagementError) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/performance")
def stock_performance(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        return _performance_service(catalog).calculate(stock_id).to_dict()
    except (HoldingsCatalogError, HoldingsPerformanceError) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/performance/live")
def stock_live_performance(stock_id: str) -> dict[str, Any]:
    try:
        return _live_performance_service().calculate(stock_id).to_dict()
    except (HoldingsCatalogError, HoldingsPerformanceError) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/chart")
def stock_chart(
    stock_id: str,
    chart_range: Literal["1m", "3m", "6m", "1y"] = Query(default="1m", alias="range"),
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        stock = catalog.get_monitored_stock(stock_id)
        if stock is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "HOLD_STOCK_NOT_FOUND",
                    "message": "등록된 종목을 찾을 수 없습니다.",
                },
            )
        result = _chart_service().load(
            market=stock.market,
            ticker=stock.ticker,
            chart_range=chart_range,
        )
        return result.to_dict()
    except (HoldingsCatalogError, HoldingsChartError) as error:
        _raise_holdings_error(error)


@router.post("/stocks/{stock_id}/chart/prepare-stream")
async def prepare_stock_chart_stream(
    stock_id: str,
    chart_range: Literal["1m", "3m", "6m", "1y"] = Query(alias="range"),
) -> StreamingResponse:
    async def event_stream():
        catalog = _catalog()

        def line(payload: dict[str, Any]) -> str:
            return json.dumps(_json_safe(payload), ensure_ascii=False, separators=(",", ":")) + "\n"

        try:
            stock = catalog.get_monitored_stock(stock_id)
            queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

            def on_progress(payload: dict[str, Any]) -> None:
                queue.put_nowait({"type": "progress", **payload})

            prepare_task = asyncio.create_task(
                _chart_prepare_service().prepare(
                    market=stock.market,
                    ticker=stock.ticker,
                    chart_range=chart_range,
                    progress=on_progress,
                )
            )

            while not prepare_task.done() or not queue.empty():
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=0.15)
                except asyncio.TimeoutError:
                    continue
                yield line(item)

            result = await prepare_task
            yield line({"type": "complete", "stage": "complete", "message": result.message, "result": result.to_dict()})
        except (HoldingsCatalogError, HoldingsChartPrepareError) as error:
            detail: dict[str, Any] = {
                "code": str(getattr(error, "code", "HOLD_CHART_PREPARE_FAILED")),
                "message": str(getattr(error, "message", str(error))),
            }
            details = getattr(error, "details", None)
            if isinstance(details, dict):
                detail.update(_json_safe(details))
            yield line({"type": "error", "stage": "error", **detail})

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


# Registration and batch analysis use the established confirmed-day engine, not
# external calls. Serialize local writes; registration remains valid on missing data.
_watch_analysis_lock = Lock()


def _analyze_watch(catalog, stock_id):
    with _watch_analysis_lock:
        try:
            stock = catalog.get_monitored_stock(stock_id)
            if not stock or not stock.watch_enabled or stock.archived_at:
                return {"status": "REMOVED"}
            stored = _history_service(catalog).analyze_latest_confirmed(monitored_stock_id=stock_id)
            return {"status": "READY", "created_revision": stored.created_revision}
        except (HoldingsCatalogError, HoldingsAnalysisHistoryError):
            return {"status": "DATA_REQUIRED"}
        except Exception:
            # A failed optional analysis must not undo registration or claim success.
            return {"status": "FAILED"}


class WatchRefreshRequest(BaseModel):
    stock_ids: list[str] = Field(min_length=1, max_length=20)


@router.post("/watch/refresh")
def refresh_watch(request: WatchRefreshRequest):
    catalog = _catalog()
    return {"rows": [{"stock_id": sid, **_analyze_watch(catalog, sid)}
                     for sid in dict.fromkeys(request.stock_ids)]}


@router.get("/stocks/{stock_id}/watch-suggestion")
def watch_suggestion(stock_id: str, received: datetime | None = None, revision: str | None = None):
    catalog = _catalog()
    try:
        stock = catalog.get_monitored_stock(stock_id)
        history = _history_service(catalog)
        if not stock or not stock.watch_enabled or stock.archived_at:
            return {"status": "REMOVED"}
        rev = history.get_current_analysis(stock_id)
        current = _current_analysis_payload(catalog, stock_id)
        if not rev or not current or rev.id != current["revision_id"] or str(history.latest_confirmed_market_date(stock_id)) != current["market_date"]:
            return {"status": "DATA_REQUIRED"}
        guide = rev.snapshot.get("entry_risk_guide", {})
        risk, rule = guide.get("risk") or {}, guide.get("price_rule") or {}
        if rev.action_state == "NO_TRADE" or not risk.get("available") or risk.get("reference_only") is not False or risk.get("status") != "READY":
            return {"status": "NO_VALID_RANGE"}
        if rule.get("kind") != "RANGE":
            return {"status": "NO_VALID_RANGE", "trigger": rule.get("trigger_price")}
        lo, hi = float(rule["range_low"]), float(rule["range_high"])
        stop, target = float(risk["invalidation_price"]), float(risk["target1_price"])
        if not all(isfinite(x) and x > 0 for x in (lo, hi, stop, target)) or not stop < lo < hi < target:
            return {"status": "NO_VALID_RANGE"}
        from app.backtest.entry_risk_guide import _krx_tick_size
        from math import ceil, floor
        # Round inward only; don't invent a wider entry range for alert inputs.
        lo, hi = int(ceil(lo/_krx_tick_size(lo))*_krx_tick_size(lo)), int(floor(hi/_krx_tick_size(hi))*_krx_tick_size(hi))
        if not stop < lo < hi < target:
            return {"status":"NO_VALID_RANGE"}
        result = {"status": "READY", "low": lo, "high": hi, "stop": stop, "target": target,
                  "date": current["market_date"], "reference_only": True,
                  "revision": current["revision_id"], "strategy": current["strategy_key"].lower(),
                  "entry": rev.snapshot.get("scanner_action")}
        if received is not None:
            from app.holdings.watch_entry import observe
            from app.holdings.target_flow import store_path
            if not received.tzinfo or revision != current["revision_id"]:
                result["observation"] = {"status": "STALE", "reason": "분석 기준 변경 · 다시 확인"}
            else:
                try:
                    result["observation"] = observe(stock,result,received,store_path())
                    latest = _current_analysis_payload(catalog,stock_id)
                    if not latest or latest["revision_id"] != current["revision_id"]:
                        return {"status":"DATA_REQUIRED"}
                except Exception:
                    result["observation"] = {"status":"DATA_REQUIRED","reason":"장중 전략 자료 확인 실패"}
        return result
    except (HoldingsCatalogError, HoldingsAnalysisHistoryError, ValueError, TypeError, KeyError):
        return {"status": "DATA_REQUIRED"}


@router.post("/watch")
def register_watch(request: WatchStockRequest) -> dict[str, Any]:
    catalog = _catalog()
    market = request.market.upper()
    ticker = request.ticker.strip()
    with catalog.connection() as conn:
        row = conn.execute(
            """
            SELECT *
            FROM monitored_stock
            WHERE market=? AND ticker=?
            """,
            (market, ticker),
        ).fetchone()
    if row is not None:
        stock = catalog._stock_from_row(row)
        if stock.archived_at is not None:
            now = _now()
            with catalog.connection() as conn:
                conn.execute(
                    """
                    UPDATE monitored_stock
                    SET archived_at=NULL,watch_enabled=1,updated_at=?
                    WHERE id=?
                    """,
                    (now, stock.id),
                )
            stock = catalog.get_monitored_stock(stock.id)
        elif not stock.watch_enabled:
            stock = catalog.set_watch_enabled(stock.id, True)
        analysis = _analyze_watch(catalog, stock.id)
        return {"created": False, "stock": _stock_payload(catalog, stock), "watch_analysis": analysis}

    try:
        stock = catalog.create_monitored_stock(
            market=market,
            ticker=ticker,
            name=request.name.strip(),
            watch_enabled=True,
        )
        analysis = _analyze_watch(catalog, stock.id)
        return {"created": True, "stock": _stock_payload(catalog, stock), "watch_analysis": analysis}
    except HoldingsCatalogError as error:
        _raise_holdings_error(error)




@router.post("/held")
def register_held_stock(request: HeldStockRegistrationRequest) -> dict[str, Any]:
    catalog = _catalog()
    try:
        account_id = request.account_id
        if account_id is None:
            account_id = _ensure_default_manual_account(catalog).id
        result = _lifecycle_service(catalog).register_initial_holding(
            market=request.market,
            ticker=request.ticker,
            name=request.name,
            position_account_id=account_id,
            quantity=request.quantity,
            average_price=request.average_price,
            effective_at=request.effective_at,
        )
        stock = catalog.get_monitored_stock(result.stock_id)
        if stock is None:
            raise HoldingsLifecycleError(
                "HOLD_POSITION_CONFLICT",
                "등록된 보유 종목을 다시 확인할 수 없습니다.",
            )
        payload = _lifecycle_payload(result)
        return {
            "created": result.created_stock,
            "stock": _stock_payload(catalog, stock),
            **payload,
        }
    except (HoldingsCatalogError, HoldingsLifecycleError) as error:
        _raise_holdings_error(error)

@router.patch("/stocks/{stock_id}/watch")
def set_watch_state(
    stock_id: str,
    request: WatchStateRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        stock = catalog.set_watch_enabled(stock_id, request.enabled)
        analysis = _analyze_watch(catalog, stock.id) if request.enabled else None
        return {"stock": _stock_payload(catalog, stock), "watch_analysis": analysis}
    except HoldingsCatalogError as error:
        _raise_holdings_error(error)


@router.get("/accounts")
def list_accounts() -> list[dict[str, Any]]:
    catalog = _catalog()
    with catalog.connection() as conn:
        rows = conn.execute(
            """
            SELECT *
            FROM position_account
            WHERE status='ACTIVE'
            ORDER BY account_kind,provider,display_name,id
            """
        ).fetchall()
    return [_account_payload(catalog._account_from_row(row)) for row in rows]


@router.post("/manual/buy")
def record_manual_buy(request: ManualBuyRequest) -> dict[str, Any]:
    catalog = _catalog()
    try:
        account_id = request.account_id
        if account_id is None:
            account_id = _ensure_default_manual_account(catalog).id
        result = _lifecycle_service(catalog).record_buy(
            monitored_stock_id=request.stock_id,
            position_account_id=account_id,
            quantity=request.quantity,
            unit_price=request.unit_price,
            effective_at=request.effective_at,
            analysis_revision_id=request.analysis_revision_id,
            note=request.note,
        )
        return _lifecycle_payload(result)
    except (HoldingsCatalogError, HoldingsLifecycleError) as error:
        _raise_holdings_error(error)


@router.post("/manual/{position_id}/sell")
def record_manual_sell(
    position_id: str,
    request: ManualSellRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        result = _lifecycle_service(catalog).record_sell(
            position_id=position_id,
            quantity=request.quantity,
            unit_price=request.unit_price,
            effective_at=request.effective_at,
            note=request.note,
        )
        return _lifecycle_payload(result)
    except (HoldingsCatalogError, HoldingsLifecycleError) as error:
        _raise_holdings_error(error)


@router.post("/manual/{position_id}/correction")
def record_manual_correction(
    position_id: str,
    request: ManualCorrectionRequest,
) -> dict[str, Any]:
    catalog = _catalog()
    try:
        result = _lifecycle_service(catalog).record_correction(
            position_id=position_id,
            corrected_quantity=request.quantity,
            removal_snapshot=request.removal_snapshot.model_dump() if request.removal_snapshot else None,
            corrected_average_price=request.average_price,
            effective_at=request.effective_at,
            note=request.note,
        )
        return _lifecycle_payload(result)
    except (HoldingsCatalogError, HoldingsLifecycleError) as error:
        _raise_holdings_error(error)


@router.get("/stocks/{stock_id}/analysis")
def current_analysis(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        catalog.get_monitored_stock(stock_id)
    except HoldingsCatalogError as error:
        _raise_holdings_error(error)
    analysis = _current_analysis_payload(catalog, stock_id)
    return {"available": analysis is not None, "analysis": analysis}


@router.post("/stocks/{stock_id}/analysis/verify-input")
def verify_analysis_input(stock_id: str) -> dict[str, Any]:
    catalog = _catalog()
    try:
        result = verify_current_analysis_input(
            catalog,
            stock_id,
            market_store_db=_market_store_path(),
        )
        return {"proof": result.to_dict()}
    except (HoldingsCatalogError, HoldingsInputProofError) as error:
        _raise_holdings_error(error)


@router.post("/stocks/{stock_id}/analysis/refresh")
async def refresh_analysis(
    stock_id: str,
    prepare_latest: bool = Query(default=False),
    prepare_history: bool = Query(default=False),
    horizon_intent: str | None = Query(default=None),
) -> dict[str, Any]:
    _require_analysis_horizon(horizon_intent)
    catalog = _catalog()
    try:
        # Existing API callers keep the HOLD.1-F behavior and make no external
        # freshness request. The UI opts in only when the user clicks 새로고침.
        if not prepare_latest:
            stored = _history_service(catalog).analyze_latest_confirmed(
                monitored_stock_id=stock_id,
            )
            return _stored_analysis_payload(catalog, stored)

        stock = catalog.get_monitored_stock(stock_id)
        if stock is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "HOLD_STOCK_NOT_FOUND",
                    "message": "등록된 종목을 찾을 수 없습니다.",
                },
            )

        current = _current_analysis_payload(catalog, stock_id)
        known_data_date = current.get("market_date") if current else None
        freshness = await _freshness_service().prepare(
            market=stock.market,
            known_data_date=known_data_date,
        )

        history_prepare = None
        if prepare_history:
            history_prepare = await _history_prepare_service().prepare(
                market=stock.market,
                ticker=stock.ticker,
                market_date=freshness.resolved_as_of_date,
            )

        # Freshness/history preparation only fill data. The established HOLD.1-E/F
        # analysis path remains the single source of strategy/risk decisions.
        stored = _history_service(catalog).analyze_latest_confirmed(
            monitored_stock_id=stock_id,
        )
        payload = _stored_analysis_payload(catalog, stored)
        if payload.get("market_date") != freshness.resolved_as_of_date:
            raise HoldingsMarketFreshnessError(
                "HOLD_ANALYSIS_HISTORY_CONFLICT",
                "최신 확정 시세 준비일과 실제 분석 기준일이 일치하지 않습니다.",
            )
        payload["previous_analysis_date"] = known_data_date
        payload["data_freshness"] = freshness.to_dict()
        if history_prepare is not None:
            payload["history_prepare"] = history_prepare.to_dict()
        return payload
    except (
        HoldingsCatalogError,
        HoldingsAnalysisHistoryError,
        HoldingsMarketFreshnessError,
        HoldingsHistoryPrepareError,
    ) as error:
        _raise_holdings_error(error)


@router.post("/stocks/{stock_id}/analysis/prepare-stream")
async def prepare_analysis_stream(
    stock_id: str,
    horizon_intent: str | None = Query(default=None),
) -> StreamingResponse:
    _require_analysis_horizon(horizon_intent)

    async def event_stream():
        catalog = _catalog()

        def line(payload: dict[str, Any]) -> str:
            return json.dumps(_json_safe(payload), ensure_ascii=False, separators=(",", ":")) + "\n"

        try:
            stock = catalog.get_monitored_stock(stock_id)
            current = _current_analysis_payload(catalog, stock_id)
            known_data_date = current.get("market_date") if current else None

            yield line({
                "type": "progress",
                "stage": "latest_check",
                "message": "최신 확정 거래일을 확인하고 있습니다.",
            })
            freshness = await _freshness_service().prepare(
                market=stock.market,
                known_data_date=known_data_date,
            )
            yield line({
                "type": "progress",
                "stage": "latest_ready",
                "message": f"{freshness.resolved_as_of_date} 확정 일봉을 확인했습니다.",
            })

            queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

            def on_progress(payload: dict[str, Any]) -> None:
                queue.put_nowait({"type": "progress", **payload})

            prepare_task = asyncio.create_task(
                _history_prepare_service().prepare(
                    market=stock.market,
                    ticker=stock.ticker,
                    market_date=freshness.resolved_as_of_date,
                    progress=on_progress,
                )
            )

            while not prepare_task.done() or not queue.empty():
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=0.15)
                except asyncio.TimeoutError:
                    continue
                yield line(item)

            history_prepare = await prepare_task
            yield line({
                "type": "progress",
                "stage": "analysis",
                "message": "준비한 데이터로 종목 분석을 실행하고 있습니다.",
                "stock_current": history_prepare.final_rows,
                "stock_required": history_prepare.required_rows,
                "index_current": history_prepare.required_rows,
                "index_required": history_prepare.required_rows,
            })

            stored = _history_service(catalog).analyze_latest_confirmed(
                monitored_stock_id=stock_id,
            )
            payload = _stored_analysis_payload(catalog, stored)
            if payload.get("market_date") != freshness.resolved_as_of_date:
                raise HoldingsMarketFreshnessError(
                    "HOLD_ANALYSIS_HISTORY_CONFLICT",
                    "최신 확정 시세 준비일과 실제 분석 기준일이 일치하지 않습니다.",
                )
            payload["previous_analysis_date"] = known_data_date
            payload["data_freshness"] = freshness.to_dict()
            payload["history_prepare"] = history_prepare.to_dict()
            yield line({
                "type": "complete",
                "stage": "complete",
                "message": "분석을 완료했습니다.",
                "result": payload,
            })
        except (
            HoldingsCatalogError,
            HoldingsAnalysisHistoryError,
            HoldingsMarketFreshnessError,
            HoldingsHistoryPrepareError,
        ) as error:
            wrapper_code = str(getattr(error, "code", "HOLD_API_ERROR"))
            cause_code = getattr(error, "cause_code", None)
            code = str(cause_code or wrapper_code)
            cause = getattr(error, "__cause__", None)
            message = getattr(cause, "message", None) if cause_code else None
            if not message:
                message = getattr(error, "message", str(error))
            detail: dict[str, Any] = {"code": code, "message": str(message)}
            if cause_code:
                detail["source_code"] = wrapper_code
            details = getattr(error, "details", None)
            if isinstance(details, dict):
                detail.update(_json_safe(details))
            yield line({"type": "error", "stage": "error", **detail})

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/stocks/{stock_id}/analysis/timeline")
def analysis_timeline(
    stock_id: str,
    limit: int = Query(default=30, ge=1, le=365),
) -> list[dict[str, Any]]:
    catalog = _catalog()
    try:
        items = _history_service(catalog).get_analysis_timeline(
            stock_id,
            limit=limit,
        )
    except (HoldingsCatalogError, HoldingsAnalysisHistoryError) as error:
        _raise_holdings_error(error)

    return [
        {
            "market_date": item.market_date,
            "analysis_day_id": item.analysis_day_id,
            "revision_id": item.revision_id,
            "revision_no": item.revision_no,
            "computed_at": item.computed_at,
            "strategy_key": item.strategy_key,
            "action_state": item.action_state,
            "risk_state": item.risk_state,
            "reference_price": _json_safe(item.reference_price),
            "stop_price": _json_safe(item.stop_price),
            "target1_price": _json_safe(item.target1_price),
            "target2_price": _json_safe(item.target2_price),
            "previous": {
                "strategy_key": item.previous_strategy_key,
                "action_state": item.previous_action_state,
                "risk_state": item.previous_risk_state,
                "reference_price": _json_safe(item.previous_reference_price),
                "stop_price": _json_safe(item.previous_stop_price),
                "target1_price": _json_safe(item.previous_target1_price),
                "target2_price": _json_safe(item.previous_target2_price),
            },
            "changes": {
                "strategy": item.strategy_changed,
                "action": item.action_changed,
                "risk": item.risk_changed,
                "reference_price": item.reference_price_changed,
                "stop_price": item.stop_price_changed,
                "target1_price": item.target1_price_changed,
                "target2_price": item.target2_price_changed,
            },
            "deltas": {
                "reference_price": _json_safe(item.reference_price_delta),
                "stop_price": _json_safe(item.stop_price_delta),
                "target1_price": _json_safe(item.target1_price_delta),
                "target2_price": _json_safe(item.target2_price_delta),
            },
        }
        for item in items
    ]


@router.get("/stocks/{stock_id}/timeline")
def stock_timeline(
    stock_id: str,
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, Any]]:
    catalog = _catalog()
    try:
        items = _history_service(catalog).get_stock_timeline(
            stock_id,
            limit=limit,
        )
    except (HoldingsCatalogError, HoldingsAnalysisHistoryError) as error:
        _raise_holdings_error(error)
    return [
        {
            "kind": item.kind,
            "occurred_at": item.occurred_at,
            "market_date": item.market_date,
            "analysis_revision_id": item.analysis_revision_id,
            "position_id": item.position_id,
            "event_type": item.event_type,
            "payload": _json_safe(item.payload),
        }
        for item in items
    ]


@router.get("/stocks/{stock_id}/analysis/{market_date}/revisions")
def analysis_revisions(
    stock_id: str,
    market_date: str,
) -> list[dict[str, Any]]:
    catalog = _catalog()
    try:
        revisions = _history_service(catalog).get_day_revisions(
            monitored_stock_id=stock_id,
            market_date=market_date,
        )
    except (HoldingsCatalogError, HoldingsAnalysisHistoryError) as error:
        _raise_holdings_error(error)

    return [
        {
            "revision_id": revision.id,
            "revision_no": revision.revision_no,
            "input_fingerprint": revision.input_fingerprint,
            "strategy_key": revision.strategy_key,
            "action_state": revision.action_state,
            "risk_state": revision.risk_state,
            "reference_price": _json_safe(revision.reference_price),
            "stop_price": _json_safe(revision.stop_price),
            "target1_price": _json_safe(revision.target1_price),
            "target2_price": _json_safe(revision.target2_price),
            "scanner_version": revision.scanner_version,
            "analysis_engine_version": revision.analysis_engine_version,
            "policy_version": revision.policy_version,
            "revision_reason": revision.revision_reason,
            "computed_at": revision.computed_at,
        }
        for revision in revisions
    ]


@router.post("/kis/sync")
def sync_kis_balance() -> dict[str, Any]:
    catalog = _catalog()
    try:
        result = _kis_sync_service(catalog).sync()
    except (HoldingsCatalogError, HoldingsKisSyncError) as error:
        _raise_holdings_error(error)

    return {
        "status": result.status,
        "sync_run_id": result.sync_run_id,
        "account_id": result.account_id,
        "observed_at": result.observed_at,
        "page_count": result.page_count,
        "holding_count": result.holding_count,
        "created": result.created_positions,
        "reconciled": result.reconciled_positions,
        "closed": result.closed_positions,
        "unchanged": result.unchanged_positions,
    }


@router.get("/stocks/{stock_id}/target-flow")
def target_flow(stock_id: str):
    """Observe only an existing open holding. No order or plan changes."""
    from app.holdings.target_flow import read_flow

    catalog = _live_performance_service().catalog
    try:
        stock = catalog.get_monitored_stock(stock_id)
        if not stock or not catalog.list_positions(stock_id, status="OPEN"):
            return {"status": "ABSENT"}
        return read_flow(stock)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="장중 흐름 확인 불가") from exc


@router.get("/stocks/{stock_id}/target-outcomes")
def target_outcomes(stock_id: str, day: str = Query(pattern=r"^[0-9]{8}$")):
    from app.holdings.target_flow import outcomes, store_path
    from app.market.kst import now_kst

    try:
        stock = _live_performance_service().catalog.get_monitored_stock(stock_id)
        if not stock:
            return {"rows": []}
        return dict(stock_id=stock.id, market=stock.market, ticker=stock.ticker, day=day,
                    rows=outcomes(store_path(), stock.market, stock.ticker, day, now_kst().strftime("%Y%m%d")))
    except Exception as exc:
        raise HTTPException(status_code=503, detail="사후 가격 확인 불가") from exc


@router.get("/positions/{position_id}/reviews")
def holding_reviews(position_id: str):
    from app.holdings.plan_review import history
    return {"reviews": history(_catalog(), position_id)}


@router.get("/positions/{position_id}/reviews/{review_id}/comparison")
def compare_holding_review(position_id: str, review_id: str, slip_bps: int = Query(ge=0, le=1000)):
    from app.holdings.plan_review import history, compare_plans
    from app.holdings.target_flow import store_path
    from app.market.kst import now_kst
    catalog = _catalog()
    record = next((r for r in history(catalog,position_id) if r.get("id")==review_id),None)
    with catalog.connection() as db:
        stock = db.execute("""SELECT s.market,s.ticker FROM monitored_stock s JOIN holding_position p
                              ON s.id=p.monitored_stock_id WHERE p.id=?""", (position_id,)).fetchone()
    if not record or not stock:
        raise HTTPException(404, detail="비교할 최근 판단이 없어요.")
    try:
        return {"rows":compare_plans(store_path(), stock["market"], stock["ticker"], record,
                                     now_kst().strftime("%Y%m%d"), slip_bps)}
    except (ValueError, TypeError, KeyError, ArithmeticError, sqlite3.Error) as exc:
        raise HTTPException(503, detail="저장 시세 확인 필요") from exc
