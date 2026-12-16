"""Explicit read-only portfolio research over already frozen Shadow decisions."""
import argparse
from contextlib import closing
from datetime import date, datetime
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from app.backtest.scanner import StockScannerService
from app.jev.prospective_incremental_s22 import _db
from app.simulation.research_manifest import KST, ResearchManifestStore, require
from app.simulation.research_pair import research_pins
from app.simulation.research_shadow import ShadowJournal
from app.simulation.research_shadow_observation import shadow_report
from app.simulation.research_shadow_portfolio import evaluate_shadow_portfolio
from app.simulation.research_trade import FrozenExitRegistry, read_exit_mapping
from app.simulation.strategy_change import _default_baseline_provider
from app.simulation.strategy_governance import current_strategy_definitions
from app.simulation.strategy_governance_query import StrategyGovernanceQueryService
from tools.data.p0_02_offline_scanner_replay import (
    OfflineKrx, prohibit_external_connections, snapshot_sqlite_readonly,
)
from tools.data.research_pair_p4 import PREFIX, _file_hash, _input_hash, _trim_snapshot
from tools.data.research_trade_p4 import NoRegistry
from tools.data.research_batch_p4 import write_new_report


def run_shadow_portfolio(simulation_db, market_db, runtime_dir, exit_policy_dir,
                         journal_path, manifest_id, observation, capital):
    require(len({Path(p).resolve() for p in (simulation_db, market_db, journal_path)}) == 3,
            "SHADOW_STORE_INVALID", "별도 원본·Shadow 저장소 필요")
    manifest = ResearchManifestStore(simulation_db).get(manifest_id)
    journal = ShadowJournal(journal_path)
    records = journal.list(manifest_id)
    as_of = date.fromisoformat(observation["as_of"])
    require(as_of <= datetime.now(KST).date(), "SHADOW_OBSERVATION_DATE_INVALID", "미래 관측 금지")
    query = StrategyGovernanceQueryService(simulation_db, runtime_dir=runtime_dir)
    baseline = query.production_policy()
    pins = research_pins(manifest, baseline, {d.strategy_key: d.definition_hash for d in current_strategy_definitions()})
    require(_default_baseline_provider() == {"scanner_baseline_id": pins[0].scanner_baseline_id,
            "production_fingerprint": pins[0].production_fingerprint,
            "production_policy_fingerprint": pins[0].production_policy_fingerprint},
            "RESEARCH_BASELINE_CHANGED", "Scanner 기준선 불일치")
    reference = read_exit_mapping(exit_policy_dir)
    registry = FrozenExitRegistry(reference["mapping"])
    with TemporaryDirectory(prefix=PREFIX) as folder:
        snapshot = Path(folder) / "market_snapshot.sqlite3"
        snapshot_sqlite_readonly(Path(market_db), snapshot)
        _trim_snapshot(snapshot, as_of.isoformat())
        before = _file_hash(snapshot)
        rebuilt = shadow_report(manifest, records, snapshot, as_of, observation["cost"]["round_trip_cost_pct"])
        require(rebuilt == observation, "SHADOW_PORTFOLIO_SOURCE_INVALID", "저장 관측 또는 시세 판본 불일치")
        providers = []
        def scanner_factory(signal):
            provider = OfflineKrx(signal)
            providers.append(provider)
            scanner = StockScannerService(provider, market_store=object(), selection_registry=NoRegistry())
            scanner.multi.production_exit.registry = registry
            return scanner
        with closing(_db(snapshot)) as conn, prohibit_external_connections() as blocked:
            result = evaluate_shadow_portfolio(manifest, records, rebuilt, conn, capital=capital,
                pins=pins, registry=registry, mapping_hash=reference["mapping_hash"],
                scanner_factory=scanner_factory,
                input_hash_reader=lambda day: _input_hash(snapshot, day, allow_later_rows=True))
            require(not blocked and all(p.attempts == 0 for p in providers),
                    "RESEARCH_NETWORK_BLOCKED", "외부 조회 시도")
        require(_file_hash(snapshot) == before and query.production_policy() == baseline
                and read_exit_mapping(exit_policy_dir) == reference
                and journal.list(manifest_id) == records
                and ResearchManifestStore(simulation_db).get(manifest_id) == manifest,
                "RESEARCH_INPUT_CHANGED", "원본 또는 정책 판본 변경")
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("simulation-db", "market-db", "runtime-dir", "exit-policy-dir", "journal", "observation", "output"):
        p.add_argument("--" + key, type=Path, required=True)
    p.add_argument("--manifest-id", required=True)
    p.add_argument("--capital", type=float, required=True)
    args = p.parse_args()
    try:
        require(not args.output.exists(), "RESEARCH_OUTPUT_EXISTS", "기존 보고서 덮어쓰기 금지")
        observation = json.loads(args.observation.read_text(encoding="utf-8"))
        result = run_shadow_portfolio(args.simulation_db, args.market_db, args.runtime_dir,
            args.exit_policy_dir, args.journal, args.manifest_id, observation, args.capital)
        write_new_report(args.output, result)
        print(json.dumps({k: result[k] for k in ("status", "report_hash", "mature_signal_dates",
            "missing_mature_capture_dates", "hypothetical_net_delta_pp", "hypothetical_drawdown_delta_pp",
            "decision", "production_change_allowed")}, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "INSUFFICIENT_EVIDENCE", "code": getattr(exc, "code", type(exc).__name__),
                          "production_change_allowed": False}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
