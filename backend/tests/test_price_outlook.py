from datetime import date

import pytest
from fastapi import HTTPException

from app.api import data_sources
from app.market import outlook


@pytest.fixture(autouse=True)
def reset_models():
    outlook.compare.cache_clear()
    yield
    outlook.compare.cache_clear()


def test_session_breaks_skip_confirmed_closures_only():
    dates = ["2026-10-02", "2026-10-06", "2026-10-08", "2026-10-12"]
    assert outlook.breaks([{"date": d} for d in dates]) == ["2026-10-08"]
    assert outlook.breaks([{"date": "2026-10-09"}, {"date": "2026-10-12"}]) == [
        "2026-10-09", "2026-10-12"
    ]


def test_insufficient_history_and_invalid_values():
    assert outlook.compare((20.,)*220, 20) == {"status": "INSUFFICIENT", "required": 221}
    for prices, horizon in [((20.,), 11), ((20., 0.), 5), ((float("nan"),), 5)]:
        with pytest.raises(ValueError):
            outlook.compare(prices, horizon)


def test_walk_forward_targets_end_at_origin(monkeypatch):
    prices = tuple(float(n) for n in range(100, 190))
    sizes = []

    def check(features, labels, current):
        assert len(features) == len(labels)
        origin = len(labels) + 19 + 5
        assert labels[-1] == pytest.approx(prices[origin]/prices[origin-5]-1)
        assert current[0] == pytest.approx(prices[origin]/prices[origin-1]-1)
        sizes.append(origin)
        return 0.

    monkeypatch.setattr(outlook, "_tree", check)
    result = outlook.compare(prices, 5)
    assert sizes == [74, 79, 84, 89]
    assert result["trials"] == 3
    assert result["models"][0]["error"] == pytest.approx(sum(500/p for p in [179,184,189])/3)
    assert result["models"][-1]["estimate"] == 189
    assert outlook.compare(prices, 5) == result and len(sizes) == 4


def test_models_work_without_optional_dependency(monkeypatch):
    def missing(*args):
        raise ImportError()

    monkeypatch.setattr(outlook, "_tree", missing)
    result = outlook.compare((12000.,)*252, 10)
    assert result["trials"] == 12
    assert [m["model"] for m in result["models"]] == ["flat", "median", "similar"]
    assert all(m["error"] == 0 and m["estimate"] == 12000 for m in result["models"])


def test_model_endpoint_cuts_off_after_gap_and_before_future(monkeypatch):
    bars = [{"date": f"2026-12-0{n}", "close": n*100} for n in range(1, 5)]
    monkeypatch.setattr(data_sources, "stock_chart", lambda *args: {
        "bars": bars, "session_breaks": ["2026-12-02", "2026-12-04"]})
    monkeypatch.setattr(data_sources, "compare", lambda p, d: {"series": p})
    run = data_sources.outlook_models
    assert run("000001", "KOSPI", date(2026,12,3), 5)["series"] == (200.,300.)
    for day, horizon, status in [(5,5,409), (3,9,422)]:
        with pytest.raises(HTTPException) as exc:
            run("000001", "KOSPI", date(2026,12,day), horizon)
        assert exc.value.status_code == status


def test_extended_outlook_uses_only_confirmed_local_days(tmp_path, monkeypatch):
    import json
    import sqlite3
    from datetime import timedelta

    database = tmp_path / "history.db"
    days = [date(2023, 1, 2) + timedelta(days=i) for i in range(1064)]
    days = [day for day in days if day.weekday() < 5]
    assert len(days) == 760
    omitted = days[-5]
    with sqlite3.connect(database) as conn:
        conn.executescript("""
            CREATE TABLE stock_daily(market, bas_dd, stock_code, row_json);
            CREATE TABLE day_status(market, bas_dd, kind, status);
        """)
        for day in days:
            key = day.strftime("%Y%m%d")
            row = dict(date=day.isoformat(), open=100, high=105, low=90, close=102, volume=50)
            conn.execute("INSERT INTO stock_daily VALUES ('KOSPI', ?, '000001', ?)",
                         (key, json.dumps(row)))
            conn.execute("INSERT INTO day_status VALUES ('KOSPI', ?, 'stock', ?)",
                         (key, "missing" if day == omitted else "data"))
    conn.close()
    monkeypatch.setenv("STOCKSCOPE_MARKET_STORE_DB", str(database))
    before = database.read_bytes()
    chart = data_sources.stock_chart("000001", "KOSPI", "3y")
    assert chart["count"] == chart["requested_bars"] == 756
    assert chart["from_date"] == days[3].isoformat()
    assert chart["to_date"] == days[-1].isoformat()
    assert omitted.isoformat() not in {row["date"] for row in chart["bars"]}
    assert days[-4].isoformat() in chart["session_breaks"]
    assert data_sources.stock_chart("000001", "KOSPI", "1y")["count"] == 252
    assert database.read_bytes() == before


def test_christmas_and_year_end_do_not_reset_lookback_but_missing_sessions_do():
    days = ["2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-04"]
    bars = [{"date": day} for day in days]
    assert outlook.breaks(bars) == []
    assert outlook.breaks(bars[:1] + bars[2:]) == ["2026-12-29"]
    assert outlook.breaks(bars[:2] + bars[3:]) == ["2026-12-30"]
    assert outlook.breaks([bars[0], {"date": "2026-12-25"}, bars[1]]) == ["2026-12-25", "2026-12-28"]
