from app.market.service import MarketDataService


def test_market_regime_detects_broad_advance():
    label, note = MarketDataService._market_regime(1.2, 0.9, 0.66)
    assert label == "강한 상승"
    assert "상승" in note


def test_breadth_counts_rows():
    rows = [
        {"change_rate": 1.0},
        {"change_rate": -0.4},
        {"change_rate": 0.0},
        {"change_rate": None},
    ]
    result = MarketDataService._breadth(rows)
    assert result["total"] == 3
    assert result["up"] == 1
    assert result["down"] == 1
    assert result["flat"] == 1


def test_top_turnover_is_sorted_descending():
    rows = [
        {"code": "A", "close": 1, "trade_value": 100},
        {"code": "B", "close": 1, "trade_value": 300},
        {"code": "C", "close": 1, "trade_value": 200},
    ]
    result = MarketDataService._top_turnover(rows, 2)
    assert [row["code"] for row in result] == ["B", "C"]


def test_saved_only_dashboard_never_waits_for_remote_or_labels_local_as_live():
    import asyncio
    from unittest.mock import AsyncMock, Mock

    krx = Mock()
    krx.latest_index_daily = AsyncMock(side_effect=AssertionError("network forbidden"))
    krx.stock_daily = AsyncMock(side_effect=AssertionError("network forbidden"))
    service = MarketDataService(krx, Mock())

    def saved(as_of):
        return {
            market: (
                {"date": "20261204", "requested_date": "20261210", "fallback_used": True,
                 "main_index": {"name": market, "close": 100, "change_rate": -1},
                 "rows": [{"name": market, "close": 100, "change_rate": -1}]},
                {"date": "20261204", "rows": [{"code": "005930", "change_rate": -1,
                                              "close": 100, "trade_value": 1000}]},
            ) for market in ("KOSPI", "KOSDAQ")
        }

    service._saved_market = saved
    result = asyncio.run(service.market_dashboard(saved_only=True))
    assert result["data_date"] == "20261204"
    assert result["data_freshness"]["status"] == "FALLBACK"
    assert "저장" in result["data_freshness"]["message"]
    assert result["data_freshness"]["aggregate_available"] is True
    assert all(s["source"] == "저장된 KRX 일봉" for s in result["market_sessions"].values())
    krx.latest_index_daily.assert_not_awaited()
    krx.stock_daily.assert_not_awaited()
