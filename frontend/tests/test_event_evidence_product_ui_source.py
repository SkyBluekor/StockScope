from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_event_evidence_retains_separate_read_only_frontend_contract():
    api = (ROOT / "src/services/api.ts").read_text(encoding="utf-8")
    panel = (ROOT / "src/components/StockEventEvidencePanel.tsx").read_text(encoding="utf-8")
    analysis = (ROOT / "src/components/StockAnalysisWorkspace.tsx").read_text(encoding="utf-8")
    assert "StockEventEvidenceResponse" in api
    assert "fetchStockEventEvidence" in api
    assert "/event-evidence?" in api
    assert "fetchStockEventEvidence" in panel
    assert "evidenceError" in panel and "evidenceLoading" in panel
    assert "이벤트 근거 범위 보기" in panel
    assert "검증된 이벤트 근거 없음 · 방향 예측 미제공" in panel
    assert "주가 방향 예측은 아직 검증되지 않아 제공하지 않습니다." in panel
    assert "예측·확률·Strategy 점수로 자동 변환하지 않습니다." in panel
    assert "StockEventEvidencePanel" in analysis


def test_removed_news_is_not_requested_or_rendered():
    api=(ROOT/"src/services/api.ts").read_text(encoding="utf-8")
    panel=(ROOT/"src/components/StockEventEvidencePanel.tsx").read_text(encoding="utf-8")
    assert "fetchStockNews" not in api+panel
    assert not (ROOT/"src/components/StockNewsPanel.tsx").exists()
    for path in ("StockAnalysisWorkspace.tsx","HoldingsWorkspace.tsx","ScannerPanel.tsx","DataStatusPanel.tsx"):
        text=(ROOT/"src/components"/path).read_text(encoding="utf-8")
        assert "StockNewsPanel" not in text and "naver_news" not in text
    css=(ROOT/"src/stock-analysis.css").read_text(encoding="utf-8")
    assert "stock-news-" not in css
    assert "stock-event-evidence-state" in css
    assert "stock-event-evidence-detail-list" in css
