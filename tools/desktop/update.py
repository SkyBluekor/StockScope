"""Only the canonical repository, stable tags and verified GitHub release assets."""
import hashlib
import os
from pathlib import Path
import re
import tempfile
from contextlib import contextmanager
import httpx

VERSION = (0, 7, 4)
REPO = "SkyBluekor/StockScope"
NAME = "StockScopeSetup.exe"
API = "https://api.github.com/repos/" + REPO + "/releases/latest"


def latest(client):
    response = client.get(API, headers={"Accept": "application/vnd.github+json"})
    response.raise_for_status()
    release = response.json()
    tag = release["tag_name"]
    if release["draft"] or release["prerelease"] or not re.fullmatch(r"v?\d+\.\d+\.\d+", tag):
        return None
    if tuple(map(int, tag.lstrip("v").split("."))) <= VERSION:
        return None
    url = f"https://github.com/{REPO}/releases/download/{tag}/{NAME}"
    asset, = [a for a in release["assets"] if a["name"] == NAME]
    if (asset["browser_download_url"] != url or not re.fullmatch("sha256:[0-9a-f]{64}", asset.get("digest") or "")
            or not 0 < asset["size"] <= 512*1024*1024):
        raise ValueError("release metadata")
    return tag, url, asset["digest"][7:], asset["size"]


@contextmanager
def release_stream(client, url):
    allowed = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"}
    current = httpx.URL(url)
    for _ in range(6):
        if current.scheme != "https" or current.host not in allowed or current.username or current.password or current.port not in (None,443):
            raise ValueError("redirect")
        with client.stream("GET", current, follow_redirects=False) as response:
            if response.is_redirect:
                current = current.join(response.headers["location"])
                continue
            yield response
            return
    raise ValueError("redirect limit")


def download(client, release, folder: Path):
    _, url, expected, size = release
    folder.mkdir(exist_ok=True, parents=True)
    hasher = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        path = Path(tmp) / NAME
        with release_stream(client,url) as response, path.open("xb") as out:
            response.raise_for_status()
            for block in response.iter_bytes():
                if out.tell()+len(block) > size:
                    raise ValueError("size")
                out.write(block)
                hasher.update(block)
            if out.tell() != size or hasher.hexdigest() != expected:
                raise ValueError("digest")
        os.replace(path, folder / NAME)


def failure_message(exc):
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        return {404:"공식 릴리스 또는 설치 파일을 찾을 수 없습니다 (404).",
                403:"GitHub 접근 제한 (403). 잠시 후 다시 확인하세요.",
                429:"GitHub 요청 제한 (429). 잠시 후 다시 확인하세요."}.get(status, f"GitHub 응답 오류 ({status}).")
    if isinstance(exc, (httpx.TransportError, ImportError)):
        return "GitHub 연결 실패 · 네트워크, 프록시 또는 인증서를 확인하세요."
    if isinstance(exc, OSError):
        return "설치 파일을 저장하지 못했습니다 · 디스크 공간과 권한을 확인하세요."
    return "공식 설치 파일의 출처·크기·SHA256 확인 실패."


def request(messages, folder, release=None):
    # Respect the user's HTTPS proxy/CA configuration. Never disable validation.
    try:
        with httpx.Client(timeout=httpx.Timeout(30, connect=10), trust_env=True) as client:
            result = download(client, release, folder) if release else latest(client)
            messages.put(("INSTALL", release[2]) if release else ("VERSION", result))
    except Exception as exc:
        messages.put(("UPDATE_FAILED", failure_message(exc)))
