"""Local confirmed-history validation for an observed strategy outside the saved shortlist.

The request is not a new capture, ranking, policy activation, data preparation
job, or order. The caller must obtain a NEW exact-receipt live review after
this calculation. No synthetic/provisional bar enters the historical gate.
"""
import asyncio
from datetime import timedelta
import os
import sqlite3
from pathlib import Path
from math import isfinite
from time import perf_counter

from app.backtest.engine import BacktestEngine
from app.backtest.candidate_priority import build_candidate_priority
from app.backtest.market_store import HistoricalMarketStore as BaseMarketStore
from app.backtest.scanner import StockScannerService as BaseScannerService
from app.market.providers import KrxProvider
from app.market.kst import now_kst
from app.strategy.production_selection_policy import ProductionStrategySelectionRegistry

# An expensive historical check may continue briefly after a client disconnect.
# Reject overlapping validations rather than launching an unbounded queue.
_lock = asyncio.Lock()


class HistoricalMarketStore(BaseMarketStore):
    """Reuse existing queries, never initialize or mutate the operating DB."""
    def _ensure_schema(self):
        pass

    def _connect(self):
        connection = sqlite3.connect(self.db_path.resolve().as_uri()+"?mode=ro", uri=True, timeout=2)
        connection.row_factory = sqlite3.Row
        return connection


class StockScannerService(BaseScannerService):
    """Keep independent evidence caches separate from frozen Scanner outputs."""
    CACHE_ROOT = BaseScannerService.CACHE_ROOT / "phase5c_live_review"

    @classmethod
    def _load_evidence_cache(cls, **kwargs):
        return super()._load_evidence_cache(**kwargs) or BaseScannerService._load_evidence_cache(**kwargs)


class TargetedCurrentEngine(BacktestEngine):
    """Narrow only the returned current evaluations, after all approved rules
    and global Risk have run. Historical backtests use the unmodified engine."""
    target_strategy = None

    def _signal_snapshot(self, **kwargs):
        snapshot = super()._signal_snapshot(**kwargs)
        if snapshot is not None and self.target_strategy is not None:
            evaluations = snapshot.get("evaluations") or {}
            value = evaluations.get(self.target_strategy)
            snapshot = {**snapshot,"evaluations": {self.target_strategy:value}
                        if value is not None and value.eligible and (value.score or 0) >= 55
                        and not snapshot.get("risk_gate_active") else {}}
        return snapshot


def unavailable(reason):
    return {"status": "UNAVAILABLE", "reason": reason}


async def validate_candidate(path, market, code, asof, strategy, policy_hash):
    if _lock.locked():
        return unavailable("다른 후보의 과거 검증 진행 중")
    if not path.is_file():
        return unavailable("과거 일봉 저장 자료 없음")
    async with _lock:
        now = now_kst()
        if asof > now.date():
            return unavailable("최근 거래일 확인 필요")
        runtime = os.getenv("STOCKSCOPE_STRATEGY_SELECTION_RUNTIME_DIR")
        engine = TargetedCurrentEngine()
        service = StockScannerService(KrxProvider(None), market_store=HistoricalMarketStore(path), engine=engine,
                                      selection_registry=ProductionStrategySelectionRegistry(runtime_dir=Path(runtime) if runtime else None))
        pin = service.selection_registry.pin_active_selection_policy()
        if not policy_hash or pin.policy_hash != policy_hash or strategy not in pin.operating_strategy_keys:
            return unavailable("승인 전략 또는 정책 버전 불일치")
        key = asof.strftime("%Y%m%d")
        first = (asof-timedelta(days=service.FAST_HISTORY_CALENDAR_DAYS)).strftime("%Y%m%d")
        store = service.market_store
        # Only the actual confirmed local market day; never use a supplied
        # candidate price or strategy score as authority.
        def prepare():
            stock = next((r for r in store.stock_day_rows(market, key)
                          if str(r.get("code")) == code), None)
            if stock is None or not store.day_complete(market, key, "stock") or not store.day_complete(market, key, "index"):
                return None
            if service._special_reason(stock) or not isfinite(float(stock.get("trade_value") or 0)) or float(stock.get("trade_value") or 0) < service.engine.LIQUIDITY_THRESHOLD:
                return None
            stocks = store.stock_series(market, code, first, key)
            index = store.index_series(market, first, key)
            engine.target_strategy = strategy
            try:
                quick = service._quick_current_candidate(market=market, latest_date=key, row=stock,
                            stock_rows=list(stocks.rows.values()), index_rows=list(index.rows.values()),
                            selection_policy_pin=pin)
            finally:
                engine.target_strategy = None
            if quick is None:
                return None
            return service._current_candidate(quick)
        candidate = await asyncio.to_thread(prepare)
        if not candidate or candidate.get("strategy") != strategy or candidate.get("action") != "ENTRY_CANDIDATE" or candidate.get("candidate_state") != "READY":
            return unavailable("확정 일봉의 독립 전략·위험 조건 미충족")
        # Same 3Y validation, policy version and cache as the existing scanner.
        await service._attach_three_year_historical_evidence(candidates=[candidate],
                                                              progress=None, started_at=perf_counter())
        evidence = candidate.get("historical_evidence") or {}
        if not evidence.get("verified") or not evidence.get("sample_sufficient"):
            return unavailable("전략 과거 검증 자료 부족")
        if (evidence.get("status") not in {"GOOD", "FAIR"} or
                not isfinite(float(evidence.get("expectancy_pct") or 0)) or float(evidence.get("expectancy_pct") or 0) <= 0):
            return unavailable("전략 과거 기대수익 근거 부족")
        priority = build_candidate_priority(candidate)
        priority.pop("_sort", None)
        candidate["priority"] = priority
        if priority["tier"] != "READY":
            return unavailable("기존 우선 검토 조건 미충족")
        if service.selection_registry.pin_active_selection_policy().policy_hash != pin.policy_hash:
            return unavailable("검증 중 정책 변경")
        # No global rank/capture is assigned to this independently checked row.
        public = {k: v for k, v in candidate.items() if not k.startswith("_") and k != "internal_rank"}
        return {"status": "READY", "candidate": public, "policy_hash": pin.policy_hash,
                "basis": "CONFIRMED_EOD_INDEPENDENT", "requires_live_recheck": True}
