"""P2 current financial references using the existing calculation engine.

Strict identifier/receipt checks, one statement basis per comparison, and
conservative explicit historical date filtering. Receipt date is not proof
of original publication time or historical revision availability.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from typing import Any

from app.market.company_reference import parse_day, observed_at, kst_today, validate_company
from app.market.fundamental import FundamentalAnalyzer
from app.market.providers.base import ProviderError


def statement_reference(rows: list, corp: str, year: int, report: str, basis: str,
                        *, cutoff=None, today=None) -> dict:
    if not isinstance(rows, list) or not rows:
        raise ValueError("STATEMENT_ROWS_UNAVAILABLE")
    receipts = set()
    for row in rows:
        if (not isinstance(row, dict) or str(row.get("corp_code") or "") != corp
                or str(row.get("bsns_year") or "") != str(year)
                or str(row.get("reprt_code") or "") != report
                or (row.get("fs_div") and row["fs_div"] != basis)):
            raise ValueError("STATEMENT_IDENTITY_MISMATCH")
        receipt = str(row.get("rcept_no") or "")
        if not re.fullmatch(r"\d{14}", receipt):
            raise ValueError("STATEMENT_RECEIPT_UNAVAILABLE")
        receipts.add(receipt)
    if len(receipts) != 1:
        raise ValueError("STATEMENT_MIXED_REVISIONS")
    receipt = next(iter(receipts))
    day = parse_day(receipt[:8])
    if day > (today or kst_today()) or (cutoff is not None and day >= cutoff):
        raise ValueError("STATEMENT_RECEIPT_OUTSIDE_REFERENCE_WINDOW")
    return {
        "corp_code": corp, "business_year": year, "report_code": report,
        "fs_div": basis, "receipt_no": receipt, "receipt_date": day.isoformat(),
        "receipt_date_source": "RECEIPT_NUMBER_DATE_PREFIX",
        "viewer_url": f"https://dart.fss.or.kr/dsaf001/main.do?rcpNo={receipt}",
        "observed_at": observed_at(),
        "content_hash": hashlib.sha256(json.dumps(rows, ensure_ascii=False,
            sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest(),
        "revision_status": "CURRENT_RESPONSE_REVISION_ONLY",
        "point_in_time_verified": False,
    }


class ReferenceFundamentalAnalyzer(FundamentalAnalyzer):
    """Interactive stock-detail only; pinned Scanner/Holdings remain unchanged."""
    def __init__(self, dart, *, code: str, market: str, explicit_as_of: str | None = None):
        super().__init__(dart)
        self.code = code
        self.market = market
        self.cutoff = parse_day(explicit_as_of) if explicit_as_of else None
        self.today = kst_today()
        self.basis = None
        self.cache: dict[tuple, dict | None] = {}
        self.references: dict[tuple, dict] = {}
        self.rejected: dict[tuple, str] = {}
        self.annual_years: set[int] = set()
        self.base_year = None

    async def _fetch(self, corp, year, report, basis):
        key = (corp, year, report, basis)
        if key in self.cache:
            return self.cache[key]
        # Fresh request for this interactive analysis, not the process-lifetime
        # statement cache. Each unique statement is read at most once here.
        try:
            payload = await self.dart._get("fnlttSinglAcntAll.json", {
                "corp_code": corp, "bsns_year": str(year), "reprt_code": report, "fs_div": basis,
            })
            rows = payload.get("list")
            ref = statement_reference(rows, corp, year, report, basis,
                                      cutoff=self.cutoff, today=self.today)
            self.references[key] = ref
            result = {"provider": "OpenDART", "corp_code": corp, "business_year": year,
                      "report_code": report, "fs_div": basis, "rows": rows}
        except (ProviderError, ValueError, TypeError, KeyError, OSError) as exc:
            self.rejected[key] = str(exc) if isinstance(exc, ValueError) else "SOURCE_UNAVAILABLE"
            result = None
        self.cache[key] = result
        return result

    async def _load_report(self, corp_code, business_year, report_code):
        if self.basis is None:
            return None
        if report_code == "11011" and business_year < self.base_year and business_year not in self.annual_years:
            return None
        return await self._fetch(corp_code, business_year, report_code, self.basis)

    def _evidence(self, reason=None):
        return {
            "mode": "CURRENT_REFERENCE_ONLY", "source": "OpenDART",
            "point_in_time_verified": False, "historical_identity_verified": False,
            "explicit_as_of": self.cutoff.isoformat() if self.cutoff else None,
            "observed_at": observed_at(), "statement_basis": self.basis,
            "status": "AVAILABLE_REFERENCE" if not reason else "UNAVAILABLE",
            "reason": reason, "rejected_statement_count": len(self.rejected),
            "statements": [], "latest_statement": None,
        }

    async def analyze(self, stock_code, *, eod_price, reference_price, listed_shares,
                      market_cap, as_of, company=None):
        def unavailable(reason):
            return {**self.unavailable(reason), "reference_evidence": self._evidence(reason)}

        try:
            corp = await self.dart.resolve_corp_code(stock_code)
            verified = validate_company(await self.dart.company(corp), self.code, corp, self.market)
            if company:
                validate_company(company, self.code, corp, self.market)
            if str(verified.get("fiscal_month") or "").zfill(2) != "12":
                return unavailable("12월 결산 기업 외에는 회계기간 매핑 검증이 필요합니다.")
            basis_day = parse_day(as_of)
            if basis_day > self.today or (self.cutoff and self.cutoff > self.today):
                return unavailable("재무 참고 기준일이 유효하지 않습니다.")
            self.base_year = basis_day.year
            years = list(range(self.base_year-1, self.base_year-6, -1))
            # Try coherent CFS history first. OFS is a whole-analysis fallback,
            # never substituted into just one year or an interim comparator.
            for basis in ("CFS", "OFS"):
                results = await asyncio.gather(*(self._fetch(corp, y, "11011", basis) for y in years))
                valid = [y for y, result in zip(years, results) if result is not None]
                if valid:
                    self.basis = basis
                    self.annual_years = {valid[0]}
                    for y in range(valid[0]-1, years[-1]-1, -1):
                        if y not in valid:
                            break
                        self.annual_years.add(y)
                    break
            if self.basis is None:
                return unavailable("기업 식별·접수일이 확인된 동일 기준 연간 재무제표가 없습니다.")
            result = await super().analyze(stock_code, eod_price=eod_price, reference_price=reference_price,
                listed_shares=listed_shares, market_cap=market_cap, as_of=as_of, company=verified)
            if not result.get("available"):
                return {**result, "reference_evidence": self._evidence("재무 계산 자료 부족")}
            latest = result["latest_report"]
            used = {(int(y["year"]), "11011") for y in result["years"]}
            used.add((int(latest["business_year"]), latest["report_code"]))
            prior = result.get("prior_same_period")
            if prior:
                used.add((int(prior["year"]), prior["report_code"]))
            evidence = self._evidence()
            evidence["statements"] = [self.references[(corp,y,r,self.basis)] for y,r in sorted(used)
                                      if (corp,y,r,self.basis) in self.references]
            evidence["latest_statement"] = self.references.get(
                (corp,int(latest["business_year"]),latest["report_code"],self.basis))
            if not evidence["latest_statement"]:
                return unavailable("최신 재무제표의 접수 근거를 연결할 수 없습니다.")
            return {**result, "reference_evidence": evidence}
        except (ProviderError, ValueError, TypeError, KeyError, OSError):
            return unavailable("기업 또는 재무 원천 식별 검증 실패")
