import pytest
from app.market.position_study import POLICIES, simulate, evaluate_cohort, summarize, paired_interval


def b(c,o=None,h=None,l=None,v=100000):
    o=c if o is None else o
    return dict(open=o,close=c,high=max(c,o)+100 if h is None else h,
                low=min(c,o)-100 if l is None else l,volume=v)


def setup():
    prior=[b(10000) for _ in range(21)]
    rule=dict(code="000001",close=10000,stop=9500,target=10500,target2=11000)
    future=[b(10300,o=10000,v=200000),b(10600,o=10300,v=220000),
            b(10900,o=10600,v=250000),b(11100,o=10900,v=250000),
            b(11000,o=11000),b(10400,o=10900),b(9800,o=10300)]
    return rule,prior,future


def test_joint_policies_have_same_capital_and_never_weaken_stop():
    rule,prior,bars=setup()
    rows={p:simulate(rule,prior,bars,"UP",p,1000000,30,5) for p in POLICIES}
    assert rows["first_target"]["buys"]==1
    # At the trigger close nothing is sold until the following open.
    assert rows["fixed"]["net"]>rows["first_target"]["net"]
    assert rows["pyramid"]["buys"]==2
    assert rows["extend"]["raised"]==1
    assert rows["reduce"]["sells"]==2
    assert all(r["stop_path"]==sorted(r["stop_path"]) and r["buys"]<=2 and r["raised"]<=1 for r in rows.values())
    assert simulate(rule,prior,bars,"UP","fixed",1000000,0,0)["net"]>rows["fixed"]["net"]
    assert simulate(rule,prior,bars,"UP","fixed",1000,30,5)["buys"]==0


def test_gap_stop_and_ambiguous_fill():
    rule,prior,_=setup()
    bars=[b(9300,o=10000),b(9000,o=9000),b(10700,o=9200)]
    a=simulate(rule,prior,bars,"DOWN","fixed",1000000,0,0)
    assert a["net"]<0 and a["sells"]==1 and a["buys"]==1
    with pytest.raises(ValueError,match="exit uncertain"):
        simulate(rule,prior,[bars[0],b(9000,h=9000,l=9000),bars[-1]],"DOWN","fixed",1000000,0,0)
    assert simulate(rule,prior,[b(10000,h=10000,l=10000),bars[-1]],"UP","fixed",1000000,0,0)["net"]==0


def test_paired_fixed_rules_uncertainty_and_chronological_holdout():
    rule,prior,bars=setup()
    outcomes=evaluate_cohort([rule],{rule["code"]:prior},{rule["code"]:bars},"UP",1000000,30,5)
    for p in POLICIES:
        assert outcomes[p]["net"]==pytest.approx(simulate(rule,prior,bars,"UP",p,1000000,30,5)["net"]/3)
    r=summarize([dict(day=str(i),regime="UP",outcomes=outcomes) for i in range(30)],{},1000000)
    assert r["holdout"]=={"n":10,"start":"20"}
    assert r["strategies"]["fixed"]["interval"]==[0,0]
    assert r["decision"]=="SHADOW_ONLY"
    assert paired_interval([1]*29) is None


def test_screen_capture_drives_comparison_without_modifying_source(tmp_path):
    import sqlite3,json
    from datetime import date
    from tests.test_screen_study import history,ledger
    from app.prospective.models import digest_json
    from app.market.screen_study import study
    m,a=tmp_path/"m.db",tmp_path/"a.db"
    days=history(m);ledger(a,days[20])
    with sqlite3.connect(a) as c:
        for i,body in c.execute("SELECT sample_index,snapshot_json FROM prospective_recommendation_sample").fetchall():
            item=json.loads(body); item["entry_risk_guide"]["risk"]["target2_price"]=125
            c.execute("UPDATE prospective_recommendation_sample SET snapshot_json=?,snapshot_hash=? WHERE sample_index=?",
                      (json.dumps(item),digest_json(item),i))
    before=a.read_bytes(),m.read_bytes()
    report=study(a,m,"KOSPI",date.fromisoformat(days[-1]),5,0,0,100000)
    assert report["management"]["samples"]==1
    assert report["management"]["strategies"]["fixed"]["delta"]==0
    assert (a.read_bytes(),m.read_bytes())==before
