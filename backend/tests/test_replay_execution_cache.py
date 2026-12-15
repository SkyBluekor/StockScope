from copy import deepcopy
import pytest

from app.prospective import replay_execution_cache as cache


@pytest.fixture(autouse=True)
def isolated():
    cache.clear()
    yield
    cache.clear()


def inputs():
    return dict(sample={"snapshot":{"action":"ENTRY_CANDIDATE"},"ticker":"005930"},
        stock_rows=[{"date":"20260914","close":100},{"date":"20260915","close":105}],
        index_rows=[{"date":"20260914","close":3000}],signal_index=0,
        available_future_days=5,spec={"max_holding_days":5,"round_trip_cost_pct":.3,"as_of_date":"2026-09-21"})


def test_mature_same_evidence_reuses_across_cutoff_and_isolates_result(monkeypatch):
    monkeypatch.setattr(cache,"_policy",lambda:{"selection":"same","exit":"same"})
    calls=[]
    def run(**kw):
        calls.append(kw)
        return {"execution_status":"CLOSED","exit_date":"2026-09-15","nested":{"net":4.7}}
    v=inputs()
    days=["20260915","20260916","20260917","20260918","20260921"]
    first=cache.reuse_mature_execution(run,v,days)
    first["nested"]["net"]=0
    later=deepcopy(v)
    later["spec"]["as_of_date"]="2026-09-22"
    assert cache.reuse_mature_execution(run,later,days)["nested"]["net"]==4.7
    assert len(calls)==1
    later["stock_rows"][0]["close"]=101
    cache.reuse_mature_execution(run,later,days)
    assert len(calls)==2
    later["spec"]["round_trip_cost_pct"]=.4
    cache.reuse_mature_execution(run,later,days)
    assert len(calls)==3
    monkeypatch.setattr(cache,"_policy",lambda:{"selection":"changed","exit":"same"})
    cache.reuse_mature_execution(run,later,days)
    assert len(calls)==4


def test_open_and_policy_race_not_cached(monkeypatch):
    policy={"v":0}
    monkeypatch.setattr(cache,"_policy",lambda:dict(policy))
    calls=[]
    def run(**kw):
        calls.append(kw)
        policy["v"]+=1
        return {"execution_status":"CLOSED","exit_date":"2026-09-15"}
    v=inputs();days=["20260915"]
    cache.reuse_mature_execution(run,v,days)
    assert not cache._cache
    cache.reuse_mature_execution(run,v,days)
    assert len(calls)==2
    def open_run(**kw):
        return {"execution_status":"CENSORED"}
    cache.reuse_mature_execution(open_run,v,days)
    assert not cache._cache
