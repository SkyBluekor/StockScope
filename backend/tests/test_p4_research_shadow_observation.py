from copy import deepcopy
from datetime import date, timedelta
import json
import sqlite3

import pytest

from app.market.session_calendar_s21 import closure_evidence
from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchError
from app.simulation.research_shadow import VERSION as SHADOW_VERSION
from app.simulation.research_shadow_observation import observe_shadow, shadow_report


def fixture(tmp_path):
    db = tmp_path / "market.db"
    days = []
    d = date(2026, 11, 2)
    while len(days) < 21:
        if closure_evidence(d) is None:
            days.append(d)
        d += timedelta(days=1)
    with sqlite3.connect(db) as c:
        c.executescript("""
        CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT);
        CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT);
        CREATE TABLE stock_daily(market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT);
        """)
        for i, d in enumerate(days):
            dd = d.strftime("%Y%m%d")
            for market, name in (("KOSPI", "코스피"), ("KOSDAQ", "코스닥")):
                c.executemany("INSERT INTO day_status VALUES(?,?,?,?)",
                              [(market, dd, k, "data") for k in ("stock", "index")])
                c.execute("INSERT INTO main_index_daily VALUES(?,?,?)",
                          (market, dd, json.dumps({"date": dd, "name": name, "close": 100+i})))
                for ticker, price in (("005930", 100+2*i), ("000660", 100-i)):
                    row = {"date": dd, "code": ticker, "close": price, "open": price,
                           "high": price+1, "low": price-1, "volume": 100}
                    c.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",
                              (market, dd, ticker, json.dumps(row)))
    def candidate(ticker):
        return {"market": "KOSPI", "ticker": ticker, "group": "TOP", "action": "WAIT",
                "strategy": "x", "risk_warning": False}
    record = {"version": SHADOW_VERSION, "status": "FORWARD_DECISIONS_RECORDED",
              "manifest_id": "m", "manifest_hash": "mh",
              "signal_date": days[0].isoformat(), "recorded_kst_date": days[1].isoformat(),
              "baseline": {"candidates": [candidate("005930")]},
              "candidate": {"candidates": [candidate("000660")]}}
    record["record_hash"] = digest_json(record)
    return db, days, record


def test_incremental_windows_and_readonly(tmp_path):
    db, days, record = fixture(tmp_path)
    before = db.read_bytes()
    frozen = deepcopy(record)
    for n, ready in [(4, ()), (5, ("5",)), (10, ("5", "10")), (20, ("5", "10", "20"))]:
        report = observe_shadow(record, db, days[n], 0.5)
        for h, window in report["calendar_windows"].items():
            a = report["observations"]["baseline"][0]["windows"][h]
            b = report["observations"]["candidate"][0]["windows"][h]
            if h in ready:
                assert window["status"] == "SESSION_WINDOW_READY"
                assert a["status"] == b["status"] == "RAW_OBSERVED"
                assert a["raw_close_pct"] == 2*int(h)
                assert b["raw_close_pct"] == -int(h)
                assert a["scenario"]["status"] == "NOT_ENTRY_CANDIDATE"
            else:
                assert window["status"] == "AWAITING_FUTURE_SESSIONS"
                assert a["status"] == b["status"] == "AWAITING_FUTURE_SESSIONS"
                assert a["raw_close_pct"] is None
        assert report["production_change_allowed"] is False
        assert report["independent_shadow_verified"] is False
    assert db.read_bytes() == before
    assert record == frozen


def test_calendar_gap_preserves_completed_earlier_window(tmp_path):
    db, days, record = fixture(tmp_path)
    with sqlite3.connect(db) as c:
        c.execute("DELETE FROM day_status WHERE market='KOSDAQ' AND bas_dd=?",
                  (days[7].strftime("%Y%m%d"),))
    report = observe_shadow(record, db, days[10], 0)
    assert report["calendar_windows"]["5"]["status"] == "SESSION_WINDOW_READY"
    assert report["calendar_windows"]["10"]["status"] == "CALENDAR_UNVERIFIED"
    assert report["observations"]["baseline"][0]["windows"]["10"]["raw_close_pct"] is None


def test_missing_stock_path_is_not_zero_or_pending(tmp_path):
    db, days, record = fixture(tmp_path)
    with sqlite3.connect(db) as c:
        c.execute("DELETE FROM stock_daily WHERE market='KOSPI' AND stock_code='000660' AND bas_dd=?",
                  (days[3].strftime("%Y%m%d"),))
    report = observe_shadow(record, db, days[5], 0)
    assert report["calendar_windows"]["5"]["status"] == "SESSION_WINDOW_READY"
    window = report["observations"]["candidate"][0]["windows"]["5"]
    assert window["status"] == "PATH_UNAVAILABLE"
    assert window["raw_close_pct"] is None


def test_tamper_and_invalid_boundary_rejected(tmp_path):
    db, days, record = fixture(tmp_path)
    altered = deepcopy(record)
    altered["baseline"]["candidates"][0]["ticker"] = "000660"
    with pytest.raises(ResearchError):
        observe_shadow(altered, db, days[5], 0)
    with pytest.raises(ResearchError):
        observe_shadow(record, db, days[0], 0)
    with pytest.raises(ResearchError):
        observe_shadow(record, db, date.today() + timedelta(days=2), 0)


def linked_manifest_and_records(days, record):
    manifest = {"id": "m", "registered_kst_date": "2026-10-01",
                "criteria": {"holdout_end": (days[0] - timedelta(days=1)).isoformat(),
                             "minimum_signal_days": 10, "minimum_delta_pp": 0.5,
                             "maximum_drawdown_pct": 15}}
    manifest["manifest_hash"] = digest_json({k: v for k, v in manifest.items() if k != "id"})
    def at(i, unchanged=False):
        r = deepcopy(record)
        r.update(manifest_hash=manifest["manifest_hash"], signal_date=days[i].isoformat(),
                 recorded_kst_date=days[i+1].isoformat())
        if unchanged:
            r["candidate"] = deepcopy(r["baseline"])
        r["record_hash"] = digest_json({k: v for k, v in r.items() if k != "record_hash"})
        return r
    return manifest, at


def test_shadow_report_counts_missing_unchanged_and_pending_days(tmp_path):
    db, days, record = fixture(tmp_path)
    manifest, at = linked_manifest_and_records(days, record)
    records = [at(2, unchanged=True), at(0), at(11)]
    before = db.read_bytes()
    report = shadow_report(manifest, records, db, days[10], 0.5)
    assert report["recorded_signal_days"] == 2
    assert report["expected_signal_dates"] == [d.isoformat() for d in days[:10]]
    assert len(report["missing_capture_dates"]) == 8
    assert report["changed_projection_days"] == report["unchanged_projection_days"] == 1
    assert report["excluded_future_decisions"] == 1
    assert report["metrics"]["5"]["paired_raw_days"] == 2
    assert report["metrics"]["5"]["paired_raw_delta_pp"] == -7.5
    assert report["metrics"]["10"]["paired_raw_days"] == 1
    assert report["metrics"]["20"]["paired_raw_days"] == 0
    assert report["coverage"]["20"]["calendar_states"] == {"AWAITING_FUTURE_SESSIONS": 2}
    assert report["decision"] == "INSUFFICIENT_VERIFIED_EVIDENCE"
    assert report["production_change_allowed"] is False
    assert report["report_hash"] == digest_json({k: v for k, v in report.items() if k != "report_hash"})
    assert shadow_report(manifest, records[::-1], db, days[10], 0.5) == report
    assert db.read_bytes() == before
    from tools.data.research_batch_p4 import write_new_report
    out = tmp_path / "shadow-report.json"
    write_new_report(out, report)
    with pytest.raises(FileExistsError):
        write_new_report(out, report)
    assert json.loads(out.read_text(encoding="utf-8")) == report


def test_shadow_report_does_not_claim_coverage_with_calendar_gap(tmp_path):
    db, days, record = fixture(tmp_path)
    manifest, at = linked_manifest_and_records(days, record)
    with sqlite3.connect(db) as c:
        c.execute("DELETE FROM day_status WHERE market='KOSDAQ' AND bas_dd=?",
                  (days[7].strftime("%Y%m%d"),))
    report = shadow_report(manifest, [at(0)], db, days[10], 0)
    assert report["calendar_status"] == "UNRESOLVED"
    assert report["missing_capture_dates"] is None
    assert report["metrics"]["5"]["paired_raw_days"] == 1
    assert report["metrics"]["10"]["paired_raw_days"] == 0
    assert report["coverage"]["10"]["calendar_states"] == {"CALENDAR_UNVERIFIED": 1}


def test_report_rejects_mismatch_duplicates_and_invalid_cost_even_when_empty(tmp_path):
    db, days, record = fixture(tmp_path)
    manifest, at = linked_manifest_and_records(days, record)
    with pytest.raises(ResearchError):
        shadow_report(manifest, [record], db, days[10], 0)
    with pytest.raises(ResearchError):
        shadow_report(manifest, [at(0), at(0)], db, days[10], 0)
    with pytest.raises(ResearchError):
        shadow_report(manifest, [], db, days[10], -1)
    altered = deepcopy(manifest)
    altered["criteria"]["minimum_signal_days"] = 1
    with pytest.raises(ResearchError):
        shadow_report(altered, [], db, days[10], 0)
    empty = shadow_report(manifest, [], db, days[10], 0)
    assert empty["recorded_signal_days"] == 0
    assert len(empty["missing_capture_dates"]) == 10
    assert empty["metrics"]["5"]["paired_raw_delta_pp"] is None
    assert empty["production_change_allowed"] is False
