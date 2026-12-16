"""P4 preregistered L1 readiness report; no promotion or approval authority.

The available forward reports are descriptive and hypothetical. A passing
screen is NOT a verified adoption, and a failing screen is NOT a final rejection.
"""
from datetime import date, datetime
import math

from app.prospective.models import digest_json
from .research_manifest import VERSION as MANIFEST_VERSION, KST, require
from .research_performance import ARMS, cost_contract
from .research_shadow_observation import REPORT_VERSION as OBSERVATION_VERSION
from .research_shadow_portfolio import VERSION as PORTFOLIO_VERSION

VERSION = "MASTER_P4_RESEARCH_READINESS_V1"


def _finite(v):
    return type(v) in (float, int) and math.isfinite(v)


def _hash_ok(record, key, excluded=()):
    return record.get(key) == digest_json(
        {k: v for k, v in record.items() if k not in {key, *excluded}})


def _bind(manifest, report, version):
    require(report.get("version") == version
            and _hash_ok(report, "report_hash")
            and report.get("manifest_id") == manifest["id"]
            and report.get("manifest_hash") == manifest["manifest_hash"]
            and report.get("production_change_allowed") is False
            and report.get("learning_eligible") is False
            and report.get("independent_shadow_verified") is False
            and report.get("decision") == "INSUFFICIENT_VERIFIED_EVIDENCE",
            "RESEARCH_READINESS_SOURCE_INVALID", "연구 참고 보고서 지문 또는 연결 오류")


def _screen(value, threshold, *, greater):
    return {"observed": value, "threshold": threshold,
            "operator": "GT" if greater else "LE",
            "status": "NOT_ASSESSABLE" if value is None else
                "MEETS_REFERENCE_THRESHOLD" if (value > threshold if greater else value <= threshold)
                else "MISSES_REFERENCE_THRESHOLD",
            "verified": False}


def assess_readiness(manifest, *, as_of, observation=None, portfolio=None):
    require(manifest.get("version") == MANIFEST_VERSION
            and manifest.get("scope") == "L1_EXISTING_STRATEGY_SUBSET"
            and manifest.get("status") == "PREREGISTERED_RESEARCH_ONLY"
            and manifest.get("q7_approved") is False
            and manifest.get("production_change_allowed") is False
            and _hash_ok(manifest, "manifest_hash", ("id",)),
            "RESEARCH_READINESS_MANIFEST_INVALID", "사전 등록 연구 계약 오류")
    require(type(as_of) is date and date.fromisoformat(manifest["registered_kst_date"]) <= as_of <= datetime.now(KST).date(),
            "RESEARCH_READINESS_DATE_INVALID", "연구 등록 이후의 관측 기준일 필요")
    c = manifest["criteria"]
    require(c.get("metric") == "VERIFIED_COST_ADJUSTED_NET_RETURN_DELTA_PP"
            and _finite(c.get("minimum_delta_pp")) and 0 < c["minimum_delta_pp"] <= 100
            and _finite(c.get("maximum_drawdown_pct")) and 0 < c["maximum_drawdown_pct"] <= 100
            and type(c.get("minimum_signal_days")) is int and 2 <= c["minimum_signal_days"] <= 1000
            and c.get("max_label_horizon_days") == 20
            and all(c.get(k) is True for k in ("require_independent_shadow", "require_same_inputs",
                "require_verified_costs", "require_immutable_point_in_time_inputs")),
            "RESEARCH_READINESS_MANIFEST_INVALID", "고정 연구 판정 기준 오류")
    require(portfolio is None or observation is not None,
            "RESEARCH_READINESS_SOURCE_INVALID", "연속 자본 원본 관측 보고서 필요")
    criteria = {k: c[k] for k in ("minimum_signal_days", "minimum_delta_pp", "maximum_drawdown_pct", "metric")}
    holdout_ended = date.fromisoformat(c["holdout_end"]) <= as_of
    expected = None
    mature = None
    missing_mature = None
    paired = None
    changed = None
    blocks = None
    delta = None
    drawdown = None
    comparison_available = False
    if observation is not None:
        _bind(manifest, observation, OBSERVATION_VERSION)
        require(observation["as_of"] == as_of.isoformat()
                and observation["status"] == "FORWARD_OUTCOME_REFERENCE_ONLY"
                and observation["cost"] == cost_contract(observation["cost"]["round_trip_cost_pct"])
                and observation["registered_criteria"] == {k: criteria[k] for k in
                    ("minimum_signal_days", "minimum_delta_pp", "maximum_drawdown_pct")},
                "RESEARCH_READINESS_SOURCE_INVALID", "관측 시점 또는 사전 등록 기준 불일치")
        expected = observation["expected_signal_dates"]
        if observation["calendar_status"] == "CONFIRMED":
            require(isinstance(expected, list) and expected == sorted(set(expected))
                    and all(c["holdout_end"] < d < as_of.isoformat() for d in expected),
                    "RESEARCH_READINESS_SOURCE_INVALID", "확정 관측 일정 오류")
        else:
            require(expected is None, "RESEARCH_READINESS_SOURCE_INVALID", "미확인 달력의 분모 오류")
        attempts = observation["attempts"]
        by_day = {a["signal_date"]: a for a in attempts}
        require(len(by_day) == len(attempts) == observation["recorded_signal_days"]
                and (expected is None or set(by_day) <= set(expected)),
                "RESEARCH_READINESS_SOURCE_INVALID", "관측 신호일 분모 오류")
        if expected is not None:
            # Expected signals exclude the final EOD, so 19 more signal
            # dates are excluded from the fully 20-session-mature prefix.
            mature = expected[:-19]
            missing_mature = [d for d in mature if d not in by_day]
            paired_dates = []
            changed = 0
            for day in mature:
                attempt = by_day.get(day)
                if attempt is None:
                    continue
                if attempt["candidate_projection_changed"] is True:
                    changed += 1
                if attempt["status"] != "AVAILABLE":
                    continue
                obs = attempt["observation"]
                require(_hash_ok(obs, "observation_hash")
                        and obs["signal_date"] == day
                        and obs["decision_record_hash"] == attempt["decision_record_hash"]
                        and obs["manifest_hash"] == manifest["manifest_hash"]
                        and obs["manifest_id"] == manifest["id"]
                        and obs["as_of"] == observation["as_of"] and obs["cost"] == observation["cost"],
                        "RESEARCH_READINESS_SOURCE_INVALID", "개별 관측 지문 불일치")
                rows = obs["observations"]
                if (obs["calendar_windows"]["20"]["status"] == "SESSION_WINDOW_READY"
                        and all(len(rows[a]) == attempt["returned"][a] for a in ARMS)
                        and all(rows[a] and all(r["windows"]["20"]["status"] == "RAW_OBSERVED"
                                               for r in rows[a]) for a in ARMS)):
                    paired_dates.append(day)
            paired = len(paired_dates)
            require(paired == observation["metrics"]["20"]["paired_raw_days"],
                    "RESEARCH_READINESS_SOURCE_INVALID", "20거래일 비교 분모 불일치")
            # A conservative count of disjoint [signal, signal+20] windows.
            # This is NOT a statistically independent sample count.
            blocks = 0
            last = -21
            eligible = set(paired_dates)
            for i, day in enumerate(mature):
                if day in eligible and i - last >= 21:
                    blocks += 1
                    last = i
    if portfolio is not None:
        _bind(manifest, portfolio, PORTFOLIO_VERSION)
        require(portfolio["source_observation_hash"] == observation["report_hash"]
                and portfolio["as_of"] == observation["as_of"]
                and portfolio["calendar_hash"] == observation["calendar_hash"]
                and portfolio["cost"] == observation["cost"]
                and portfolio["mature_signal_dates"] == (mature or [])
                and portfolio["missing_mature_capture_dates"] == missing_mature
                and portfolio["verified_net_delta_pp"] is None
                and portfolio["verified_max_drawdown_pct"] is None,
                "RESEARCH_READINESS_SOURCE_INVALID", "연속 자본 근거 연결 오류")
        arms = portfolio["arms"]
        comparison_available = portfolio["status"] == "HYPOTHETICAL_COMPARISON_AVAILABLE"
        require(comparison_available == all(arms[a]["status"] == "HYPOTHETICAL_COMPLETE" for a in ARMS),
                "RESEARCH_READINESS_SOURCE_INVALID", "연속 자본 결과 상태 불일치")
        if comparison_available:
            require(bool(mature) and not missing_mature
                    and [d["signal_date"] for d in portfolio["days"]] == mature
                    and all(d["status"] == "AVAILABLE" and d["decision_record_hash"] ==
                            by_day[d["signal_date"]]["decision_record_hash"] for d in portfolio["days"])
                    and all(_finite(arms[a]["net_return_pct"]) and _finite(arms[a]["max_drawdown_pct"])
                            and 0 <= arms[a]["max_drawdown_pct"] <= 100 for a in ARMS),
                    "RESEARCH_READINESS_SOURCE_INVALID", "연속 자본 분모 또는 성과 오류")
            delta = round(arms["candidate"]["net_return_pct"] - arms["baseline"]["net_return_pct"], 6)
            drawdown = arms["candidate"]["max_drawdown_pct"]
            require(delta == portfolio["hypothetical_net_delta_pp"]
                    and round(drawdown - arms["baseline"]["max_drawdown_pct"], 6) ==
                        portfolio["hypothetical_drawdown_delta_pp"],
                    "RESEARCH_READINESS_SOURCE_INVALID", "연속 자본 성과 산술 불일치")
        else:
            require(portfolio["status"] == "INSUFFICIENT_EVIDENCE"
                    and portfolio["hypothetical_net_delta_pp"] is None
                    and portfolio["hypothetical_drawdown_delta_pp"] is None,
                    "RESEARCH_READINESS_SOURCE_INVALID", "미확인 연속 자본 성과 오류")
    checks = {
        "paired_raw_signal_day_floor": {"observed": paired, "threshold": c["minimum_signal_days"],
            "status": "NOT_ASSESSABLE" if paired is None else
                "MEETS_REFERENCE_THRESHOLD" if paired >= c["minimum_signal_days"] else "MISSES_REFERENCE_THRESHOLD",
            "verified": False},
        "hypothetical_net_delta": _screen(delta, c["minimum_delta_pp"], greater=True),
        "hypothetical_candidate_drawdown": _screen(drawdown, c["maximum_drawdown_pct"], greater=False),
    }
    blockers = ["HOLDOUT_RESULT_NOT_VERIFIED", "POINT_IN_TIME_INPUTS_NOT_VERIFIED",
                "VERIFIED_COST_FILL_CORPORATE_ACTION_EVIDENCE_MISSING",
                "INDEPENDENT_SHADOW_NOT_VERIFIED", "CONFIDENCE_LEVEL_AND_INTERVAL_NOT_VERIFIED",
                "VERIFIED_PORTFOLIO_RISK_NOT_AVAILABLE", "Q7_UNAPPROVED"]
    if not holdout_ended:
        blockers.append("HOLDOUT_PERIOD_NOT_ENDED")
    if observation is None:
        blockers.append("SHADOW_OBSERVATION_NOT_PROVIDED")
    elif expected is None:
        blockers.append("SHADOW_CALENDAR_UNRESOLVED")
    elif not mature:
        blockers.append("NO_MATURE_SIGNAL_DAYS")
    elif missing_mature:
        blockers.append("MISSING_MATURE_CAPTURE")
    if paired is None or paired < c["minimum_signal_days"]:
        blockers.append("REFERENCE_SIGNAL_DAY_FLOOR_NOT_MET")
    if changed == 0:
        blockers.append("NO_CHANGED_MATURE_PROJECTION")
    if not comparison_available:
        blockers.append("HYPOTHETICAL_PORTFOLIO_NOT_AVAILABLE")
    statuses = [v["status"] for v in checks.values()]
    reference_screen = ("NOT_ASSESSABLE" if "NOT_ASSESSABLE" in statuses else
                        "REFERENCE_THRESHOLDS_MET" if all(s == "MEETS_REFERENCE_THRESHOLD" for s in statuses)
                        else "REFERENCE_THRESHOLDS_MISSED")
    body = {"version": VERSION, "status": "RESEARCH_READINESS_REFERENCE_ONLY",
            "manifest_id": manifest["id"], "manifest_hash": manifest["manifest_hash"],
            "as_of": as_of.isoformat(), "registered_criteria": criteria,
            "source_observation_hash": observation["report_hash"] if observation else None,
            "source_portfolio_hash": portfolio["report_hash"] if portfolio else None,
            "holdout_period_ended": holdout_ended, "holdout_result_verified": False,
            "mature_signal_days": len(mature) if mature is not None else None,
            "missing_mature_capture_dates": missing_mature,
            "paired_raw_signal_days": paired, "changed_mature_projection_days": changed,
            "nonoverlapping_raw_windows_reference_count": blocks,
            "verified_independent_sample_count": None, "confidence_interval_pp": None,
            "verified_net_delta_pp": None, "verified_max_drawdown_pct": None,
            "reference_checks": checks, "reference_screen": reference_screen,
            "decision": "INSUFFICIENT_VERIFIED_EVIDENCE", "decision_blockers": blockers,
            "learning_eligible": False, "production_change_allowed": False,
            "independent_shadow_verified": False,
            "limitations": ["HASH_IS_INTEGRITY_NOT_AUTHORITY", "REFERENCE_THRESHOLDS_NOT_ADOPTION",
                            "NONOVERLAP_NOT_INDEPENDENCE", "HYPOTHETICAL_COST_AND_RISK_NOT_VERIFIED"]}
    return {**body, "report_hash": digest_json(body)}
