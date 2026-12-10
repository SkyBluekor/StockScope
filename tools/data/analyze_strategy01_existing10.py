"""STRATEGY-01: offline, read-only study of the frozen 10 strategies.

Never fetch market data, initialize a writable market store, or activate policies.
This output is retrospective evidence, not a production or horizon decision.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sqlite3
import statistics
import sys
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from app.backtest.models import BacktestConfig
from app.backtest.multi_strategy import MultiStrategyBacktestEngine, SUPPORTED_STRATEGIES
from app.backtest.production_exit_policy import ProductionExitPolicyEngine, ProductionExitPolicyRegistry
from app.horizon import EXPLICIT_HORIZONS, resolve_horizon_context
from tools.data.common import market_db_path, simulation_db_path

MARKETS = ("KOSPI", "KOSDAQ")
CONTRACT = "STOCKSCOPE_STRATEGY01_READONLY_V1"


class ReadOnlyExitRegistry(ProductionExitPolicyRegistry):
    def ensure_mapping(self):
        # Parent implementation may bootstrap a production file from a report.
        return self.load_mapping()


def open_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError(str(path))
    conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


def common_sessions(conn, end: str, total: int) -> list[str]:
    rows = conn.execute(
        """SELECT bas_dd FROM day_status
           WHERE bas_dd<=? AND market IN ('KOSPI','KOSDAQ')
             AND kind IN ('stock','index') AND status='data'
           GROUP BY bas_dd
           HAVING COUNT(DISTINCT market || ':' || kind)=4
           ORDER BY bas_dd DESC LIMIT ?""", (end, total)
    ).fetchall()
    return sorted(str(row["bas_dd"]) for row in rows)


def checked_rows(conn, *, market: str, days: list[str],
                 code: str | None = None) -> list[dict] | None:
    if not days:
        return None
    table = "stock_daily" if code else "main_index_daily"
    placeholders = ",".join("?" for _ in days)
    query = f"SELECT bas_dd,row_json FROM {table} WHERE market=? AND bas_dd IN ({placeholders})"
    params = [market, *days]
    if code:
        query += " AND stock_code=?"
        params.append(code)
    query += " ORDER BY bas_dd"
    raw = conn.execute(query, params).fetchall()
    if [r["bas_dd"] for r in raw] != days:
        return None
    result = []
    for raw_row in raw:
        try:
            row = json.loads(raw_row["row_json"])
            dd = str(row["date"]).replace("-", "")
            if dd != raw_row["bas_dd"]:
                return None
            if code and str(row.get("code")) != code:
                return None
            date.fromisoformat(dd[:4] + "-" + dd[4:6] + "-" + dd[6:])
            keys = ("open", "high", "low", "close", "trade_value") if code else ("close", "change_rate")
            values = {k: float(row[k]) for k in keys}
            if any(not math.isfinite(v) for v in values.values()) or values["close"] <= 0:
                return None
            if code and (values["open"] <= 0 or values["low"] <= 0
                         or values["low"] > min(values["open"], values["close"])
                         or values["high"] < max(values["open"], values["close"])
                         or values["trade_value"] < 0):
                return None
        except (ValueError, TypeError, KeyError, OverflowError):
            return None
        result.append(row)
    return result


def candidates(conn, market: str, days: list[str], limit: int) -> list[str]:
    placeholders = ",".join("?" for _ in days)
    rows = conn.execute(
        f"""SELECT stock_code,COUNT(*) n FROM stock_daily
            WHERE market=? AND bas_dd IN ({placeholders})
            GROUP BY stock_code ORDER BY n DESC,stock_code ASC LIMIT ?""",
        [market, *days, max(100, limit * 15)],
    ).fetchall()
    return [str(r["stock_code"]) for r in rows]


def coverage_hash_candidates(conn, market: str, days: list[str], seed: int) -> list[str]:
    """Deterministic outcome-blind ordering of the whole complete-coverage pool.

    Coverage is still measured ex post: this is not a PIT universe, a random
    market sample, or an independent temporal holdout.
    """
    placeholders = ",".join("?" for _ in days)
    rows = conn.execute(
        f"""SELECT stock_code FROM stock_daily
            WHERE market=? AND bas_dd IN ({placeholders})
            GROUP BY stock_code HAVING COUNT(*)=?""",
        [market, *days, len(days)],
    ).fetchall()
    codes = [str(row["stock_code"]) for row in rows]
    return sorted(codes, key=lambda code: (
        hashlib.sha256(f"STRATEGY01_COVERAGE_HASH_V1|{seed}|{market}|{code}".encode("utf-8")).hexdigest(),
        code,
    ))


def _summary(trades: list[dict]) -> dict:
    returns = [float(t["net_return_pct"]) for t in trades]
    winners = [x for x in returns if x > 0]
    losses = [x for x in returns if x < 0]
    return {
        "closed_trades": len(returns),
        "win_rate_pct": round(len(winners) / len(returns) * 100, 3) if returns else None,
        "expectancy_pct": round(statistics.fmean(returns), 3) if returns else None,
        "median_net_return_pct": round(statistics.median(returns), 3) if returns else None,
        "profit_factor": round(sum(winners) / abs(sum(losses)), 3) if losses else None,
        "mean_holding_days": round(statistics.fmean(float(t["holding_days"]) for t in trades), 2) if trades else None,
    }


def _diagnostic_metrics(trades: list[dict]) -> dict:
    net = [float(t["net_return_pct"]) for t in trades]
    gross = [float(t["gross_return_pct"]) for t in trades]
    wins = [v for v in net if v > 0]
    losses = [v for v in net if v < 0]
    return _summary(trades) | {
        "winning_trades": len(wins),
        "losing_trades": len(losses),
        "flat_trades": len(net) - len(wins) - len(losses),
        "mean_win_pct": round(statistics.fmean(wins), 4) if wins else None,
        "mean_loss_pct": round(statistics.fmean(losses), 4) if losses else None,
        "gross_expectancy_pct": round(statistics.fmean(gross), 4) if gross else None,
        "mean_cost_drag_pct": round(statistics.fmean(gross) - statistics.fmean(net), 4) if net else None,
        "positive_return_sum_pct": round(math.fsum(wins), 4),
        "negative_return_sum_pct": round(math.fsum(losses), 4),
        "net_return_sum_pct": round(math.fsum(net), 4),
        "worst_trade_pct": min(net) if net else None,
    }


def _loss_diagnostics(records: list[tuple[str, dict]]) -> dict:
    """Describe executed simulations, not all potential entries or causal effects."""
    closed = []
    by_symbol = []
    for market, row in records:
        code = row["research_symbol"]
        trades = [t for t in row["trade_history"] if t["exit_reason"] != "END_OF_DATA"]
        closed.extend((market, code, t) for t in trades)
        by_symbol.append({"market": market, "code": code, **_diagnostic_metrics(trades),
                          "censored": len(row["trade_history"]) - len(trades),
                          "risk_blocked_signals": int(row["risk_blocked_signals"])})
    groups = {}
    for field in ("exit_reason", "market_regime", "entry_timing_state"):
        buckets = defaultdict(list)
        for _, _, trade in closed:
            value = trade.get(field)
            buckets[str(value) if value is not None and value != "" else "UNKNOWN"].append(trade)
        groups[field] = [{"group": key, **_diagnostic_metrics(buckets[key])}
                         for key in sorted(buckets)]
    worst = sorted(closed, key=lambda x: (float(x[2]["net_return_pct"]), x[0], x[1],
                                         str(x[2]["entry_date"])))[:10]
    fields = ("signal_date", "entry_date", "exit_date", "entry_price", "exit_price",
              "stop_price", "target1_price", "exit_reason", "gross_return_pct",
              "net_return_pct", "market_regime", "entry_timing_state", "strategy_score")
    return {
        "contract": "STRATEGY01_EXECUTED_TRADE_DIAGNOSTICS_V1",
        "scope": "CLOSED_SIMULATED_TRADES_ONLY",
        "aggregate": _diagnostic_metrics([t for _, _, t in closed]),
        "groups": groups,
        "by_symbol": by_symbol,
        "worst_losing_trades": [
            {"market": m, "code": c, **{k: t.get(k) for k in fields}}
            for m, c, t in worst if float(t["net_return_pct"]) < 0
        ],
        "limitations": ["SUM_IS_UNWEIGHTED_NOT_PORTFOLIO_RETURN",
                        "OBSERVATIONAL_GROUPS_NOT_CAUSAL_EFFECTS",
                        "BLOCKED_AND_CENSORED_TRADES_EXCLUDED",
                        "CORPORATE_ACTIONS_AND_PIT_UNVERIFIED"],
    }


def _market_close_context(records: list[tuple[str, dict]], prices: dict) -> dict:
    """Paired price observations over trade dates, not executable excess P&L.

    Both legs use the same closing sessions; actual fills can occur intraday.
    The end date is conditional on the simulated exit rule. Never replace
    missing endpoints, same-session intervals, or censored trades with zero.
    """
    pairs = []
    missing = defaultdict(int)
    closed_count = 0
    for market, row in records:
        code = row["research_symbol"]
        series = prices.get((market, code), {})
        for trade in row["trade_history"]:
            if trade["exit_reason"] == "END_OF_DATA":
                continue
            closed_count += 1
            start = str(trade.get("entry_date") or "").replace("-", "")
            end = str(trade.get("exit_date") or "").replace("-", "")
            if not start or not end or start > end:
                missing["INVALID_INTERVAL"] += 1
                continue
            if start == end:
                missing["SAME_SESSION_NO_CLOSE_INTERVAL"] += 1
                continue
            try:
                stock0, index0 = series[start]
                stock1, index1 = series[end]
                if not all(math.isfinite(v) and v > 0 for v in (stock0, index0, stock1, index1)):
                    raise ValueError("invalid close")
                stock_ret = (stock1 / stock0 - 1) * 100
                index_ret = (index1 / index0 - 1) * 100
                if not all(math.isfinite(v) for v in (stock_ret, index_ret, stock_ret-index_ret)):
                    raise ValueError("invalid return")
            except (KeyError, TypeError, ValueError, OverflowError):
                missing["MISSING_OR_INVALID_CLOSE"] += 1
                continue
            pairs.append({
                "market": market, "code": code,
                "signal_date": str(trade.get("signal_date") or "").replace("-", ""),
                "market_regime": str(trade.get("market_regime") or "UNKNOWN"),
                "entry_date": start, "exit_date": end,
                "stock_close_return_pct": stock_ret, "index_close_return_pct": index_ret,
                "relative_close_return_pp": stock_ret-index_ret,
                "simulated_net_return_pct": float(trade["net_return_pct"]),
            })

    def metrics(rows):
        def mean(key):
            return round(statistics.fmean(r[key] for r in rows), 4) if rows else None
        return {
            "paired_count": len(rows),
            "distinct_signal_dates": len({r["signal_date"] for r in rows if r["signal_date"]}),
            "mean_stock_close_return_pct": mean("stock_close_return_pct"),
            "mean_index_close_return_pct": mean("index_close_return_pct"),
            "mean_relative_close_return_pp": mean("relative_close_return_pp"),
            "market_down_pairs": sum(r["index_close_return_pct"] < 0 for r in rows),
            "outperforming_pairs": sum(r["relative_close_return_pp"] > 0 for r in rows),
            "mean_simulated_net_return_pct_context_only": mean("simulated_net_return_pct"),
        }

    groups = defaultdict(list)
    for row in pairs:
        groups[(row["market"], row["market_regime"])].append(row)
    return {
        "contract": "STRATEGY01_PAIRED_CLOSE_CONTEXT_V1",
        "status": "DESCRIPTIVE_ONLY" if pairs else "NO_COMPARABLE_INTERVALS",
        "closed_trade_count": closed_count,
        "missing_count": closed_count-len(pairs),
        "missing_reasons": dict(sorted(missing.items())),
        "aggregate": metrics(pairs),
        "by_market_regime": [
            {"market": market, "market_regime": regime, **metrics(groups[(market, regime)])}
            for market, regime in sorted(groups)
        ],
        "limitations": [
            "CLOSE_TO_CLOSE_NOT_ACTUAL_FILL_TIMES",
            "EXIT_CONDITIONAL_SAMPLE_NOT_FIXED_HORIZON",
            "PRICE_RETURN_NOT_TOTAL_RETURN_OR_EXECUTABLE_BENCHMARK",
            "PIT_AND_CORPORATE_ACTIONS_UNVERIFIED",
            "CORRELATED_TRADES_NOT_INDEPENDENT_OR_PORTFOLIO",
        ],
    }


def study(conn, *, end: str, days: int = 40, warmup: int = 120,
          per_market: int = 2, cost: float = 0.3, max_hold: int = 20,
          check_only: bool = False, market: str = "ALL", ticker: str | None = None,
          exit_reference: dict | None = None, sample_seed: int | None = None,
          exclude_legacy_prefix: int = 0, diagnostics: bool = False) -> dict:
    if not 20 <= days <= 240 or not 120 <= warmup <= 300 or not 1 <= per_market <= 10:
        raise ValueError("days=20..240, warmup=120..300, per-market=1..10")
    if not 1 <= max_hold <= 120 or not math.isfinite(cost) or not 0 <= cost <= 5:
        raise ValueError("max-holding-days=1..120, cost-pct=0..5")
    if ticker and (market == "ALL" or len(ticker) != 6 or not ticker.isdecimal()):
        raise ValueError("--ticker requires one market and six numeric digits")
    if sample_seed is not None and (type(sample_seed) is not int or not 0 <= sample_seed <= 2**32-1 or ticker):
        raise ValueError("sample-seed=0..4294967295, not compatible with --ticker")
    if (type(exclude_legacy_prefix) is not int or not 0 <= exclude_legacy_prefix <= 10
            or (exclude_legacy_prefix and sample_seed is None)):
        raise ValueError("exclude-legacy-prefix=0..10 requires a fixed sample seed")
    common = common_sessions(conn, end, days + warmup)
    result = {
        "contract": CONTRACT, "status": "DATA_INSUFFICIENT", "reason": None,
        "source": "EXISTING_KRX_DB_ONLY", "end": end,
        "required_common_sessions": days + warmup, "available_common_sessions": len(common),
        "assumptions": {"warmup_sessions": warmup, "evaluation_sessions": days,
                        "round_trip_cost_pct_assumed": cost,
                        "max_holding_days_research_only": max_hold,
                        "candidate_selection": ("EX_POST_COVERAGE_HASH_V1" if sample_seed is not None
                                                else "EX_POST_COVERAGE_BIASED"),
                        "entry": "NEXT_TRADING_DAY_OPEN",
                        "same_day_stop_target": "STOP_FIRST_CONSERVATIVE",
                        "source_asof": "KRX_EOD_DATE_ONLY_NOT_PIT_VERIFIED"},
        "horizons": {h: resolve_horizon_context(h).to_dict() for h in EXPLICIT_HORIZONS},
        "production_decision_approved": False, "horizon_policy_approved": False,
        "network_requests": 0, "db_writes": 0, "policy_activation": False,
    }
    if len(common) < days + warmup:
        result["reason"] = "INSUFFICIENT_COMMON_WARMUP_AND_EVALUATION_SESSIONS"
        return result
    start, final = common[warmup], common[-1]
    result["window"] = {"warmup_start": common[0], "evaluation_start": start,
                        "evaluation_end": final}
    # The Market Store records market-closed days as status='empty'.
    # Those are not missing trading sessions. Only a day with an actual
    # 'data' marker but without all four stock/index market markers is partial.
    # Never hardcode exchange holidays; trust the stored status contract.
    recorded = conn.execute(
        """SELECT DISTINCT bas_dd, status FROM day_status
           WHERE bas_dd>=? AND bas_dd<=?
             AND market IN ('KOSPI','KOSDAQ')
             AND kind IN ('stock','index')""",
        (common[0], final),
    ).fetchall()
    common_set = set(common)
    active_dates = {str(r["bas_dd"]) for r in recorded if r["status"] == "data"}
    empty_only_dates = sorted(
        {str(r["bas_dd"]) for r in recorded} - active_dates - common_set
    )
    result["ignored_nontrading_marker_dates"] = {
        "count": len(empty_only_dates),
        "sample": empty_only_dates[:10],
        "classification": "NO_DATA_MARKERS_IN_EITHER_KRX_MARKET",
    }
    gap = sorted(active_dates - common_set)
    if gap:
        result["reason"] = "PARTIAL_KRX_MARKET_DAYS"
        result["partial_dates_sample"] = gap[:10]
        return result
    selected = []
    excluded = []
    sampling = {}
    requested_markets = MARKETS if market == "ALL" else (market,)
    for m in requested_markets:
        index = checked_rows(conn, market=m, days=common)
        if index is None:
            excluded.append({"market": m, "reason": "INDEX_INCOMPLETE"})
            continue
        if sample_seed is None:
            pool = [ticker] if ticker else candidates(conn, m, common, per_market)
        else:
            legacy = []
            if exclude_legacy_prefix:
                # Match the original selection contract, including invalid-row
                # exclusions, instead of assuming the first N codes were used.
                for code in candidates(conn, m, common, exclude_legacy_prefix):
                    if checked_rows(conn, market=m, days=common, code=code) is not None:
                        legacy.append(code)
                        if len(legacy) == exclude_legacy_prefix:
                            break
            pool = coverage_hash_candidates(conn, m, common, sample_seed)
            legacy_set = set(legacy)
            sampling[m] = {"complete_coverage_pool_count": len(pool),
                           "excluded_legacy_codes": legacy,
                           "requested_count": per_market}
            pool = [code for code in pool if code not in legacy_set]
        for code in pool:
            if sum(x["market"] == m for x in selected) >= per_market:
                break
            stock = checked_rows(conn, market=m, days=common, code=code)
            if stock is None:
                excluded.append({"market": m, "code": code, "reason": "STOCK_INCOMPLETE"})
                continue
            selected.append({"market": m, "code": code, "stock": stock, "index": index})
    result["sample"] = {
        "selected": [{"market": x["market"], "code": x["code"]} for x in selected],
        "exclusions": excluded[:20], "selection_is_population_representative": False,
    }
    if sample_seed is not None:
        result["sample"]["sampling"] = {
            "method": "SHA256_COMPLETE_COVERAGE_V1", "seed": sample_seed,
            "exclude_legacy_prefix": exclude_legacy_prefix,
            "markets": sampling, "independent_temporal_holdout": False,
        }
        if any(m not in sampling or
               len(sampling[m]["excluded_legacy_codes"]) != exclude_legacy_prefix or
               sum(x["market"] == m for x in selected) != per_market
               for m in requested_markets):
            result["reason"] = "HASHED_COHORT_SHORTFALL"
            return result
    if not selected:
        result["reason"] = "NO_COMPLETE_SYMBOL_SAMPLE"
        return result
    if check_only:
        result["status"] = "READY_TO_RESEARCH"
        return result
    engine = MultiStrategyBacktestEngine()
    if exit_reference is None:
        registry = ReadOnlyExitRegistry()
        result["exit_mapping_present"] = registry.load_mapping() is not None
    else:
        from app.simulation.research_trade import FrozenExitRegistry
        registry = FrozenExitRegistry(exit_reference["mapping"])
        result["exit_mapping_present"] = exit_reference["mapping"] is not None
        result["exit_mapping_hash"] = exit_reference["mapping_hash"]
    engine.production_exit = ProductionExitPolicyEngine(engine.base, registry)
    result["exit_policy_cache_token"] = registry.cache_token()
    by_strategy = defaultdict(list)
    paired_close_prices = {}
    evaluated = []
    split = common[warmup + days // 2 - 1]
    for item in selected:
        cfg = BacktestConfig(
            code=item["code"], market=item["market"],
            start_date=date.fromisoformat(start[:4] + "-" + start[4:6] + "-" + start[6:]).isoformat(),
            end_date=date.fromisoformat(final[:4] + "-" + final[4:6] + "-" + final[6:]).isoformat(),
            round_trip_cost_pct=cost, max_holding_days=max_hold,
        )
        snapshots = []
        for i in range(warmup, len(common)):
            snapshot = engine.base._signal_snapshot(
                stock_rows=item["stock"], index_rows=item["index"], index=i, config=cfg
            )
            if snapshot is not None:
                if (snapshot.get("audit_context") or {}).get("future_data_used"):
                    raise ValueError("FUTURE_FEATURE_USED")
                snapshots.append(snapshot)
        if len(snapshots) < 2:
            excluded.append({"market": item["market"], "code": item["code"],
                             "reason": "NO_SIGNAL_SNAPSHOTS"})
            continue
        evaluated.append({"market": item["market"], "code": item["code"],
                          "signal_snapshots": len(snapshots)})
        if diagnostics:
            paired_close_prices[(item["market"], item["code"])] = {
                dd: (float(stock["close"]), float(index["close"]))
                for dd, stock, index in zip(common, item["stock"], item["index"], strict=True)
            }
        for strategy in SUPPORTED_STRATEGIES:
            row = engine._run_strategy(
                strategy=strategy, snapshots=snapshots,
                stock_rows=item["stock"], config=cfg, include_trade_history=True,
            )
            if diagnostics:
                row = {**row, "research_symbol": item["code"]}
            by_strategy[strategy.value].append((item["market"], row))
    result["sample"]["evaluated"] = evaluated
    result["sample"]["markets_evaluated"] = sorted({x["market"] for x in evaluated})
    result["sample"]["both_markets_covered"] = {x["market"] for x in evaluated} == set(MARKETS)
    result["sample"]["exclusions"] = excluded[:20]
    if sample_seed is not None and len(evaluated) != len(selected):
        result["reason"] = "HASHED_COHORT_EVALUATION_INCOMPLETE"
        return result
    if not evaluated:
        result["reason"] = "NO_EVALUABLE_STOCK"
        return result
    output = []
    for strategy in SUPPORTED_STRATEGIES:
        records = by_strategy[strategy.value]
        trades = [(m, t) for m, row in records for t in row["trade_history"]]
        closed = [(m, t) for m, t in trades if t["exit_reason"] != "END_OF_DATA"]
        earlier = [t for _, t in closed if str(t["exit_date"]).replace("-", "") <= split]
        later = [t for _, t in closed if str(t["entry_date"]).replace("-", "") > split]
        output.append({
            "strategy": strategy.value,
            "status": (
                "NOT_EVALUABLE" if not closed
                else "INSUFFICIENT_TRADES" if len(closed) < 5
                else "DESCRIPTIVE_ONLY"
            ),
            "exit_policies_used": sorted({r["exit_policy"]["policy_id"] for _, r in records}),
            "configured_holding_policies": sorted({r["exit_policy"]["holding_policy"] for _, r in records}),
            "simulated_trades_over_configured_holding_days": sum(
                float(t["holding_days"]) > max_hold for _, t in trades
            ),
            "max_single_stock_consecutive_losses": max(
                (int(r["historical_metrics"]["max_consecutive_losses"])
                 for _, r in records), default=0,
            ),
            "signals": sum(int(r["signal_count"]) for _, r in records),
            "risk_blocked_signals": sum(int(r["risk_blocked_signals"]) for _, r in records),
            "simulated_trades": len(trades),
            "end_of_data_censored": len(trades) - len(closed),
            "closed_metrics": _summary([t for _, t in closed]),
            "by_market": {m: _summary([t for market_name, t in closed if market_name == m])
                          for m in MARKETS},
            "worst_single_stock_engine_mtm_mdd_pct": (
                min(float(r["historical_metrics"]["max_drawdown_pct"]) for _, r in records)
                if records else None
            ),
            "mdd_caution": "ENGINE_MTM_INCLUDES_OPEN_END_OF_DATA_NOT_PORTFOLIO_MDD",
            "temporal_split": {
                "split_date": split,
                "earlier_fully_closed": _summary(earlier),
                "later_entered": _summary(later),
                "cross_boundary_excluded": len(closed) - len(earlier) - len(later),
                "status": "DESCRIPTIVE_NOT_OOS",
            },
        })
        if diagnostics:
            output[-1]["loss_diagnostics"] = _loss_diagnostics(records)
            output[-1]["market_close_context"] = _market_close_context(records, paired_close_prices)
            output[-1]["flat_cash_trade_context"] = {
                "scope": "CLOSED_TRADE_NET_RETURN_VS_ZERO_NOT_PORTFOLIO_NO_TRADE",
                "reference_return_pct": 0.0,
                "mean_trade_difference_pp": output[-1]["closed_metrics"]["expectancy_pct"],
                "closed_trade_count": len(closed),
                "interest_and_capital_allocation_modeled": False,
            }
    result["status"] = "RESEARCH_DESCRIPTIVE_ONLY"
    result["reason"] = "PIT_AND_INDEPENDENT_OUT_OF_SAMPLE_UNVERIFIED"
    result["strategy_results"] = output
    result["limitations"] = [
        "EX_POST_COVERAGE_SURVIVORSHIP_SELECTION",
        "SOURCE_EOD_AVAILABILITY_NOT_HISTORICALLY_VERIFIED",
        "END_OF_DATA_EXCLUDED_FROM_CLOSED_TRADES",
        "WORST_SINGLE_STOCK_MDD_NOT_PORTFOLIO_DRAWDOWN",
        "TIME_SPLIT_IS_NOT_INDEPENDENT_OOS",
    ]
    return result


def study_bundle(conn, *, end: str, holding_periods: list[int], cost: float,
                 days: int = 120, warmup: int = 120, per_market: int = 5,
                 check_only: bool = False, market: str = "ALL",
                 ticker: str | None = None, runtime_dir: Path | None = None,
                 allow_unresolved_calendar: bool = False, sample_seed: int | None = None,
                 exclude_legacy_prefix: int = 0, diagnostics: bool = False) -> dict:
    """Run the existing ten-strategy engine on one stable local read snapshot.

    Holding limits are research scenarios, never SHORT/MEDIUM/LONG policy
    definitions. A sourced calendar failure is reported separately from the
    descriptive, biased sample; it cannot certify independent performance.
    """
    from app.simulation.research_manifest import KST
    from app.simulation.research_trade import read_exit_mapping
    from app.simulation.research_walk_forward import _calendar
    from app.jev.prospective_incremental_s22 import IncrementalObservationError
    end_date = date.fromisoformat(end)
    if end_date >= datetime.now(KST).date():
        raise ValueError("grouped study requires an already-ended KST date")
    if not 2 <= len(holding_periods) <= 5 or len(set(holding_periods)) != len(holding_periods) or any(
        type(n) is not int or not 1 <= n <= 120 for n in holding_periods
    ):
        raise ValueError("specify 2..5 distinct research holding limits in 1..120 trading days")
    if conn.in_transaction or conn.execute("PRAGMA query_only").fetchone()[0] != 1:
        raise ValueError("grouped study requires a read-only connection outside a transaction")
    periods = sorted(holding_periods)
    result = {
        "contract": "STOCKSCOPE_STRATEGY01_GROUPED_V1",
        "status": "DATA_INSUFFICIENT",
        "as_of": end_date.isoformat(),
        "research_holding_limits": periods,
        "horizon_intent_policy": "EVALUATION_PENDING",
        "same_local_read_snapshot": True,
        "allow_unresolved_calendar_for_descriptive_only": allow_unresolved_calendar,
        "calendar": None, "preflight": None, "scenario_reports": [],
        "comparisons": [],
        "horizon_policy_approved": False, "production_decision_approved": False,
        "network_requests": 0, "db_writes": 0, "policy_activation": False,
        "limitations": ["EX_POST_COVERAGE_BIASED", "PIT_VINTAGES_UNVERIFIED",
                        "CORPORATE_ACTION_AND_COST_UNVERIFIED",
                        "HOLDING_LIMIT_NOT_HORIZON_INTENT",
                        "TRAILING_EXIT_CAN_EXTEND_CONFIGURED_LIMIT",
                        "NOT_INDEPENDENT_OOS", "NOT_PORTFOLIO_RETURN"],
    }
    args = dict(end=end_date.strftime("%Y%m%d"), days=days, warmup=warmup,
                per_market=per_market, cost=cost, market=market, ticker=ticker,
                sample_seed=sample_seed, exclude_legacy_prefix=exclude_legacy_prefix,
                diagnostics=diagnostics)
    conn.execute("BEGIN")
    try:
        preflight = study(conn, **args, max_hold=periods[0], check_only=True)
        result["preflight"] = preflight
        # Missing all four markers is invisible to the older descriptive
        # study. Reuse the stricter P4 sourced-calendar contract; don't
        # convert a missing or 'empty' weekday into a confirmed holiday.
        if preflight.get("window"):
            start = datetime.strptime(preflight["window"]["warmup_start"], "%Y%m%d").date()
            try:
                cal = _calendar(conn, start, end_date)
                result["calendar"] = {k: v for k, v in cal.items() if k != "days"} | {
                    "common_session_count": len(cal["days"]),
                    "through_requested_date": end_date.isoformat(),
                }
            except (IncrementalObservationError, sqlite3.Error, ValueError) as exc:
                result["calendar"] = {"status": "UNAVAILABLE", "reason": type(exc).__name__}
        if preflight["status"] != "READY_TO_RESEARCH":
            result["reason"] = preflight["reason"]
            return result
        if market == "ALL" and {row["market"] for row in preflight["sample"]["selected"]} != set(MARKETS):
            result["reason"] = "BOTH_MARKETS_NOT_COVERED"
            return result
        calendar = result["calendar"] or {}
        if calendar.get("status") == "UNAVAILABLE":
            result["reason"] = "CALENDAR_SOURCE_UNAVAILABLE"
            return result
        if calendar.get("conflicts") or calendar.get("markets_aligned") is not True:
            result["reason"] = "CALENDAR_CONFLICT_OR_MARKET_MISALIGNMENT"
            return result
        if calendar.get("status") != "CONFIRMED" and not allow_unresolved_calendar:
            result["reason"] = "CALENDAR_UNRESOLVED"
            return result
        if check_only:
            result["status"] = "READY_FOR_DESCRIPTIVE_RESEARCH"
            return result
        # One copied exit mapping for every arm, not a live policy read for
        # every strategy or holding limit. Never initialize a production file.
        from app.simulation.research_manifest import ResearchError
        try:
            reference = read_exit_mapping(runtime_dir or ProductionExitPolicyRegistry().runtime_dir)
        except ResearchError as exc:
            result["reason"] = exc.code
            return result
        result["exit_mapping_hash"] = reference["mapping_hash"]
        result["exit_mapping_basis"] = reference["basis"]
        for period in periods:
            arm = study(conn, **args, max_hold=period, exit_reference=reference)
            if arm["status"] != "RESEARCH_DESCRIPTIVE_ONLY":
                result["reason"] = arm["reason"]
                result["scenario_reports"].append(arm)
                return result
            if market == "ALL" and not arm["sample"]["both_markets_covered"]:
                result["reason"] = "BOTH_MARKETS_NOT_EVALUATED"
                return result
            if arm["sample"]["selected"] != preflight["sample"]["selected"]:
                result["reason"] = "RESEARCH_ARMS_NOT_COMPARABLE"
                return result
            if result["scenario_reports"]:
                first = result["scenario_reports"][0]
                if (arm["sample"]["selected"] != first["sample"]["selected"]
                        or arm["sample"]["evaluated"] != first["sample"]["evaluated"]
                        or arm["window"] != first["window"]
                        or arm["exit_mapping_hash"] != first["exit_mapping_hash"]):
                    result["reason"] = "RESEARCH_ARMS_NOT_COMPARABLE"
                    return result
            result["scenario_reports"].append(arm)
        # No ranking or recommendation: compare like-named strategies with
        # each arm's closed/censored counts and its own cost-adjusted metrics.
        for strategy in SUPPORTED_STRATEGIES:
            comparison = {"strategy": strategy.value, "scenarios": []}
            for period, arm in zip(periods, result["scenario_reports"]):
                row = next(r for r in arm["strategy_results"] if r["strategy"] == strategy.value)
                comparison["scenarios"].append({
                    "configured_holding_days": period, "status": row["status"],
                    "signals": row["signals"], "risk_blocked_signals": row["risk_blocked_signals"],
                    "end_of_data_censored": row["end_of_data_censored"],
                    "closed_metrics": row["closed_metrics"],
                    "configured_holding_policies": row["configured_holding_policies"],
                    "simulated_trades_over_configured_holding_days": row["simulated_trades_over_configured_holding_days"],
                    "worst_single_stock_engine_mtm_mdd_pct": row["worst_single_stock_engine_mtm_mdd_pct"],
                })
            result["comparisons"].append(comparison)
        result["status"] = "GROUPED_DESCRIPTIVE_ONLY"
        result["reason"] = "VERIFIED_EFFECT_AND_HORIZON_POLICY_UNAPPROVED"
        return result
    finally:
        conn.rollback()


def summary_view(report: dict) -> dict:
    """Omit duplicated detailed arm reports from the optional console view.

    Keep preflight, cohort identity, calendar, comparisons, failure reasons,
    prospective inventory and the market/time partitions needed for review.
    """
    compact = dict(report)
    compact["output_view"] = "SUMMARY_V1"
    if "scenario_reports" in report:
        compact["scenario_reports"] = [
            {k: arm[k] for k in ("status", "reason", "sample", "window") if k in arm}
            | {"configured_holding_days": arm.get("assumptions", {}).get("max_holding_days_research_only"),
               "partitions": [
                   {"strategy": row["strategy"], "by_market": row["by_market"],
                    "temporal_split": row["temporal_split"]}
                   for row in arm.get("strategy_results", [])
               ]}
            for arm in report["scenario_reports"]
        ]
    return compact


def write_json_report(path: Path, report: dict) -> None:
    """Explicit, exclusive creation of a UTF-8 research report, never a DB."""
    if path.suffix.lower() != ".json":
        raise ValueError("output must be a new .json file")
    payload = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    with path.open("x", encoding="utf-8", newline="\n") as out:
        out.write(payload + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Offline read-only STRATEGY-01 existing ten strategies")
    parser.add_argument("--end", help="YYYY-MM-DD (required for grouped research; legacy default 2026-10-30)")
    parser.add_argument("--days", type=int, default=40)
    parser.add_argument("--warmup", type=int, default=120)
    parser.add_argument("--per-market", type=int, default=2)
    parser.add_argument("--market", choices=("ALL", *MARKETS), default="ALL")
    parser.add_argument("--ticker", default=None)
    parser.add_argument("--cost-pct", type=float)
    parser.add_argument("--market-db", type=Path, default=None)
    parser.add_argument("--simulation-db", type=Path, default=None,
                        help="optional independent read-only Prospective inventory (grouped mode)")
    parser.add_argument("--include-prospective", action="store_true",
                        help="include existing default local Simulation DB inventory (grouped mode)")
    parser.add_argument("--allow-unresolved-calendar", action="store_true",
                        help="descriptive-only exploration of aligned, non-conflicting but unverified weekdays")
    parser.add_argument("--holding-periods", type=int, nargs="+",
                        help="2..5 explicit research holding limits, not approved investment horizons")
    parser.add_argument("--exit-runtime-dir", type=Path, default=None)
    parser.add_argument("--max-holding-days", type=int, default=20)
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--sample-seed", type=int,
                        help="fixed hash order of the full complete-coverage pool (grouped mode)")
    parser.add_argument("--exclude-legacy-prefix", type=int, default=0,
                        help="exclude the first N valid legacy selections per market (requires sample-seed)")
    parser.add_argument("--summary-only", action="store_true",
                        help="compact grouped JSON without duplicated detailed arm reports")
    parser.add_argument("--diagnostics", action="store_true",
                        help="include loss attribution and closed-trade diagnostics (full grouped JSON)")
    parser.add_argument("--output", type=Path,
                        help="write a new UTF-8 .json report without overwriting an existing file")
    args = parser.parse_args()
    try:
        if args.diagnostics and (args.summary_only or args.check_only):
            raise ValueError("diagnostics requires a full grouped evaluation")
        if args.holding_periods and (args.end is None or args.cost_pct is None):
            raise ValueError("grouped research requires explicit --end and --cost-pct")
        if not args.holding_periods and (args.simulation_db is not None or args.exit_runtime_dir is not None
                                        or args.include_prospective or args.allow_unresolved_calendar
                                        or args.sample_seed is not None or args.exclude_legacy_prefix
                                        or args.summary_only or args.diagnostics):
            raise ValueError("grouped-only arguments require --holding-periods")
        cutoff = args.end or "2026-10-30"
        date.fromisoformat(cutoff)
        source = args.market_db or market_db_path()
        with closing(open_readonly(source)) as conn:
            if args.holding_periods:
                report = study_bundle(conn, end=cutoff, holding_periods=args.holding_periods,
                                      days=args.days, warmup=args.warmup, per_market=args.per_market,
                                      cost=args.cost_pct, check_only=args.check_only,
                                      market=args.market, ticker=args.ticker,
                                      runtime_dir=args.exit_runtime_dir,
                                      allow_unresolved_calendar=args.allow_unresolved_calendar,
                                      sample_seed=args.sample_seed,
                                      exclude_legacy_prefix=args.exclude_legacy_prefix,
                                      diagnostics=args.diagnostics)
            else:
                report = study(conn, end=cutoff.replace("-", ""), days=args.days,
                               warmup=args.warmup, per_market=args.per_market,
                               cost=args.cost_pct if args.cost_pct is not None else 0.3,
                               max_hold=args.max_holding_days,
                               check_only=args.check_only, market=args.market, ticker=args.ticker)
        if args.holding_periods and (args.simulation_db is not None or args.include_prospective):
            from tools.data.p0_05_prospective_readonly_audit import inspect
            report["prospective_inventory"] = inspect(args.simulation_db or simulation_db_path(),
                                                       source, as_of=date.fromisoformat(cutoff))
            report["prospective_inventory_scope"] = "SEPARATE_READ_ONLY_INVENTORY_NOT_ATOMIC_WITH_RESEARCH"
    except (ValueError, FileNotFoundError, sqlite3.Error) as exc:
        print(json.dumps({"contract": CONTRACT, "status": "UNAVAILABLE",
                          "reason": type(exc).__name__,
                          "detail": str(exc) if isinstance(exc, ValueError) else None,
                          "network_requests": 0, "db_writes": 0}, ensure_ascii=False, indent=2))
        return 2
    view = summary_view(report) if args.summary_only else report
    if args.output:
        try:
            write_json_report(args.output, view)
        except (OSError, ValueError) as exc:
            print(json.dumps({"status": "REPORT_OUTPUT_FAILED", "reason": type(exc).__name__,
                              "research_status": report["status"]}, ensure_ascii=False))
            return 2
        print(json.dumps({"status": report["status"], "report_saved": True,
                          "output": str(args.output), "db_writes": report["db_writes"]},
                         ensure_ascii=False))
    else:
        print(json.dumps(view, ensure_ascii=False, indent=None if args.summary_only else 2,
                         separators=(",", ":") if args.summary_only else None))
    return 0 if report["status"] in {"READY_TO_RESEARCH", "RESEARCH_DESCRIPTIVE_ONLY",
                                    "READY_FOR_DESCRIPTIVE_RESEARCH", "GROUPED_DESCRIPTIVE_ONLY"} else 2


if __name__ == "__main__":
    raise SystemExit(main())
