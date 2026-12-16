"""Read-only P4 chronological split planner.

A calendar is not a historical input vintage, a signal, or a trade. This
module deliberately cannot execute a research policy or read holdout returns.
"""
from __future__ import annotations

from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
import sqlite3

from app.jev.prospective_incremental_s22 import (
    _db, _market_days, _closure_conflicts, IncrementalObservationError,
)
from app.market.session_calendar_s21 import CALENDAR_VERSION, unresolved_weekdays
from app.prospective.models import digest_json
from .research_manifest import KST, require

VERSION = "MASTER_P4_WALK_FORWARD_PLAN_V1"
MARKETS = ("KOSPI", "KOSDAQ")
MAX_CALENDAR_DAYS = 3660


def _iso(days):
    return [d.isoformat() for d in days]


def _calendar(conn, start, end):
    """Both markets must have exact stable EOD or verified closure evidence."""
    if end < start:
        return {"status":"EMPTY","days":[],"unresolved":{},"conflicts":[],
                "calendar_hash":None}
    require((end-start).days <= MAX_CALENDAR_DAYS,"RESEARCH_CALENDAR_RANGE_TOO_WIDE",
            "거래일 검증은 최대 3660일 범위에서 지원합니다.")
    first=start-timedelta(days=1)
    markets={}
    missing={}
    conflicts=[]
    for market in MARKETS:
        rows=_market_days(conn,market,first,end)
        days=[d for d,_ in rows]
        markets[market]=days
        missing[market]=unresolved_weekdays(first,end,days)
        if _closure_conflicts(conn,market,first,end):
            conflicts.append(market)
    aligned=markets["KOSPI"]==markets["KOSDAQ"]
    valid=aligned and not conflicts and not any(missing.values())
    evidence={"version":CALENDAR_VERSION,"start":start.isoformat(),"end":end.isoformat(),
              "sessions":{m:_iso(d) for m,d in markets.items()},"unresolved":missing,
              "conflicts":conflicts,"aligned":aligned}
    return {"status":"CONFIRMED" if valid else "UNRESOLVED",
            "days":markets["KOSPI"] if valid else [],"unresolved":missing,
            "conflicts":conflicts,"calendar_hash":digest_json(evidence),
            "market_session_counts":{m:len(d) for m,d in markets.items()},
            "markets_aligned":aligned}


def _window(days, lo, hi, horizon):
    # Every signal's maximum label endpoint must exist strictly within
    # the designated interval. Never substitute calendar weekdays.
    end=max(lo,hi-horizon)
    signals=[{"signal_date":days[i].isoformat(),
              "last_label_date":days[i+horizon].isoformat()} for i in range(lo,end)]
    return {"start":days[lo].isoformat() if lo<hi else None,
            "end":days[hi-1].isoformat() if lo<hi else None,
            "session_count":hi-lo,"signal_capacity":len(signals),
            "signals":signals,"excluded_tail_dates":_iso(days[end:hi])}


def development_folds(days, count, purge, horizon):
    require(days==sorted(set(days)),"RESEARCH_CALENDAR_INVALID","거래일 중복 또는 순서 오류")
    require(type(count) is int and 2<=count<=20 and type(purge) is int
            and type(horizon) is int and 1<=horizon<=purge<=120,
            "RESEARCH_SPLIT_INVALID","검증 구간 또는 purge 계약 오류")
    # Expanding prefix + disjoint test blocks. Partition by integer boundaries
    # fixed by the registered development interval, never by returns.
    if len(days)<count+1:
        return []
    boundaries=[len(days)*i//(count+1) for i in range(count+2)]
    result=[]
    for i in range(1,count+1):
        start,end=boundaries[i],boundaries[i+1]
        # Last retained training signal has label end < first test session.
        train_end=max(0,start-max(purge,horizon))
        train={"start":days[0].isoformat() if train_end else None,
               "end":days[train_end-1].isoformat() if train_end else None,
               "signal_capacity":train_end,
               "signals":[{"signal_date":days[j].isoformat(),
                           "last_label_date":days[j+horizon].isoformat()} for j in range(train_end)]}
        test=_window(days,start,end,horizon)
        result.append({"fold":i,"train":train,"test":test,
                       "purged_before_test":_iso(days[train_end:start]),
                       "status":"CALENDAR_SPLIT_READY" if train_end and test["signal_capacity"] else "INSUFFICIENT_SESSIONS"})
    return result


def _public_calendar(calendar):
    return {k:v for k,v in calendar.items() if k!="days"} | {"common_session_count":len(calendar["days"])}


def plan_walk_forward(manifest,market_db:Path,*,current_baseline,today:date|None=None):
    now=today or datetime.now(KST).date()
    cutoff=now-timedelta(days=1)
    c=manifest["criteria"]
    ds,de,hs,he=(date.fromisoformat(c[k]) for k in
               ("development_start","development_end","holdout_start","holdout_end"))
    require(ds<=de<hs<=he and hs>date.fromisoformat(manifest["registered_kst_date"]),
            "RESEARCH_SPLIT_INVALID","고정 연구 기간 불일치")
    require((he-ds).days<=MAX_CALENDAR_DAYS,"RESEARCH_CALENDAR_RANGE_TOO_WIDE","연구 기간은 최대 3660일입니다.")
    horizon,purge=c["max_label_horizon_days"],c["purge_trading_days"]
    baseline_match=all(current_baseline.get(k)==manifest["baseline"].get(k)
                       for k in ("policy_id","policy_hash","scanner_baseline","operating_strategies"))
    baseline_match=baseline_match and current_baseline.get("policy_hash_valid") is True
    body={"version":VERSION,"manifest_id":manifest["id"],"manifest_hash":manifest["manifest_hash"],
          "calendar_version":CALENDAR_VERSION,"as_of_eod":cutoff.isoformat(),
          "baseline_matches":baseline_match,"folds":[],"development_calendar":None,
          "development_status":"NOT_CHECKED","holdout":{"start":hs.isoformat(),"end":he.isoformat(),
            "status":"AWAITING_FUTURE_PERIOD","calendar":None,"window":None},
          "minimum_signal_days":c["minimum_signal_days"],"actual_eligible_signal_days":None,
          "performance":None,"comparison_status":"NOT_RUN","read_only":True,
          "provider_calls":0,"db_writes":0,"production_change_allowed":False,
          "learning_eligible":False,"limitations":["SESSION_CAPACITY_NOT_SIGNAL_COUNT",
            "POINT_IN_TIME_INPUT_VINTAGES_NOT_VERIFIED","PAIRED_POLICY_REPLAY_NOT_RUN",
            "COST_AND_EXECUTION_NOT_VERIFIED","HOLDOUT_OUTCOMES_NOT_READ",
            "INDEPENDENT_SHADOW_NOT_RUN","Q7_UNAPPROVED"]}
    if not baseline_match:
        body["status"]="BASELINE_CHANGED"
    elif de>cutoff:
        body["status"]="AWAITING_DEVELOPMENT_EOD"
    else:
        try:
            with closing(_db(Path(market_db))) as conn:
                dev=_calendar(conn,ds,de)
                body["development_calendar"]=_public_calendar(dev)
                if dev["status"]!="CONFIRMED":
                    body["development_status"]="CALENDAR_UNRESOLVED"
                else:
                    folds=development_folds(dev["days"],c["walk_forward_folds"],purge,horizon)
                    body["folds"]=folds
                    capacity=sum(f["test"]["signal_capacity"] for f in folds)
                    body["development_test_signal_capacity"]=capacity
                    body["development_status"]=("CALENDAR_SPLIT_READY"
                        if len(folds)==c["walk_forward_folds"] and
                        all(f["status"]=="CALENDAR_SPLIT_READY" for f in folds) and
                        capacity>=c["minimum_signal_days"] else "INSUFFICIENT_SESSIONS")
                # Do not query even the holdout session calendar before the
                # registered period ends. No price-return data is exposed.
                if he<=cutoff:
                    hold=_calendar(conn,hs,he)
                    body["holdout"]["calendar"]=_public_calendar(hold)
                    if hold["status"]=="CONFIRMED":
                        window=_window(hold["days"],0,len(hold["days"]),horizon)
                        body["holdout"]["window"]=window
                        body["holdout"]["status"]=("CALENDAR_SPLIT_READY" if
                            window["signal_capacity"]>=c["minimum_signal_days"] else "INSUFFICIENT_SESSIONS")
                    else:
                        body["holdout"]["status"]="CALENDAR_UNRESOLVED"
                body["status"]=("CALENDAR_PLAN_READY_EVIDENCE_REQUIRED"
                    if body["development_status"]=="CALENDAR_SPLIT_READY" and
                    body["holdout"]["status"]=="CALENDAR_SPLIT_READY" else "INSUFFICIENT_EVIDENCE")
        except (IncrementalObservationError,sqlite3.Error,OSError,ValueError) as exc:
            # Do not leave partly calculated fold results looking eligible.
            body.update(status="CALENDAR_SOURCE_UNAVAILABLE",folds=[],
                        development_status="NOT_CHECKED",development_calendar=None)
            body.pop("development_test_signal_capacity",None)
            body["holdout"].update(status="NOT_CHECKED",calendar=None,window=None)
    return {**body,"plan_hash":digest_json(body)}
