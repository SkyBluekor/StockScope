"""Current KIS theme membership, never an input to historical simulations."""
from io import BytesIO
from threading import Lock
from time import monotonic
from zipfile import BadZipFile, ZipFile

import httpx

from app.market.kst import today_kst

_URL = "https://new.real.download.dws.co.kr/common/master/theme_code.mst.zip"
_lock = Lock()
_cached = None
_MAX_BYTES = 2_000_000


def parse_themes(blob: bytes) -> dict[str, list[str]]:
    # KIS THEME_CODE record: 3-byte id, 40-byte CP949 title, 6-byte ticker, 3-byte filler.
    with ZipFile(BytesIO(blob)) as archive:
        member = archive.getinfo("theme_code.mst")
        if member.file_size > _MAX_BYTES:
            raise ValueError("oversized master")
        raw = archive.read(member)
    rows = {}
    for line in raw.splitlines():
        if not 49 <= len(line) <= 52 or not line[43:49].isdigit():
            continue
        code = line[43:49].decode("ascii")
        title = line[3:43].decode("cp949").strip()
        if not title or not title.isprintable() or "신규상장" in title.replace(" ", ""):
            continue
        rows.setdefault(code, set()).add(title)
    if not rows:
        raise ValueError("no theme members")
    return {key: sorted(names) for key, names in rows.items()}


def current_themes() -> dict:
    # Public, fixed file GET. No authentication, account, symbols or preferences sent.
    global _cached
    with _lock:
        today = today_kst().isoformat()
        if _cached and _cached[0] == today and _cached[1] > monotonic():
            return _cached[2]
        try:
            with httpx.stream("GET", _URL, timeout=4, follow_redirects=False) as res:
                res.raise_for_status()
                data = bytearray()
                for block in res.iter_bytes():
                    data.extend(block)
                    if len(data) > _MAX_BYTES:
                        raise ValueError("oversized archive")
            members = parse_themes(bytes(data))
        except (httpx.HTTPError, BadZipFile, KeyError, RuntimeError, ValueError, OSError):
            members = {}
        result = {"fetched_on": today if members else None, "members": members}
        _cached = today, monotonic() + (21600 if members else 300), result
        return result
