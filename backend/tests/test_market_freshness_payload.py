import pytest

from app.backtest.market_store import HistoricalMarketStore
from app.market.providers import KrxProvider
from app.market.service import MarketDataService


class FakeKrx:
    async def latest_index_daily(self, market, as_of=None):
        return {
            "date": "20260907",
            "requested_date": "20260908",
            "fallback_used": True,
            "main_index": {"name": "코스피" if market == "KOSPI" else "코스닥", "change_rate": 1.0},
            "rows": [],
        }

    async def stock_daily(self, market, bas_date, code=None):
        return {"rows": [], "count": 0, "date": str(bas_date)}


class FakeDart:
    pass


@pytest.mark.asyncio
async def test_dashboard_explains_fallback_reason():
    result = await MarketDataService(FakeKrx(), FakeDart()).market_dashboard()

    assert result["fallback_used"] is True
    assert result["data_freshness"]["status"] == "FALLBACK"
    assert "2026.09.08" in result["data_freshness"]["message"]
    assert "2026.09.07" in result["data_freshness"]["message"]
    assert "5분" in result["data_freshness"]["retry_note"]


class MixedDateKrx(FakeKrx):
    async def latest_index_daily(self, market, as_of=None):
        result = await super().latest_index_daily(market, as_of)
        result["date"] = "20260908" if market == "KOSPI" else "20260907"
        result["main_index"] = {"name": market, "close": 3000, "change_rate": 1.0}
        return result

    async def stock_daily(self, market, bas_date, code=None):
        return {"date": bas_date, "rows": [{"code": "005930", "close": 100,
                "change_rate": 1.0, "trade_value": 100000}], "count": 1}


@pytest.mark.asyncio
async def test_dashboard_never_combines_different_sessions():
    result = await MarketDataService(MixedDateKrx(), FakeDart()).market_dashboard()
    assert result["market_sessions"]["KOSPI"]["index_date"] == "20260908"
    assert result["market_sessions"]["KOSDAQ"]["index_date"] == "20260907"
    assert result["market_sessions"]["KOSPI"]["breadth"]["up"] == 1
    assert result["data_freshness"]["aggregate_available"] is False
    assert result["data_freshness"]["aggregate_reason"] == "MARKET_DATE_MISMATCH"
    assert result["market"]["regime"] == "판단 보류"
    assert result["top_turnover"] == result["strong_groups"] == []


@pytest.mark.asyncio
async def test_dashboard_aggregate_available_when_same_session():
    class SameDateKrx(MixedDateKrx):
        async def latest_index_daily(self, market, as_of=None):
            result = await super().latest_index_daily(market, as_of)
            result["date"] = "20260907"
            return result
    result = await MarketDataService(SameDateKrx(), FakeDart()).market_dashboard()
    assert result["data_freshness"]["aggregate_available"] is True
    assert result["market"]["breadth"]["total"] == 2
    assert len(result["top_turnover"]) == 2


@pytest.mark.asyncio
async def test_dashboard_missing_stock_evidence_is_not_neutral_market():
    result = await MarketDataService(FakeKrx(), FakeDart()).market_dashboard()
    assert result["data_freshness"]["aggregate_available"] is False
    assert result["market_sessions"]["KOSPI"]["breadth"] is None
    assert result["market"]["regime"] == "판단 보류"


@pytest.mark.asyncio
async def test_dashboard_and_history_use_saved_eod_when_krx_is_unconfigured(tmp_path):
    path = tmp_path / "market.db"
    store = HistoricalMarketStore(path)
    for market in ("KOSPI", "KOSDAQ"):
        for day in ("20260907", "20260908"):
            store.put_stock_day(market, day, [{"code": "005930", "change_rate": 1.0}], stable=True)
            store.put_index_day(market, day, {"name": market, "close": 3000, "change_rate": 1.0}, stable=True)
    store.put_index_day("KOSPI", "20260909", {"name": "KOSPI", "close": 9999}, stable=True)
    service = MarketDataService(KrxProvider(None), FakeDart(), market_db=path)

    dashboard = await service.market_dashboard("2026-09-09")
    assert dashboard["data_date"] == "20260908"
    assert dashboard["data_freshness"]["aggregate_available"] is True
    assert dashboard["indices"]["kospi"]["close"] == 3000
    assert dashboard["market_sessions"]["KOSDAQ"]["source"] == "저장된 KRX 일봉"
    history = await service.market_history("2026-09-07", points=3)
    assert [row["date"] for row in history["kospi"]] == ["20260907"]
