from __future__ import annotations

import asyncio
from datetime import date
from pathlib import Path
import runpy

from app.backtest import scanner as scanner_module
from app.backtest.market_store import HistoricalMarketStore
from app.backtest.scanner import StockScannerService
from app.prospective.scanner_observer import ObservedStockScannerService
from tools.data.p0_02_offline_scanner_replay import OfflineKrx, prohibit_external_connections


def test_observer_preserves_real_scanner_results_and_counts(tmp_path, monkeypatch):
    helper = runpy.run_path(str(Path(__file__).parent / "test_p0_02_offline_scanner_replay.py"),
                            run_name="p1_fixture")
    as_of = date(2026, 10, 21)
    db = helper["_db"](tmp_path / "market.db", complete=True, as_of=as_of)
    monkeypatch.setattr(StockScannerService, "CACHE_ROOT", tmp_path / "cache")
    monkeypatch.setattr(scanner_module, "write_scanner_reproducibility_audit", lambda **_: {"written": False})
    before = StockScannerService(OfflineKrx(as_of), market_store=HistoricalMarketStore(db))
    observed = ObservedStockScannerService(OfflineKrx(as_of), market_store=HistoricalMarketStore(db))
    kw = {"market_scope": "ALL", "as_of_date": as_of.isoformat(), "force_refresh": True}
    with prohibit_external_connections() as blocked:
        expected = asyncio.run(before.run(**kw))
        actual = asyncio.run(observed.run(**kw))
    assert not blocked
    for key in ("candidates", "more_candidates", "summary", "input_fingerprint", "partial_data"):
        assert actual[key] == expected[key]
    assert observed.decision_ledger is not None
    ledger = observed.decision_ledger
    assert ledger["population_count"] == 2
    assert sum(ledger["role_counts"].values()) == actual["summary"]["universe_total"]
    assert ledger["returned_count"] == len(actual["candidates"]) + len(actual["more_candidates"])
    assert isinstance(observed.market_store, HistoricalMarketStore)


def test_budget_exploration_keeps_unreturned_eligible_rows_separate():
    from copy import deepcopy
    from app.prospective.scanner_observer import _exploration_rows

    scanner = StockScannerService(OfflineKrx(date(2026, 10, 21)))
    base = dict(market="KOSPI", name="fixture", latest_date="20261021",
                current_price=4250, quick_score=70, quick_current={"status": "READY"})
    quick = [
        dict(base, code="100001"),
        dict(base, code="100002"),
        dict(base, code="100003", current_price=None),
        dict(base, code="100004", quick_current={"status": "NOT_READY"}),
        dict(base, code="100005", latest_date="20261019"),
        dict(base, code="100006", quick_score=80, quick_current={"status": "BLOCKED"}),
        dict(base, code="100007"),
    ]
    result = {"requested_as_of": "2026-10-21", "candidates": quick[:1], "more_candidates": quick[-1:]}
    before = deepcopy(quick)
    extras = _exploration_rows(scanner, quick, result)
    assert [row["code"] for row in extras] == ["100006", "100002"]
    assert "보류" in extras[0]["action_label"]
    assert all("priority" not in row and "quick_current" not in row for row in extras)
    assert quick == before


def test_extended_review_does_not_change_the_frozen_sample(tmp_path, monkeypatch):
    import sqlite3

    helper = runpy.run_path(str(Path(__file__).parent / "test_p0_02_offline_scanner_replay.py"),
                            run_name="expanded_fixture")
    as_of = date(2026, 10, 21)
    db = helper["_db"](tmp_path / "market.db", complete=True, as_of=as_of)
    with sqlite3.connect(db) as con:
        for code in ("101010", "101011"):
            con.execute("""INSERT INTO stock_daily SELECT market,bas_dd,?,
                           replace(row_json,'005930',?) FROM stock_daily WHERE stock_code='005930'""",
                        (code, code))
    monkeypatch.setattr(StockScannerService, "CACHE_ROOT", tmp_path / "cache")
    monkeypatch.setattr(StockScannerService, "QUICK_LIMIT_PER_MARKET", 1)
    monkeypatch.setattr(scanner_module, "write_scanner_reproducibility_audit", lambda **_: {"written": False})
    scanner = ObservedStockScannerService(OfflineKrx(as_of), market_store=HistoricalMarketStore(db))
    progress = []
    kw = dict(market_scope="ALL", as_of_date=as_of.isoformat(), force_refresh=True, progress=progress.append)
    with prohibit_external_connections() as blocked:
        baseline = asyncio.run(scanner.run(**kw))
        assert scanner.expanded_review is None
        ledger = scanner.decision_ledger
        scanner.expand_review = True
        progress.clear()
        result = asyncio.run(scanner.run(**kw))
    assert not blocked
    assert scanner.expanded_review["additional_scanned"] == 2
    assert scanner.expanded_review["reserve"]["scanned"] == 2
    assert scanner.decision_ledger == ledger and ledger is not None
    assert progress[-1]["stage"] == "scanner_complete"
    assert "expanded_review" not in result
    for key in ("candidates", "more_candidates", "summary", "input_fingerprint"):
        assert result[key] == baseline[key]


def test_extended_review_only_includes_unique_ready_verified_strategies(monkeypatch):
    scanner = ObservedStockScannerService(OfflineKrx(date(2026, 10, 21)))
    scanner._review_context = {}
    scanner._quick_inputs = []
    base = dict(market="KOSPI", name="fixture", latest_date="20261021", current_price=4250,
                quick_current={"status": "READY", "total": 6, "passed": 6})
    quick = [dict(base, code=str(100000 + i)) for i in range(6)]
    scanner._quick_results = quick + [quick[1], dict(base, code="100006", latest_date="20261020"),
                                     dict(base, code="100007", quick_current={"status": "BLOCKED"})]
    result = {"requested_as_of": "2026-10-21", "candidates": quick[:1], "more_candidates": []}

    async def evidence(self, *, candidates, **_):
        assert [r["code"] for r in candidates] == [r["code"] for r in quick[1:]]
        for r, status in zip(candidates, ["GOOD", "FAIR", "WEAK", "INSUFFICIENT", "GOOD"]):
            r["historical_evidence"] = dict(status=status, verified=r["code"] != "100005",
                                            sample_sufficient=status != "INSUFFICIENT")

    monkeypatch.setattr(StockScannerService, "_attach_three_year_historical_evidence", evidence)
    asyncio.run(scanner._expand(result, None))
    review = scanner.expanded_review
    assert [r["code"] for r in review["candidates"]] == ["100001", "100002"]
    assert (review["checked"], review["ready"], review["weak"], review["insufficient"]) == (6, 5, 1, 2)
    assert all(row["review_tier"] == "READY" for row in review["candidates"])
    assert all("internal_rank" not in row and "priority" not in row for row in review["candidates"])


def test_reserve_is_separate_diverse_and_fails_independently(monkeypatch):
    scanner = ObservedStockScannerService(OfflineKrx(date(2026, 10, 21)))
    base = dict(market="KOSPI", name="fixture", latest_date="20261021", current_price=4250,
                quick_current={"status": "READY", "total": 6, "passed": 6})
    quick = [dict(base, code=str(100000 + i), quick_strategy=st)
             for i, st in enumerate(["breakout", "breakout", "pullback", "watch"])]
    scanner._quick_results = quick[:1]
    result = {"requested_as_of": "2026-10-21", "candidates": [], "more_candidates": []}
    failed = False

    async def next_pool(progress, *, reserve):
        if reserve and failed:
            raise ValueError("fixture failure")
        return (quick, 4) if reserve else ([], 0)

    async def evidence(self, *, candidates, **_):
        for row in candidates:
            status = "WEAK" if row["code"] == "100003" else "FAIR"
            row["historical_evidence"] = dict(status=status, verified=True, sample_sufficient=True)

    monkeypatch.setattr(scanner, "_next_pool", next_pool)
    monkeypatch.setattr(StockScannerService, "_attach_three_year_historical_evidence", evidence)
    asyncio.run(scanner._expand(result, None))
    assert [r["code"] for r in scanner.expanded_review["candidates"]] == ["100000"]
    assert [r["code"] for r in scanner.expanded_review["reserve"]["candidates"]] == ["100002", "100001"]
    failed = True
    asyncio.run(scanner._expand(result, None))
    assert scanner.expanded_review["reserve"]["failed"]
    assert [r["code"] for r in scanner.expanded_review["candidates"]] == ["100000"]
