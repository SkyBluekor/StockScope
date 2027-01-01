"""Read-only domestic stock order totals and broker-reported realised results."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import logging
import re
import time

import httpx

from .client import base_url, normalize_environment, validate_account_settings
from .token_cache import get_access_token


class TradeReadError(ValueError):
    """Safe to display. Never include the URL, broker payload or credentials."""


def _private_request(record):
    # httpx INFO logs the complete URL, including the account query string.
    return not any(path in record.getMessage() for path in (
        "/inquire-daily-ccld", "/inquire-period-trade-profit",
    ))


logging.getLogger("httpx").addFilter(_private_request)


def _number(row, key, *, signed=False, integer=True):
    try:
        n = Decimal(str(row[key]).strip())
        if not n.is_finite() or abs(n) > 10**18 or (n < 0 and not signed) or (integer and n != int(n)):
            raise ValueError
        return n
    except (InvalidOperation, ValueError, KeyError):
        raise TradeReadError("KIS 수량·금액 필드가 비어 있거나 올바르지 않아요.") from None


def _identity(row, field, start, end):
    code = str(row.get("pdno", "")).strip()
    try:
        day = datetime.strptime(row[field], "%Y%m%d").date()
    except (KeyError, TypeError, ValueError):
        raise TradeReadError("거래일을 확인할 수 없어요.") from None
    if not start <= day <= end or not re.fullmatch("[0-9]{6}", code):
        raise TradeReadError("조회 기간 또는 종목 코드가 일치하지 않아요.")
    return day.isoformat(), code


def reconcile(orders, profits, start: date, end: date):
    """Group only for comparison. Never infer individual fill times from order times."""
    order_keys = {}
    amounts = defaultdict(lambda: [0, 0])
    rows = []
    for row in orders:
        day, ticker = _identity(row, "ord_dt", start, end)
        qty = _number(row, "tot_ccld_qty")
        if not qty:
            continue
        amount = _number(row, "tot_ccld_amt")
        side = {"01": "SELL", "02": "BUY"}.get(row.get("sll_buy_dvsn_cd"))
        order = str(row.get("odno") or "").strip()
        branch = str(row.get("ord_gno_brno") or "").strip()
        if not side or not order.isdigit() or not amount:
            raise TradeReadError("KIS 체결 구분이나 주문 식별자가 불완전해요.")
        key = day, branch, order
        value = ticker, side, qty, amount
        if key in order_keys:
            if order_keys[key] != value:
                raise TradeReadError("같은 주문의 누적 체결량이 달라요. 잠시 후 다시 확인하세요.")
            continue
        order_keys[key] = value
        totals = amounts[day, ticker, side]
        totals[0] += qty
        totals[1] += amount
        rows.append(dict(day=day, ticker=ticker, name=str(row.get("prdt_name") or ticker)[:80],
                         side=side, quantity=str(qty), amount=str(amount), price=str(amount/qty),
                         # Local evidence only. Do not expose order identifiers in API responses.
                         order=[branch, order]))
    realised = defaultdict(lambda: Decimal(0))
    costs = defaultdict(lambda: Decimal(0))
    unknown_cost = set()
    reported = defaultdict(lambda: [0, 0])
    for row in profits:
        day, ticker = _identity(row, "trad_dt", start, end)
        qty = _number(row, "sll_qty")
        if not qty:
            continue
        amount = _number(row, "sll_amt")
        reported[day, ticker, "SELL"][0] += qty
        reported[day, ticker, "SELL"][1] += amount
        realised[day, ticker] += _number(row, "rlzt_pfls", signed=True, integer=False)
        if any(row.get(k) in ("", None) for k in ("fee", "tl_tax")):
            unknown_cost.add((day, ticker))
        else:
            costs[day, ticker] += _number(row, "fee") + _number(row, "tl_tax")
    if reported != {k: v for k, v in amounts.items() if k[2] == "SELL"}:
        raise TradeReadError("체결 내역과 증권사 손익의 매도 수량·금액이 달라요. 정산 후 다시 확인하세요.")
    # One P&L per stock/day. Do not apportion it to separate orders.
    for (day, ticker), pnl in realised.items():
        rows.append(dict(day=day, ticker=ticker, side="RESULT", pnl=str(pnl),
                         cost=None if (day, ticker) in unknown_cost else str(costs[day, ticker])))
    return rows


def read_trades(settings, start, end, *, client=None, token=None):
    cfg = validate_account_settings(settings)
    if normalize_environment(cfg.kis_env) != "real":
        raise TradeReadError("실계좌에만 체결 내역을 연결할 수 있어요.")
    headers = {"authorization": "Bearer " + (token or get_access_token(cfg).access_token),
               "appkey": cfg.kis_app_key, "appsecret": cfg.kis_app_secret, "custtype": "P",
               "content-type": "application/json; charset=utf-8"}
    http = client if client is not None else httpx.Client(timeout=12, trust_env=False)
    def fetch(name, tr_id, extra):
        params = dict(CANO=cfg.kis_account_no, ACNT_PRDT_CD=cfg.kis_account_product_code,
                      INQR_STRT_DT=start.strftime("%Y%m%d"), INQR_END_DT=end.strftime("%Y%m%d"),
                      PDNO="", CTX_AREA_FK100="", CTX_AREA_NK100="", **extra)
        seen, rows = set(), []
        for page in range(50):
            if page or name == "inquire-period-trade-profit":
                time.sleep(.15)
            resp = http.get(base_url(cfg.kis_env) + "/uapi/domestic-stock/v1/trading/" + name,
                            params=params, headers={**headers, "tr_id": tr_id, "tr_cont": "N" if page else ""})
            if resp.status_code != 200:
                raise TradeReadError("KIS 체결 조회 실패 · API 연결과 계좌 설정을 확인하세요.")
            body = resp.json()
            if not isinstance(body, dict) or str(body.get("rt_cd")) != "0":
                raise TradeReadError("KIS 조회 거절 · 계좌 권한과 조회 기간을 확인하세요.")
            items = body.get("output1")
            if not isinstance(items, list) or any(not isinstance(r, dict) for r in items):
                raise TradeReadError("KIS 거래 목록이 불완전해요.")
            rows.extend(items)
            cont = resp.headers.get("tr_cont", "").strip().upper()
            if cont in {"", "D", "E"}:
                return rows
            cursor = tuple(str(body.get(k) or "") for k in ("ctx_area_fk100", "ctx_area_nk100"))
            if cont not in {"M", "F"} or cursor in seen or not any(v.strip() for v in cursor):
                raise TradeReadError("KIS 연속 조회가 끊겼어요. 기간을 줄여 다시 시도하세요.")
            seen.add(cursor)
            params.update(CTX_AREA_FK100=cursor[0], CTX_AREA_NK100=cursor[1])
        raise TradeReadError("체결 내역이 많아요. 조회 기간을 줄여 주세요.")
    try:
        orders = fetch("inquire-daily-ccld", "TTTC0081R", dict(
            SLL_BUY_DVSN_CD="00", CCLD_DVSN="01", INQR_DVSN="01", INQR_DVSN_3="00",
            ORD_GNO_BRNO="", ODNO="", INQR_DVSN_1="", EXCG_ID_DVSN_CD="ALL"))
        profits = fetch("inquire-period-trade-profit", "TTTC8715R", dict(SORT_DVSN="00", CBLC_DVSN="00"))
        return reconcile(orders, profits, start, end)
    finally:
        if client is None:
            http.close()
