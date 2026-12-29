from __future__ import annotations

import asyncio
import os
import sqlite3
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.holdings.catalog import (
    DEFAULT_HOLDINGS_DB,
    HoldingsCatalog,
    HoldingsCatalogError,
)
from app.watch import WatchService

router = APIRouter(prefix="/watch", tags=["watch"])


def _service() -> WatchService:
    raw = os.getenv("STOCKSCOPE_HOLDINGS_DB")
    path = Path(raw) if raw else DEFAULT_HOLDINGS_DB
    return WatchService(HoldingsCatalog(path))


@router.get("/status")
def watch_status() -> dict[str, object]:
    return _service().get_status()


@router.get("/positions/{position_id}")
def watch_position(position_id: str) -> dict[str, object]:
    return _service().get_position_status(position_id)


@router.get("/notifications")
def watch_notifications(
    limit: int = Query(default=50, ge=1, le=200),
    unread_only: bool = Query(default=False),
) -> dict[str, object]:
    rows = _service().list_notifications(
        limit=limit,
        unread_only=unread_only,
    )
    return {
        "items": rows,
        "count": len(rows),
    }


@router.post("/notifications/{notification_id}/read")
def read_watch_notification(notification_id: str) -> dict[str, object]:
    result = _service().mark_notification_read(notification_id)
    if result is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "WATCH_NOTIFICATION_NOT_FOUND",
                "message": "해당 Watch 알림을 찾을 수 없습니다.",
            },
        )
    return result


class AlertSetting(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    stock_id: str = Field(min_length=1, max_length=120)
    mode: Literal["watch", "held"]
    enabled: bool
    low: int | None = Field(default=None, gt=0, le=1_000_000_000_000)
    high: int | None = Field(default=None, gt=0, le=1_000_000_000_000)


def _alerts(request: Request):
    origin = request.headers.get("origin")
    local = {"127.0.0.1", "localhost", "::1"}
    try:
        host = request.url.hostname
        source = urlsplit(origin) if origin else None
    except ValueError:
        raise HTTPException(403, "요청 주소가 올바르지 않습니다.") from None
    if (
        not request.client
        or request.client.host not in local
        or host not in local
        or (
            source
            and (source.scheme not in {"http", "https"} or source.hostname not in local)
        )
    ):
        raise HTTPException(403, "로컬 StockScope에서만 사용할 수 있어요.")
    alerts = getattr(request.app.state, "price_alerts", None)
    if not alerts:
        raise HTTPException(503, "가격 알림 서버를 확인하세요.")
    return alerts


@router.get("/price-alerts")
async def price_alerts(
    request: Request, response: Response, after: str = Query("", max_length=40)
):
    response.headers["Cache-Control"] = "no-store"
    return await _alerts(request).snapshot(after)


@router.put("/price-alerts")
async def price_alert_setting(payload: AlertSetting, request: Request):
    alerts = _alerts(request)
    if payload.mode == "watch" and payload.enabled:
        if not payload.low or not payload.high or payload.high < payload.low:
            raise HTTPException(422, "진입 하한가와 상한가를 순서대로 입력하세요.")
    elif payload.low is not None or payload.high is not None:
        raise HTTPException(422, "관심 종목의 가격대만 직접 지정할 수 있어요.")
    try:
        await alerts.configure(**payload.model_dump())
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    except (HoldingsCatalogError, sqlite3.Error):
        raise HTTPException(409, "보유 종목과 알림 저장소를 확인하세요.") from None
    return await alerts.snapshot()


@router.post("/price-alerts/{seq}/read")
async def read_price_alert(seq: int, request: Request, through: bool = False):
    alerts = _alerts(request)
    await asyncio.to_thread(alerts.store.mark, seq, through)
    alerts.notify()
    return await alerts.snapshot()


class VisibleAlerts(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    seqs: list[int] = Field(max_length=100)


@router.post("/price-alerts/visible")
async def visible_alerts(payload: VisibleAlerts, request: Request):
    from datetime import datetime
    alerts = _alerts(request)
    events, _ = await asyncio.to_thread(alerts.store.inbox)
    now = alerts.clock()
    ids = set(payload.seqs)
    # Acknowledge only recent existing records; no stored user input or prices.
    matched = [(e["seq"], datetime.fromisoformat(e["observed"])) for e in events if e["seq"] in ids]
    alerts.diagnostics.acknowledge([(seq, ts) for seq, ts in matched
                                   if 0 <= (now-ts).total_seconds() <= 60], now)
    return {"status": "OK"}
