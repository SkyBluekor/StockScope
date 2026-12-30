"""Read-only follow-up for opted-in holdings, independent of the visible WebView."""
from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace

from app.holdings.target_flow import read_flow


def context(rule):
    return read_flow(SimpleNamespace(id=rule.stock_id, market=rule.market, ticker=rule.ticker))


def reassess(rule, tick, phase, evidence, touch):
    """Never convert a missing time, gap, or partial bar into a confirmation."""
    if (not evidence or evidence.get("status") != "READY" or not rule.quantity or not rule.average
            or (evidence["stock_id"], evidence["market"], evidence["ticker"], evidence["phase"])
            != (rule.stock_id, rule.market, rule.ticker, phase)):
        return None
    end = datetime.fromisoformat(evidence["end"])
    if not 0 <= (tick.received_at-end).total_seconds() < 300:
        return None
    bars = evidence["bars"]
    if len(bars) != 3 or bars[0]["status"] != "CLOSED":
        return None
    five, quarter, hour = bars
    price, stop = tick.current_price, Decimal(rule.stop)
    if price <= stop:
        return "손절선 이탈 · 추가 매수 금지, 매도 조건 확인"
    if (price-stop)/price <= Decimal("0.01"):
        return "손절선 근접 · 추가 매수 보류"
    daily, breadth = evidence.get("daily") or {}, evidence.get("breadth") or {}
    up = quarter["status"]=="CLOSED" and quarter["change"]>0 and five["change"]>0
    more = evidence.get("prior_volume") and five["volume"] > evidence["prior_volume"]
    if touch and end > touch[1]:
        goal = Decimal(rule.target2 if touch[0]=="TARGET2" else rule.target1)
        sell = "1주 매도 검토" if Decimal(rule.quantity)==1 else (
            "잔여분 매도 검토" if touch[0]=="TARGET2" else "분할 매도 검토")
        if Decimal(str(five["close"])) < goal and price < goal:
            return "목표가 재이탈 · " + sell
        if price >= goal and price > Decimal(rule.average):
            if touch[0] == "TARGET2":
                return "2차 목표 도달 · " + sell
            if (five["change"]<0 and quarter["status"]=="CLOSED" and quarter["change"]<0
                    and price <= Decimal(str(five["close"]))):
                return "상승세 약화 · " + sell
            if (up and more and hour.get("change",0)>=0 and rule.target2 and price<Decimal(rule.target2)
                    and goal<=Decimal(str(five["close"]))<=price and five["low"]>max(float(rule.average),float(stop))
                    and five["low"]<float(price)
                    and (daily.get("ma20_slope_pct") or 0)>0 and daily.get("ma20") and price>daily["ma20"]
                    and breadth.get("up",0)>0 and breadth["up"]>=breadth["down"] and breadth["change"]>=0):
                return "1차 목표 돌파 · 보유 유지 검토, 5분봉 저점 재확인"
            return "추가 상승 근거 부족 · 수익 보호선 확인"
    # Report observed changes only. A volume increase is never an entry signal.
    if (quarter["status"]=="CLOSED" and quarter["change"]<0 and five["change"]<0 and more
            and breadth.get("down",0)>breadth.get("up",0)):
        return "거래량 증가 · 5분·15분 하락, 추가 매수 보류"
    return None
