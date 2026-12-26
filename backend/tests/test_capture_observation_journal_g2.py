"""Real saved-capture browser journal: read-only synthetic end-to-end behavior."""
from __future__ import annotations

from datetime import date
import hashlib
import json
from pathlib import Path
import sqlite3

import pytest

from app.prospective.models import digest_json
from app.prospective import capture_observation_journal as journal
from app.prospective import evaluation as prospective_evaluation


CAPTURE_ID = "g2-browser-journal-test-capture"
SIGNAL_DATE = "2026-10-27"


def fixture(tmp_path: Path) -> tuple[Path, Path]:
    sim = tmp_path / "runtime/simulation/simulation.db"
    market = tmp_path / "runtime/market_history/market_history.db"
    sim.parent.mkdir(parents=True)
    market.parent.mkdir(parents=True)
    with sqlite3.connect(market) as db:
        db.execute("CREATE TABLE market_placeholder(x INTEGER)")
    with sqlite3.connect(sim) as db:
        db.executescript("""
        CREATE TABLE prospective_capture_run (
            id TEXT PRIMARY KEY, status TEXT, actual_data_date TEXT,
            market_scope TEXT,created_at TEXT,completed_at TEXT,
            returned_candidate_count INTEGER,source_execution_key TEXT,
            scanner_version TEXT,scanner_baseline TEXT,input_fingerprint TEXT,
            horizon_intent TEXT,horizon_policy_version TEXT,request_json TEXT,
            canonical_capture_id TEXT
        );
        CREATE TABLE prospective_recommendation_sample (
            capture_run_id TEXT,sample_index INTEGER,snapshot_json TEXT,
            snapshot_hash TEXT,signal_date TEXT,market TEXT,ticker TEXT,
            name TEXT,strategy TEXT,action TEXT,rank INTEGER,
            decision_status TEXT,candidate_state TEXT
        );
        """)
        db.execute(
            "INSERT INTO prospective_capture_run VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (CAPTURE_ID, "COMPLETE", SIGNAL_DATE, "ALL",
             "2026-10-28T04:51:18+00:00", "2026-10-28T04:52:00+00:00", 2,
             "f" * 64, "v", "base", "fingerprint", "LEGACY_UNSPECIFIED",
             None, json.dumps({"market_scope": "ALL"}), None),
        )
        for index, action in enumerate(("ENTRY_CANDIDATE", "WAIT")):
            snap = {"data_date": SIGNAL_DATE, "code": f"{index:06d}",
                    "action": action, "private": "do-not-export"}
            db.execute(
                "INSERT INTO prospective_recommendation_sample VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (CAPTURE_ID,index,json.dumps(snap),digest_json(snap),SIGNAL_DATE,
                 "KOSPI","%06d" % index,"종목", "pullback", action,
                 index + 1,"WATCH","WATCH"),
            )
    return sim, market


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_journal_lists_saved_complete_without_network_or_writes(tmp_path):
    sim, market = fixture(tmp_path)
    before = digest(sim)
    r = journal.list_journal(sim, limit=10)
    assert r["status"] == "READY"
    assert r["captures"][0]["id"] == CAPTURE_ID
    assert r["captures"][0]["returned_candidate_count"] == 2
    assert r["read_only"] is True
    assert r["external_provider_calls"] == r["db_writes"] == 0
    assert digest(sim) == before
    assert "do-not-export" not in json.dumps(r)


def test_journal_shows_entry_and_reference_windows_without_execution(tmp_path, monkeypatch):
    sim, market = fixture(tmp_path)
    original = digest(sim)
    original_market = digest(market)

    def assess(_capture, sample):
        return {"category": "LEGACY_LIMITED" if sample["action"] == "ENTRY_CANDIDATE"
                else "REFERENCE_ONLY"}

    class FakeEvaluator:
        def __init__(self, path):
            assert path == market
        def evaluate_sample(self, *, sample, spec):
            assert spec["execution_mode"] == "OBSERVATION_ONLY"
            assert spec["require_complete_market_eod"] is False
            assert "as_of_date" in spec
            assert sample["snapshot"]["private"] == "do-not-export"
            return {
                "available_trading_days": 0,
                "strategy_plan": {
                    "status": "OBSERVED",
                    "strategy_condition": {"status": "TOUCHED", "touched": True, "touch_date": "2026-10-28"},
                },
            }

    def windows(_result, _cutoff, *, signal_date):
        assert signal_date == SIGNAL_DATE
        return {
            5: ("AWAITING_FUTURE_DAYS", None),
            10: ("AWAITING_FUTURE_DAYS", None),
            20: ("AWAITING_FUTURE_DAYS", None),
        }, None

    monkeypatch.setattr(journal, "assess_frozen_candidate", assess)
    monkeypatch.setattr(journal, "ProspectiveEvaluator", FakeEvaluator)
    monkeypatch.setattr(journal, "_record_windows", windows)
    result = journal.capture_journal(sim, market, capture_id=CAPTURE_ID)
    assert result["status"] == "READY"
    assert len(result["candidates"]) == 2
    assert result["integrity_counts"] == {"LEGACY_LIMITED": 1, "REFERENCE_ONLY": 1}
    assert result["candidates"][0]["windows"]["5d"] == {
        "status": "AWAITING_FUTURE_DAYS", "signal_close_change_pct": None
    }
    assert result["candidates"][1]["windows"]["20d"] == {
        "status": "NOT_ENTRY_CANDIDATE", "signal_close_change_pct": None
    }
    assert result["external_provider_calls"] == result["db_writes"] == 0
    assert result["q7_approved"] is False
    assert result["execution_returns_measured"] is False
    assert digest(sim) == original and digest(market) == original_market
    assert "do-not-export" not in json.dumps(result)

    assert result["candidates"][0]["strategy_plan"]["status"] == "OBSERVED"


def test_journal_only_displays_observed_change_when_market_window_is_proven(tmp_path, monkeypatch):
    sim, market = fixture(tmp_path)
    monkeypatch.setattr(journal, "assess_frozen_candidate",
                        lambda _capture, sample: {
                            "category": "LEGACY_LIMITED" if sample["action"] == "ENTRY_CANDIDATE"
                            else "REFERENCE_ONLY"
                        })
    class FakeEvaluator:
        def __init__(self, _path):
            pass
        def evaluate_sample(self, *, sample, spec):
            assert spec["execution_mode"] == "OBSERVATION_ONLY"
            return {"available_trading_days": 7}

    monkeypatch.setattr(journal, "ProspectiveEvaluator", FakeEvaluator)
    monkeypatch.setattr(journal, "_record_windows", lambda *_args, **_kw: ({
        5: ("OBSERVED", 1.234567),
        10: ("AWAITING_FUTURE_DAYS", None),
        20: ("UNVERIFIED_CALENDAR_OR_DATA_GAP", None),
    }, None))
    r = journal.capture_journal(sim, market, capture_id=CAPTURE_ID)
    entry = r["candidates"][0]
    assert entry["windows"]["5d"]["signal_close_change_pct"] == 1.2346
    assert entry["windows"]["10d"]["signal_close_change_pct"] is None
    assert entry["windows"]["20d"]["status"] == "UNVERIFIED_CALENDAR_OR_DATA_GAP"


def test_journal_fail_closed_on_corrupt_snapshot_and_no_trading(tmp_path):
    sim, market = fixture(tmp_path)
    with sqlite3.connect(sim) as db:
        db.execute("UPDATE prospective_recommendation_sample SET snapshot_hash=? WHERE sample_index=0",
                   ("0" * 64,))
    before = digest(sim)
    r = journal.capture_journal(sim, market, capture_id=CAPTURE_ID)
    assert r["status"] == "SOURCE_INTEGRITY_OR_SCHEMA_UNAVAILABLE"
    assert r["candidates"] == []
    assert digest(sim) == before


def test_journal_never_treats_missing_db_as_empty_initialized_db(tmp_path):
    sim = tmp_path / "no.db"
    market = tmp_path / "market.db"
    assert journal.list_journal(sim)["status"] == "SOURCE_UNAVAILABLE"
    assert journal.capture_journal(sim, market, capture_id=CAPTURE_ID)["status"] == "MARKET_STORE_MISSING"
    assert not sim.exists() and not market.exists()


def test_journal_empty_and_duplicate_status_not_misrepresented(tmp_path):
    sim, market = fixture(tmp_path)
    assert journal.capture_journal(sim, market, capture_id="missing")["status"] == "CAPTURE_NOT_FOUND"
    assert journal.capture_journal(sim, market, capture_id="")["status"] == "INVALID_CAPTURE_ID"
    assert journal.capture_journal(sim, market, capture_id=CAPTURE_ID, as_of=date(9999,1,1))["status"] == "INVALID_AS_OF_DATE"
    with sqlite3.connect(sim) as db:
        db.execute("UPDATE prospective_capture_run SET status='DUPLICATE'")
    assert journal.list_journal(sim)["captures"] == []
    assert journal.capture_journal(sim, market, capture_id=CAPTURE_ID)["status"] == "CAPTURE_NOT_COMPLETE"


def test_browser_get_endpoints_use_journal_without_scanner_run(tmp_path, monkeypatch):
    from app.api import prospective as api
    sim, market = fixture(tmp_path)

    class DummyService:
        catalog = type("Cat", (), {"db_path": sim})()
        evaluator = type("Eval", (), {"market": type("M", (), {"db_path": market})()})()

    monkeypatch.setattr(api, "_service", lambda: DummyService())
    response = api.list_scanner_capture_journal(limit=10)
    assert response["status"] == "READY"
    assert response["captures"][0]["id"] == CAPTURE_ID
    # If frozen integrity is not complete, show a safe error, not an invented outcome.
    assert api.get_scanner_capture_observation_journal("missing")["status"] == "CAPTURE_NOT_FOUND"


def test_journal_capture_list_paginates_all_complete_runs_without_duplicates(tmp_path):
    sim, _market = fixture(tmp_path)
    with sqlite3.connect(sim) as db:
        for capture_id, created_at in (
            ("capture-2", "2026-10-29T04:51:18+00:00"),
            ("capture-3", "2026-10-30T04:51:18+00:00"),
        ):
            db.execute(
                """INSERT INTO prospective_capture_run
                   SELECT ?,status,actual_data_date,market_scope,?,completed_at,
                          returned_candidate_count,source_execution_key,scanner_version,
                          scanner_baseline,input_fingerprint,horizon_intent,
                          horizon_policy_version,request_json,canonical_capture_id
                   FROM prospective_capture_run WHERE id=?""",
                (capture_id, created_at, CAPTURE_ID),
            )
    before = digest(sim)
    first = journal.list_journal(sim, limit=2, offset=0)
    second = journal.list_journal(sim, limit=2, offset=2)
    assert first["status"] == second["status"] == "READY"
    assert [row["id"] for row in first["captures"]] == ["capture-3", "capture-2"]
    assert first["next_offset"] == 2
    assert [row["id"] for row in second["captures"]] == [CAPTURE_ID]
    assert second["next_offset"] is None
    assert first["db_writes"] == second["db_writes"] == 0
    assert digest(sim) == before


def test_strategy_plan_monitor_reports_first_condition_stop_and_target_touch_dates():
    snapshot = {
        "entry_risk_guide": {
            "price_rule": {"kind": "RANGE", "range_low": 100, "range_high": 105},
            "risk": {
                "invalidation_price": 90,
                "target1_price": 110,
                "target2_price": 120,
            },
        },
    }
    result = journal.ProspectiveEvaluator._observation(
        signal_row={"close": 102},
        future_days=["20261028", "20261029", "20261030", "20261102"],
        future_rows={
            "20261028": {"open": 102, "high": 104, "low": 99, "close": 103},
            "20261029": {"open": 103, "high": 111, "low": 101, "close": 109},
            "20261030": {"open": 109, "high": 121, "low": 108, "close": 118},
            "20261102": {"open": 117, "high": 118, "low": 89, "close": 94},
        },
        snapshot=snapshot,
        observation_windows=[5, 10, 20],
    )
    plan = result["strategy_plan"]
    assert plan["status"] == "OBSERVED"
    assert plan["entry_rule"] == {
        "kind": "RANGE", "range_low": 100.0, "range_high": 105.0,
        "trigger_price": None, "user_label": None, "semantic_role": None,
        "semantic_note": None, "executable_entry_range": False,
    }
    assert plan["strategy_condition"] == {
        "status": "TOUCHED", "touched": True, "touch_date": "2026-10-28",
    }
    assert plan["stop_price"] == 90.0
    assert plan["stop"] == {
        "status": "TOUCHED", "touched": True, "touch_date": "2026-11-02",
    }
    assert plan["target1"] == {
        "status": "TOUCHED", "touched": True, "touch_date": "2026-10-29",
    }
    assert plan["target2"] == {
        "status": "TOUCHED", "touched": True, "touch_date": "2026-10-30",
    }
    assert plan["latest_close"] == 94.0
    assert plan["latest_date"] == "2026-11-02"
    assert plan["same_day_stop_target_conflict"] is False


def test_strategy_plan_monitor_does_not_claim_entry_or_resolve_same_day_order():
    snapshot = {
        "entry_risk_guide": {
            "price_rule": {"kind": "ABOVE", "trigger_price": 130, "semantic_role": "STRATEGY_CONDITION_THRESHOLD", "user_label": "전략 조건 기준가"},
            "risk": {"invalidation_price": 90, "target1_price": 120},
        },
    }
    result = journal.ProspectiveEvaluator._observation(
        signal_row={"close": 100},
        future_days=["20261028"],
        future_rows={
            "20261028": {"open": 100, "high": 125, "low": 85, "close": 115},
        },
        snapshot=snapshot,
        observation_windows=[5, 10, 20],
    )
    plan = result["strategy_plan"]
    assert plan["strategy_condition"]["status"] == "NOT_TOUCHED"
    assert plan["stop"]["status"] == "TOUCHED"
    assert plan["target1"]["status"] == "TOUCHED"
    assert plan["same_day_stop_target_conflict"] is True
    assert plan["same_day_conflict_dates"] == ["2026-10-28"]


def test_strategy_condition_and_target_touch_are_reported_independently():
    snapshot = {
        "entry_risk_guide": {
            "price_rule": {"kind": "ABOVE", "trigger_price": 110},
            "risk": {"invalidation_price": 90, "target1_price": 120},
        },
    }
    result = journal.ProspectiveEvaluator._observation(
        signal_row={"close": 100},
        future_days=["20261028", "20261029"],
        future_rows={
            "20261028": {"open": 100, "high": 121, "low": 99, "close": 115},
            "20261029": {"open": 115, "high": 116, "low": 108, "close": 112},
        },
        snapshot=snapshot,
        observation_windows=[5, 10, 20],
    )
    plan = result["strategy_plan"]
    assert plan["strategy_condition"]["status"] == "TOUCHED"
    assert plan["target1"]["status"] == "TOUCHED"
    assert plan["stop"]["status"] == "NOT_TOUCHED"


def test_virtual_replay_uses_only_frozen_exit_policy_from_saved_snapshot():
    snapshot = {
        "entry_risk_guide": {
            "historical_policy": {
                "policy_id": "TARGET1_FULL_EXIT",
                "policy_version": prospective_evaluation.PRODUCTION_EXIT_POLICY_VERSION,
                "holding_policy": "NOT_APPLICABLE",
                "post_target2_horizon_days": 60,
                "policy_source": "CAPTURE_SNAPSHOT",
                "fallback_used": True,
                "fallback_reason": "VALIDATED_POLICY_NOT_AVAILABLE",
            },
        },
    }
    resolution = prospective_evaluation._frozen_exit_policy(
        snapshot, prospective_evaluation.StrategyName.BREAKOUT,
    )
    assert resolution is not None
    assert resolution.policy_id == "TARGET1_FULL_EXIT"
    assert resolution.policy_version == prospective_evaluation.PRODUCTION_EXIT_POLICY_VERSION
    assert resolution.policy_source == "CAPTURE_SNAPSHOT"
    assert resolution.fallback_used is True

    unsupported_version = {
        "entry_risk_guide": {
            "historical_policy": {
                **snapshot["entry_risk_guide"]["historical_policy"],
                "policy_version": "EXIT_PRODUCTION_V1",
            },
        },
    }
    assert prospective_evaluation._frozen_exit_policy(
        unsupported_version, prospective_evaluation.StrategyName.BREAKOUT,
    ) is None

    missing_horizon = {
        "entry_risk_guide": {
            "historical_policy": {
                **snapshot["entry_risk_guide"]["historical_policy"],
                "policy_id": next(iter(prospective_evaluation.PROFIT_PROTECTION_POLICY_IDS)),
                "holding_policy": "HARD_MAX_HOLD",
            },
        },
    }
    del missing_horizon["entry_risk_guide"]["historical_policy"]["post_target2_horizon_days"]
    assert prospective_evaluation._frozen_exit_policy(
        missing_horizon, prospective_evaluation.StrategyName.BREAKOUT,
    ) is None

    missing = prospective_evaluation._frozen_exit_policy(
        {"entry_risk_guide": {"historical_policy": {"policy_id": "UNKNOWN"}}},
        prospective_evaluation.StrategyName.BREAKOUT,
    )
    assert missing is None


def test_virtual_replay_requires_saved_strategy_price_and_risk_plan_parity():
    guide = {
        "price_rule": {
            "kind": "RANGE", "range_low": 100, "range_high": 105,
            "semantic_role": "STRATEGY_CONDITION_BAND",
            "executable_entry_range": False,
        },
        "risk": {
            "reference_only": False, "status": "READY",
            "invalidation_price": 90, "target1_price": 110, "target2_price": 120,
        },
        "rebound_rule": {"available": True, "status": "PASS", "trigger_price": 106},
    }
    assert prospective_evaluation._saved_plan_matches(guide, dict(guide))
    changed = {
        **guide,
        "risk": {**guide["risk"], "target1_price": 111},
    }
    assert not prospective_evaluation._saved_plan_matches(guide, changed)


def test_lazy_virtual_replay_runs_only_for_selected_saved_entry_candidate(tmp_path, monkeypatch):
    sim, market = fixture(tmp_path)
    sample = {
        "sample_index": 0,
        "action": "ENTRY_CANDIDATE",
        "signal_date": SIGNAL_DATE,
        "market": "KOSPI",
        "ticker": "000001",
        "strategy": "BREAKOUT",
    }
    monkeypatch.setattr(
        journal, "load_frozen_candidates",
        lambda *_args, **_kwargs: [({"capture_id": CAPTURE_ID}, sample)],
    )
    monkeypatch.setattr(
        journal, "assess_frozen_candidate",
        lambda *_args, **_kwargs: {"category": "LOCAL_VALIDATED"},
    )

    class FakeEvaluator:
        def __init__(self, _market_db):
            pass

        def evaluate_sample(self, *, sample, spec):
            assert sample["sample_index"] == 0
            assert spec["execution_mode"] == "PRODUCTION_POLICY"
            return {
                "virtual_execution": {
                    "execution_status": "CLOSED",
                    "entry_date": "2026-10-28",
                    "entry_price": 100.0,
                    "exit_date": "2026-10-30",
                    "exit_price": 110.0,
                    "exit_reason": "TARGET_1",
                    "gross_return_pct": 10.0,
                    "net_return_pct": None,
                    "cost_assumption_status": "UNSPECIFIED",
                },
            }

    monkeypatch.setattr(journal, "ProspectiveEvaluator", FakeEvaluator)
    before_sim, before_market = digest(sim), digest(market)
    result = journal.virtual_execution_for_sample(
        sim, market, capture_id=CAPTURE_ID, sample_index=0,
    )
    assert result["status"] == "READY"
    assert result["virtual_execution"]["execution_status"] == "CLOSED"
    assert result["virtual_execution"]["net_return_pct"] is None
    assert result["db_writes"] == 0
    assert result["external_provider_calls"] == 0
    assert digest(sim) == before_sim
    assert digest(market) == before_market


def test_lazy_virtual_replay_does_not_create_trade_for_non_entry_candidate(tmp_path, monkeypatch):
    sim, market = fixture(tmp_path)
    sample = {"sample_index": 0, "action": "WAIT"}
    monkeypatch.setattr(
        journal, "load_frozen_candidates",
        lambda *_args, **_kwargs: [({"capture_id": CAPTURE_ID}, sample)],
    )
    monkeypatch.setattr(
        journal, "assess_frozen_candidate",
        lambda *_args, **_kwargs: {"category": "LOCAL_VALIDATED"},
    )
    result = journal.virtual_execution_for_sample(
        sim, market, capture_id=CAPTURE_ID, sample_index=0,
    )
    assert result["status"] == "READY"
    assert result["virtual_execution"]["execution_status"] == "NOT_EXECUTED"
    assert result["db_writes"] == 0


def test_capture_paper_review_counts_entry_only_and_sizes_integer_shares(tmp_path, monkeypatch):
    from app.prospective import capture_paper_review as review
    sim, market = fixture(tmp_path)
    monkeypatch.setattr(review, "assess_frozen_candidate",
                        lambda *_: {"category": "LOCAL_VALIDATED"})
    calls = []
    class Evaluator:
        def __init__(self, path):
            assert path == market
            self.market = prospective_evaluation.ReadOnlyMarketEvidence(path)
        def evaluate_sample(self, *, sample, spec):
            assert self.market._conn.in_transaction
            calls.append(sample["action"])
            assert spec["round_trip_cost_pct"] == 0.3
            assert spec["max_holding_days"] == 5
            return {"available_trading_days": 3, "evaluated_through": "2026-10-30",
                    "strategy_plan": {"valid_ohlc_days": 3},
                    "virtual_execution": {"execution_status": "CLOSED", "entry_price": 13000,
                        "entry_date": "2026-10-28", "exit_date": "2026-10-30",
                        "exit_price": 14300, "exit_reason": "TARGET_1", "holding_days": 3,
                        "cost_assumption_status": "APPLIED", "gross_return_pct": 10,
                        "net_return_pct": 9.7}}
    monkeypatch.setattr(review, "ProspectiveEvaluator", Evaluator)
    before = digest(sim), digest(market)
    result = review.review_capture(sim, market, capture_id=CAPTURE_ID, holding_days=5)
    assert result["status"] == "READY"
    assert calls == ["ENTRY_CANDIDATE"]
    entry, watch = result["rows"]
    assert entry["shares"] == 76
    assert entry["principal_won"] == 988000
    assert entry["net_pnl_won"] == 95836
    assert entry["release_timing"] == "AFTER_ASSUMED_ENTRY"
    assert watch["status"] == "NOT_EXECUTED" and "net_pnl_won" not in watch
    summary = result["summary"]
    assert summary["realized_net_pnl_won"] == 95836
    assert summary["closed_count"] == summary["non_entry_count"] == 1
    assert summary["closed_win_rate_pct"] == 100
    assert result["portfolio_simulated"] is False
    assert before == (digest(sim), digest(market))
    assert "do-not-export" not in json.dumps(result)


def test_paper_review_keeps_censored_and_missing_out_of_realized_results():
    from app.prospective import capture_paper_review as review
    execution = {"execution_status": "CLOSED", "exit_reason": "END_OF_DATA",
                 "entry_price": 10000, "gross_return_pct": -5, "net_return_pct": -5.3,
                 "cost_assumption_status": "APPLIED"}
    row = review._amounts(execution, 1000000)
    assert row["status"] == "CENSORED"
    assert row["exit_price"] is None
    assert row["net_pnl_won"] == -53000
    result = review._summary([{"action": "ENTRY_CANDIDATE", **row},
        {"action": "ENTRY_CANDIDATE", "status": "NOT_EVALUATED"},
        {"action": "WAIT", "status": "NOT_EXECUTED"}])
    assert result["realized_net_pnl_won"] is None
    assert result["closed_win_rate_pct"] is None
    assert result["open_mark_net_pnl_won"] == -53000
    assert result["unverified_count"] == result["non_entry_count"] == 1
    assert review._amounts({**execution, "entry_price": 2000000}, 1000000)["reason"] == "BUDGET_BELOW_ONE_SHARE"
    assert review._amounts({**execution, "net_return_pct": None}, 1000000)["status"] == "NOT_EVALUATED"
