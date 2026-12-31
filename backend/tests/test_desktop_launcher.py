from pathlib import Path
import socket

from dotenv import dotenv_values
from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from tools.desktop import settings, server


@pytest.fixture
def env(tmp_path, monkeypatch):
    for key in settings.FIELDS:
        monkeypatch.delenv(key, raising=False)
    return tmp_path / ".env"


def test_reuse_without_exposing_keys_and_update_only_one(env):
    original = b"# settings\r\nKIS_ENV=virtual\r\nKIS_APP_KEY=abc\r\nJEV_API_KEY=key1\r\nOTHER='preserve this'\r\n"
    env.write_bytes(original)
    for _ in range(2):
        state = settings.status(env)
        assert state["KIS_ENV"] == "virtual"
        assert state["KIS_APP_KEY"] is True and state["JEV_API_KEY"] is True
        assert state["KIS_APP_SECRET"] is False
        assert "key1" not in repr(state)
        settings.save({}, env)
        assert env.read_bytes() == original
    settings.save({"JEV_API_KEY": "change#1=+"}, env)
    assert env.read_bytes() == original.replace(b"key1", b"'change#1=+'")
    assert dotenv_values(env)["KIS_APP_KEY"] == "abc"
    assert dotenv_values(env)["JEV_API_KEY"] == "change#1=+"
    assert list(env.parent.iterdir()) == [env]


def test_initialize_or_add_missing_entries(env):
    assert not settings.status(env)["KRX_API_KEY"]
    changes = {"KIS_ENV": "virtual", "KRX_API_KEY": "single'quote", "KIS_ACCOUNT_NO": "00123456"}
    settings.save(changes, env)
    settings.save({"KIS_APP_SECRET": "sample+/=="}, env)
    assert dict(dotenv_values(env)) == {**changes, "KIS_APP_SECRET": "sample+/=="}


@pytest.mark.parametrize("key,value", [
    ("OTHER", "oops"), ("KIS_APP_KEY", "oops\nANOTHER=key"),
    ("KIS_ENV", "oops"), ("KIS_ACCOUNT_NO", "123"), ("JEV_API_KEY", "${PATH}"),
])
def test_invalid_input_never_rewrites_env(env, key, value):
    env.write_text("JEV_API_KEY='existing'", encoding="utf-8")
    with pytest.raises(settings.SettingsError):
        settings.save({key: value}, env)
    assert dotenv_values(env)["JEV_API_KEY"] == "existing"


def test_ambiguous_binding_or_external_override_preserves_env(env, monkeypatch):
    contents = b"JEV_API_KEY=first\njev_api_key=second"
    env.write_bytes(contents)
    with pytest.raises(settings.SettingsError):
        settings.save({"JEV_API_KEY": "replacement"}, env)
    monkeypatch.setenv("KIS_APP_SECRET", "external")
    with pytest.raises(settings.SettingsError):
        settings.save({"KIS_APP_SECRET": "other"}, env)
    assert env.read_bytes() == contents


def test_same_origin_and_no_credential_file_serving(tmp_path):
    (tmp_path/"index.html").write_text("StockScope", encoding="utf-8")
    (tmp_path/".env").write_text("dummy", encoding="utf-8")
    api = FastAPI()
    @api.get("/api/health")
    async def health():
        return {"status": "ok"}
    with TestClient(server.desktop_app(api, tmp_path), base_url=server.URL) as client:
        assert client.get("/").text == "StockScope"
        assert client.get("/holdings").text == "StockScope"
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/.env").status_code == 404
        for hdr in ({"host": "example.com"}, {"origin": "https://example.com"}):
            assert client.get("/api/health", headers=hdr).status_code == 403


def test_rebuild_only_after_source_change(tmp_path, monkeypatch):
    for name in ("src", "public", "dist/assets"):
        (tmp_path/name).mkdir(parents=True)
    for name in ("src/App.tsx", "public/logo.png", "index.html", "vite.config.ts",
                 "package.json", "package-lock.json", "dist/assets/main.js", "dist/index.html"):
        (tmp_path/name).touch()
    calls = []
    monkeypatch.setattr(server.subprocess, "run", lambda *a, **kw: calls.append(a))
    server.prepare_ui(tmp_path)
    assert not calls
    import os
    future = (tmp_path/"dist/index.html").stat().st_mtime + 3
    os.utime(tmp_path/"src/App.tsx", (future, future))
    server.prepare_ui(tmp_path)
    assert len(calls) == 1


def test_port_conflict_never_adopts_another_app():
    with socket.socket() as other:
        other.bind((server.HOST, 0))
        other.listen(1)
        with pytest.raises(OSError):
            server.bind(other.getsockname()[1])


def test_first_run_uses_actual_credentials_and_ignores_account_defaults(env):
    assert not settings.configured(env)
    env.write_text("KIS_ENV=real\nKIS_ACCOUNT_PRODUCT_CODE=01\nKRX_API_KEY=   # empty\n"
                   "KIS_ACCOUNT_NO=01234567\nJEV_API_KEY='   '\n", encoding="utf-8")
    assert not settings.configured(env)
    settings.save({"KIS_APP_KEY": "fixture"}, env)
    assert not settings.configured(env)
    settings.save({"KIS_APP_SECRET": "test"}, env)
    assert settings.configured(env)


@pytest.mark.parametrize("key", ["KRX_API_KEY", "DART_API_KEY", "FRED_API_KEY", "JEV_API_KEY"])
def test_existing_key_starts_directly_without_rewriting_env(env, key):
    settings.save({key: "fixture"}, env)
    contents = env.read_bytes()
    assert settings.configured(env)
    assert env.read_bytes() == contents


@pytest.mark.parametrize("saved", [None, "app", "browser", "missing|app", "../other.exe|app"])
def test_default_browser_including_old_edge_preference(tmp_path, monkeypatch, saved):
    from tools.desktop import browser
    pref = tmp_path / "window-mode"
    if saved:
        pref.write_text(saved, encoding="utf-8")
    choices = {"Edge": tmp_path / "msedge.exe"}
    selected = browser.load(choices, pref)
    assert selected == (browser.DEFAULT, False)
    opened = []
    monkeypatch.setattr(browser.os, "startfile", opened.append, raising=False)
    monkeypatch.setattr(browser.subprocess, "Popen", lambda *args: pytest.fail("forced browser"))
    browser.display(server.URL, *selected, choices)
    assert opened == [server.URL]


def test_remember_specific_browser_and_fallback_if_removed(tmp_path, monkeypatch):
    from tools.desktop import browser
    for env in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
        monkeypatch.setenv(env, str(tmp_path))
    exe = tmp_path / browser.BROWSERS["네이버 웨일"]
    exe.parent.mkdir(parents=True)
    exe.touch()
    choices = browser.installed()
    pref = tmp_path / "window-mode"
    opened = []
    monkeypatch.setattr(browser.subprocess, "Popen", opened.append)
    monkeypatch.setattr(browser.os, "startfile", opened.append, raising=False)
    for app in (False, True):
        browser.save("네이버 웨일", app, pref)
        browser.display(server.URL, *browser.load(choices, pref), choices)
    exe.unlink()
    choices = browser.installed()
    browser.display(server.URL, *browser.load(choices, pref), choices)
    assert opened == [[str(exe), server.URL], [str(exe), "--app=" + server.URL], server.URL]


def test_desktop_release_integrity_and_origin(tmp_path):
    import hashlib
    import httpx
    from tools.desktop import update
    body = b"mock-installer"
    asset = {"name": update.NAME, "digest": "sha256:" + hashlib.sha256(body).hexdigest(),
             "size": len(body), "browser_download_url": f"https://github.com/{update.REPO}/releases/download/v9.0.0/{update.NAME}"}
    release = dict(tag_name="v9.0.0", prerelease=False, draft=False, assets=[asset])
    def handler(req):
        return httpx.Response(200, json=release) if str(req.url)==update.API else httpx.Response(200, content=body)
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        meta = update.latest(client)
        update.download(client, meta, tmp_path)
        assert (tmp_path / update.NAME).read_bytes() == body
        asset["digest"] = "sha256:" + "0"*64
        with pytest.raises(ValueError):
            update.download(client, update.latest(client), tmp_path)
        assert (tmp_path / update.NAME).read_bytes() == body
        asset["browser_download_url"] = "https://example.org/untrusted"
        with pytest.raises(ValueError):
            update.latest(client)


def test_first_install_moves_only_credentials_and_database_copies(tmp_path):
    import sqlite3
    from tools.desktop.transfer import import_checkout
    old, new = tmp_path / "previous", tmp_path / "installed"
    (old / "backend/app").mkdir(parents=True)
    (old / "backend/app/main.py").touch()
    (new / "backend").mkdir(parents=True)
    (old / ".env").write_text("KRX_API_KEY=example\nSOME_PATH=private\n")
    path = Path("backend/runtime/holdings/holdings.db")
    (old / path.parent).mkdir(parents=True)
    with sqlite3.connect(old / path) as db:
        db.execute("CREATE TABLE holdings(id INTEGER)")
        db.execute("INSERT INTO holdings VALUES(11)")
    db.close()
    import_checkout(old,new)
    assert dotenv_values(new / ".env") == {"KRX_API_KEY":"example"}
    with sqlite3.connect(new / path) as db:
        assert db.execute("SELECT id FROM holdings").fetchone()[0] == 11
    db.close()
    with pytest.raises(ValueError):
        import_checkout(old,new)
    assert (old/path).is_file()

def test_update_missing_release_and_connectivity_report_reason():
    import httpx
    from tools.desktop import update
    with httpx.Client(transport=httpx.MockTransport(lambda req:httpx.Response(404))) as client:
        with pytest.raises(httpx.HTTPStatusError) as exc:
            update.latest(client)
    assert "404" in update.failure_message(exc.value)
    assert "연결 실패" in update.failure_message(httpx.ConnectError("private proxy credential"))
    assert "credential" not in update.failure_message(httpx.ConnectError("private proxy credential"))


def test_packaged_ui_manifest_detects_mixed_versions_and_stale_assets(tmp_path):
    import json
    root = tmp_path
    dist = root/"frontend/dist"
    (dist/"assets").mkdir(parents=True)
    (root/"runtime").mkdir()
    (root/"runtime/python.exe").touch()
    script = dist/"assets/index-test.js"
    script.write_text("new")
    (dist/"index.html").write_text(f'<meta name="stockscope-version" content="{server.BUILD_VERSION}"><script src="/assets/index-test.js"></script>')
    (dist/"build-manifest.json").write_text(json.dumps(server.manifest(dist)),encoding="utf-8")
    from unittest.mock import patch
    with patch.object(server,"ROOT",root),patch.object(server,"UI",root/"frontend"):
        assert server.prepare_ui(root/"frontend")==dist
        script.write_text("old")
        with pytest.raises(ValueError,match="manifest"):
            server.prepare_ui(root/"frontend")


def test_document_refresh_preserves_hashed_asset_cache(tmp_path):
    (tmp_path/"index.html").write_text("StockScope",encoding="utf-8")
    (tmp_path/"assets").mkdir()
    (tmp_path/"assets/index-hash.js").write_text("code")
    with TestClient(server.desktop_app(FastAPI(),tmp_path),base_url=server.URL) as client:
        assert client.get("/?build="+server.BUILD_VERSION).headers["cache-control"]=="no-store"
        assert client.get("/scanner").headers["cache-control"]=="no-store"
        assert "immutable" in client.get("/assets/index-hash.js").headers["cache-control"]


def test_current_installed_version_is_not_an_update():
    import httpx
    from tools.desktop import update
    version="v"+".".join(map(str,update.VERSION))
    with httpx.Client(transport=httpx.MockTransport(lambda r:httpx.Response(200,json={
        "tag_name":version,"draft":False,"prerelease":False,"assets":[]}))) as client:
        assert update.latest(client) is None


def test_release_versions_are_consistent():
    from tools.desktop import update
    root=Path(__file__).resolve().parents[2]
    version=".".join(map(str,update.VERSION))
    assert server.BUILD_VERSION==version
    assert f'content="{version}"' in (root/"frontend/index.html").read_text(encoding="utf-8")
    assert f'stockscopeVersion = "{version}"' in (root/"frontend/src/main.tsx").read_text(encoding="utf-8")
    assert f'AssemblyInformationalVersion("{version}")' in (root/"tools/desktop/Launcher.cs").read_text(encoding="utf-8")
    assert f"AppVersion={version}" in (root/"tools/desktop/setup.iss").read_text(encoding="utf-8")
