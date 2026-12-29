from pathlib import Path
from types import SimpleNamespace
import pytest
from tools.desktop import recovery


@pytest.fixture
def installed(tmp_path):
    root = tmp_path / "installed"
    for name in ("StockScope.exe", "runtime/python.exe", "frontend/dist/index.html", ".env", "backend/runtime/holding.db"):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("original " + name)
    package = tmp_path / "installer.exe"
    package.write_bytes(b"fixture")
    return root, package, recovery.digest(package), tmp_path / "updates"


def test_update_failure_restores_program_not_data(installed):
    root, package, expected, folder = installed
    snap = recovery.prepare(root, package, expected, folder)
    data = recovery.fingerprint(root, (".env", "backend/runtime"))
    assert not (snap / ".env").exists() and not (snap / "backend/runtime").exists()
    def failed_install(*args, **kwargs):
        (root / "StockScope.exe").write_bytes(b"bad")
        (root / "frontend/dist/new.js").write_bytes(b"new")
        (root / "frontend/dist/index.html").unlink()
        return SimpleNamespace(returncode=1)
    assert recovery.apply_update(snap, root, package, expected, failed_install) == "ROLLED_BACK"
    assert recovery.fingerprint(root, recovery.OWNED) == recovery.fingerprint(snap, recovery.OWNED)
    assert recovery.fingerprint(root, (".env", "backend/runtime")) == data
    assert not (snap / "pending").exists()


def test_update_integrity_and_space(installed, monkeypatch):
    root, package, expected, folder = installed
    with pytest.raises(ValueError):
        recovery.prepare(root, package, "0"*64, folder)
    monkeypatch.setattr(recovery.shutil, "disk_usage", lambda _: SimpleNamespace(free=0))
    with pytest.raises(OSError):
        recovery.prepare(root, package, expected, folder)
    assert (root / "StockScope.exe").read_text().startswith("original")


def test_locked_file_retains_recovery(installed, monkeypatch):
    root, package, expected, folder = installed
    snap = recovery.prepare(root, package, expected, folder)
    def interrupted(*args, **kwargs):
        (root / "StockScope.exe").write_bytes(b"bad")
        return SimpleNamespace(returncode=1)
    def locked(*args):
        raise PermissionError("locked")
    monkeypatch.setattr(recovery.os, "replace", locked)
    with pytest.raises(PermissionError):
        recovery.apply_update(snap, root, package, expected, interrupted)
    assert (snap / "pending").exists()
    monkeypatch.undo()
    recovery.restore(snap, root)
    assert (root / "StockScope.exe").read_text().startswith("original")


def test_preflight_failure_and_mutation_are_distinct(installed):
    root, package, expected, folder = installed
    snap = recovery.prepare(root, package, expected, folder)
    def preflight_failure(argv, **kwargs):
        if Path(argv[0]) == package:
            (root / "StockScope.exe").write_bytes(b"update")
            return SimpleNamespace(returncode=0)
        return SimpleNamespace(returncode=1)
    assert recovery.apply_update(snap, root, package, expected, preflight_failure) == "ROLLED_BACK"
    def mutates_data(*args, **kwargs):
        (root / ".env").write_bytes(b"unexpected")
        return SimpleNamespace(returncode=0)
    assert recovery.apply_update(snap, root, package, expected, mutates_data) == "USER_DATA_CHANGED"
    assert (root / ".env").read_bytes() == b"unexpected"  # never overwrite user data
