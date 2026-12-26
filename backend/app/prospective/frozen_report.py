"""P3 immutable report extension, embedded atomically in the existing run report.

A legacy simulated fill is not proof of executable performance. Do not use
unverified costs, historical revisions or market sessions to promote a policy.
Whole-capture comparisons are descriptive, separate from the protocol split.
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
import math

from .models import digest_json
from .diagnosis import build_diagnosis

VERSION = "P3_FROZEN_EVALUATION_REFERENCE_V1"
MAX_COMPARISON_CAPTURES = 20
KST = timezone(timedelta(hours=9))
COST_FIELDS = ("round_trip_cost_pct", "fee_pct", "tax_pct", "slippage_pct")


def _number(value):
    return type(value) in (int,float) and math.isfinite(value)


def _day(value):
    if not isinstance(value,str):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _completed_day(capture):
    try:
        value=datetime.fromisoformat(capture["completed_at"])
        return value.astimezone(KST).date() if value.tzinfo else None
    except (ValueError,KeyError,TypeError):
        return None


def _key(row):
    return row["capture_run_id"], row["sample_index"]


def _execution_reference(unit, sample, capture):
    status=unit["execution_status"]
    action=sample.get("action")
    reasons=[]
    if unit["split"] in {"PURGED","EXCLUDED"}:
        category="OUTSIDE_PROTOCOL"
    elif action!="ENTRY_CANDIDATE":
        category="NOT_ENTRY_CANDIDATE"
    elif status=="CLOSED":
        category="SIMULATED_CLOSED_UNVERIFIED"
    elif status=="CENSORED":
        category="SIMULATED_OPEN_UNVERIFIED"
    elif status=="NOT_EXECUTED":
        category="NOT_EXECUTED_UNCLASSIFIED"
    else:
        category="EXECUTION_UNAVAILABLE"
    if category.startswith("SIMULATED_"):
        completed=_completed_day(capture)
        entry=_day(unit.get("entry_date"))
        signal=_day(unit.get("signal_date"))
        # Conservative date-only guard: same-day capture and entry may be
        # valid intraday, but an EOD-only path cannot prove that ordering.
        if completed is None or entry is None or signal is None:
            reasons.append("ENTRY_TIME_UNVERIFIED")
        elif entry<=signal or entry<=completed:
            reasons.append("ENTRY_NOT_PROVEN_AFTER_CAPTURE")
        if category=="SIMULATED_CLOSED_UNVERIFIED":
            exit_day=_day(unit.get("exit_date"))
            if exit_day is None or entry is None or exit_day<entry:
                reasons.append("EXIT_TIME_UNVERIFIED")
            if not _number(unit.get("net_return_pct")):
                reasons.append("NET_RETURN_UNAVAILABLE")
        reasons.extend(("COST_SCHEDULE_UNVERIFIED","FILL_AND_PRICE_BASIS_UNVERIFIED"))
    if digest_json(sample.get("snapshot"))!=sample.get("snapshot_hash"):
        reasons.append("SOURCE_SNAPSHOT_HASH_MISMATCH")
    return {"category":category,"reasons":reasons,"legacy_status":status,
            "legacy_reason":unit.get("execution_reason"),
            "capture_completed_at":capture.get("completed_at"),
            "entry_date":unit.get("entry_date"),"exit_date":unit.get("exit_date"),
            "entry_price":unit.get("entry_price"),"exit_price":unit.get("exit_price"),
            "hypothetical_gross_pct":unit.get("gross_return_pct") if category=="SIMULATED_CLOSED_UNVERIFIED" else None,
            "hypothetical_net_pct":unit.get("net_return_pct") if category=="SIMULATED_CLOSED_UNVERIFIED" else None,
            "hypothetical_open_mark_pct":unit.get("mark_return_pct") if category=="SIMULATED_OPEN_UNVERIFIED" else None,
            "verified_executable_return_pct":None,"actual_holdings_return_pct":None}


def build_frozen_reference(*, run_id: str, protocol: dict, samples: list, units: list,
                           capture_reader: Callable, comparison_reader: Callable,
                           observation_cutoff: str) -> dict:
    sample_map={_key(s):s for s in samples}
    unit_map={_key(u):u for u in units}
    if len(sample_map)!=len(samples) or len(unit_map)!=len(units) or sample_map.keys()!=unit_map.keys():
        raise ValueError("P3_UNIT_SET_MISMATCH")
    captures={cid:capture_reader(cid) or {} for cid in sorted({k[0] for k in unit_map})}
    rows=[]
    categories=Counter()
    reasons=Counter()
    for key,u in sorted(unit_map.items()):
        s=sample_map[key]
        if any(s.get(k)!=u.get(k) for k in ("market","ticker","signal_date")):
            raise ValueError("P3_UNIT_IDENTITY_MISMATCH")
        if captures[key[0]].get("status")!="COMPLETE":
            raise ValueError("P3_CAPTURE_NOT_COMPLETE")
        execution=_execution_reference(u,s,captures[key[0]])
        categories[execution["category"]]+=1
        reasons.update(execution["reasons"])
        rows.append({"capture_id":key[0],"sample_index":key[1],"market":u["market"],"ticker":u["ticker"],
                     "signal_date":u["signal_date"],"split":u["split"],"maturity":u["maturity_status"],
                     "snapshot_hash":s.get("snapshot_hash"),
                     "unit_hash":digest_json({k:v for k,v in u.items() if k!="computed_at"}),
                     "execution":execution})
    # Never select the best captures or silently truncate a large run.
    if len(captures)>MAX_COMPARISON_CAPTURES:
        comparison={"status":"CAPTURE_LIMIT_EXCEEDED","capture_count":len(captures),"reports":[]}
    else:
        reports=[]
        for cid in captures:
            result=comparison_reader(cid,observation_cutoff)
            if result.get("status")=="AVAILABLE" and result.get("capture_id")!=cid:
                raise ValueError("P3_COMPARISON_CAPTURE_MISMATCH")
            reports.append({"capture_id":cid,"report":result})
        comparison={"status":"CAPTURE_REFERENCES_FROZEN","capture_count":len(captures),"reports":reports}
    body={"version":VERSION,"run_id":run_id,"protocol_spec_hash":protocol["spec_hash"],
          "observation_cutoff":observation_cutoff,"unit_count":len(rows),
          "source_capture_count":len(captures),"categories":dict(sorted(categories.items())),
          "limitations_by_reason":dict(sorted(reasons.items())),
          "cost_assumptions":{k:protocol["spec"].get(k) for k in COST_FIELDS},
          "cost_basis":"UNVERIFIED_PROTOCOL_ASSUMPTIONS_NOT_ACTUAL_COSTS",
          "comparison_scope":"WHOLE_CANONICAL_CAPTURE_NOT_PROTOCOL_SPLIT",
          "comparisons":comparison,"units":rows,
          "verified_executable_count":0,"actual_holdings_count":None,
          "learning_eligible":False,"policy_change_allowed":False}
    body["diagnosis"] = build_diagnosis(run_id=run_id, comparisons=comparison, units=rows)
    return {**body,"manifest_hash":digest_json(body)}
