"""Explicit P1 additive comparison-ledger migration (no network/backfill)."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from app.prospective.decision_ledger import BASE_TABLES, META, SCHEMA_VERSION, TABLES, migrate_decision_ledger
from tools.data.common import simulation_db_path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--simulation-db", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(migrate_decision_ledger(args.simulation_db), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
