"""Read-only, historical strategy trade diagnostics. Never an approval policy."""
from __future__ import annotations

import math
from statistics import mean
from datetime import date

VERSION = "STRATEGY_TRADE_NET_V1"
COSTS = (0, .1, .2, .3, .5, .6, 1)


def _day(value):
    try:
        raw = str(value)
        return date.fromisoformat(raw if len(raw)!=8 else f"{raw[:4]}-{raw[4:6]}-{raw[6:]}")
    except (ValueError, TypeError):
        return None


def strategy_trade_shadow(trades, *, cutoff, minimum_sample=10):
    """Use the audited entry/exit simulator's gross returns once per mature trade."""
    end = _day(cutoff)
    gross = []
    immature = invalid = 0
    for trade in trades:
        signal, entry, exit_ = (_day(trade.get(k)) for k in ("signal_date", "entry_date", "exit_date"))
        if not end or not signal or not entry or not exit_ or not signal < entry <= exit_:
            invalid += 1
            continue
        if exit_ > end or trade.get("exit_reason") == "END_OF_DATA":
            immature += 1
            continue
        try:
            result = float(trade["gross_return_pct"])
        except (ValueError, TypeError, KeyError):
            invalid += 1
            continue
        if not math.isfinite(result):
            invalid += 1
            continue
        gross.append(result)
    cases = []
    for cost in COSTS:
        net = [r-cost for r in gross]
        positive = sum(r for r in net if r > 0)
        negative = -sum(r for r in net if r < 0)
        cases.append({
            "cost_pct": cost,
            "mean_net_pct": round(mean(net), 6) if net else None,
            "win_rate_pct": round(100*sum(r>0 for r in net)/len(net), 4) if net else None,
            "profit_factor": round(positive/negative, 6) if negative else None,
            "tail_mean_pct": round(mean(sorted(net)[:max(1, math.ceil(len(net)*.05))]), 6) if net else None,
        })
    return {"version":VERSION, "status":"OBSERVED" if len(gross)>=minimum_sample and not invalid else "INSUFFICIENT",
            "sample_count":len(gross), "immature_count":immature, "invalid_count":invalid,
            "cost_cases":cases, "research_only":True}
