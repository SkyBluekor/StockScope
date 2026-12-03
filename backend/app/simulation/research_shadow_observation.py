"""Read-only P4 forward Shadow outcome reference, separate from development replay.

No mutation of the decision journal or production policy; no promotion authority.
"""
from contextlib import closing
from datetime import date, datetime, timedelta

from app.jev.prospective_incremental_s22 import _db, _market_days, _closure_conflicts
from app.market.session_calendar_s21 import unresolved_weekdays
from app.prospective.models import digest_json
from .research_manifest import KST, require
from .research_performance import ARMS, HORIZONS, _observe, cost_contract
from .research_shadow import VERSION as SHADOW_VERSION

VERSION = "MASTER_P4_FORWARD_SHADOW_OBSERVATION_V1"
MARKETS = ("KOSPI", "KOSDAQ")


def _calendar_prefix(conn, signal, as_of):
    start = signal - timedelta(days=1)
    rows = {m: _market_days(conn, m, start, as_of) for m in MARKETS}
    by_day = {m: dict(rows[m]) for m in MARKETS}
    common = sorted(set(by_day["KOSPI"]) & set(by_day["KOSDAQ"]))
    require(bool(common) and common[0] == signal,
            "SHADOW_OBSERVATION_SIGNAL_MISSING", "공통 신호일 확정 데이터 필요")
    prefix = []
    for day in common[:max(HORIZONS) + 1]:
        if any(_closure_conflicts(conn, m, start, day) for m in MARKETS):
            break
        if unresolved_weekdays(signal, day, prefix[1:] + ([day] if day > signal else [])):
            break
        prefix.append(day)
    require(bool(prefix), "SHADOW_OBSERVATION_CALENDAR_INVALID", "신호일 달력 충돌")
    future = prefix[1:]
    tail_uncertain = (
        len(future) < max(HORIZONS)
        and (bool(unresolved_weekdays(signal, as_of, future))
             or any(_closure_conflicts(conn, m, start, as_of) for m in MARKETS))
    )
    windows = {}
    for h in HORIZONS:
        ready = len(future) >= h
        windows[str(h)] = {
            "status": "SESSION_WINDOW_READY" if ready else (
                "CALENDAR_UNVERIFIED" if tail_uncertain else "AWAITING_FUTURE_SESSIONS"),
            "target_date": future[h-1].isoformat() if ready else None,
        }
    return {m: [(d, by_day[m][d]) for d in prefix] for m in MARKETS}, windows


def observe_shadow(record, market_db, as_of, round_trip_cost_pct):
    """Observe already frozen decisions as of an explicit local EOD boundary."""
    require(record.get("version") == SHADOW_VERSION
            and record.get("status") == "FORWARD_DECISIONS_RECORDED"
            and record.get("record_hash") == digest_json(
                {k: v for k, v in record.items() if k != "record_hash"}),
            "SHADOW_RECORD_INVALID", "전향 기록 지문 불일치")
    signal = date.fromisoformat(record["signal_date"])
    recorded = date.fromisoformat(record["recorded_kst_date"])
    require(type(as_of) is date and signal < recorded <= as_of <= datetime.now(KST).date(),
            "SHADOW_OBSERVATION_DATE_INVALID", "실제 기록일 이후의 관측 경계 필요")
    cost = cost_contract(round_trip_cost_pct)
    with closing(_db(market_db)) as conn:
        markets, windows = _calendar_prefix(conn, signal, as_of)
        observations = {}
        for arm in ARMS:
            candidates = record[arm]["candidates"]
            require(isinstance(candidates, list) and len(candidates) <= 15
                    and all(c.get("market") in MARKETS for c in candidates),
                    "SHADOW_OBSERVATION_CANDIDATES_INVALID", "원본 후보 분모 오류")
            observations[arm] = []
            for c in candidates:
                item = _observe(conn, c, signal, as_of, markets[c["market"]], cost)
                for h, window in windows.items():
                    if window["status"] != "SESSION_WINDOW_READY":
                        item["windows"][h]["status"] = window["status"]
                observations[arm].append(item)
    body = {
        "version": VERSION,
        "status": "FORWARD_OUTCOME_REFERENCE_ONLY",
        "manifest_id": record["manifest_id"],
        "manifest_hash": record["manifest_hash"],
        "decision_record_hash": record["record_hash"],
        "signal_date": record["signal_date"],
        "as_of": as_of.isoformat(),
        "cost": cost,
        "calendar_windows": windows,
        "observations": observations,
        "independent_shadow_verified": False,
        "learning_eligible": False,
        "production_change_allowed": False,
        "limitations": ["CURRENT_LOCAL_PRICE_VINTAGE", "NO_ACTUAL_FILL_VERIFICATION",
                        "NO_PORTFOLIO_RETURN_CLAIM", "NO_PROMOTION_AUTHORITY"],
    }
    return {**body, "observation_hash": digest_json(body)}
