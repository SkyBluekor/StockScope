"""P2 interactive company reference, outside pinned Scanner dependencies.

No historical revision reconstruction, persistent storage or external AI.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import re
from typing import Any
from zoneinfo import ZoneInfo

from app.core.stock_code import normalize_stock_code
from app.market.providers.base import ProviderError
from app.market.providers.dart_disclosure_p6e import fetch_bounded_disclosures


def observed_at() -> str:
    return datetime.now(timezone.utc).isoformat()


def kst_today() -> date:
    return datetime.now(ZoneInfo("Asia/Seoul")).date()


def parse_day(value: Any) -> date:
    raw = str(value or "")
    if not re.fullmatch(r"\d{8}|\d{4}-\d{2}-\d{2}", raw):
        raise ValueError("INVALID_REFERENCE_DATE")
    return date.fromisoformat(raw)


def validate_company(company: dict, code: str, corp_code: str, market: str) -> dict:
    """Use identifiers, never company name, to authorize the reference."""
    if (not isinstance(company, dict) or not re.fullmatch(r"\d{8}", corp_code)
            or company.get("corp_code") != corp_code
            or str(company.get("stock_code") or "").strip().upper() != code):
        raise ProviderError("COMPANY_IDENTITY_MISMATCH")
    expected = {"KOSPI": "Y", "KOSDAQ": "K"}.get(market)
    if expected is None or company.get("corp_class") != expected:
        raise ProviderError("COMPANY_MARKET_UNVERIFIED_OR_MISMATCH")
    return company


class VerifiedCompanyDart:
    """Per interactive analysis adapter; existing transport/other methods reused."""
    def __init__(self, base, code: str, market: str):
        self.base = base
        self.code = normalize_stock_code(code)
        self.market = market
        self._company = None
        self._corp = None

    def __getattr__(self, name):
        return getattr(self.base, name)

    async def resolve_corp_code(self, stock_code):
        if normalize_stock_code(stock_code) != self.code:
            raise ProviderError("COMPANY_STOCK_SCOPE_MISMATCH")
        if self._corp is None:
            corp = await self.base.resolve_corp_code(self.code)
            company = await self.base.company(corp)
            self._company = validate_company(company, self.code, corp, self.market)
            self._corp = corp
        return self._corp

    async def company(self, corp_code):
        if corp_code != await self.resolve_corp_code(self.code):
            raise ProviderError("COMPANY_SCOPE_MISMATCH")
        return dict(self._company)

    async def company_by_stock_code(self, stock_code):
        return await self.company(await self.resolve_corp_code(stock_code))


async def company_reference(dart, code: str, market: str, days: int = 60,
                            *, today: date | None = None) -> tuple[dict, dict, dict]:
    """Independent current-reference lookup; DART failure never erases KRX."""
    current = today or kst_today()
    begin = current - timedelta(days=days)
    blank = {"provider": "OpenDART", "corp_code": None, "stock_code": None,
             "corp_name": None}
    disclosures = {"provider": "OpenDART", "corp_code": "", "begin_date": begin.isoformat(),
                   "end_date": current.isoformat(), "count": 0, "rows": []}
    evidence = {
        "mode": "CURRENT_REFERENCE_ONLY", "identity_status": "UNAVAILABLE",
        "disclosure_status": "NOT_CHECKED", "reason": None, "disclosure_reason": None,
        "observed_at": None, "historical_identity_verified": False,
        "point_in_time_verified": False, "published_time_quality": "DATE_ONLY",
        "source": "OpenDART",
    }
    try:
        verified = VerifiedCompanyDart(dart, code, market)
        company = await verified.company_by_stock_code(code)
    except (ProviderError, ValueError, TypeError, KeyError, OSError) as exc:
        evidence["reason"] = ("COMPANY_IDENTITY_UNVERIFIED" if str(exc).startswith("COMPANY_")
                              else "COMPANY_LOOKUP_UNAVAILABLE")
        return blank, disclosures, evidence
    evidence.update(identity_status="CURRENT_IDENTITY_MATCHED", observed_at=observed_at())
    corp = company["corp_code"]
    try:
        listing = await fetch_bounded_disclosures(dart, corp, begin.isoformat(),
                                                  current.isoformat(), page_count=20, max_pages=1)
        for row in listing["rows"]:
            # The bounded provider validates receipt and corp scope. Reject
            # any contradictory returned stock code as an entire unsafe list.
            returned = str(row.get("stock_code") or "").strip().upper()
            if returned and returned != code:
                raise ProviderError("DISCLOSURE_STOCK_IDENTITY_MISMATCH")
            name = str(row.get("report_name") or "")
            row["revision_status"] = ("CORRECTION_MARKED" if "정정" in name else "UNSPECIFIED")
        disclosures = listing
        evidence["disclosure_status"] = "PARTIAL_PAGE" if listing["truncated"] else "AVAILABLE"
        evidence["disclosures_observed_at"] = observed_at()
    except (ProviderError, ValueError, TypeError, KeyError, OSError):
        evidence["disclosure_status"] = "UNAVAILABLE"
        evidence["disclosure_reason"] = "DISCLOSURE_LOOKUP_OR_IDENTITY_UNAVAILABLE"
        disclosures["corp_code"] = corp
    return company, disclosures, evidence
