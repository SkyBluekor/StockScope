"""Read-only evidence for an observed price event. No accounts sent to KIS."""
from contextlib import closing
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path
import os
import sqlite3
from threading import BoundedSemaphore, Lock
from time import monotonic

from app.backtest.market_store import HistoricalMarketStore
from app.integrations.kis import screen
from app.market.gainers import _read
from app.market.kst import now_kst
from app.market.live_review import START, fresh, timeframes
from app.market.screen_study import adjusted_basis, bar_ok, gap, prices, series_days
from app.market.technical import TechnicalAnalyzer
from app.market_session.service import market_session_service
from app.quotes import quote_service

_slots = BoundedSemaphore(2)
_locks = [Lock() for _ in range(32)]


def store_path():
    return Path(os.getenv("STOCKSCOPE_MARKET_STORE_DB") or os.getenv("STOCKSCOPE_MARKET_DB")
                or HistoricalMarketStore._default_db)


def daily(path, market, code, day, base):
    if not path.is_file():
        return None
    with closing(_read(path)) as db:
        days = series_days(db, market, (datetime.fromisoformat(day)-timedelta(days=1)).strftime("%Y%m%d"), 60)
        if len(days) < 25 or gap(days+[day]):
            return None
        bars = prices(db, market, code, days)
    if not bars or not all(map(bar_ok, bars)) or not adjusted_basis(bars) or float(bars[-1]["close"]) != float(base):
        return None
    t = TechnicalAnalyzer().analyze(bars)
    return {k: t[k] for k in ("ma20", "ma20_slope_pct", "atr14", "rsi14", "date_to")}


@lru_cache(maxsize=96)
def _evidence(key, phase, day, end, base, path):
    # One request group per completed five-minute window. A failed group can
    # be retried after 30s. Never block the normal price/stop polling loop.
    start = START[phase]
    code = key.ticker
    rows = screen.minutes(code, day, end, start)
    bars = timeframes(rows, start, end, levels=True)
    if bars[0]["status"] != "CLOSED":
        raise ValueError("missing five-minute close")
    prior = timeframes(rows, start, end-5)[0]
    try:
        trend = daily(path, key.market, code, day, base)
    except (ValueError, TypeError, KeyError, sqlite3.Error, OverflowError):
        trend = None
    breadth = None
    if phase == "REGULAR":
        try:
            breadth = screen.breadth(key.market, (key.credential_fingerprint, day))
        except Exception:
            pass
    return dict(bars=bars, prior_volume=prior.get("volume"), daily=trend, breadth=breadth)


_failures = {}


def _window(session, now):
    if not session.market_active or session.phase not in START:
        return None
    start = START[session.phase]
    cursor = now.hour*60 + now.minute
    end = start + (cursor-start)//5*5
    if end < start+5:
        return None
    return session.phase, now.strftime("%Y%m%d"), end


def read_flow(stock):
    now = now_kst()
    window = _window(market_session_service.get_session(), now)
    if not window:
        return {"status": "PENDING"}
    phase, day, end = window
    key = quote_service.resolve_key(market=stock.market, ticker=stock.ticker)
    quote = quote_service.store.peek_holding_receipt(key)
    if (not quote or quote.environment != "real" or quote.venue != "INTEGRATED"
            or (quote.market, quote.ticker) != (stock.market, stock.ticker)
            or not fresh(quote, now)):
        return {"status": "STALE"}
    # Do not serve an unverified last stream tick after a disconnect.
    if quote.transport == "WEBSOCKET":
        from app.quotes.websocket_manager import quote_websocket_manager
        if not quote_websocket_manager.is_subscription_ready(key):
            return {"status": "STALE"}
    lock = _locks[hash(key) % len(_locks)]
    with lock:
        ident = (key, window)
        if monotonic() < _failures.get(ident, 0):
            return {"status": "GAP"}
        if not _slots.acquire(blocking=False):
            return {"status": "BUSY"}
        try:
            data = _evidence(key, phase, day, end, quote.base_price, store_path())
        except Exception:
            if len(_failures) >= 96:
                _failures.clear()
            _failures[ident] = monotonic()+30
            return {"status": "GAP"}
        finally:
            _slots.release()
    if window != _window(market_session_service.get_session(), now_kst()):
        return {"status": "EXPIRED"}
    boundary = now.replace(hour=end//60, minute=end%60, second=0, microsecond=0)
    return dict(status="READY", market=stock.market, ticker=stock.ticker, stock_id=stock.id,
                phase=phase, end=boundary.isoformat(), **data)


def outcomes(path, market, code, day, today):
    """Matched future sessions only. Never interpolate suspensions or missing dates."""
    if day >= today or not path.is_file():
        return []
    with closing(_read(path)) as db:
        days = [row[0] for row in db.execute("""
            SELECT s.bas_dd FROM day_status s JOIN day_status i USING(market,bas_dd)
            WHERE s.kind='stock' AND i.kind='index' AND s.status='data' AND i.status='data'
            AND s.market=? AND s.bas_dd>=? AND s.bas_dd<? ORDER BY s.bas_dd LIMIT 21
        """, (market, day, today))]
        if not days or days[0] != day:
            return []
        result = []
        for n in (1, 3, 5, 10, 20):
            span = days[:n+1]
            if len(span) < n+1 or gap(span):
                break
            bars = prices(db, market, code, span)
            if not bars or not all(map(bar_ok, bars)) or not adjusted_basis(bars):
                break
            result.append(dict(n=n, day=span[-1], close=float(bars[-1]["close"]),
                               next_open=float(bars[1]["open"]),
                               high=max(float(r["high"]) for r in bars[1:]),
                               low=min(float(r["low"]) for r in bars[1:])))
        return result
