"""Only the canonical repository, stable tags and verified GitHub release assets."""
import hashlib
import os
from pathlib import Path
import re
import tempfile
import httpx

VERSION = (0, 6, 1)
REPO = "SkyBluekor/StockScope"
NAME = "StockScopeSetup.exe"
API = "https://api.github.com/repos/" + REPO + "/releases/latest"


def latest(client):
    response = client.get(API, headers={"Accept": "application/vnd.github+json"})
    if response.status_code == 404:
        return None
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


def download(client, release, folder: Path):
    _, url, expected, size = release
    folder.mkdir(exist_ok=True, parents=True)
    hasher = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        path = Path(tmp) / NAME
        with client.stream("GET", url, follow_redirects=True) as response, path.open("xb") as out:
            response.raise_for_status()
            if response.url.scheme != "https" or response.url.host not in {
                "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"
            }:
                raise ValueError("redirect")
            for block in response.iter_bytes():
                if out.tell()+len(block) > size:
                    raise ValueError("size")
                out.write(block)
                hasher.update(block)
            if out.tell() != size or hasher.hexdigest() != expected:
                raise ValueError("digest")
        os.replace(path, folder / NAME)


def request(messages, folder, release=None):
    try:
        with httpx.Client(timeout=30, trust_env=False) as client:
            if release:
                download(client, release, folder)
                messages.put(("INSTALL", release[2]))
            else:
                messages.put(("VERSION", latest(client)))
    except Exception:
        messages.put(("UPDATE_FAILED", None))
