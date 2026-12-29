"""Fixed, read-only paper policies. All signals use completed bars; fill at next open.
No production plan mutations, parameter fitting, or probability forecast.
"""
from collections import Counter
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
from math import isfinite
from statistics import fmean, stdev
from random import Random

from app.backtest.entry_risk_guide import _krx_tick_size

POLICIES = ("fixed", "first_target", "atr", "swing", "extend", "pyramid", "pullback", "average_down", "reduce")
VERSION = "position-study-v1"


def tick(price, buy):
    value = Decimal(str(price))
    step = Decimal(str(_krx_tick_size(float(value))))
    return float((value/step).to_integral_value(rounding=ROUND_CEILING if buy else ROUND_FLOOR)*step)


def atr(bars):
    return fmean(max(float(b["high"])-float(b["low"]),
                     abs(float(b["high"])-float(a["close"])),abs(float(b["low"])-float(a["close"])))
                 for a,b in zip(bars[-15:-1],bars[-14:]))


def simulate(signal, prior, future, regime, policy, capital, cost_bp, slip_bp):
    """One equal-capital slot, initial half capital and reserved cash.
    Entry and adds constrained by max modeled stop loss (2% slot capital),
    prior volume (1%), whole shares, and known plan. No forced fill.
    """
    if policy not in POLICIES or len(prior)<21 or not future:
        raise ValueError("study inputs")
    stop, first, second = (float(signal[k]) for k in ("stop","target","target2"))
    if not all(isfinite(v) for v in (stop,first,second)) or not 0<stop<signal["close"]<first<second:
        raise ValueError("plan")
    # Round trip cost is an input, split evenly as a simplifying assumption.
    fee, slip = cost_bp/20000, slip_bp/10000
    cash, qty, paid, first_fill = float(capital), 0, 0., 0.
    buys, sells, added, raised, unfilled = 0, 0, False, False, 0
    turnover = 0.
    stop_path = [stop]
    peak, worst = cash, 0.
    history = list(prior)
    pending = ("BUY", stop, False)
    goal = first if policy == "first_target" else second
    reached = False
    reserve = capital/2
    risk_cap = capital*.02

    def price_at(raw, buy):
        return tick(float(raw)*(1+slip if buy else 1-slip),buy)

    def buy_at(bar, amount, proposed, is_add=False, require_below=False):
        nonlocal cash,qty,paid,first_fill,buys,added,turnover,stop,unfilled
        p = price_at(bar["open"], True)
        if (float(bar["high"])==float(bar["low"]) or not stop < p < first
                or not proposed < p or (require_below and p >= first_fill)
                or p > float(bar["high"])):
            unfilled += 1
            return
        unit = p*(1+fee)
        liquidation = price_at(proposed,False)*(1-fee)
        if liquidation <= 0 or unit <= liquidation:
            unfilled += 1
            return
        prev_risk = paid - qty*liquidation
        n = min(int(min(amount,cash)/unit), int(max(0,risk_cap-prev_risk)/(unit-liquidation)),
                int(float(history[-1]["volume"])*.01))
        if n <= 0:
            unfilled += 1
            return
        cash -= n*unit
        paid += n*unit
        qty += n
        turnover += n*p
        buys += 1
        stop = proposed
        stop_path.append(stop)
        if is_add:
            added = True
        else:
            first_fill = p

    def sell_at(bar, n, field):
        nonlocal cash,qty,paid,sells,turnover
        p = price_at(bar[field],False)
        # An exit at a locked or insufficiently liquid session cannot be
        # established. Exclude this paired cohort from every policy.
        if (float(bar["high"])==float(bar["low"]) or p<=0 or p<float(bar["low"])
                or n>int(float(history[-1]["volume"])*.01)):
            raise ValueError("exit uncertain")
        cash += n*p*(1-fee)
        paid *= (qty-n)/qty
        qty -= n
        turnover += n*p
        sells += 1

    for i,bar in enumerate(future):
        action = pending
        pending = None
        if action:
            if action[0]=="BUY":
                buy_at(bar,reserve,action[1])
            elif action[0]=="ADD" and qty:
                if float(bar["open"])<=stop:
                    sell_at(bar,qty,"open")
                else:
                    buy_at(bar,cash,action[1],True,action[2])
            elif action[0]=="SELL" and qty:
                sell_at(bar,qty,"open")
            elif action[0]=="REDUCE" and qty:
                sell_at(bar,qty if float(bar["open"])<=stop else max(1,qty//2),"open")
        if not qty:
            break
        c = float(bar["close"])
        mark = cash+qty*price_at(c,False)*(1-fee)
        peak = max(peak,mark)
        worst = min(worst,100*(mark/peak-1))
        if i == len(future)-1:
            sell_at(bar,qty,"close")
            break
        before = history[-1]
        recent = history[-5:]
        ma = fmean(float(r["close"]) for r in history[-20:])
        strong = (regime=="UP" and c>ma and c>float(before["close"]) and
                  float(bar["volume"])>fmean(float(r["volume"]) for r in recent))
        history.append(bar)
        if c <= stop:
            pending = ("SELL",)
            continue
        if c >= first and not reached:
            reached = True
            if policy == "reduce" and qty>=2:
                pending = ("REDUCE",)
            if policy == "extend" and strong and c<second:
                goal = second+atr(history)  # at most one extension
                raised = True
        if c >= goal:
            pending = ("SELL",)
            continue
        if reached and policy in {"atr","swing","extend"}:
            protection = (max(float(r["close"]) for r in history[-5:])-2*atr(history)
                          if policy=="atr" else min(float(r["low"]) for r in history[-3:]))
            # Floors to a tradable tick, tightens only; no resetting a breach.
            proposed = min(tick(protection,False) if protection>0 else stop, tick(c,False))
            if policy=="extend" and raised:
                floor = tick(first_fill*(1+fee)/((1-fee)*(1-slip)),True)
                if floor < c:
                    proposed = max(proposed,floor)
            stop = max(stop,proposed)
            stop_path.append(stop)
            if c<=stop:
                pending=("SELL",)
            continue
        if policy not in {"pyramid","pullback","average_down"} or buys!=1 or added or reached or c>=first:
            continue
        # Rising add and pullback add have different causal signals.
        rebound = float(before["close"])<first_fill and c>float(before["high"]) and c>ma and regime!="DOWN"
        rising = strong and c>first_fill and c>max(float(r["high"]) for r in recent)
        down_control = (regime!="DOWN" and c<first_fill and c>float(before["close"]) and
                        float(bar["low"])>stop and float(before["close"])<first_fill)
        if ((policy=="pyramid" and rising) or (policy=="pullback" and rebound) or
                (policy=="average_down" and down_control)):
            proposed = max(stop,tick(min(float(r["low"]) for r in history[-3:]),False))
            if proposed<c:
                pending=("ADD",proposed,policy=="average_down")
    worst = min(worst,100*(cash/max(peak,cash)-1))
    return dict(net=100*(cash/capital-1),mdd=worst,buys=buys,sells=sells,added=int(added),
                raised=int(raised),unfilled=unfilled,turnover=turnover/capital,
                entries=int(buys>0), stop_path=stop_path)


def paired_interval(values):
    """Exploratory moving-block bootstrap of nonoverlapping date returns.
    No significance claim; with few dates, withhold the interval.
    """
    n=len(values)
    if n<30:
        return None
    block=5
    rng=Random(410)
    samples=[]
    for _ in range(1000):
        series=[]
        while len(series)<n:
            i=rng.randrange(n-block+1)
            series.extend(values[i:i+block])
        samples.append(fmean(series[:n]))
    samples.sort()
    return [samples[25],samples[974]]


def summarize(records, excluded, capital):
    result=dict(status="READY" if records else "INSUFFICIENT",version=VERSION,samples=len(records),
                excluded=dict(excluded),capital=capital,initial_pct=50,risk_pct=2,strategies={},
                decision="SHADOW_ONLY",holdout=None)
    if not records:
        return result
    # Fixed chronological split. No rules or thresholds are selected on either set.
    cut=max(1,len(records)*2//3)
    result["holdout"]={"n":len(records)-cut,"start":records[cut]["day"] if cut<len(records) else None}
    for key in POLICIES:
        rows=[r["outcomes"][key] for r in records]
        returns=[r["net"] for r in rows]
        base=[r["outcomes"]["fixed"]["net"] for r in records]
        diffs=[a-b for a,b in zip(returns,base)]
        nav=peak=1.
        mdd=0.
        for value in returns:
            nav*=1+value/100
            peak=max(peak,nav)
            mdd=min(mdd,100*(nav/peak-1))
        result["strategies"][key]=dict(average=fmean(returns),delta=fmean(diffs),interval=paired_interval(diffs),
            holdout_delta=fmean(diffs[cut:]) if cut<len(diffs) else None,
            positive_pct=100*sum(x>0 for x in returns)/len(returns),mdd=mdd,
            worst_slot_mdd=min(r["mdd"] for r in rows),
            buys=sum(r["buys"] for r in rows),sells=sum(r["sells"] for r in rows),
            added=sum(r["added"] for r in rows),raised=sum(r["raised"] for r in rows),
            unfilled=sum(r["unfilled"] for r in rows),turnover=fmean(r["turnover"] for r in rows),
            sharpe=fmean(returns)/stdev(returns) if len(returns)>1 and stdev(returns)>0 else None,
            regimes={regime:fmean([d for r,d in zip(records,diffs) if r["regime"]==regime])
                     for regime in sorted({r["regime"] for r in records})})
    return result


def evaluate_cohort(items, histories, futures, regime, capital, cost, slip):
    # Only the original first three candidates with a complete, READY plan
    # shared across all policies. No substitution of lower-ranked candidates.
    if not items:
        raise ValueError("no candidate")
    results={}
    for policy in POLICIES:
        rows=[simulate(r,histories[r["code"]],futures[r["code"]],regime,policy,capital,cost,slip)
              for r in items]
        # Fixed three slots; missing candidates remain cash.
        results[policy]=dict(net=sum(r["net"] for r in rows)/3,
            mdd=min(r["mdd"] for r in rows),
            turnover=sum(r["turnover"] for r in rows)/3,
            **{k:sum(r[k] for r in rows) for k in ("buys","sells","added","raised","unfilled","entries")})
    return results
