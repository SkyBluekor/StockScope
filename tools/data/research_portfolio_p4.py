"""Explicitly reopen complete development batch and simulated-trade JSON."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0,str(folder))

from app.jev.prospective_incremental_s22 import _db
from app.simulation.research_manifest import ResearchManifestStore,require
from app.simulation.research_portfolio import evaluate_portfolio
from tools.data.research_pair_p4 import PREFIX,_trim_snapshot,_input_hash,_file_hash
from tools.data.p0_02_offline_scanner_replay import snapshot_sqlite_readonly
from tools.data.research_trade_p4 import validate_batch
from tools.data.research_batch_p4 import write_new_report


def run_portfolio(simulation_db,market_db,manifest_id,batch,trade):
    manifest=ResearchManifestStore(simulation_db).get(manifest_id)
    validate_batch(manifest,batch)
    end=manifest["criteria"]["development_end"]
    with TemporaryDirectory(prefix=PREFIX) as folder:
        snapshot=Path(folder)/"market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db),snapshot)
        _trim_snapshot(snapshot,end)
        require(_input_hash(snapshot,end)==batch["development_source_hash"],
                "RESEARCH_INPUT_CHANGED","개발 원천 판본 불일치")
        before=_file_hash(snapshot)
        with closing(_db(snapshot)) as conn:
            result=evaluate_portfolio(manifest,batch,trade,conn)
        require(_file_hash(snapshot)==before,"RESEARCH_INPUT_CHANGED","개발 원천 변경")
        return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for key in ("simulation-db","market-db","batch","trade","output"):
        p.add_argument("--"+key,type=Path,required=True)
    p.add_argument("--manifest-id",required=True)
    args=p.parse_args()
    try:
        require(not args.output.exists(),"RESEARCH_OUTPUT_EXISTS","기존 보고서 덮어쓰기 금지")
        batch=json.loads(args.batch.read_text(encoding="utf-8"))
        trade=json.loads(args.trade.read_text(encoding="utf-8"))
        result=run_portfolio(args.simulation_db,args.market_db,args.manifest_id,batch,trade)
        write_new_report(args.output,result)
        print(json.dumps({k:result[k] for k in ("status","report_hash","hypothetical_net_delta_pp","hypothetical_drawdown_delta_pp","decision")},ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status":"INSUFFICIENT_EVIDENCE","code":getattr(exc,"code",type(exc).__name__),
                          "production_change_allowed":False},ensure_ascii=False))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
