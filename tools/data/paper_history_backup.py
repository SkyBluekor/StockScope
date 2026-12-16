"""Explicit, non-overwriting backup/restore for the standalone paper archive."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[2]
for folder in (ROOT,ROOT/"backend"):
    if str(folder) not in sys.path:sys.path.insert(0,str(folder))

from app.prospective.paper_history import PaperHistory, history_path, MAX_RECORDS, verify_checkpoint_chain


def verify(path):
    store=PaperHistory(path)
    with closing(store._read()) as conn:
        if conn.execute("PRAGMA integrity_check").fetchone()[0]!="ok":
            raise ValueError("archive integrity check failed")
        ids=[r[0] for r in conn.execute("SELECT id FROM paper_history ORDER BY sequence LIMIT ?",(MAX_RECORDS+1,))]
        verify_checkpoint_chain(conn)
    if len(ids)>MAX_RECORDS or any(store.get(i)["status"]!="READY" for i in ids):
        raise ValueError("archive payload verification failed")
    return len(ids)


def copy_verified(source,destination):
    source,destination=Path(source).resolve(),Path(destination).absolute()
    if not source.is_file() or destination.exists() or destination.is_symlink() or source==destination.resolve():
        raise ValueError("source missing or destination already exists")
    # Use SQLite backup (including committed WAL) instead of copying a live DB file.
    with TemporaryDirectory(dir=destination.parent,prefix=".paper-history-") as folder:
        temp=Path(folder)/"snapshot.sqlite3"
        with closing(sqlite3.connect(source.as_uri()+"?mode=ro",uri=True)) as src, closing(sqlite3.connect(temp)) as dst:
            src.backup(dst)
        count=verify(temp)
        # Exclusive creation, no overwrite. Publish only complete verified bytes.
        # On write error remove only the newly created destination.
        fd=os.open(destination,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        try:
            with os.fdopen(fd,"wb") as out, temp.open("rb") as inp:
                import shutil
                shutil.copyfileobj(inp,out)
                out.flush();os.fsync(out.fileno())
            if verify(destination)!=count:raise ValueError("destination verification failed")
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
    return count


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action",choices=("backup","restore"))
    parser.add_argument("--simulation-db",type=Path,required=True)
    parser.add_argument("--market-db",type=Path,required=True)
    parser.add_argument("--file",type=Path,required=True,help="backup destination or restore source")
    args=parser.parse_args()
    try:
        archive=history_path(args.simulation_db,args.market_db)
        source,target=(archive,args.file) if args.action=="backup" else (args.file,archive)
        if target.resolve() in {args.simulation_db.resolve(),args.market_db.resolve()}:
            raise ValueError("source DB overwrite prohibited")
        count=copy_verified(source,target)
        print(f"VERIFIED {count} paper archive records: {target}")
        return 0
    except (OSError,ValueError,sqlite3.Error) as exc:
        print(f"NOT_COMPLETED: {exc}",file=sys.stderr)
        return 2


if __name__=="__main__":
    raise SystemExit(main())
