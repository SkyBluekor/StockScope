from copy import deepcopy
from datetime import date
from pathlib import Path
import runpy
import sqlite3
from tempfile import TemporaryDirectory

import pytest

from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchError
from app.simulation.research_pair import research_pins,choose_development_signal,project_result,compare_pair
from app.simulation.strategy_governance import current_strategy_definitions
from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
from tools.data.research_pair_p4 import PREFIX,_input_hash,_trim_snapshot,_run_arm
from tools.data.p0_02_offline_scanner_replay import snapshot_sqlite_readonly


def setup_pins(tmp_path):
    baseline=StrategyGovernanceQueryService(tmp_path/"unused.db",runtime_dir=tmp_path/"no-policy").production_policy()
    defs={d.strategy_key:d.definition_hash for d in current_strategy_definitions()}
    keys=[r["strategy_key"] for r in baseline["operating_strategies"]]
    manifest={"id":"research","manifest_hash":"m"*64,"baseline":deepcopy(baseline),
        "baseline_strategy_keys":sorted(keys),"candidate_keys":sorted(keys[:-1]),
        "research_strategy_definitions":[{"strategy_key":k,"definition_hash":defs[k]} for k in keys]}
    return manifest,baseline,defs


def test_pins_preserve_retained_identity_and_do_not_create_policy(tmp_path):
    m,b,d=setup_pins(tmp_path)
    a,c=research_pins(m,b,d)
    assert a.policy_hash==b["policy_hash"]
    assert c.policy_id.startswith("RESEARCH_ONLY_")
    assert c.policy_hash!=a.policy_hash
    assert c.operating_strategies==tuple(r for r in a.operating_strategies if r[1] in m["candidate_keys"])
    assert c.policy_source=="ISOLATED_RESEARCH_ONLY"
    assert not (tmp_path/"no-policy").exists()
    assert research_pins(m,b,d)==(a,c)
    with pytest.raises(ResearchError,match="기준선 변경"):
        research_pins(m,{**b,"policy_hash":"changed"},d)
    with pytest.raises(ResearchError,match="정의 불일치"):
        research_pins(m,b,{**d,m["candidate_keys"][0]:"bad"})


def test_development_signal_only():
    signal={"signal_date":"2026-10-21","last_label_date":"2026-11-18"}
    plan={"development_status":"CALENDAR_SPLIT_READY","folds":[{"fold":1,
        "status":"CALENDAR_SPLIT_READY","test":{"signals":[signal]}}]}
    assert choose_development_signal(plan,"2026-10-21")=={"fold":1,**signal}
    with pytest.raises(ResearchError,match="개발 검증 신호일"):
        choose_development_signal(plan,"2026-12-03")
    with pytest.raises(ResearchError,match="구간 확인"):
        choose_development_signal({**plan,"development_status":"CALENDAR_UNRESOLVED"},"2026-10-21")


def test_pair_projection_and_changed_candidates(tmp_path):
    m,b,d=setup_pins(tmp_path)
    a,c=research_pins(m,b,d)
    day="2026-10-21"
    fingerprint={"id":"f","markets":{k:{"date":day,"stock_rows":1,"stock_hash":"s","index_hash":"i"} for k in ("KOSPI","KOSDAQ")}}
    def result(pin,ticker):
        return {"requested_as_of":day,"data_dates":{"KOSPI":day,"KOSDAQ":day},"market_scope":"ALL",
          "partial_data":False,"scanner_cache_hit":False,"strategy_selection_policy":pin.metadata(),
          "input_fingerprint":fingerprint,"diagnostics":{"network_requests":0},"summary":{"universe_total":2},
          "candidates":[{"market":"KOSPI","code":ticker,"data_date":day,"strategy":pin.operating_strategy_keys[0],
              "action":"WATCH","priority":{"rank":1},"risk":{"status":"OK"}}],"more_candidates":[]}
    left=project_result(result(a,"005930"),a,day)
    right=project_result(result(c,"000660"),c,day)
    report=compare_pair(m,{"signal_date":day},left,right,input_hash="hash",plan_hash="plan")
    assert {r["status"] for r in report["comparison"]}=={"BASELINE_ONLY","CANDIDATE_ONLY"}
    assert report["performance"] is None and report["learning_eligible"] is False
    assert report["report_hash"]==digest_json({k:v for k,v in report.items() if k!="report_hash"})
    with pytest.raises(ResearchError,match="당일 입력"):
        compare_pair(m,{"signal_date":day},left,{**right,"input_fingerprint":{"id":"different"}},
                     input_hash="hash",plan_hash="plan")
    bad=result(c,"000660");bad["strategy_selection_policy"]=a.metadata()
    with pytest.raises(ResearchError,match="pin 불일치"):
        project_result(bad,c,day)
    bad=result(c,"000660");bad["candidates"][0]["strategy"]=next(k for k in a.operating_strategy_keys if k not in c.operating_strategy_keys)
    with pytest.raises(ResearchError,match="전략 범위"):
        project_result(bad,c,day)


def test_real_pinned_scanner_two_isolated_arms(tmp_path):
    # Reuse the actual P0 offline Scanner fixture; it is synthetic and does not
    # claim that the historical dates are official KRX sessions.
    helper=runpy.run_path(str(Path(__file__).with_name("test_p0_02_offline_scanner_replay.py")),run_name="p4_pair_fixture")
    day="2026-10-21"
    original=helper["_db"](tmp_path/"original.db",complete=True,as_of=date.fromisoformat(day))
    # A future row must be removed from the copied data, never from original.
    with sqlite3.connect(original) as c:
        c.execute("INSERT INTO stock_daily VALUES ('KOSPI','20261022','005930','{}')")
    before=original.read_bytes()
    m,b,d=setup_pins(tmp_path)
    base,candidate=research_pins(m,b,d)
    with TemporaryDirectory(prefix=PREFIX,dir=tmp_path) as folder:
        root=Path(folder)
        snap=root/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(original,snap)
        with pytest.raises(ResearchError,match="미래 입력"):
            _input_hash(snap,day)
        _trim_snapshot(snap,day)
        identity=_input_hash(snap,day)
        frozen=snap.read_bytes()
        a=_run_arm(root,"baseline",snap,base,day,identity)
        b=_run_arm(root,"candidate",snap,candidate,day,identity)
        result=compare_pair(m,{"signal_date":day},a,b,input_hash=identity,plan_hash="plan")
        assert result["status"]=="PAIRED_DECISION_REPLAY_REFERENCE"
        assert result["baseline"]["policy"]["operating_strategy_count"]==10
        assert result["candidate"]["policy"]["operating_strategy_count"]==9
        assert result["baseline"]["input_fingerprint"]==result["candidate"]["input_fingerprint"]
        assert result["baseline"]["summary"]["universe_total"]==2
        assert snap.read_bytes()==frozen
    assert original.read_bytes()==before
    assert not (tmp_path/"no-policy").exists()
