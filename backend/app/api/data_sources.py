import asyncio
import json
import os
from datetime import datetime, date, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse

from app.core.config import get_settings
from app.holdings.chart import HoldingsChartError, HoldingsChartService
from app.holdings.chart_prepare import HoldingsChartPrepareError, HoldingsChartPrepareService
from app.market.providers import KrxProvider, OpenDartProvider
from app.market.providers.dart_disclosure_p6e import fetch_bounded_disclosures
from app.event_evidence.dart_ingest_p6f import prepare_disclosure, live_storage_decision
from app.market.providers.base import ProviderError, ProviderNotConfigured
from app.market.service import MarketDataService
from app.market.outlook import breaks, compare
from app.market.company_reference import VerifiedCompanyDart, parse_day
from app.market.financial_reference import ReferenceFundamentalAnalyzer
from app.core.stock_code import normalize_stock_code
from app.strategy.service import StrategyAnalysisService

router = APIRouter(tags=["market-data"])


def _today_kst_iso() -> str:
    return datetime.now(ZoneInfo("Asia/Seoul")).date().isoformat()


def _providers() -> tuple[KrxProvider, OpenDartProvider]:
    settings = get_settings()
    return KrxProvider(settings.krx_api_key), OpenDartProvider(settings.dart_api_key)


def _service() -> MarketDataService:
    krx, dart = _providers()
    return MarketDataService(krx, dart, market_db=_market_store_path())


def _market_store_path() -> Path | None:
    raw = os.getenv("STOCKSCOPE_MARKET_STORE_DB")
    return Path(raw) if raw else None


def _stock_chart_service() -> HoldingsChartService:
    return HoldingsChartService(_market_store_path())


class _PointInTimeDartProxy:
    """Cap legacy DART event queries at an explicit analysis as-of boundary."""

    def __init__(self, base: OpenDartProvider, as_of: str) -> None:
        compact = str(as_of or "").strip().replace("-", "")
        if len(compact) != 8 or not compact.isdigit():
            raise ValueError("as_of는 YYYY-MM-DD 형식이어야 합니다.")
        self._base = base
        self._as_of = compact

    def __getattr__(self, name: str) -> Any:
        return getattr(self._base, name)

    @staticmethod
    def _compact(value: str) -> str:
        return str(value or "").strip().replace("-", "")

    async def disclosures(
        self,
        corp_code: str,
        begin_date: str,
        end_date: str,
        page_count: int = 20,
    ) -> dict[str, Any]:
        end = min(self._compact(end_date), self._as_of)
        begin = min(self._compact(begin_date), end)
        return await self._base.disclosures(
            corp_code,
            begin,
            end,
            page_count,
        )

    async def major_event(
        self,
        path: str,
        corp_code: str,
        begin_date: str,
        end_date: str,
    ) -> dict[str, Any]:
        end = min(self._compact(end_date), self._as_of)
        begin = min(self._compact(begin_date), end)
        return await self._base.major_event(
            path,
            corp_code,
            begin,
            end,
        )

    async def latest_annual_revenue(self, corp_code: str) -> None:
        # The legacy helper has no as-of parameter. Returning no value is safer
        # than mixing a later annual figure into a historical event assessment.
        return None


def _stock_chart_prepare_service() -> HoldingsChartPrepareService:
    settings = get_settings()
    return HoldingsChartPrepareService(
        krx_api_key=settings.krx_api_key,
        market_store_db=_market_store_path(),
    )


def _raise_provider_error(exc: Exception) -> None:
    if isinstance(exc, ProviderNotConfigured):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/providers/status")
async def provider_status() -> dict[str, Any]:
    settings = get_settings()
    return {
        "krx": {"configured": bool(settings.krx_api_key), "role": "시장/일별 시세/지수"},
        "dart": {"configured": bool(settings.dart_api_key), "role": "기업/공시/재무"},
        "kis": {
            "enabled": bool(
                (settings.kis_app_key or "").strip()
                and (settings.kis_app_secret or "").strip()
                and (settings.kis_account_no or "").strip()
                and (settings.kis_account_product_code or "").strip()
            ),
            "role": "실계좌 잔고 · 현재가 · 실시간 시세",
        },
        "real_trading": False,
    }


@router.get("/krx/stocks/{code}/daily")
async def krx_stock_daily(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    bas_date: str | None = Query(default=None, description="생략 시 한국시간 오늘 날짜를 조회합니다."),
) -> dict[str, Any]:
    krx, _ = _providers()
    target_date = bas_date or _today_kst_iso()
    try:
        result = await krx.stock_daily(market, target_date, code)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)
    if result["count"] == 0:
        raise HTTPException(
            status_code=404,
            detail="해당 날짜/시장/종목 데이터가 없습니다. 휴장일이거나 시장 구분이 다를 수 있습니다.",
        )
    return result


@router.get("/krx/stocks/{code}/latest")
async def krx_stock_latest(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    as_of: str | None = Query(default=None),
) -> dict[str, Any]:
    krx, _ = _providers()
    try:
        return await krx.latest_stock_daily(market, code, as_of)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/krx/index/{market}/daily")
async def krx_index_daily(
    market: Literal["KOSPI", "KOSDAQ"],
    bas_date: str | None = Query(default=None, description="생략 시 한국시간 오늘 날짜를 조회합니다."),
) -> dict[str, Any]:
    krx, _ = _providers()
    target_date = bas_date or _today_kst_iso()
    try:
        return await krx.index_daily(market, target_date)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/market/snapshot")
async def market_snapshot(as_of: str | None = Query(default=None)) -> dict[str, Any]:
    try:
        return await _service().market_snapshot(as_of)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/market/dashboard")
async def market_dashboard(
    as_of: str | None = Query(default=None),
    saved_only: bool = False,
) -> dict[str, Any]:
    try:
        service = _service()
        if saved_only:
            return await service.market_dashboard(as_of, saved_only=True)
        return await service.market_dashboard(as_of)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/market/history")
async def market_history(
    as_of: str | None = Query(default=None),
    points: int = Query(default=7, ge=3, le=12),
) -> dict[str, Any]:
    try:
        return await _service().market_history(as_of, points)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/stocks/{code}/outlook-models")
def outlook_models(code: str, market: Literal["KOSPI", "KOSDAQ"], as_of: date,
                   days: int = Query(ge=5, le=20)) -> dict[str, Any]:
    if days not in (5, 10, 20):
        raise HTTPException(422, "5·10·20거래일만 지원합니다.")
    chart = stock_chart(code, market, "1y")
    cutoff = as_of.isoformat()
    start = max((d for d in chart["session_breaks"] if d <= cutoff), default="")
    rows = [b for b in chart["bars"] if start <= b["date"] <= cutoff]
    if not rows or rows[-1]["date"] != cutoff:
        raise HTTPException(409, "해당 기준일 일봉이 없습니다.")
    prices = tuple(float(b["close"]) for b in rows)
    return {**compare(prices, days), "market": market, "code": code,
            "as_of": cutoff, "price": prices[-1], "days": days}


@router.get("/stocks/{code}/chart")
def stock_chart(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    chart_range: Literal["1m", "3m", "6m", "1y", "3y"] = Query(default="3m", alias="range"),
) -> dict[str, Any]:
    """Read confirmed-EOD OHLCV for any stock already present in Market Store."""
    try:
        chart = _stock_chart_service().load(
            market=market,
            ticker=code,
            chart_range=chart_range,
        ).to_dict()
        if chart_range in ("1y", "3y"):
            chart["session_breaks"] = breaks(chart["bars"])
        return chart
    except HoldingsChartError as exc:
        status = 404 if exc.code in {"HOLD_CHART_STOCK_NOT_FOUND", "HOLD_CHART_CONFIRMED_DATE_NOT_FOUND"} else 400
        raise HTTPException(status_code=status, detail={"code": exc.code, "message": exc.message}) from exc


@router.post("/stocks/{code}/chart/prepare-stream")
async def prepare_stock_chart_stream(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    chart_range: Literal["1m", "3m", "6m", "1y"] = Query(alias="range"),
) -> StreamingResponse:
    """Prepare only the selected stock/range; never runs Scanner ranking."""
    async def event_stream():
        def line(payload: dict[str, Any]) -> str:
            return json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"

        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

        def on_progress(payload: dict[str, Any]) -> None:
            queue.put_nowait({"type": "progress", **payload})

        task = asyncio.create_task(
            _stock_chart_prepare_service().prepare(
                market=market,
                ticker=code,
                chart_range=chart_range,
                progress=on_progress,
            )
        )
        try:
            while not task.done() or not queue.empty():
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=0.15)
                except asyncio.TimeoutError:
                    continue
                yield line(item)

            result = await task
            yield line({"type": "complete", "stage": "complete", "message": result.message, "result": result.to_dict()})
        except HoldingsChartPrepareError as exc:
            payload: dict[str, Any] = {"type": "error", "stage": "error", "code": exc.code, "message": exc.message}
            payload.update(exc.details)
            yield line(payload)

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/dart/company/{corp_code}")
async def dart_company(corp_code: str) -> dict[str, Any]:
    _, dart = _providers()
    try:
        return await dart.company(corp_code)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/dart/corp-code/{stock_code}")
async def dart_corp_code(stock_code: str) -> dict[str, str]:
    _, dart = _providers()
    try:
        return {"stock_code": stock_code, "corp_code": await dart.resolve_corp_code(stock_code)}
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/dart/disclosures/{corp_code}")
async def dart_disclosures(
    corp_code: str,
    begin_date: str = Query(...),
    end_date: str = Query(...),
    page_count: int = Query(default=20, ge=1, le=100),
    max_pages: int = Query(default=1, ge=1, le=5),
) -> dict[str, Any]:
    _, dart = _providers()
    try:
        return (await dart.disclosures(corp_code, begin_date, end_date, page_count)
                if max_pages == 1 else
                await fetch_bounded_disclosures(dart, corp_code, begin_date, end_date,
                                                page_count=page_count, max_pages=max_pages))
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/dart/stocks/{stock_code}/disclosures")
async def dart_stock_disclosures(
    stock_code: str,
    begin_date: str | None = Query(default=None),
    end_date: str | None = Query(default=None),
    page_count: int = Query(default=20, ge=1, le=50),
    max_pages: int = Query(default=2, ge=1, le=3),
    market: Literal["KOSPI", "KOSDAQ"] | None = Query(default=None),
) -> dict[str, Any]:
    """P6-E: bounded live OpenDART listing only, never an EventEvidence write.

    Receipt date is date-only and cannot be used as an earlier as-of signal.
    This endpoint deliberately has no persistence or AI-review options.
    """
    from app.core.stock_code import normalize_stock_code
    today = datetime.now(ZoneInfo("Asia/Seoul")).date()
    try:
        code = normalize_stock_code(stock_code)
        begin = date.fromisoformat(begin_date) if begin_date else today - timedelta(days=29)
        end = date.fromisoformat(end_date) if end_date else today
        if end < begin or end > today or (end - begin).days > 30:
            raise ValueError("공시 조회 기간은 현재까지 최대 31일로 제한합니다.")
        _, dart = _providers()
        corp_code = await dart.resolve_corp_code(code)
        disclosed = await fetch_bounded_disclosures(
            dart, corp_code, begin.isoformat(), end.isoformat(),
            page_count=page_count, max_pages=max_pages,
        )
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)
    checked_rows = []
    for item in disclosed["rows"]:
        upstream_stock = item.get("stock_code")
        if upstream_stock and str(upstream_stock).strip().upper() != code:
            raise HTTPException(status_code=502, detail={
                "code": "P6E_DART_STOCK_IDENTITY_MISMATCH",
                "message": "공시 종목 신원 불일치로 결과를 표시하지 않습니다.",
            })
        checked_rows.append(item)
    observed = datetime.now(timezone.utc).isoformat()
    # This is a non-persisting preview only. The market comes from the UI
    # and is NOT independently proven by this OpenDART API.
    preview = None
    if market is not None:
        valid = 0
        invalid_reasons: dict[str, int] = {}
        for item in checked_rows:
            try:
                prepare_disclosure(
                    item, ticker=code, market=market, corp_code=corp_code,
                    first_seen_at=observed,
                )
                valid += 1
            except ValueError as exc:
                key = str(exc) if str(exc).startswith("P6F_") else "P6F_SOURCE_ROW_INVALID"
                invalid_reasons[key] = invalid_reasons.get(key, 0) + 1
        rights = live_storage_decision()
        preview = {
            "contract_version": rights["contract_version"],
            "validated_metadata_count": valid,
            "invalid_metadata_count": sum(invalid_reasons.values()),
            "reason_counts": invalid_reasons,
            "stock_code": code, "market": market,
            "market_verified_by_source": False,
            "storage_allowed": False, "event_evidence_writes": 0,
            "ai_transmission_allowed": False,
            "status": "PREVIEW_ONLY_NOT_PERSISTED",
        }
    return {
        **disclosed,
        "stock_code": code, "rows": checked_rows,
        "p6f_ingest_preview": preview,
        "fetched_at": observed,
        "source_publication_time_verified": False,
        "time_quality": "DATE_ONLY",
        "event_evidence_storage": "NOT_PERSISTED_RIGHTS_UNVERIFIED",
        "external_ai_transfer": "BLOCKED",
        "model_calls": 0, "db_writes": 0,
    }


@router.get("/stocks/search")
async def stock_search(
    q: str = Query(..., min_length=1, max_length=50),
    market: Literal["KOSPI", "KOSDAQ"] | None = Query(default=None),
    limit: int = Query(default=12, ge=1, le=30),
) -> dict[str, Any]:
    krx, _ = _providers()
    try:
        return await krx.search_stocks(q, market, limit)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/stocks/{code}/context")
async def stock_context(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    as_of: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return await _service().stock_context(code, market, as_of)
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/stocks/{code}/strategy-analysis")
async def stock_strategy_analysis(
    code: str,
    market: Literal["KOSPI", "KOSDAQ"] = "KOSPI",
    as_of: str | None = Query(default=None),
    history_points: int = Query(default=60, ge=20, le=60),
    reference_price: float | None = Query(default=None, gt=0),
    reference_high: float | None = Query(default=None, gt=0),
    reference_low: float | None = Query(default=None, gt=0),
    reference_volume: float | None = Query(default=None, ge=0),
    position_mode: Literal["NOT_HELD", "HOLDING"] = "NOT_HELD",
    average_price: float | None = Query(default=None, gt=0),
    quantity: float | None = Query(default=None, gt=0),
) -> dict[str, Any]:
    krx, dart = _providers()
    try:
        code = normalize_stock_code(code)
        if as_of:
            parse_day(as_of)
        verified_dart = VerifiedCompanyDart(dart, code, market)
        analysis_dart = _PointInTimeDartProxy(verified_dart, as_of) if as_of else verified_dart
        service = StrategyAnalysisService(krx, analysis_dart)
        service.fundamental = ReferenceFundamentalAnalyzer(verified_dart, code=code, market=market,
                                                           explicit_as_of=as_of)
        return await service.analyze(
            code,
            market,
            as_of,
            history_points,
            reference_price,
            reference_high,
            reference_low,
            reference_volume,
            position_mode,
            average_price,
            quantity,
        )
    except (ProviderError, ValueError) as exc:
        _raise_provider_error(exc)


@router.get("/market/gainers")
def saved_gainers(as_of: date | None = None, scope: Literal["ALL","KOSPI","KOSDAQ"] = "ALL"):
    import sqlite3
    from app.backtest.market_store import HistoricalMarketStore
    from app.core.config import PROJECT_ROOT
    from app.market.gainers import gainers

    today = date.fromisoformat(_today_kst_iso())
    market = _market_store_path() or Path(os.getenv("STOCKSCOPE_MARKET_DB") or HistoricalMarketStore._default_db)
    simulation = Path(os.getenv("STOCKSCOPE_SIM_DB") or PROJECT_ROOT / "backend/runtime/simulation/simulation.db")
    try:
        return gainers(market, simulation, min(as_of or today, today), scope)
    except (sqlite3.Error, ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(status_code=503, detail="저장 시세 형식 또는 조회 상태를 확인하세요.") from exc


@router.get("/market/current-themes")
def live_theme_membership():
    import sqlite3
    from app.market.current_themes import current_themes, rotation

    settings = get_settings()
    if not settings.kis_app_key or not settings.kis_app_secret:
        return {"fetched_on": None, "members": {}}
    data = current_themes()
    try:
        leaders = rotation(_screen_store(), data["members"], date.fromisoformat(_today_kst_iso()))
    except (sqlite3.Error, ValueError, KeyError, TypeError, AttributeError):
        leaders = []
    return {**data, "leaders": leaders}


def _screen_store():
    from app.backtest.market_store import HistoricalMarketStore
    return _market_store_path() or Path(os.getenv("STOCKSCOPE_MARKET_DB") or HistoricalMarketStore._default_db)


@router.get("/market/screen-study")
def screen_comparison(market: Literal["KOSPI", "KOSDAQ"], horizon: Literal["1", "5", "10", "20"] = "5",
                      cost_bp: int = Query(30, ge=0, le=500), slip_bp: int = Query(5, ge=0, le=500),
                      capital: int | None = Query(None, ge=1000, le=100000000)):
    import sqlite3
    from app.core.config import PROJECT_ROOT
    from app.market.screen_study import study

    ledger = Path(os.getenv("STOCKSCOPE_SIM_DB") or PROJECT_ROOT / "backend/runtime/simulation/simulation.db")
    try:
        return study(ledger, _screen_store(), market, date.fromisoformat(_today_kst_iso()),
                     int(horizon), cost_bp, slip_bp, capital)
    except (sqlite3.Error, ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(status_code=503, detail="저장 기록 조회 실패") from exc


@router.get("/market/live-discovery")
def live_discovery(market: str, asof: str):
    from app.market.live_review import discover
    if market not in ("ALL", "KOSPI", "KOSDAQ") or len(asof)!=8 or not asof.isascii() or not asof.isdigit():
        raise HTTPException(status_code=422, detail="탐색 범위 오류")
    try:
        return discover(_screen_store(),market,asof)
    except Exception:
        return {"status":"UNAVAILABLE","rows":[]}


@router.get("/market/live-candidate")
async def live_candidate(market: Literal["KOSPI", "KOSDAQ"], code: str, asof: date,
                         strategy: str, policy_hash: str):
    import re
    from app.market.live_candidate import validate_candidate
    from app.strategy.models import StrategyName
    if (not re.fullmatch(r"[0-9]{6}", code) or not re.fullmatch(r"[0-9a-f]{64}", policy_hash)
            or strategy not in {s.value for s in StrategyName if s != StrategyName.NO_TRADE}):
        raise HTTPException(status_code=422, detail="독립 검증 후보 형식 오류")
    try:
        return await validate_candidate(_screen_store(), market, code, asof, strategy, policy_hash)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="독립 전략 검증 자료 미확인") from exc


@router.get("/market/live-review")
def live_review(row: list[str] = Query(min_length=1, max_length=18)):
    import re
    from app.market.live_review import review
    from app.strategy.models import StrategyName

    from datetime import datetime
    requests = []
    seen = set()
    for entry in row:
        match = re.fullmatch(r"(KOSPI|KOSDAQ),([0-9]{6}),([a-z_]{1,40}),([0-9]{8})(?:,([^,]{1,45}))?", entry)
        if (not match or match[2] in seen or match[3] not in
                ({item.value for item in StrategyName if item != StrategyName.NO_TRADE} | {"auto"})):
            raise HTTPException(status_code=422, detail="탐색 후보 형식 오류")
        seen.add(match[2])
        received = match[5]
        if received:
            try:
                stamp = datetime.fromisoformat(received.replace("Z", "+00:00"))
                if not stamp.tzinfo:
                    raise ValueError()
            except ValueError:
                raise HTTPException(status_code=422, detail="시세 수신 시각 오류")
            requests.append((*match.groups()[:4], stamp))
        else:
            requests.append(match.groups()[:4])
    try:
        return review(_screen_store(), requests)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="현재가 재평가 자료 미확인") from exc


@router.get("/market/minutes/{code}")
def review_minutes(code: str):
    from app.market.live_review import frames
    if len(code) != 6 or not code.isascii() or not code.isdigit():
        raise HTTPException(status_code=422, detail="종목 코드 오류")
    try:
        return frames(code)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="분봉 미확인") from exc
