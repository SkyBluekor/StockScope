from contextlib import closing
from copy import deepcopy
from pathlib import Path
import runpy
import shutil
import sqlite3
from types import SimpleNamespace

import pytest

from app.jev.prospective_incremental_s22 import _db
from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchError
from app.simulation.research_shadow_observation import shadow_report
from app.simulation import research_shadow_portfolio as portfolio
from tools.data.research_pair_p4 import _input_hash, _trim_snapshot


def setup(tmp_path):
    helpers = runpy.run_path(str(Path(__file__).with_name("test_p4_research_shadow_observation.py")))
    db, dates, raw = helpers["fixture"](tmp_path)
    manifest, at = helpers["linked_manifest_and_records"](dates, raw)
    record = at(0)
    pins = tuple(SimpleNamespace(metadata=lambda a=a: {"id": a}, operating_strategy_keys={"x"})
                 for a in ("baseline", "candidate"))
    for arm, pin in zip(("baseline", "candidate"), pins):
        record[arm].update(policy=pin.metadata(), exit_mapping_hash="mapping")
        record[arm]["candidates"][0]["rank"] = 1
    record["input_hash"] = _input_hash(db, record["signal_date"], allow_later_rows=True)
    record["record_hash"] = digest_json({k: v for k, v in record.items() if k != "record_hash"})
    return db, dates, manifest, record, pins


def run(db, dates, manifest, records, pins, *, n=20, hash_reader=None, mapping_hash="mapping", observation=None):
    observation = observation or shadow_report(manifest, records, db, dates[n], 0)
    with closing(_db(db)) as conn:
        return portfolio.evaluate_shadow_portfolio(manifest, records, observation, conn,
            capital=15000, pins=pins, registry=None, mapping_hash=mapping_hash,
            scanner_factory=lambda signal: None,
            input_hash_reader=hash_reader or (lambda day: _input_hash(db, day, allow_later_rows=True)))


def test_prefix_hash_matches_trimmed_copy_and_default_stays_strict(tmp_path):
    db, dates, manifest, record, pins = setup(tmp_path)
    day = dates[5].isoformat()
    before = db.read_bytes()
    with pytest.raises(ResearchError):
        _input_hash(db, day)
    trimmed = tmp_path / "trimmed.db"
    shutil.copyfile(db, trimmed)
    _trim_snapshot(trimmed, day)
    assert _input_hash(trimmed, day) == _input_hash(db, day, allow_later_rows=True)
    assert db.read_bytes() == before


def test_actual_no_entry_and_maturity_scope(tmp_path):
    db, dates, manifest, record, pins = setup(tmp_path)
    before = db.read_bytes()
    report = run(db, dates, manifest, [record], pins)
    assert report["status"] == "HYPOTHETICAL_COMPARISON_AVAILABLE"
    assert report["mature_signal_dates"] == [dates[0].isoformat()]
    assert report["recent_immature_signal_dates"] == [d.isoformat() for d in dates[1:20]]
    assert report["arms"]["baseline"]["states"] == {"NOT_ENTRY_CANDIDATE": 1}
    assert report["arms"]["baseline"]["final_equity"] == 15000
    assert report["hypothetical_net_delta_pp"] == 0
    assert report["verified_net_delta_pp"] is None
    assert report["production_change_allowed"] is False
    assert report["decision"] == "INSUFFICIENT_VERIFIED_EVIDENCE"
    assert db.read_bytes() == before


def test_mature_capture_missing_and_pending_not_cash(tmp_path):
    db, dates, manifest, record, pins = setup(tmp_path)
    pending = run(db, dates, manifest, [record], pins, n=19)
    assert pending["arms"]["baseline"]["reason"] == "NO_MATURE_SIGNAL_DAYS"
    missing = run(db, dates, manifest, [], pins)
    assert missing["arms"]["baseline"]["reason"] == "MISSING_MATURE_CAPTURE"
    assert missing["missing_mature_capture_dates"] == [dates[0].isoformat()]
    assert missing["hypothetical_net_delta_pp"] is None
    changed = run(db, dates, manifest, [record], pins, hash_reader=lambda day: "changed")
    assert changed["days"][0]["reason"] == "FROZEN_INPUT_CHANGED"
    assert changed["arms"]["baseline"]["reason"] == "SIGNAL_DAY_UNAVAILABLE"
    assert changed["hypothetical_net_delta_pp"] is None


def test_engine_rows_flow_into_existing_capital_allocator(tmp_path, monkeypatch):
    db, dates, manifest, record, pins = setup(tmp_path)
    seen = []
    def fake_simulate(conn, scanner, pin, candidate, signal, endpoint, cost, registry):
        seen.append((pin.metadata()["id"], candidate["ticker"], signal, endpoint))
        return {"status": "HYPOTHETICAL_CLOSED", "trade": {
            "signal_date": signal.isoformat(), "entry_date": dates[1].isoformat(),
            "exit_date": dates[3].isoformat(), "entry_price": 100,
            "exit_price": 110 if candidate["ticker"] == "005930" else 90}}
    monkeypatch.setattr(portfolio, "simulate_candidate", fake_simulate)
    report = run(db, dates, manifest, [record], pins)
    assert len(seen) == 2 and all(v[2:] == (dates[0], dates[20]) for v in seen)
    assert report["arms"]["baseline"]["final_equity"] == 15100
    assert report["arms"]["candidate"]["final_equity"] == 14900
    assert report["hypothetical_net_delta_pp"] < 0
    assert report["hypothetical_drawdown_delta_pp"] > 0
    assert report["arms"]["baseline"]["events"][0]["quantity"] == 10
    assert report["verified_max_drawdown_pct"] is None


def test_policy_and_observation_integrity_fail_closed(tmp_path):
    db, dates, manifest, record, pins = setup(tmp_path)
    with pytest.raises(ResearchError):
        run(db, dates, manifest, [record], pins, mapping_hash="wrong")
    obs = shadow_report(manifest, [record], db, dates[20], 0)
    bad = deepcopy(obs)
    bad["cost"]["round_trip_cost_pct"] = 1
    with pytest.raises(ResearchError):
        run(db, dates, manifest, [record], pins, observation=bad)
