"""Read-only fixed-basis EOD peak reference; never a total-return or fill claim."""
from __future__ import annotations

from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import sqlite3

from app.market.session_calendar_s21 import closure_evidence

KST = timezone(timedelta(hours=9))
MAX_DAYS = 1830


def _number(value):
    try:
        n = Decimal(str(value))
        return n if n.is_finite() else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def _text(value):
    return format(value, "f") if value is not None else None


def _local_date(value):
    stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return stamp.astimezone(KST).date() if stamp.tzinfo is not None else None


def _price_path(market_db: Path, market: str, ticker: str, start: date, cutoff: date):
    """Require every date to have a verified closure or a unique confirmed bar."""
    with closing(sqlite3.connect(Path(market_db).resolve().as_uri()+"?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        end_raw = conn.execute(
            "SELECT MAX(bas_dd) FROM day_status WHERE market=? AND kind='stock' AND status='data' AND bas_dd<=?",
            (market, cutoff.strftime("%Y%m%d")),
        ).fetchone()[0]
        if not end_raw:
            return "NO_CONFIRMED_SESSIONS", None, [], 0
        end = datetime.strptime(end_raw, "%Y%m%d").date()
        if end <= start:
            return "NO_CONFIRMED_SESSIONS", end, [], 0
        if (end-start).days > MAX_DAYS:
            return "RANGE_UNSUPPORTED", end, [], 0
        bounds = (market, start.strftime("%Y%m%d"), end_raw)
        statuses = {}
        for row in conn.execute("SELECT bas_dd,status FROM day_status WHERE market=? AND bas_dd>? AND bas_dd<=? AND kind='stock'", bounds):
            statuses.setdefault(row["bas_dd"], []).append(row["status"])
        quotes = {}
        for row in conn.execute(
            "SELECT bas_dd,row_json FROM stock_daily WHERE market=? AND bas_dd>? AND bas_dd<=? AND stock_code=?",
            (*bounds, ticker),
        ):
            quotes.setdefault(row["bas_dd"], []).append(row["row_json"])
        bars = []
        missing = 0
        day = start + timedelta(days=1)
        while day <= end:
            key = day.strftime("%Y%m%d")
            status = statuses.get(key, [])
            raw = quotes.get(key, [])
            if closure_evidence(day) is not None:
                # Conflicting market evidence on a closure cannot be treated as a bar.
                if "data" in status or raw:
                    missing += 1
            elif status != ["data"] or len(raw) != 1:
                missing += 1
            else:
                try:
                    payload = json.loads(raw[0])
                    close = _number(payload.get("close"))
                    if payload.get("date") not in (None, day.isoformat(), key) or close is None or close <= 0:
                        missing += 1
                    else:
                        bars.append((day, close))
                except (ValueError, TypeError, AttributeError):
                    missing += 1
            day += timedelta(days=1)
        return ("PRICE_PATH_INCOMPLETE" if missing else "REFERENCE_ONLY" if bars else "NO_CONFIRMED_SESSIONS"), end, bars, missing


def read_peak_references(conn, market_db: Path, stock_id: str, market: str, ticker: str, *, cutoff=None):
    """Use caller's read-only ledger snapshot. Unchanged initial balance only."""
    upper = cutoff or datetime.now(KST).date()-timedelta(days=1)
    positions = conn.execute(
        "SELECT p.*,a.display_name FROM holding_position p JOIN position_account a ON a.id=p.position_account_id "
        "WHERE p.monitored_stock_id=? AND p.status='OPEN' AND a.account_kind IN ('MANUAL','BROKER') "
        "AND COALESCE(a.broker_environment,'REAL')!='VIRTUAL' ORDER BY p.id", (stock_id,),
    ).fetchall()
    result = []
    for position in positions:
        item = dict(position_id=position["id"], account_name=position["display_name"],
                    status="BASIS_UNVERIFIED", tracking_start_date=None, evaluated_through=None,
                    observed_sessions=0, unresolved_sessions=0, peak_close=None, peak_date=None,
                    peak_return_pct=None, current_return_pct=None, drawdown_from_peak_pct=None,
                    return_decline_percentage_points=None, average_price=None)
        result.append(item)
        events = conn.execute(
            "SELECT * FROM holding_position_event WHERE position_id=? LIMIT 2", (position["id"],),
        ).fetchall()
        if len(events) != 1 or events[0]["event_type"] != "OPENING_BALANCE":
            continue
        event = events[0]
        avg = _number(position["current_average_price"])
        qty = _number(position["current_quantity"])
        if (avg is None or avg <= 0 or qty is None or qty <= 0
                or _number(event["after_quantity"]) != qty or _number(event["after_average_price"]) != avg
                or _number(position["current_cost_basis"]) != qty*avg):
            continue
        try:
            start = _local_date(event["effective_at"])
        except (ValueError, TypeError, OverflowError):
            continue
        if start is None:
            continue
        item.update(tracking_start_date=start.isoformat(), average_price=_text(avg))
        try:
            state, end, bars, missing = _price_path(market_db, market, ticker, start, upper)
        except (sqlite3.Error, OSError, ValueError, TypeError):
            item["status"] = "MARKET_UNAVAILABLE"
            continue
        item.update(status=state, evaluated_through=end.isoformat() if end else None,
                    observed_sessions=len(bars), unresolved_sessions=missing)
        if state != "REFERENCE_ONLY":
            continue
        peak_day, peak = max(bars, key=lambda b:b[1])
        current = bars[-1][1]
        peak_return = (peak/avg-1)*100
        current_return = (current/avg-1)*100
        item.update(peak_close=_text(peak), peak_date=peak_day.isoformat(),
                    peak_return_pct=_text(peak_return), current_return_pct=_text(current_return),
                    drawdown_from_peak_pct=_text((current/peak-1)*100),
                    return_decline_percentage_points=_text(current_return-peak_return))
    return result
