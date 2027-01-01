from datetime import date, datetime, timedelta
from contextlib import closing
import json
import sqlite3
from types import SimpleNamespace

import pytest

from app.backtest.market_store import HistoricalMarketStore
from app.market import live_review as live
from app.market.kst import SEOUL_TZ
from app.market.screen_study import gap, study, adjusted_basis
from app.prospective.models import digest_json
from app.strategy.engine import StrategyEngine
from app.strategy.models import StrategyInput, StrategyName


def history(path):
    store = HistoricalMarketStore(path)
    dates = [date(2026, 11, 2)+timedelta(days=i) for i in range(39)]
    days = [d.strftime("%Y%m%d") for d in dates if d.weekday() < 5]
    for i, day in enumerate(days):
        store.put_index_day("KOSPI", day, dict(open=101, close=100, change_rate=0), stable=True)
        rows = []
        for j in range(4):
            close = (100-j if i == 0 else 100 if i <= 20 else 90+5*j)
            rows.append(dict(code=f"{j:06}", open=100, close=close, low=88, volume=200,
                             high=110 if not (i == 20 and j == 0) else 113))
        store.put_stock_day("KOSPI", day, rows, stable=True)
    return days


def ledger(path, day):
    with closing(sqlite3.connect(path)) as c:
        c.executescript("""
            CREATE TABLE prospective_capture_run(id,actual_data_date,completed_at,returned_candidate_count,
                    scanner_version,status,canonical_capture_id,market_scope);
            CREATE TABLE prospective_recommendation_sample(capture_run_id,sample_index,signal_date,market,
                    ticker,action,snapshot_json,snapshot_hash);
        """)
        c.execute("INSERT INTO prospective_capture_run VALUES(1,?,?,4,'v1','COMPLETE',NULL,'ALL')",
                  (day,date.fromisoformat(day).isoformat()+"T16:00:00+09:00"))
        for j in range(4):
            risk = dict(invalidation_price=95, target1_price=105 if j==1 else 110, available=True,
                        status="READY", reference_only=False)
            item = dict(code=f"{j:06}", market="KOSPI", action="ENTRY_CANDIDATE", current_price=100,
                        data_date=day,entry_risk_guide={"risk":risk})
            c.execute("INSERT INTO prospective_recommendation_sample VALUES(1,?,?,?,?,?,?,?)",
                      (j,day,"KOSPI",item["code"],item["action"],json.dumps(item),digest_json(item)))
        c.commit()


def test_matched_dates_costs_and_capture_integrity(tmp_path):
    path, archive = tmp_path/"m.db", tmp_path/"a.db"
    days = history(path)
    ledger(archive, days[20])

    def check(h=5, cost=30, slip=5):
        return study(archive, path,"KOSPI",date.fromisoformat(days[-1]),h,cost,slip)

    report = check()
    assert report["samples"] == 1
    assert report["rank_ic"] == pytest.approx(1)
    assert report["loss"] == {"total":3,"market_down":3,"failed":1}
    m = report["metrics"]
    assert m["combined"]["cash"] == 2
    assert m["breakout"]["trades"] == m["room"]["trades"] == 2
    assert m["base"]["average"] < check(5,0,0)["metrics"]["base"]["average"] == pytest.approx(-5)
    assert m["momentum"]["hit"] == pytest.approx(100/3)
    assert m["combined"]["average"] == pytest.approx((100*(.9995/1.0005-1)-.30)/3)
    assert report["delta"] == pytest.approx(m["combined"]["average"]-m["base"]["average"])
    with sqlite3.connect(archive) as c:
        c.execute("UPDATE prospective_recommendation_sample SET snapshot_hash='changed' WHERE sample_index=0")
    assert check()["excluded"] == {"invalid":1}
    with sqlite3.connect(archive) as c:
        c.execute("UPDATE prospective_capture_run SET completed_at='2026-12-01T08:00:00+09:00'")
    assert check()["excluded"] == {"late":1}


def test_unknown_exit_removes_all_comparisons(tmp_path):
    path, archive = tmp_path/"m.db", tmp_path/"a.db"
    days = history(path)
    ledger(archive, days[20])
    with sqlite3.connect(path) as c:
        c.execute("DELETE FROM stock_daily WHERE bas_dd=? AND stock_code='000003'", (days[25],))
    result=study(archive,path,"KOSPI",date.fromisoformat(days[-1]),5,30,5)
    assert result["status"]=="INSUFFICIENT" and not result["metrics"]
    assert not gap(["20261224","20261228"])
    assert gap(["20261223","20261228"])
    assert not adjusted_basis([{"close":100},{"open":50,"close":50,"change":0}])


def test_closed_minutes_require_contiguous_session():
    raw=dict(stck_oprc=100, stck_hgpr=103, stck_lwpr=99, stck_prpr=102, cntg_vol=11)
    data=[(i,raw) for i in range(540,604)]
    bars=live.timeframes(data+[(604,{}),(605,{})],540,604)
    assert [r["change"] for r in bars]==[2]*3
    assert [r["volume"] for r in bars]==[55,165,660]
    assert bars[0]["elapsed"]==4
    assert live.timeframes(data,540,544)[0]["status"]=="PENDING"
    assert live.timeframes(data[1:],540,604)[2]["status"]=="GAP"
    assert live.timeframes(data+[(599,dict(raw,stck_prpr=101))],540,604)[0]["status"]=="GAP"


def test_duplicate_proxy_only_removed_in_live_review():
    data = StrategyInput("000001","KOSPI",100,relative_strength_market_pct=2)
    def row(engine=live.LiveEngine):
        return next(r for r in engine().evaluate_all(data) if r.strategy==StrategyName.BREAKOUT)
    old = row(StrategyEngine)
    assert old.score-row().score==8
    assert any("업종" in v for v in row().unmet)
    data.relative_strength_sector_pct=1
    assert old.score == row().score


def test_live_rechecks_price_without_day_duplication(tmp_path, monkeypatch):
    now=datetime(2026,12,28,10,0,tzinfo=SEOUL_TZ)
    day=now.date()
    path=tmp_path/"db"
    store=HistoricalMarketStore(path)
    for n in range(110):
        d=day-timedelta(days=n)
        if live.gap([d.isoformat()]):
            continue
        stamp=d.strftime("%Y%m%d")
        store.put_index_day("KOSPI",stamp,dict(change_rate=0),stable=True)
        store.put_stock_day("KOSPI",stamp,[dict(code="000001",close=100 if n else 105,low=99,
                                                    high=108,open=100,volume=500)],stable=True)
    q=SimpleNamespace(market="KOSPI",ticker="000001",industry=None,current_price=104,base_price=100,
                      high_price=110,open_price=101,low_price=99,accumulated_volume=50,
                      received_at=now,provider_timestamp=None,environment="real",venue="INTEGRATED")
    monkeypatch.setattr(live,"now_kst",lambda:now)
    monkeypatch.setattr(live.market_session_service,"get_session",lambda:SimpleNamespace(
        market_active=True,phase="REGULAR",next_transition_at=None))
    monkeypatch.setattr(live.quote_service,"resolve_key",lambda **kw:SimpleNamespace(credential_fingerprint="test"))
    monkeypatch.setattr(live.quote_service.store,"peek",lambda key:q)
    monkeypatch.setattr(live.screen,"breadth",lambda *args:dict(up=244,down=620,change=-1))
    run=lambda:live.review(path,[("KOSPI","000001","breakout","20261224")])
    data=run()
    assert data["markets"]["KOSPI"]["regime"]=="TREND_DOWN"
    signal=data["rows"][0]
    assert signal["ma20"]==100.2 and signal["high"]==108 and signal["rsi"]==100
    assert signal["volume"]==.1 and any("거래량" in s for s in signal["missing"])
    assert any("밀림" in s for s in signal["risk"])
    # A later provider observation must not overwrite the receipt shown to the user.
    from copy import copy
    delivered = copy(q)
    monkeypatch.setattr(live.quote_service.store,"delivered",lambda key,stamp: delivered if stamp==now else None)
    q.current_price=107
    replay=live.review(path,[("KOSPI","000001","breakout","20261224",now)])
    assert replay["rows"][0]["price"]==104
    assert not live.review(path,[("KOSPI","000001","breakout","20261224",now-timedelta(seconds=1))])["rows"]
    monkeypatch.setattr(live.screen,"discovery_codes",lambda:["000001","999999"])
    discovered=live.discover(path,"KOSPI","20261224")
    assert discovered["rows"][0]["code"]=="000001"
    assert discovered["rows"][0]["strategy"]=="auto"
    assert discovered["unmatched"]==1
    q.base_price=99
    assert not run()["rows"]
    assert run()["missing"][0]["reason"]=="전일 종가와 시세 기준 불일치"
    q.base_price=100
    q.provider_timestamp=(now-timedelta(seconds=15)).isoformat()
    assert not run()["rows"]


    q.provider_timestamp=None
    monkeypatch.setattr(live.market_session_service,"get_session",lambda:SimpleNamespace(
        market_active=True,phase="AFTER_MARKET",next_transition_at=None))
    assert run()["markets"]["KOSPI"]["regime"]=="UNKNOWN"
    store.replace_stock_day("KOSPI","20261228",[dict(code="000001",close=104,low=99,high=110,open=101,volume=500,change_rate=4)])
    after=run()
    assert after["markets"]["KOSPI"]["basis"]=="KRX_CONFIRMED_CLOSE"
    assert after["markets"]["KOSPI"]["up"]==1
    # The day's confirmed KRX candle must not be appended twice to the live price series.
    assert after["rows"][0]["ma20"]==100.35
    assert live.review(tmp_path/"absent.db",[("KOSPI","000001","breakout","20261224")])["missing"][0]["reason"]=="과거 일봉 저장 자료 없음"


def test_rotation_requires_breadth_and_increasing_turnover_share(tmp_path):
    from app.market.current_themes import rotation
    path = tmp_path/"m.db"
    store = HistoricalMarketStore(path)
    members = {f"{i:06}":["전환"] for i in range(3)}
    for i in range(10):
        key = (date(2026,11,2)+timedelta(days=i+2*(i//5))).strftime("%Y%m%d")
        store.put_index_day("KOSPI",key,dict(change_rate=0),stable=True)
        store.put_stock_day("KOSPI",key,[dict(code=f"{j:06}",change_rate=-1 if i<5 or j>=2 else 2-j,
            trade_value=100 if i<5 or j==3 else 200) for j in range(4)],stable=True)
    results=rotation(path,members,date(2026,11,13))
    assert len(results)==1 and results[0]["phase"]=="강세 전환"
    assert results[0]["up"]==2 and results[0]["codes"][0]=="000000"
    assert not rotation(path, members, date(2026,11,17))
    assert not rotation(path,dict(list(members.items())[:2]),date(2026,11,13))


def test_kis_pages_and_index_cache_are_bounded(monkeypatch):
    from app.integrations.kis import screen
    monkeypatch.setattr(screen,"_real",lambda:object())
    monkeypatch.setattr(screen,"_cache",{})
    calls=[]
    def request(settings,path,tr,params):
        calls.append(path)
        if path=="inquire-index-price":
            return {"output":dict(ascn_issu_cnt="244",down_issu_cnt="620",stnr_issu_cnt="45",
                                  bstp_nmix_prdy_ctrt="-0.2")}
        assert params["FID_COND_MRKT_DIV_CODE"]=="UN" and tr=="FHKST03010200"
        cursor=params["FID_INPUT_HOUR_1"]
        end=int(cursor[:2])*60+int(cursor[2:4])
        return {"output2":[dict(stck_bsop_date="20261228",stck_cntg_hour=f"{i//60:02}{i%60:02}00")
                           for i in range(end,end-30,-1)]}
    monkeypatch.setattr(screen,"_request",request)
    assert screen.breadth("KOSPI","a")["up"]==244
    assert screen.breadth("KOSPI","a")["ratio"]==.394
    screen.breadth("KOSPI","b")
    assert len(calls)==2
    bars=screen.minutes("000001","20261228",719,540)
    assert len(bars)==120 and bars[-1][0]==600 and len(calls)==6


@pytest.mark.parametrize("stamp,phase,trading_day,transition",[
    ("2026-12-30T21:00:00+09:00","CLOSED",True,None),
    ("2026-12-30T15:35:00+09:00","INTERMISSION",True,"2026-12-30T15:40:00+09:00"),
    ("2027-01-01T11:00:00+09:00","CLOSED",False,None),
    ("2027-01-02T11:00:00+09:00","CLOSED",False,None),
    ("2027-01-04T07:00:00+09:00","CLOSED",True,"2027-01-04T08:00:00+09:00"),
])
def test_latest_quote_recheck_even_without_last_session_eod(tmp_path, monkeypatch, stamp, phase, trading_day, transition):
    now = datetime.fromisoformat(stamp)
    last = date(2026,12,30)
    path = tmp_path/"market.db"
    store = HistoricalMarketStore(path)
    for n in range(1,110):
        d=last-timedelta(days=n)
        if live.gap([d.isoformat()]):
            continue
        day=d.strftime("%Y%m%d")
        store.put_index_day("KOSDAQ",day,dict(change_rate=0),stable=True)
        store.put_stock_day("KOSDAQ",day,[dict(code="141000",close=14700,low=14000,high=15000,open=14500,volume=500)],stable=True)
    q=SimpleNamespace(market="KOSDAQ",ticker="141000",industry=None,current_price=16430,base_price=14700,
        high_price=16610,open_price=14900,low_price=14700,accumulated_volume=550,
        received_at=now,provider_timestamp=None,environment="real",venue="INTEGRATED")
    monkeypatch.setattr(live,"now_kst",lambda:now)
    monkeypatch.setattr(live.market_session_service,"get_session",lambda:SimpleNamespace(
        market_active=False,phase=phase,trading_day=trading_day,next_transition_at=transition))
    monkeypatch.setattr(live.market_session_service,"_is_open_day",lambda day:day==last)
    monkeypatch.setattr(live.quote_service,"resolve_key",lambda **kw:SimpleNamespace(credential_fingerprint="test"))
    monkeypatch.setattr(live.quote_service.store,"delivered",lambda key,receipt:q if receipt==now else None)
    monkeypatch.setattr(live.screen,"breadth",lambda *a:pytest.fail("no intraday breadth request when closed"))
    before=path.read_bytes()
    rows=live.review(path,[("KOSDAQ","141000","breakout","20261229",now)])
    obs=rows["rows"][0]
    assert obs["price"]==16430
    assert obs["reference_session_date"]=="2026-12-30"
    assert obs["historical_through"]=="2026-12-29"
    assert not obs["trade_time"]
    assert rows["markets"]["KOSDAQ"]["regime"]=="UNKNOWN"  # No invented positive market evidence.
    assert path.read_bytes()==before
    assert not live.review(path,[("KOSDAQ","141000","breakout","20261228",now)])["rows"]
    q.base_price=13000
    assert not live.review(path,[("KOSDAQ","141000","breakout","20261229",now)])["rows"]
