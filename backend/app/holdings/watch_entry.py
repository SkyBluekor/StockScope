"""Current-price observation of an existing watch thesis. Never submits orders."""
from math import isfinite

from app.market.kst import now_kst
from app.market.live_review import fresh, review
from app.market_session.service import market_session_service
from app.quotes import quote_service


def assess_range(plan, price):
    if price <= plan["stop"]:
        return "EXCLUDE", "저장 손절 기준 이하"
    if price >= plan["target"]:
        return "EXCLUDE", "저장 목표가 이상 · 추격 금지"
    if price < plan["low"]:
        return "WAIT", "진입 하한가 도달 대기"
    if price > plan["high"]:
        return "WAIT", "진입 상한가 초과 · 추격 금지"
    return "CHECK", "진입 가격대 충족"


def observe(stock, plan, receipt, path):
    """Bound to the selected stock, saved revision and exact delivered KIS tick.

    Single-stock saved analysis lacks the Scanner's independent historical
    expectancy evidence; passing current conditions is not a new buy approval.
    """
    if plan.get("status") != "READY":
        return {"status":"DATA_REQUIRED","reason":"유효한 전략 가격대 없음"}
    session = market_session_service.get_session()
    if not session.market_active:
        return {"status":"CLOSED","reason":"다음 거래 시간에 다시 판단"}
    key = quote_service.resolve_key(market=stock.market,ticker=stock.ticker)
    q = quote_service.store.delivered(key,receipt)
    if not q:
        q = quote_service.store.peek(key)
    if not q or q.received_at != receipt or q.environment!="real" or q.venue!="INTEGRATED" or (
            q.market,q.ticker)!=(stock.market,stock.ticker) or not fresh(q,now_kst()):
        return {"status":"STALE","reason":"최신 시세 확인 필요"}
    if q.transport=="WEBSOCKET":
        from app.quotes.websocket_manager import quote_websocket_manager
        if not quote_websocket_manager.is_subscription_ready(key):
            return {"status":"STALE","reason":"실시간 연결 확인 필요"}
    value = float(q.current_price)
    if not isfinite(value) or value<=0:
        return {"status":"STALE","reason":"유효한 현재가 확인 필요"}
    action, reason = assess_range(plan,value)
    data = dict(status="READY", action=action, reason=reason, price=value,
                received=q.received_at.isoformat(),revision=plan["revision"],phase=session.phase)
    # Price exclusions need no new indicator computation. Only in-band
    # observations use the existing live engine, retaining its data checks.
    if action!="CHECK":
        return data
    signal = review(path, [(stock.market,stock.ticker,plan["strategy"],plan["date"].replace("-",""),receipt)])
    row = next((r for r in signal["rows"] if r["market"]==stock.market and r["code"]==stock.ticker
                and r["price"]==value and r["strategy"]==plan["strategy"]
                and r["received"]==q.received_at.isoformat()),None)
    if not fresh(q,now_kst()) or market_session_service.get_session().phase!=session.phase:
        return {"status":"STALE","reason":"분석 중 시세 만료 · 다음 조회에서 확인"}
    if row is None:
        return {"status":"DATA_REQUIRED","reason":next((r["reason"] for r in signal.get("missing",[])
                                                         if r["code"]==stock.ticker),"전략 재검증 자료 부족")}
    market = signal.get("markets",{}).get(stock.market,{})
    if row["risk"]:
        return dict(data,action="WATCH",reason=row["risk"][0])
    if market.get("regime") not in {"TREND_UP","TREND_DOWN","RANGE"}:
        return dict(data,action="WATCH",reason="시장 방향 미확인")
    if plan["entry"]!="ENTRY_CANDIDATE":
        return dict(data,action="WATCH",reason="저장 전략의 진입 적격 근거 미충족")
    return dict(data,action="WATCH",reason="현재 전략 조건 충족 · 과거 성과와 가용 자금 검증 필요",
                conditions_met=True)
