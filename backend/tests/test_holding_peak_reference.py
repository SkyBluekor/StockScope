from datetime import date
from decimal import Decimal
import json
import sqlite3

from app.holdings import HoldingsCatalog, PositionLifecycleService
from app.holdings.holding_peak_reference import read_peak_references


def _fixture(tmp_path):
    catalog = HoldingsCatalog(tmp_path / "holdings.db")
    catalog.initialize()
    account = catalog.create_position_account(provider="MANUAL", account_kind="MANUAL", display_name="수동")
    life = PositionLifecycleService(catalog)
    opened = life.register_initial_holding(
        market="KOSPI", ticker="005930", name="test", position_account_id=account.id,
        quantity="10", average_price="100", effective_at="2026-09-14T09:00:00+09:00")
    market = tmp_path / "market.db"
    with sqlite3.connect(market) as conn:
        conn.executescript("CREATE TABLE day_status(market,bas_dd,kind,status); CREATE TABLE stock_daily(market,bas_dd,stock_code,row_json);")
        for d, price in [("20260915","120"),("20260916","110")]:
            conn.execute("INSERT INTO day_status VALUES ('KOSPI',?,'stock','data')",(d,))
            conn.execute("INSERT INTO stock_daily VALUES ('KOSPI',?,'005930',?)",(d,json.dumps({"close":price})))
    return catalog, life, opened, market


def test_fixed_basis_peak_and_gap_fail_closed(tmp_path):
    catalog, life, opened, market = _fixture(tmp_path)
    def read():
        with catalog.connection() as conn:
            return read_peak_references(conn,market,opened.stock_id,"KOSPI","005930",cutoff=date(2026,9,16))[0]
    row=read()
    assert row["status"]=="REFERENCE_ONLY"
    assert Decimal(row["peak_return_pct"])==20
    assert Decimal(row["current_return_pct"])==10
    assert Decimal(row["return_decline_percentage_points"])==-10
    assert abs(Decimal(row["drawdown_from_peak_pct"])-Decimal("-8.333333333333333333333333333"))<Decimal("0.00001")
    with sqlite3.connect(market) as conn:
        conn.execute("DELETE FROM stock_daily WHERE bas_dd='20260915'")
    row=read()
    assert row["status"]=="PRICE_PATH_INCOMPLETE"
    assert row["peak_return_pct"] is None
    assert row["unresolved_sessions"]==1
    life.record_sell(position_id=opened.position.id, quantity="1", unit_price="110",effective_at="2026-09-16T09:00:00+09:00")
    assert read()["status"]=="BASIS_UNVERIFIED"
