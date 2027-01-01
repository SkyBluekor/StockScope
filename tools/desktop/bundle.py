"""Windows CI only. Ship tracked app files, the built SPA and an isolated Python."""
from pathlib import Path
import shutil
import json
from .server import manifest
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
stage = root / ".venv" / "package"
if stage.exists():
    shutil.rmtree(stage)
stage.mkdir()
py = stage / "runtime"
base = Path(sys.base_prefix)
skip = shutil.ignore_patterns("__pycache__", "test", "tests", "site-packages", "idlelib", "ensurepip", "*.pyc")
for name in ("Lib", "DLLs", "tcl"):
    shutil.copytree(base / name, py / name, ignore=skip)
for path in [base / "python.exe", base / "LICENSE.txt", *base.glob("*.dll")]:
    shutil.copy2(path, py)
shutil.copytree(Path(sys.prefix) / "Lib/site-packages", py / "Lib/site-packages",
                ignore=shutil.ignore_patterns("__editable__*", "*.pth", "*.pyc", "__pycache__", "pip", "pytest", "_pytest"))
paths = subprocess.check_output(["git", "ls-files", "-z", "backend/app", "tools", "backend/pyproject.toml"],
                                cwd=root).decode().split("\0")
for name in paths:
    if not name or Path(name).suffix not in {".py", ".toml", ".json", ".sql", ".csv", ".txt"}:
        continue
    dest = stage / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / name, dest)
shutil.copytree(root / "frontend/dist", stage / "frontend/dist")
dist = stage / "frontend/dist"
(dist / "build-manifest.json").write_text(json.dumps(manifest(dist)), encoding="utf-8")
for name in ("StockScope.exe", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
             "WebView2Loader.dll"):
    shutil.copy2(root / name, stage)
assert not list(stage.rglob(".env")) and not list(stage.rglob("*.db"))
