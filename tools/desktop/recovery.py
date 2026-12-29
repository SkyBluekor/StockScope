"""Local installer transaction. Only installed program files are backed up or restored."""
import ctypes
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

# These are the exact bundle-owned paths. Never traverse backend/runtime, .env,
# WebView profiles, user settings or uninstaller metadata to restore files.
OWNED = ("runtime", "backend/app", "backend/pyproject.toml", "tools", "frontend/dist", "baseline",
         "StockScope.exe", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def files(root, names):
    result = {}
    for name in names:
        p = root / name
        if p.is_symlink() or not p.resolve().is_relative_to(root):
            raise ValueError("unsafe path")
        paths = p.rglob("*") if p.is_dir() else (p,)
        for f in paths:
            if f.is_symlink() or not f.resolve().is_relative_to(root):
                raise ValueError("unsafe path")
            if f.is_file() and not (names is OWNED and (f.suffix == ".pyc" or "__pycache__" in f.parts)):
                result[f.relative_to(root).as_posix()] = f
    return result


def fingerprint(root, names):
    return {name: digest(p) for name, p in files(root, names).items()}


def check_installer(installer, expected):
    if not installer.is_file() or digest(installer) != expected:
        raise ValueError("installer digest")


def prepare(root, installer, expected, folder):
    root = root.resolve()
    folder = folder.resolve()
    check_installer(installer, expected)
    if not (root / "runtime/python.exe").is_file() or not (root / "StockScope.exe").is_file():
        raise ValueError("installed application required")
    source = files(root, OWNED)
    folder.mkdir(parents=True, exist_ok=True)
    size = sum(p.stat().st_size for p in source.values())
    if shutil.disk_usage(folder).free < size + installer.stat().st_size + 64*1024**2 or shutil.disk_usage(root).free < size + 64*1024**2:
        raise OSError("insufficient disk space")
    # Reclaim completed old snapshots only, not interrupted recovery records.
    for old in folder.glob("rollback-*"):
        if not old.is_symlink() and (old / "result.txt").is_file() and not (old / "pending").exists():
            if (old / "result.txt").read_text(encoding="utf-8") == "INSTALLED":
                shutil.rmtree(old, ignore_errors=True)
    snapshot = Path(tempfile.mkdtemp(prefix="rollback-", dir=folder)).resolve()
    try:
        hashes = {}
        for name, path in source.items():
            target = snapshot / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)
            hashes[name] = digest(target)
        if hashes != fingerprint(root, OWNED):
            raise ValueError("program changed during backup")
        (snapshot / "manifest.json").write_text(json.dumps({"root": str(root), "files": hashes}), encoding="utf-8")
        return snapshot
    except BaseException:
        shutil.rmtree(snapshot, ignore_errors=True)
        raise


def restore(snapshot, root):
    snapshot, root = snapshot.resolve(), root.resolve()
    manifest = json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))
    if manifest["root"] != str(root) or fingerprint(snapshot, OWNED) != manifest["files"]:
        raise ValueError("snapshot integrity")
    current = files(root, OWNED)
    for name, expected in manifest["files"].items():
        dest = root / name
        if dest.is_file() and digest(dest) == expected:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        # File-level atomic replacement; snapshot remains usable after failure.
        with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
            pending = Path(tmp.name)
        try:
            shutil.copy2(snapshot / name, pending)
            os.replace(pending, dest)
        finally:
            pending.unlink(missing_ok=True)
    for name in current.keys() - manifest["files"].keys():
        current[name].unlink()
    if fingerprint(root, OWNED) != manifest["files"]:
        raise ValueError("restored program integrity")


def apply_update(snapshot, root, installer, expected, run=subprocess.run):
    check_installer(installer, expected)
    if fingerprint(snapshot, OWNED) != json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))["files"]:
        raise ValueError("snapshot integrity")
    # Read-only comparison of existing user data; hashes never leave memory.
    data_names = (".env", "backend/runtime")
    before = fingerprint(root, data_names)
    marker = snapshot / "pending"
    marker.write_text("update started", encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k.upper() not in ("PYTHONPATH", "PYTHONHOME")}
    options = {"cwd": str(root), "env": env, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    try:
        check_installer(installer, expected)
        result = run([str(installer), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", f"/DIR={root}"], **options)
        if result.returncode or run([str(root / "runtime/python.exe"), "-X", "utf8", "-m", "tools.desktop.preflight"], **options).returncode:
            raise RuntimeError("install/preflight failed")
        if fingerprint(root, data_names) != before:
            raise RuntimeError("user data changed")
        status = "INSTALLED"
    except Exception:
        restore(snapshot, root)
        status = "ROLLED_BACK" if fingerprint(root, data_names) == before else "USER_DATA_CHANGED"
    marker.unlink()
    return status


def wait_parent(pid):
    # A separate snapshot Python waits for the old EXE to release file handles.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong)
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_ulong)
    kernel.WaitForSingleObject.restype = ctypes.c_ulong
    kernel.CloseHandle.argtypes = (ctypes.c_void_p,)
    kernel.CloseHandle.restype = ctypes.c_int
    handle = kernel.OpenProcess(0x00100000, False, pid)
    if not handle:
        if ctypes.get_last_error() == 87:  # parent already exited
            return
        raise OSError("parent process unavailable")
    try:
        if kernel.WaitForSingleObject(handle, 30000) != 0:
            raise OSError("parent still running")
    finally:
        kernel.CloseHandle(handle)


@contextmanager
def exclusive_app():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateEventW.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_wchar_p)
    kernel.CreateEventW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = (ctypes.c_void_p,)
    kernel.CloseHandle.restype = ctypes.c_int
    handle = kernel.CreateEventW(None, False, False, "Local\\StockScopeOpen_v2")
    error = ctypes.get_last_error()
    if not handle:
        raise OSError("exclusive lock")
    try:
        if error == 183:
            raise OSError("close StockScope before restoring")
        yield
    finally:
        kernel.CloseHandle(handle)


def main():
    action, *args = sys.argv[1:]
    if action == "prepare":
        root = Path(__file__).resolve().parents[2]
        installer, expected, folder = args
        print(prepare(root, Path(installer), expected, Path(folder)), flush=True)
        return
    snapshot = Path(__file__).resolve().parents[2]
    root = Path(json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))["root"]).resolve()
    status = "RECOVERY_REQUIRED"
    try:
        if action == "apply":
            installer, expected, pid = args
            wait_parent(int(pid))
            with exclusive_app():
                status = apply_update(snapshot, root, Path(installer), expected)
        elif action == "restore":
            if not (snapshot / "pending").exists():
                raise ValueError("no interrupted update")
            with exclusive_app():
                restore(snapshot, root)
                (snapshot / "pending").unlink()
            status = "ROLLED_BACK"
        else:
            raise ValueError("unknown action")
    except Exception:
        pass
    (snapshot / "result.txt").write_text(status, encoding="utf-8")
    if status == "INSTALLED":
        subprocess.Popen([str(root / "StockScope.exe")], cwd=root)
    else:
        ctypes.windll.user32.MessageBoxW(None, "업데이트 결과: " + status + "\n복구 파일: " + str(snapshot), "StockScope", 0)
        if status == "ROLLED_BACK":
            subprocess.Popen([str(root / "StockScope.exe")], cwd=root)


if __name__ == "__main__":
    main()
