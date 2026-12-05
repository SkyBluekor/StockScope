"""Run one preregistered development signal through two real Scanner pins.

CLI only. Original DB opened read-only. No live capture or policy publication.
Two isolated child processes own their own market DB and cache. The report is
a descriptive stdout artifact; not a frozen evaluation or approval.
"""
from __future__ import annotations
import argparse
import asyncio
from contextlib import closing
from datetime import date, timedelta, datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0,str(folder))

from app.simulation.research_manifest import ResearchManifestStore, ResearchError, KST, require
from app.simulation.research_walk_forward import plan_walk_forward
from app.simulation.research_pair import research_pins, choose_development_signal, project_result, compare_pair
from app.simulation.selection_policy_pin import serialize_selection_policy_pin, restore_selection_policy_pin
from tools.data.p0_02_offline_scanner_replay import (
    OfflineKrx, prohibit_external_connections, snapshot_sqlite_readonly,
)

PREFIX="StockScope_P4_Pair_"
TABLES=("stock_daily","main_index_daily","day_status","data_integrity_verification")


def _file_hash(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):
            h.update(chunk)
    return h.hexdigest()


def _trim_snapshot(path,day):
    # Only a parent-owned disposable snapshot is passed here.
    with closing(sqlite3.connect(path)) as c, c:
        names={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require(set(TABLES[:3])<=names,"RESEARCH_SOURCE_SCHEMA_INVALID","시세 테이블 누락")
        for table in TABLES:
            if table in names:
                c.execute(f"DELETE FROM {table} WHERE bas_dd>?",(day.replace("-",""),))
    with closing(sqlite3.connect(path)) as c:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        c.execute("PRAGMA journal_mode=DELETE")
        c.execute("VACUUM")


def _input_hash(path,day,*,allow_later_rows=False):
    # Full raw row content, all dates through the selected signal, not just
    # the Scanner's compact current-day fingerprint.
    h=hashlib.sha256()
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)) as c:
        for table,order in (("stock_daily","market,bas_dd,stock_code,row_json"),
                            ("main_index_daily","market,bas_dd,row_json"),
                            ("day_status","market,bas_dd,kind,status")):
            h.update(table.encode())
            if not allow_later_rows:
                require(not c.execute(f"SELECT 1 FROM {table} WHERE bas_dd>? LIMIT 1",(day.replace("-",""),)).fetchone(),
                        "RESEARCH_FUTURE_ROWS_PRESENT","미래 입력 행 존재")
            # Identical hash to a physically trimmed copy, without rewriting
            # the read-only portfolio outcome snapshot for each signal.
            rows = (c.execute(f"SELECT * FROM {table} WHERE bas_dd<=? OR bas_dd IS NULL ORDER BY {order}",
                              (day.replace("-",""),)) if allow_later_rows else
                    c.execute(f"SELECT * FROM {table} ORDER BY {order}"))
            for row in rows:
                h.update(json.dumps(row,ensure_ascii=False,separators=(",",":")).encode()+b"\n")
    return h.hexdigest()


def worker(workdir):
    workdir=Path(workdir).resolve()
    require(workdir.name in {"baseline","candidate"} and workdir.parent.name.startswith(PREFIX),
            "RESEARCH_UNSAFE_WORKER_PATH","격리 작업 폴더 필요")
    path=workdir/"market_snapshot.sqlite3"
    require(path.is_file() and not path.is_symlink() and path.resolve().parent==workdir,
            "RESEARCH_UNSAFE_WORKER_PATH","격리 복사본 필요")
    cfg=json.loads((workdir/"request.json").read_text(encoding="utf-8"))
    day=cfg["day"]
    pin=restore_selection_policy_pin(cfg["pin"])
    require(date.fromisoformat(day)<datetime.now(KST).date(),"RESEARCH_FUTURE_DAY","확정 일봉 날짜 필요")
    require(_input_hash(path,day)==cfg["input_hash"],"RESEARCH_INPUT_MISMATCH","격리 입력 지문 불일치")
    from app.backtest.market_store import HistoricalMarketStore
    from app.backtest.scanner import StockScannerService
    from app.backtest import scanner as scanner_module
    from app.simulation.strategy_change import _default_baseline_provider
    require(_default_baseline_provider()=={"scanner_baseline_id":pin.scanner_baseline_id,
        "production_fingerprint":pin.production_fingerprint,
        "production_policy_fingerprint":pin.production_policy_fingerprint},
        "RESEARCH_BASELINE_CHANGED","실행 코드 기준선 불일치")
    class NoRegistry:
        def pin_active_selection_policy(self):
            raise RuntimeError("RESEARCH_EXPLICIT_PIN_REQUIRED")
    store=HistoricalMarketStore(path)
    provider=OfflineKrx(date.fromisoformat(day))
    service=StockScannerService(provider,market_store=store,selection_registry=NoRegistry())
    for market in ("KOSPI","KOSDAQ"):
        plan=service._history_plan(market=market,start=date.fromisoformat(day)-timedelta(
            days=StockScannerService.FAST_HISTORY_CALENDAR_DAYS),end=date.fromisoformat(day))
        require(not plan["work"],"RESEARCH_LOOKBACK_INCOMPLETE","기존 로컬 일봉 이력 부족")
    # Historical explanatory evidence also resolves exit policies. Never
    # bootstrap a production mapping while running an isolated research job.
    from app.simulation.research_trade import FrozenExitRegistry, read_exit_mapping
    from app.backtest.production_exit_policy import ProductionExitPolicyRegistry
    exit_reference=read_exit_mapping(ProductionExitPolicyRegistry().runtime_dir)
    frozen_exit=FrozenExitRegistry(exit_reference["mapping"])
    service.multi.production_exit.registry=frozen_exit
    old_token=scanner_module.production_policy_cache_token
    scanner_module.production_policy_cache_token=frozen_exit.cache_token
    old_cache=StockScannerService.CACHE_ROOT
    old_audit=scanner_module.write_scanner_reproducibility_audit
    StockScannerService.CACHE_ROOT=workdir/"cache"
    scanner_module.write_scanner_reproducibility_audit=lambda **kw:{"written":False,"skipped":"ISOLATED_RESEARCH"}
    try:
        with prohibit_external_connections() as blocked:
            result=asyncio.run(service.run(market_scope="ALL",as_of_date=day,
                candidate_limit=5,force_refresh=True,allow_large_sync=False,selection_policy_pin=pin))
        require(not blocked and provider.attempts==0,"RESEARCH_NETWORK_BLOCKED","외부 조회 시도")
        require(_input_hash(path,day)==cfg["input_hash"],"RESEARCH_INPUT_CHANGED","실행 중 원천 입력 변경")
        return {**project_result(result,pin,day),"exit_mapping_hash":exit_reference["mapping_hash"]}
    finally:
        StockScannerService.CACHE_ROOT=old_cache
        scanner_module.write_scanner_reproducibility_audit=old_audit
        scanner_module.production_policy_cache_token=old_token


def _run_arm(root,name,snapshot,pin,day,input_hash):
    arm=root/name
    arm.mkdir()
    shutil.copyfile(snapshot,arm/"market_snapshot.sqlite3")
    (arm/"request.json").write_text(json.dumps({"day":day,"pin":serialize_selection_policy_pin(pin),
                                               "input_hash":input_hash}),encoding="utf-8")
    env=dict(os.environ)
    env["PYTHONIOENCODING"]="utf-8"
    completed=subprocess.run([sys.executable,str(Path(__file__).resolve()),"--_worker",str(arm)],
                             capture_output=True,text=True,encoding="utf-8",errors="replace",timeout=600,env=env)
    try:
        payload=json.loads(completed.stdout)
    except (ValueError,TypeError) as exc:
        raise ResearchError("RESEARCH_WORKER_INVALID","격리 실행 응답 오류") from exc
    require(completed.returncode==0 and payload.get("status")=="OK",
            payload.get("code","RESEARCH_WORKER_FAILED"),"격리 실행 보류: "+str(payload.get("code","UNKNOWN")))
    return payload["result"]


def run_pair(simulation_db,market_db,runtime_dir,manifest_id,day):
    from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
    from app.simulation.strategy_governance import current_strategy_definitions
    from app.simulation.strategy_change import _default_baseline_provider
    manifest=ResearchManifestStore(simulation_db).get(manifest_id)
    query=StrategyGovernanceQueryService(simulation_db,runtime_dir=runtime_dir)
    baseline=query.production_policy()
    code=_default_baseline_provider()
    require(code=={"scanner_baseline_id":baseline["scanner_baseline"]["baseline_id"],
                   "production_fingerprint":baseline["scanner_baseline"]["production_fingerprint"],
                   "production_policy_fingerprint":baseline["scanner_baseline"]["production_policy_fingerprint"]},
            "RESEARCH_BASELINE_CHANGED","Scanner 코드 기준선 불일치")
    pins=research_pins(manifest,baseline,{r.strategy_key:r.definition_hash for r in current_strategy_definitions()})
    with TemporaryDirectory(prefix=PREFIX) as folder:
        root=Path(folder)
        snapshot=root/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db),snapshot)
        plan=plan_walk_forward(manifest,snapshot,current_baseline=baseline)
        signal=choose_development_signal(plan,day)
        _trim_snapshot(snapshot,day)
        identity=_input_hash(snapshot,day)
        file_hash=_file_hash(snapshot)
        a=_run_arm(root,"baseline",snapshot,pins[0],day,identity)
        b=_run_arm(root,"candidate",snapshot,pins[1],day,identity)
        require(_file_hash(snapshot)==file_hash and query.production_policy()==baseline,
                "RESEARCH_BASELINE_CHANGED","공통 복사본 또는 운영 기준선 변경")
        return compare_pair(manifest,signal,a,b,input_hash=identity,plan_hash=plan["plan_hash"])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--simulation-db",type=Path)
    parser.add_argument("--market-db",type=Path)
    parser.add_argument("--runtime-dir",type=Path)
    parser.add_argument("--manifest-id")
    parser.add_argument("--signal-date")
    parser.add_argument("--_worker",type=Path,help=argparse.SUPPRESS)
    args=parser.parse_args()
    try:
        if args._worker:
            result={"status":"OK","result":worker(args._worker)}
        else:
            require(all((args.simulation_db,args.market_db,args.runtime_dir,args.manifest_id,args.signal_date)),
                    "RESEARCH_ARGUMENT_REQUIRED","기존 DB·정책 경로·연구 ID·신호일 필요")
            result=run_pair(args.simulation_db,args.market_db,args.runtime_dir,args.manifest_id,args.signal_date)
        print(json.dumps(result,ensure_ascii=False,allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status":"INSUFFICIENT_EVIDENCE","code":getattr(exc,"code",type(exc).__name__),
                          "production_change_allowed":False,"learning_eligible":False},ensure_ascii=False))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
