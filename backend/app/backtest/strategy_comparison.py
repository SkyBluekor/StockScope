"""Chronological, cost-aware alternative strategy research (never trade approval).

All arms use the existing simulator and the same stock/index history. Choosing
an arm on the earlier interval is separate from observing the later interval.
The universe and current eligibility are selected as of the scan date, so this
is retrospective research, NOT an unbiased prospective out-of-sample trial.
"""
from __future__ import annotations

import math
from datetime import date
from statistics import mean, median
from typing import Any

from app.backtest.quant_shadow import COSTS, _day

VERSION = "STRATEGY_ALTERNATIVES_V1"
MAX_ALTERNATIVES = 2
MIN_TRAIN = 10
MIN_CHECK = 5
STRESS_COST = .6  # percentage points, fixed before looking at results


def research_choices(primary: str, choices: list[str]) -> list[str]:
    return list(dict.fromkeys(name for name in choices if name and name != primary))


def _partition(trades: list[dict[str, Any]], start: date, split: date, end: date):
    train, check = [], []
    counts = {"invalid": 0, "immature": 0, "boundary": 0, "overlap": 0}
    valid = []
    for trade in trades:
        signal, entry, exit_ = (_day(trade.get(key)) for key in ("signal_date", "entry_date", "exit_date"))
        if not signal or not entry or not exit_ or not start <= signal < entry <= exit_:
            counts["invalid"] += 1
            continue
        if exit_ > end or trade.get("exit_reason") == "END_OF_DATA":
            counts["immature"] += 1
            continue
        try:
            gross = float(trade["gross_return_pct"])
            holding = int(trade["holding_days"])
        except (ValueError, TypeError, KeyError, OverflowError):
            counts["invalid"] += 1
            continue
        if not math.isfinite(gross) or holding < 1:
            counts["invalid"] += 1
            continue
        valid.append((signal, entry, exit_, gross, holding))
    occupied_until = None
    for signal, entry, exit_, gross, holding in sorted(valid):
        if occupied_until is not None and signal <= occupied_until:
            counts["overlap"] += 1
            continue
        occupied_until = exit_
        if exit_ < split:
            train.append((gross, holding))
        elif signal >= split:
            check.append((gross, holding))
        else:
            counts["boundary"] += 1
    return train, check, counts


def _period(rows, minimum, clean):
    gross = [r[0] for r in rows]
    n = len(gross)
    cases = []
    for cost in COSTS:
        net = [r - cost for r in gross]
        tail = sorted(net)[:max(1, math.ceil(n * .05))]
        cases.append({
            "cost_pct": cost,
            "mean_net_pct": round(mean(net), 6) if n else None,
            "without_best_pct": round((sum(net)-max(net))/(n-1), 6) if n > 1 else None,
            "tail_mean_pct": round(mean(tail), 6) if n else None,
            "win_rate_pct": round(100*sum(r > 0 for r in net)/n, 4) if n else None,
        })
    return {
        "sample_count": n, "minimum_sample": minimum,
        "usable": n >= minimum and clean,
        "median_holding_days": median(r[1] for r in rows) if n else None,
        "cost_cases": cases,
    }


def _stress(period):
    return next(case for case in period["cost_cases"] if case["cost_pct"] == STRESS_COST)


def _robust_positive(period):
    return period["usable"] and _stress(period)["without_best_pct"] > 0


def compare_strategies(*, primary: str, trades_by_strategy: dict[str, list[dict[str, Any]]],
                       requested: list[str], start: date, end: date, policy_token: str = "") -> dict[str, Any]:
    try:
        split = end.replace(year=end.year - 1)
    except ValueError:
        split = end.replace(year=end.year - 1, day=28)
    arms = []
    for name, trades in trades_by_strategy.items():
        train, check, counts = _partition(trades, start, split, end)
        clean = not (counts["invalid"] or counts["overlap"])
        arms.append({
            "strategy": name,
            "train": _period(train, MIN_TRAIN, clean),
            "check": _period(check, MIN_CHECK, clean),
            "excluded": counts,
        })
    baseline = next(arm for arm in arms if arm["strategy"] == primary)
    alternatives = [a for a in arms if a["strategy"] != primary]
    # Choose using only training data; the recent year must never select the winner.
    qualified = [arm for arm in alternatives if _robust_positive(arm["train"])]
    qualified.sort(key=lambda arm: (-_stress(arm["train"])["without_best_pct"], arm["strategy"]))
    proposed = qualified[0] if qualified else None
    status = "NO_ELIGIBLE_ALTERNATIVE" if not requested else "NO_TRAIN_CANDIDATE"
    if proposed:
        if baseline["train"]["usable"] and (
            _stress(proposed["train"])["without_best_pct"] <= _stress(baseline["train"])["without_best_pct"]
        ):
            status = "BASELINE_TRAIN_BETTER"
            proposed = None
        elif not proposed["check"]["usable"] or not baseline["check"]["usable"] or not baseline["train"]["usable"]:
            status = "COMPARISON_INSUFFICIENT"
        elif (
            _robust_positive(proposed["check"])
            and _stress(proposed["check"])["mean_net_pct"] > _stress(baseline["check"])["mean_net_pct"]
            and _stress(proposed["check"])["tail_mean_pct"] >= _stress(baseline["check"])["tail_mean_pct"]
        ):
            status = "RESEARCH_FAVORABLE"
        else:
            status = "CHECK_NOT_FAVORABLE"
    elif requested and not any(a["train"]["usable"] for a in alternatives):
        status = "COMPARISON_INSUFFICIENT"
    return {
        "version": VERSION, "research_only": True, "status": status,
        "primary": primary, "proposed": proposed["strategy"] if proposed else None,
        "start": start.isoformat(), "split": split.isoformat(), "end": end.isoformat(),
        "stress_cost_pct": STRESS_COST, "policy_token": policy_token,
        "requested": requested, "omitted_count": max(0, len(requested)-len(alternatives)),
        "arms": arms,
    }
