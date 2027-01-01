"""Intraday diagnostics only. Do not write to the EOD store or rank ledger."""
from contextlib import closing
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
from math import isfinite, prod
from statistics import fmean, median

from app.integrations.kis import screen
from app.market_session.service import market_session_service
from app.quotes import quote_service
from app.strategy.engine import StrategyEngine
from app.strategy.models import MarketRegime, StrategyInput, StrategyName
from app.strategy.production_selection_policy import ProductionStrategySelectionRegistry
from .gainers import _read
from .kst import now_kst
from .screen_study import adjusted_basis, bar_ok, gap, prices, series_days
from .technical import TechnicalAnalyzer
from .session_calendar_s21 import closure_evidence

START = {"REGULAR": 540, "PRE_MARKET": 480, "AFTER_MARKET": 940}
TREND = {"breakout", "momentum_continuation", "trend_following", "volatility_squeeze"}


class LiveEngine(StrategyEngine):
    """Keep original weights and denominator, without giving proxy credit."""

    @classmethod
    def _evaluate(cls, strategy, data, conditions, blockers=None, note=""):
        def observed(condition):
            label, weight, _ = condition
            if (("업종 대비" in label and data.relative_strength_sector_pct is None)
                    or ("시장 대비" in label and data.relative_strength_market_pct is None)
                    or ("시장" in label and "대비" not in label and data.market_regime == MarketRegime.UNKNOWN)
                    or ("거래량" in label and data.volume_ratio_20 is None)):
                return ("미확인 · " + label, weight, lambda _: False)
            return condition

        return super()._evaluate(strategy, data, [observed(c) for c in conditions], blockers, note)


def timeframes(rows, start, cursor, *, levels=False):
    """KST minute start times. Never carry forward missing or partial bars."""
    bars = {}
    for minute, raw in rows:
        if not start <= minute < cursor:
            continue
        bar = dict(zip(("open", "high", "low", "close", "volume"),
                       (float(raw[k]) for k in ("stck_oprc", "stck_hgpr", "stck_lwpr",
                                                "stck_prpr", "cntg_vol"))))
        if not bar_ok(bar) or minute in bars and bars[minute] != bar:
            bars[minute] = None
        else:
            bars[minute] = bar
    result = []
    for size in (5, 15, 60):
        end = start + (cursor-start)//size*size
        group = [bars.get(i) for i in range(end-size, end)]
        out = dict(size=size, elapsed=cursor-end, status="PENDING" if end == start else "GAP")
        if all(group):
            out.update(status="CLOSED", end=f"{end//60:02}:{end%60:02}",
                       change=round((group[-1]["close"]/group[0]["open"]-1)*100, 3),
                       volume=sum(b["volume"] for b in group))
            if levels:
                out.update(open=group[0]["open"], close=group[-1]["close"],
                           low=min(b["low"] for b in group), high=max(b["high"] for b in group))
        result.append(out)
    return result


def frames(code):
    session = market_session_service.get_session()
    if not session.market_active or session.phase not in START:
        return {"status": "CLOSED"}
    now = now_kst()
    start = START[session.phase]
    cursor = now.hour*60+now.minute
    data = screen.minutes(code, now.strftime("%Y%m%d"), cursor, start)
    if now_kst().replace(second=0, microsecond=0) != now.replace(second=0, microsecond=0):
        return {"status": "EXPIRED"}
    return {"status": "READY", "as_of": now.isoformat(), "bars": timeframes(data, start, cursor)}


def market_state(db, market, days, breadth):
    if not breadth:
        return {"regime": "UNKNOWN"}
    rows = db.execute("""
        SELECT bas_dd,row_json FROM main_index_daily WHERE market=? AND bas_dd BETWEEN ? AND ?
        ORDER BY bas_dd
    """, (market, days[-19], days[-1]))
    rows = list(rows)
    if [r[0] for r in rows] != days[-19:]:
        return {"regime": "UNKNOWN"}
    rates = [float(json.loads(r[1])["change_rate"]) for r in rows] + [breadth["change"]]
    if len(rates) != 20 or not all(isfinite(r) and -100 < r < 100 for r in rates):
        return {"regime": "UNKNOWN"}
    momentum = (prod(1+r/100 for r in rates)-1)*100
    up, down = breadth["up"], breadth["down"]
    regime = ("TREND_DOWN" if down > up and rates[-1] < 0 and momentum < 0 else
              "TREND_UP" if up > down and rates[-1] > 0 and momentum > 0 else "RANGE")
    return dict(**breadth, regime=regime, momentum=momentum)


def confirmed_close_breadth(db, market, day):
    """Same-day confirmed KRX market scope only; never extrapolate NXT breadth."""
    if series_days(db, market, day, 1) != [day]:
        return None
    index = db.execute("SELECT row_json FROM main_index_daily WHERE market=? AND bas_dd=?", (market, day)).fetchone()
    if not index:
        return None
    change = float(json.loads(index[0])["change_rate"])
    rates = [float(json.loads(row[0])["change_rate"]) for row in db.execute(
        "SELECT row_json FROM stock_daily WHERE market=? AND bas_dd=?", (market, day))]
    if not rates or not all(isfinite(r) for r in rates) or not isfinite(change):
        return None
    up, down = sum(r > 0 for r in rates), sum(r < 0 for r in rates)
    if not up + down:
        return None
    return dict(up=up, down=down, flat=len(rates)-up-down, change=change,
                ratio=round(up/down,3) if down else None, basis="KRX_CONFIRMED_CLOSE", date=day)


def facts(q, bars, day):
    price = float(q.current_price)
    candle = dict(date=day, close=price, high=float(q.high_price), low=float(q.low_price),
                  open=float(q.open_price), volume=float(q.accumulated_volume))
    if (not bars or not bar_ok(candle) or not all(map(bar_ok, bars)) or not adjusted_basis(bars)
            or float(q.base_price) != float(bars[-1]["close"])):
        raise ValueError("시세 기준 불일치")
    t = TechnicalAnalyzer().analyze(bars + [candle])
    high = max(float(r["high"]) for r in bars[-20:])
    volume = candle["volume"]/fmean(float(r["volume"]) for r in bars[-20:])
    amounts = [r.get("trade_value") for r in bars[-20:]]
    liquidity = median(amounts) if all(isinstance(x,(float,int)) and isfinite(x) and x>0 for x in amounts) else None
    return dict(t=t, price=price, high=high, volume=volume, liquidity=liquidity,
                momentum=(price/float(bars[-20]["close"])-1)*100,
                failed=candle["high"] > high > price,
                crossing=float(bars[-1]["close"]) <= fmean(float(b["close"]) for b in bars[-20:])
                and price > t["ma20"])


def evaluate(q, f, strategy, state, peers, allowed=None, policy_hash=None):
    t, price = f["t"], f["price"]
    excess = f["momentum"]-state["momentum"] if "momentum" in state else None
    sector = f["momentum"]-median(peers) if len(peers) >= 2 else None
    # UN cumulative volume and KRX daily volume do not share the same
    # session or venue. Keep the ratio descriptive, never award a point.
    data = StrategyInput(q.ticker, q.market, price,
                         market_regime=MarketRegime(state["regime"]),
                         relative_strength_market_pct=excess, relative_strength_sector_pct=sector,
                         distance_to_20d_high_pct=100*abs(price/f["high"]-1),
                         support_price=t["support"], resistance_price=t["resistance"],
                         **{k:t[k] for k in ("ma20","ma60","ma120","ma20_slope_pct","rsi14","atr_pct",
                                            "support_distance_pct","resistance_distance_pct",
                                            "higher_high","higher_low")})
    all_results = LiveEngine().evaluate_all(data, allowed)
    eligible = [r for r in all_results if r.strategy != StrategyName.NO_TRADE and r.eligible and (r.score or 0) >= 55]
    chosen = eligible[0] if eligible and all_results[0].strategy != StrategyName.NO_TRADE else None
    original = strategy
    if strategy == "auto":
        strategy = chosen.strategy.value if chosen else "no_trade"
    results = LiveEngine().evaluate_all(data, {StrategyName(strategy)} if allowed is None else {StrategyName(strategy)} & allowed)
    match = next((r for r in results if r.strategy == strategy), results[0])
    reasons = []
    from app.backtest.engine import BacktestEngine
    if f["failed"]:
        reasons.append("20일 고점을 넘었다가 다시 밀림")
    if f["liquidity"] is None:
        reasons.append("20일 거래대금 미확인")
    elif f["liquidity"] < BacktestEngine.LIQUIDITY_THRESHOLD:
        reasons.append("평소 거래대금이 탐색 기준 미만")
    if strategy in TREND:
        if state.get("down", 0) > state.get("up", 0):
            reasons.append("하락 종목 우세 · 추격 주의")
        if price <= t["ma20"]:
            reasons.append("20일선 아래로 추세 약화")
        if strategy == "breakout" and price <= f["high"]:
            reasons.append("직전 20일 고점 돌파 대기")
        if strategy == "breakout" and price > f["high"]*1.02:
            reasons.append("돌파 기준보다 2% 넘게 상승 · 추격 주의")
        if strategy in {"breakout", "momentum_continuation"} and t["rsi14"] >= 75:
            reasons.append("단기 강도 과열 · 진정 여부 확인")
    if results[0].strategy == StrategyName.NO_TRADE or not match.eligible:
        reasons.append("기존 전략 기준 미달")
    alternatives = []
    for option in [r for r in eligible if r.strategy.value != original][:3]:
        from app.risk.engine import RiskEngine
        try:
            plan = RiskEngine().build_plan(data=data, strategy=option.strategy, technical=t,
                        risk_gate_active=False, risk_gate_reasons=[], basis="장중 관찰 · 검증 전")
            alternatives.append(dict(strategy=option.strategy.value, stop=plan.invalidation_price, target=plan.target1_price,
                               reasons=option.reasons[:2], reference_only=True))
        except (KeyError, ValueError, TypeError, ArithmeticError):
            alternatives.append(dict(strategy=option.strategy.value, stop=None, target=None,
                               reasons=["참고 위험 자료 부족"], reference_only=True))
    return dict(code=q.ticker, market=q.market, price=price, received=q.received_at.isoformat(),
                trade_time=bool(q.provider_timestamp), strategy=original, risk=reasons, alternative=alternatives[0] if alternatives else None,
                alternatives=alternatives, policy_hash=policy_hash,
                positive=match.reasons, missing=match.unmet, crossing=f["crossing"],
                high=f["high"], volume=f["volume"], liquidity=f["liquidity"], excess=excess, sector=sector,
                peers=len(peers), rsi=t["rsi14"], ma20=t["ma20"], atr=t["atr_pct"])


def fresh(q, now, *, closed=False):
    try:
        if not q.received_at.tzinfo or not -2 <= (now-q.received_at).total_seconds() < 15:
            return False
        if q.provider_timestamp is None:
            return True
        stamp = datetime.fromisoformat(q.provider_timestamp)
        if not stamp.tzinfo:
            return False
        age = (now-stamp).total_seconds()
        # Closed market: receipt must be fresh, trade date is checked against
        # observation_day below; the last actual trade need not be 15s old.
        return age >= -2 and (closed or age < 15)
    except (TypeError, ValueError, AttributeError, ArithmeticError):
        return False


def observation_day(session, now):
    """Latest session that could have traded; never infer a holiday from absent EOD."""
    if session.phase in START or session.phase == "INTERMISSION":
        return now.date()
    if session.phase != "CLOSED":
        return None
    if session.trading_day is True and not session.next_transition_at:
        return now.date()
    # Before open, on weekends and holidays the last session is earlier.
    # Known exchange closures require no provider call; unresolved weekdays
    # are resolved by the existing cached holiday provider, bounded per request.
    day = now.date()
    for _ in range(14):
        day -= timedelta(days=1)
        if closure_evidence(day):
            continue
        try:
            if market_session_service._is_open_day(day):
                return day
        except Exception:
            return None
    return None


def review(path, requests):
    if not path.is_file():
        return {"rows": [], "markets": {}, "missing": [dict(market=r[0],code=r[1],reason="과거 일봉 저장 자료 없음") for r in requests]}
    session = market_session_service.get_session()
    now = now_kst()
    closed = session.phase in ("CLOSED", "INTERMISSION")
    target_day = observation_day(session, now) if closed or session.market_active else None
    if target_day is None:
        return {"rows": [], "markets": {}, "missing": [dict(market=r[0],code=r[1],reason="최근 거래일 확인 필요") for r in requests]}
    day = target_day.strftime("%Y%m%d")
    result, markets = [], {}
    missing = []
    runtime = os.getenv("STOCKSCOPE_STRATEGY_SELECTION_RUNTIME_DIR")
    pin = ProductionStrategySelectionRegistry(runtime_dir=Path(runtime) if runtime else None).pin_active_selection_policy()
    allowed = {StrategyName(key) for key in pin.operating_strategy_keys}
    for market in sorted({r[0] for r in requests}):
        codes = [r[1:] for r in requests if r[0] == market]
        cached = []
        for code, strategy, asof, *receipt in codes:
            key = quote_service.resolve_key(market=market, ticker=code)
            q = quote_service.store.delivered(key, receipt[0]) if receipt else quote_service.store.peek(key)
            if q is None and receipt:
                q = quote_service.store.peek(key)
                if q and q.received_at != receipt[0]:
                    q = None
            if (q and q.environment == "real" and q.venue == "INTEGRATED"
                    and (q.market, q.ticker) == (market, code) and fresh(q, now, closed=closed)):
                cached.append((q, strategy, asof))
            else:
                missing.append(dict(code=code, market=market, reason="시세 다시 확인 필요"))
        if not cached:
            continue
        breadth = None
        if session.phase == "REGULAR":
            try:
                breadth = screen.breadth(market, (key.credential_fingerprint, day))
            except Exception:
                pass  # A missing index must not turn into a neutral market.
        with closing(_read(path)) as db:
            days = series_days(db, market, (target_day-timedelta(days=1)).strftime("%Y%m%d"), 119)
            if len(days) < 60 or gap(days + [day]):
                missing.extend(dict(code=q.ticker, market=market, reason="연속 일봉 부족") for q,_,_ in cached)
                continue
            try:
                if session.phase == "AFTER_MARKET" or closed:
                    breadth = confirmed_close_breadth(db, market, day)
                state = market_state(db, market, days, breadth)
            except (KeyError, ValueError, TypeError, ArithmeticError):
                state = {"regime": "UNKNOWN"}
            markets[market] = state
            group = []
            for q, strategy, asof in cached:
                if asof != days[-1] and not ((session.phase == "AFTER_MARKET" or closed) and asof == day):
                    missing.append(dict(code=q.ticker, market=market, reason="분석 기준일 갱신 필요"))
                    continue
                try:
                    # WebSocket gives a trade time; REST may supply only the receipt.
                    # The receipt is never relabelled as a confirmed trade date.
                    if q.provider_timestamp and datetime.fromisoformat(q.provider_timestamp).astimezone(now.tzinfo).date() != target_day:
                        missing.append(dict(code=q.ticker, market=market, reason="최근 거래일과 체결일 불일치"))
                        continue
                    history = prices(db, market, q.ticker, days)
                    if not history:
                        missing.append(dict(code=q.ticker, market=market, reason="종목 과거 일봉 부족"))
                        continue
                    if float(q.base_price) != float(history[-1]["close"]):
                        missing.append(dict(code=q.ticker, market=market, reason="전일 종가와 시세 기준 불일치"))
                        continue
                    group.append((q, strategy, facts(q, history, day)))
                except (KeyError, ValueError, TypeError, AttributeError, ArithmeticError):
                    missing.append(dict(code=q.ticker, market=market, reason="과거 일봉 또는 당일 가격·거래량 자료 오류"))
                    continue
            for q, strategy, f in group:
                peers = [other["momentum"] for peer, _, other in group
                         if q.industry and peer.industry == q.industry and peer.ticker != q.ticker]
                try:
                    signal = evaluate(q, f, strategy, state, peers, allowed, pin.policy_hash)
                    signal.update(reference_session_date=target_day.isoformat(),
                                  price_basis="KIS_INTEGRATED_SNAPSHOT",
                                  historical_through=datetime.strptime(days[-1], "%Y%m%d").date().isoformat())
                    result.append((q, signal))
                except (KeyError, ValueError, TypeError, AttributeError, ArithmeticError):
                    # A single malformed or suspended symbol must not discard the
                    # other successfully computed observations in the same batch.
                    missing.append(dict(code=q.ticker, market=market, reason="전략 지표 계산 불가"))
    end = now_kst()
    if session.next_transition_at and end >= datetime.fromisoformat(session.next_transition_at):
        return {"rows": [], "markets": {}}
    missing.extend(dict(code=q.ticker, market=q.market, reason="분석 중 시세 만료") for q,r in result if not fresh(q,end,closed=closed))
    return {"rows": [r for q,r in result if fresh(q,end,closed=closed)], "markets": markets, "missing": missing}


def discover(path, scope, asof):
    """Cross-sectional discovery for the current session; no fabricated historical eligibility."""
    if not path.is_file() or market_session_service.get_session().phase != "REGULAR":
        return {"status":"UNAVAILABLE","rows":[]}
    codes = screen.discovery_codes()
    if not codes:
        return {"status":"UNAVAILABLE","rows":[]}
    with closing(_read(path)) as db:
        matched = {}
        for market in ("KOSPI","KOSDAQ"):
            if scope not in ("ALL",market):
                continue
            days = series_days(db,market,min(asof,(now_kst()-timedelta(days=1)).strftime("%Y%m%d")),1)
            if not days:
                continue
            for code,raw in db.execute(
                f"SELECT stock_code,row_json FROM stock_daily WHERE market=? AND bas_dd=? AND stock_code IN ({','.join('?' for _ in codes)})",
                (market,days[-1],*codes)):
                row=json.loads(raw)
                price=float(row.get("close") or 0)
                if isfinite(price) and price>0:
                    matched[code]=dict(code=code,market=market,name=row.get("name") or code,
                        current_price=price,data_date=datetime.strptime(days[-1],"%Y%m%d").date().isoformat(),
                        action_label="장중 발굴 · 검증 필요",strategy_easy_name="장중 전략 탐색",strategy="auto")
    return {"status":"READY","rows":[matched[c] for c in codes if c in matched],
            "observed_at":now_kst().isoformat(),"unmatched":len(codes)-len(matched)}
