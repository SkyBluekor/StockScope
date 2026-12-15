"""Read-only, per-capture hypothetical trade results, not a shared-capital portfolio."""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
import sqlite3
from typing import Any

from app.prospective.capture_observation_journal import (
    KST, MAX_SAMPLES_PER_CAPTURE, _base, _conn,
)
from app.jev.decision_reviewer_offline import DecisionReviewContractError
from app.jev.scanner_integrity_s7_1 import assess_frozen_candidate
from app.jev.scanner_shadow_s7 import load_frozen_candidates
from app.prospective.evaluation import ProspectiveEvaluator, ProspectiveEvaluationError
from app.prospective.capture_market_batch import CaptureMarketBatch


def _number(value: Any) -> Decimal | None:
    try:
        n = Decimal(str(value))
        return n if n.is_finite() else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def _won(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _date(value: Any) -> date:
    raw = str(value)
    return date.fromisoformat(raw if len(raw) != 8 else f"{raw[:4]}-{raw[4:6]}-{raw[6:]}")


def _release_timing(completed_at: Any, entry_date: Any) -> str:
    try:
        stamp = datetime.fromisoformat(str(completed_at))
        if stamp.tzinfo is None:
            return "UNVERIFIED"
        entry_open = datetime.combine(_date(entry_date), time(9), tzinfo=KST)
        return "AFTER_ASSUMED_ENTRY" if stamp >= entry_open else "BEFORE_ASSUMED_ENTRY"
    except (TypeError, ValueError):
        return "UNVERIFIED"


def _amounts(execution: dict[str, Any], budget: int) -> dict[str, Any]:
    state = execution.get("execution_status", "NOT_EVALUATED")
    # End of input is not a sale, even when trailing protection extends the horizon.
    ended_by_data = state == "CLOSED" and execution.get("exit_reason") == "END_OF_DATA"
    if ended_by_data:
        state = "CENSORED"
    if state not in {"CLOSED", "CENSORED"}:
        return {"status": state, "reason": execution.get("execution_reason")}
    price = _number(execution.get("entry_price"))
    if price is None or price <= 0:
        return {"status": "NOT_EVALUATED", "reason": "INVALID_ENTRY_PRICE"}
    shares = int(Decimal(budget) // price)
    if shares == 0:
        return {"status": "NOT_EXECUTED", "reason": "BUDGET_BELOW_ONE_SHARE",
                "entry_price": float(price), "shares": 0}
    principal = price * shares
    gross = _number(execution.get("gross_return_pct" if state == "CLOSED" or ended_by_data else "mark_gross_return_pct"))
    net = _number(execution.get("net_return_pct" if state == "CLOSED" or ended_by_data else "mark_net_return_pct"))
    if gross is None or net is None or execution.get("cost_assumption_status") != "APPLIED":
        return {"status": "NOT_EVALUATED", "reason": "RETURN_OR_COST_UNVERIFIED"}
    gross_won = _won(principal * gross / 100)
    net_won = _won(principal * net / 100)
    return {
        "status": state, "reason": "MARKET_DATA_CUTOFF" if ended_by_data else execution.get("execution_reason"),
        "shares": shares, "entry_price": float(price), "principal_won": _won(principal),
        "unused_purchase_budget_won": _won(Decimal(budget) - principal),
        "entry_date": execution.get("entry_date"), "holding_days": execution.get("holding_days"),
        "exit_date": execution.get("exit_date") if state == "CLOSED" else None,
        "exit_price": execution.get("exit_price") if state == "CLOSED" else None,
        "exit_reason": execution.get("exit_reason") if state == "CLOSED" else None,
        "stop_price": execution.get("stop_price"), "target1_price": execution.get("target1_price"),
        "target2_price": execution.get("target2_price"),
        "policy_id": (execution.get("policy") or {}).get("policy_id"),
        "gross_return_pct": float(gross), "net_return_pct": float(net),
        "gross_pnl_won": gross_won, "net_pnl_won": net_won,
        "modeled_cost_won": gross_won - net_won,
    }


def _summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    entries = [r for r in rows if r["action"] == "ENTRY_CANDIDATE"]
    closed = [r for r in entries if r["status"] == "CLOSED"]
    opened = [r for r in entries if r["status"] == "CENSORED"]
    def sum_or_none(items, key):
        return sum(r[key] for r in items) if items else None
    principal = sum_or_none(closed, "principal_won")
    net = sum_or_none(closed, "net_pnl_won")
    return {
        "candidate_count": len(rows), "entry_candidate_count": len(entries),
        "non_entry_count": len(rows) - len(entries), "closed_count": len(closed),
        "open_count": len(opened), "unexecuted_count": sum(r["status"] == "NOT_EXECUTED" for r in entries),
        "unverified_count": len(entries) - len(closed) - len(opened) - sum(r["status"] == "NOT_EXECUTED" for r in entries),
        "closed_principal_won": principal, "realized_net_pnl_won": net,
        "realized_net_return_pct": round(100 * net / principal, 4) if principal else None,
        "open_principal_won": sum_or_none(opened, "principal_won"),
        "open_mark_net_pnl_won": sum_or_none(opened, "net_pnl_won"),
        "wins": sum(r["net_pnl_won"] > 0 for r in closed),
        "losses": sum(r["net_pnl_won"] < 0 for r in closed),
        "flat": sum(r["net_pnl_won"] == 0 for r in closed),
        "closed_win_rate_pct": round(100 * sum(r["net_pnl_won"] > 0 for r in closed) / len(closed), 2) if closed else None,
        "after_assumed_entry_count": sum(r.get("release_timing") == "AFTER_ASSUMED_ENTRY" for r in closed + opened),
        "unverified_release_count": sum(r.get("release_timing") == "UNVERIFIED" for r in closed + opened),
        "exit_reasons": dict(Counter(r["exit_reason"] or "UNKNOWN" for r in closed)),
    }


def review_capture(simulation_db: Path, market_db: Path, *, capture_id: str,
                   purchase_budget_won: int = 1_000_000, holding_days: int = 20,
                   round_trip_cost_pct: float = 0.3, as_of: date | None = None) -> dict[str, Any]:
    base = {"contract": "STOCKSCOPE_CAPTURE_PAPER_REVIEW_V1", "rows": []}
    cost = _number(round_trip_cost_pct)
    today = datetime.now(KST).date()
    if (not isinstance(capture_id, str) or not 1 <= len(capture_id) <= 128
            or type(purchase_budget_won) is not int or not 1 <= purchase_budget_won <= 100_000_000
            or type(holding_days) is not int or holding_days not in {5, 10, 20}
            or cost is None or not 0 <= cost <= 5
            or (as_of is not None and (type(as_of) is not date or as_of > today))):
        return _base("INVALID_QUERY", **base)
    cutoff = min(as_of or today, today - timedelta(days=1))
    if not Path(market_db).is_file():
        return _base("MARKET_STORE_MISSING", **base)
    try:
        with closing(_conn(simulation_db)) as conn:
            found = conn.execute(
                "SELECT id,status,actual_data_date,completed_at,market_scope,returned_candidate_count "
                "FROM prospective_capture_run WHERE id=?", (capture_id,),
            ).fetchone()
            if found is None or found["status"] != "COMPLETE":
                return _base("CAPTURE_NOT_COMPLETE", **base)
            capture = dict(found)
            count = capture["returned_candidate_count"]
            actual = conn.execute("SELECT COUNT(*) FROM prospective_recommendation_sample WHERE capture_run_id=?",
                                  (capture_id,)).fetchone()[0]
            if type(count) is not int or not 0 <= count <= MAX_SAMPLES_PER_CAPTURE or count != actual:
                return _base("SAMPLE_COUNT_MISMATCH", **base)
        frozen = load_frozen_candidates(simulation_db, capture_id=capture_id, limit=MAX_SAMPLES_PER_CAPTURE)
        if len(frozen) != count or len({s["sample_index"] for _, s in frozen}) != count:
            return _base("CAPTURE_CHANGED_DURING_READ", **base)
        evaluator = ProspectiveEvaluator(market_db)
        rows = []
        # Pin one read-only market snapshot for the entire capture.
        # Cache only shared calendar/index queries; retain each stock's replay.
        with closing(evaluator.market.connect()) as market_conn:
            market_conn.execute("BEGIN")
            evaluator.market = CaptureMarketBatch(market_db, market_conn)
            for source, sample in frozen:
                identity = {k: sample.get(k) for k in
                            ("sample_index", "market", "ticker", "name", "strategy", "action", "rank", "signal_date")}
                category = assess_frozen_candidate(source, sample)["category"]
                row = {**identity, "integrity_category": category,
                       "snapshot_hash": sample.get("snapshot_hash"),
                       "source_scanner_version": source.get("scanner_version"),
                       "source_input_fingerprint": source.get("input_fingerprint")}
                if sample.get("action") != "ENTRY_CANDIDATE":
                    row.update(status="NOT_EXECUTED", reason="SCANNER_NOT_ENTRY_CANDIDATE")
                elif category not in {"LOCAL_VALIDATED", "LEGACY_LIMITED"}:
                    row.update(status="NOT_EVALUATED", reason="INTEGRITY_NOT_VERIFIED")
                else:
                    try:
                        result = evaluator.evaluate_sample(sample=sample, spec={
                            "observation_windows": [holding_days], "max_holding_days": holding_days,
                            "execution_mode": "PRODUCTION_POLICY", "require_complete_market_eod": True,
                            "as_of_date": cutoff.isoformat(), "round_trip_cost_pct": float(cost),
                            "reuse_mature_paper_execution": True,
                        })
                        plan = result.get("strategy_plan") or {}
                        available = result.get("available_trading_days", 0)
                        row.update(available_trading_days=available, evaluated_through=result.get("evaluated_through"),
                                   signal_close=plan.get("signal_close"),
                                   signal_reference_stop=plan.get("stop_price"),
                                   signal_reference_target1=plan.get("target1_price"),
                                   signal_reference_target2=plan.get("target2_price"))
                        if not available:
                            row.update(status="NOT_EVALUATED", reason="AWAITING_CONFIRMED_DATA")
                        elif plan.get("valid_ohlc_days") != available:
                            row.update(status="NOT_EVALUATED", reason="INCOMPLETE_OHLC")
                        else:
                            row.update(_amounts(result.get("virtual_execution") or {}, purchase_budget_won))
                            if row["status"] in {"CLOSED", "CENSORED"}:
                                row["release_timing"] = _release_timing(capture["completed_at"], row.get("entry_date"))
                    except (ProspectiveEvaluationError, sqlite3.Error, OSError, ValueError, TypeError, KeyError, OverflowError):
                        row.update(status="NOT_EVALUATED", reason="MARKET_OR_EXECUTION_EVIDENCE_UNAVAILABLE")
                rows.append(row)
        by_strategy = []
        for strategy in sorted({str(r["strategy"] or "UNKNOWN") for r in rows}):
            group = [r for r in rows if str(r["strategy"] or "UNKNOWN") == strategy]
            by_strategy.append({"strategy": strategy, **_summary(group)})
        return _base("READY", contract=base["contract"], capture=capture, rows=rows,
                     assumptions={"purchase_budget_won": purchase_budget_won, "max_holding_days": holding_days,
                                  "round_trip_cost_pct": float(cost), "as_of_upper_bound": cutoff.isoformat(),
                                  "entry_basis": "NEXT_TRADING_DAY_OPEN", "independent_candidate_budgets": True},
                     summary=_summary(rows), by_strategy=by_strategy,
                     performance_conclusion_allowed=False, portfolio_simulated=False)
    except (DecisionReviewContractError, ProspectiveEvaluationError, sqlite3.Error, OSError, ValueError, KeyError, TypeError):
        return _base("SOURCE_INTEGRITY_OR_SCHEMA_UNAVAILABLE", **base)



def review_capture_series(simulation_db: Path, market_db: Path, *,
                          purchase_budget_won: int = 1_000_000, holding_days: int = 20,
                          round_trip_cost_pct: float = 0.3, window_days: int = 30,
                          limit: int = 10, offset: int = 0,
                          reference_date: date | None = None,
                          fixed_start: date | None = None) -> dict[str, Any]:
    """Bounded multi-capture replay, with independent signals and explicit coverage.

    Each request is a fresh read-only replay. No shared capital, duplicate-entry
    suppression, persistence, policy change, or real execution is implied.
    """
    base = {"contract": "STOCKSCOPE_CAPTURE_PAPER_SERIES_V1", "rows": [], "captures": [],
            "portfolio_simulated": False, "performance_conclusion_allowed": False}
    today = datetime.now(KST).date()
    cost = _number(round_trip_cost_pct)
    if (type(limit) is not int or not 1 <= limit <= 10
            or type(offset) is not int or not 0 <= offset <= 100000
            or type(window_days) is not int or window_days not in {0, 7, 30, 90, 180, 365}
            or type(purchase_budget_won) is not int or not 1 <= purchase_budget_won <= 100_000_000
            or type(holding_days) is not int or holding_days not in {5, 10, 20}
            or cost is None or not 0 <= cost <= 5
            or (reference_date is not None and (type(reference_date) is not date or reference_date > today))):
        return _base("INVALID_QUERY", **base)
    reference = reference_date or today
    cutoff = min(reference, today - timedelta(days=1))
    if fixed_start is not None and (type(fixed_start) is not date or not 0 <= (reference-fixed_start).days < 365):
        return _base("INVALID_QUERY", **base)
    lower = fixed_start if fixed_start is not None else reference - timedelta(days=window_days - 1) if window_days else None
    if not Path(market_db).is_file():
        return _base("MARKET_STORE_MISSING", **base)
    try:
        with closing(_conn(simulation_db)) as conn:
            conn.execute("BEGIN")
            # Accept both stored ISO and compact market dates. Invalid dates are
            # counted separately, never silently interpreted as a trading day.
            source = "FROM prospective_capture_run WHERE status='COMPLETE'"
            normalized = "replace(actual_data_date,'-','')"
            valid = f"length({normalized})=8 AND {normalized} NOT GLOB '*[^0-9]*'"
            invalid = conn.execute(f"SELECT COUNT(*) {source} AND NOT COALESCE(({valid}),0)").fetchone()[0]
            where = source + f" AND {valid} AND {normalized}<=?"
            params = [reference.strftime("%Y%m%d")]
            if lower:
                where += f" AND {normalized}>=?"
                params.append(lower.strftime("%Y%m%d"))
            total = conn.execute("SELECT COUNT(*) " + where, params).fetchone()[0]
            selected = conn.execute(
                "SELECT id,actual_data_date,completed_at,market_scope,returned_candidate_count "
                + where + f" ORDER BY {normalized} DESC,created_at DESC,id DESC LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
        rows: list[dict[str, Any]] = []
        captures: list[dict[str, Any]] = []
        for raw in selected:
            capture = dict(raw)
            result = review_capture(simulation_db, market_db, capture_id=capture["id"],
                                    purchase_budget_won=purchase_budget_won,
                                    holding_days=holding_days, round_trip_cost_pct=float(cost), as_of=cutoff)
            status = result["status"]
            candidates = result.get("rows", [])
            identity = result.get("capture") or {}
            if status == "READY":
                if (identity.get("id") != capture["id"] or identity.get("actual_data_date") != capture["actual_data_date"]
                        or identity.get("completed_at") != capture["completed_at"]
                        or identity.get("market_scope") != capture["market_scope"]
                        or len(candidates) != capture["returned_candidate_count"]
                        or len({r["sample_index"] for r in candidates}) != len(candidates)):
                    status = "CAPTURE_CHANGED_DURING_READ"
                else:
                    for row in candidates:
                        timing = row.get("release_timing")
                        rows.append({**row, "capture_id": capture["id"],
                                     "capture_date": capture["actual_data_date"],
                                     "capture_scope": capture["market_scope"],
                                     "timing_eligible": row["status"] in {"CLOSED", "CENSORED"}
                                     and timing == "BEFORE_ASSUMED_ENTRY"})
            captures.append({**capture, "status": status,
                             "checked_candidate_count": len(candidates) if status == "READY" else None})
        eligible = [r for r in rows if r["timing_eligible"]]
        grouped = []
        for strategy in sorted({str(r.get("strategy") or "UNKNOWN") for r in rows}):
            group = [r for r in rows if str(r.get("strategy") or "UNKNOWN") == strategy]
            grouped.append({"strategy": strategy, **_summary(group),
                            "timing_eligible_summary": _summary([r for r in group if r["timing_eligible"]])})
        counts = Counter((r.get("market"), r.get("ticker")) for r in rows if r["action"] == "ENTRY_CANDIDATE")
        return _base("READY", **{**base, "rows": rows, "captures": captures},
                     assumptions={"purchase_budget_won": purchase_budget_won,
                                  "max_holding_days": holding_days, "round_trip_cost_pct": float(cost),
                                  "as_of_upper_bound": cutoff.isoformat(), "reference_date": reference.isoformat(),
                                  "window_days": window_days, "window_start": lower.isoformat() if lower else None,
                                  "independent_candidate_budgets": True, "entry_basis": "NEXT_TRADING_DAY_OPEN"},
                     coverage={"capture_total": total, "page_offset": offset, "page_limit": limit,
                               "page_capture_count": len(captures),
                               "ready_capture_count": sum(c["status"] == "READY" for c in captures),
                               "failed_capture_count": sum(c["status"] != "READY" for c in captures),
                               "invalid_capture_date_count": invalid,
                               "next_offset": offset + len(captures) if offset + len(captures) < total else None},
                     summary=_summary(rows), timing_eligible_summary=_summary(eligible),
                     repeated_entry_signal_count=sum(n - 1 for n in counts.values() if n > 1),
                     by_strategy=grouped)
    except (DecisionReviewContractError, sqlite3.Error, OSError, ValueError, KeyError, TypeError, OverflowError):
        return _base("SOURCE_INTEGRITY_OR_SCHEMA_UNAVAILABLE", **base)
