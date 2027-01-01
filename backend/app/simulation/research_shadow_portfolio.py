"""Continuous hypothetical portfolio for fully mature forward Shadow cohorts.

No verified investment return, holdout clearance or approval authority.
"""
from datetime import date
from app.jev.prospective_incremental_s22 import _market_row, _close
from app.prospective.models import digest_json
from .research_manifest import require
from .research_performance import ARMS, cost_contract
from .research_portfolio import simulate_arm, _unknown, _d
from .research_trade import simulate_candidate, SLOTS
from .research_walk_forward import _calendar
from .research_shadow_observation import REPORT_VERSION

VERSION = "MASTER_P4_FORWARD_SHADOW_PORTFOLIO_V1"
HORIZON = 20


def evaluate_shadow_portfolio(manifest, records, observation, conn, *, capital,
                              pins, registry, mapping_hash, scanner_factory, input_hash_reader):
    require(0 < _d(capital) <= 10**12, "RESEARCH_CAPITAL_INVALID", "가상 자본 오류")
    require(observation.get("version") == REPORT_VERSION
            and observation.get("manifest_id") == manifest["id"]
            and observation.get("manifest_hash") == manifest["manifest_hash"]
            and observation.get("report_hash") == digest_json(
                {k: v for k, v in observation.items() if k != "report_hash"}),
            "SHADOW_PORTFOLIO_SOURCE_INVALID", "관측 보고서 연결 오류")
    cost = cost_contract(observation["cost"]["round_trip_cost_pct"])
    require(cost == observation["cost"], "SHADOW_PORTFOLIO_SOURCE_INVALID", "비용 계약 오류")
    as_of = date.fromisoformat(observation["as_of"])
    start = date.fromisoformat(manifest["criteria"]["holdout_end"])
    from datetime import timedelta
    cal = _calendar(conn, start + timedelta(days=1), as_of)
    expected = cal["days"][:-1] if cal["status"] == "CONFIRMED" else None
    require(observation["calendar_status"] == cal["status"]
            and observation["calendar_hash"] == cal["calendar_hash"]
            and observation["expected_signal_dates"] == (
                [d.isoformat() for d in expected] if expected is not None else None),
            "SHADOW_PORTFOLIO_SOURCE_INVALID", "관측 달력 변경")
    sessions = cal["days"]
    mature = sessions[:-HORIZON] if cal["status"] == "CONFIRMED" else []
    recent = sessions[len(mature):-1] if expected is not None else None
    indexed = {r["signal_date"]: r for r in records}
    require(len(indexed) == len(records), "SHADOW_PORTFOLIO_SOURCE_INVALID", "판단 기록 중복")
    attempts = {a["signal_date"]: a for a in observation["attempts"]}
    require(len(attempts) == len(observation["attempts"]), "SHADOW_PORTFOLIO_SOURCE_INVALID", "관측 기록 중복")
    missing = [d.isoformat() for d in mature if d.isoformat() not in indexed or d.isoformat() not in attempts]
    days = []
    reason = ("CALENDAR_UNRESOLVED" if expected is None else
              "NO_MATURE_SIGNAL_DAYS" if not mature else
              "MISSING_MATURE_CAPTURE" if missing else None)
    if reason is None:
        for i, signal in enumerate(mature):
            day = signal.isoformat()
            record = indexed[day]
            attempt = attempts[day]
            require(record["manifest_id"] == manifest["id"]
                    and record["manifest_hash"] == manifest["manifest_hash"]
                    and record["record_hash"] == digest_json(
                        {k: v for k, v in record.items() if k != "record_hash"})
                    and attempt["decision_record_hash"] == record["record_hash"],
                    "SHADOW_PORTFOLIO_SOURCE_INVALID", "동결 판단 연결 오류")
            if attempt["status"] != "AVAILABLE":
                days.append({"signal_date": day, "status": "UNAVAILABLE",
                             "reason": attempt.get("reason", "OBSERVATION_UNAVAILABLE")})
                continue
            if input_hash_reader(day) != record["input_hash"]:
                days.append({"signal_date": day, "status": "UNAVAILABLE",
                             "reason": "FROZEN_INPUT_CHANGED"})
                continue
            endpoint = sessions[i + HORIZON]
            arms = {}
            for arm, pin in zip(ARMS, pins):
                frozen = record[arm]
                require(frozen["policy"] == pin.metadata()
                        and frozen.get("exit_mapping_hash") == mapping_hash,
                        "SHADOW_PORTFOLIO_POLICY_CHANGED", "동결 전략 또는 종료 정책 불일치")
                candidates = frozen["candidates"]
                ids = [(c["market"], c["ticker"]) for c in candidates]
                require(len(ids) <= SLOTS and len(ids) == len(set(ids))
                        and all(c["market"] in {"KOSPI", "KOSDAQ"}
                                and c["strategy"] in pin.operating_strategy_keys for c in candidates),
                        "SHADOW_PORTFOLIO_SOURCE_INVALID", "동결 후보 식별 오류")
                scanner = scanner_factory(signal)
                rows = []
                for c in candidates:
                    result = simulate_candidate(conn, scanner, pin, c, signal, endpoint,
                                                cost["round_trip_cost_pct"], registry)
                    rows.append({"market": c["market"], "ticker": c["ticker"],
                                 "strategy": c["strategy"], "rank": c["rank"], **result})
                arms[arm] = {"rows": rows}
            days.append({"signal_date": day, "status": "AVAILABLE",
                         "decision_record_hash": record["record_hash"], "arms": arms})
    def close_reader(m, t, d):
        return _close(_market_row(conn, m, t, d), d, t)
    arms = ({a: _unknown(reason) for a in ARMS} if reason else
            {a: simulate_arm(days, sessions, a, capital, cost["round_trip_cost_pct"], close_reader)
             for a in ARMS})
    usable = all(a["status"] == "HYPOTHETICAL_COMPLETE" for a in arms.values())
    body = {
        "version": VERSION, "status": "HYPOTHETICAL_COMPARISON_AVAILABLE" if usable else "INSUFFICIENT_EVIDENCE",
        "manifest_id": manifest["id"], "manifest_hash": manifest["manifest_hash"],
        "source_observation_hash": observation["report_hash"], "as_of": observation["as_of"],
        "calendar_hash": cal["calendar_hash"], "initial_capital": capital,
        "slot_count": SLOTS, "settlement_days_assumption": 2, "cost": cost,
        "exit_mapping_hash": mapping_hash, "mature_signal_dates": [d.isoformat() for d in mature],
        "missing_mature_capture_dates": missing if expected is not None else None,
        "recent_immature_signal_dates": [d.isoformat() for d in recent] if recent is not None else None,
        "days": days, "arms": arms,
        "hypothetical_net_delta_pp": round(arms["candidate"]["net_return_pct"] - arms["baseline"]["net_return_pct"], 6) if usable else None,
        "hypothetical_drawdown_delta_pp": round(arms["candidate"]["max_drawdown_pct"] - arms["baseline"]["max_drawdown_pct"], 6) if usable else None,
        "verified_net_delta_pp": None, "verified_max_drawdown_pct": None,
        "decision": "INSUFFICIENT_VERIFIED_EVIDENCE", "independent_shadow_verified": False,
        "production_change_allowed": False, "learning_eligible": False,
        "limitations": ["MATURE_PREFIX_ONLY_NOT_FULL_LIVE_POLICY", "CURRENT_LOCAL_VINTAGE",
                        "HYPOTHETICAL_DAILY_OHLC", "DAILY_CLOSE_DRAWDOWN_ONLY",
                        "COST_FILL_AND_CORPORATE_ACTION_UNVERIFIED", "T_PLUS_TWO_CASH_ASSUMPTION",
                        "HOLDOUT_NOT_VERIFIED", "INDEPENDENT_INTERVAL_NOT_VERIFIED", "Q7_UNAPPROVED"],
    }
    return {**body, "report_hash": digest_json(body)}
