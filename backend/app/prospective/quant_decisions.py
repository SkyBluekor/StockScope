"""Local immutable client decision diagnostics, separate from approved signals.

No order, provider, strategy registry or recommendation sample mutation.
"""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import sqlite3
from contextlib import closing

TABLE = "quant_decision_revision"


def persist_quant_decision(path: Path, payload: dict) -> dict:
    body = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    if len(body.encode("utf-8")) > 1_500_000:
        raise ValueError("decision payload too large")
    digest = hashlib.sha256(body.encode("utf-8")).hexdigest()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=5)) as conn, conn:
        conn.execute(f"""CREATE TABLE IF NOT EXISTS {TABLE} (
            revision_id TEXT PRIMARY KEY, capture_id TEXT, created_at TEXT NOT NULL,
            policy_version TEXT NOT NULL, payload TEXT NOT NULL)""")
        result = conn.execute(f"INSERT OR IGNORE INTO {TABLE} VALUES (?,?,?,?,?)",
                              (digest, payload.get("capture_id"), datetime.now(timezone.utc).isoformat(),
                               payload["policy_version"], body))
        return {"revision_id": digest, "reused": result.rowcount == 0}


def list_quant_decisions(path: Path, limit: int = 10) -> list[dict]:
    if not path.exists():
        return []
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=5)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (TABLE,)).fetchone():
            return []
        return [{"revision_id":r[0], "created_at":r[1], "decision":json.loads(r[2])}
                for r in conn.execute(f"SELECT revision_id,created_at,payload FROM {TABLE} ORDER BY created_at DESC LIMIT ?", (limit,))]


def read_revision(path: Path, revision_id: str):
    if not path.exists():
        return None
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=5)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (TABLE,)).fetchone():
            return None
        row = conn.execute(f"SELECT created_at,payload FROM {TABLE} WHERE revision_id=?", (revision_id,)).fetchone()
    return {"created_at":row[0],"decision":json.loads(row[1])} if row else None


def compare_revision(revision, paper_rows, observed_rows):
    """Compare the same frozen candidate universe without inventing missing fills.

    This is a single decision-date replay, not a compounded portfolio.
    """
    from decimal import Decimal
    from collections import Counter
    from datetime import time
    from zoneinfo import ZoneInfo
    data, created = revision["decision"], revision["created_at"]
    paper = {(r.get("market"),r.get("ticker"),r.get("sample_index")):r for r in paper_rows}
    observed = {(r.get("market"),r.get("ticker")):r for r in observed_rows}
    cap = int(data["amount"]*(100-data["reserve"])//100//data["slots"])
    fee = Decimal(str(data["cost_pct"]))/100
    arms = {}
    for arm, quantity in (("baseline","shares"),("shadow","shadow_shares")):
        reasons=Counter()
        pnl=Decimal(0)
        used=Decimal(0)
        selected=0
        for row in data["rows"]:
            planned=row[quantity]
            if not planned:
                continue
            selected+=1
            outcome=paper.get((row["market"],row["code"],row["sample_index"]))
            if not outcome or outcome.get("signal_date")!=data["as_of"] or outcome.get("strategy")!=row["strategy"]:
                reasons["IDENTITY_OR_SAMPLE_MISSING"]+=1
                continue
            if outcome.get("status")!="CLOSED" or outcome.get("release_timing")!="BEFORE_ASSUMED_ENTRY":
                reasons[str(outcome.get("status","UNAVAILABLE"))+"_OR_LATE"]+=1
                continue
            try:
                entered=datetime.combine(datetime.fromisoformat(outcome["entry_date"]).date(),time(9),tzinfo=ZoneInfo("Asia/Seoul"))
                if datetime.fromisoformat(created)>=entered:
                    reasons["RETROSPECTIVE_DECISION"]+=1
                    continue
                price=Decimal(str(outcome["entry_price"]))
                net=Decimal(str(outcome["net_return_pct"]))
                stop=Decimal(str(outcome["stop_price"]))
                cost=price*(1+fee)
                risk=price-stop+price*fee
                if not price.is_finite() or not net.is_finite() or not stop.is_finite() or not 0<stop<price:
                    raise ValueError()
                shares=min(planned,int(Decimal(cap)//cost),int((Decimal(data["amount"])-used)//cost))
                if data.get("loss_limit") is not None:
                    shares=min(shares,int(Decimal(data["loss_limit"])//risk))
                if shares<1:
                    reasons["BUDGET_OR_RISK"]+=1
                    continue
                used+=cost*shares
                pnl+=price*shares*net/100
                reasons["CLOSED"]+=1
            except (ValueError, KeyError, TypeError, ArithmeticError):
                reasons["EXECUTION_UNVERIFIED"]+=1
        arms[arm]={"selected":selected,"counts":dict(reasons),
                   "closed_pnl_won":float(round(pnl,2)) if reasons["CLOSED"] else None,
                   "complete":reasons["CLOSED"]==selected,
                   "return_pct":float(round(pnl/Decimal(data["amount"])*100,6)) if reasons["CLOSED"]==selected else None}
    missed=[]
    for row in data["rows"]:
        if row["shares"]:
            continue
        result=observed.get((row["market"],row["code"]),{})
        windows=result.get("windows",{})
        missed.append({"code":row["code"],"market":row["market"],"reason":row["reason"],
                       "raw_close_changes":{h:{"status":w.get("status"),"pct":w.get("signal_close_change_pct")}
                                            for h,w in windows.items()}})
    groups = {}
    for row in missed:
        for horizon, window in row["raw_close_changes"].items():
            key = (row["reason"], horizon)
            group = groups.setdefault(key, {"reason": key[0], "horizon": horizon, "observed": 0,
                                           "up": 0, "down": 0, "flat": 0, "unavailable": 0})
            pct = window["pct"]
            if window["status"] != "OBSERVED" or not isinstance(pct, (int, float)):
                group["unavailable"] += 1
                continue
            group["observed"] += 1
            group["up" if pct > 0 else "down" if pct < 0 else "flat"] += 1
    return {"basis":"SINGLE_CAPTURE_REPLAY_NOT_PORTFOLIO_OR_CAUSAL_EFFECT","arms":arms,
            "not_allocated":missed,"observed_by_reason":list(groups.values())}
