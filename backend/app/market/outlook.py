"""On-demand, read-only comparisons. No writeback to recommendations or risk rules."""
from __future__ import annotations

from datetime import date
from functools import lru_cache
from math import isfinite
from statistics import median, pstdev
from threading import Lock

from app.market.session_calendar_s21 import closure_evidence, unresolved_weekdays


def breaks(bars: list[dict]) -> list[str]:
    """First stored day after each gap. Never count an unknown weekday as a closure."""
    gaps = []
    previous = None
    for bar in bars:
        day = date.fromisoformat(bar["date"])
        # Isolate any invalid holiday row on both sides of the sequence.
        if closure_evidence(day) is not None or (previous and (
            day <= previous or (day - previous).days > 10 or closure_evidence(previous)
            or unresolved_weekdays(previous, day, [day])
        )):
            gaps.append(bar["date"])
        previous = day
    return gaps


def _features(prices, i):
    returns = [prices[j] / prices[j-1] - 1 for j in range(i-19, i+1)]
    return [prices[i] / prices[i-n] - 1 for n in (1, 5, 10, 20)] + [pstdev(returns)]


def _neighbors(features, labels, current):
    scale = [max(1e-6, pstdev(col)) for col in zip(*features)]
    distances = [sum(((x-y)/s)**2 for x, y, s in zip(row, current, scale)) for row in features]
    closest = sorted(range(len(distances)), key=distances.__getitem__)[:10]
    return median(labels[i] for i in closest)


def _tree(features, labels, current):
    import lightgbm as lgb
    import numpy as np
    try:
        data = lgb.Dataset(np.asarray(features), label=np.asarray(labels))
        model = lgb.train(dict(objective="regression_l1", learning_rate=.08, num_leaves=5,
                               min_data_in_leaf=10, num_threads=1, verbosity=-1, seed=7,
                               deterministic=True, force_col_wise=True), data, num_boost_round=30)
        return float(model.predict(np.asarray([current]), num_threads=1)[0])
    except lgb.basic.LightGBMError as exc:
        raise RuntimeError("OPTIONAL_MODEL_UNAVAILABLE") from exc


_mutex = Lock()


@lru_cache(maxsize=128)
def compare(prices: tuple[float, ...], days: int) -> dict:
    if days not in (5, 10, 20) or any(not isfinite(x) or x <= 0 for x in prices):
        raise ValueError("INVALID_SERIES")
    end = len(prices)-1
    # Each origin first needs 20 feature days, 50 complete labels and 8 median blocks.
    first = max(20+49+days, 8*days)
    origins = list(range(end, first-1, -days))[:13][::-1]
    if len(origins) < 4:
        return {"status": "INSUFFICIENT", "required": first + 3*days + 1}
    features = [_features(prices, i) for i in range(20, end+1)]
    estimates = {"flat": [], "median": [], "similar": [], "lightgbm": []}
    for i in origins:
        # A training label may end on the forecast origin, never after it.
        labels = [prices[j+days]/prices[j]-1 for j in range(20, i-days+1)]
        train = features[:len(labels)]
        current = features[i-20]
        estimates["flat"].append(prices[i])
        estimates["median"].append(prices[i]*median(
            prices[j]/prices[j-days] for j in range(i, days-1, -days)))
        estimates["similar"].append(prices[i]*(1+_neighbors(train, labels, current)))
        if "lightgbm" in estimates:
            try:
                with _mutex:
                    change = _tree(train, labels, current)
                if not isfinite(change) or change <= -1:
                    raise ValueError("INVALID_ESTIMATE")
                estimates["lightgbm"].append(prices[i]*(1+change))
            except (ImportError, OSError, RuntimeError, ValueError):
                del estimates["lightgbm"]
    actual = [prices[i+days] for i in origins[:-1]]
    models = []
    for name, predicted in estimates.items():
        errors = [abs(y-p)/y for p, y in zip(predicted[:-1], actual)]
        models.append({"model": name, "estimate": predicted[-1],
                       "error": 100*sum(errors)/len(errors)})
    return {"status": "READY", "trials": len(actual), "models": models}
