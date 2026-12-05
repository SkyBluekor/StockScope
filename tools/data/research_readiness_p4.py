"""Explicit read-only readiness assessment over registered P4 research artifacts."""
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
from app.simulation.research_readiness import assess_readiness
from tools.data.research_batch_p4 import write_new_report


def run_readiness(simulation_db, manifest_id, as_of, observation=None, portfolio=None):
    manifest = ResearchManifestStore(simulation_db).get(manifest_id)
    return assess_readiness(manifest, as_of=as_of, observation=observation, portfolio=portfolio)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--simulation-db", required=True, type=Path)
    p.add_argument("--manifest-id", required=True)
    p.add_argument("--as-of", required=True, type=date.fromisoformat)
    p.add_argument("--observation", type=Path)
    p.add_argument("--portfolio", type=Path)
    p.add_argument("--output", required=True, type=Path)
    args = p.parse_args()
    try:
        require(not args.output.exists(), "RESEARCH_OUTPUT_EXISTS", "기존 보고서 덮어쓰기 금지")
        observation = json.loads(args.observation.read_text(encoding="utf-8")) if args.observation else None
        portfolio = json.loads(args.portfolio.read_text(encoding="utf-8")) if args.portfolio else None
        result = run_readiness(args.simulation_db, args.manifest_id, args.as_of, observation, portfolio)
        write_new_report(args.output, result)
        print(json.dumps({k: result[k] for k in ("status", "report_hash", "reference_checks",
            "reference_screen", "decision", "decision_blockers", "production_change_allowed")},
            ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "INSUFFICIENT_EVIDENCE",
                          "code": getattr(exc, "code", type(exc).__name__),
                          "production_change_allowed": False, "learning_eligible": False}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
