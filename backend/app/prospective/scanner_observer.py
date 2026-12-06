"""Per-job observation adapter for the pinned Scanner.

Delegates all decisions to the unchanged production implementation. No global
monkeypatch, reread, rerank, cache mutation or new provider request. Only the
actual rows passed through the filtering/evaluation calls are recorded.
"""
from __future__ import annotations

import logging
from typing import Any

from app.backtest.scanner import StockScannerService
from app.prospective.decision_ledger import build_decision_ledger

_log = logging.getLogger(__name__)


class _ObservedStore:
    def __init__(self, original):
        self.original = original
        self.market = None
        self.last_rows = []
        self.row_ids = set()

    def __getattr__(self, name):
        return getattr(self.original, name)

    def stock_day_rows(self, market, bas_dd):
        rows = self.original.stock_day_rows(market, bas_dd)
        self.market = market
        self.last_rows = rows  # keep identities alive until the next read
        self.row_ids = {id(row) for row in rows}
        return rows


class ObservedStockScannerService(StockScannerService):
    """A new instance per job; do not run two jobs on the same instance."""

    async def run(self, **kwargs: Any) -> dict[str, Any]:
        self.decision_ledger = None
        self._population = []
        self._quick_inputs = []
        self._quick_results = []
        self._deep_inputs = []
        self._deep_results = []
        self._actionable = []
        self._observation_invalid = False
        original = self.market_store
        observed = _ObservedStore(original)
        self._observed_store = observed
        self.market_store = observed
        try:
            result = await super().run(**kwargs)
            if result.get("partial_data") or result.get("scanner_cache_hit") or self._observation_invalid:
                return result
            try:
                # Read rank assigned by the real ranking function; this is
                # serialization order, not an independent scoring algorithm.
                ranked = sorted(self._actionable, key=lambda row: row["priority"]["rank"])
                self.decision_ledger = build_decision_ledger(
                    population=self._population, quick_inputs=self._quick_inputs,
                    quick_candidates=self._quick_results, deep_inputs=self._deep_inputs,
                    deep_results=self._deep_results, ranked=ranked,
                    top=result["candidates"], more=result["more_candidates"], result=result,
                )
            except (ValueError, TypeError, KeyError, OverflowError):
                _log.warning("Scanner comparison evidence unavailable", exc_info=False)
            return result
        finally:
            self.market_store = original
            self._observed_store = None
            # Preserve only the frozen projection; do not retain whole histories.
            self._population = self._quick_inputs = self._quick_results = []
            self._deep_inputs = self._deep_results = self._actionable = []

    def _special_reason(self, row):
        reason = super()._special_reason(row)
        observed = getattr(self, "_observed_store", None)
        if observed is not None:
            try:
                if id(row) not in observed.row_ids:
                    self._observation_invalid = True
                else:
                    # The same liquidity threshold as the immediately following
                    # production branch, using the same row and engine instance.
                    exclusion = reason
                    if exclusion is None and float(row.get("trade_value") or 0) < self.engine.LIQUIDITY_THRESHOLD:
                        exclusion = "LIQUIDITY_THRESHOLD"
                    self._population.append((observed.market, row, exclusion))
            except (ValueError, TypeError, KeyError, OverflowError):
                self._observation_invalid = True
        return reason

    def _quick_current_candidate(self, **kwargs):
        candidate = super()._quick_current_candidate(**kwargs)
        if getattr(self, "_observed_store", None) is not None:
            self._quick_inputs.append((kwargs["market"], kwargs["row"]))
            if candidate is not None:
                self._quick_results.append(candidate)
        return candidate

    def _current_candidate(self, item):
        candidate = super()._current_candidate(item)
        if getattr(self, "_observed_store", None) is not None:
            self._deep_inputs.append(item)
            if candidate is not None:
                self._deep_results.append(candidate)
        return candidate

    async def _attach_three_year_historical_evidence(self, **kwargs):
        if getattr(self, "_observed_store", None) is not None:
            # The same objects receive their real ranks later in base.run().
            self._actionable = list(kwargs["candidates"])
        return await super()._attach_three_year_historical_evidence(**kwargs)
