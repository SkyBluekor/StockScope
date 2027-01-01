"""Bounded, exact-evidence memoization for mature local paper replays only.

No disk writes, no reuse of open/failed outcomes, no source data retained.
The execution function's current paper-review inputs do not use as_of_date;
the caller must first establish a complete observation/holding window.
"""
from collections import OrderedDict
from dataclasses import asdict
import hashlib
import json
from threading import RLock

from app.backtest.production_exit_policy import production_policy_cache_token
from app.strategy.production_selection_policy import pin_active_selection_policy

MAX_ENTRIES=1024
MAX_BYTES=8_000_000
MAX_VALUE=32_000
_cache=OrderedDict()
_bytes=0
_lock=RLock()


def _json(value):
    return json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(",",":"),allow_nan=False)


def _policy():
    return {"selection":asdict(pin_active_selection_policy()),"exit":production_policy_cache_token()}


def clear():
    global _bytes
    with _lock:
        _cache.clear()
        _bytes=0


def reuse_mature_execution(run, inputs, future_days):
    global _bytes
    # Avoid caching when an unexpected caller supplies a different execution
    # implementation or a non-paper spec. All production callers are explicit.
    try:
        policy=_policy()
        stable_spec={k:v for k,v in inputs["spec"].items() if k not in {"as_of_date","reuse_mature_paper_execution"}}
        payload={**inputs,"spec":stable_spec,"future_days":future_days,"policy":policy}
        # Include function identity (process-local), so different evaluators
        # cannot share outcomes even when passed otherwise identical data.
        func=getattr(run,"__func__",run)
        identity=(getattr(func,"__module__",""),getattr(func,"__qualname__",""),id(func))
        key=(identity,hashlib.sha256(_json(payload).encode("utf-8")).hexdigest())
    except Exception:
        # A cache-key failure is not an evaluation failure; perform normal work.
        return run(**inputs)
    with _lock:
        saved=_cache.get(key)
        if saved is not None:
            _cache.move_to_end(key)
    if saved is not None:
        try:
            if _policy()==policy:
                return json.loads(saved)
        except Exception:
            pass
        return run(**inputs)

    result=run(**inputs)
    if not isinstance(result,dict) or result.get("execution_status")!="CLOSED" or not result.get("exit_date"):
        return result
    try:
        if _policy()!=policy:
            return result
        raw=_json(result)
        size=len(raw.encode("utf-8"))
        if size>MAX_VALUE:
            return result
    except Exception:
        return result
    with _lock:
        old=_cache.pop(key,None)
        if old is not None:
            _bytes-=len(old.encode("utf-8"))
        _cache[key]=raw
        _bytes+=size
        while len(_cache)>MAX_ENTRIES or _bytes>MAX_BYTES:
            _,removed=_cache.popitem(last=False)
            _bytes-=len(removed.encode("utf-8"))
    return result
