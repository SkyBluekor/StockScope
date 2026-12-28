"""Per-job observation adapter for the pinned Scanner.

Delegates all decisions to the unchanged production implementation. No global
monkeypatch or new provider request. Optional local exploration runs on
separate objects after the baseline decision ledger has been frozen.
"""
from __future__ import annotations

import asyncio
from datetime import date, timedelta
import time
import logging
import math
from typing import Any

from app.backtest.candidate_priority import build_candidate_priority
from app.backtest.jobs import BacktestJobCancelled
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


def _exploration_rows(scanner: StockScannerService, quick_results: list[dict], result: dict,
                      ready: list[dict] | None = None) -> list[dict]:
    """Small display-only projection outside the returned sample, in quick-score order."""
    returned = {(row["market"], row["code"])
                for row in result["candidates"] + result["more_candidates"]}
    rows = []
    ordered = sorted(
        quick_results,
        key=lambda q: (float(q.get("quick_score") or 0), float(q.get("trade_value") or 0)),
        reverse=True,
    )
    for item in ordered:
        price = item.get("current_price")
        if ((item["market"], item["code"]) in returned
                or type(price) not in (float, int) or not math.isfinite(price) or price <= 0):
            continue
        # Use the same classification and risk checks on fresh dictionaries.
        # Do not feed these rows into the baseline ranking or observation ledger.
        candidate = StockScannerService._current_candidate(scanner, item)
        if (not candidate or candidate["candidate_state"] not in {"READY", "WATCH", "VALIDATION"}
                or candidate["data_date"] != result["requested_as_of"]):
            continue
        returned.add((item["market"], item["code"]))
        if (ready is not None and candidate["candidate_state"] == "READY"
                and candidate["action"] == "ENTRY_CANDIDATE"
                and build_candidate_priority(candidate)["tier"] == "READY"):
            ready.append(candidate)
        # Only local price checks use these thresholds. No changes to the frozen sample.
        guide = candidate.get("entry_risk_guide") or {}
        rule = guide.get("price_rule") or {}
        risk = guide.get("risk") or {}
        rows.append({key: candidate[key] for key in (
            "market", "code", "name", "data_date", "current_price", "action_label",
            "strategy_easy_name", "strategy",
        )} | {
            "price_check": {
                "rule": {key: rule.get(key) for key in (
                    "kind", "range_low", "range_high", "trigger_price", "reference_price",
                )} if rule else None,
                "stop": risk.get("invalidation_price"),
                "target": risk.get("target1_price"),
                "blocked": candidate.get("action") == "NO_TRADE" or bool((candidate.get("risk") or {}).get("warning")),
            },
        })
    return rows


def _review_candidate(candidate: dict) -> dict:
    # A qualified tier is not a rank or a frozen sample index.
    public = {key: value for key, value in candidate.items()
              if not key.startswith("_") and key not in {"internal_rank", "priority"}}
    return {**public, "review_tier": build_candidate_priority(candidate)["tier"]}


class ObservedStockScannerService(StockScannerService):
    """A new instance per job; do not run two jobs on the same instance."""

    expand_review = False

    async def _next_pool(self, progress, *, reserve=False) -> tuple[list[dict], int]:
        """One more turnover-sorted batch per market, using only the same local snapshot."""
        if self.sector_prefetcher is not None:
            return [], 0  # Never fetch more provider inputs or silently drop a required one.
        seen = {(market, row["code"]) for market, row in self._quick_inputs}
        pool = []
        attempted = 0
        for market, context in self._review_context.items():
            rows = [row for scope, row, reason in self._population
                    if scope == market and reason is None and (market, row["code"]) not in seen]
            rows.sort(key=lambda r: (float(r.get("trade_value") or 0), float(r.get("market_cap") or 0)),
                      reverse=True)
            start_index = self.QUICK_LIMIT_PER_MARKET if reserve else 0
            rows = rows[start_index:start_index + self.QUICK_LIMIT_PER_MARKET]
            if not rows:
                continue
            end = context["latest_date"]
            start = date.fromisoformat(end) - timedelta(days=self.FAST_HISTORY_CALENDAR_DAYS)
            series = self.market_store.stock_series_many(
                market, [str(row["code"]) for row in rows], self._compact(start), end)
            for i, row in enumerate(rows):
                if i % 10 == 0:
                    await asyncio.sleep(0)
                    self._emit(progress, stage="scanner_quick_filter", message=f"{market} 추가 종목 확인 중",
                               current=i, total=len(rows), details={"overall_percent": 99})
                attempted += 1
                history = series.get(str(row["code"]))
                if not history or not history.rows:
                    continue
                stock_rows = list(history.rows.values())
                if max(self._row_date(bar) for bar in stock_rows) != end:
                    continue
                item = StockScannerService._quick_current_candidate(
                    self, market=market, row=row, stock_rows=stock_rows, **context)
                if item is not None:
                    pool.append(item)
        return pool, attempted

    async def _expand(self, result, progress):
        extra, attempted = await self._next_pool(progress, reserve=False)
        ready = []
        rows = _exploration_rows(self, self._quick_results + extra, result, ready)

        def report(payload):
            self._emit(progress, **{**payload, "message": "추가 후보의 3년 전략 검증 중",
                                    "details": {**payload["details"], "overall_percent": 99}})

        # Call the base implementation directly. Never register a second set of
        # candidates with the observer, assign baseline ranks or change the sample.
        await StockScannerService._attach_three_year_historical_evidence(
            self, candidates=ready, progress=report, started_at=time.perf_counter())
        passed = []
        weak = 0
        for candidate in ready:
            evidence = candidate.get("historical_evidence") or {}
            if evidence.get("verified") and evidence.get("status") == "WEAK":
                weak += 1
            elif (evidence.get("verified") and evidence.get("sample_sufficient")
                  and evidence.get("status") in {"GOOD", "FAIR"}):
                passed.append(_review_candidate(candidate))
        self.exploration_rows = rows
        self.expanded_review = {"additional_scanned": attempted, "checked": len(rows),
                                "ready": len(ready), "weak": weak,
                                "insufficient": len(ready) - weak - len(passed), "candidates": passed}

        # The budget and portfolio stay on the device. Precompute one bounded
        # reserve on the same snapshot, without re-running or capturing a scan.
        try:
            pool, count = await self._next_pool(progress, reserve=True)
            backups = []
            seen = {(r["market"], r["code"]) for r in rows}
            unique = [r for r in pool if (r["market"], r["code"]) not in seen]
            alternatives = _exploration_rows(self, unique, result, backups)
            if backups:
                await StockScannerService._attach_three_year_historical_evidence(
                    self, candidates=backups, progress=report, started_at=time.perf_counter())
            verified = []
            for row in backups:
                ev = row.get("historical_evidence") or {}
                if (ev.get("verified") and ev.get("sample_sufficient")
                        and ev.get("status") in {"GOOD", "FAIR"}):
                    verified.append(_review_candidate(row))
            # Give the first live page a mix of qualifying strategies. Never replace a
            # ticker's chosen strategy after seeing its returns, or change its rank.
            seen_strategies = {row.get("strategy") for row in
                               result["candidates"] + result["more_candidates"] + passed}
            distinct, rest = [], []
            for row in verified:
                strategy = row.get("strategy")
                (rest if strategy in seen_strategies else distinct).append(row)
                seen_strategies.add(strategy)
            self.expanded_review["reserve"] = {
                "scanned": count, "checked": len(alternatives), "candidates": distinct + rest,
            }
        except BacktestJobCancelled:
            raise
        except Exception:
            self.expanded_review["reserve"] = {"failed": True, "candidates": []}
            _log.warning("Reserve review unavailable", exc_info=False)

    async def run(self, **kwargs: Any) -> dict[str, Any]:
        self.decision_ledger = None
        self.exploration_rows = None
        self.expanded_review = None
        self._review_context = {}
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
            progress = kwargs.get("progress")
            completion = []

            def defer_completion(payload):
                if payload["stage"] == "scanner_complete":
                    completion.append(payload)
                else:
                    progress(payload)

            if self.expand_review and progress:
                kwargs["progress"] = defer_completion
            result = await super().run(**kwargs)
            if result.get("partial_data") or result.get("scanner_cache_hit") or self._observation_invalid:
                for payload in completion:
                    progress(payload)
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
            if self.decision_ledger is not None:
                if self.expand_review:
                    try:
                        await self._expand(result, progress)
                    except BacktestJobCancelled:
                        raise
                    except Exception:
                        _log.warning("Extended review unavailable", exc_info=False)
                if self.exploration_rows is None:
                    try:
                        self.exploration_rows = _exploration_rows(self, self._quick_results, result)
                    except (ValueError, TypeError, KeyError, OverflowError):
                        _log.warning("Price exploration unavailable", exc_info=False)
            for payload in completion:
                progress(payload)
            return result
        finally:
            self.market_store = original
            self._observed_store = None
            self._review_context = {}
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
            if self.expand_review:
                self._review_context.setdefault(kwargs["market"], {
                    key: kwargs[key] for key in ("latest_date", "index_rows", "selection_policy_pin")})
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
