"""P1 comparison-sample observation; reuse S22 market evidence checks.

Raw close changes only, not executable returns. Read paths never write or
fetch. Explicit refresh appends immutable revisions, not new Scanner signals.
"""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from typing import Any

from app.jev.prospective_incremental_s22 import (
    HORIZONS, MAX_BATCH_CAPTURES, IncrementalObservationError,
    _as_of, _batch, _close, _closure_conflicts, _cursor, _db, _encode_cursor,
    _market_days, _market_row, _number,
)
from app.market.session_calendar_s21 import CALENDAR_VERSION, unresolved_weekdays
from app.prospective.decision_ledger import (
    VERSION as LEDGER_VERSION, _connect, _ready, read_decision_ledger,
)
from app.prospective.models import canonical_json, digest_json

VERSION = "P1_COMPARISON_RAW_CLOSE_V1"
TABLE = "scanner_comparison_observation_revision"
MAX_SAMPLES = 500


def _reply(status: str, **extra: Any) -> dict:
    return {
        "status": status, "version": VERSION,
        "basis": "RAW_EOD_CLOSE_CHANGE_NOT_EXECUTABLE_OR_TOTAL_RETURN",
        "corporate_action_adjustment_verified": False,
        "external_provider_calls": 0, "market_db_writes": 0,
        "simulation_db_writes": 0, **extra,
    }


def _key(cid, member, horizon):
    return cid, LEDGER_VERSION, member["market"], member["ticker"], horizon


def _latest(conn, cid, member, horizon, has_table=True):
    if not has_table:
        return None
    return conn.execute(
        f"SELECT revision_id,evidence_hash,observation_json FROM {TABLE} "
        "WHERE capture_run_id=? AND version=? AND market=? AND ticker=? AND horizon_days=? "
        "ORDER BY revision_id DESC LIMIT 1", _key(cid, member, horizon),
    ).fetchone()


def _pct(end, start):
    return round(float((end-start)/start*Decimal("100")),4)


def _market_windows(conn, scope, signal, cutoff):
    reference = None
    if signal <= cutoff:
        ref = _market_days(conn,scope,signal-timedelta(days=1),signal)
        if len(ref)==1 and ref[0][0]==signal:
            reference = ref[0][1]
    future = _market_days(conn,scope,signal,cutoff) if signal<cutoff else []
    dates = [d for d,_ in future]
    states = {}
    for h in HORIZONS:
        until = dates[h-1] if len(dates)>=h else cutoff
        if signal>cutoff:
            state = "AWAITING_FUTURE_DAYS"
        elif reference is None:
            state = "SIGNAL_MARKET_EOD_MISSING"
        elif _closure_conflicts(conn,scope,signal,until):
            state = "CLOSURE_DATA_CONFLICT"
        elif unresolved_weekdays(signal,until,dates):
            state = "UNVERIFIED_CALENDAR_OR_DATA_GAP"
        elif len(dates)<h:
            state = "AWAITING_FUTURE_DAYS"
        else:
            state = "READY"
        states[h] = state
    return reference, future, states


def evaluate_comparison_capture(simulation_db: Path, market_db: Path, *,
                                capture_id: str, as_of: str | None = None,
                                today: date | None = None) -> dict:
    try:
        cutoff = _as_of(as_of,today)
        page = read_decision_ledger(db_path=simulation_db,capture_id=capture_id,
                                    sampled_only=True,limit=MAX_SAMPLES)
        if page["status"]!="AVAILABLE":
            return _reply(page["status"],members=[])
        summary,members,cid = page["summary"],page["members"],page["capture_id"]
        if page["total"]!=summary["sampled_count"] or len(members)!=page["total"]:
            return _reply("SAMPLE_COUNT_OR_LIMIT_MISMATCH",members=[])
        signal = date.fromisoformat(summary["signal_date"])
        counts,output,market_cache = Counter(),[],{}
        with closing(_db(Path(market_db))) as market, closing(_db(Path(simulation_db))) as sim:
            group = sim.execute(
                "SELECT s.ledger_hash,c.status FROM scanner_comparison_set s "
                "JOIN prospective_capture_run c ON c.id=s.capture_run_id "
                "WHERE s.capture_run_id=? AND s.version=?", (cid,LEDGER_VERSION),
            ).fetchone()
            if not group or tuple(group)!=(page["ledger_hash"],"COMPLETE"):
                return _reply("EVIDENCE_IDENTITY_MISMATCH",members=[])
            has_table = sim.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(TABLE,)).fetchone() is not None
            for member in members:
                scope,ticker = member["market"],member["ticker"]
                if member["signal_date"]!=signal.isoformat() or not member["sampled"]:
                    return _reply("MEMBER_IDENTITY_MISMATCH",members=[])
                member_hash = digest_json(member)
                actual = sim.execute(
                    "SELECT member_hash FROM scanner_comparison_member WHERE "
                    "capture_run_id=? AND version=? AND market=? AND ticker=? AND sampled=1",
                    (cid,LEDGER_VERSION,scope,ticker),
                ).fetchone()
                if not actual or actual["member_hash"]!=member_hash:
                    return _reply("MEMBER_HASH_MISMATCH",members=[])
                sample_hash = None
                if member["sample_index"] is not None:
                    sample = sim.execute(
                        "SELECT market,ticker,signal_date,snapshot_json,snapshot_hash "
                        "FROM prospective_recommendation_sample WHERE capture_run_id=? AND sample_index=?",
                        (cid,member["sample_index"]),
                    ).fetchone()
                    if (not sample or (sample["market"],sample["ticker"],sample["signal_date"])
                            !=(scope,ticker,signal.isoformat())
                            or digest_json(json.loads(sample["snapshot_json"]))!=sample["snapshot_hash"]):
                        return _reply("RETURNED_SOURCE_MISMATCH",members=[])
                    sample_hash=sample["snapshot_hash"]
                if scope not in market_cache:
                    market_cache[scope]=_market_windows(market,scope,signal,cutoff)
                ref_index,future,states=market_cache[scope]
                reference=_market_row(market,scope,ticker,signal) if ref_index else None
                start=_close(reference,signal,ticker)
                windows={}
                # Read a stock's price path once, not once per horizon.
                target_rows=[_market_row(market,scope,ticker,day) for day,_ in future[:max(HORIZONS)]]
                for h in HORIZONS:
                    state=states[h]
                    w={"status":state,"signal_close_change_pct":None,"market_close_change_pct":None,
                       "excess_close_change_pp":None,"saved_revision_id":None,"latest_saved_revision_id":None}
                    prior=_latest(sim,cid,member,h,has_table)
                    if prior:
                        w["latest_saved_revision_id"]=prior["revision_id"]
                    if state=="READY":
                        end_day,end_index=future[h-1]
                        end=_close(target_rows[h-1],end_day,ticker)
                        if start is None:
                            w["status"]="SIGNAL_REFERENCE_PRICE_MISSING"
                        elif end is None:
                            w["status"]="PRICE_MISSING"
                        else:
                            change=_pct(end,start)
                            market_change=_pct(_number(json.loads(end_index)["close"]),
                                               _number(json.loads(ref_index)["close"]))
                            record={
                                "target_date":end_day.isoformat(),"reference_close":str(start),
                                "target_close":str(end),"signal_close_change_pct":change,
                                "market_close_change_pct":market_change,
                                "excess_close_change_pp":round(change-market_change,4),
                                "missing_intermediate_stock_bars":sum(
                                    _close(raw,day,ticker) is None
                                    for (day,_),raw in zip(future[:h],target_rows[:h])
                                ),
                            }
                            fingerprint=digest_json({
                                "algorithm":VERSION,"calendar":CALENDAR_VERSION,"capture_id":cid,
                                "member_hash":member_hash,"returned_snapshot_hash":sample_hash,
                                "horizon":h,"reference_row":reference,"reference_index":ref_index,
                                "sessions":[[day.isoformat(),idx,raw]
                                    for (day,idx),raw in zip(future[:h],target_rows[:h])],
                            })
                            w.update(record,status="OBSERVED",evidence_hash=fingerprint,record=record)
                            if prior and prior["evidence_hash"]==fingerprint and prior["observation_json"]==canonical_json(record):
                                w["saved_revision_id"]=prior["revision_id"]
                    counts[w["status"]]+=1
                    windows[f"{h}d"]=w
                output.append({**{k:member.get(k) for k in (
                    "market","ticker","name","role","reason","action","rank","sample_index",
                    "inclusion_num","inclusion_den")}, "member_hash":member_hash,"windows":windows})
        return _reply("AVAILABLE",capture_id=cid,summary=summary,ledger_hash=page["ledger_hash"],
                      as_of_eod=cutoff.isoformat(),counts=dict(counts),members=output)
    except (IncrementalObservationError,OSError,sqlite3.Error,ValueError,TypeError,KeyError,ArithmeticError):
        return _reply("OBSERVATION_SOURCE_UNAVAILABLE",members=[])


def _install(conn):
    conn.execute(f"""CREATE TABLE IF NOT EXISTS {TABLE}(
        revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
        capture_run_id TEXT NOT NULL, version TEXT NOT NULL,
        market TEXT NOT NULL, ticker TEXT NOT NULL,
        horizon_days INTEGER NOT NULL CHECK(horizon_days IN (5,10,20)),
        member_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL,
        observation_json TEXT NOT NULL, as_of_eod TEXT NOT NULL,
        recorded_at TEXT NOT NULL, previous_revision_id INTEGER,
        FOREIGN KEY(capture_run_id,version,market,ticker)
            REFERENCES scanner_comparison_member(capture_run_id,version,market,ticker) ON DELETE RESTRICT,
        FOREIGN KEY(previous_revision_id) REFERENCES {TABLE}(revision_id) ON DELETE RESTRICT)""")
    conn.execute(f"CREATE INDEX IF NOT EXISTS idx_comparison_observation_latest ON {TABLE}"
                 "(capture_run_id,version,market,ticker,horizon_days,revision_id)")
    for op in ("UPDATE","DELETE"):
        conn.execute(f"CREATE TRIGGER IF NOT EXISTS trg_comparison_observation_no_{op.lower()} "
                     f"BEFORE {op} ON {TABLE} BEGIN SELECT RAISE(ABORT,'immutable observation'); END")


def persist_comparison_capture(simulation_db: Path, observation: dict) -> dict:
    if observation["status"]!="AVAILABLE":
        return _reply(observation["status"])
    pending=[(m,h,w) for m in observation["members"] for h in HORIZONS
             if (w:=m["windows"][f"{h}d"])["status"]=="OBSERVED"]
    if not pending:
        return _reply("NO_MATURE_OBSERVATIONS")
    cid=observation["capture_id"]
    written=revised=0
    try:
        with closing(_connect(simulation_db)) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                group=conn.execute(
                    "SELECT s.ledger_hash,c.status FROM scanner_comparison_set s "
                    "JOIN prospective_capture_run c ON c.id=s.capture_run_id "
                    "WHERE s.capture_run_id=? AND s.version=?",(cid,LEDGER_VERSION),
                ).fetchone()
                if not group or tuple(group)!=(observation["ledger_hash"],"COMPLETE"):
                    raise ValueError("CAPTURE_CHANGED")
                _install(conn)
                for member,h,w in pending:
                    source=conn.execute(
                        "SELECT member_hash FROM scanner_comparison_member WHERE "
                        "capture_run_id=? AND version=? AND market=? AND ticker=? AND sampled=1",
                        _key(cid,member,h)[:-1],
                    ).fetchone()
                    if not source or source["member_hash"]!=member["member_hash"]:
                        raise ValueError("MEMBER_CHANGED")
                    prior=_latest(conn,cid,member,h)
                    body=canonical_json(w["record"])
                    if prior and prior["evidence_hash"]==w["evidence_hash"] and prior["observation_json"]==body:
                        continue
                    conn.execute(f"""INSERT INTO {TABLE}(
                        capture_run_id,version,market,ticker,horizon_days,member_hash,evidence_hash,
                        observation_json,as_of_eod,recorded_at,previous_revision_id)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                        (*_key(cid,member,h),member["member_hash"],w["evidence_hash"],body,
                         observation["as_of_eod"],datetime.now(timezone.utc).isoformat(),
                         prior["revision_id"] if prior else None))
                    written+=1
                    revised+=int(prior is not None)
        return _reply("SAVED" if written else "UNCHANGED",simulation_db_writes=written,
                      new_observations=written-revised,revised_observations=revised)
    except (OSError,sqlite3.Error,ValueError,TypeError,KeyError):
        return _reply("OBSERVATION_WRITE_FAILED")


def refresh_comparison_batch(simulation_db: Path, market_db: Path, *,
                             as_of: str | None=None, after: str | None=None,
                             limit_captures: int=20, today: date | None=None,
                             apply: bool=False, recent: bool=False) -> dict:
    """S22 cursor-compatible manual refresh or bounded newest-first daily pass."""
    try:
        if not 1<=limit_captures<=MAX_BATCH_CAPTURES or (recent and after is not None):
            return _reply("INVALID_BATCH")
        cutoff=_as_of(as_of,today).isoformat()
        with closing(_connect(simulation_db,readonly=True)) as sim:
            if not _ready(sim):
                return _reply("COMPARISON_MIGRATION_REQUIRED")
            if recent:
                rows=sim.execute(
                    "SELECT c.id,c.completed_at FROM prospective_capture_run c "
                    "JOIN scanner_comparison_set s ON s.capture_run_id=c.id "
                    "WHERE c.status='COMPLETE' AND s.version=? ORDER BY c.completed_at DESC,c.id DESC LIMIT ?",
                    (LEDGER_VERSION,limit_captures+1),
                ).fetchall()
            else:
                rows=_batch(sim,limit_captures,_cursor(after))
        statuses,window_counts=Counter(),Counter()
        written=revised=0
        for cap in rows[:limit_captures]:
            obs=evaluate_comparison_capture(simulation_db,market_db,capture_id=cap["id"],as_of=cutoff,today=today)
            statuses[obs["status"]]+=1
            window_counts.update(obs.get("counts",{}))
            if apply and obs["status"]=="AVAILABLE":
                saved=persist_comparison_capture(simulation_db,obs)
                statuses["WRITE_"+saved["status"]]+=1
                written+=saved["simulation_db_writes"]
                revised+=saved.get("revised_observations",0)
        more=len(rows)>limit_captures
        cursor=None if recent or not more else _encode_cursor(str(rows[limit_captures-1]["completed_at"]),str(rows[limit_captures-1]["id"]))
        return _reply("COMPLETE_PAGE",as_of_eod=cutoff,inspected_captures=min(len(rows),limit_captures),
                      counts=dict(statuses),window_counts=dict(window_counts),
                      simulation_db_writes=written,revised_observations=revised,
                      older_or_next_page_remaining=more,next_cursor=cursor)
    except (IncrementalObservationError,OSError,sqlite3.Error,ValueError,TypeError,KeyError):
        return _reply("OBSERVATION_BATCH_UNAVAILABLE")
