"""Current-price observation of an existing watch thesis. Never submits orders."""
from math import isfinite
from app.decision.contract import PRICE_OBSERVATION

from app.market.kst import now_kst
from app.market.live_review import fresh, review, observation_day
from datetime import datetime
from app.market_session.service import market_session_service
from app.quotes import quote_service


def describe(rev, current):
    """Expose the saved qualification rule separately from risk reference prices.
    No new price, trade plan or buy approval is calculated here.
    """
    from math import ceil, floor
    from app.backtest.entry_risk_guide import _krx_tick_size

    def positive(value):
        try:
            value = float(value)
            return value if isfinite(value) and value > 0 else None
        except (ValueError, TypeError):
            return None

    guide = rev.snapshot.get("entry_risk_guide") or {}
    rule, risk = guide.get("price_rule") or {}, guide.get("risk") or {}
    kind = rule.get("kind")
    lo, hi, trigger = map(positive, (rule.get("range_low"), rule.get("range_high"), rule.get("trigger_price")))
    stop, target, ref = map(positive, (risk.get("invalidation_price"), risk.get("target1_price"), risk.get("entry_reference_price")))
    rule_valid = (kind == "RANGE" and lo is not None and hi is not None and lo <= hi) or (
        kind in {"ABOVE","AT_OR_BELOW"} and trigger is not None)
    risk_valid = bool(stop and target and ref and stop < ref < target and risk.get("available"))
    eligible = bool(rule_valid and risk_valid and rev.action_state != "NO_TRADE"
                    and risk.get("reference_only") is False and risk.get("status") == "READY")
    result = dict(status="READY" if rule_valid else "NO_VALID_RANGE",
                  kind=kind, date=current["market_date"], revision=current["revision_id"],
                  strategy=(current.get("strategy_key") or "").lower(), entry=rev.snapshot.get("scanner_action"),
                  saved_action=rev.action_state, reference_only=True, eligible=eligible,
                  reason=("저장 전략은 매수 제외" if rev.action_state == "NO_TRADE" else
                          "저장 전략 가격 조건 없음" if not rule_valid else
                          "손절·목표 기준 미확인" if not risk_valid else
                          "참고 전략 · 진입 적격 근거 미충족" if not eligible else "장중 재평가 필요"))
    if rule_valid:
        if kind == "RANGE":
            result.update(low=lo,high=hi)
        else:
            result["trigger"]=trigger
    if risk_valid:
        result.update(stop=stop,target=target,risk_reference=ref)
    # Alert inputs require an actual two-sided band. Never derive one from a threshold.
    if eligible and kind=="RANGE":
        l=int(ceil(lo/_krx_tick_size(lo))*_krx_tick_size(lo))
        h=int(floor(hi/_krx_tick_size(hi))*_krx_tick_size(hi))
        if stop < l < h < target:
            result.update(alert_low=l,alert_high=h)
    result["close_assessment"] = assess_close(result, current.get("reference_price"))
    return result


def assess_close(plan, reference_price):
    """Read-only observation of the saved daily close, never a buy approval."""
    try:
        price = float(reference_price)
    except (TypeError, ValueError):
        price = 0
    result = dict(**PRICE_OBSERVATION, date=plan["date"], revision=plan["revision"], price=price if isfinite(price) and price > 0 else None)
    if plan.get("saved_action") == "NO_TRADE":
        return dict(result, action="EXCLUDE", title="매수 제외", reason="저장 전략은 매수 제외")
    if not result["price"]:
        return dict(result, action="DATA_REQUIRED", title="분석 자료 필요", reason="저장 종가 확인 필요")
    if plan.get("status") != "READY":
        return dict(result, action="WATCH", title="관망", reason=plan.get("reason") or "유효한 전략 가격 조건 없음")
    action, reason = assess_range(plan, price)
    wait_title = "진입 가격 미달" if reason in {"진입 하한가 도달 대기", "기준가 돌파 대기"} else "진입 가격 초과"
    title = {"EXCLUDE":"매수 제외", "WAIT":wait_title, "WATCH":"가격 충족 · 관망", "CHECK":"가격 조건 충족"}[action]
    if action in {"WATCH", "CHECK"}:
        if action == "CHECK":
            reason = "가격 조건 충족 · 장중 전략 재확인 필요"
        else:
            reason = "가격 조건 충족 · " + reason
    stop, target = plan.get("stop"), plan.get("target")
    if stop and target and stop < price < target:
        # A known inadequate reward excludes this *new entry* even outside
        # the old price rule. It never creates a sell or a buy approval.
        upside, downside = target-price, price-stop
        result.update(reward_risk=round(upside/downside, 2))
        if upside < downside:
            action = "EXCLUDE"
            title = "목표 여력 부족"
            reason = f"목표까지 {upside:,.0f}원 · 손절까지 {downside:,.0f}원"
    return dict(result, action=action, title=title, reason=reason)


def saved_close_assessment(row):
    """Project the same assessment from an existing analysis revision row."""
    import json
    from types import SimpleNamespace
    try:
        rev = SimpleNamespace(snapshot=json.loads(row["snapshot_json"]), action_state=row["action_state"])
        return describe(rev, dict(row))["close_assessment"]
    except (ValueError, TypeError, KeyError, AttributeError):
        return dict(**PRICE_OBSERVATION, date=row["market_date"], revision=row["revision_id"], action="DATA_REQUIRED",
                    title="분석 자료 필요", reason="저장 분석 확인 필요")


def assess_range(plan, price):
    if plan.get("saved_action") == "NO_TRADE":
        return "EXCLUDE", "저장 전략은 매수 제외"
    if plan.get("stop") and price <= plan["stop"]:
        return "EXCLUDE", "저장 손절 기준 이하"
    if plan.get("target") and price >= plan["target"]:
        return "EXCLUDE", "저장 목표가 이상 · 추격 금지"
    kind=plan.get("kind","RANGE")
    if kind == "RANGE":
        if price < plan["low"]:
            return "WAIT", "진입 하한가 도달 대기"
        if price > plan["high"]:
            return "WAIT", "진입 상한가 초과 · 추격 금지"
    elif kind == "ABOVE" and price < plan["trigger"]:
        return "WAIT", "기준가 돌파 대기"
    elif kind == "AT_OR_BELOW" and price > plan["trigger"]:
        return "WAIT", "기준가 이하 대기"
    if not plan.get("eligible",True):
        return "WATCH", plan.get("reason","진입 근거 부족")
    return "CHECK", "전략 가격 조건 충족"


def observe(stock, plan, receipt, path):
    """Bound to the selected stock, saved revision and exact delivered KIS tick.

    Single-stock saved analysis lacks the Scanner's independent historical
    expectancy evidence; passing current conditions is not a new buy approval.
    """
    if plan.get("status") != "READY":
        return {"status":"DATA_REQUIRED","reason":"유효한 전략 가격대 없음"}
    session = market_session_service.get_session()
    closed = session.phase in {"CLOSED", "INTERMISSION"}
    if not session.market_active and not closed:
        return {"status":"CLOSED","reason":"거래 시간 확인 필요"}
    if closed:
        # Explicit receipt only. Ordinary closed watch rendering does not call observe.
        if receipt is None:
            return {"status":"CLOSED","reason":"최신 조회가 필요"}
        day = observation_day(session, now_kst())
        if day is None:
            return {"status":"DATA_REQUIRED","reason":"최근 거래일 확인 필요"}
    key = quote_service.resolve_key(market=stock.market,ticker=stock.ticker)
    q = quote_service.store.delivered(key,receipt)
    if not q:
        q = quote_service.store.peek(key)
    if not q or q.received_at != receipt or q.environment!="real" or q.venue!="INTEGRATED" or (
            q.market,q.ticker)!=(stock.market,stock.ticker) or not fresh(q,now_kst(),closed=closed):
        return {"status":"STALE","reason":"최신 시세 확인 필요"}
    if closed and q.provider_timestamp and datetime.fromisoformat(q.provider_timestamp).astimezone(now_kst().tzinfo).date()!=day:
        return {"status":"STALE","reason":"최근 거래일과 체결일 불일치"}
    if q.transport=="WEBSOCKET" and not closed:
        from app.quotes.websocket_manager import quote_websocket_manager
        if not quote_websocket_manager.is_subscription_ready(key):
            return {"status":"STALE","reason":"실시간 연결 확인 필요"}
    value = float(q.current_price)
    if not isfinite(value) or value<=0:
        return {"status":"STALE","reason":"유효한 현재가 확인 필요"}
    assessment = assess_close(plan,value)
    action, reason = assessment["action"], assessment["reason"]
    data = dict(status="READY", **PRICE_OBSERVATION, action=action, reason=reason, price=value,
                received=q.received_at.isoformat(),revision=plan["revision"],phase=session.phase)
    # Price exclusions need no new indicator computation. Only in-band
    # observations use the existing live engine, retaining its data checks.
    if action!="CHECK":
        return data
    if closed:
        return dict(data,action="WATCH",reason="최신 조회가 가격 조건 충족 · 신규 진입 검증 전")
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
