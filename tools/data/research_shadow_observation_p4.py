"""Read-only, manifest-bound outcome report for frozen P4 Shadow decisions."""
import argparse
from datetime import date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from app.simulation.research_manifest import ResearchManifestStore, require
from app.simulation.research_shadow import ShadowJournal
from app.simulation.research_shadow_observation import shadow_report
from tools.data.research_batch_p4 import write_new_report


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--journal", required=True, type=Path)
    p.add_argument("--market-db", required=True, type=Path)
    p.add_argument("--simulation-db", required=True, type=Path)
    p.add_argument("--manifest-id", required=True)
    p.add_argument("--as-of", required=True, type=date.fromisoformat)
    p.add_argument("--cost-pct", required=True, type=float)
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    try:
        require(len({p.resolve() for p in (args.journal, args.market_db, args.simulation_db)}) == 3,
                "SHADOW_STORE_INVALID", "별도 원본·Shadow 저장소 필요")
        require(not args.output.exists(), "RESEARCH_OUTPUT_EXISTS", "기존 보고서 덮어쓰기 금지")
        manifest = ResearchManifestStore(args.simulation_db).get(args.manifest_id)
        records = ShadowJournal(args.journal).list(args.manifest_id)
        result = shadow_report(manifest, records, args.market_db, args.as_of, args.cost_pct)
        write_new_report(args.output, result)
        print(json.dumps({k: result[k] for k in (
            "status", "report_hash", "recorded_signal_days", "coverage",
            "missing_capture_dates", "decision", "production_change_allowed")},
            ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "INSUFFICIENT_EVIDENCE",
                          "code": getattr(exc, "code", type(exc).__name__),
                          "production_change_allowed": False, "learning_eligible": False}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
