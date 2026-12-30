"""Account-scoped history. Never create portfolio events from balance deltas."""
from __future__ import annotations

from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import json
import sqlite3
from threading import Lock
from types import SimpleNamespace

from app.integrations.kis.client import KisConfigurationError, normalize_environment, validate_account_settings
from app.integrations.kis.trades import TradeReadError, read_trades
from .domain import account_fingerprint

KST = timezone(timedelta(hours=9))
_import = Lock()


def _path(catalog):
    return catalog.db_path.with_suffix(".trades.sqlite3")


def _accounts(db):
    return [dict(row) for row in db.execute("""
        SELECT a.id, a.display_name AS name, a.account_kind AS kind
        FROM position_account a
        WHERE (a.account_kind='MANUAL' AND upper(coalesce(a.broker_environment,''))!='VIRTUAL'
               AND EXISTS(SELECT 1 FROM holding_position p WHERE p.position_account_id=a.id))
           OR (a.account_kind='BROKER' AND a.provider='KIS' AND upper(a.broker_environment)='REAL')
        ORDER BY a.account_kind,a.created_at DESC,a.id
    """)]


def _connected(db, cfg):
    if normalize_environment(cfg.kis_env) != "real":
        return None
    token = account_fingerprint(provider="KIS", broker_environment="REAL",
                                account_number=cfg.kis_account_no or "", product_code=cfg.kis_account_product_code)
    row = db.execute("""SELECT id FROM position_account WHERE account_kind='BROKER' AND provider='KIS'
        AND broker_environment='REAL' AND status='ACTIVE' AND external_account_fingerprint=?""", (token,)).fetchone()
    return row["id"] if row else None


def sync_trades(catalog, cfg, account, start: date, end: date, *, reader=read_trades, today=None):
    today = today or datetime.now(KST).date()
    if not today-timedelta(days=84) <= start <= end <= today or (end-start).days >= 31:
        raise TradeReadError("최근 85일 안에서 한 번에 최대 31일을 선택하세요.")
    validate_account_settings(cfg)
    with catalog.connection() as db:
        if not account or _connected(db, cfg) != account:
            raise TradeReadError("연결된 실계좌를 확인한 뒤 먼저 잔고를 동기화하세요.")
    if not _import.acquire(blocking=False):
        raise TradeReadError("다른 체결 조회가 진행 중이에요.")
    try:
        rows = reader(cfg, start, end)
        days = defaultdict(list)
        for row in rows:
            days[row["day"]].append(row)
        now = datetime.now(KST).isoformat()
        # A complete daily snapshot supersedes an older revision atomically.
        # Identical retries only update the check time. No account numbers or API payloads.
        with closing(sqlite3.connect(_path(catalog))) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS history(
                account TEXT, day TEXT, revision INTEGER, checked TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY(account,day,revision))""")
            db.execute("BEGIN IMMEDIATE")
            for n in range((end-start).days+1):
                day = (start+timedelta(days=n)).isoformat()
                data = json.dumps(sorted(days[day], key=lambda x:(x["ticker"],x["side"],x.get("order",[]))),
                                  ensure_ascii=False, sort_keys=True)
                prev = db.execute("""SELECT revision,data FROM history WHERE account=? AND day=?
                                   ORDER BY revision DESC LIMIT 1""",(account,day)).fetchone()
                if prev and prev[1] == data:
                    db.execute("UPDATE history SET checked=? WHERE account=? AND day=? AND revision=?",
                               (now,account,day,prev[0]))
                else:
                    if prev and data == "[]":
                        raise TradeReadError("기존 체결이 조회에서 사라져 이전 기록을 보존했어요. 명세를 확인하세요.")
                    db.execute("INSERT INTO history VALUES(?,?,?,?,?)",
                               (account,day,prev[0]+1 if prev else 1,now,data))
        return {"orders":sum(r["side"]!="RESULT" for r in rows), "start":start, "end":end}
    finally:
        _import.release()


def _broker_days(catalog, account, start, end):
    path = _path(catalog)
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True)) as db:
        return db.execute("""SELECT h.day,h.checked,h.data,h.revision FROM history h
            WHERE h.account=? AND h.day BETWEEN ? AND ? AND h.revision=(
                SELECT MAX(revision) FROM history WHERE account=h.account AND day=h.day)
            ORDER BY h.day DESC""",(account,start,end)).fetchall()


def _amount(raw):
    try:
        n = Decimal(str(raw))
        return n if n.is_finite() and n > 0 else None
    except InvalidOperation:
        return None


def _text(value):
    return format(value,"f") if value is not None else None


def trade_book(catalog, performance, account=None, start=None, end=None, offset=0, limit=20, cfg=None):
    today = datetime.now(KST).date()
    low, high = (start or date.min).isoformat(), (end or today).isoformat()
    if low > high or high > today.isoformat():
        raise TradeReadError("조회 기간을 확인하세요.")
    with catalog.connection() as db:
        db.execute("BEGIN")
        accounts = _accounts(db)
        linked = None
        if cfg and cfg.kis_account_no:
            try:
                linked = _connected(db,validate_account_settings(cfg))
            except (KisConfigurationError, ValueError):
                pass
        if not account and accounts:
            account = linked or accounts[0]["id"]
        selected = next((a for a in accounts if a["id"] == account),None)
        if not selected:
            if account:
                raise TradeReadError("계좌를 다시 선택하세요.")
            return {"accounts":[],"account":None,"items":[],"more":False,"today":today.isoformat()}
        broker = selected["kind"]=="BROKER"
        sync = db.execute("""SELECT observed_at FROM account_sync_run WHERE position_account_id=?
            AND status='COMPLETED' AND is_complete=1 ORDER BY julianday(observed_at) DESC LIMIT 1""",
            (account,)).fetchone() if broker else None
        events = db.execute("""
            SELECT e.*,s.name,s.ticker,COALESCE(e.effective_at,e.observed_at,e.created_at) AS stamp
            FROM holding_position_event e JOIN holding_position p ON p.id=e.position_id
            JOIN monitored_stock s ON s.id=p.monitored_stock_id
            WHERE p.position_account_id=? ORDER BY julianday(stamp) DESC,e.id DESC""",(account,)).fetchall()
        opened = db.execute("""SELECT s.market,s.ticker,p.current_quantity,p.current_cost_basis,p.opened_at
            FROM holding_position p JOIN monitored_stock s ON s.id=p.monitored_stock_id
            WHERE p.position_account_id=? AND p.status='OPEN'""",(account,)).fetchall()
    days = _broker_days(catalog,account,low,high) if broker else []
    items, missing, corrections = [], 0, 0
    sold = defaultdict(int)
    reductions = defaultdict(int)
    last_change = {}
    for day, checked, raw, revision in days:
        entries = json.loads(raw)
        names = {r["ticker"]:r["name"] for r in entries if "name" in r}
        for r in entries:
            if r["side"] == "SELL":
                sold[day,r["ticker"]] += Decimal(r["quantity"])
        for r in entries:
            # Never send order or branch numbers to the browser.
            r.pop("order",None)
            code = r["ticker"]
            last_change[code] = max(day,last_change.get(code,""))
            if r["side"] == "RESULT":
                r.update(name=names[code],quantity=str(sold[day,code]))
            items.append(dict(r, revision=revision))
    # Today's order totals have no reliable fill times. Require a later balance
    # observation before combining them with remaining shares.
    stale = bool(broker and items and (not sync or not sync[0] or
        datetime.fromisoformat(sync[0]).astimezone(KST).date().isoformat() < max(last_change.values()) or
        (max(last_change.values()) == today.isoformat() and
         datetime.fromisoformat(sync[0]) < datetime.fromisoformat(days[0][1]))))
    for event in events:
        dt = datetime.fromisoformat(event["stamp"]).astimezone(KST)
        day, code = dt.date().isoformat(), event["ticker"]
        last_change[code] = max(day,last_change.get(code,""))
        if not low <= day <= high:
            continue
        kind = event["event_type"]
        if broker:
            if kind == "RECONCILED" and Decimal(event["quantity_delta"]) < 0:
                reductions[day,code] -= Decimal(event["quantity_delta"])
            continue
        if kind not in {"OPENING_BALANCE","BUY","SELL","CORRECTION"}:
            continue
        price = _amount(event["unit_price"])
        qty = _amount(str(event["quantity_delta"]).removeprefix("-"))
        avg = _amount(event["before_average_price"])
        pnl = None
        if kind == "SELL":
            if qty and price and avg and str(event["quantity_delta"]).startswith("-"):
                pnl = qty*(price-avg)
            else:
                missing += 1
        elif kind in {"OPENING_BALANCE","CORRECTION"}:
            corrections += int(kind=="CORRECTION")
            price, qty = _amount(event["after_average_price"]), Decimal(event["after_quantity"])
        items.append(dict(day=day,time=dt.strftime("%H:%M:%S"),side=kind,ticker=code,name=event["name"],
                          quantity=_text(qty),price=_text(price),average=_text(avg),pnl=_text(pnl)))
    # KIS dates do not identify individual fills. Compare only the quantity observed
    # on that date; observations are never another source of realised P&L.
    differences = [dict(day=k[0],ticker=k[1],reduction=str(v),sold=str(sold[k]))
                   for k,v in reductions.items() if v != sold[k]]
    items.sort(key=lambda r:(r["day"],r.get("time",""),r["side"]=="RESULT"),reverse=True)
    values = [Decimal(r["pnl"]) for r in items if r.get("pnl") is not None]
    coverage = [d[0] for d in days]
    gaps = ((date.fromisoformat(coverage[0])-date.fromisoformat(coverage[-1])).days+1-len(days)) if days else 0
    # Never combine a prior period with today's holdings. Use only a single verified close.
    marks = set()
    holding = Decimal(0)
    if not start and not end and not stale:
        for p in opened:
            try:
                v = performance._valuation(SimpleNamespace(market=p["market"],ticker=p["ticker"]))
            except (sqlite3.Error, ValueError, ArithmeticError, KeyError):
                holding = None
                break
            basis,qty = _amount(p["current_cost_basis"]), _amount(p["current_quantity"])
            stamp = str(v.market_date or "")
            if (not v.available or not basis or not qty or not _amount(v.price)
                    or stamp < last_change.get(p["ticker"],"") or stamp > high):
                holding = None
                break
            marks.add(stamp)
            holding += qty*v.price-basis
        if len(marks)>1:
            holding = None
    else:
        holding = None
    if broker and days:
        first = max(low,coverage[-1])
        gaps += (date.fromisoformat(high)-date.fromisoformat(coverage[0])).days
        if start:
            gaps += (date.fromisoformat(first)-start).days
    partial = bool(stale or missing or differences or gaps or (broker and not days))
    realized = sum(values,Decimal(0)) if values or not partial else None
    total = realized+holding if not partial and holding is not None and realized is not None else None
    return dict(accounts=accounts,account=account,linked=linked==account,broker=broker,today=today.isoformat(),
                items=items[offset:offset+limit],more=len(items)>offset+limit,count=len(items),
                realized=_text(realized),holding=_text(holding),total=_text(total),open_count=len(opened),
                mark_date=next(iter(marks)) if marks and holding is not None else None,
                balance_stale=stale,missing=missing,corrections=corrections,partial=partial,differences=differences,
                start=coverage[-1] if days else None,end=coverage[0] if days else None,
                checked=max((d[1] for d in days),default=None),gaps=gaps,
                wins=sum(v>0 for v in values),losses=sum(v<0 for v in values),results=len(values))
