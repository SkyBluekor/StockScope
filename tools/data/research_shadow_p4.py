"""Explicit local forward Shadow capture (no scheduler registration).

Requires a same-morning actual canonical ALL capture and a dedicated journal.
Never replays historical dates as forward evidence.
"""
import argparse
from contextlib import closing
from datetime import date,datetime
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0,str(folder))

from app.jev.prospective_incremental_s22 import _db
from app.simulation.research_manifest import ResearchManifestStore,KST,require
from app.simulation.research_pair import research_pins
from app.simulation.research_shadow import ShadowJournal,load_live_reference,validate_latest_calendar,build_shadow_record
from app.simulation.strategy_governance import current_strategy_definitions
from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
from tools.data.research_pair_p4 import PREFIX,_trim_snapshot,_input_hash,_file_hash,_run_arm
from tools.data.p0_02_offline_scanner_replay import snapshot_sqlite_readonly


def capture(simulation_db,market_db,runtime_dir,journal,manifest_id,capture_id):
    require(journal.path.resolve() not in {Path(simulation_db).resolve(),Path(market_db).resolve()},
            "SHADOW_STORE_INVALID","원본과 분리된 저장소 필요")
    started=datetime.now(KST)
    manifest=ResearchManifestStore(simulation_db).get(manifest_id)
    query=StrategyGovernanceQueryService(simulation_db,runtime_dir=runtime_dir)
    baseline=query.production_policy()
    pins=research_pins(manifest,baseline,{d.strategy_key:d.definition_hash for d in current_strategy_definitions()})
    live=load_live_reference(simulation_db,capture_id,manifest,pins[0],started)
    prior=journal.get(manifest_id,live["signal_date"])
    if prior:
        require(prior["manifest_hash"]==manifest["manifest_hash"] and prior["live_reference"]==live,
                "SHADOW_ALREADY_FROZEN","기존 기록의 원본과 다릅니다.")
        return prior
    with TemporaryDirectory(prefix=PREFIX) as folder:
        root=Path(folder);snapshot=root/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db),snapshot)
        day=live["signal_date"]
        with closing(_db(snapshot)) as conn:
            calendar=validate_latest_calendar(conn,date.fromisoformat(day),started)
        _trim_snapshot(snapshot,day)
        identity=_input_hash(snapshot,day);before=_file_hash(snapshot)
        a=_run_arm(root,"baseline",snapshot,pins[0],day,identity)
        b=_run_arm(root,"candidate",snapshot,pins[1],day,identity)
        require(_file_hash(snapshot)==before and query.production_policy()==baseline,
                "SHADOW_BASELINE_CHANGED","실행 중 기준선 또는 입력 변경")
        finished=datetime.now(KST)
        require(load_live_reference(simulation_db,capture_id,manifest,pins[0],finished)==live,
                "SHADOW_CAPTURE_CHANGED","원본 캡처 변경")
        record=build_shadow_record(manifest,live,a,b,input_hash=identity,calendar_hash=calendar,
                                   started=started,finished=finished)
        return journal.append(record)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--journal",type=Path,required=True)
    p.add_argument("--initialize",action="store_true")
    p.add_argument("--list",action="store_true")
    p.add_argument("--manifest-id")
    p.add_argument("--capture-id")
    for key in ("simulation-db","market-db","runtime-dir"):
        p.add_argument("--"+key,type=Path)
    args=p.parse_args()
    try:
        journal=ShadowJournal(args.journal)
        if args.initialize:
            require(not args.list and not args.capture_id,"SHADOW_ARGUMENT_INVALID","초기화 단독 실행 필요")
            journal.initialize()
            result={"status":"INITIALIZED"}
        elif args.list:
            require(bool(args.manifest_id),"SHADOW_ARGUMENT_INVALID","연구 ID 필요")
            rows=journal.list(args.manifest_id)
            result={"status":"SAVED_DECISIONS_ONLY","count":len(rows),"records":rows,
                    "independent_shadow_verified":False,"production_change_allowed":False}
        else:
            require(all((args.manifest_id,args.capture_id,args.simulation_db,args.market_db,args.runtime_dir)),
                    "SHADOW_ARGUMENT_INVALID","원본 캡처·연구 ID·기존 DB 경로 필요")
            result=capture(args.simulation_db,args.market_db,args.runtime_dir,journal,args.manifest_id,args.capture_id)
        print(json.dumps(result,ensure_ascii=False,allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status":"INSUFFICIENT_EVIDENCE","code":getattr(exc,"code",type(exc).__name__),
                          "production_change_allowed":False},ensure_ascii=False))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
