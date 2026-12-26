from datetime import date
import pytest
from app.market.company_reference import company_reference, VerifiedCompanyDart
from app.market.financial_reference import statement_reference, ReferenceFundamentalAnalyzer
from app.market.providers.base import ProviderError
from app.market.service import MarketDataService


class Dart:
    def __init__(self, bad=False, ofs=False):
        self.bad = bad
        self.ofs = ofs
        self.calls = []
    async def resolve_corp_code(self, code):
        return "00126380"
    async def company(self, corp):
        return {"corp_code":corp, "stock_code":"000660" if self.bad else "005930",
                "corp_class":"Y", "corp_name":"같은 이름", "fiscal_month":"12"}
    async def _get(self, path, params):
        self.calls.append((path,params))
        if path == "list.json":
            return {"total_page":2,"total_count":21,"list":[{"corp_code":"00126380",
                    "stock_code":"005930","rcept_no":"20261202000001","rcept_dt":"20261202",
                    "report_nm":"[기재정정] 분기보고서"}]}
        y=int(params["bsns_year"]); report=params["reprt_code"]; basis=params["fs_div"]
        if basis != ("OFS" if self.ofs else "CFS") or (y,report) not in (
            (2025,"11011"),(2024,"11011"),(2026,"11014"),(2025,"11014")):
            raise ProviderError("no data")
        receipt = f"{y+1}0330000001" if report=="11011" else f"{y}1114000001"
        rows=[{"corp_code":"00126380","bsns_year":str(y),"reprt_code":report,
               "rcept_no":receipt,"account_nm":"매출액","sj_div":"IS",
               "account_id":"ifrs-full_Revenue","thstrm_amount":"100","thstrm_add_amount":"200"}]
        return {"list":rows}


@pytest.mark.asyncio
async def test_disclosure_reference_identifies_current_company_and_correction():
    company, disclosures, evidence = await company_reference(
        Dart(),"005930","KOSPI",today=date(2026,12,3))
    assert company["stock_code"]=="005930"
    assert evidence["identity_status"]=="CURRENT_IDENTITY_MATCHED"
    assert evidence["point_in_time_verified"] is False
    assert evidence["disclosure_status"]=="PARTIAL_PAGE"
    assert disclosures["rows"][0]["revision_status"]=="CORRECTION_MARKED"
    assert disclosures["rows"][0]["receipt_no"]=="20261202000001"


@pytest.mark.asyncio
async def test_wrong_company_name_cannot_override_code_and_krx_survives():
    dart=Dart(bad=True)
    class Krx:
        async def latest_stock_daily(self,*a):
            return {"date":"20261202","rows":[{"code":"005930","close":100}]}
        async def latest_index_daily(self,*a):
            return {"main_index":{"close":3000}}
    result=await MarketDataService(Krx(),dart).stock_context("005930","KOSPI")
    assert result["stock"]["close"]==100
    assert result["company"]["corp_code"] is None
    assert result["company_reference"]["identity_status"]=="UNAVAILABLE"
    assert not dart.calls


def test_statement_revision_rejects_wrong_identity_mixed_and_same_day():
    row={"corp_code":"00126380","bsns_year":"2026","reprt_code":"11014",
         "rcept_no":"20261114000001"}
    args=("00126380",2026,"11014","CFS")
    kw={"today":date(2026,12,3)}
    ref=statement_reference([row],*args,**kw)
    assert ref["receipt_date"]=="2026-11-14" and ref["point_in_time_verified"] is False
    assert len(ref["content_hash"])==64
    with pytest.raises(ValueError,match="IDENTITY"):
        statement_reference([{**row,"corp_code":"00000000"}],*args,**kw)
    with pytest.raises(ValueError,match="MIXED_REVISIONS"):
        statement_reference([row,{**row,"rcept_no":"20261115000001"}],*args,**kw)
    with pytest.raises(ValueError,match="OUTSIDE_REFERENCE"):
        statement_reference([row],*args,cutoff=date(2026,11,14),**kw)


@pytest.mark.asyncio
@pytest.mark.parametrize("ofs",[False,True])
async def test_fundamental_uses_single_basis_and_links_receipts(ofs):
    dart=VerifiedCompanyDart(Dart(ofs=ofs),"005930","KOSPI")
    engine=ReferenceFundamentalAnalyzer(dart,code="005930",market="KOSPI")
    engine.today=date(2026,12,3)
    result=await engine.analyze("005930",eod_price=100,reference_price=None,
        listed_shares=10,market_cap=1000,as_of="20261202")
    assert result["available"],result
    evidence=result["reference_evidence"]
    assert evidence["latest_statement"]["receipt_no"]=="20261114000001"
    assert evidence["statement_basis"]==("OFS" if ofs else "CFS")
    assert {r["fs_div"] for r in evidence["statements"]}=={evidence["statement_basis"]}
    assert evidence["point_in_time_verified"] is False
