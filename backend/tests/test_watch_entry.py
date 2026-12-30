from datetime import datetime,timedelta,timezone
from decimal import Decimal
from types import SimpleNamespace

from app.holdings import watch_entry as entry

STAMP=datetime(2026,12,30,1,0,5,tzinfo=timezone.utc)
STOCK=SimpleNamespace(market="KOSPI",ticker="000001")
PLAN=dict(status="READY",revision="r1",strategy="breakout",date="2026-12-29",
          stop=90,low=100,high=110,target=120,entry="ENTRY_CANDIDATE")


def test_observation_is_bound_to_price_revision_and_current_strategy(monkeypatch,tmp_path):
    quote=SimpleNamespace(market="KOSPI",ticker="000001",received_at=STAMP,
          provider_timestamp=None,venue="INTEGRATED",environment="real",transport="REST",current_price=Decimal(105))
    monkeypatch.setattr(entry,"now_kst",lambda:STAMP+timedelta(seconds=1))
    monkeypatch.setattr(entry.market_session_service,"get_session",lambda:SimpleNamespace(market_active=True,phase="REGULAR"))
    monkeypatch.setattr(entry.quote_service,"resolve_key",lambda **kw:"key")
    monkeypatch.setattr(entry.quote_service.store,"delivered",lambda k,receipt:quote if receipt==STAMP else None)
    monkeypatch.setattr(entry.quote_service.store,"peek",lambda k:quote)
    calls=[]
    row=dict(market="KOSPI",code="000001",strategy="breakout",price=105,received=STAMP.isoformat(),risk=[])
    def review(path,requests):
        calls.extend(requests)
        return {"rows":[row],"markets":{"KOSPI":{"regime":"RANGE"}}}
    monkeypatch.setattr(entry,"review",review)
    result=entry.observe(STOCK,PLAN,STAMP,tmp_path)
    assert result["action"]=="WATCH" and result["conditions_met"] and result["revision"]=="r1"
    assert calls==[("KOSPI","000001","breakout","20261229",STAMP)]
    row["risk"]=["돌파 실패"]
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["reason"]=="돌파 실패"
    row["received"]=(STAMP-timedelta(seconds=1)).isoformat()
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["status"]=="DATA_REQUIRED"
    assert entry.observe(STOCK,PLAN,STAMP-timedelta(seconds=1),tmp_path)["status"]=="STALE"
    count=len(calls)
    for price,decision in [(89,"EXCLUDE"),(99,"WAIT"),(111,"WAIT"),(120,"EXCLUDE")]:
        quote.current_price=Decimal(price)
        assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["action"]==decision
    assert len(calls)==count
    assert entry.observe(STOCK,{"status":"NO_VALID_RANGE"},STAMP,tmp_path)["status"]=="DATA_REQUIRED"
    quote.environment="virtual"
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["status"]=="STALE"


def test_market_close_does_not_call_quote_service(monkeypatch,tmp_path):
    monkeypatch.setattr(entry.market_session_service,"get_session",lambda:SimpleNamespace(market_active=False,phase="CLOSED"))
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["status"]=="CLOSED"


def test_background_matches_foreground_target_vectors():
    import json
    from pathlib import Path
    from app.watch.holding_context import assessment
    cases=json.loads((Path(__file__).resolve().parents[2]/"frontend/tests/target-policy-cases.json").read_text())
    for c in cases:
        rule=SimpleNamespace(stock_id="stock",market="KOSPI",ticker="001440",quantity=str(c["qty"]),
              average="20700",stop="20182.87",target1="21600.7",target2="22183.57")
        tick=SimpleNamespace(current_price=Decimal(c["price"]),received_at=STAMP)
        def bar(size,o,close,v=110,low=21500):
            return dict(size=size,status="CLOSED",open=o,close=close,high=21900,low=low,volume=v)
        bars=[bar(5,21800,21550,c["volume"]),bar(15,21750,21550)] if c.get("fade") else [
            bar(5,21650,21750,c["volume"]),bar(15,21500,21750)]
        bars.append(bar(60,21000,21800,low=20000))
        evidence=dict(status="READY", stock_id="stock",market="KOSPI",ticker="001440",phase="REGULAR",
                      end=STAMP.replace(second=0).isoformat(),bars=bars,prior_volume=100,
                      breadth=None if c.get("missing") else dict(up=320,down=200,change=.5),
                      daily=dict(ma20=20500,ma20_slope_pct=.5))
        decision=assessment(rule,tick,"REGULAR",evidence,("TARGET"+str(c["level"]),STAMP-timedelta(seconds=35)))
        assert decision["kind"]==c["kind"],c["name"]
