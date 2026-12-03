"""Explicit, bounded development-only paired replay batch and JSON page merge.

No external requests or original Market/Simulation writes. Run locally using
existing stores. Page files are exclusive-create, hash-checked research
artifacts, never production evidence or approval records.
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0,str(folder))

from app.simulation.research_manifest import ResearchManifestStore, ResearchError, KST, require
from app.simulation.research_walk_forward import plan_walk_forward
from app.simulation.research_pair import research_pins, choose_development_signal, compare_pair
from app.simulation.research_performance import cost_contract, development_schedule, observe_pair, batch_report, merge_pages
from app.simulation.strategy_governance import current_strategy_definitions
from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
from app.simulation.strategy_change import _default_baseline_provider
from tools.data.research_pair_p4 import PREFIX, _trim_snapshot, _input_hash, _file_hash, _run_arm
from tools.data.p0_02_offline_scanner_replay import snapshot_sqlite_readonly

MAX_DAYS_PER_PAGE=5


def run_batch(simulation_db,market_db,runtime_dir,manifest_id,*,cost_pct,offset=0,max_days=1):
    require(type(max_days) is int and 1<=max_days<=MAX_DAYS_PER_PAGE,
            "RESEARCH_BATCH_LIMIT_INVALID","페이지당 1~5개 검증일만 지원")
    cost=cost_contract(cost_pct)
    manifest=ResearchManifestStore(simulation_db).get(manifest_id)
    query=StrategyGovernanceQueryService(simulation_db,runtime_dir=runtime_dir)
    baseline=query.production_policy()
    pins=research_pins(manifest,baseline,{d.strategy_key:d.definition_hash for d in current_strategy_definitions()})
    code=_default_baseline_provider()
    require(code=={"scanner_baseline_id":pins[0].scanner_baseline_id,
                   "production_fingerprint":pins[0].production_fingerprint,
                   "production_policy_fingerprint":pins[0].production_policy_fingerprint},
            "RESEARCH_BASELINE_CHANGED","Scanner 기준선 불일치")
    end=date.fromisoformat(manifest["criteria"]["development_end"])
    require(end<datetime.now(KST).date(),"RESEARCH_SPLIT_NOT_READY","개발 종료일 확정 일봉 대기")
    with TemporaryDirectory(prefix=PREFIX) as folder:
        root=Path(folder)
        source=root/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db),source)
        # No outcome query after development end. Only the disposable copy
        # is modified; the source backup can include later committed WAL.
        _trim_snapshot(source,end.isoformat())
        source_hash=_input_hash(source,end.isoformat())
        source_file_hash=_file_hash(source)
        # Pin calendar cutoff to development end so pages produced on
        # different days have the same plan and never query holdout returns.
        plan=plan_walk_forward(manifest,source,current_baseline=baseline,today=end+timedelta(days=1))
        expected=development_schedule(manifest,plan)
        require(type(offset) is int and 0<=offset<len(expected),
                "RESEARCH_BATCH_RANGE_INVALID","페이지 시작 위치 오류")
        attempts=[]
        for day in expected[offset:offset+max_days]:
            try:
                require(query.production_policy()==baseline,"RESEARCH_BASELINE_CHANGED","운영 기준선 변경")
                signal=choose_development_signal(plan,day)
                with TemporaryDirectory(prefix=PREFIX,dir=root) as arm_dir:
                    arms=Path(arm_dir)
                    snap=arms/"market_snapshot.sqlite3"
                    shutil.copyfile(source,snap)
                    _trim_snapshot(snap,day)
                    identity=_input_hash(snap,day)
                    frozen=_file_hash(snap)
                    a=_run_arm(arms,"baseline",snap,pins[0],day,identity)
                    b=_run_arm(arms,"candidate",snap,pins[1],day,identity)
                    require(_file_hash(snap)==frozen,"RESEARCH_INPUT_CHANGED","입력 복사본 변경")
                    pair=compare_pair(manifest,signal,a,b,input_hash=identity,plan_hash=plan["plan_hash"])
                result=observe_pair(pair,source,cost)
                attempts.append({"signal_date":day,"status":"AVAILABLE","result":result})
            except ResearchError as exc:
                if exc.code in {"RESEARCH_BASELINE_CHANGED","RESEARCH_INPUT_CHANGED","RESEARCH_NETWORK_BLOCKED"}:
                    raise
                attempts.append({"signal_date":day,"status":"UNAVAILABLE","reason":exc.code})
            except (OSError,ValueError,RuntimeError) as exc:
                attempts.append({"signal_date":day,"status":"UNAVAILABLE","reason":type(exc).__name__})
        require(_file_hash(source)==source_file_hash and query.production_policy()==baseline,
                "RESEARCH_BASELINE_CHANGED","공통 복사본 또는 기준선 변경")
        return batch_report(manifest,plan,source_hash,cost,expected,offset,attempts)


def write_new_report(path,report):
    # Never overwrite a file, DB, policy, or earlier page. A failed write is
    # not a valid report; hash verification at merge rejects a truncated file.
    path=Path(path)
    require(path.suffix.lower()==".json","RESEARCH_OUTPUT_INVALID","새 JSON 파일 경로 필요")
    with path.open("x",encoding="utf-8",newline="\n") as f:
        json.dump(report,f,ensure_ascii=False,allow_nan=False,indent=2,sort_keys=True)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--simulation-db",type=Path,required=True)
    p.add_argument("--manifest-id",required=True)
    p.add_argument("--market-db",type=Path)
    p.add_argument("--runtime-dir",type=Path)
    p.add_argument("--round-trip-cost-pct",type=float)
    p.add_argument("--offset",type=int,default=0)
    p.add_argument("--max-days",type=int,default=1)
    p.add_argument("--merge",type=Path,nargs="+")
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    try:
        require(not args.output.exists(),"RESEARCH_OUTPUT_EXISTS","기존 보고서를 덮어쓰지 않습니다.")
        if args.merge:
            manifest=ResearchManifestStore(args.simulation_db).get(args.manifest_id)
            pages=[json.loads(p.read_text(encoding="utf-8")) for p in args.merge]
            result=merge_pages(manifest,pages[0]["development_plan"],pages)
        else:
            require(args.market_db is not None and args.runtime_dir is not None and args.round_trip_cost_pct is not None,
                    "RESEARCH_ARGUMENT_REQUIRED","Market DB·정책 경로·비용 가정 필요")
            result=run_batch(args.simulation_db,args.market_db,args.runtime_dir,args.manifest_id,
                             cost_pct=args.round_trip_cost_pct,offset=args.offset,max_days=args.max_days)
        write_new_report(args.output,result)
        print(json.dumps({"status":result["status"],"report_hash":result["report_hash"],
                          "available_signal_days":result["available_signal_days"],
                          "next_offset":result["next_offset"],"decision":result["decision"]},ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status":"INSUFFICIENT_EVIDENCE","code":getattr(exc,"code",type(exc).__name__),
                          "production_change_allowed":False,"learning_eligible":False},ensure_ascii=False))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
