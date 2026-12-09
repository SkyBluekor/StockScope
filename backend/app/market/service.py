from __future__ import annotations

import asyncio
import json
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import fmean
from typing import Any
from zoneinfo import ZoneInfo

from app.backtest.market_store import HistoricalMarketStore
from app.core.stock_code import normalize_stock_code
from app.market.providers import KrxProvider, OpenDartProvider
from app.market.providers.base import ProviderError
from app.market.company_reference import company_reference


class MarketDataService:
    def __init__(self, krx: KrxProvider, dart: OpenDartProvider, *, market_db: Path | None = None) -> None:
        self.krx = krx
        self.dart = dart
        self.market_db = market_db or HistoricalMarketStore._default_db

    def _saved_market(self, as_of: str | None, *, points: int = 1) -> dict[str, Any]:
        today = datetime.now(ZoneInfo("Asia/Seoul")).date()
        requested = today
        if as_of is not None:
            compact = as_of.strip().replace("-", "")
            if len(compact) != 8 or not compact.isdigit():
                raise ValueError("기준일자는 YYYY-MM-DD 또는 YYYYMMDD 형식이어야 합니다.")
            requested = datetime.strptime(compact, "%Y%m%d").date()
        requested_dd = requested.strftime("%Y%m%d")
        cutoff = min(requested, today).strftime("%Y%m%d")
        result = {}
        try:
            uri = self.market_db.resolve().as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True)) as conn:
                conn.execute("BEGIN")
                for scope in ("KOSPI", "KOSDAQ"):
                    rows = conn.execute(
                        """SELECT i.bas_dd, i.row_json FROM main_index_daily i
                           JOIN day_status ds USING (market, bas_dd)
                           WHERE i.market=? AND i.bas_dd<=? AND ds.kind='index' AND ds.status='data'
                             AND EXISTS (SELECT 1 FROM day_status s WHERE s.market=i.market AND
                                 s.bas_dd=i.bas_dd AND s.kind='stock' AND s.status='data')
                             AND EXISTS (SELECT 1 FROM stock_daily s WHERE s.market=i.market AND s.bas_dd=i.bas_dd)
                           ORDER BY i.bas_dd DESC LIMIT ?""", (scope, cutoff, points),
                    ).fetchall()
                    if not rows:
                        raise ProviderError(f"{scope}에 저장된 확정 일봉이 없습니다.")
                    day = rows[0][0]
                    indices = [{**json.loads(raw), "date": day_key} for day_key, raw in reversed(rows)]
                    stocks = [json.loads(raw) for (raw,) in conn.execute(
                        "SELECT row_json FROM stock_daily WHERE market=? AND bas_dd=? ORDER BY stock_code",
                        (scope, day),
                    )] if points == 1 else []
                    result[scope] = ({"date": day, "requested_date": requested_dd,
                                      "fallback_used": day != requested_dd, "main_index": indices[-1],
                                      "rows": indices}, {"date": day, "rows": stocks})
        except (sqlite3.Error, TypeError, ValueError) as exc:
            raise ProviderError("저장된 시장 일봉을 읽지 못했습니다.") from exc
        return result

    async def stock_context(
        self,
        code: str,
        market: str,
        as_of: str | None = None,
        disclosure_days: int = 60,
    ) -> dict[str, Any]:
        code = normalize_stock_code(code)
        stock_task = self.krx.latest_stock_daily(market, code, as_of)
        index_task = self.krx.latest_index_daily(market, as_of)
        company_task = company_reference(self.dart, code, market.upper(), disclosure_days)

        stock_result, index_result, company_result = await asyncio.gather(
            stock_task, index_task, company_task,
        )
        company, disclosures, company_evidence = company_result

        return {
            "code": code,
            "market": market.upper(),
            "real_trading": False,
            "data_date": stock_result["date"],
            "requested_date": stock_result.get("requested_date"),
            "fallback_used": stock_result.get("fallback_used", False),
            "stock": stock_result["rows"][0],
            "market_index": index_result.get("main_index"),
            "company": company,
            "disclosures": disclosures,
            "company_reference": company_evidence,
            "sources": {
                "price": "KRX",
                "index": "KRX",
                "company": "OpenDART",
                "disclosures": "OpenDART",
            },
        }

    async def market_snapshot(self, as_of: str | None = None) -> dict[str, Any]:
        kospi, kosdaq = await asyncio.gather(
            self.krx.latest_index_daily("KOSPI", as_of),
            self.krx.latest_index_daily("KOSDAQ", as_of),
        )
        return {
            "real_trading": False,
            "requested_date": kospi.get("requested_date"),
            "kospi": {
                "data_date": kospi["date"],
                "fallback_used": kospi.get("fallback_used", False),
                "index": kospi.get("main_index"),
            },
            "kosdaq": {
                "data_date": kosdaq["date"],
                "fallback_used": kosdaq.get("fallback_used", False),
                "index": kosdaq.get("main_index"),
            },
        }

    @staticmethod
    def _breadth(rows: list[dict[str, Any]]) -> dict[str, Any]:
        valid = [row for row in rows if row.get("change_rate") is not None]
        up = sum(1 for row in valid if float(row["change_rate"]) > 0)
        down = sum(1 for row in valid if float(row["change_rate"]) < 0)
        flat = len(valid) - up - down
        total = len(valid)
        up_ratio = (up / total) if total else 0.0
        avg_abs_move = (
            fmean(abs(float(row["change_rate"])) for row in valid) if valid else 0.0
        )
        return {
            "total": total,
            "up": up,
            "down": down,
            "flat": flat,
            "up_ratio": round(up_ratio, 4),
            "avg_abs_change_rate": round(avg_abs_move, 3),
        }

    @staticmethod
    def _volatility_label(avg_abs_move: float) -> str:
        if avg_abs_move >= 4.0:
            return "높음"
        if avg_abs_move >= 2.0:
            return "보통"
        return "낮음"

    @staticmethod
    def _market_regime(
        kospi_rate: float,
        kosdaq_rate: float,
        up_ratio: float,
    ) -> tuple[str, str]:
        index_rate = (kospi_rate + kosdaq_rate) / 2
        if index_rate >= 0.8 and up_ratio >= 0.60:
            return "강한 상승", "지수와 시장 폭이 함께 강한 상승 흐름입니다."
        if index_rate >= 0.2 and up_ratio >= 0.52:
            return "상승 우세", "상승 종목 비중과 주요 지수가 대체로 우호적입니다."
        if index_rate <= -0.8 and up_ratio <= 0.40:
            return "강한 하락", "지수 하락과 하락 종목 확산이 동시에 나타나고 있습니다."
        if index_rate <= -0.2 and up_ratio <= 0.48:
            return "하락 우세", "하락 종목 비중이 높아 공격적인 진입에는 주의가 필요합니다."
        return "혼조 / 중립", "지수와 시장 폭의 방향이 뚜렷하지 않아 선별 접근이 필요한 구간입니다."

    @staticmethod
    def _top_turnover(rows: list[dict[str, Any]], limit: int = 8) -> list[dict[str, Any]]:
        eligible = [
            row
            for row in rows
            if row.get("trade_value") is not None
            and row.get("close") is not None
            and row.get("code")
        ]
        eligible.sort(key=lambda row: int(row.get("trade_value") or 0), reverse=True)
        return eligible[:limit]

    @staticmethod
    def _strong_groups(index_rows: list[dict[str, Any]], main_name: str, limit: int = 4) -> list[dict[str, Any]]:
        candidates = [
            row
            for row in index_rows
            if row.get("name")
            and str(row.get("name")).upper() != main_name.upper()
            and row.get("change_rate") is not None
            and float(row.get("change_rate") or 0) > 0
        ]

        sector_like = [
            row for row in candidates
            if "업종" in str(row.get("class") or "")
            or "산업" in str(row.get("class") or "")
        ]
        pool = sector_like if sector_like else candidates
        pool.sort(key=lambda row: float(row.get("change_rate") or 0), reverse=True)
        return [
            {
                "name": row.get("name"),
                "change_rate": row.get("change_rate"),
                "class": row.get("class"),
                "kind": "업종" if sector_like else "지수",
            }
            for row in pool[:limit]
        ]

    async def market_dashboard(
        self,
        as_of: str | None = None,
        *,
        saved_only: bool = False,
    ) -> dict[str, Any]:
        from_store = saved_only
        if saved_only:
            saved = await asyncio.to_thread(self._saved_market, as_of)
            (kospi_index, kospi_stocks), (kosdaq_index, kosdaq_stocks) = saved["KOSPI"], saved["KOSDAQ"]
        else:
            try:
                kospi_index, kosdaq_index = await asyncio.gather(
                    self.krx.latest_index_daily("KOSPI", as_of),
                    self.krx.latest_index_daily("KOSDAQ", as_of),
                )
                kospi_stocks, kosdaq_stocks = await asyncio.gather(
                    self.krx.stock_daily("KOSPI", kospi_index["date"]),
                    self.krx.stock_daily("KOSDAQ", kosdaq_index["date"]),
                )
            except ProviderError as provider_error:
                try:
                    saved = await asyncio.to_thread(self._saved_market, as_of)
                except ProviderError:
                    raise provider_error
                (kospi_index, kospi_stocks), (kosdaq_index, kosdaq_stocks) = saved["KOSPI"], saved["KOSDAQ"]
                from_store = True

        kospi_date = kospi_index["date"]
        kosdaq_date = kosdaq_index["date"]

        kospi_main = kospi_index.get("main_index") or {}
        kosdaq_main = kosdaq_index.get("main_index") or {}
        # An all-market statistic is meaningful only for the same complete
        # session. Keep independently dated market references available.
        market_sessions = {}
        for scope, index, stocks in (
            ("KOSPI", kospi_index, kospi_stocks),
            ("KOSDAQ", kosdaq_index, kosdaq_stocks),
        ):
            main = index.get("main_index") or {}
            stock_date = stocks.get("date")
            rows = stocks.get("rows") or []
            date_aligned = bool(index.get("date") and stock_date == index["date"])
            local_breadth = self._breadth(rows) if date_aligned else None
            usable = bool(date_aligned and main.get("close") is not None
                          and main.get("change_rate") is not None and local_breadth
                          and local_breadth["total"] > 0)
            market_sessions[scope] = {
                "index_date": index.get("date"),
                "stock_date": stock_date,
                "status": "READY" if usable else "INCOMPLETE_OR_UNALIGNED",
                "fallback_used": bool(index.get("fallback_used")),
                "breadth": local_breadth if usable else None,
                "source": "저장된 KRX 일봉" if from_store else "KRX",
            }
        aggregate_available = (
            kospi_date == kosdaq_date
            and all(item["status"] == "READY" for item in market_sessions.values())
        )
        all_stocks = kospi_stocks["rows"] + kosdaq_stocks["rows"] if aggregate_available else []
        breadth = self._breadth(all_stocks)

        kospi_rate = float(kospi_main.get("change_rate") or 0)
        kosdaq_rate = float(kosdaq_main.get("change_rate") or 0)
        regime, regime_note = self._market_regime(
            kospi_rate,
            kosdaq_rate,
            float(breadth["up_ratio"]),
        )

        volatility = self._volatility_label(float(breadth["avg_abs_change_rate"]))
        strong_groups = self._strong_groups(kospi_index["rows"], "KOSPI", 3)
        strong_groups += self._strong_groups(kosdaq_index["rows"], "KOSDAQ", 2)
        strong_groups.sort(key=lambda row: float(row.get("change_rate") or 0), reverse=True)
        strong_groups = strong_groups[:4]

        top_turnover = self._top_turnover(all_stocks, 8)

        if not aggregate_available:
            regime = "판단 보류"
            regime_note = ("두 시장의 거래일 또는 종목·지수 자료가 일치하지 않아 "
                           "통합 시장 상태를 판단하지 않습니다.")
            volatility = "확인 불가"
            strong_groups = []
        summary_parts = [regime_note]
        if aggregate_available:
            summary_parts.append(
                f"상승 종목은 {breadth['up']}개, 하락 종목은 {breadth['down']}개로 집계됐습니다."
            )
        if strong_groups:
            names = ", ".join(str(item["name"]) for item in strong_groups[:3])
            summary_parts.append(f"상대적으로 강한 지수/업종 그룹은 {names}입니다.")
        summary_parts.append(
            "전략 추천 점수는 아직 전략 엔진 검증 전이므로 표시하지 않습니다."
        )

        requested_date = str(kospi_index.get("requested_date") or "")
        data_date = min(kospi_date, kosdaq_date)
        fallback_used = bool(
            kospi_index.get("fallback_used") or kosdaq_index.get("fallback_used")
        )
        if from_store:
            freshness_message = (
                "이 PC에 저장된 확정 일봉입니다. 최신 KRX 조회 결과와 구분합니다."
                if saved_only else
                "KRX 연결을 확인할 수 없어 이 PC에 저장된 확정 일봉을 표시합니다."
            )
            freshness_status = "FALLBACK"
        elif fallback_used:
            requested_label = (
                f"{requested_date[:4]}.{requested_date[4:6]}.{requested_date[6:8]}"
                if len(requested_date) == 8 else requested_date
            )
            data_label = (
                f"{data_date[:4]}.{data_date[4:6]}.{data_date[6:8]}"
                if len(data_date) == 8 else data_date
            )
            freshness_message = (
                f"KRX에 {requested_label} 확정 데이터가 현재 없어 "
                f"최근 확인 가능한 거래일인 {data_label} 데이터를 사용 중입니다. "
                "장 마감 후 게시 지연 또는 휴장일일 수 있습니다."
            )
            freshness_status = "FALLBACK"
        else:
            freshness_message = "요청한 날짜의 KRX 확정 데이터를 사용하고 있습니다."
            freshness_status = "CONFIRMED"

        return {
            "real_trading": False,
            "data_date": data_date,
            "requested_date": requested_date,
            "fallback_used": fallback_used,
            "data_freshness": {
                "status": freshness_status,
                "message": freshness_message,
                "requested_date": requested_date,
                "data_date": data_date,
                "kospi_data_date": kospi_date,
                "kosdaq_data_date": kosdaq_date,
                "aggregate_available": aggregate_available,
                "aggregate_reason": None if aggregate_available else (
                    "MARKET_DATE_MISMATCH" if kospi_date != kosdaq_date else "MARKET_EVIDENCE_INCOMPLETE"
                ),
                "retry_note": ("최신 KRX 조회 전 저장 자료입니다." if saved_only else
                               "시세 기준일과 데이터 연결 설정을 확인하세요." if from_store else
                               "당일 KRX 빈 응답은 5분만 임시 보관하고 이후 다시 확인합니다."),
            },
            "market_sessions": market_sessions,
            "market": {
                "regime": regime,
                "volatility_proxy": volatility,
                "volatility_note": "당일 종목 등락률 절대값 평균을 이용한 초기 프록시입니다.",
                "breadth": breadth,
            },
            "indices": {
                "kospi": kospi_main,
                "kosdaq": kosdaq_main,
            },
            "history": {
                "kospi": [],
                "kosdaq": [],
            },
            "strong_groups": strong_groups,
            "top_turnover": top_turnover,
            "summary": " ".join(summary_parts),
            "sources": {
                "indices": "KRX",
                "breadth": "KRX",
                "turnover": "KRX",
                "summary": "StockScope rule-based summary",
            },
        }
    async def market_history(
        self,
        as_of: str | None = None,
        points: int = 7,
    ) -> dict[str, Any]:
        """Load chart history separately so the main dashboard can render first."""
        try:
            kospi, kosdaq = await asyncio.gather(
                self.krx.index_history("KOSPI", as_of, points),
                self.krx.index_history("KOSDAQ", as_of, points),
            )
            if kospi and kosdaq:
                return {"real_trading": False, "kospi": kospi, "kosdaq": kosdaq}
        except ProviderError:
            kospi, kosdaq = [], []
        try:
            saved = await asyncio.to_thread(self._saved_market, as_of, points=points)
        except ProviderError:
            pass
        else:
            kospi, kosdaq = saved["KOSPI"][0]["rows"], saved["KOSDAQ"][0]["rows"]
        return {
            "real_trading": False,
            "kospi": kospi,
            "kosdaq": kosdaq,
        }

