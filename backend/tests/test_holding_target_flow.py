from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from app.holdings import target_flow as flow
from app.market.kst import SEOUL_TZ
from app.quotes.models import QuoteCacheKey
from tests.test_screen_study import history


def test_forward_windows_exclude_incomplete_days_and_missing_sessions(tmp_path):
    path = tmp_path / "history.db"
    days = history(path)
    rows = flow.outcomes(path, "KOSPI", "000000", days[0], days[20])
    assert [r["n"] for r in rows] == [1, 3, 5, 10]
    assert rows[0]["next_open"] == 100
    assert flow.outcomes(path, "KOSPI", "000000", days[0], days[21])[-1]["n"] == 20
    assert not flow.outcomes(path, "KOSPI", "000000", days[0], days[0])
    assert not flow.outcomes(path, "KOSPI", "000005", days[0], days[-1])
    assert flow.daily(path, "KOSPI", "000000", days[-1], 90)["date_to"] == days[-2]
    assert flow.daily(path, "KOSPI", "000000", days[-1], 91) is None


@pytest.fixture
def fixture(monkeypatch, tmp_path):
    key = QuoteCacheKey("real", "fixture", "KOSPI", "005930", "INTEGRATED")
    stock = SimpleNamespace(id="stock", market=key.market, ticker=key.ticker)
    now = datetime(2026, 12, 29, 10, 3, tzinfo=SEOUL_TZ)
    quote = SimpleNamespace(received_at=now, provider_timestamp=None, transport="REST",
                            environment="real", venue=key.venue, market=key.market,
                            ticker=key.ticker, base_price=100)
    session = SimpleNamespace(phase="REGULAR", market_active=True)
    monkeypatch.setattr(flow, "now_kst", lambda: now)
    monkeypatch.setattr(flow.market_session_service, "get_session", lambda: session)
    monkeypatch.setattr(flow.quote_service, "resolve_key", lambda **kw: key)
    monkeypatch.setattr(flow.quote_service.store, "peek_holding_receipt", lambda k: quote)
    monkeypatch.setattr(flow, "store_path", lambda: tmp_path/"absent")
    monkeypatch.setattr(flow.screen, "breadth", lambda *args: {"up": 10, "down": 2, "change": 1})
    calls = []
    def minutes(code, day, cursor, start):
        calls.append((code, day, cursor))
        return [(m,dict(stck_oprc=100,stck_hgpr=105,stck_lwpr=98,
                        stck_prpr=102,cntg_vol=m)) for m in range(start,cursor)] + [(cursor,{})]
    monkeypatch.setattr(flow.screen, "minutes", minutes)
    return stock, quote, session, calls


def test_window_cache_and_latest_completed_bars(fixture):
    stock, quote, session, calls = fixture
    first = flow.read_flow(stock)
    assert flow.read_flow(stock) == first
    assert calls == [("005930", "20261229", 600)]
    assert first["daily"] is None
    assert first["bars"][0]["close"] == 102 and first["bars"][0]["low"] == 98
    assert first["bars"][0]["volume"] == sum(range(595, 600))
    assert first["prior_volume"] == sum(range(590,595))
    assert first["bars"][2]["end"] == "10:00"
    quote.received_at -= timedelta(seconds=20)
    assert flow.read_flow(stock)["status"] == "STALE"
    session.market_active = False
    assert flow.read_flow(stock)["status"] == "PENDING"
    assert len(calls) == 1


def test_missing_bars_are_not_retried_each_tick(fixture,monkeypatch):
    stock, _, _, calls = fixture
    def missing(*a):
        calls.append(1)
        return []
    monkeypatch.setattr(flow.screen, "minutes", missing)
    assert flow.read_flow(stock)["status"] == "GAP"
    assert flow.read_flow(stock)["status"] == "GAP"
    assert len(calls) == 1
