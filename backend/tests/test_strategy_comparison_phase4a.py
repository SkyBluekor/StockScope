from datetime import date, timedelta
from types import SimpleNamespace

from app.backtest.strategy_comparison import compare_strategies, STRESS_COST
from app.backtest.historical_evidence import build_historical_evidence
from app.strategy.models import StrategyName

START = date(2023, 12, 30)
SPLIT = date(2025, 12, 30)
END = date(2026, 12, 30)


def trades(start, count, gross):
    rows = []
    for i in range(count):
        signal = start + timedelta(days=i*7)
        rows.append({"signal_date":signal.isoformat(), "entry_date":(signal+timedelta(days=1)).isoformat(),
                     "exit_date":(signal+timedelta(days=3)).isoformat(),"gross_return_pct":gross,
                     "holding_days":3, "exit_reason":"TARGET_1", "net_return_pct":gross-.6})
    return rows


def compare(arms, requested=("b","c")):
    return compare_strategies(primary="a", trades_by_strategy=arms, requested=list(requested), start=START, end=END)


def test_training_selection_does_not_chase_best_recent_arm():
    base = trades(START, 12, 1) + trades(SPLIT, 6, 1)
    first = trades(START, 12, 3) + trades(SPLIT, 6, -2)
    second = trades(START, 12, 2) + trades(SPLIT, 6, 100)
    r = compare({"a":base,"b":first,"c":second})
    assert r["proposed"] == "b"
    assert r["status"] == "CHECK_NOT_FAVORABLE"
    assert r["research_only"] is True


def test_positive_research_result_never_approves_and_cost_once():
    base = trades(START, 12, 1) + trades(SPLIT, 6, 1)
    alt = trades(START, 12, 3) + trades(SPLIT, 6, 2)
    r = compare({"a":base,"b":alt}, requested=("b",))
    assert r["proposed"] == "b" and r["status"] == "RESEARCH_FAVORABLE"
    check = r["arms"][1]["check"]
    assert check["sample_count"] == 6 and check["median_holding_days"] == 3
    assert next(x for x in check["cost_cases"] if x["cost_pct"] == STRESS_COST)["mean_net_pct"] == 1.4


def test_boundary_immature_duplicate_and_outlier():
    alt = trades(START, 12, -.1)
    alt[0]["gross_return_pct"] = 100
    base = trades(START, 12, 1)+trades(SPLIT, 6, 1)
    r=compare({"a":base,"b":alt},requested=("b",))
    assert r["status"]=="NO_TRAIN_CANDIDATE" and r["proposed"] is None
    alt=trades(START,12,3)+trades(SPLIT,6,2)
    crossing=trades(SPLIT-timedelta(days=2),1,100)[0]
    # This crossing trade occupies the first signal in the recent period.
    r=compare({"a":base,"b":alt+[crossing,{**alt[0],"exit_reason":"END_OF_DATA"},alt[0]]},requested=("b",))
    b=r["arms"][1]
    assert b["excluded"]["boundary"]==1 and b["excluded"]["immature"]==1
    assert b["excluded"]["overlap"]==2 and not b["train"]["usable"]
    assert r["status"]=="COMPARISON_INSUFFICIENT"


def test_weak_baseline_and_missing_holdout_do_not_confirm():
    base = trades(START, 9, 1) + trades(SPLIT, 6, 1)
    r=compare({"a":base,"b":trades(START,12,3)+trades(SPLIT,4,4)},requested=("b",))
    assert r["status"]=="COMPARISON_INSUFFICIENT"


def test_reuse_snapshots_and_bound_research_arms(monkeypatch):
    from app.backtest import historical_evidence as he
    primary, b, c, d = [s.value for s in StrategyName if s.value!="no_trade"][:4]
    rows=[{"date":(START+timedelta(days=i)).strftime("%Y%m%d")} for i in range(10)]
    monkeypatch.setattr(he,"data_readiness",lambda **kw:{"ready":True})
    monkeypatch.setattr(he,"build_historical_target1_audit",lambda **kw:{})
    seen=[]
    snapshot_calls=[]
    def snap(**kw):
        snapshot_calls.append(kw["index"])
        return {"signal_date":rows[kw["index"]]["date"]}
    def run(**kw):
        name=kw["strategy"].value
        seen.append((name,id(kw["snapshots"])))
        return {"trade_history":trades(START,12,1)+trades(SPLIT,6,1), "historical_metrics":{}}
    engine=SimpleNamespace(base=SimpleNamespace(_signal_snapshot=snap),_run_strategy=run)
    result=build_historical_evidence(engine=engine,strategy=primary,code="000001",market="KOSPI",
        stock_rows=rows,index_rows=rows,validation_start=START,validation_end=END,
        alternative_strategies=[primary,b,b,c,d],research_policy_token="pin")
    assert len(snapshot_calls)==len(rows)
    assert [s[0] for s in seen]==[primary,b,c] and len({s[1] for s in seen})==1
    r=result["strategy_comparison"]
    assert r["requested"]==[b,c,d] and r["omitted_count"]==1 and r["policy_token"]=="pin"
    # Existing evidence is always for the original strategy.
    assert result["strategy"]==primary
