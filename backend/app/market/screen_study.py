"""Read-only, pre-specified diagnostics on point-in-time Scanner captures.

The universe is the original entry shortlist, never today's survivors. Fixed
rules only, no fitting, no promotion. A missed fill stays in cash. An unknown
outcome disqualifies the entire matched date, including all comparators.
"""
from collections import Counter
from contextlib import closing
from datetime import date, datetime, time
import json
from math import isfinite
from statistics import correlation, fmean, stdev

from app.prospective.models import digest_json
from .gainers import _read
from .kst import SEOUL_TZ
from .position_study import evaluate_cohort, summarize as position_summary
from .session_calendar_s21 import closure_evidence, unresolved_weekdays


# Supplemental KRX closures limited to diagnostics. See tradingcalendars.com/
# trading-hours/korea-exchange/christmas-day-2026 and the Dec 17 KRX notice.
_CLOSED = {date(2026, 12, 25), date(2026, 12, 31)}


def gap(days):
    dates = [date.fromisoformat(d) for d in days]
    return any(closure_evidence(d) or d in _CLOSED for d in dates) or any(
        b <= a or (b - a).days > 10 or unresolved_weekdays(a, b, _CLOSED | {b})
        for a, b in zip(dates, dates[1:])
    )


K = 3


def series_days(db, market, cutoff, n):
    return [r[0] for r in db.execute("""
        SELECT s.bas_dd FROM day_status s JOIN day_status i USING(market,bas_dd)
        JOIN main_index_daily m USING(market,bas_dd)
        WHERE s.market=? AND s.kind='stock' AND i.kind='index'
          AND s.status='data' AND i.status='data' AND s.bas_dd<=?
        ORDER BY s.bas_dd DESC LIMIT ?
    """, (market, cutoff, n))][::-1]


def prices(db, market, code, days):
    result = []
    for day, raw in db.execute("""
        SELECT bas_dd,row_json FROM stock_daily WHERE market=? AND stock_code=?
        AND bas_dd BETWEEN ? AND ? ORDER BY bas_dd
    """, (market, code, days[0], days[-1])):
        r = json.loads(raw)
        if r.get("code", code) != code or str(r.get("date", day)).replace("-", "") != day:
            return []
        result.append(dict(r, date=day))
    return result if [r["date"] for r in result] == days else []


def bar_ok(bar):
    try:
        o, h, l, c, v = (float(bar[k]) for k in ("open", "high", "low", "close", "volume"))
        return (all(isfinite(x) and x > 0 for x in (o,h,l,c,v)) and
                l <= min(o,c) <= max(o,c) <= h)
    except (ValueError, KeyError, TypeError):
        return False


def _entries(db, run, market, day):
    data = db.execute("""
        SELECT sample_index,signal_date,market,ticker,action,snapshot_json,snapshot_hash
        FROM prospective_recommendation_sample WHERE capture_run_id=? ORDER BY sample_index LIMIT 501
    """, (run["id"],)).fetchall()
    if len(data) != run["returned_candidate_count"] or len(data) > 500:
        raise ValueError("count")
    selected, seen = [], set()
    for i, row in enumerate(data):
        item = json.loads(row["snapshot_json"])
        key = row["market"], row["ticker"]
        if (not isinstance(item, dict) or digest_json(item) != row["snapshot_hash"]
                or row["sample_index"] != i or key in seen
                or (item.get("market"), item.get("code")) != key
                or item.get("action") != row["action"]
                or str(row["signal_date"]).replace("-", "") != day
                or str(item.get("data_date")).replace("-", "") != day):
            raise ValueError("identity")
        seen.add(key)
        if key[0] == market and row["action"] == "ENTRY_CANDIDATE":
            selected.append(item)
    return selected


def _rank(xs):
    return [sum(v < x for v in xs) + (xs.count(x)+1)/2 for x in xs]


def _corr(xs, ys):
    if len(xs) < 3 or len(set(xs)) < 2 or len(set(ys)) < 2:
        return None
    return correlation(xs, ys)


def adjusted_basis(bars):
    # A split, ex-rights reset or an unexplained basis break makes raw
    # open-to-close comparisons across the affected dates unreliable.
    for previous, bar in zip(bars, bars[1:]):
        change = bar.get("change")
        if change is not None and float(bar["close"])-float(change) != float(previous["close"]):
            return False
        if abs(float(bar["open"])/float(previous["close"])-1) > 0.301:
            return False
    return True


def signal(item, bars, friction=0):
    """All features are functions of rows through the signal close only."""
    if len(bars) != 21 or not all(map(bar_ok, bars)) or not adjusted_basis(bars):
        raise ValueError("coverage")
    close = float(bars[-1]["close"])
    if close != float(item["current_price"]):
        raise ValueError("basis")
    risk = (item.get("entry_risk_guide") or {}).get("risk") or {}
    stop, target = risk.get("invalidation_price"), risk.get("target1_price")
    room = (isinstance(stop,(int,float)) and isinstance(target,(int,float))
            and isfinite(target) and 0 < stop < close < target and target-close >= close-stop + 2*close*friction
            and risk.get("status") == "READY" and risk.get("reference_only") is False and risk.get("available") is True)
    high = max(float(b["high"]) for b in bars[:-1])
    return dict(code=item["code"], mom=close/float(bars[0]["close"])-1,
                failed=float(bars[-1]["high"]) > high > close, room=room,
                stop=stop, target=target, target2=risk.get("target2_price"), close=close)


def selection(items):
    # Allocate equal fixed slots. Do not fill rejected slots with lower ranks.
    base = items[:K]
    return {"base":base, "momentum":sorted(items,key=lambda r:-r["mom"])[:K],
            "breakout":[r for r in base if not r["failed"]],
            "room":[r for r in base if r["room"]],
            "combined":[r for r in base if not r["failed"] and r["room"]]}


def _score(picks, outcomes):
    nets = [outcomes[r["code"]] for r in picks if outcomes[r["code"]] is not None]
    return {"portfolio":sum(nets)/K, "returns":nets, "unfilled":len(picks)-len(nets),
            "held":K-len(picks)}


def _summary(rows):
    trades = [x for r in rows for x in r["returns"]]
    pos, neg = [r for r in trades if r>0], [r for r in trades if r<0]
    nav = peak = 1.0
    worst = 0.0
    periods = [s["portfolio"] for s in rows]
    for net in periods:
        nav *= 1 + net/100
        peak = max(peak, nav)
        worst = min(worst, 100*(nav/peak-1))
    return dict(trades=len(trades), unfilled=sum(r["unfilled"] for r in rows),
                cash=sum(r["held"] for r in rows), hit=100*len(pos)/len(trades) if trades else None,
                positive_slots=100*len(pos)/(K*len(rows)) if rows else None,
                expectancy=fmean(trades) if trades else None,
                payoff=fmean(pos)/-fmean(neg) if pos and neg else None,
                average=fmean(periods) if rows else None, mdd=worst if rows else None,
                sharpe=fmean(periods)/stdev(periods) if len(periods)>=2 and stdev(periods)>0 else None)


def compare(archive, db, market, cutoff, horizon, cost_bp, slip_bp, capital=None):
    days = series_days(db,market,cutoff.strftime("%Y%m%d"), 501 if capital is not None else 151)
    counts, loss = Counter(), Counter()
    records, correlations = [], []
    managed, management_excluded = [], Counter()
    if len(days) <= 20+horizon:
        return {"status":"INSUFFICIENT"}
    # Each cohort must have completed before next day's pre-market. One
    # same-scope capture per signal date, latest completed wins, even if empty.
    runs = archive.execute("""
        SELECT id,actual_data_date,completed_at,returned_candidate_count,scanner_version
        FROM prospective_capture_run WHERE status='COMPLETE' AND canonical_capture_id IS NULL
        AND market_scope IN ('ALL',?) AND replace(actual_data_date,'-','') BETWEEN ? AND ?
        ORDER BY julianday(completed_at) DESC,id DESC
    """,(market,days[20],days[-1]))
    eligible = {}
    for run in runs:
        day = str(run["actual_data_date"]).replace("-","")
        if day not in days:
            continue
        i=days.index(day)
        if i+horizon >= len(days):
            counts["pending"] += 1
            continue
        try:
            end = datetime.fromisoformat(run["completed_at"])
            if end.tzinfo is None:
                raise ValueError()
            end = end.astimezone(SEOUL_TZ)
        except (ValueError,TypeError):
            counts["invalid"] += 1
            continue
        if not (datetime.combine(date.fromisoformat(day),time(15,30),SEOUL_TZ) <= end
                < datetime.combine(date.fromisoformat(days[i+1]),time(8),SEOUL_TZ)):
            counts["late"] += 1
            continue
        eligible.setdefault(i, run)
    until = -1
    versions = set()
    for i,run in sorted(eligible.items()):
        if i < until:
            counts["overlap"] += 1
            continue
        window = days[i-20:i+1+horizon]
        try:
            if gap(window):
                raise ValueError("gap")
            selected = _entries(archive,run,market,days[i])
            if not selected:
                counts["empty"] += 1
                continue
            until = i+horizon
            histories = {item["code"]:prices(db,market,item["code"],window[:21]) for item in selected}
            items = [signal(item,histories[item["code"]], (cost_bp+2*slip_bp)/10000) for item in selected]
            picks = selection(items)
            outcomes, details, futures = {}, {}, {}
            for r in items:
                bars = prices(db,market,r["code"],window[21:])
                if not bars or not all(map(bar_ok,bars)) or not adjusted_basis([r]+bars):
                    raise ValueError("exit unknown")
                futures[r["code"]] = bars
                first,last = bars[0],bars[-1]
                # Single-price day: order queue and exit feasibility unknown.
                if float(first["high"]) == float(first["low"]):
                    outcomes[r["code"]] = None
                    continue
                if float(last["high"]) == float(last["low"]):
                    raise ValueError("exit locked")
                entry = float(first["open"])
                net = 100*(float(last["close"])*(1-slip_bp/10000)/(entry*(1+slip_bp/10000))-1)-cost_bp/100
                outcomes[r["code"]] = net
                details[r["code"]] = (entry, bars)
            valid = [r for r in items if outcomes[r["code"]] is not None]
            x,y = [r["mom"] for r in valid], [outcomes[r["code"]] for r in valid]

            indices = [json.loads(v[0]) for v in db.execute("""
                SELECT row_json FROM main_index_daily WHERE market=? AND bas_dd IN (?,?)
                ORDER BY bas_dd
            """,(market,window[21],window[-1]))]
            start = float(indices[0].get("open") or 0)
            finish = float(indices[-1].get("close") or 0)
            benchmark = 100*(finish/start-1) if 0 < start and 0 < finish and isfinite(start+finish) else None
            correlations.append((_corr(x,y),_corr(_rank(x),_rank(y))))
            for r in picks["base"]:
                value = outcomes[r["code"]]
                if value is None or value >= 0:
                    continue
                loss["total"] += 1
                entry,bars = details[r["code"]]
                if benchmark is not None and benchmark < 0:
                    loss["market_down"] += 1
                if r["failed"]:
                    loss["failed"] += 1
                if r["room"] and entry >= r["target"]:
                    loss["gap"] += 1
                if horizon > 1 and float(bars[0]["close"]) > entry and float(bars[-1]["close"]) < entry:
                    loss["decay"] += 1
            records.append({"benchmark":benchmark,"day":days[i],"exit":days[i+horizon],
                            "scores":{name:_score(group,outcomes) for name,group in picks.items()}})
            versions.add(run["scanner_version"])
            if capital is not None:
                try:
                    rows = db.execute("""SELECT row_json FROM main_index_daily
                        WHERE market=? AND bas_dd BETWEEN ? AND ? ORDER BY bas_dd""",
                        (market,window[0],window[20])).fetchall()
                    if len(rows)!=21:
                        raise ValueError("index history")
                    closes=[float(json.loads(r[0])["close"]) for r in rows]
                    if not all(isfinite(x) and x>0 for x in closes):
                        raise ValueError("index history")
                    regime=("UP" if closes[-1]>fmean(closes[-20:]) and closes[-1]>closes[0] else
                            "DOWN" if closes[-1]<fmean(closes[-20:]) and closes[-1]<closes[0] else "SIDE")
                    group = [r for r in picks["base"] if r["room"] and isinstance(r["target2"],(int,float))
                             and r["target2"]>r["target"]]
                    managed.append({"day":days[i],"regime":regime,
                        "outcomes":evaluate_cohort(group,histories,futures,regime,capital,cost_bp,slip_bp)})
                except (ValueError,KeyError,TypeError,ArithmeticError):
                    management_excluded["plan_or_fill_unconfirmed"] += 1
        except (ValueError,KeyError,TypeError,AttributeError,OverflowError):
            counts["invalid"] += 1
    summaries = {name:_summary([r["scores"][name] for r in records])
                 for name in records[0]["scores"]} if records else {}
    for name, metrics in summaries.items():
        xs = [r["scores"][name]["portfolio"] - r["benchmark"] for r in records if r["benchmark"] is not None]
        metrics["excess"] = fmean(xs) if xs else None
        metrics["index_days"] = len(xs)
    delta = [r["scores"]["combined"]["portfolio"]-r["scores"]["base"]["portfolio"] for r in records]
    ic = [a for a,b in correlations if a is not None]
    rank_ic = [b for a,b in correlations if b is not None]
    return dict(status="READY" if records else "INSUFFICIENT", samples=len(records),
                excluded=dict(counts), metrics=summaries, loss=dict(loss), versions=len(versions),
                ic=fmean(ic) if ic else None, rank_ic=fmean(rank_ic) if rank_ic else None,
                better=sum(d > 0 for d in delta), worse=sum(d < 0 for d in delta),
                ic_days=len(ic), delta=fmean(delta) if delta else None,
                management=position_summary(managed,management_excluded,capital) if capital is not None else None,
                first=records[0]["day"] if records else None, last=records[-1]["exit"] if records else None,
                blocks=[{"start":records[n]["day"],"n":len(delta[n:n+10]),"delta":fmean(delta[n:n+10])}
                        for n in range(0,len(delta),10)])


def study(simulation, prices_path, market, cutoff, horizon, cost_bp, slip_bp, capital=None):
    if not simulation.is_file() or not prices_path.is_file():
        return {"status":"INSUFFICIENT"}
    with closing(_read(simulation)) as archive, closing(_read(prices_path)) as db:
        return compare(archive,db,market,cutoff,horizon,cost_bp,slip_bp,capital)
