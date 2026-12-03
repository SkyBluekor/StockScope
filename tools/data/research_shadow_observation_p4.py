"""Read-only CLI for outcomes of already saved P4 Shadow decisions."""
import argparse
from datetime import date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from app.simulation.research_manifest import require
from app.simulation.research_shadow import ShadowJournal
from app.simulation.research_shadow_observation import observe_shadow


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--journal", required=True, type=Path)
    p.add_argument("--market-db", required=True, type=Path)
    p.add_argument("--manifest-id", required=True)
    p.add_argument("--as-of", required=True, type=date.fromisoformat)
    p.add_argument("--cost-pct", required=True, type=float)
    args = p.parse_args()
    try:
        require(args.journal.resolve() != args.market_db.resolve(),
                "SHADOW_STORE_INVALID", "별도 Shadow 저장소 필요")
        records = ShadowJournal(args.journal).list(args.manifest_id)
        eligible = [r for r in records if date.fromisoformat(r["recorded_kst_date"]) <= args.as_of]
        results = [observe_shadow(r, args.market_db, args.as_of, args.cost_pct) for r in eligible]
        result = {"status": "FORWARD_OUTCOME_REFERENCE_ONLY" if results else "NO_ELIGIBLE_DECISIONS",
                  "as_of": args.as_of.isoformat(), "manifest_id": args.manifest_id,
                  "count": len(results), "excluded_future_decisions": len(records)-len(eligible),
                  "observations": results, "independent_shadow_verified": False,
                  "production_change_allowed": False}
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "INSUFFICIENT_EVIDENCE",
                          "code": getattr(exc, "code", type(exc).__name__),
                          "production_change_allowed": False}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
