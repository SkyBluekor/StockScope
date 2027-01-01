"""User-invoked S22 incremental 5/10/20 EOD observation revisions.

Usage (project root):
    .venv/Scripts/python -B tools/data/prospective_incremental_s22.py plan
    .venv/Scripts/python -B tools/data/prospective_incremental_s22.py apply --acknowledge-simulation-writes

No KRX network, Scanner, trading, JEV provider or scheduled jobs.
"""
from __future__ import annotations

import argparse
from datetime import date
import json
import sqlite3
from pathlib import Path
import sys
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
for path in (ROOT, BACKEND):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from app.jev.prospective_incremental_s22 import (
    IncrementalObservationError, apply_batch, evaluate_batch, _result,
)
from tools.data.common import market_db_path, simulation_db_path
from app.prospective.comparison_observation import refresh_comparison_batch


def refresh_observation_pages(sim: Path, market: Path, *,
                              as_of: str | None = None, today: date | None = None,
                              after: str | None = None, limit_captures: int = 40,
                              max_pages: int = 10, apply: bool = False) -> dict:
    """Advance existing S22 and comparison records without rescanning.

    Same capture cursor for both evaluators. A bounded pass returns a cursor
    if more pages remain; it does not claim a full history refresh.
    """
    if not 1 <= max_pages <= 20:
        raise IncrementalObservationError("PAGE_LIMIT_INVALID")
    counters: dict[str, int] = {}
    comparison_counts: dict[str, int] = {}
    s22_writes = comparison_writes = pages = 0
    cursor = after
    while pages < max_pages:
        kw = dict(as_of=as_of, after=cursor, limit_captures=limit_captures, today=today)
        try:
            base = (apply_batch if apply else evaluate_batch)(sim, market, **kw)
        except (IncrementalObservationError, sqlite3.Error, ValueError, OSError, KeyError):
            return {
                "status": "S22_PAGE_UNAVAILABLE", "pages": pages,
                "next_cursor": cursor, "s22_writes": s22_writes,
                "comparison_writes": comparison_writes, "counts": counters,
                "comparison_counts": comparison_counts,
            }
        s22_writes += base.get("simulation_db_writes",0)
        for k,v in base.get("counts",{}).items():
            counters[k] = counters.get(k,0)+v
        comparison = refresh_comparison_batch(sim, market, **kw, apply=apply)
        comparison_writes += comparison.get("simulation_db_writes",0)
        statuses = comparison.get("counts",{})
        for k,v in statuses.items():
            comparison_counts[k] = comparison_counts.get(k,0)+v
        bad = (comparison["status"] != "COMPLETE_PAGE"
               or any(k not in {"AVAILABLE","NOT_RECORDED","WRITE_SAVED","WRITE_UNCHANGED",
                               "WRITE_NO_MATURE_OBSERVATIONS"} for k in statuses)
               or comparison.get("next_cursor") != base.get("next_cursor"))
        if bad:
            return {
                "status": "COMPARISON_PAGE_INCOMPLETE", "pages": pages,
                "next_cursor": cursor, "s22_writes": s22_writes,
                "comparison_writes": comparison_writes, "counts": counters,
                "comparison_counts": comparison_counts, "comparison_status": comparison["status"],
            }
        pages += 1
        cursor = base.get("next_cursor")
        if cursor is None:
            break
    return {
        "status": "MORE_PAGES" if cursor else "COMPLETE",
        "pages": pages, "next_cursor": cursor,
        "s22_writes": s22_writes, "comparison_writes": comparison_writes,
        "counts": counters, "comparison_counts": comparison_counts,
        "scanner_runs": 0, "new_captures": 0, "external_provider_calls": 0,
    }


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="S22 incremental read-only plan / explicit write of matured EOD evidence"
    )
    p.add_argument("mode", choices=("plan", "apply"))
    p.add_argument("--simulation-db", type=Path, default=None)
    p.add_argument("--market-db", type=Path, default=None)
    p.add_argument("--as-of", default=None)
    p.add_argument("--after", default=None, help="next_cursor emitted by previous page")
    p.add_argument("--limit-captures", type=int, default=20)
    p.add_argument("--acknowledge-simulation-writes", action="store_true")
    p.add_argument("--details-limit", type=int, default=12)
    p.add_argument("--all-pages", action="store_true", help="Bounded multi-page refresh of both observation sources")
    p.add_argument("--max-pages", type=int, default=10)
    return p


def execute(args: argparse.Namespace) -> dict[str, Any]:
    if not 0 <= args.details_limit <= 50:
        raise IncrementalObservationError("DETAIL_LIMIT_INVALID")
    sim = args.simulation_db or simulation_db_path()
    market = args.market_db or market_db_path()
    kw = {
        "as_of": args.as_of, "after": args.after,
        "limit_captures": args.limit_captures,
    }
    if args.all_pages:
        if args.mode == "apply" and not args.acknowledge_simulation_writes:
            raise IncrementalObservationError("EXPLICIT_SIMULATION_WRITE_ACK_REQUIRED")
        return refresh_observation_pages(sim, market, **kw, max_pages=args.max_pages,
                                         apply=args.mode == "apply")
    if args.mode == "plan":
        result = evaluate_batch(sim, market, **kw)
    else:
        if not args.acknowledge_simulation_writes:
            raise IncrementalObservationError("EXPLICIT_SIMULATION_WRITE_ACK_REQUIRED")
        result = apply_batch(sim, market, **kw)
    result["comparison_observations"] = refresh_comparison_batch(
        sim, market, as_of=args.as_of, after=args.after,
        limit_captures=args.limit_captures, apply=args.mode == "apply",
    )
    # Cap the visible JSON without limiting the complete source denominator
    # or changing the internally executed batch.
    rows = result.pop("observed_or_cached", [])
    result["observation_items"] = len(rows)
    result["observation_examples"] = rows[:args.details_limit]
    result["observation_examples_truncated"] = len(rows) > args.details_limit
    return result


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        answer = execute(args)
    except (IncrementalObservationError, sqlite3.Error, ValueError, OSError, json.JSONDecodeError) as exc:
        answer = _result(
            "BLOCKED", reason=str(exc), simulation_db_writes=0, market_db_writes=0,
        )
    print(json.dumps(answer, ensure_ascii=False, indent=2, allow_nan=False))
    return 0 if answer["status"] in (
        "PLAN_ONLY", "NO_NEW_MATURE_OBSERVATIONS", "SAVED_INCREMENTAL_OBSERVATIONS",
        "COMPLETE", "MORE_PAGES"
    ) else 2


if __name__ == "__main__":
    raise SystemExit(main())
