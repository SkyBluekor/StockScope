"""Read-only observed loss diagnostics and chronological cooldown research.

No live blacklist, recommendation change, causal attribution, or approval.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from functools import lru_cache
import json
from contextlib import closing
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
import sqlite3

from app.prospective.capture_observation_journal import KST, _base, _conn
from app.prospective.capture_paper_review import _date, _number, _release_timing, review_capture_series
from app.simulation.research_walk_forward import _calendar
from app.prospective.saved_capture_portfolio import MAX_CAPTURES, MAX_CANDIDATES
from app.jev.prospective_incremental_s22 import IncrementalObservationError, _market_days, _market_row, _close
from app.jev.decision_reviewer_offline import DecisionReviewContractError
from app.strategy.context import regime_from_index

VERSION="STOCKSCOPE_SAVED_LOSS_REVIEW_V1"


def _out(reason=None, detail=None, **extra):
    return _base("READY" if reason is None else "INSUFFICIENT_EVIDENCE",
                 contract=VERSION,reason=reason,detail=detail,production_change_allowed=False,
                 performance_conclusion_allowed=False,portfolio_simulated=False,**extra)


def _classify(row):
    gross=_number(row.get("gross_return_pct"))
    if gross is not None and gross>=0:
        return "COST_ERODED_GAIN"
    reason=row.get("exit_reason")
    if reason=="STOP_GAP":
        return "GAP_STOP"
    if reason=="STOP_SAME_DAY_PRIORITY":
        return "SAME_DAY_STOP_PRIORITY"
    if reason=="STOP":
        return "STOP"
    if reason=="TRAILING_CLOSE_EXIT":
        return "TRAILING_LOSS"
    if reason in {"TIME_EXIT","HARD_MAX_HOLD_EXIT","TIME_EXIT_PRE_TARGET2","POST_TARGET2_HORIZON_EXIT"}:
        return "TIME_EXIT_LOSS"
    return "OTHER_LOSS"


def _stamp(raw):
    value=datetime.fromisoformat(str(raw).replace("Z","+00:00"))
    if value.tzinfo is None:
        raise ValueError("missing timezone")
    return value.astimezone(KST)


def _pct_change(before,after):
    a,b=_number(before),_number(after)
    return float(round((b/a-1)*100,4)) if a is not None and b is not None and a>0 and b>0 else None


def loss_context(row, signal, exit_day, index_closes=None, close_reader=None):
    """Measured price context, not attribution or a retrospective entry verdict."""
    market=row["market"]
    ticker=row["ticker"]
    indexes=index_closes or {}
    index_return=_pct_change(indexes.get((market,signal)),indexes.get((market,exit_day)))
    stock_return=None
    if close_reader is not None:
        stock_return=_pct_change(close_reader(market,ticker,signal),close_reader(market,ticker,exit_day))
    gap=_pct_change(row.get("signal_close"),row.get("entry_price"))
    stop_distance=_pct_change(row.get("entry_price"),row.get("stop_price"))
    stop_overrun=_pct_change(row.get("stop_price"),row.get("exit_price"))
    target_distance=_pct_change(row.get("entry_price"),row.get("target1_price"))
    gross,net=_number(row.get("gross_return_pct")),_number(row.get("net_return_pct"))
    return {
        "recommendation_verdict":"NOT_ESTABLISHED",
        "entry_gap_pct":gap,
        "entry_to_stop_pct":stop_distance,
        "entry_to_target1_pct":target_distance,
        "stop_to_exit_pct":stop_overrun if row.get("exit_reason")=="STOP_GAP" else None,
        "gross_return_pct":float(gross) if gross is not None else None,
        "net_return_pct":float(net) if net is not None else None,
        "cost_drag_pp":float(round(gross-net,4)) if gross is not None and net is not None else None,
        "modeled_cost_won":float(v) if (v:=_number(row.get("modeled_cost_won"))) is not None else None,
        "stock_close_return_pct":stock_return,
        "market_close_return_pct":index_return,
        "relative_close_return_pp":round(stock_return-index_return,4) if stock_return is not None and index_return is not None else None,
        "comparison_basis":"SIGNAL_CLOSE_TO_EXIT_CLOSE_NOT_TRADE_FILL",
        "signal_date":signal.isoformat(),"exit_date":exit_day.isoformat(),
    }



def _regime_review(signals, index, rates):
    """Reapply the scanner's index rule on the signal date only.

    Compare independent closed trades with a shadow skip rule. Unknown and
    open outcomes never create a trigger. No policy or stored signal is edited.
    """
    groups = defaultdict(list)
    prior = defaultdict(list)
    skipped = []
    # Process in signal order. Only exits strictly before a new signal may
    # trigger the filter, even if that signal was published a day later.
    for s in sorted(signals, key=lambda item: (item["signal"], item["id"])):
        r = s["row"]
        day = s["signal"]
        rate = rates.get((r["market"], day))
        regime = regime_from_index(float(rate) if rate is not None else None).value
        key = (r["market"], str(r.get("strategy") or "UNKNOWN"), regime)
        if s["pnl"] is not None:
            groups[key].append(s)
        if "UNKNOWN" in key:
            continue
        patterns = defaultdict(set)
        for previous in prior[key]:
            if 0 < index[day] - index[previous["exit"]] <= 10:
                patterns[_classify(previous["row"])].add(previous["signal"])
        causes = sorted(k for k, days in patterns.items() if len(days) >= 2)
        if causes:
            skipped.append({"date": day.isoformat(), "market": key[0], "strategy": key[1],
                            "regime": regime, "ticker": r["ticker"], "causes": causes,
                            "net_won": float(s["pnl"]) if s["pnl"] is not None else None})
        elif s["pnl"] is not None and s["pnl"] < 0:
            prior[key].append(s)

    rows = []
    for (market, strategy, regime), samples in sorted(groups.items()):
        net = sum(s["pnl"] for s in samples)
        rows.append({"market": market, "strategy": strategy, "regime": regime,
                     "closed": len(samples), "days": len({s["signal"] for s in samples}),
                     "wins": sum(s["pnl"] > 0 for s in samples), "net_won": float(net),
                     "mean_won": float(net / len(samples))})
    baseline = sum((s["pnl"] for s in signals if s["pnl"] is not None), Decimal(0))
    unknown = sum(item["net_won"] is None for item in skipped)
    amounts = [Decimal(str(item["net_won"])) for item in skipped if item["net_won"] is not None]
    avoided = -sum(value for value in amounts if value < 0)
    missed = sum(value for value in amounts if value > 0)
    available = bool(skipped) and not unknown
    return {"groups": rows, "skipped": skipped, "pending": unknown,
            "avoided_won": float(avoided), "missed_won": float(missed),
            "baseline_won": float(baseline) if rows else None,
            "filtered_won": float(baseline + avoided - missed) if available else None,
            "delta_won": float(avoided - missed) if available else None}


def diagnose(rows,captures,sessions,*,index_closes=None,close_reader=None,index_rates=None):
    """Classify eligible closed outcomes; simulate independent-signal cooldowns."""
    index={d:i for i,d in enumerate(sessions)}
    if not sessions or sessions!=sorted(set(sessions)):
        return _out("CALENDAR_UNRESOLVED")
    capmap={c["id"]:c for c in captures}
    seen=set()
    signals=[]
    losses=[]
    groups=defaultdict(list)
    excluded=Counter()
    for row in rows:
        key=(row["capture_id"],row["sample_index"])
        if key in seen or key[0] not in capmap:
            return _out("SOURCE_CHANGED")
        seen.add(key)
        if row["action"]!="ENTRY_CANDIDATE":
            excluded["NON_ENTRY"]+=1
            continue
        cap=capmap[key[0]]
        signal=_date(row["signal_date"])
        if signal!=_date(cap["actual_data_date"]) or row["market"] not in {"KOSPI","KOSDAQ"}:
            return _out("INVALID_SIGNAL")
        if signal not in index:
            if signal>sessions[-1]:
                excluded["PENDING_NEXT_SESSION"]+=1
                continue
            return _out("INVALID_SIGNAL","추천 기준일이 확인된 거래일과 다릅니다.")
        if index[signal]==len(sessions)-1:
            excluded["PENDING_NEXT_SESSION"]+=1
            continue
        entry=sessions[index[signal]+1]
        timing=_release_timing(cap["completed_at"],entry.isoformat())
        if timing!="BEFORE_ASSUMED_ENTRY":
            excluded["LATE_OR_UNVERIFIED_RELEASE"]+=1
            continue
        # Historical signal must already have been published before modeled entry.
        stamp=_stamp(cap["completed_at"])
        if stamp.date()<signal:
            return _out("INVALID_SIGNAL")
        pnl=_number(row.get("net_pnl_won"))
        exit_day=None
        eligible=False
        if row["status"]=="CLOSED" and row.get("timing_eligible") is True and pnl is not None:
            try:
                exit_day=_date(row["exit_date"])
                eligible=(_date(row["entry_date"])==entry and exit_day in index and exit_day>=entry
                          and isinstance(row.get("snapshot_hash"),str) and bool(row["snapshot_hash"]))
            except (ValueError,TypeError,KeyError):
                eligible=False
        if not eligible:
            excluded["OPEN_OR_UNVERIFIED"]+=1
        else:
            groups[str(row.get("strategy") or "UNKNOWN")].append((row,pnl))
            if pnl<0:
                fields=("capture_id","sample_index","market","ticker","name","strategy","rank","signal_date",
                    "entry_date","exit_date","entry_price","exit_price","stop_price","target1_price","target2_price",
                    "net_pnl_won","net_return_pct","gross_return_pct","exit_reason","snapshot_hash","policy_id",
                    "source_scanner_version","source_input_fingerprint","integrity_category","signal_close",
                    "signal_reference_stop","signal_reference_target1","signal_reference_target2")
                losses.append({**{k:row.get(k) for k in fields},"classification":_classify(row),
                    "diagnosis":loss_context(row,signal,exit_day,index_closes,close_reader)})
        signals.append({"row":row,"stamp":stamp,"signal":signal,"entry":entry,"exit":exit_day if eligible else None,
                        "pnl":pnl if eligible else None,"key":(row["market"],row["ticker"]),"id":key})
    signals.sort(key=lambda s:(s["stamp"],s["signal"],s["id"]))
    baseline=sum((s["pnl"] for s in signals if s["pnl"] is not None),Decimal(0))
    closed_count=sum(s["pnl"] is not None for s in signals)
    comparisons=[]
    for wait in (5,10,20):
        # Prior allowed trades are not known losses until their modeled exit day
        # is over. No intraday inference: strictly earlier KST calendar day.
        allowed_losses=defaultdict(list)
        blocked=[]
        avoided=Decimal(0);missed=Decimal(0);unknown=0
        for s in signals:
            past=[p for p in allowed_losses[s["key"]] if p["exit"]<s["stamp"].date()
                  and 0<=index[s["signal"]]-index[p["exit"]]<wait]
            if past:
                previous=max(past,key=lambda p:(p["exit"],p["id"]))
                pnl=s["pnl"]
                if pnl is None:
                    unknown+=1
                elif pnl<0:
                    avoided-=pnl
                elif pnl>0:
                    missed+=pnl
                blocked.append({"capture_id":s["id"][0],"sample_index":s["id"][1],
                    "market":s["key"][0],"ticker":s["key"][1],"name":s["row"].get("name"),
                    "signal_date":s["signal"].isoformat(),"prior_loss_capture_id":previous["id"][0],
                    "prior_loss_sample_index":previous["id"][1],"prior_loss_exit_date":previous["exit"].isoformat(),
                    "net_pnl_won":float(pnl) if pnl is not None else None})
            elif s["pnl"] is not None and s["pnl"]<0:
                allowed_losses[s["key"]].append(s)
        # The known closed subset is not a complete effect estimate if even
        # one relevant outcome has yet to mature. Preserve both counterexamples.
        incomplete=bool(excluded["OPEN_OR_UNVERIFIED"] or excluded["LATE_OR_UNVERIFIED_RELEASE"]
                        or excluded["PENDING_NEXT_SESSION"])
        comparisons.append({"cooldown_sessions":wait,"status":"PARTIAL_DESCRIPTIVE_ONLY" if incomplete else "DESCRIPTIVE_ONLY",
            "blocked_count":len(blocked),"avoided_loss_won":float(avoided) if blocked else None,
            "missed_gain_won":float(missed) if blocked else None,
            "net_difference_won":float(avoided-missed) if blocked and not unknown else None,
            "baseline_closed_pnl_won":float(baseline) if closed_count else None,
            "restricted_closed_pnl_won":float(baseline+avoided-missed) if closed_count and not unknown else None,
            "unknown_blocked_count":unknown,"blocked":blocked})
    strategies=[]
    for strategy,items in sorted(groups.items()):
        bad=[(r,p) for r,p in items if p<0]
        wins=[p for _,p in items if p>0]
        loss_total=-sum((p for _,p in bad),Decimal(0))
        strategies.append({"strategy":strategy,"closed_count":len(items),"loss_count":len(bad),
            "distinct_signal_days":len({r["signal_date"] for r,_ in items}),
            "loss_rate_pct":round(100*len(bad)/len(items),2),
            "average_loss_won":float(loss_total/len(bad)) if bad else None,
            "average_win_won":float(sum(wins,Decimal(0))/len(wins)) if wins else None,
            "loss_won":float(loss_total),
            "net_pnl_won":float(sum((p for _,p in items),Decimal(0))),
            "types":dict(Counter(_classify(r) for r,p in bad))})
    return _out(losses=sorted(losses,key=lambda r:(r["net_pnl_won"],r["signal_date"],r["capture_id"],r["sample_index"])),
                strategies=strategies,comparisons=comparisons,
                regime_review=_regime_review(signals,index,index_rates or {}),
                coverage={"capture_count":len(captures),"candidate_count":len(rows),"closed_eligible_count":closed_count,
                          "loss_count":len(losses),"excluded_count":sum(excluded.values()),"excluded":dict(excluded)})


def review_saved_losses(simulation_db:Path,market_db:Path,*,purchase_budget_won=1000000,holding_days=20,
                        round_trip_cost_pct=.3,window_days=30,reference_date=None):
    today=datetime.now(KST).date()
    cost=_number(round_trip_cost_pct)
    if (type(purchase_budget_won) is not int or not 1<=purchase_budget_won<=100000000
        or holding_days not in {5,10,20} or window_days not in {7,30,90}
        or cost is None or not 0<=cost<=5
        or (reference_date is not None and (type(reference_date) is not date or reference_date>today))):
        return _out("INVALID_QUERY")
    reference=reference_date or today
    cutoff=min(reference,today-timedelta(days=1))
    lower=reference-timedelta(days=window_days-1)
    try:
        with closing(_conn(simulation_db)) as sim,closing(_conn(market_db)) as market:
            versions=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]
            source=sim.execute("SELECT id,actual_data_date,returned_candidate_count FROM prospective_capture_run WHERE status='COMPLETE'").fetchall()
            selected=[c for c in source if lower<=_date(c["actual_data_date"])<=reference]
            if not selected:
                return _out("NO_CAPTURES")
            if len(selected)>MAX_CAPTURES:
                return _out("CAPTURE_LIMIT")
            if any(type(c["returned_candidate_count"]) is not int or c["returned_candidate_count"]<0 for c in selected):
                return _out("CAPTURE_UNAVAILABLE")
            total=sum(c["returned_candidate_count"] for c in selected)
            if total>MAX_CANDIDATES:
                return _out("CANDIDATE_LIMIT")
            cal=_calendar(market,lower,cutoff)
            if cal["status"]!="CONFIRMED" or not cal["days"]:
                return _out("CALENDAR_UNRESOLVED")
            rows=[];captures=[];offset=0
            while True:
                page=review_capture_series(simulation_db,market_db,purchase_budget_won=purchase_budget_won,
                    holding_days=holding_days,round_trip_cost_pct=float(cost),window_days=window_days,
                    reference_date=reference,limit=10,offset=offset)
                if (page["status"]!="READY" or page["coverage"]["capture_total"]!=len(selected)
                    or page["coverage"]["failed_capture_count"] or page["coverage"]["invalid_capture_date_count"]):
                    return _out("CAPTURE_UNAVAILABLE")
                rows.extend(page["rows"]);captures.extend(page["captures"])
                next_offset=page["coverage"]["next_offset"]
                if next_offset is None:break
                if next_offset<=offset or next_offset>=MAX_CAPTURES:return _out("SOURCE_CHANGED")
                offset=next_offset
            if ({c["id"] for c in selected}!={c["id"] for c in captures} or len(captures)!=len(selected)
                or len(rows)!=total or versions!=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]):
                return _out("SOURCE_CHANGED")
            # Use already confirmed local closes; no external collection.
            # Missing comparison inputs remain unavailable, never zero.
            index_closes={}
            index_rates={}
            for code in ("KOSPI","KOSDAQ"):
                try:
                    for day,raw in _market_days(market,code,cal["days"][0]-timedelta(days=1),cal["days"][-1]):
                        bar=json.loads(raw)
                        if not isinstance(bar,dict):
                            continue
                        index_closes[(code,day)]=_number(bar.get("close"))
                        index_rates[(code,day)]=_number(bar.get("change_rate"))
                except (IncrementalObservationError,ValueError,TypeError,KeyError):
                    continue
            @lru_cache(maxsize=4096)
            def read_close(m,t,d):
                return _close(_market_row(market,m,t,d),d,t)
            result=diagnose(rows,captures,cal["days"],index_closes=index_closes,close_reader=read_close,
                            index_rates=index_rates)
            if versions!=[conn.execute("PRAGMA data_version").fetchone()[0] for conn in (sim,market)]:
                return _out("SOURCE_CHANGED")
            if result["status"]!="READY":return result
            return {**result,"assumptions":{"purchase_budget_won":purchase_budget_won,"holding_days":holding_days,
                "round_trip_cost_pct":float(cost),"window_days":window_days,"reference_date":reference.isoformat(),
                "cutoff":cal["days"][-1].isoformat(),"independent_candidate_budgets":True,
                "pre_window_loss_history_included":False,"same_day_loss_known":False,
                "blocked_signal_extends_cooldown":False}}
    except (DecisionReviewContractError,IncrementalObservationError,sqlite3.Error,OSError,ValueError,TypeError,KeyError,OverflowError,InvalidOperation):
        return _out("SOURCE_UNAVAILABLE")
