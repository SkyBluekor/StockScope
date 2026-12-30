"""Isolated ledger and mock-transport tests. No broker connection or live DB."""
from datetime import datetime, timedelta
from decimal import Decimal
import json
import logging
import sqlite3

import httpx
import pytest
from fastapi.testclient import TestClient

from app.holdings.trade_book import KST, sync_trades, trade_book, _path
from app.holdings.performance import HoldingPerformanceService
from app.holdings.read_only_catalog import ReadOnlyHoldingsCatalog
from app.integrations.kis.trades import read_trades, reconcile, TradeReadError
from app.main import app
from tests.test_holdings_plan1_g6_management import _env, T2, T3
from tests.test_holdings_kis_sync_hold1d import _service, _holding, _balance, _settings, env

DAY = datetime.now(KST).date()
D = DAY.strftime("%Y%m%d")
ORDER = dict(ord_dt=D, pdno="005930", sll_buy_dvsn_cd="01", odno="001", ord_gno_brno="3",
             tot_ccld_qty="3", tot_ccld_amt="180000", prdt_name="테스트")
PROFIT = dict(trad_dt=D, pdno="005930", sll_qty="3", sll_amt="180000",
              rlzt_pfls="-30200", fee="50", tl_tax="150")


def test_closed_partial_reopened_and_account_scope(tmp_path):
    c, life, account, opened, market = _env(tmp_path,close="105")
    perf = HoldingPerformanceService(c,market_store_db=market)
    life.record_sell(position_id=opened.position.id,quantity="3",unit_price="85",effective_at=T2)
    partial = trade_book(c,perf)
    assert (partial["realized"],partial["holding"],partial["total"]) == ("-45","35","-10")
    life.record_sell(position_id=opened.position.id,quantity="7",unit_price="102",effective_at=T3)
    other = c.create_position_account(provider="MANUAL",account_kind="MANUAL",display_name="other")
    life.record_buy(monitored_stock_id=opened.stock_id,position_account_id=other.id,quantity="1",
                    unit_price="80",effective_at=T3)
    again = ReadOnlyHoldingsCatalog(c.db_path)
    result = trade_book(again,perf,account.id,limit=1)
    assert result["total"] == "-31" and result["more"] and result["open_count"]==0
    assert result["wins"] == result["losses"] == 1
    assert trade_book(again,perf,other.id)["total"]=="25"
    for i in range(21):
        life.record_buy(monitored_stock_id=opened.stock_id,position_account_id=account.id,quantity="1",
                        unit_price="100",effective_at=f"2026-09-24T13:{i:02}:00+09:00")
    one = trade_book(c,perf,account.id)
    two = trade_book(c,perf,account.id,offset=20)
    assert one["count"]==24 and len(two["items"])==4 and one["realized"]==two["realized"]=="-31"
    assert Decimal(two["total"])==74
    assert not _path(c).exists()


def test_api_period_and_exclusion(tmp_path,monkeypatch):
    c, life, account, opened, market = _env(tmp_path)
    monkeypatch.setenv("STOCKSCOPE_HOLDINGS_DB",str(c.db_path))
    monkeypatch.setenv("STOCKSCOPE_MARKET_STORE_DB",str(market))
    life.record_sell(position_id=opened.position.id,quantity="10",unit_price="110",effective_at=T3)
    client = TestClient(app)
    url = "/api/holdings/trade-book"
    r = client.get(url,params={"start":"2026-09-24","end":"2026-09-24"})
    assert r.status_code == 200 and r.json()["realized"]=="100" and r.json()["holding"] is None
    assert client.get(url,params={"account":"nonexistent"}).status_code == 422
    assert client.get(url,params={"limit":0}).status_code == 422
    assert client.get(url,params={"start":"2026-09-25","end":"2026-09-24"}).status_code==422
    assert client.get(url,params={"end":"2026-09-23"}).json()["count"] == 0


def test_kis_account_match_atomic_revision_and_no_balance_double_count(env):
    c, market = env
    account = _service(c,market,_balance(_holding())).sync().account_id
    _service(c,market,_balance(_holding(quantity="7"))).sync()
    perf=HoldingPerformanceService(c,market_store_db=market)
    assert trade_book(c,perf,account)["realized"] is None
    def run(rows,settings=None):
        sync_trades(c,settings or _settings(),account,DAY,DAY,reader=lambda *_:rows)
        return trade_book(ReadOnlyHoldingsCatalog(c.db_path),perf,account,cfg=_settings())
    baseline=c.db_path.read_bytes()
    rows = reconcile([ORDER,ORDER],[PROFIT],DAY,DAY)
    for _ in range(2):
        result=run(rows)
        assert result["realized"]=="-30200" and result["results"]==1
        assert result["items"][0]["quantity"]=="3" and result["items"][0]["cost"]=="200"
        assert result["items"][0]["revision"]==1 and result["linked"]
        assert "order" not in result["items"][1] and "12345678" not in json.dumps(result)
    with pytest.raises(TradeReadError):
        run([], _settings(kis_account_no="12345679"))
    with pytest.raises(TradeReadError):
        run([], _settings(kis_env="virtual"))
    with pytest.raises(TradeReadError):
        run([])
    assert trade_book(c,perf,account)["realized"]=="-30200"
    changed=run(reconcile([ORDER],[dict(PROFIT,rlzt_pfls="-30300")],DAY,DAY))
    assert changed["realized"]=="-30300" and changed["items"][0]["revision"]==2
    assert c.db_path.read_bytes()==baseline
    with sqlite3.connect(_path(c)) as db:
        assert db.execute("SELECT count(*) FROM history").fetchone()[0]==2


def test_broker_mismatch_does_not_replace_history(env):
    c,market=env
    account=_service(c,market,_balance(_holding())).sync().account_id
    with pytest.raises(TradeReadError):
        sync_trades(c,_settings(),account,DAY-timedelta(days=31),DAY,reader=lambda *_:[])
    for bad in [[],[dict(PROFIT,sll_amt="1")],[dict(PROFIT,rlzt_pfls="NaN")],[dict(PROFIT,pdno="000660")]]:
        with pytest.raises(TradeReadError):
            reconcile([ORDER],bad,DAY,DAY)
    with pytest.raises(TradeReadError):
        reconcile([ORDER,dict(ORDER,tot_ccld_qty="2")],[PROFIT],DAY,DAY)
    assert not _path(c).exists()


def test_readonly_pagination_and_daily_profit_once(caplog):
    seen=[]
    def mock(r):
        assert r.method=="GET"
        if r.headers["tr_id"]=="TTTC0081R":
            assert r.url.params["EXCG_ID_DVSN_CD"]=="ALL"
        seen.append(r.headers["tr_id"])
        if len(seen)==1:
            return httpx.Response(200,headers={"tr_cont":"M"},json={
                "rt_cd":"0","output1":[ORDER],"ctx_area_fk100":"a","ctx_area_nk100":"b"})
        if len(seen)==2:
            assert r.headers["tr_cont"]=="N" and r.url.params["CTX_AREA_NK100"]=="b"
            out=[dict(ORDER,odno="002"),dict(ORDER,odno="003",sll_buy_dvsn_cd="02")]
        else:
            out=[dict(PROFIT,sll_qty="6",sll_amt="360000",rlzt_pfls="-60000",fee=None)]
        return httpx.Response(200,headers={"tr_cont":"D"},json={"rt_cd":"0","output1":out})
    with caplog.at_level(logging.INFO),httpx.Client(transport=httpx.MockTransport(mock)) as client:
        rows=read_trades(_settings(),DAY,DAY,client=client,token="test")
    assert seen==["TTTC0081R","TTTC0081R","TTTC8715R"]
    assert [r["side"] for r in rows]==["SELL","SELL","BUY","RESULT"]
    assert rows[-1]["pnl"]=="-60000" and rows[-1]["cost"] is None
    assert "12345678" not in caplog.text


def test_truncated_pages_and_broker_error_are_private():
    for body in [dict(rt_cd="0",output1=[]),dict(rt_cd="1",msg1="private"),
                 dict(rt_cd="0",output1=[ORDER],ctx_area_nk100="same")]:
        with httpx.Client(transport=httpx.MockTransport(lambda r:httpx.Response(
                200,headers={"tr_cont":"M"},json=body))) as client,pytest.raises(TradeReadError) as err:
            read_trades(_settings(),DAY,DAY,client=client,token="test")
        assert "private" not in str(err.value)
