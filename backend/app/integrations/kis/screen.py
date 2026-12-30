"""Bounded, read-only market context. Never request account data."""
from math import isfinite
from threading import Lock
from time import monotonic

import httpx

from app.core.config import get_settings
from app.quotes import quote_service
from .client import base_url, normalize_environment, validate_settings
from .token_cache import get_access_token

_INDEX = {"KOSPI": "0001", "KOSDAQ": "1001"}
_cache = {}
_lock = Lock()
_discovery_lock = Lock()


def _request(settings, path, tr, params):
    token = get_access_token(settings).access_token
    quote_service._acquire_rate_slot(quote_service._min_upstream_interval(settings))
    with httpx.Client(timeout=2.5) as client:
        response = client.get(
            base_url(settings.kis_env) + "/uapi/domestic-stock/v1/quotations/" + path,
            headers={"authorization": "Bearer " + token, "appkey": settings.kis_app_key,
                     "appsecret": settings.kis_app_secret, "tr_id": tr, "custtype": "P"},
            params=params,
        )
        response.raise_for_status()
        result = response.json()
    if result.get("rt_cd") != "0":
        raise ValueError("시세 미확인")
    return result


def _real():
    settings = validate_settings(get_settings())
    if normalize_environment(settings.kis_env) != "real":
        raise ValueError("실전 시세만 지원")
    return settings


def breadth(market, key):
    with _lock:
        cached = _cache.get(market)
        if cached and cached[0] == key and monotonic() - cached[1] < 10:
            return cached[2]
        raw = _request(_real(), "inquire-index-price", "FHPUP02100000", {
            "FID_COND_MRKT_DIV_CODE": "U", "FID_INPUT_ISCD": _INDEX[market],
        })["output"]
        up, down, flat = (int(raw[k]) for k in ("ascn_issu_cnt", "down_issu_cnt", "stnr_issu_cnt"))
        change = float(raw["bstp_nmix_prdy_ctrt"])
        if min(up, down, flat) < 0 or not up + down or not isfinite(change) or change <= -100:
            raise ValueError("지수 자료 부족")
        result = dict(up=up, down=down, flat=flat, change=change,
                      ratio=round(up/down, 3) if down else None)
        _cache[market] = key, monotonic(), result
        return result


def minutes(code, day, cursor, start):
    settings = _real()
    start = start + max(0, (cursor-start) // 60 - 1)*60
    rows = []
    # At most 119 elapsed minutes needed for the last complete 60m window.
    for _ in range(5):
        if cursor < start:
            break
        page = _request(settings, "inquire-time-itemchartprice", "FHKST03010200", {
            "FID_COND_MRKT_DIV_CODE": "UN", "FID_INPUT_ISCD": code,
            "FID_INPUT_HOUR_1": f"{cursor//60:02}{cursor%60:02}00",
            "FID_PW_DATA_INCU_YN": "Y", "FID_ETC_CLS_CODE": "",
        })["output2"]
        times = []
        for r in page:
            if r["stck_bsop_date"] != day:
                continue
            stamp = r["stck_cntg_hour"]
            if len(stamp) != 6 or not stamp.isdigit() or int(stamp[2:4]) >= 60 or stamp[4:] != "00":
                raise ValueError("분 시각 오류")
            minute = int(stamp[:2])*60 + int(stamp[2:4])
            if start <= minute <= cursor:
                rows.append((minute, r))
                times.append(minute)
        if not times:
            break
        cursor = min(times)-1
    return rows


def discovery_codes():
    """KIS volume-rank: trade amount and volume increase (bounded, not entire market)."""
    settings = _real()
    # Cache under the settings fingerprint used for normal quote calls.
    key = quote_service.resolve_key(market="KOSPI", ticker="005930").credential_fingerprint
    with _discovery_lock:
        cached = _cache.get("discovery")
        if cached and cached[0] == key and monotonic()-cached[1] < 60:
            return cached[2]
        codes = []
        for kind in ("1", "3"):
            try:
                raw = _request(settings, "volume-rank", "FHPST01710000", {
                    "FID_COND_MRKT_DIV_CODE": "UN", "FID_COND_SCR_DIV_CODE": "20171",
                    "FID_INPUT_ISCD": "0000", "FID_DIV_CLS_CODE": "1", "FID_BLNG_CLS_CODE": kind,
                    "FID_TRGT_CLS_CODE": "111111111", "FID_TRGT_EXLS_CLS_CODE": "1111111111",
                    "FID_INPUT_PRICE_1": "", "FID_INPUT_PRICE_2": "", "FID_VOL_CNT": "", "FID_INPUT_DATE_1": "",
                })["output"]
                for row in raw[:30]:
                    code = str(row.get("mksc_shrn_iscd",""))
                    if len(code)==6 and code.isascii() and code.isdigit() and code not in codes:
                        codes.append(code)
            except (ValueError, TypeError, KeyError, httpx.HTTPError):
                continue
        _cache["discovery"] = key, monotonic(), codes
        return codes
