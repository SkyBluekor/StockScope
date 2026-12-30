"""One loopback listener for the built UI and the existing FastAPI lifespan."""
import os
import re
import hashlib
import json
from pathlib import Path
import socket
import subprocess
import sys
import threading

from starlette.responses import PlainTextResponse
from starlette.staticfiles import StaticFiles
import uvicorn

from .settings import ROOT
from .update import VERSION

HOST = "127.0.0.1"
PORT = 5173
URL = f"http://{HOST}:{PORT}"
UI = ROOT / "frontend"
BUILD_VERSION = ".".join(map(str, VERSION))


def manifest(dist):
    """Validate the actual HTML entrypoints, not just the presence of a directory."""
    content = (dist / "index.html").read_text(encoding="utf-8")
    if f'name="stockscope-version" content="{BUILD_VERSION}"' not in content:
        raise ValueError("UI version mismatch")
    assets = sorted(set(re.findall(r'(?:src|href)="(/assets/[^"/]+)"', content)))
    if not any(a.endswith(".js") for a in assets):
        raise ValueError("UI entry missing")
    paths = ["index.html", *[a[1:] for a in assets]]
    return {"version": BUILD_VERSION, "files": {p: hashlib.sha256((dist / p).read_bytes()).hexdigest() for p in paths}}


def prepare_ui(folder=UI):
    dist = folder / "dist"
    index = dist / "index.html"
    if folder == UI and (ROOT / "runtime/python.exe").is_file() and index.is_file():
        if json.loads((dist / "build-manifest.json").read_text(encoding="utf-8")) != manifest(dist):
            raise ValueError("Installed UI manifest mismatch")
        return dist
    inputs = [folder / name for name in ("index.html", "vite.config.ts", "package.json", "package-lock.json")]
    for tree in ("src", "public"):
        inputs.extend(p for p in (folder / tree).rglob("*") if p.is_file())
    if (index.is_file() and any((dist / "assets").glob("*.js"))
            and all(p.stat().st_mtime_ns <= index.stat().st_mtime_ns for p in inputs)):
        return dist
    print("BUILD", flush=True)
    subprocess.run(["node", "node_modules/vite/bin/vite.js", "build"], cwd=folder,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True)
    if not index.is_file():
        raise FileNotFoundError()
    return dist


def desktop_app(api, dist, url=URL):
    files = StaticFiles(directory=dist, html=True)

    async def dispatch(scope, receive, send):
        if scope["type"] == "lifespan":
            return await api(scope, receive, send)
        if scope["type"] != "http":
            return await send({"type": "websocket.close", "code": 1008})
        headers = dict(scope["headers"])
        if (headers.get(b"host") != url.split("//")[1].encode() or
                headers.get(b"origin", url.encode()) != url.encode() or
                headers.get(b"sec-fetch-site") == b"cross-site"):
            return await PlainTextResponse("Forbidden", 403)(scope, receive, send)
        if scope["path"].startswith("/api/"):
            return await api(scope, receive, send)
        if scope["path"] in {"/dashboard","/analysis","/backtest","/scanner","/simulation","/holdings"}:
            scope = dict(scope, path="/index.html")
        if (scope["path"] not in ("/", "/index.html", "/stockscope-icon-light.png", "/stockscope-icon-dark.png")
                and not scope["path"].startswith("/assets/")):
            return await PlainTextResponse("Not found", 404)(scope, receive, send)
        async def static_send(message):
            if message["type"] == "http.response.start":
                h = [(k,v) for k,v in message.get("headers",[]) if k.lower()!=b"cache-control"]
                h.append((b"cache-control", b"public, max-age=31536000, immutable" if scope["path"].startswith("/assets/") else b"no-store"))
                message = dict(message, headers=h)
            await send(message)
        return await files(scope, receive, static_send)
    return dispatch


class DesktopServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started and not self.should_exit:
            print("READY", flush=True)


def check_restore():
    from tools.data import restore_recovery as recovery
    recovery.require_no_pending(recovery.holdings_db_path(), recovery.market_db_path(),
                                recovery.simulation_db_path(), recovery.tracking_db_path(),
                                recovery.macro_db_path())
    override = os.environ.get("STOCKSCOPE_SIM_DB")
    if override and not Path(override).is_file():
        raise FileNotFoundError()


def bind(port):
    sock = socket.socket()
    try:
        if os.name == "nt":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((HOST, port))
        return sock
    except Exception:
        sock.close()
        raise


def main():
    stage = "RESTORE"
    try:
        check_restore()
        stage = "PORT"
        with bind(PORT) as sock:
            # A developer backend could otherwise write to the same database.
            with bind(8000):
                pass
            stage = "ASSETS"
            dist = prepare_ui()
            stage = "BACKEND"
            os.chdir(ROOT / "backend")
            sys.path.insert(0, str(ROOT / "backend"))
            from app.main import app
            app.state.desktop_notice = lambda: print("ALERT", flush=True)
            server = DesktopServer(uvicorn.Config(desktop_app(app, dist), host=HOST, port=PORT,
                log_config=None, access_log=False, proxy_headers=False, lifespan="on"))

            def stop_on_close():
                # EOF also covers an unexpected exit of the launcher process.
                sys.stdin.buffer.read(1)
                server.should_exit = True

            threading.Thread(target=stop_on_close, daemon=True).start()
            server.run(sockets=[sock])
            return 0 if server.started else 1
    except Exception:
        print("ERROR " + stage, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
