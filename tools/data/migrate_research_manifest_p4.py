"""Explicit additive master P4 research manifest migration."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0,str(folder))
from app.simulation.research_manifest import migrate_research_store

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--simulation-db",type=Path,required=True)
    args=parser.parse_args()
    print(json.dumps(migrate_research_store(args.simulation_db),ensure_ascii=False))
    return 0

if __name__=="__main__":
    raise SystemExit(main())
