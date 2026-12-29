"""One-time import from a stopped checkout into a fresh installation only."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import tempfile
from .settings import contents, parse, FIELDS, assignment


def import_checkout(old: Path, root: Path):
    dest = root / "backend/runtime"
    env = root / ".env"
    if dest.exists() or env.exists() or old.resolve() == root.resolve():
        raise ValueError("not empty")
    source = old / "backend/runtime"
    if not source.is_dir() or not (old / "backend/app/main.py").is_file():
        raise ValueError("wrong checkout")
    settings = {}
    for item in parse(contents(old / ".env")):
        if item.key in FIELDS and item.value:
            if item.key in settings or any(c in item.value for c in ("\n", "\r", "\0")):
                raise ValueError("ambiguous settings")
            settings[item.key] = item.value
    with tempfile.TemporaryDirectory(dir=root) as folder:
        staging = Path(folder)
        data = staging / "runtime"
        data.mkdir()
        for path in source.rglob("*"):
            if path.suffix.lower() not in (".db", ".sqlite3", ".sqlite") or not path.is_file():
                continue
            if not path.resolve().is_relative_to(source.resolve()):
                raise ValueError("external database")
            out = data / path.relative_to(source)
            out.parent.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True)) as db, \
                    closing(sqlite3.connect(out)) as copy:
                db.backup(copy)
                if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise ValueError("integrity")
        if not (data / "holdings/holdings.db").is_file():
            raise ValueError("missing holdings")
        raw = "".join(assignment(k, v)+"\n" for k,v in settings.items()).encode()
        if {b.key:b.value for b in parse(raw)} != settings:
            raise ValueError("settings")
        (staging / ".env").write_bytes(raw)
        if dest.exists() or env.exists():
            raise ValueError("changed")
        data.rename(dest)
        try:
            os.link(staging / ".env", env)
        except OSError:
            dest.rename(data)
            raise
