"""Read-only P4 forward Shadow outcome reference, separate from development replay.

No mutation of the decision journal or production policy; no promotion authority.
"""
from contextlib import closing
from datetime import date, datetime, timedelta
from collections import Counter

from app.jev.prospective_incremental_s22 import _db, _market_days, _closure_conflicts
from app.market.session_calendar_s21 import unresolved_weekdays
from app.prospective.models import digest_json
from .research_manifest import KST, ResearchError, require
from .research_performance import ARMS, HORIZONS, _observe, cost_contract, summarize
from .research_walk_forward import _calendar
from .research_shadow import VERSION as SHADOW_VERSION

VERSION = "MASTER_P4_FORWARD_SHADOW_OBSERVATION_V1"
MARKETS = ("KOSPI", "KOSDAQ")
REPORT_VERSION = "MASTER_P4_FORWARD_SHADOW_REPORT_V1"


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


def _validate_record(record, as_of):
    require(record.get("version") == SHADOW_VERSION
            and record.get("status") == "FORWARD_DECISIONS_RECORDED"
            and record.get("record_hash") == digest_json(
                {k: v for k, v in record.items() if k != "record_hash"}),
            "SHADOW_RECORD_INVALID", "전향 기록 지문 불일치")
    signal = date.fromisoformat(record["signal_date"])
    recorded = date.fromisoformat(record["recorded_kst_date"])
    require(type(as_of) is date and signal < recorded <= as_of <= datetime.now(KST).date(),
            "SHADOW_OBSERVATION_DATE_INVALID", "실제 기록일 이후의 관측 경계 필요")
    for arm in ARMS:
        candidates = record[arm]["candidates"]
        require(isinstance(candidates, list) and len(candidates) <= 15
                and all(c.get("market") in MARKETS and isinstance(c.get("ticker"), str)
                        and bool(c["ticker"]) for c in candidates),
                "SHADOW_OBSERVATION_CANDIDATES_INVALID", "원본 후보 분모 오류")
        identities = [(c["market"], c["ticker"]) for c in candidates]
        require(len(identities) == len(set(identities)),
                "SHADOW_OBSERVATION_CANDIDATES_INVALID", "후보 중복")
    return signal


def _observe_record(conn, record, as_of, cost):
    signal = _validate_record(record, as_of)
    markets, windows = _calendar_prefix(conn, signal, as_of)
    observations = {}
    for arm in ARMS:
        observations[arm] = []
        for c in record[arm]["candidates"]:
            item = _observe(conn, c, signal, as_of, markets[c["market"]], cost)
            for h, window in windows.items():
                if window["status"] != "SESSION_WINDOW_READY":
                    item["windows"][h]["status"] = window["status"]
                else:
                    # The calendar target is known even if the stock path is missing.
                    item["windows"][h]["target_date"] = window["target_date"]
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


def observe_shadow(record, market_db, as_of, round_trip_cost_pct):
    """Observe already frozen decisions as of an explicit local EOD boundary."""
    cost = cost_contract(round_trip_cost_pct)
    _validate_record(record, as_of)
    with closing(_db(market_db)) as conn:
        return _observe_record(conn, record, as_of, cost)


def shadow_report(manifest, records, market_db, as_of, round_trip_cost_pct):
    """One read transaction, all saved decisions, and explicit missing-session coverage.

    Descriptive raw/fixed-exit scenario metrics only; no verified performance,
    holdout clearance, confidence interval, or governance eligibility.
    """
    require(manifest.get("manifest_hash") == digest_json(
        {k: v for k, v in manifest.items() if k not in {"id", "manifest_hash"}}),
        "RESEARCH_MANIFEST_CORRUPT", "연구 근거 지문 불일치")
    require(type(as_of) is date and as_of <= datetime.now(KST).date(),
            "SHADOW_OBSERVATION_DATE_INVALID", "미래 관측 금지")
    cost = cost_contract(round_trip_cost_pct)
    start = date.fromisoformat(manifest["criteria"]["holdout_end"]) + timedelta(days=1)
    registered = date.fromisoformat(manifest["registered_kst_date"])
    require(start > registered, "SHADOW_REPORT_MANIFEST_INVALID", "등록 후 최종 검증 기간 필요")
    eligible = []
    seen = set()
    for record in records:
        require(record.get("manifest_id") == manifest["id"]
                and record.get("manifest_hash") == manifest["manifest_hash"]
                and record.get("record_hash") == digest_json(
                    {k: v for k, v in record.items() if k != "record_hash"}),
                "SHADOW_REPORT_RECORD_MISMATCH", "다른 연구 또는 변조된 판단 기록")
        signal = date.fromisoformat(record["signal_date"])
        recorded = date.fromisoformat(record["recorded_kst_date"])
        require(signal >= start and signal not in seen and signal < recorded,
                "SHADOW_REPORT_RECORD_MISMATCH", "신호일 중복 또는 연구 구간 불일치")
        seen.add(signal)
        if recorded <= as_of:
            _validate_record(record, as_of)
            eligible.append(record)
    eligible.sort(key=lambda r: r["signal_date"])
    attempts = []
    with closing(_db(market_db)) as conn:
        cal = _calendar(conn, start, as_of)
        expected = None
        missing = None
        if cal["status"] == "CONFIRMED":
            # A signal requires a subsequent confirmed session for its morning capture.
            expected = [d.isoformat() for d in cal["days"][:-1]]
            next_sessions = {d.isoformat(): n.isoformat()
                             for d, n in zip(cal["days"], cal["days"][1:])}
            for r in eligible:
                require(next_sessions.get(r["signal_date"]) == r["recorded_kst_date"],
                        "SHADOW_REPORT_RECORD_MISMATCH", "확정 장전 세션과 기록일 불일치")
            missing = sorted(set(expected) - {r["signal_date"] for r in eligible})
        for r in eligible:
            entry = {"signal_date": r["signal_date"], "decision_record_hash": r["record_hash"],
                     "returned": {arm: len(r[arm]["candidates"]) for arm in ARMS},
                     "candidate_projection_changed": r["baseline"]["candidates"] != r["candidate"]["candidates"]}
            try:
                obs = _observe_record(conn, r, as_of, cost)
                entry.update(status="AVAILABLE", observation=obs)
            except ResearchError as exc:
                if exc.code not in {"SHADOW_OBSERVATION_SIGNAL_MISSING", "SHADOW_OBSERVATION_CALENDAR_INVALID"}:
                    raise
                entry.update(status="UNAVAILABLE", reason=exc.code)
            attempts.append(entry)
    available = [a for a in attempts if a["status"] == "AVAILABLE"]
    # Reuse the existing date-weighted reducer. Its pair key is only an
    # internal date adapter; this does not create a development replay report.
    metrics = summarize([{"pair": {"signal": {"signal_date": a["signal_date"]}},
                          "observations": a["observation"]["observations"]} for a in available])
    coverage = {}
    for h in map(str, HORIZONS):
        states = Counter(a["observation"]["calendar_windows"][h]["status"]
                         if a["status"] == "AVAILABLE" else "OBSERVATION_UNAVAILABLE"
                         for a in attempts)
        coverage[h] = {"calendar_states": dict(states),
                       "missing_capture_days": len(missing) if missing is not None else None,
                       "recorded_signal_days": len(attempts),
                       "paired_complete_raw_days": metrics[h]["paired_raw_days"]}
    criteria = manifest["criteria"]
    body = {
        "version": REPORT_VERSION, "status": "FORWARD_OUTCOME_REFERENCE_ONLY",
        "manifest_id": manifest["id"], "manifest_hash": manifest["manifest_hash"],
        "as_of": as_of.isoformat(), "cost": cost,
        "calendar_status": cal["status"], "calendar_hash": cal["calendar_hash"],
        "expected_signal_dates": expected, "missing_capture_dates": missing,
        "coverage": coverage, "attempts": attempts, "metrics": metrics,
        "recorded_signal_days": len(attempts),
        "changed_projection_days": sum(a["candidate_projection_changed"] for a in attempts),
        "unchanged_projection_days": sum(not a["candidate_projection_changed"] for a in attempts),
        "excluded_future_decisions": len(records) - len(eligible),
        "registered_criteria": {k: criteria[k] for k in (
            "minimum_signal_days", "minimum_delta_pp", "maximum_drawdown_pct")},
        "decision": "INSUFFICIENT_VERIFIED_EVIDENCE",
        "decision_blockers": ["HOLDOUT_RESULT_NOT_VERIFIED", "POINT_IN_TIME_INPUTS_NOT_VERIFIED",
                              "COSTS_AND_FILLS_NOT_VERIFIED", "PORTFOLIO_RISK_NOT_VERIFIED",
                              "INDEPENDENT_SAMPLE_AND_INTERVAL_NOT_VERIFIED", "Q7_UNAPPROVED"],
        "independent_shadow_verified": False, "learning_eligible": False,
        "production_change_allowed": False,
        "limitations": ["CURRENT_LOCAL_PRICE_VINTAGE", "RETURNED_CANDIDATES_ONLY",
                        "CONDITIONAL_FIXED_EXIT_NOT_EXECUTION_RETURN",
                        "OVERLAPPING_WINDOWS_NOT_INDEPENDENT", "NO_PROMOTION_AUTHORITY"],
    }
    return {**body, "report_hash": digest_json(body)}
