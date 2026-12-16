"""SC-UX2-S1: the Scanner default view is a candidate-first decision workspace.

The calculation, persistent session, and registration contracts remain owned by
existing tests. These assertions cover the new presentation boundary only.
"""
from pathlib import Path

ROOT = Path("frontend/src/components")


def test_sc_ux2_s1_candidate_list_is_primary_and_summary_is_compact() -> None:
    panel = (ROOT / "ScannerPanel.tsx").read_text(encoding="utf-8")
    summary = (ROOT / "ScannerDecisionSummary.tsx").read_text(encoding="utf-8")

    assert 'className="scanner-result-summary scanner-ux2-result-strip"' in panel
    assert 'className="scanner-ux2-analysis-details"' in panel
    assert '<section className="scanner-section-head">' not in panel
    assert 'className="scanner-decision-workspace"' in panel
    assert 'className="scanner-compare-panel"' in panel
    assert 'className="scanner-ux2-row-next"' in panel
    assert "검토 순서 · 수익률 순위 아님" in panel
    assert 'className="scanner-ux-decision scanner-ux2-decision scanner-r03-decision"' in summary
    assert 'className="scanner-ux2-decision-why"' in summary
    assert 'className="scanner-ux5-next"' in summary

    workspace = panel.index('className="scanner-decision-workspace"')
    list_start = panel.index('className="scanner-compare-panel"', workspace)
    rank = panel.index("<ScannerRankComparison", list_start)
    detail = panel.index("<CandidateDetail", rank)
    assert workspace < list_start < rank < detail


def test_sc_ux2_s1_responsive_columns_and_explicit_quote_loading() -> None:
    styles = (ROOT / "scannerUX.css").read_text(encoding="utf-8")
    price = (ROOT / "ScannerPriceStatus.tsx").read_text(encoding="utf-8")
    quote_hook = (ROOT / "useScannerQuote.ts").read_text(encoding="utf-8")

    assert "SC-UX2-S1: candidate-first workspace" in styles
    assert "@container (min-width:1000px)" in styles
    assert "minmax(0,1.1fr) minmax(0,.9fr)" in styles
    assert "@media (max-width: 800px)" in styles
    assert "grid-template-areas:" in styles
    assert "SC-UX2-S1: one primary answer" in styles
    assert "<h4>분석일 가격과 새 시세</h4>" in price
    assert 'onClick={onCheckPrice}' in price
    check_start = quote_hook.index("async function checkPrice()")
    api_call = quote_hook.index("fetchStockQuote(candidate.code", check_start)
    return_start = quote_hook.index("return { snapshot, checkPrice }", check_start)
    assert check_start < api_call < return_start
    assert "assessPriceRule(priceRule, candidate.current_price)" in price


def test_sc_ux2_s1_existing_scanner_and_management_paths_remain() -> None:
    panel = (ROOT / "ScannerPanel.tsx").read_text(encoding="utf-8")
    assert "createScannerJob(request)" in panel
    assert "createScannerEvidenceJob({" in panel
    assert "writeScannerSession({" in panel
    assert "readActiveDataTask()" in panel
    assert "listHoldingStocks()" in panel
    assert "addWatchStock({" in panel
    assert "registerHeldStock({" in panel
    assert "<ScannerRankComparison result={result} />" in panel
    assert "onAnalyze={() => analyzeCandidate(selectedCandidate)}" in panel
    assert "onAddWatch={() => void addCandidateToWatch(candidate)}" in panel
    assert "onRegisterHeld={() => openHoldingRegistration(candidate)}" in panel
