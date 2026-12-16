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
