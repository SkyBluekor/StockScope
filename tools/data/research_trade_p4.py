"""Reopen an immutable development batch and calculate hypothetical baskets.

Explicit CLI only. Current local vintage, not approved production evidence.
No holdout, external requests or writes to original databases/mappings.
"""
from __future__ import annotations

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

from app.backtest.scanner import StockScannerService
from app.jev.prospective_incremental_s22 import _db
from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchManifestStore,KST,require
from app.simulation.research_pair import research_pins,choose_development_signal
from app.simulation.research_performance import batch_report,VERSION as BATCH_VERSION,ARMS
from app.simulation.research_trade import (
    VERSION,FrozenExitRegistry,read_exit_mapping,simulate_candidate,basket,summarize_baskets,
)
from app.simulation.strategy_governance import current_strategy_definitions
from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
from app.simulation.strategy_change import _default_baseline_provider
from tools.data.research_pair_p4 import PREFIX,_trim_snapshot,_input_hash,_file_hash
from tools.data.p0_02_offline_scanner_replay import OfflineKrx,prohibit_external_connections,snapshot_sqlite_readonly
from tools.data.research_batch_p4 import write_new_report


class NoRegistry:
    def pin_active_selection_policy(self):
        raise RuntimeError("RESEARCH_EXPLICIT_PIN_REQUIRED")


def validate_batch(manifest,batch):
    require(batch.get("version")==BATCH_VERSION and batch.get("report_hash")==digest_json({k:v for k,v in batch.items() if k!="report_hash"}),
            "RESEARCH_BATCH_EVIDENCE_INVALID","저장 보고서 지문 불일치")
    plan=batch["development_plan"]
    rebuilt=batch_report(manifest,plan,batch["development_source_hash"],batch["cost"],
                        batch["expected_signal_dates"],batch["offset"],batch["attempts"])
    require(rebuilt==batch,"RESEARCH_BATCH_EVIDENCE_INVALID","저장 보고서 분모/근거 불일치")
    return plan


def run_trade(simulation_db,market_db,runtime_dir,exit_policy_dir,manifest_id,batch,capital):
    manifest=ResearchManifestStore(simulation_db).get(manifest_id)
    plan=validate_batch(manifest,batch)
    cost=batch["cost"]["round_trip_cost_pct"]
    basket([],capital,cost)  # validate even an empty batch
    query=StrategyGovernanceQueryService(simulation_db,runtime_dir=runtime_dir)
    baseline=query.production_policy()
    pins=research_pins(manifest,baseline,{d.strategy_key:d.definition_hash for d in current_strategy_definitions()})
    code=_default_baseline_provider()
    require(code=={"scanner_baseline_id":pins[0].scanner_baseline_id,
        "production_fingerprint":pins[0].production_fingerprint,"production_policy_fingerprint":pins[0].production_policy_fingerprint},
        "RESEARCH_BASELINE_CHANGED","Scanner 기준선 불일치")
    end=date.fromisoformat(manifest["criteria"]["development_end"])
    require(end<datetime.now(KST).date(),"RESEARCH_SPLIT_NOT_READY","개발 종료일 확정 일봉 필요")
    reference=read_exit_mapping(exit_policy_dir)
    registry=FrozenExitRegistry(reference["mapping"])
    days=[]
    with TemporaryDirectory(prefix=PREFIX) as folder:
        snapshot=Path(folder)/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db),snapshot)
        _trim_snapshot(snapshot,end.isoformat())
        require(_input_hash(snapshot,end.isoformat())==batch["development_source_hash"],
                "RESEARCH_INPUT_CHANGED","저장된 개발 원천 판본과 다릅니다.")
        before=_file_hash(snapshot)
        # The private quick-candidate and signal functions need no live store.
        # A truthy inert object prevents creating a default production DB.
        with closing(_db(snapshot)) as conn, prohibit_external_connections() as blocked:
            for attempt in batch["attempts"]:
                day=attempt["signal_date"]
                if attempt["status"]!="AVAILABLE":
                    days.append({"signal_date":day,"status":"UNAVAILABLE","reason":attempt.get("reason")})
                    continue
                pair=attempt["result"]["pair"]
                signal=choose_development_signal(plan,day)
                require(pair["signal"]==signal and pair["report_hash"]==digest_json({k:v for k,v in pair.items() if k!="report_hash"}),
                        "RESEARCH_PAIR_INVALID","고정 판단 지문 또는 구간 불일치")
                start=date.fromisoformat(day);endpoint=date.fromisoformat(signal["last_label_date"])
                require(start<endpoint<=end,"RESEARCH_LABEL_BOUNDARY_INVALID","개발 라벨 경계 불일치")
                provider=OfflineKrx(start)
                scanner=StockScannerService(provider,market_store=object(),selection_registry=NoRegistry())
                scanner.multi.production_exit.registry=registry
                arms={}
                for arm,pin in zip(ARMS,pins):
                    data=pair[arm]
                    require(data["policy"]==pin.metadata(),"RESEARCH_PIN_MISMATCH","고정 전략 pin 불일치")
                    if data.get("exit_mapping_hash") is not None:
                        require(data["exit_mapping_hash"]==reference["mapping_hash"],
                                "RESEARCH_EXIT_MAPPING_CHANGED","고정 종료 정책 판본 불일치")
                    candidates=data["candidates"]
                    ids=[(c["market"],c["ticker"]) for c in candidates]
                    require(len(ids)==len(set(ids)) and all(c["market"] in {"KOSPI","KOSDAQ"} and
                            c["strategy"] in pin.operating_strategy_keys for c in candidates),
                            "RESEARCH_RESULT_IDENTITY_INVALID","후보 식별 또는 전략 범위 오류")
                    rows=[]
                    for c in candidates:
                        result=simulate_candidate(conn,scanner,pin,c,start,endpoint,cost,registry)
                        rows.append({"market":c["market"],"ticker":c["ticker"],"strategy":c["strategy"],
                                     "rank":c["rank"],**result})
                    arms[arm]=basket(rows,capital,cost)
                require(provider.attempts==0 and not blocked,"RESEARCH_NETWORK_BLOCKED","외부 조회 시도")
                days.append({"signal_date":day,"status":"AVAILABLE","pair_hash":pair["report_hash"],"arms":arms})
        require(_file_hash(snapshot)==before and query.production_policy()==baseline and
                read_exit_mapping(exit_policy_dir)==reference,
                "RESEARCH_INPUT_CHANGED","원천 또는 정책 판본 변경")
    body={"version":VERSION,"status":"DEVELOPMENT_HYPOTHETICAL_BASKETS_ONLY","manifest_id":manifest_id,
          "manifest_hash":manifest["manifest_hash"],"source_batch_hash":batch["report_hash"],
          "development_source_hash":batch["development_source_hash"],"exit_policy_reference":reference,
          "capital_per_signal_day":capital,"round_trip_cost_pct_assumption":cost,
          "expected_signal_day_count":batch["expected_signal_day_count"],"complete_schedule":batch["complete_schedule"],
          "days":days,"summary":summarize_baskets(days),
          "decision":"INSUFFICIENT_VERIFIED_EVIDENCE","production_change_allowed":False,"learning_eligible":False,
          "holdout_accessed":False,"limitations":["CURRENT_LOCAL_VINTAGE","SIMULATED_DAILY_OHLC",
            "FIXED_15_SLOT_DAILY_CAPITAL_NO_REINVESTMENT","NOT_CONTINUOUS_PORTFOLIO",
            "COST_AND_FILLS_UNVERIFIED","EXTENDED_EXIT_HORIZON_UNSUPPORTED","Q7_UNAPPROVED"]}
    return {**body,"report_hash":digest_json(body)}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for key in ("simulation-db","market-db","runtime-dir","exit-policy-dir","batch","output"):
        p.add_argument("--"+key,type=Path,required=True)
    p.add_argument("--manifest-id",required=True)
    p.add_argument("--capital",type=float,required=True)
    args=p.parse_args()
    try:
        require(not args.output.exists(),"RESEARCH_OUTPUT_EXISTS","기존 보고서 덮어쓰기 금지")
        batch=json.loads(args.batch.read_text(encoding="utf-8"))
        report=run_trade(args.simulation_db,args.market_db,args.runtime_dir,args.exit_policy_dir,args.manifest_id,batch,args.capital)
        write_new_report(args.output,report)
        print(json.dumps({"status":report["status"],"report_hash":report["report_hash"],"summary":report["summary"]},ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status":"INSUFFICIENT_EVIDENCE","code":getattr(exc,"code",type(exc).__name__),
                          "production_change_allowed":False,"learning_eligible":False},ensure_ascii=False))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
