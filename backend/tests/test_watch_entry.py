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
    for price,decision in [(89,"EXCLUDE"),(99,"WAIT"),(111,"EXCLUDE"),(120,"EXCLUDE")]:
        quote.current_price=Decimal(price)
        assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["action"]==decision
    assert len(calls)==count
    assert entry.observe(STOCK,{"status":"NO_VALID_RANGE"},STAMP,tmp_path)["status"]=="DATA_REQUIRED"
    quote.environment="virtual"
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["status"]=="STALE"


def test_market_close_does_not_call_quote_service(monkeypatch,tmp_path):
    monkeypatch.setattr(entry.market_session_service,"get_session",lambda:SimpleNamespace(market_active=False,phase="CLOSED"))
    assert entry.observe(STOCK,PLAN,None,tmp_path)["status"]=="CLOSED"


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


def test_saved_threshold_and_overlapping_band_keep_reference_prices():
    from types import SimpleNamespace
    from app.holdings.watch_entry import describe, assess_range
    risk=dict(available=True,status="READY",reference_only=False,entry_reference_price=105,
              invalidation_price=95,target1_price=120)
    current=dict(market_date="2026-12-29",revision_id="r1",strategy_key="breakout")
    def plan(rule,action="READY",r=risk):
        return describe(SimpleNamespace(action_state=action,snapshot={"scanner_action":"ENTRY_CANDIDATE",
            "entry_risk_guide":{"price_rule":rule,"risk":r}}),current)
    above=plan(dict(kind="ABOVE",trigger_price=100))
    assert above["status"]=="READY" and above["stop"]==95 and above["target"]==120
    assert "alert_low" not in above and "low" not in above
    assert assess_range(above,99)[0]=="WAIT" and assess_range(above,105)[0]=="CHECK"
    assert assess_range(above,120)[0]=="EXCLUDE"
    below=plan(dict(kind="AT_OR_BELOW",trigger_price=110))
    assert assess_range(below,111)[0]=="WAIT" and assess_range(below,105)[0]=="CHECK"
    overlap=plan(dict(kind="RANGE",range_low=90,range_high=110))
    assert overlap["status"]=="READY" and overlap["low"]==90 and overlap["stop"]==95
    assert "alert_low" not in overlap and assess_range(overlap,94)[0]=="EXCLUDE"
    normal=plan(dict(kind="RANGE",range_low=100,range_high=110))
    assert (normal["alert_low"],normal["alert_high"])==(100,110)
    blocked=plan(dict(kind="ABOVE",trigger_price=100),"NO_TRADE")
    assert not blocked["eligible"] and assess_range(blocked,105)[0]=="EXCLUDE"
    reference=plan(dict(kind="ABOVE",trigger_price=100),r=dict(risk,reference_only=True))
    assert not reference["eligible"] and reference["stop"]==95 and assess_range(reference,105)[0]=="WATCH"
    empty=plan(dict(kind="UNAVAILABLE"))
    assert empty["status"]=="NO_VALID_RANGE" and empty["target"]==120


def test_closed_watch_assessment_distinguishes_saved_prices_without_live_quote(monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError("closed assessment must not query live providers")
    monkeypatch.setattr(entry, "review", unexpected)
    monkeypatch.setattr(entry.quote_service.store, "peek", unexpected)
    risk = dict(available=True, status="READY", reference_only=False,
                entry_reference_price=105, invalidation_price=95, target1_price=120)
    def assess(price, rule=None, saved_action="WATCH", risk=risk):
        rev = SimpleNamespace(action_state=saved_action, snapshot={"entry_risk_guide": {
            "price_rule": rule or dict(kind="ABOVE", trigger_price=100), "risk": risk}})
        current = dict(market_date="2026-12-30", revision_id="r1",
                       strategy_key="breakout", reference_price=price)
        return entry.describe(rev, current)["close_assessment"]
    assert assess(99)["title"] == "진입 가격 미달"
    assert assess(105)["title"] == "가격 조건 충족"
    assert assess(119)["title"] == "목표 여력 부족"
    assert assess(119)["action"] == "EXCLUDE"
    assert assess(119)["reward_risk"] == 0.04
    assert assess(120)["action"] == "EXCLUDE"
    assert assess(94)["action"] == "EXCLUDE"
    assert assess(None)["action"] == "DATA_REQUIRED"
    assert assess(105, saved_action="NO_TRADE")["title"] == "매수 제외"
    assert assess(105, risk=dict(risk, reference_only=True))["title"] == "가격 충족 · 관망"
    assert assess(115, dict(kind="RANGE", range_low=100, range_high=110))["action"] == "EXCLUDE"
    assert assess(105, dict(kind="AT_OR_BELOW", trigger_price=104))["title"] == "진입 가격 초과"
    assert assess(105, dict(kind="UNAVAILABLE"))["title"] == "관망"
    assert assess(105)["date"] == "2026-12-30"


def test_closed_explicit_receipt_uses_latest_trade_price(monkeypatch,tmp_path):
    day=STAMP.date()
    quote=SimpleNamespace(market="KOSPI",ticker="000001",received_at=STAMP,
          provider_timestamp=(STAMP-timedelta(hours=1)).isoformat(),venue="INTEGRATED",
          environment="real",transport="REST",current_price=Decimal(119))
    monkeypatch.setattr(entry,"now_kst",lambda:STAMP+timedelta(seconds=1))
    monkeypatch.setattr(entry,"observation_day",lambda *args:day)
    monkeypatch.setattr(entry.market_session_service,"get_session",lambda:SimpleNamespace(market_active=False,phase="CLOSED"))
    monkeypatch.setattr(entry.quote_service,"resolve_key",lambda **kw:"key")
    monkeypatch.setattr(entry.quote_service.store,"delivered",lambda k,receipt:quote)
    result=entry.observe(STOCK,PLAN,STAMP,tmp_path)
    assert result["action"]=="EXCLUDE" and result["price"]==119 and result["phase"]=="CLOSED"
    quote.provider_timestamp=(STAMP-timedelta(days=1)).isoformat()
    assert entry.observe(STOCK,PLAN,STAMP,tmp_path)["status"]=="STALE"
