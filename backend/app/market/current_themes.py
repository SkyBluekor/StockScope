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


def rotation(path, members, today):
    """Use current constituents for discovery only. Two disjoint five-day windows."""
    from collections import defaultdict
    from contextlib import closing
    import json
    from math import prod, isfinite
    from statistics import median
    from .gainers import _read
    from .screen_study import series_days, gap

    leaders = []
    if not members or not path.is_file():
        return leaders
    with closing(_read(path)) as db:
        for market in ("KOSPI", "KOSDAQ"):
            days = series_days(db, market, today.strftime("%Y%m%d"), 10)
            if len(days) != 10 or gap(days):
                continue
            # Never bridge a missing market session and present it as current.
            if days[-1] != today.strftime("%Y%m%d") and gap(days + [today.isoformat()]):
                continue
            history = defaultdict(dict)
            total = [0.0, 0.0]
            for i, day in enumerate(days):
                for code, raw in db.execute(
                    "SELECT stock_code,row_json FROM stock_daily WHERE market=? AND bas_dd=?",
                    (market, day),
                ):
                    try:
                        row = json.loads(raw)
                        if row.get("code", code) != code or str(row.get("date", day)).replace("-", "") != day:
                            continue
                        turnover = float(row["trade_value"])
                        if not isfinite(turnover) or turnover <= 0:
                            continue
                        total[i//5] += turnover
                        if code in members:
                            rate = float(row["change_rate"])
                            if -100 < rate < 100:
                                history[code][day] = (rate, turnover)
                    except (AttributeError, KeyError, ValueError, TypeError):
                        continue
            if min(total) <= 0:
                continue
            index = [float(json.loads(row[0])["change_rate"]) for row in db.execute(
                "SELECT row_json FROM main_index_daily WHERE market=? AND bas_dd BETWEEN ? AND ? ORDER BY bas_dd",
                (market, days[0], days[-1]))]
            if len(index) != 10 or not all(-100 < x < 100 for x in index):
                continue

            def windows(rates):
                return [100*(prod(1+x/100 for x in rates[i:i+5])-1) for i in (0,5)]

            prior, recent = windows(index)
            groups = defaultdict(list)
            for code, records in history.items():
                if len(records) != 10:
                    continue
                old, new = windows([v[0] for v in records.values()])
                values = [v[1] for v in records.values()]
                for theme in set(members[code]):
                    groups[theme].append((code, old, new, sum(values[:5]), sum(values[5:])))
            for theme, items in groups.items():
                rising = sum(row[2] > 0 for row in items)
                if len(items) < 3 or rising*2 <= len(items):
                    continue
                excess = median(r[2] for r in items)-recent
                previous = median(r[1] for r in items)-prior
                share = sum(r[4] for r in items)/total[1] - sum(r[3] for r in items)/total[0]
                if excess <= 0 or share <= 0:
                    continue
                leaders.append(dict(name=theme, market=market, day=days[-1], up=rising, n=len(items),
                                    excess=round(excess, 2), share=round(share*100, 3),
                                    phase="강세 지속" if previous > 0 else "강세 전환",
                                    codes=[r[0] for r in sorted(items, key=lambda r:(-r[2],r[0]))]))
    return sorted(leaders, key=lambda item:(-item["excess"], item["market"], item["name"]))
