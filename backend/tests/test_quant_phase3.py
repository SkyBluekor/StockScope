from app.backtest.quant_shadow import strategy_trade_shadow
from app.prospective.quant_decisions import persist_quant_decision,list_quant_decisions,read_revision,compare_revision

def test_strategy_shadow_applies_cost_once_and_ignores_immature():
    base={"signal_date":"2025-01-02","entry_date":"2025-01-03","exit_date":"2025-01-06","exit_reason":"STOP","gross_return_pct":1,"net_return_pct":.7}
    rows=[base]*10+[{**base,"exit_reason":"END_OF_DATA","gross_return_pct":100},
                   {**base,"exit_date":"2026-01-02","gross_return_pct":100}]
    r=strategy_trade_shadow(rows,cutoff="2025-12-31")
    assert r["sample_count"]==10 and r["immature_count"]==2
    assert next(x for x in r["cost_cases"] if x["cost_pct"]==.3)["mean_net_pct"]==.7
    assert strategy_trade_shadow(rows[:9],cutoff="2025-12-31")["status"]=="INSUFFICIENT"

def test_journal_dedup_and_restart(tmp_path):
    path=tmp_path/"snapshot.db"
    assert list_quant_decisions(path)==[] and not path.exists()
    data={"policy_version":"PHASE3_EOD_COMPAT_V1","capture_id":"C","rows":[]}
    a=persist_quant_decision(path,data)
    assert persist_quant_decision(path,data)=={"revision_id":a["revision_id"],"reused":True}
    assert len(list_quant_decisions(path))==1
    assert read_revision(path,a["revision_id"])["decision"]==data

def test_replay_does_not_backdate_or_overspend():
    row={"market":"KOSPI","code":"000001","strategy":"breakout","sample_index":0,"shares":100,"shadow_shares":0,"reason":"배분"}
    d={"amount":100000,"reserve":0,"slots":1,"cost_pct":.3,"loss_limit":1000,"as_of":"2025-01-01","rows":[row]}
    p={"market":"KOSPI","ticker":"000001","strategy":"breakout","sample_index":0,"signal_date":"2025-01-01",
       "status":"CLOSED","release_timing":"BEFORE_ASSUMED_ENTRY","entry_date":"2025-01-02","entry_price":10000,
       "net_return_pct":2,"stop_price":9500}
    rev={"decision":d,"created_at":"2025-01-01T10:00:00+00:00"}
    a=compare_revision(rev,[p],[])["arms"]
    assert a["baseline"]["closed_pnl_won"]==200 and a["baseline"]["return_pct"]==.2
    assert a["shadow"]["return_pct"]==0
    rev["created_at"]="2025-01-02T10:00:00+00:00"
    assert compare_revision(rev,[p],[])["arms"]["baseline"]["return_pct"] is None

def test_exclusion_observation_counts_both_directions():
    rows=[{"market":"KOSPI","code":code,"shares":0,"shadow_shares":0,"reason":"기대수익 부족"} for code in ["000001","000002","000003"]]
    rev={"decision":{"rows":rows,"amount":10000,"slots":1,"reserve":0,"cost_pct":.3},"created_at":"2025-01-01"}
    obs=[{"market":"KOSPI","ticker":code,"windows":{"5d":{"status":state,"signal_close_change_pct":pct}}}
         for code,state,pct in [("000001","OBSERVED",5),("000002","OBSERVED",-5),("000003","PRICE_MISSING",None)]]
    assert compare_revision(rev,[],obs)["observed_by_reason"]==[
        {"reason":"기대수익 부족","horizon":"5d","observed":2,"up":1,"down":1,"flat":0,"unavailable":1}]

def test_quant_api_round_trip(tmp_path,monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.prospective import router
    monkeypatch.setenv("STOCKSCOPE_SIM_DB",str(tmp_path/"quant.sqlite"))
    app=FastAPI()
    app.include_router(router,prefix="/api")
    with TestClient(app) as client:
        url="/api/simulation/prospective/quant-decisions"
        payload={"policy_version":"PHASE3_EOD_COMPAT_V1","capture_id":None,"generated_at":"2025-01-01T13:00:00Z",
                 "as_of":"2025-01-01","scope":"ALL","amount":5000000,"slots":1,"reserve":0,"cost_pct":.3,
                 "loss_limit":None,"universe":18,"quick":18,"deep":18,"returned":1,"rows":[
                     {"market":"KOSPI","code":"000001","strategy":"breakout","sample_index":0,"price":1000,
                      "reason":"기대수익 부족","action":"매수 제외","shares":0,"shadow_shares":0,
                      "gates":[{"code":"H5_EXPECTED","state":"FAIL","observed":-1,"threshold":.005,"unit":"%"}]}]}
        assert client.get(url).json()=={"revisions":[]}
        first=client.post(url,json=payload)
        assert first.status_code==200,first.text
        rid=first.json()["revision_id"]
        assert client.post(url,json=payload).json()["reused"]
        assert client.get(url).json()["revisions"][0]["decision"]["rows"][0]["gates"][0]["observed"]==-1
        assert client.get(url+"/"+rid+"/outcomes").json()=={"status":"CAPTURE_ID_MISSING"}
        assert client.post(url,json={**payload,"slots":0}).status_code==422
