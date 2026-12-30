"""Position-scoped review. Never edits the source analysis or submits orders."""
from contextlib import closing
from datetime import datetime, timedelta
import sqlite3
from decimal import Decimal as D, ROUND_CEILING
import json
from uuid import uuid4

from app.backtest.entry_risk_guide import _krx_tick_size
from app.market.kst import now_kst
from app.market.live_review import fresh, facts, evaluate, market_state, confirmed_close_breadth
from app.market.gainers import _read
from app.market.screen_study import series_days, gap, prices
from app.market_session.service import market_session_service
from app.quotes import quote_service
from .target_flow import read_flow

FIELDS = ("stop_price", "target1_price", "target2_price")


def tick(value):
    step = D(str(_krx_tick_size(float(value))))
    return (value / step).to_integral_value(rounding=ROUND_CEILING) * step


def levels(row):
    if row and all(row[k] is not None for k in FIELDS):
        triple = tuple(D(str(row[k])) for k in FIELDS)
        if 0 < triple[0] < triple[1] < triple[2]:
            return triple
    return None


def intraday(path, q, revision, flow, now):
    """Recalculate the actual selected strategy on an explicitly provisional daily candle."""
    day = now.strftime("%Y%m%d")
    if not revision or not path.is_file():
        return None
    with closing(_read(path)) as db:
        days = series_days(db, q.market, (now-timedelta(days=1)).strftime("%Y%m%d"), 119)
        basis = revision["market_date"].replace("-", "")
        if len(days) < 60 or gap(days + [day]) or basis not in {days[-1], day}:
            return None
        bars = prices(db, q.market, q.ticker, days)
        if not bars or D(str(bars[-1]["close"])) != q.base_price:
            return None
        breadth = flow.get("breadth")
        if market_session_service.get_session().phase=="AFTER_MARKET":
            breadth = confirmed_close_breadth(db,q.market,day)
        state = market_state(db, q.market, days, breadth)
        f = facts(q, bars, day)
    signal = evaluate(q, f, revision["strategy_key"].lower(), state, [])
    return dict(signal, regime=state["regime"], candle="FORMING")


def observe(service, source):
    stock = service.catalog.get_monitored_stock(source["stock"]["id"])
    session = market_session_service.get_session()
    if session.market_active:
        q = quote_service.get_quote(market=stock.market, ticker=stock.ticker).snapshot
        if (q.environment == "real" and q.venue == "INTEGRATED"
                and (q.market, q.ticker) == (stock.market, stock.ticker) and fresh(q, now_kst())):
            flow = read_flow(stock)
            try:
                signal = intraday(service.chart.market_store_db, q, source["latest"], flow, now_kst())
            except (ValueError, TypeError, KeyError, ArithmeticError, AttributeError, sqlite3.Error, StopIteration):
                signal = None
            flow = dict(flow, signal=signal)
            if fresh(q, now_kst()) and market_session_service.get_session().phase == session.phase:
                return q.current_price, dict(flow, quote_time=q.received_at.isoformat(), transport=q.transport,
                                             trade_time=q.provider_timestamp)
    elif (session.phase == "CLOSED" and session.trading_day
          and source["valuation"]["market_date"] == session.local_date):
        return D(str(source["valuation"]["price"])), {"status": "CLOSE"}
    return None, {}


def scenarios(prices, price, pos, fee):
    if not prices or not price:
        return None
    stop, target, _ = prices
    qty, avg = D(pos["current_quantity"]), D(pos["current_average_price"])
    cost = avg * fee / 100
    # Scenario at an assumed execution price and round-trip cost. No forecast.
    return dict(levels=list(map(str, prices)), at_stop=str((stop-avg-cost)*qty),
                at_target=str((target-avg-cost)*qty), downside=str((price-stop)*qty),
                reward_risk=str(round((target-price)/(price-stop), 2)) if price > stop else None)


def choose(source, price, flow, prior, approved, blocked):
    active = source["active"]
    old = levels(active)
    evidence = source["evidence"]
    if blocked:
        return None, blocked
    if active and not old:
        return None, "기존 계획 가격 누락 · 관리 계획 확인"
    if old and (price <= old[0] or evidence["plan_state"] == "STOP_BREACHED"):
        return None, "손절선 이탈 · 매도 검토, 손절가 변경 차단"
    if not evidence["proposal_ready"] or not evidence["new_plan_horizon_activatable"]:
        return None, "분석 기준일 또는 투자 기간 확인 후 다시 분석"
    signal = flow.get("signal")
    if flow.get("transport") and not signal:
        return None, "장중 지표 계산 불가 · 일봉 이력과 기준가 확인"
    if not prior and source["latest"]["risk_state"] != "READY":
        return None, "새 분석의 위험 조건 미충족 · 기존 보호 기준 우선"
    candidate = levels(prior or source["latest"])
    if not candidate:
        return None, "유효한 손절·목표가 부족 · 종목 재분석 필요"
    stop, first, second = map(tick, candidate)
    if old and (price >= old[1] or evidence["plan_state"].startswith("TARGET")):
        return None, "목표 도달 · 기존 목표 유지, 수익 보호 판단 확인"
    if not prior and signal and signal["risk"] and (not old or stop <= old[0]):
        return None, "추가 매수 보류 · " + signal["risk"][0]
    if flow.get("status") == "READY" and old and not prior and signal and not signal["risk"]:
        bars, daily = flow["bars"], flow.get("daily")
        # Tighten only on completed closes, never on a forming high.
        if (daily and daily.get("atr14") and (daily.get("ma20_slope_pct") or 0) > 0
                and len(bars)>=2 and signal["regime"] == "TREND_UP"
                and all(b["status"] == "CLOSED" and b["change"] > 0 for b in bars[:2])
                and price >= D(str(bars[0]["close"])) > D(source["position"]["current_average_price"])):
            trail = tick(D(str(bars[0]["close"])) - 2 * D(str(daily["atr14"])))
            # Shadow comparator only. It cannot move a live stop without validation.
            flow["atr_trial_stop"] = str(trail)
    if old and not prior:
        first, second = min(first, tick(old[1])), min(second, tick(old[2]))
    if not 0 < stop < price < first < second:
        return None, "현재가가 새 계획 범위 밖 · 시세와 목표가 확인"
    if stop >= D(str(source["valuation"]["price"])):
        return None, "새 손절선이 확정 종가 이상 · 다음 종가 확인 후 재평가"
    if (stop, first, second) == old:
        return None, "적용 중인 계획과 동일"
    if old and stop < old[0] and not approved:
        return (stop, first, second), "손절가 하향은 승인 필요"
    if old and not prior and not approved and first < old[1]:
        if (first-price)*(price-old[0]) < (old[1]-price)*(price-stop):
            return None, "현재가 기준 손익비가 기존 계획보다 낮음"
    return (stop, first, second), ("이전 계획 복원" if prior else
            "손절가 하향 승인" if approved else "위험 축소 또는 호가 정렬" if old else "첫 계획 설정")


def had_stop(catalog, pos, active):
    from app.watch.personal import AlertStore
    path = AlertStore(catalog.db_path).path
    if not path.is_file():
        return False
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        return bool(conn.execute("""
            SELECT 1 FROM events WHERE json_extract(body,'$.zone')='STOP'
            AND json_extract(body,'$.environment')='real'
            AND json_extract(body,'$.position_id')=? LIMIT 1""",
            (pos["id"],)).fetchone())


def history(catalog, pid):
    with closing(catalog.connect()) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='holding_plan_review'").fetchone():
            return []
        return [json.loads(row[0]) for row in db.execute(
            "SELECT result FROM holding_plan_review WHERE position_id=? ORDER BY rowid DESC LIMIT 20", (pid,))]


def review(service, sync, pid, *, restore=None, approval=None, fee=D("0"), observer=observe):
    source = service._current_source(pid)
    pos, active = source["position"], source["active"]
    if pos["status"] != "OPEN":
        raise ValueError("종료된 보유 기록입니다.")
    price, flow, blocked = None, {}, None
    try:
        if not sync.matches_position(pos, source["stock"]["ticker"]):
            blocked = "잔고 불일치 · 잔고 동기화 후 다시 판단"
        else:
            blocked = "최신 시세 미확인 · 거래 시간과 KIS 연결 확인"
            price, flow = observer(service, source)
            if price and price > 0:
                blocked = None
    except Exception:
        blocked = blocked or "잔고 조회 실패 · 계좌 설정과 연결 확인"
    current = service._current_source(pid)
    if source["input_fingerprint"] != current["input_fingerprint"]:
        raise ValueError("판단 중 잔고나 분석이 변경됐어요. 다시 판단하세요.")
    with closing(service.catalog.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if (db.execute("SELECT * FROM holding_position WHERE id=?", (pid,)).fetchone() != pos
                or service._active_plan(db, pid) != active
                or service._latest_revision(db, pos["monitored_stock_id"]) != source["latest"]):
            raise ValueError("보유 정보가 바뀌었어요. 다시 판단하세요.")
        db.execute("""CREATE TABLE IF NOT EXISTS holding_plan_review (
            id TEXT PRIMARY KEY, position_id TEXT NOT NULL, result TEXT NOT NULL)""")
        if flow.get("quote_time"):
            if any((now_kst()-datetime.fromisoformat(ts)).total_seconds() >= 15
                   for ts in (flow["quote_time"],flow.get("trade_time")) if ts):
                blocked = "조회 중 시세 지연 · 다시 판단하세요."
        prior = None
        if restore:
            if not active or restore != active["id"] or not active["previous_plan_id"]:
                raise ValueError("복원할 계획이 바뀌었어요. 다시 확인하세요.")
            prior = db.execute("""SELECT * FROM holding_management_plan WHERE id=? AND position_id=?
                                 AND status='SUPERSEDED'""", (active["previous_plan_id"], pid)).fetchone()
            if not prior:
                raise ValueError("이전 계획을 찾을 수 없어요.")
        candidate, reason = choose(source, price, flow, prior, False, blocked)
        lower = bool(candidate and active and candidate[0] < D(active["stop_price"]))
        if lower and (had_stop(service.catalog, pos, active) or db.execute("""SELECT 1 FROM holding_plan_review WHERE position_id=?
                AND json_extract(result,'$.breached')=1 LIMIT 1""",
                (pid,)).fetchone()):
            candidate, lower, reason = None, False, "기존 손절 이탈 기록 · 손절가 하향 차단"
        after = scenarios(candidate, price, pos, fee)
        if approval:
            row = db.execute("SELECT id,result FROM holding_plan_review WHERE position_id=? ORDER BY rowid DESC LIMIT 1",
                             (pid,)).fetchone()
            last = json.loads(row[1]) if row else {}
            if not (lower and row and row[0] == approval and last.get("approval") == approval
                    and last.get("input") == source["input_fingerprint"] and last.get("restore") == restore and D(last["fee"]) == fee
                    and last["candidate"]["levels"] == after["levels"]):
                raise ValueError("승인 대상이 바뀌었어요. 다시 판단하세요.")
            candidate, reason = choose(source, price, flow, prior, True, blocked)
        uid = str(uuid4())
        record = dict(id=uid, input=source["input_fingerprint"], time=service.clock(), reason=reason,
                      price=str(price) if price else None, before=scenarios(levels(active), price, pos, fee),
                      fee=str(fee), breached=bool(active and (source["evidence"]["plan_state"]=="STOP_BREACHED"
                                            or (price and price <= D(active["stop_price"])))),
                      candidate=after, restore=restore, approval=uid if lower and not approval else None,
                      applied=False, plan_id=active["id"] if active else None,
                      undo=active["id"] if active and active["previous_plan_id"] else None,
                      version=active["plan_version"] if active else None, flow=flow,
                      analysis=source["latest"]["id"] if source["latest"] else None,
                      quantity=pos["current_quantity"], average=pos["current_average_price"])
        if candidate and not record["approval"]:
            plan = service.management._apply_analysis_plan_in_conn(
                db, position_id=pid, analysis_revision_id=prior["source_analysis_revision_id"] if prior else record["analysis"],
                reviewed_levels=candidate, approved_previous_id=active["id"] if approval else None,
                change_reason=reason)
            record.update(applied=True, plan_id=plan.id, version=plan.plan_version, undo=plan.id if active else None)
        db.execute("INSERT INTO holding_plan_review VALUES(?,?,?)",
                   (uid, pid, json.dumps(record, ensure_ascii=False, default=str)))
    return record


def compare_plans(path, market, code, record, today, slip_bps):
    """Matched 5/10/20-session shadow exits. A close can only signal the next open."""
    from app.market.kst import SEOUL_TZ
    from app.market.screen_study import adjusted_basis, bar_ok
    if not record["applied"] or not record["before"] or not path.is_file():
        return []
    day = datetime.fromisoformat(record["time"]).astimezone(SEOUL_TZ).strftime("%Y%m%d")
    if day >= today:
        return []
    with closing(_read(path)) as db:
        days = [r[0] for r in db.execute("""
            SELECT s.bas_dd FROM day_status s JOIN day_status i USING(market,bas_dd)
            JOIN main_index_daily m USING(market,bas_dd)
            WHERE s.kind='stock' AND i.kind='index' AND s.status='data' AND i.status='data'
              AND s.market=? AND s.bas_dd>=? AND s.bas_dd<? ORDER BY s.bas_dd LIMIT 21
        """, (market, day, today))]
        if not days or days[0] != day:
            return []
        bars = prices(db, market, code, days)
    qty, avg = D(record["quantity"]), D(record["average"])
    cost = avg * D(record["fee"]) / 100

    def exit_pnl(span, plan=None):
        fill = span[-1]["open"]
        why = "기간 종료"
        if plan:
            stop, goal = map(D, plan["levels"][:2])
            for previous, following in zip(span[1:-1], span[2:]):
                close = D(str(previous["close"]))
                if close <= stop or close >= goal:
                    fill = following["open"]
                    why = "손절" if close <= stop else "1차 목표"
                    break
        return dict(reason=why, pnl=str(round(qty*(D(str(fill))*(1-D(slip_bps)/10000)-avg-cost), 2)))

    rows = []
    for n in (5, 10, 20):
        span = bars[:n+1]
        if len(span) <= n or gap(days[:n+1]) or not all(map(bar_ok,span)) or not adjusted_basis(span):
            break
        rows.append(dict(n=n, old=exit_pnl(span,record["before"]), new=exit_pnl(span,record["candidate"]),
                         hold=exit_pnl(span), next_open=exit_pnl(span[:2])))
    return rows
