"""Explicit append-only archive of successful, server-computed paper replays.

This is NOT an operational holdings ledger or approval artifact. Reads never
initialize a file. Writes touch only the dedicated archive, not source DBs.
"""
from __future__ import annotations

from contextlib import closing
from datetime import date, datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3

VERSION="STOCKSCOPE_PAPER_HISTORY_V1"
MAX_RECORDS=1000
MAX_BYTES=100_000_000
MAX_PAYLOAD=2_000_000
SCHEMA="""CREATE TABLE IF NOT EXISTS paper_history (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, payload TEXT NOT NULL,
    payload_bytes INTEGER NOT NULL,
    cutoff TEXT NOT NULL, reference_date TEXT NOT NULL, initial_capital_won INTEGER NOT NULL,
    window_days INTEGER NOT NULL, net_pnl_won REAL NOT NULL, net_return_pct REAL NOT NULL
)"""


CHECKPOINT_SCHEMA="""CREATE TABLE IF NOT EXISTS paper_account_checkpoint (
    account_key TEXT NOT NULL, cutoff TEXT NOT NULL, snapshot_id TEXT NOT NULL UNIQUE,
    previous_snapshot_id TEXT, PRIMARY KEY(account_key,cutoff)
)"""


def account_key(inputs):
    if not inputs.get("fixed_start"):
        return None
    # The rolling-window selector and requested evaluation day do not define
    # the fixed-start account. All economically relevant parameters do.
    return _hash(_encode({k:inputs[k] for k in ("fixed_start","initial_capital_won",
        "position_limit","holding_days","round_trip_cost_pct")}))


def history_path(simulation_db, market_db):
    sim=Path(simulation_db).resolve()
    market=Path(market_db).resolve()
    tag=hashlib.sha256(str(market).encode("utf-8")).hexdigest()[:16]
    target=sim.with_name(sim.name+".paper-history-"+tag+".sqlite3")
    if target.resolve() in {sim,market}:
        raise ValueError("archive overlaps source")
    return target


def _body(status,**extra):
    return {"contract":VERSION,"status":status,"read_only":True,"production_change_allowed":False,**extra}


def _encode(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(",",":"),allow_nan=False)


def _hash(raw):
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _valid_number(value):
    return type(value) in {int,float} and math.isfinite(value)


def _validate(inputs,report):
    if (report.get("contract")!="STOCKSCOPE_SAVED_PORTFOLIO_V1" or report.get("status")!="READY"
        or report.get("read_only") is not True or report.get("performance_conclusion_allowed") is not False):
        raise ValueError("ineligible result")
    a,s=report["assumptions"],report["summary"]
    if any(a[k]!=inputs[k] for k in ("initial_capital_won","position_limit","holding_days","round_trip_cost_pct","window_days")):
        raise ValueError("input mismatch")
    if inputs.get("reference_date") and a["reference_date"]!=inputs["reference_date"]:
        raise ValueError("reference mismatch")
    if a.get("fixed_start")!=inputs.get("fixed_start"):
        raise ValueError("fixed start mismatch")
    if inputs.get("fixed_start"):
        span=(date.fromisoformat(a["reference_date"])-date.fromisoformat(inputs["fixed_start"])).days+1
        if not 1<=span<=365 or a.get("span_days")!=span or a.get("account_basis")!="FIXED_START_REPLAY_NOT_IMMUTABLE_LEDGER":
            raise ValueError("fixed period mismatch")
    max_trades=3000 if inputs.get("fixed_start") else 1000
    max_days=365 if inputs.get("fixed_start") else 90
    if (not all(_valid_number(s[k]) for k in ("final_equity_won","net_pnl_won","net_return_pct","available_cash_won","unsettled_won","open_mark_won"))
        or abs(s["final_equity_won"]-a["initial_capital_won"]-s["net_pnl_won"])>.01
        or abs(s["final_equity_won"]-s["available_cash_won"]-s["unsettled_won"]-s["open_mark_won"])>.01
        or not isinstance(report["trades"],list) or len(report["trades"])>max_trades
        or not isinstance(report["equity_curve"],list) or not 1<=len(report["equity_curve"])<=max_days
        or report["equity_curve"][-1]["date"]!=a["cutoff"]
        or abs(report["equity_curve"][-1]["equity_won"]-s["final_equity_won"])>.01):
        raise ValueError("unreconciled result")
    evidence=report["source_evidence"]
    if any(not re.fullmatch("[0-9a-f]{64}",evidence[k]) for k in ("capture_replay_hash","session_dates_hash")):
        raise ValueError("missing evidence")
    return a,s


def _decode_row(row):
    raw=row["payload"]
    if not isinstance(raw,str) or len(raw.encode("utf-8"))!=row["payload_bytes"] or row["payload_bytes"]>MAX_PAYLOAD or _hash(raw)!=row["id"]:
        raise ValueError("archive payload integrity")
    body=json.loads(raw)
    a,s=_validate(body["inputs"],body["report"])
    if any(row[k]!=a[k] for k in ("cutoff","reference_date","initial_capital_won","window_days")) or any(row[k]!=s[k] for k in ("net_pnl_won","net_return_pct")):
        raise ValueError("archive metadata integrity")
    return body


def _trade_map(report,cutoff):
    result={}
    for trade in report["trades"]:
        signal=date.fromisoformat(trade["signal_date"]).isoformat()
        if signal>cutoff:
            continue
        key=(trade["capture_id"],trade["sample_index"])
        if key in result:
            raise ValueError("duplicate trade identity")
        result[key]=trade
    return result


def checkpoint_conflict(previous,current):
    """Compare past confirmed outcomes, not a new strategy or execution proof.

    The underlying replay still runs from inception. Preserve the historical
    prefix and fail closed on a revision instead of silently advancing it.
    """
    cutoff=previous["assumptions"]["cutoff"]
    new_cutoff=current["assumptions"]["cutoff"]
    if new_cutoff<cutoff:
        return "ACCOUNT_DATE_REGRESSION"
    earlier=previous["equity_curve"]
    later=[p for p in current["equity_curve"] if p["date"]<=cutoff]
    if earlier!=later:
        return "ACCOUNT_HISTORY_CHANGED"
    old=_trade_map(previous,cutoff)
    new=_trade_map(current,cutoff)
    if old.keys()!=new.keys():
        return "ACCOUNT_HISTORY_CHANGED"
    fields=("capture_id","sample_index","market","ticker","name","strategy","signal_date")
    entry_fields=("entry_date","entry_price","shares","principal_won","cost_won")
    for ident,before in old.items():
        after=new[ident]
        if any(before.get(k)!=after.get(k) for k in fields):
            return "ACCOUNT_HISTORY_CHANGED"
        state=before["state"]
        if state=="PENDING_NEXT_SESSION" and before["signal_date"]==cutoff and new_cutoff>cutoff:
            # A signal at the last confirmed close had no entry session yet.
            if after.get("entry_date") is not None and after["entry_date"]<=cutoff:
                return "ACCOUNT_HISTORY_CHANGED"
            continue
        if state=="OPEN":
            if after["state"] not in {"OPEN","CLOSED"} or any(before.get(k)!=after.get(k) for k in entry_fields):
                return "ACCOUNT_HISTORY_CHANGED"
            if after["state"]=="CLOSED" and (not after.get("exit_date") or after["exit_date"]<=cutoff):
                return "ACCOUNT_HISTORY_CHANGED"
            if new_cutoff==cutoff and before!=after:
                return "ACCOUNT_HISTORY_CHANGED"
        elif state=="CLOSED":
            # Previously unsettled proceeds may acquire their T+2 date once
            # the necessary later confirmed sessions become available.
            b={k:v for k,v in before.items() if k!="settlement_date"}
            a={k:v for k,v in after.items() if k!="settlement_date"}
            if b!=a or (before.get("settlement_date") is not None and before["settlement_date"]!=after.get("settlement_date")):
                return "ACCOUNT_HISTORY_CHANGED"
            if before.get("settlement_date") is None and after.get("settlement_date") is not None:
                sessions=[p["date"] for p in current["equity_curve"]]
                due=sessions.index(after["exit_date"])+2
                if due>=len(sessions) or after["settlement_date"]!=sessions[due] or after["settlement_date"]<=cutoff:
                    return "ACCOUNT_HISTORY_CHANGED"
        elif before!=after:
            return "ACCOUNT_HISTORY_CHANGED"
    return None


def verify_checkpoint_chain(conn):
    present=conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='paper_account_checkpoint'").fetchone()
    if not present:
        return 0
    prior={}
    rows=conn.execute("SELECT * FROM paper_account_checkpoint ORDER BY account_key,cutoff LIMIT ?",(MAX_RECORDS+1,)).fetchall()
    if len(rows)>MAX_RECORDS:
        raise ValueError("checkpoint limit")
    for link in rows:
        row=conn.execute("SELECT * FROM paper_history WHERE id=?",(link["snapshot_id"],)).fetchone()
        if row is None:raise ValueError("checkpoint snapshot missing")
        body=_decode_row(row)
        key=account_key(body["inputs"])
        prev=prior.get(key)
        if key!=link["account_key"] or link["cutoff"]!=row["cutoff"] or link["previous_snapshot_id"]!=(prev[0] if prev else None):
            raise ValueError("checkpoint chain identity")
        if prev and checkpoint_conflict(prev[1],body["report"]):
            raise ValueError("checkpoint history changed")
        prior[key]=(row["id"],body["report"])
    return len(rows)


class PaperHistory:
    def __init__(self,path):
        self.path=Path(path)

    def _read(self):
        conn=sqlite3.connect(self.path.resolve().as_uri()+"?mode=ro",uri=True,timeout=3)
        conn.row_factory=sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        return conn

    def save(self,inputs,report):
        try:
            a,s=_validate(inputs,report)
            raw=_encode({"inputs":inputs,"report":report})
            size=len(raw.encode("utf-8"))
            if size>MAX_PAYLOAD:
                return {"status":"NOT_SAVED","reason":"PAYLOAD_LIMIT"}
            ident=_hash(raw)
            # Source directory already exists when a successful replay is possible.
            # Do not create unrelated directories or migrate any operating store.
            with closing(sqlite3.connect(self.path,timeout=5)) as conn:
                conn.row_factory=sqlite3.Row
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(SCHEMA)
                key=account_key(inputs)
                head=None
                if key is not None:
                    conn.execute(CHECKPOINT_SCHEMA)
                    head=conn.execute("SELECT * FROM paper_account_checkpoint WHERE account_key=? ORDER BY cutoff DESC LIMIT 1",(key,)).fetchone()
                    if head:
                        prior=conn.execute("SELECT * FROM paper_history WHERE id=?",(head["snapshot_id"],)).fetchone()
                        if prior is None:
                            return {"status":"NOT_SAVED","reason":"ARCHIVE_INTEGRITY"}
                        previous=_decode_row(prior)
                        if account_key(previous["inputs"])!=key or prior["cutoff"]!=head["cutoff"]:
                            return {"status":"NOT_SAVED","reason":"ARCHIVE_INTEGRITY"}
                        conflict=checkpoint_conflict(previous["report"],report)
                        if conflict:
                            return {"status":"NOT_SAVED","reason":conflict,"previous_id":head["snapshot_id"]}
                old=conn.execute("SELECT sequence,payload FROM paper_history WHERE id=?",(ident,)).fetchone()
                if old:
                    if old["payload"]!=raw:
                        return {"status":"NOT_SAVED","reason":"ARCHIVE_INTEGRITY"}
                    if key is not None and (head is None or a["cutoff"]>head["cutoff"]):
                        conn.execute("INSERT INTO paper_account_checkpoint VALUES (?,?,?,?)",
                                     (key,a["cutoff"],ident,head["snapshot_id"] if head else None))
                        conn.commit()
                    return {"status":"EXISTS","id":ident,"sequence":old["sequence"],"account_checkpoint":key is not None}
                count,total=conn.execute("SELECT COUNT(*),COALESCE(SUM(payload_bytes),0) FROM paper_history").fetchone()
                if count>=MAX_RECORDS or total+size>MAX_BYTES:
                    return {"status":"NOT_SAVED","reason":"ARCHIVE_LIMIT"}
                stamp=datetime.now(timezone.utc).isoformat()
                cur=conn.execute("INSERT INTO paper_history(id,created_at,payload,payload_bytes,cutoff,reference_date,initial_capital_won,window_days,net_pnl_won,net_return_pct) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (ident,stamp,raw,size,a["cutoff"],a["reference_date"],a["initial_capital_won"],a["window_days"],s["net_pnl_won"],s["net_return_pct"]))
                seq=cur.lastrowid
                if key is not None and (head is None or a["cutoff"]>head["cutoff"]):
                    conn.execute("INSERT INTO paper_account_checkpoint VALUES (?,?,?,?)",
                                 (key,a["cutoff"],ident,head["snapshot_id"] if head else None))
                conn.commit()
                return {"status":"SAVED","id":ident,"sequence":seq,"account_checkpoint":key is not None}
        except (sqlite3.Error,OSError,ValueError,TypeError,KeyError,OverflowError):
            return {"status":"NOT_SAVED","reason":"ARCHIVE_UNAVAILABLE"}

    def list(self,*,limit=20,before=None):
        if type(limit) is not int or not 1<=limit<=50 or (before is not None and (type(before) is not int or before<1)):
            return _body("INVALID_QUERY",items=[],next_before=None)
        if not self.path.exists():
            return _body("READY",items=[],next_before=None)
        try:
            with closing(self._read()) as conn:
                # Only metadata for list, full payload and integrity checked on open.
                sql="SELECT sequence,id,created_at,cutoff,reference_date,initial_capital_won,window_days,net_pnl_won,net_return_pct FROM paper_history"
                rows=conn.execute(sql+(" WHERE sequence<?" if before is not None else "")+" ORDER BY sequence DESC LIMIT ?",
                    (before,limit+1) if before is not None else (limit+1,)).fetchall()
            return _body("READY",items=[dict(r) for r in rows[:limit]],next_before=rows[limit-1]["sequence"] if len(rows)>limit else None)
        except (sqlite3.Error,OSError,ValueError):
            return _body("ARCHIVE_UNAVAILABLE",items=[],next_before=None)

    def get(self,ident):
        if not isinstance(ident,str) or not re.fullmatch("[0-9a-f]{64}",ident):
            return _body("INVALID_QUERY")
        if not self.path.exists():
            return _body("NOT_FOUND")
        try:
            with closing(self._read()) as conn:
                row=conn.execute("SELECT * FROM paper_history WHERE id=?",(ident,)).fetchone()
                if row is None:return _body("NOT_FOUND")
                try:
                    body=_decode_row(row)
                except (ValueError,TypeError,KeyError,OverflowError):
                    return _body("ARCHIVE_INTEGRITY")
                item={k:row[k] for k in row.keys() if k not in {"payload","payload_bytes"}}
                return _body("READY",item={**item,**body})
        except (sqlite3.Error,OSError,ValueError,TypeError,KeyError,OverflowError):
            return _body("ARCHIVE_UNAVAILABLE")
