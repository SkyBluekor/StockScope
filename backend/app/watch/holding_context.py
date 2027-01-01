"""Read-only follow-up for opted-in holdings, independent of the visible WebView."""
from datetime import datetime
from decimal import Decimal
from math import isfinite
from types import SimpleNamespace

from app.holdings.target_flow import read_flow


def context(rule):
    return read_flow(SimpleNamespace(id=rule.stock_id, market=rule.market, ticker=rule.ticker))


def _valid_bar(bar):
    try:
        o, h, l, c, v = (float(bar[k]) for k in ("open", "high", "low", "close", "volume"))
        return (bar["status"] == "CLOSED" and all(isfinite(n) and n > 0 for n in (o,h,l,c,v))
                and l <= min(o,c) <= max(o,c) <= h)
    except (KeyError, ValueError, TypeError, OverflowError):
        return False


def assessment(rule, tick, phase, evidence, touch):
    """Same target-event contract as targetFlow.ts.

    A closed post-contact bar is necessary, not evidence that a new exit strategy
    has been validated. Return semantic actions for durable notification dedup.
    WAIT/IDLE are non-notifying observations. Stops remain the existing plan.
    """
    def result(kind, text, action="WAIT"):
        return dict(kind=kind, text=text, action=action)

    if (not evidence or evidence.get("status") != "READY" or not rule.quantity or not rule.average
            or (evidence.get("stock_id"), evidence.get("market"), evidence.get("ticker"), evidence.get("phase"))
            != (rule.stock_id, rule.market, rule.ticker, phase)):
        return None
    try:
        end = datetime.fromisoformat(evidence["end"])
        if not 0 <= (tick.received_at-end).total_seconds() < 300 or end.timestamp() % 300:
            return None
        bars = evidence["bars"]
        if len(bars) != 3 or not _valid_bar(bars[0]):
            return None
        five, quarter, hour = bars
        if [b.get("size") for b in bars] != [5,15,60]:
            return None
        price, stop, avg, qty = map(Decimal, (tick.current_price, rule.stop, rule.average, rule.quantity))
        if not all(n.is_finite() and n > 0 for n in (price, stop, avg, qty)) or qty != qty.to_integral_value():
            return None
        if price <= stop:
            # The crossing has its own urgent alert; do not send a second one.
            return result("STOP", "손절선 이탈 · 추가 매수 금지")
        if not touch:
            if (price-stop)/price <= Decimal("0.01"):
                return result("NEAR_STOP", "손절선 근접 · 추가 매수 보류", "RISK_REVIEW")
            return result("IDLE", "기존 계획 유지", "IDLE")
        if touch[0] not in {"TARGET1","TARGET2"} or end <= touch[1]:
            return result("WAIT", "도달 이후 첫 5분봉 대기")
        goal = Decimal(rule.target2 if touch[0]=="TARGET2" else rule.target1)
        if not goal.is_finite() or goal<=stop:
            return None
        last = touch[0]=="TARGET2"
        sell = "1주 매도 검토" if qty==1 else ("잔여분 매도 검토" if last else "분할 매도 검토")
        sale = "EXIT_REVIEW" if qty==1 or last else "REDUCE_REVIEW"
        close, low = Decimal(str(five["close"])), Decimal(str(five["low"]))
        if price<=avg and price>=goal:
            return result("WAIT","현재가가 평단 이하 · 익절 구간 아님")
        if price<goal:
            if close<goal:
                return result("FADE","목표가 재이탈 · "+sell,sale)
            return result("RETEST","목표 가격 재확인 · 관망")
        if (five["close"]<five["open"] and price<=close and
                (price<low or (_valid_bar(quarter) and quarter["close"]<quarter["open"]))):
            return result("FADE","상승세 약화 · "+sell,sale)
        daily, market = evidence.get("daily") or {}, evidence.get("breadth") or {}
        prior = evidence.get("prior_volume")
        complete = (_valid_bar(quarter) and all(isinstance(daily.get(k),(int,float)) and isfinite(daily[k])
                    for k in ("ma20","ma20_slope_pct")) and all(isinstance(market.get(k),(int,float)) and isfinite(market[k])
                    for k in ("up","down","change")) and market["up"]+market["down"]>0
                    and isinstance(prior,(int,float)) and prior>0)
        sustained = (complete and quarter["close"]>quarter["open"] and close>=goal
                     and five["close"]>five["open"] and price>=close and five["volume"]>prior
                     and (not _valid_bar(hour) or hour["close"]>=hour["open"])
                     and market["up"]>0 and market["down"]>=0 and market["up"]>=market["down"]
                     and market["change"]>=0 and daily["ma20"]>0 and price>Decimal(str(daily["ma20"]))
                     and daily["ma20_slope_pct"]>0 and max(avg,stop)<low<price)
        if sustained and not last and rule.target2 and price<Decimal(rule.target2):
            return result("RUN","1차 목표 돌파 · 보유 유지 검토, 5분봉 저점 재확인","HOLD_REVIEW")
        if last:
            return result("SECOND","2차 목표 도달 · "+sell,sale)
        # The original target is still valid. No new trade regime is approved.
        # Insufficient confirmation is visible but must not repeatedly notify.
        if not complete:
            return result("WAIT","상승 지속 자료 부족 · 기존 목표 기준 "+sell)
        return result("FIRST","1차 목표 도달 · "+sell,sale)
    except (KeyError,ValueError,TypeError,ArithmeticError,AttributeError):
        return None


def reassess(rule, tick, phase, evidence, touch):
    """Compatibility wrapper for callers that only need a notifying message."""
    view = assessment(rule,tick,phase,evidence,touch)
    return view["text"] if view and view["action"] not in {"WAIT","IDLE"} else None
