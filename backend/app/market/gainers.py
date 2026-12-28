"""Reconstruct historical leaders from confirmed local KRX days without writing rankings."""
from contextlib import closing
from datetime import date
import json
import math
from pathlib import Path
import sqlite3


def _read(path: Path):
    db = sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=2)
    db.row_factory = sqlite3.Row
    db.execute("BEGIN")
    return db


def _number(raw):
    try:
        value = float(raw)
        return value if math.isfinite(value) else None
    except (ValueError, TypeError):
        return None


def _prior_candidates(path, market, previous, selected):
    """Only complete original captures actually finished before the rise day (KST)."""
    if not previous or not path.is_file():
        return None
    try:
        with closing(_read(path)) as db:
            runs = db.execute("""
                SELECT id,returned_candidate_count FROM prospective_capture_run
                WHERE status='COMPLETE' AND canonical_capture_id IS NULL
                  AND market_scope IN ('ALL',?) AND replace(actual_data_date,'-','')=?
                  AND julianday(completed_at)<julianday(?)
                  AND julianday(completed_at)>=julianday(?)
                ORDER BY julianday(completed_at) DESC,id DESC LIMIT 1
            """, (market, previous, date.fromisoformat(selected).isoformat()+"T00:00:00+09:00",
                  date.fromisoformat(previous).isoformat()+"T00:00:00+09:00")).fetchone()
            if not runs or not 0 <= runs["returned_candidate_count"] <= 500:
                return None
            has_action = any(col["name"] == "action" for col in db.execute(
                "PRAGMA table_info(prospective_recommendation_sample)"))
            columns = "market,ticker,signal_date," + ("action" if has_action else "NULL AS action")
            rows = db.execute(
                "SELECT " + columns + " FROM prospective_recommendation_sample WHERE capture_run_id=? LIMIT 501",
                (runs["id"],),
            ).fetchall()
            if len(rows)!=runs["returned_candidate_count"] or any(
                    str(r["signal_date"]).replace("-","")!=previous for r in rows):
                return None
            selected_rows = [r for r in rows if r["market"] == market]
            picked = {r["ticker"]: r["action"] for r in selected_rows}
            return picked if len(picked) == len(selected_rows) else None
    except (sqlite3.Error, ValueError, TypeError):
        return None


def gainers(market_db: Path, simulation_db: Path, cutoff: date, scope: str) -> dict:
    markets = ("KOSPI","KOSDAQ") if scope=="ALL" else (scope,)
    empty = {"status":"EMPTY","rows":[],"date":None,"previous":None,"older":None}
    if not market_db.is_file():
        return empty
    with closing(_read(market_db)) as db:
        # Both markets must share a confirmed date for a combined leaderboard.
        days = [row[0] for row in db.execute("""
            SELECT d.bas_dd FROM day_status d
            JOIN day_status i ON d.market=i.market AND d.bas_dd=i.bas_dd
            WHERE d.kind='stock' AND d.status='data' AND i.kind='index' AND i.status='data'
              AND d.market IN (?,?) AND d.bas_dd<=?
              AND EXISTS(SELECT 1 FROM stock_daily s WHERE s.market=d.market AND s.bas_dd=d.bas_dd)
              AND EXISTS(SELECT 1 FROM main_index_daily m WHERE m.market=d.market AND m.bas_dd=d.bas_dd)
            GROUP BY d.bas_dd HAVING COUNT(DISTINCT d.market)=?
            ORDER BY d.bas_dd DESC LIMIT 21
        """,(markets[0], markets[-1], cutoff.strftime("%Y%m%d"), len(markets)))]
        if not days:
            return empty
        day, prior = days[0], days[1:6]
        previous = prior[0] if prior else None
        rows = []
        reviews = []
        for market in markets:
            recent = _day(db, market, day)
            current = {r["code"]: r for r in recent}
            earlier = _prior_candidates(simulation_db, market, previous, day)
            reviews.append(_review(db, simulation_db, market, days, current, earlier))
            for row in recent:
                if row["rate"] > 0:
                    row["candidate"] = None if earlier is None else row["code"] in earlier
                    rows.append(row)
        rows.sort(key=lambda r:(-r["rate"],r["market"],r["code"]))
        leaders = rows[:10]
        for row in leaders:
            row["volume_ratio"] = None
            if len(prior)!=5:
                continue
            volumes = [_number(json.loads(raw).get("volume")) for (raw,) in db.execute("""
                SELECT row_json FROM stock_daily WHERE market=? AND stock_code=? AND bas_dd IN (?,?,?,?,?)
            """,(row["market"],row["code"],*prior))]
            if len(volumes)==5 and all(v is not None and v>=0 for v in volumes) and sum(volumes)>0:
                row["volume_ratio"] = round(row["volume"]*5/sum(volumes),2)
        return {"status":"READY","date":date.fromisoformat(day).isoformat(),
                "previous":date.fromisoformat(previous).isoformat() if previous else None,
                "rows":leaders,"reviews":reviews}

def _day(db, market, day):
    idx = db.execute("SELECT row_json FROM main_index_daily WHERE market=? AND bas_dd=?",
                     (market, day)).fetchone()
    index_rate = _number(json.loads(idx[0]).get("change_rate"))
    rows = []
    for code, raw in db.execute("SELECT stock_code,row_json FROM stock_daily WHERE market=? AND bas_dd=?",
                                (market, day)):
        item = json.loads(raw)
        rate, close, volume = (_number(item.get(k)) for k in ("change_rate", "close", "volume"))
        if (rate is None or not close or close <= 0 or not volume or volume <= 0
                or str(item.get("code", code)) != code or not code.isdigit() or len(code) != 6
                or str(item.get("date", day)).replace("-", "") != day):
            continue
        opening = _number(item.get("open"))
        rows.append({
            "code": code, "market": market, "name": item.get("name") or code, "rate": rate,
            "price": close, "volume": volume,
            "intraday": round((close/opening-1)*100, 2) if opening and opening > 0 else None,
            "excess": round(rate-index_rate, 2) if index_rate is not None else None,
        })
    return rows


def _stats(rows, field="rate"):
    values = [r[field] for r in rows if r[field] is not None]
    n = len(values)
    return {"n": n, "up": sum(v > 0 for v in values),
            "mean": round(sum(values)/n, 2) if n else None}


def _review(db, simulation_db, market, days, current, latest):
    """Pair each outcome only with captures completed before that date (KST).

    Compare one fixed hypothesis using signal-day excess only, never the
    outcome-day leaders. Missing inputs are not scored as negative examples.
    """
    picks = [] if latest is None else [c for c, a in latest.items() if a == "ENTRY_CANDIDATE"]
    measured = [current[c] for c in picks if c in current]
    cohort, stronger = [], []
    observations = missed = strong_missed = eligible_missed = 0
    market_total = 0.0
    prior_rows = None
    prior_day = None
    for i, (day, prior) in enumerate(zip(days, days[1:])):
        history = latest if i == 0 else _prior_candidates(simulation_db, market, prior, day)
        if not history or not all(history.values()):
            continue
        if i == 0:
            outcomes = current
        elif prior_day == day:
            outcomes = prior_rows
        else:
            outcomes = {r["code"]: r for r in _day(db, market, day)}
        prior_rows = {r["code"]: r for r in _day(db, market, prior)}
        prior_day = prior
        previous = {code: r["excess"] for code, r in prior_rows.items()}
        if not outcomes:
            continue
        hits = [r for r in outcomes.values() if r["rate"] > 0]
        for r in sorted(hits, key=lambda r: (-r["rate"], r["code"]))[:10]:
            if r["code"] in history:
                continue
            missed += 1
            excess = previous.get(r["code"])
            if excess is not None:
                eligible_missed += 1
                strong_missed += int(excess > 0)
        valid = [outcomes[c] for c, a in history.items() if a == "ENTRY_CANDIDATE"
                 and c in outcomes and previous.get(c) is not None]
        if valid:
            observations += 1
            market_total += len(valid) * len(hits) / len(outcomes)
            cohort.extend(valid)
            stronger.extend(r for r in valid if previous[r["code"]] > 0)
    return {
        "market": market, "breadth": _stats(current.values()),
        "available": latest is not None and all(latest.values()),
        "picks": len(picks), "measured": _stats(measured), "intraday": _stats(measured, "intraday"),
        "days": observations, "base": _stats(cohort), "strong": _stats(stronger),
        "benchmark": round(100 * market_total / len(cohort), 2) if cohort else None,
        "missed": missed, "known": eligible_missed, "strong_missed": strong_missed,
    }
