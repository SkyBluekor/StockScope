from datetime import date
import sqlite3

from app.prospective import capture_paper_review as paper


def _fixture(tmp_path):
    simulation = tmp_path / "sim.db"
    market = tmp_path / "market.db"
    market.touch()
    with sqlite3.connect(simulation) as conn:
        conn.execute("""CREATE TABLE prospective_capture_run (
            id TEXT, status TEXT, actual_data_date TEXT, created_at TEXT,
            completed_at TEXT, market_scope TEXT, returned_candidate_count INTEGER)""")
        conn.executemany("INSERT INTO prospective_capture_run VALUES (?,?,?,?,?,?,?)", [
            ("a", "COMPLETE", "2026-01-03", "2026-01-03T00:00:00+00:00",
             "2026-01-03T00:10:00+00:00", "ALL", 1),
            ("b", "COMPLETE", "20260102", "2026-01-02T00:00:00+00:00",
             "2026-01-02T00:10:00+00:00", "ALL", 1),
            ("c", "COMPLETE", "2025-10-01", "2025-10-01T00:00:00+00:00",
             "2025-10-01T00:10:00+00:00", "ALL", 1),
            ("bad", "COMPLETE", None, "", "", "ALL", 1),
            ("running", "RUNNING", "2026-01-03", "", "", "ALL", 1),
        ])
    return simulation, market


def _review(simulation, market, *, capture_id, **kw):
    with sqlite3.connect(simulation) as conn:
        conn.row_factory = sqlite3.Row
        row = dict(conn.execute("SELECT * FROM prospective_capture_run WHERE id=?", (capture_id,)).fetchone())
    return {"status": "READY", "capture": row, "rows": [{
        "sample_index": 0, "market": "KOSPI", "ticker": "005930", "strategy": "trend",
        "action": "ENTRY_CANDIDATE", "status": "CLOSED", "principal_won": 1000000,
        "net_pnl_won": 10000 if capture_id == "a" else -5000,
        "exit_reason": "TARGET_1" if capture_id == "a" else "STOP",
        "release_timing": "BEFORE_ASSUMED_ENTRY" if capture_id == "a" else "AFTER_ASSUMED_ENTRY",
    }]}


def test_series_pages_and_excludes_late_release(tmp_path, monkeypatch):
    simulation, market = _fixture(tmp_path)
    monkeypatch.setattr(paper, "review_capture", _review)
    before = simulation.read_bytes()
    common = dict(reference_date=date(2026, 1, 4), window_days=7)
    result = paper.review_capture_series(simulation, market, **common)
    assert result["status"] == "READY"
    assert result["coverage"]["capture_total"] == 2
    assert result["coverage"]["invalid_capture_date_count"] == 1
    assert result["summary"]["realized_net_pnl_won"] == 5000
    assert result["timing_eligible_summary"]["realized_net_pnl_won"] == 10000
    assert result["repeated_entry_signal_count"] == 1
    assert result["portfolio_simulated"] is False
    assert [r["capture_id"] for r in result["rows"]] == ["a", "b"]
    assert [r["timing_eligible"] for r in result["rows"]] == [True, False]
    page = paper.review_capture_series(simulation, market, limit=1, **common)
    assert page["coverage"]["next_offset"] == 1
    next_page = paper.review_capture_series(simulation, market, limit=1, offset=1, **common)
    assert next_page["coverage"]["next_offset"] is None
    assert next_page["timing_eligible_summary"]["realized_net_pnl_won"] is None
    assert simulation.read_bytes() == before


def test_series_retains_failed_capture_without_zero_return(tmp_path, monkeypatch):
    simulation, market = _fixture(tmp_path)
    monkeypatch.setattr(paper, "review_capture", lambda *a, **kw: {"status": "SOURCE_UNAVAILABLE"})
    result = paper.review_capture_series(simulation, market, reference_date=date(2026, 1, 4), window_days=7)
    assert result["coverage"]["failed_capture_count"] == 2
    assert result["rows"] == []
    assert result["summary"]["realized_net_pnl_won"] is None
    assert paper.review_capture_series(simulation, market, limit=11)["status"] == "INVALID_QUERY"



def test_fixed_start_series_keeps_old_capture_as_reference_advances(tmp_path, monkeypatch):
    simulation, market = _fixture(tmp_path)
    monkeypatch.setattr(paper, "review_capture", _review)
    common = dict(fixed_start=date(2026,1,2),window_days=7)
    first = paper.review_capture_series(simulation,market,reference_date=date(2026,1,4),**common)
    later = paper.review_capture_series(simulation,market,reference_date=date(2026,2,1),**common)
    assert first["coverage"]["capture_total"]==later["coverage"]["capture_total"]==2
    assert later["assumptions"]["window_start"]=="2026-01-02"
    assert paper.review_capture_series(simulation,market,reference_date=date(2026,1,4),fixed_start=date(2026,1,5))["status"]=="INVALID_QUERY"
