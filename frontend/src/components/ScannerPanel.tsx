import {reviewVisible} from "../services/reviewVisibility";
import {buildEntrySnapshot,publishEntrySnapshot} from "../services/entryDecision";
import {configureEntryMonitor,holdingIdentity} from "./entryMonitor";
import ConditionalPlans from "./ConditionalPlans";
import {makeEntryPlan} from "../services/entryPlan";
import QuantDecisionJournal from "./QuantDecisionJournal";
import {decisionSnapshot} from "../services/decisionJournal.ts";
import { LiveScanner } from "./LiveScanner";
import { liveView, scannerViewKey } from "./liveScannerState";
import { useJevSetup } from "./JevSetup";
import { ReadingSwitch, useFullExplanation } from "./ReadingMode";
import TabIcon from "./TabIcon";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  clearScannerSession,
  latestScannerDataDate,
  resolveScannerDataDate,
  localDateKey,
  readScannerSession,
  useScannerSession,
  writeScannerSession,
} from "./scannerSession";
import {
  cancelBacktestJob,
  createScannerEvidenceJob,
  createScannerJob,
  planScannerEvidenceData,
  planScannerData,
  fetchBacktestJob,
  type BacktestJob,
  type ScannerCandidate,
  type ScannerRecheckCandidate,
  type ScannerFreshnessResponse,
  type ScannerDataPlan,
  type ScannerResponse,
  type ExplorationRow,
  type ScannerEvidenceDataPlan,
  type StockSearchItem,
} from "../services/api";
import {
  addWatchStock,
  listHoldingStocks,
  registerHeldStock,
  type HoldingStock,
} from "../services/holdingsApi";
import {
  ANALYSIS_STAGES,
  progressStatusMark,
  scannerProgressView,
} from "./scannerProgress";
import {
  clearActiveDataTask,
  dataTaskIsRunning,
  readActiveDataTask,
  writeActiveDataTask,
} from "../services/dataTask";
import ScannerDecisionSummary from "./ScannerDecisionSummary";
import ScannerPositionBoundaryCard from "./ScannerPositionBoundaryCard";
import ScannerPriceStatus from "./ScannerPriceStatus";
import useScannerQuote from "./useScannerQuote";
import { asOfPriorityLabel } from "./scannerQuoteTruth";
import { marketScopeSwitchAllowed, type MarketScanRequest } from "../services/investmentNavigation";
import { scannerOriginEvidence, type ScannerOriginEvidence } from "../services/scannerOrigin";
import { compactCandidateStatus, isEntryCandidate } from "./scannerDecisionPresentation";
import { scannerCandidateEvidence, scannerTieSummary } from "./scannerCandidateEvidence";
import {
  scannerRecheckFilterDescription,
  scannerRecheckHeadline,
  scannerSelectionAfterRecheck,
  scannerRecheckCaptureDescription,
} from "./scannerCandidateRecheckView";
import { buildScannerDisplayLayout } from "./scannerDisplayGroups";
import ScannerRankComparison from "./ScannerRankComparison";
import ScannerMotionProgress from "./ScannerMotionProgress";
import CaptureObservationJournal from "./CaptureObservationJournal";
import "./scannerWorkspaceTabs.css";
import { scannerPolicyReadiness } from "./scannerPolicyReadiness";
import AiReviewProgress from "./AiReviewProgress";
import ScannerAiReview from "./ScannerAiReview";
import { historicalReviewStatus, matchStoredJevReview, scannerAiReviewStatus } from "./scannerAiReviewStatus";
import { getJevReviews, type JevMonitorItem } from "../services/jevApi";
import "./scannerProgress.css";
import "./scannerUX.css";
import PriceOutlook, { won } from "./PriceOutlook";
import { screenAllocation } from "../services/candidateScreen";
import { useCandidateScreen } from "./useCandidateScreen";
import { restoreExploration, type Position } from "../services/seedPlan";
import { ExtraStocks, SeedPortfolio, useSeedBudget } from "./SeedBudget";
import { purchase, type Horizon } from "../services/priceOutlook";
import { CandidateOutlook } from "./ProfitOutlook";

type MarketScope = "ALL" | "KOSPI" | "KOSDAQ";
type HorizonChoice = "LEGACY_UNSPECIFIED" | "SHORT" | "MEDIUM" | "LONG";
const HORIZON_STORAGE_KEY = "stockscope.scanner.local-review-horizon.v1";
function initialHorizonChoice(): HorizonChoice {
  try {
    const value = window.sessionStorage.getItem(HORIZON_STORAGE_KEY);
    if (value === "SHORT" || value === "MEDIUM" || value === "LONG") return value;
  } catch {
    // Browser storage is optional; never block the baseline Scanner.
  }
  return "LEGACY_UNSPECIFIED";
}
function horizonChoiceLabel(value: string | null | undefined): string {
  if (value === "SHORT") return "단기";
  if (value === "MEDIUM") return "중기";
  if (value === "LONG") return "장기";
  return "미지정";
}

type Props = {
  onTrackCandidate?: (target:{market:string; code:string; date:string}) => void;
  marketScanRequest?: MarketScanRequest | null;
  onMarketScanRequestHandled?: () => void;
  aiReviewEnabled: boolean;
  aiReviewAvailable: boolean;
  aiReviewFeatureStatus: string | null;
  onAnalyzeStock: (item: StockSearchItem, evidence?: ScannerOriginEvidence | null) => void;
  onOpenHoldings?: (target: { openPlan?:boolean; perspective?:"held"|"watch"; market: "KOSPI" | "KOSDAQ"; ticker: string; name: string }) => void;
};

const evidencePreparationStageLabel: Record<string, string> = {
  evidence_plan: "필요한 3년 데이터 범위 확인",
  evidence_prepare: "부족한 과거 시장 데이터 준비",
  evidence_validate: "3년 검증 가능 여부 확인",
  evidence_complete: "과거 데이터 준비 완료",
  evidence_reanalyze: "준비된 데이터로 후보 분석 재계산",
};

const regimeLabel: Record<string, string> = {
  TREND_UP: "상승장",
  RANGE: "횡보장",
  TREND_DOWN: "하락장",
  HIGH_VOLATILITY: "고변동성",
  PANIC: "패닉",
  UNKNOWN: "판단 보류",
};

function formatDate(value: string | null | undefined) {
  if (!value) return "-";
  const compact = value.replace(/-/g, "");
  if (compact.length !== 8) return value;
  return `${compact.slice(0, 4)}.${compact.slice(4, 6)}.${compact.slice(6, 8)}`;
}

function formatNumber(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(value);
}

function formatSignedPct(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatPct(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value.toFixed(2)}%`;
}

function formatElapsed(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}초`;
  const minutes = Math.floor(safe / 60);
  const remain = safe % 60;
  return `${minutes}분 ${remain}초`;
}

function formatLocalTime(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

function evidenceKey(candidate: ExplorationRow) {
  return `${candidate.market}-${candidate.code}`;
}

function candidateTone(candidate: ScannerCandidate) {
  if (candidate.candidate_state === "READY") return "ready";
  if (candidate.candidate_state === "WATCH") return "watch";
  if (candidate.candidate_state === "VALIDATION") return "validation";
  return "muted";
}

function candidateKey(candidate: ExplorationRow) {
  return evidenceKey(candidate);
}

function priceText(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : `${formatNumber(value)}원`;
}

function priceRangeText(low: number | null | undefined, high: number | null | undefined) {
  if (low == null && high == null) return "-";
  if (low != null && high != null) {
    if (Math.abs(low - high) < 0.000001) return priceText(low);
    return `${formatNumber(low)}~${formatNumber(high)}원`;
  }
  return priceText(low ?? high);
}

function interestPriceText(candidate: ScannerCandidate) {
  const rule = candidate.entry_risk_guide?.price_rule;
  if (!rule) return "-";
  if (rule.kind === "RANGE") {
    return priceRangeText(rule.display_range_low ?? rule.range_low, rule.display_range_high ?? rule.range_high);
  }
  const trigger = rule.display_trigger_price ?? rule.trigger_price;
  const reference = rule.display_reference_price ?? rule.reference_price;
  if (rule.kind === "ABOVE" && trigger != null) return `${formatNumber(trigger)}원 이상`;
  if (rule.kind === "AT_OR_BELOW" && trigger != null) return `${formatNumber(trigger)}원 이하`;
  return priceText(trigger ?? reference);
}


function strategyPriceLabel(candidate: ScannerCandidate) {
  const rule = candidate.entry_risk_guide?.price_rule;
  if (!rule) return "전략 가격";
  if (rule.user_label) return rule.user_label;
  if (rule.kind === "RANGE") return "전략 조건 가격대";
  return "전략 조건 기준가";
}

function stopPriceText(candidate: ScannerCandidate) {
  const risk = candidate.entry_risk_guide?.risk;
  return risk ? priceRangeText(risk.display_stop_zone_low ?? risk.stop_zone_low, risk.display_stop_zone_high ?? risk.stop_zone_high) : "-";
}

function targetPriceText(candidate: ScannerCandidate, level: 1 | 2) {
  const risk = candidate.entry_risk_guide?.risk;
  if (!risk) return "-";
  const value = level === 1
    ? (risk.display_target1_price ?? risk.target1_price)
    : (risk.display_target2_price ?? risk.target2_price);
  return priceText(value);
}

function targetBasisLabel(candidate: ScannerCandidate) {
  const risk = candidate.entry_risk_guide?.risk;
  const audit = risk?.target1_audit;
  if (risk?.target1_cap_applied === true || audit?.target1_cap_applied === true) return "1.5R";
  const raw = String(audit?.target1_basis ?? risk?.target1_basis ?? "");
  if (raw.includes("저항")) return "최근 저항";
  if (raw.includes("20일") && raw.includes("고점")) return "20일 고점";
  if (raw.includes("1.5R")) return "1.5R";
  return raw || "근거 확인";
}

function targetGainPct(candidate: ScannerCandidate) {
  const risk = candidate.entry_risk_guide?.risk;
  const audited = risk?.target1_audit?.target1_gain_pct;
  if (audited != null && Number.isFinite(audited)) return audited;
  const target = risk?.target1_price;
  const current = candidate.current_price;
  if (target == null || current == null || !Number.isFinite(target) || !Number.isFinite(current) || current <= 0) return null;
  return (target / current - 1) * 100;
}

function targetRMultiple(candidate: ScannerCandidate) {
  const risk = candidate.entry_risk_guide?.risk;
  const value = risk?.target1_audit?.target1_r_multiple ?? risk?.rr1;
  return value != null && Number.isFinite(value) ? value : null;
}

function targetCapExplanation(candidate: ScannerCandidate) {
  const risk = candidate.entry_risk_guide?.risk;
  const audit = risk?.target1_audit;
  const capApplied = risk?.target1_cap_applied === true || audit?.target1_cap_applied === true;
  const structuralRaw = risk?.structural_target1_price ?? audit?.structural_target1_price;
  if (!capApplied || structuralRaw == null) return null;

  const structuralPrice = risk?.display_structural_target1_price ?? structuralRaw;
  const structuralBasis = String(risk?.structural_target1_basis ?? audit?.structural_target1_basis ?? "").trim();
  return {
    capLabel: "1.5R 현실성 상한 적용",
    structuralLabel: `구조 목표 ${priceText(structuralPrice)}${structuralBasis ? ` · ${structuralBasis}` : ""}`,
  };
}

function evidenceValidationLabel(candidate: ScannerCandidate) {
  const evidence = candidate.historical_evidence;
  if (!evidence) return candidate.historical_fit.verified === false ? "3년 검증 전" : candidate.historical_fit.label;
  if (evidence.unavailable_reason === "INSUFFICIENT_AVAILABLE_HISTORY") return "최근 3년 검증 제한";
  return evidence.verified ? "최근 3년 검증 완료" : "최근 3년 검증 미완료";
}

function evidenceAssessmentLabel(candidate: ScannerCandidate) {
  const evidence = candidate.historical_evidence;
  if (!evidence) return candidate.historical_fit.label;
  if (!evidence.verified) {
    if (evidence.unavailable_reason === "UNSUPPORTED_STRATEGY") {
      return "현재 전략은 3년 검증을 지원하지 않음";
    }
    if (evidence.unavailable_reason === "INSUFFICIENT_AVAILABLE_HISTORY") {
      return "사용 가능한 종목 이력 부족";
    }
    return "검증에 필요한 과거 데이터 확인 필요";
  }
  if (evidence.status === "GOOD") return "과거 성과 근거 양호";
  if (evidence.status === "FAIR") return "과거 성과 근거 보통";
  if (evidence.status === "WEAK") return "과거 성과 근거 약함";
  if (evidence.status === "INSUFFICIENT") return "거래 표본 부족";
  if (evidence.status === "NO_CASES") return "동일 전략 거래 사례 없음";
  return evidence.label;
}

function evidenceSummaryText(candidate: ScannerCandidate) {
  const evidence = candidate.historical_evidence;
  if (!evidence) return candidate.historical_fit.summary;
  if (!evidence.verified) return evidence.summary;
  if (evidence.status === "WEAK") {
    return `3년 검증에 필요한 데이터로 계산을 완료했습니다. ${evidence.summary}`;
  }
  if (evidence.status === "INSUFFICIENT") {
    return `3년 검증은 완료했습니다. ${evidence.summary}`;
  }
  if (evidence.status === "NO_CASES") {
    return `3년 검증은 완료했습니다. ${evidence.summary}`;
  }
  return evidence.summary;
}

function evidencePreparationAvailable(candidate: ScannerCandidate) {
  const evidence = candidate.historical_evidence;
  if (!evidence || evidence.status !== "DATA_UNAVAILABLE") return false;
  if (evidence.preparation_available != null) return evidence.preparation_available;
  return !evidence.warnings.some((warning) => warning.includes("지원하지 않는 전략"));
}


function emptyCandidateMessage(result: ScannerResponse, noAnalyzedData: boolean) {
  if (noAnalyzedData) {
    return "최근 기술지표 계산에 필요한 시장 데이터가 아직 충분하지 않습니다. 위의 ‘시장 데이터 준비’를 실행한 뒤 다시 확인하세요.";
  }
  const raw = String(result.empty_message ?? "").trim();
  if (!raw || /\bNO[_ -]?TRADE\b/i.test(raw)) {
    return "분석 기준일에 설정된 투자 조건을 충분히 만족하는 종목이 없었어요. 조건을 무리하게 바꾸지 않고 다음 거래일에 다시 확인할 수 있어요.";
  }
  return raw;
}

function showCandidateList() {
  const list = document.getElementById("scanner-candidate-list");
  list?.focus({preventScroll:true});
  list?.scrollIntoView({block:"start"});
}

function managedStockKey(market: string, ticker: string) {
  return `${market.toUpperCase()}-${ticker.trim().toUpperCase()}`;
}

function localDateTimeInputValue() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function effectiveAtIso(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// Extended rows have no position in the original Scanner sample.
function displayedEvidence(candidate: ScannerCandidate, rank: number | null) {
  return rank === null ? scannerCandidateEvidence(candidate, null) : scannerCandidateEvidence(candidate, rank - 1);
}

function CandidateCompareRow({
  candidate, cap, fee, position, allocationReason, rank, selected, managedStock, holdingsLoading, holdingsReady,
  actionBusyKey, onSelect, onAddWatch, onRegisterHeld, aiStatusLabel,
}: {
  candidate: ScannerCandidate; cap: number | null; fee: number; position?:Position; allocationReason?:string; rank: number | null; selected: boolean;
  aiReviewEnabled: boolean; aiReviewAvailable: boolean;
  managedStock: HoldingStock | null; holdingsLoading: boolean; holdingsReady: boolean;
  actionBusyKey: string | null; onSelect: () => void; onAddWatch: () => void;
  onRegisterHeld: () => void; aiStatusLabel: string;
}) {
  const tone = candidateTone(candidate);
  const key = candidateKey(candidate);
  const evidenceView = displayedEvidence(candidate, rank);
  const watchBusy = actionBusyKey === "watch:" + key;
  const heldBusy = actionBusyKey === "held:" + key;
  const isWatched = managedStock?.watch_enabled === true;
  const isHeld = managedStock?.is_held === true;

  return (
    <div className={"scanner-compare-row tone-" + tone + (selected ? " selected" : "")}>
      <button
        type="button" className="scanner-ux-row-select" onClick={onSelect}
        aria-pressed={selected}
        aria-label={candidate.name + " 선택. " + evidenceView.orderLabel}
      >
        <span className="scanner-compare-rank scanner-s30-order" title={evidenceView.orderLabel}>{rank === null ? "+" : candidate.priority?.strict_rank === false && (candidate.priority.tie_size ?? 0) > 1 ? "·" : rank}</span>
        <span className="scanner-compare-stock">
          <strong>{candidate.name}</strong>
          <small>{rank === null && "추가 후보 · "}{candidate.market}</small>
          {cap && candidate.current_price ? <small className="seed-quantity">{won(candidate.current_price)}{position ? " · 배분 "+formatNumber(position.shares)+"주" : allocationReason ? "" : " · 최대 "+purchase(cap, candidate.current_price, fee)?.shares.toLocaleString("ko-KR")+"주"}</small> : null}
          {rank !== null && candidate.priority?.tie_size && candidate.priority.tie_size > 1 && candidate.priority.strict_rank === false
            && <small className="scanner-s29-tie-label">표시 {rank}번 · 동률</small>}
        </span>
        <span className="scanner-compare-judgement">
          <span className="scanner-ux2-row-next">{allocationReason?<span className="scanner-r03-row-state">{allocationReason}</span>:<span className="scanner-r03-row-state">{compactCandidateStatus(candidate)}</span>}</span>
          <strong>{candidate.conditions.passed}/{candidate.conditions.total} 충족</strong>
          <small className="scanner-s29-metric">{evidenceView.riskLabel}</small>
          {aiStatusLabel && aiStatusLabel !== "AI 검토 미제공"
            && aiStatusLabel !== "AI 검토 미실행"
            && aiStatusLabel !== "AI 검토 꺼짐"
            && aiStatusLabel !== "AI 기능 상태 확인 중"
            && aiStatusLabel !== "AI 기능 상태 확인 실패"
            && <small className="scanner-ai-list-status">{aiStatusLabel}</small>}
        </span>
        <span className="scanner-compare-arrow" aria-hidden="true">›</span>
      </button>
      <div className="scanner-compare-manage" aria-label={candidate.name + " 내 종목 관리"}>
        {holdingsLoading ? (
          <span className="scanner-manage-state loading">확인 중</span>
        ) : !holdingsReady ? (
          <span className="scanner-manage-state loading">확인 필요</span>
        ) : isWatched ? (
          <span className="scanner-manage-state watched">★ 관심</span>
        ) : (
          <button type="button" className="scanner-manage-button watch"
            disabled={Boolean(actionBusyKey)} onClick={onAddWatch}
          >{watchBusy ? "추가 중…" : "관심 등록"}</button>
        )}
        {holdingsLoading || !holdingsReady ? null : isHeld ? (
          <span className="scanner-manage-state held">보유 중</span>
        ) : (
          <button type="button" className="scanner-manage-button held"
            disabled={Boolean(actionBusyKey)} onClick={onRegisterHeld}
          >{heldBusy ? "등록 중…" : "보유 등록"}</button>
        )}
      </div>
    </div>
  );
}

function CandidateDetail({
  candidate, cap, fee, position, allocationReason, requestedForecast,
  rank,
  aiReviewEnabled,
  aiReviewAvailable,
  aiReviewFeatureStatus,
  result,
  storedReview,
  storedReviewLoading,
  storedReviewError,
  onRefreshReviews,
  onAnalyze,
  onTrack,
  onRecheck,
  onAddWatch,
  actionBusy,
  onPrepareEvidence,
  onForecastPeriod,
  evidenceBusy,
  evidenceOpen,
  onEvidenceToggle,
  managedStock,
  holdingsLoading,
  holdingsReady,
  onOpenHoldings,
}: {
  candidate: ScannerCandidate;
  cap: number | null; fee: number; position?:Position; allocationReason?:string;
  requestedForecast?: {days:Horizon};
  rank: number | null;
  aiReviewEnabled: boolean;
  aiReviewAvailable: boolean;
  aiReviewFeatureStatus: string | null;
  result: ScannerResponse;
  storedReview: JevMonitorItem | null;
  storedReviewLoading: boolean;
  storedReviewError: string | null;
  onRefreshReviews: () => void;
  onAnalyze: () => void;
  onTrack?: () => void;
  onRecheck?: () => void;
  onAddWatch: () => void;
  actionBusy: boolean;
  onPrepareEvidence: () => void;
  onForecastPeriod: (days:Horizon) => void;
  evidenceBusy: boolean;
  evidenceOpen: boolean;
  onEvidenceToggle: (open: boolean) => void;
  managedStock: HoldingStock | null;
  holdingsLoading: boolean;
  holdingsReady: boolean;
  onOpenHoldings?: () => void;
}) {
  const tone = candidateTone(candidate);
  const topMissing = candidate.conditions.top_missing ?? [];
  const evidence = candidate.historical_evidence;
  const evidenceValidation = evidenceValidationLabel(candidate);
  const evidenceAssessment = evidenceAssessmentLabel(candidate);
  const evidenceSummary = evidenceSummaryText(candidate);
  const canPrepareEvidence = evidencePreparationAvailable(candidate);
  const targetCap = targetCapExplanation(candidate);
  const s29 = displayedEvidence(candidate, rank);
  const plan = cap && purchase(cap, candidate.current_price, fee);
  const [activeTab, setActiveTab] = useState<"forecast" | "summary" | "strategy" | "ai" | "history">("summary");
  useEffect(()=>{if (requestedForecast) setActiveTab("forecast");},[requestedForecast]);
  // Lives above tab panels so a manual quote survives tab switches, never stock switches.
  const { snapshot: quoteSnapshot, checkPrice } = useScannerQuote(candidate);
  const tabs = ([
    { id: "summary", label: "요약" },
    { id: "forecast", label: "주가 예측" },
    { id: "strategy", label: "전략·가격" },
    { id: "ai", label: "AI 검토" },
    { id: "history", label: "과거 검증" },
  ] as const).filter(tab => rank !== null || tab.id !== "ai");
  const {state:manualJev} = useJevSetup();
  const aiTruth = scannerAiReviewStatus({
    candidate, result, enabled: aiReviewEnabled, available: aiReviewAvailable,
    featureStatus: aiReviewFeatureStatus, review: storedReview,
  });
  const isWatched = managedStock?.watch_enabled === true;
  const isHeld = managedStock?.is_held === true;

  return (
    <article className={`scanner-selected-detail tone-${tone}`}>
      <button type="button" className="mobile-list-jump" onClick={showCandidateList}>↑ 후보 목록</button>
      <header className="scanner-selected-head">
        <div>
          <span className="scanner-selected-kicker">{s29.orderLabel}</span>
          <div className="scanner-stock-line">
            <h3>{candidate.name}</h3>
            <span>{candidate.market} · {candidate.code}</span>
          </div>
          <div className="scanner-selected-tags">
            <span>{candidate.strategy_easy_name}</span>
            <span className="scanner-s30-current-unchecked">현재 진입 판단 별도</span>
          </div>
        </div>
        <button type="button" className="scanner-ux5-primary-action flow-primary" onClick={onAnalyze}>종목 분석 →</button>
        <div className="scanner-ux2-detail-date">
          <small>분석일</small>
          <span>{formatDate(candidate.data_date)} 확정 일봉</span>
        </div>
      </header>

      <div className="scanner-ux3-tabs" role="tablist" aria-label="종목 상세 메뉴">
        {tabs.map((tab, index) => (
          <button key={tab.id} type="button" role="tab" id={"scanner-tab-" + tab.id}
            aria-controls={"scanner-tab-panel-" + tab.id} aria-selected={activeTab === tab.id}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) => {
              if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? 0
                : event.key === "End" ? tabs.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
              setActiveTab(tabs[next].id);
              const target = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
              target?.focus();
            }}>
            <TabIcon name={tab.id}/><span>{tab.label}</span>
          </button>
        ))}
      </div>
      <div className="scanner-ux3-tab-panel" role="tabpanel" id={"scanner-tab-panel-" + activeTab}
        aria-labelledby={"scanner-tab-" + activeTab} tabIndex={0}>
        {activeTab === "forecast" && <PriceOutlook basis={candidate} fee={fee} requested={requestedForecast}
          prepare={rank === null ? undefined : days=>{onForecastPeriod(days);onPrepareEvidence();}} preparing={evidenceBusy} />}
        {activeTab === "summary" && (
          <div className="scanner-ux3-summary">
            {position ? <div className="seed-plan">
              <strong>가상 배분 {formatNumber(position.shares)}주 · {won(position.cost)}</strong>
              <span>손절 시 {won(position.loss)} · 왕복 비용 반영</span>
            </div> : allocationReason && candidate.action==="ENTRY_CANDIDATE" ? <div className="seed-plan">{allocationReason}</div> : plan && <div className="seed-plan">
              {allocationReason && <span>{allocationReason} · 예산 기준</span>}
              <strong>최대 {formatNumber(plan.shares)}주 · {won(plan.cost)}</strong>
              <span>종목당 잔액 {won(plan.remaining)} · 왕복 비용 반영</span>
            </div>}
            <div className="scanner-ux3-prices scanner-r03-metrics">
              <div><small>분석 당시 종가</small><strong>{priceText(candidate.current_price)}</strong></div>
              <div><small>{strategyPriceLabel(candidate)}</small><strong>{interestPriceText(candidate)}</strong></div>
            </div>
            <ScannerDecisionSummary
              key={candidate.market + ":" + candidate.code + ":" + candidate.data_date}
              candidate={candidate}
              quoteSnapshot={quoteSnapshot}
              onOpenPriceTab={() => setActiveTab("strategy")}
            />
            <div className="scanner-r03-reference-links">
              <button type="button" onClick={() => setActiveTab("history")}><small>과거 검증</small><strong>{evidenceAssessmentLabel(candidate)} ›</strong></button>
              {rank !== null && <button type="button" onClick={() => setActiveTab("ai")}><small>AI 보조 검토</small><strong>{storedReviewLoading ? "AI 기록 확인 중" : storedReviewError ? "AI 기록 확인 실패" : manualJev && !aiReviewAvailable ? (manualJev.model ? "내 의견 검토" : "Jev 연결 설정") : aiTruth.label} ›</strong></button>}
            </div>
            <ScannerPositionBoundaryCard
              candidate={candidate}
              result={result}
              managedStock={managedStock}
              holdingsLoading={holdingsLoading}
              holdingsReady={holdingsReady}
              onOpenHoldings={onOpenHoldings}
            />
          </div>
        )}
        {activeTab === "strategy" && (
          <div className="scanner-ux3-strategy">
            <ScannerPriceStatus candidate={candidate} snapshot={quoteSnapshot} onCheckPrice={() => void checkPrice()} />
      <section className="scanner-decision-price-band" aria-label="핵심 가격 기준">
        <div><small>분석일 종가</small><strong>{priceText(candidate.current_price)}</strong></div>
        <div><small>{strategyPriceLabel(candidate)}</small><strong>{interestPriceText(candidate)}</strong></div>
        <div className="stop"><small>손절 참고구간</small><strong>{stopPriceText(candidate)}</strong></div>
        <div className="target">
          <small>1차 목표 · {targetBasisLabel(candidate)}</small>
          <strong>{targetPriceText(candidate, 1)}</strong>
          <span>
            {targetGainPct(candidate) == null ? "거리 계산 불가" : `분석 당시 종가 대비 ${formatSignedPct(targetGainPct(candidate))}`}
            {targetRMultiple(candidate) == null ? "" : ` · ${targetRMultiple(candidate)!.toFixed(2)}R`}
          </span>
          {targetCap && (
            <>
              <span>{targetCap.capLabel}</span>
              <span>{targetCap.structuralLabel}</span>
            </>
          )}
        </div>
        <div><small>2차 목표</small><strong>{targetPriceText(candidate, 2)}</strong></div>
      </section>

      {candidate.entry_risk_guide?.price_consistency && candidate.entry_risk_guide.price_consistency.status !== "NOT_APPLICABLE" && (() => {
        const consistency = candidate.entry_risk_guide!.price_consistency!;
        const semanticContext = consistency.classification === "STRATEGY_CONDITION_BAND_OVERLAP" || consistency.classification === "DISPLAY_ROUNDING_TOUCH";
        const tone = consistency.status === "INVALID" ? "invalid" : consistency.status === "WARNING" ? "warning" : semanticContext ? "context" : "ok";
        const title = consistency.status === "INVALID" || consistency.status === "WARNING" ? "가격 계획 확인" : semanticContext ? "가격 기준 구분" : "가격 관계";
        return (
        <section className={`scanner-price-consistency ${tone}`}>
          <div>
            <strong>{title}</strong>
            <span>{consistency.status === "OK"
              ? (consistency.relation_message ?? consistency.message)
              : consistency.message}</span>
          </div>
          <div className="scanner-price-invalidation-inline">
            <small>전략 무효화 기준</small>
            <strong>{priceText(candidate.entry_risk_guide.risk.display_invalidation_price ?? candidate.entry_risk_guide.risk.invalidation_price)}</strong>
            <span>손절 참고구간과 별개의 전략 전제 기준</span>
          </div>
        </section>
        );
      })()}

      <section className="scanner-selected-strategy">
        <div>
          <small>분석일에 선택된 전략</small>
          <strong>{candidate.strategy_easy_name}</strong>
          <span>전문 용어 · {candidate.strategy_name}</span>
        </div>
        <p>{candidate.strategy_description}</p>
      </section>

      {rank !== null && candidate.priority && (
        <section className={`scanner-priority-card priority-${candidate.priority.tier.toLowerCase()}`}>
          <div className="scanner-priority-head">
            <div>
              <small>분석일 기준 후보 순위는 표시용 · {s29.orderLabel}</small>
              <strong>{asOfPriorityLabel(candidate)}</strong>
              <p>{candidate.priority.reason}</p>
              {s29.tieExplanation && <p className="scanner-s29-caution">{s29.tieExplanation}</p>}
            </div>
          </div>
          <div className="scanner-s29-evidence" aria-label="동률 및 위험·검증 근거">
            <strong>분석일 기준 근거 · 실제 주문 기준 아님</strong>
            <span>{s29.riskLabel} · {s29.structuralLabel}</span>
            <span>{s29.historicalLabel}</span>
            {s29.riskStatus !== "CHECKED" && <span className="scanner-s29-caution">가격·위험 근거를 확인하기 전에는 손익비를 믿고 판단하지 마세요.</span>}
            {s29.sameRunRankChangeLabel && <small>{s29.sameRunRankChangeLabel}</small>}
            <small>5·10·20거래일 성과는 별도 사전 기록이 확인된 후보만 평가합니다. 현재 표시 순서가 수익을 예측하지는 않아요.</small>
          </div>
          <div className="scanner-priority-factors">
            {candidate.priority.strengths.map((item) => <span className="positive" key={`strength-${item}`}>✓ {item}</span>)}
            {candidate.priority.facts
              .filter((item) => !/\b거리\s+[0-9.]+%/.test(item))
              .map((item) => <span className="neutral" key={`fact-${item}`}>· {item}</span>)}
            {candidate.priority.penalties.map((item) => <span className="negative" key={`penalty-${item}`}>△ {item}</span>)}
          </div>
          <small className="scanner-priority-rule">순위 기준 · {candidate.priority.ranking_rule}</small>
        </section>
      )}


      {topMissing.length > 0 && (
        <details className="scanner-selected-secondary">
          <summary>판단 변경 조건 자세히 보기 <b>{topMissing.length}개</b></summary>
          <div className="scanner-missing-grid">
            {topMissing.map((condition, index) => (
              <div className="scanner-missing-item" key={`${condition.condition_id ?? condition.raw}-${index}`}>
                <strong>{condition.label}</strong>
                <p>{condition.detail}</p>
                {(condition.current_value || condition.required_value) && (
                  <div className="scanner-condition-values">
                    {condition.current_value && <span><small>현재</small><b>{condition.current_value}</b></span>}
                    {condition.required_value && <span><small>필요</small><b>{condition.required_value}</b></span>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}


          </div>
        )}
        {activeTab === "ai" && rank !== null && (
          <ScannerAiReview candidate={candidate} result={result}
            sampleIndex={rank - 1}
            enabled={aiReviewEnabled} available={aiReviewAvailable}
            featureStatus={aiReviewFeatureStatus} review={storedReview}
            loading={storedReviewLoading} loadError={storedReviewError}
            onRefresh={onRefreshReviews} />
        )}
        {activeTab === "history" && (
          <div className="scanner-ux3-history">
            {!evidence?.verified && (
              <div className="scanner-ux3-history-missing scanner-evidence-recovery-inline">
                <span>{historicalReviewStatus(candidate)} · 기본 분석과는 별개입니다.</span>
                {canPrepareEvidence && (
                  <button type="button" onClick={onPrepareEvidence} disabled={evidenceBusy}>
                    {evidenceBusy ? "데이터 준비 중..." : "3년 근거 데이터 준비"}
                  </button>
                )}
              </div>
            )}
            {evidence?.verified && (
      <section className={`scanner-evidence-compact ${evidence?.status ? `evidence-${evidence.status.toLowerCase()}` : ""}`}>
        <div className="scanner-evidence-compact-head">
          <div>
            <small>동일 전략 · 최근 3년</small>
            <div className="scanner-evidence-status-line">
              <strong>{evidenceValidation}</strong>
              <span>{evidenceAssessment}</span>
            </div>
          </div>
          {evidence?.verified && (
            <div className="scanner-evidence-compact-metrics">
              <span className="sample">
                <small>거래 표본</small>
                <b>{evidence.sample_count}회</b>
                <em>{evidence.sample_sufficient ? `최소 기준 ${evidence.minimum_sample}회 충족` : `최소 기준 ${evidence.minimum_sample}회`}</em>
              </span>
              <span><small>승률</small><b>{formatPct(evidence.win_rate_pct)}</b></span>
              <span><small>평균 순수익</small><b>{formatSignedPct(evidence.average_net_return_pct)}</b></span>
              <span><small>최대 낙폭</small><b>{formatSignedPct(evidence.max_drawdown_pct)}</b></span>
            </div>
          )}
        </div>
        {evidence && !evidence.verified && canPrepareEvidence && (
          <div className="scanner-evidence-recovery-inline">
            <span>3년 검증에 필요한 과거 데이터가 부족합니다.</span>
            <button type="button" onClick={onPrepareEvidence} disabled={evidenceBusy}>
              {evidenceBusy ? "데이터 준비 중..." : "3년 근거 데이터 준비"}
            </button>
          </div>
        )}
        {evidence && (
          <details
            className="scanner-evidence-details"
            open={evidenceOpen}
            onToggle={(event) => onEvidenceToggle(event.currentTarget.open)}
          >
            <summary>과거 근거 자세히 보기</summary>
            {evidence.verified ? (
              <>
                <p className="scanner-evidence-summary">{evidenceSummary}</p>
                <p className="scanner-evidence-summary">검증 기간 · {formatDate(evidence.period.start)} ~ {formatDate(evidence.period.end)}</p>
                <div className="scanner-evidence-detail-grid">
                  <div><small>기대수익</small><strong>{formatSignedPct(evidence.expectancy_pct)}</strong></div>
                  <div><small>Profit Factor</small><strong>{evidence.profit_factor == null ? "-" : evidence.profit_factor.toFixed(2)}</strong></div>
                  <div><small>수익 거래</small><strong>{evidence.wins} / {evidence.sample_count}</strong></div>
                  <div><small>손절 종료</small><strong>{evidence.exit_counts.stop}회</strong></div>
                  <div><small>1차 목표 종료</small><strong>{evidence.exit_counts.target1}회</strong></div>
                </div>
                {evidence.target1_audit?.available && (
                  <div className="scanner-target1-audit">
                    <div><small>1차 목표 평균 거리</small><strong>{formatSignedPct(evidence.target1_audit.average_target_distance_pct)}</strong></div>
                    <div><small>과거 평균 위험 대비 수익 비율</small><strong>{evidence.target1_audit.average_target_r_multiple == null ? "-" : `${evidence.target1_audit.average_target_r_multiple.toFixed(2)}R`}</strong></div>
                    <div><small>20거래일 내 Target1 도달</small><strong>{evidence.target1_audit.target_hit_days?.within_20_days ?? 0} / {evidence.target1_audit.sample_count}</strong></div>
                    <div><small>Target1 도달 평균일</small><strong>{evidence.target1_audit.average_target_hit_days == null ? "-" : `${evidence.target1_audit.average_target_hit_days.toFixed(1)}일`}</strong></div>
                    <p>과거에 첫 목표 가격에 도달한 기록이에요. 앞으로도 같은 결과가 나온다는 뜻은 아니에요.</p>
                  </div>
                )}
                {evidence.market_regime_summary.length > 0 && (
                  <div className="scanner-regime-evidence">
                    {evidence.market_regime_summary.map((row) => (
                      <span key={row.regime}><b>{regimeLabel[row.regime] ?? row.regime}</b> · {row.trades}회 · 평균 {formatSignedPct(row.average_net_return_pct)}</span>
                    ))}
                  </div>
                )}
                {evidence.warnings.length > 0 && <div className="scanner-evidence-warnings">{evidence.warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>}
                <p className="scanner-evidence-guardrail">{evidence.guardrail}</p>
              </>
            ) : (
              <div className="scanner-evidence-unavailable">
                <strong>{evidenceValidation}</strong>
                <p>{evidenceAssessment}</p>
                <span>{evidence.summary}</span>
                <span>검증 기간 · {formatDate(evidence.period.start)} ~ {formatDate(evidence.period.end)}</span>
                {evidence.warnings.length > 0 && <small>확인 내용 · {evidence.warnings.join(" · ")}</small>}
                {evidence.unavailable_reason === "INSUFFICIENT_AVAILABLE_HISTORY" && (
                  <small>이 과거 기록은 현재 후보 순서를 바꾸지 않아요.</small>
                )}
                {canPrepareEvidence && (
                  <p className="scanner-evidence-recovery-note">필요한 과거 데이터를 준비하면 같은 후보를 다시 검증할 수 있습니다.</p>
                )}
              </div>
            )}
          </details>
        )}
      </section>
            )}

          </div>
        )}
      </div>
      <footer className="scanner-selected-action scanner-ux5-action">
        <div className="scanner-selected-management-summary">
          <small>내 종목</small>
          <strong>
            {holdingsLoading ? "등록 상태 확인 중"
              : !holdingsReady ? "등록 상태 확인 필요"
              : isHeld && isWatched ? "보유 중 · 관심 종목"
              : isHeld ? "보유 중"
              : isWatched ? "★ 관심 등록됨" : "미등록"}
          </strong>
        </div>
        <div className="scanner-selected-action-buttons simplified">
          {onTrack && <button type="button" className="scanner-ux5-secondary-action" onClick={onTrack}>직접 추적하기</button>}
          {holdingsReady && !isWatched && !isHeld && <button type="button" className="scanner-ux5-secondary-action" disabled={actionBusy} onClick={onAddWatch}>관심 등록</button>}
          {holdingsReady && (isWatched || isHeld) && onOpenHoldings && (
            <button type="button" className="scanner-ux5-secondary-action" onClick={onOpenHoldings}>
              내 종목 관리 →
            </button>
          )}
          {onRecheck && <button type="button" className="scanner-ux5-secondary-action scanner-r03-recheck" disabled={evidenceBusy} onClick={onRecheck}>이 후보 최신 확정 일봉으로 다시 판단</button>}
        </div>
      </footer>

    </article>
  );
}

let retainedRiskPct=0;
const retainedExclusions=new WeakMap<ScannerResponse,Set<string>>();
export default function ScannerPanel({
  marketScanRequest,
  onMarketScanRequestHandled,
  aiReviewEnabled,
  aiReviewAvailable,
  aiReviewFeatureStatus,
  onAnalyzeStock,
  onTrackCandidate,
  onOpenHoldings,
}: Props) {
  const full = useFullExplanation();
  const { budget, cap, invalid, controls } = useSeedBudget();
  const [riskPct,updateRiskPct]=useState(retainedRiskPct);
  const setRiskPct=(value:number)=>{retainedRiskPct=value;updateRiskPct(value);};
  const {state:jevSetup} = useJevSetup();
  const initialSession = useMemo(() => readScannerSession(), []);
  const sharedSession = useScannerSession();
  const [scope, setScope] = useState<MarketScope>(() => {
    if (initialSession) return initialSession.scope;
    if (marketScanRequest && !dataTaskIsRunning(readActiveDataTask())) return marketScanRequest.scope;
    return "ALL";
  });
  const [horizonChoice, setHorizonChoice] = useState<HorizonChoice>(initialHorizonChoice);
  const [job, setJob] = useState<BacktestJob<ScannerResponse> | null>(null);
  const [result, setResult] = useState<ScannerResponse | null>(initialSession?.result ?? null);
  const [liveChoice,setLiveChoice]=useState<{key:string;live:boolean}>();
  const [liveRequest,setLiveRequest]=useState(0);
  const [optionsOpen,setOptionsOpen]=useState(false);
  const [liveNote,setLiveNote]=useState("");
  const [workspaceTab, setWorkspaceTab] = useState<"analysis" | "history">("analysis");
  // Only a newly completed foreground job animates. Restored results stay still.
  const [revealJobId, setRevealJobId] = useState<string | null>(null);
  const [forecastRequest,setForecastRequest]=useState<{row:ScannerCandidate;days:Horizon}>();
  const [selectedCandidateKey, setSelectedCandidateKey] = useState<string | null>(
    initialSession?.selectedCandidateKey
      ?? (initialSession?.result?.candidate_recheck ? null
        : (initialSession?.result?.candidates?.[0] ? candidateKey(initialSession.result.candidates[0]) : null)),
  );
  const [error, setError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(initialSession?.showMore ?? false);
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<string[]>(initialSession?.expandedEvidenceIds ?? []);
  const [completedAt, setCompletedAt] = useState<number | null>(initialSession?.completedAt ?? null);
  const [restoredFromSession, setRestoredFromSession] = useState(Boolean(initialSession));
  const [clock, setClock] = useState(Date.now());
  const [freshnessFailure, setFreshnessFailure] = useState<ScannerFreshnessResponse | null>(null);
  const [dataPlanBusy, setDataPlanBusy] = useState(false);
  const [evidencePlanBusy, setEvidencePlanBusy] = useState(false);
  const [pendingEvidencePlan, setPendingEvidencePlan] = useState<{
    candidate: ScannerCandidate; plan: ScannerEvidenceDataPlan;
  } | null>(null);
  const [pendingDataPlan, setPendingDataPlan] = useState<{
    plan: ScannerDataPlan; pinnedAsOfDate: string | null;
    recheckCandidate: ScannerRecheckCandidate | null;
  } | null>(null);
  const [dateNotice, setDateNotice] = useState<string | null>(null);
  const [managedStocks, setManagedStocks] = useState<HoldingStock[]>([]);
  const [holdingsLoading, setHoldingsLoading] = useState(false);
  const [holdingsReady, setHoldingsReady] = useState(false);
  const [holdingActionBusyKey, setHoldingActionBusyKey] = useState<string | null>(null);
  const [holdingNotice, setHoldingNotice] = useState<{ message: string; candidate: ExplorationRow } | null>(null);
  const [holdingError, setHoldingError] = useState<string | null>(null);
  const [holdingDialogCandidate, setHoldingDialogCandidate] = useState<ScannerCandidate | null>(null);
  const [holdingQuantity, setHoldingQuantity] = useState("1");
  const [holdingAveragePrice, setHoldingAveragePrice] = useState("");
  const [holdingEffectiveAt, setHoldingEffectiveAt] = useState(localDateTimeInputValue());
  const [storedReviews, setStoredReviews] = useState<JevMonitorItem[]>([]);
  const [storedReviewLoading, setStoredReviewLoading] = useState(false);
  const [storedReviewError, setStoredReviewError] = useState<string | null>(null);
  const [reviewRefresh, setReviewRefresh] = useState(0);
  const pollRef = useRef<number | null>(null);
  const dataPlanInFlightRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);
  const lastProgressAtRef = useRef<number | null>(null);
  const lastProgressSignatureRef = useRef("");
  const preferredCandidateKeyRef = useRef<string | null>(null);
  const scannerSelectionToPreserveRef = useRef<string | null>(null);
  const holdingsLoadRequestIdRef = useRef(0);
  const savedScrollRef = useRef(initialSession?.scrollY ?? 0);
  const didRestoreScrollRef = useRef(false);
  const didResumeJobRef = useRef(false);
  const pollObserverGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const progressRef = useRef<HTMLElement | null>(null);

  const captureId = result?.prospective_capture?.canonical_capture_id
    || result?.prospective_capture?.capture_id || null;
  const storedReviewKey = result?.generated_at || "";
  useEffect(() => {
    let active = true;
    setStoredReviews([]);
    setStoredReviewError(null);
    if (!result || !captureId || !aiReviewEnabled || !aiReviewAvailable
      || aiReviewFeatureStatus !== "ACTIVE") {
      setStoredReviewLoading(false);
      return () => { active = false; };
    }
    setStoredReviewLoading(true);
    void getJevReviews(captureId)
      .then(response => {
        if (!active) return;
        if (!response.available || response.capture_id !== captureId) {
          setStoredReviewError("저장된 검토 자료가 현재 분석과 일치하지 않아요.");
          return;
        }
        setStoredReviews(response.items);
      })
      .catch(() => {
        if (active) setStoredReviewError("저장된 AI 검토 결과를 확인하지 못했어요.");
      })
      .finally(() => { if (active) setStoredReviewLoading(false); });
    return () => { active = false; };
  }, [captureId, storedReviewKey, aiReviewEnabled, aiReviewAvailable, aiReviewFeatureStatus, reviewRefresh]);

  const liveKey=result?scannerViewKey(result,completedAt):"";
  const live=!!result && !result.candidate_recheck &&
    (liveChoice?.key===liveKey?liveChoice.live:liveView(liveKey).live!==false);
  const setLive=useCallback((active:boolean)=>{
    liveView(liveKey).live=active;
    setLiveChoice({key:liveKey,live:active});
  },[liveKey]);
  const jobBusy = job?.status === "queued" || job?.status === "running";
  const busy = jobBusy || dataPlanBusy || evidencePlanBusy;
  const progress = job?.progress;
  const managedStockMap = useMemo(
    () => new Map(managedStocks.map((stock) => [managedStockKey(stock.market, stock.ticker), stock])),
    [managedStocks],
  );
  const reviewFor = (candidate: ScannerCandidate, index: number): JevMonitorItem | null =>
    storedReviews.find(item =>
      matchStoredJevReview(item, candidate, captureId, index)
    ) ?? null;
  const evidenceJobStage = Boolean(
    jobBusy
    && preferredCandidateKeyRef.current
    && (job?.stage === "queued" || String(job?.stage || "").startsWith("evidence_")),
  );

  async function loadManagedStocks() {
    if (!result) {
      setManagedStocks([]);
      setHoldingsReady(false);
      setHoldingsLoading(false);
      return;
    }
    const requestId = ++holdingsLoadRequestIdRef.current;
    setHoldingsLoading(true);
    setHoldingsReady(false);
    setHoldingError(null);
    try {
      const stocks = await listHoldingStocks();
      if (requestId !== holdingsLoadRequestIdRef.current) return;
      setManagedStocks(stocks);
      setHoldingsReady(true);
    } catch (loadError) {
      if (requestId !== holdingsLoadRequestIdRef.current) return;
      setHoldingsReady(false);
      setHoldingError(loadError instanceof Error ? loadError.message : "내 종목 등록 상태를 불러오지 못했습니다.");
    } finally {
      if (requestId === holdingsLoadRequestIdRef.current) setHoldingsLoading(false);
    }
  }

  useEffect(() => {
    // TRACK.1.10.1: accept Scanner results completed from another entry point
    // (for example Stock Tracking) without requiring a page round-trip.
    if (!sharedSession?.result || jobBusy || sharedSession.result === result) return;
    setScope(sharedSession.scope);
    setResult(sharedSession.result);
    setSelectedCandidateKey(
      sharedSession.selectedCandidateKey
        ?? (sharedSession.result.candidate_recheck ? null
          : (sharedSession.result.candidates?.[0] ? candidateKey(sharedSession.result.candidates[0]) : null)),
    );
    setShowMore(sharedSession.showMore);
    setExpandedEvidenceIds(sharedSession.expandedEvidenceIds);
    setCompletedAt(sharedSession.completedAt);
    setRestoredFromSession(true);
    savedScrollRef.current = sharedSession.scrollY;
  }, [sharedSession, jobBusy, result]);

  useEffect(() => {
    if (!result) {
      holdingsLoadRequestIdRef.current += 1;
      setManagedStocks([]);
      setHoldingsReady(false);
      setHoldingsLoading(false);
      return undefined;
    }
    void loadManagedStocks();
    return () => {
      holdingsLoadRequestIdRef.current += 1;
    };
  }, [result?.generated_at]);

  useEffect(() => {
    const onScroll = () => {
      savedScrollRef.current = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!result) return;
    writeScannerSession({
      scope,
      result,
      completedAt: completedAt ?? Date.now(),
      scrollY: savedScrollRef.current,
      showMore,
      expandedEvidenceIds,
      selectedCandidateKey,
    });
  }, [scope, result, completedAt, showMore, expandedEvidenceIds, selectedCandidateKey]);

  useEffect(() => {
    if (!initialSession || !result || didRestoreScrollRef.current) return;
    didRestoreScrollRef.current = true;
    const target = Math.max(0, initialSession.scrollY);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.scrollTo({ top: target, behavior: "auto" }));
    });
  }, [initialSession, result]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pollObserverGenerationRef.current += 1;
      if (pollRef.current != null) window.clearTimeout(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (didResumeJobRef.current) return;
    didResumeJobRef.current = true;
    const saved = readActiveDataTask();
    if (!saved || saved.kind !== "scanner") return;

    const observerGeneration = ++pollObserverGenerationRef.current;
    const observerIsCurrent = () => {
      const activeTask = readActiveDataTask();
      return mountedRef.current
        && pollObserverGenerationRef.current === observerGeneration
        && activeTask?.kind === "scanner"
        && activeTask.jobId === saved.jobId;
    };

    setScope(saved.scope);
    preferredCandidateKeyRef.current = saved.selectedCandidateKey ?? null;
    startedAtRef.current = saved.startedAt;
    lastProgressAtRef.current = Date.now();
    void fetchBacktestJob<ScannerResponse>(saved.jobId)
      .then((latest) => {
        if (!observerIsCurrent()) return;
        setJob(latest);
        if (latest.status === "completed" && latest.result) {
          const completedAtValue = Date.now();
          latest.result = restoreExploration(latest.result, readScannerSession()?.result);
          const latestCandidates = [...latest.result.candidates, ...latest.result.more_candidates];
          const preferredKey = saved.selectedCandidateKey ?? null;
          const preferredCandidate = preferredKey
            ? latestCandidates.find((candidate) => candidateKey(candidate) === preferredKey) ?? null
            : null;
          const nextSelectedKey = scannerSelectionAfterRecheck(latest.result, preferredKey);
          const nextExpandedEvidenceIds = preferredCandidate ? [evidenceKey(preferredCandidate)] : [];
          if (!observerIsCurrent()) return;
          writeScannerSession({
            scope: saved.scope,
            result: latest.result,
            completedAt: completedAtValue,
            scrollY: 0,
            showMore: false,
            expandedEvidenceIds: nextExpandedEvidenceIds,
            selectedCandidateKey: nextSelectedKey,
          });
          setResult(latest.result);
          setSelectedCandidateKey(nextSelectedKey);
          setExpandedEvidenceIds(nextExpandedEvidenceIds);
          setCompletedAt(completedAtValue);
          setRestoredFromSession(false);
          preferredCandidateKeyRef.current = null;
          clearActiveDataTask();
          return;
        }
        if (latest.status === "queued" || latest.status === "running") {
          void poll(saved.jobId, saved.scope, saved.allowLargeSync, saved.startedAt, observerGeneration);
          requestAnimationFrame(() => {
            if (!observerIsCurrent()) return;
            requestAnimationFrame(() => {
              if (observerIsCurrent()) progressRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            });
          });
          return;
        }
        if (observerIsCurrent()) clearActiveDataTask();
      })
      .catch(() => {
        if (!observerIsCurrent()) return;
        setError("진행 중이던 작업 상태를 확인하지 못했습니다. 서버가 재시작되었을 수 있습니다.");
      });
  }, []);

  useEffect(() => {
    if (!busy) return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!dateNotice) return undefined;
    const timer = window.setTimeout(() => setDateNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [dateNotice]);

  function stockItem(candidate: Pick<ScannerCandidate, "market" | "code" | "name" | "data_date">): StockSearchItem {
    return {
      code: candidate.code,
      standard_code: candidate.code,
      name: candidate.name,
      full_name: candidate.name,
      english_name: "",
      market: candidate.market,
      market_name: candidate.market,
      security_group: "주식",
      section: "",
      stock_type: "보통주",
      listed_date: "",
      listed_shares: null,
      analysis_as_of_date: candidate.data_date || null,
    };
  }

  async function poll(
    jobId: string,
    jobScope: MarketScope = scope,
    allowLargeSync = false,
    startedAt = startedAtRef.current ?? Date.now(),
    observerGeneration = pollObserverGenerationRef.current,
  ) {
    const observerIsCurrent = () => {
      const activeTask = readActiveDataTask();
      return mountedRef.current
        && pollObserverGenerationRef.current === observerGeneration
        && activeTask?.kind === "scanner"
        && activeTask.jobId === jobId;
    };

    try {
      const latest = await fetchBacktestJob<ScannerResponse>(jobId);
      if (!observerIsCurrent()) return;
      const signature = JSON.stringify({
        stage: latest.stage,
        current: latest.progress?.current,
        percent: latest.progress?.percent,
        details: latest.progress?.details,
      });
      if (signature !== lastProgressSignatureRef.current) {
        lastProgressSignatureRef.current = signature;
        lastProgressAtRef.current = Date.now();
      }
      setJob(latest);
      writeActiveDataTask({
        kind: "scanner",
        jobId,
        scope: jobScope,
        allowLargeSync,
        status: latest.status,
        stage: latest.stage,
        message: latest.error || latest.progress?.message || "작업 상태 확인 중",
        current: latest.progress?.current ?? null,
        total: latest.progress?.total ?? null,
        percent: latest.progress?.total > 0 ? latest.progress?.percent ?? null : null,
        updatedAt: latest.updated_at ?? null,
        startedAt,
        selectedCandidateKey: preferredCandidateKeyRef.current,
      });
      const latestDetails = latest.progress?.details ?? {};
      const resolvedProgressDate = typeof latestDetails.resolved_as_of_date === "string"
        ? latestDetails.resolved_as_of_date
        : null;
      if (latestDetails.date_changed === true && resolvedProgressDate) {
        setDateNotice(resolvedProgressDate);
      }
      if (latest.status === "completed" && latest.result) {
        const completedAtValue = Date.now();
        latest.result = restoreExploration(latest.result, readScannerSession()?.result);
        const latestCandidates = [...latest.result.candidates, ...latest.result.more_candidates];
        const evidencePreferredKey = preferredCandidateKeyRef.current;
        const preferredKey = evidencePreferredKey ?? scannerSelectionToPreserveRef.current;
        const preferredCandidate = preferredKey
          ? latestCandidates.find((candidate) => candidateKey(candidate) === preferredKey) ?? null
          : null;
        const nextSelectedKey = scannerSelectionAfterRecheck(latest.result, preferredKey);
        const latestEvidenceKeys = new Set(latestCandidates.map((candidate) => evidenceKey(candidate)));
        const nextExpandedEvidenceIds = evidencePreferredKey && preferredCandidate
          ? [evidenceKey(preferredCandidate)]
          : expandedEvidenceIds.filter((key) => latestEvidenceKeys.has(key));
        // TRACK.1.9: commit completed Scanner result synchronously so Tracking
        // sees the same result even if the user navigates before React effects run.
        writeScannerSession({
          scope: jobScope,
          result: latest.result,
          completedAt: completedAtValue,
          scrollY: window.scrollY,
          showMore: false,
          expandedEvidenceIds: nextExpandedEvidenceIds,
          selectedCandidateKey: nextSelectedKey,
        });
        setScope(jobScope);
        setResult(latest.result);
        if (evidencePreferredKey && preferredCandidate) {
          setForecastRequest(prev=>prev && candidateKey(prev.row)===evidencePreferredKey
            ? {row:preferredCandidate,days:prev.days}:undefined);
        }
        setWorkspaceTab("analysis");
        setRevealJobId(latest.job_id);
        if (window.matchMedia("(max-width: 760px)").matches && !latest.result.candidate_recheck
          && progressRef.current && progressRef.current.getBoundingClientRect().bottom > 0
          && progressRef.current.getBoundingClientRect().top < window.innerHeight) {
          window.requestAnimationFrame(showCandidateList);
        }
        setSelectedCandidateKey(nextSelectedKey);
        setShowMore(false);
        setExpandedEvidenceIds(nextExpandedEvidenceIds);
        setCompletedAt(completedAtValue);
        setRestoredFromSession(false);
        savedScrollRef.current = window.scrollY;
        preferredCandidateKeyRef.current = null;
        scannerSelectionToPreserveRef.current = null;
        clearActiveDataTask();
        return;
      }
      if (latest.status === "failed") {
        const freshnessValue: unknown = latestDetails.freshness_failure;
        const freshness = (
          freshnessValue !== null
          && typeof freshnessValue === "object"
          && !Array.isArray(freshnessValue)
        )
          ? freshnessValue as ScannerFreshnessResponse
          : undefined;
        if (freshness) {
          setFreshnessFailure(freshness);
          setError(null);
        } else {
          setError(latest.error || (preferredCandidateKeyRef.current
            ? "3년 검증 데이터 준비 또는 재분석 중 오류가 발생했습니다."
            : "종목 찾기 중 오류가 발생했습니다."));
        }
        scannerSelectionToPreserveRef.current = null;
        clearActiveDataTask();
        return;
      }
      if (latest.status === "cancelled") {
        scannerSelectionToPreserveRef.current = null;
        clearActiveDataTask();
        return;
      }
      if (!observerIsCurrent()) return;
      pollRef.current = window.setTimeout(
        () => void poll(jobId, jobScope, allowLargeSync, startedAt, observerGeneration),
        700,
      );
    } catch (err) {
      if (!observerIsCurrent()) return;
      scannerSelectionToPreserveRef.current = null;
      setError(err instanceof Error ? err.message : (preferredCandidateKeyRef.current
        ? "3년 검증 데이터 준비 상태를 확인하지 못했습니다."
        : "종목 찾기 상태를 확인하지 못했습니다."));
    }
  }

  async function runScanner(
    forceRefresh = false,
    allowLargeSync = false,
    pinnedAsOfDate: string | null = null,
    recheckCandidate: ScannerRecheckCandidate | null = null,
    repairHistory = false,
  ) {
    if (busy || dataPlanInFlightRef.current) return;
    if (marketScanRequest) onMarketScanRequestHandled?.();
    setWorkspaceTab("analysis");
    // Large transfer is explicit consent. Small requests proceed automatically.
    if (!allowLargeSync && (!forceRefresh || recheckCandidate !== null)) {
      dataPlanInFlightRef.current = true;
      setDataPlanBusy(true);
      try {
        const plan = await planScannerData({
          market_scope: scope,
          as_of_date: pinnedAsOfDate,
          candidate_limit: 5,
        });
        if (!mountedRef.current) return;
        if (plan.status === "APPROVAL_REQUIRED") {
          setPendingDataPlan({ plan, pinnedAsOfDate, recheckCandidate });
          setError(null);
          return;
        }
        if (plan.status !== "AUTO_ALLOWED") {
          setPendingDataPlan(null);
          setError(plan.status === "REVIEW_BUDGET"
            ? "오늘 사용할 수 있는 시장 데이터 요청량을 먼저 확인해야 해요. 이미 준비된 데이터는 유지돼요."
            : "시장 데이터 저장 상태를 확인할 수 없어요. 데이터 준비 상태를 점검해 주세요.");
          return;
        }
      } catch (error) {
        if (mountedRef.current) {
          setError(error instanceof Error ? error.message : "시장 데이터 상태를 확인하지 못했어요.");
        }
        return;
      } finally {
        dataPlanInFlightRef.current = false;
        if (mountedRef.current) setDataPlanBusy(false);
      }
    }
    setPendingDataPlan(null);
    setPendingEvidencePlan(null);
    setRevealJobId(null);
    const observerGeneration = ++pollObserverGenerationRef.current;
    scannerSelectionToPreserveRef.current = result && selectedCandidateKey ? selectedCandidateKey : null;
    preferredCandidateKeyRef.current = null;
    if (pollRef.current != null) window.clearTimeout(pollRef.current);
    setError(null);
    setFreshnessFailure(null);
    if (!result) {
      setShowMore(false);
      setExpandedEvidenceIds([]);
    }
    const started = Date.now();
    startedAtRef.current = started;
    lastProgressAtRef.current = started;
    lastProgressSignatureRef.current = "";
    setClock(started);

    try {
      const request = {
        market_scope: scope,
        as_of_date: pinnedAsOfDate ?? undefined,
        // The scanner job now owns freshness preparation so the same cancellable
        // progress stream covers latest-EOD verification and candidate analysis.
        known_data_date: pinnedAsOfDate
          ? undefined
          : (result?.requested_as_of ?? latestScannerDataDate(result)),
        candidate_limit: 5,
        ...(horizonChoice !== "LEGACY_UNSPECIFIED" ? {
          horizon_intent: horizonChoice,
          horizon_purpose: "LOCAL_REVIEW_ONLY" as const,
        } : {}),
        // The saved baseline has no extended exploration rows. Keep the
        // regular data-plan/approval step above and the seed amount local.
        ...(cap && !recheckCandidate ? {expand_review: true} : {}),
        force_refresh: repairHistory || forceRefresh || recheckCandidate !== null || Boolean(cap && !result?.exploration_rows),
        allow_large_sync: allowLargeSync,
        recheck_candidate: recheckCandidate ?? undefined,
      } as Parameters<typeof createScannerJob>[0] & { known_data_date?: string | null };
      const created = await createScannerJob(request);
      if (!mountedRef.current || pollObserverGenerationRef.current !== observerGeneration) return;
      setJob(created);
      writeActiveDataTask({
        kind: "scanner",
        jobId: created.job_id,
        scope,
        allowLargeSync,
        status: created.status,
        stage: created.stage,
        message: created.progress?.message || (allowLargeSync ? "시장 데이터 준비를 시작합니다." : "종목 찾기를 시작합니다."),
        current: created.progress?.current ?? null,
        total: created.progress?.total ?? null,
        percent: created.progress?.total > 0 ? created.progress?.percent ?? null : null,
        updatedAt: created.updated_at ?? null,
        startedAt: started,
      });
      if (allowLargeSync) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            progressRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            progressRef.current?.focus({ preventScroll: true });
          });
        });
      }
      void poll(created.job_id, scope, allowLargeSync, started, observerGeneration);
    } catch (err) {
      if (!mountedRef.current || pollObserverGenerationRef.current !== observerGeneration) return;
      scannerSelectionToPreserveRef.current = null;
      setError(err instanceof Error ? err.message : "종목 찾기를 시작하지 못했습니다.");
    }
  }

  async function prepareCandidateEvidence(candidate: ScannerCandidate, approvedLargeSync = false) {
    if (busy || !result) return;
    if (!approvedLargeSync) {
      setEvidencePlanBusy(true);
      try {
        const plan = await planScannerEvidenceData({
          market: candidate.market,
          code: candidate.code,
          strategy: candidate.strategy,
          data_end: candidate.data_date,
          market_scope: scope,
          candidate_limit: 5,
        });
        if (!mountedRef.current) return;
        if (plan.status === "APPROVAL_REQUIRED") {
          setPendingEvidencePlan({ candidate, plan });
          setError(null);
          return;
        }
        if (plan.status !== "AUTO_ALLOWED") {
          setPendingEvidencePlan(null);
          setError(plan.status === "REVIEW_BUDGET"
            ? "3년 과거 데이터 요청량이 남은 KRX 일일 예산을 초과합니다. 나중에 다시 확인해주세요."
            : "3년 과거 데이터 저장 상태를 안전하게 확인할 수 없습니다.");
          return;
        }
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : "3년 데이터 요청량을 확인하지 못했습니다.");
        return;
      } finally {
        if (mountedRef.current) setEvidencePlanBusy(false);
      }
    }
    setPendingEvidencePlan(null);
    const observerGeneration = ++pollObserverGenerationRef.current;
    scannerSelectionToPreserveRef.current = null;
    if (pollRef.current != null) window.clearTimeout(pollRef.current);
    setError(null);
    setFreshnessFailure(null);
    const started = Date.now();
    const selectionKey = candidateKey(candidate);
    preferredCandidateKeyRef.current = selectionKey;
    startedAtRef.current = started;
    lastProgressAtRef.current = started;
    lastProgressSignatureRef.current = "";
    setClock(started);

    try {
      const created = await createScannerEvidenceJob({
        market: candidate.market,
        code: candidate.code,
        strategy: candidate.strategy,
        data_end: candidate.data_date,
        market_scope: scope,
        candidate_limit: 5,
        allow_large_sync: approvedLargeSync,
      });
      if (!mountedRef.current || pollObserverGenerationRef.current !== observerGeneration) return;
      setJob(created);
      writeActiveDataTask({
        kind: "scanner",
        jobId: created.job_id,
        scope,
        allowLargeSync: approvedLargeSync,
        status: created.status,
        stage: created.stage,
        message: created.progress?.message || "3년 검증 데이터 준비를 시작합니다.",
        current: created.progress?.current ?? null,
        total: created.progress?.total ?? null,
        percent: created.progress?.total > 0 ? created.progress?.percent ?? null : null,
        updatedAt: created.updated_at ?? null,
        startedAt: started,
        selectedCandidateKey: selectionKey,
      });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          progressRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          progressRef.current?.focus({ preventScroll: true });
        });
      });
      void poll(created.job_id, scope, false, started, observerGeneration);
    } catch (err) {
      if (!mountedRef.current || pollObserverGenerationRef.current !== observerGeneration) return;
      preferredCandidateKeyRef.current = null;
      setError(err instanceof Error ? err.message : "3년 검증 데이터 준비를 시작하지 못했습니다.");
    }
  }

  function upsertManagedStock(stock: HoldingStock) {
    setManagedStocks((current) => {
      const key = managedStockKey(stock.market, stock.ticker);
      const existingIndex = current.findIndex((item) => managedStockKey(item.market, item.ticker) === key);
      if (existingIndex < 0) return [...current, stock];
      const next = [...current];
      next[existingIndex] = stock;
      return next;
    });
  }

  async function addCandidateToWatch(candidate: ExplorationRow) {
    const key = candidateKey(candidate);
    const existing = managedStockMap.get(key);
    if (!holdingsReady || existing?.watch_enabled || holdingActionBusyKey) return;
    setHoldingActionBusyKey(`watch:${key}`);
    setHoldingError(null);
    setHoldingNotice(null);
    try {
      const response = await addWatchStock({
        market: candidate.market,
        ticker: candidate.code,
        name: candidate.name,
      });
      upsertManagedStock(response.stock);
      setHoldingNotice({
        message: response.created
          ? `${candidate.name} 관심 등록 · ${response.watch_analysis?.status==="DATA_REQUIRED"||response.watch_analysis?.status==="FAILED"?"분석 자료 확인 필요":"등록 완료"}`
          : `${candidate.name}을(를) 관심 상태로 변경했습니다.`,
        candidate,
      });
    } catch (watchError) {
      setHoldingError(watchError instanceof Error ? watchError.message : "관심 종목을 추가하지 못했습니다.");
    } finally {
      setHoldingActionBusyKey(null);
    }
  }

  function openHoldingRegistration(candidate: ScannerCandidate) {
    const existing = managedStockMap.get(candidateKey(candidate));
    if (!holdingsReady || existing?.is_held || holdingActionBusyKey) return;
    setHoldingError(null);
    setHoldingQuantity("1");
    setHoldingAveragePrice(
      candidate.current_price != null && Number.isFinite(candidate.current_price)
        ? String(Math.max(1, Math.round(candidate.current_price)))
        : "",
    );
    setHoldingEffectiveAt(localDateTimeInputValue());
    setHoldingDialogCandidate(candidate);
  }

  async function submitHoldingRegistration() {
    const candidate = holdingDialogCandidate;
    if (!candidate || holdingActionBusyKey) return;
    const quantity = Number(holdingQuantity);
    const averagePrice = Number(holdingAveragePrice);
    const effectiveAt = effectiveAtIso(holdingEffectiveAt);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setHoldingError("보유 수량은 0보다 커야 합니다.");
      return;
    }
    if (!Number.isFinite(averagePrice) || averagePrice <= 0) {
      setHoldingError("평균단가를 입력해주세요.");
      return;
    }
    if (!effectiveAt) {
      setHoldingError("보유 상태 기준 시각을 확인해주세요.");
      return;
    }

    const key = candidateKey(candidate);
    setHoldingActionBusyKey(`held:${key}`);
    setHoldingError(null);
    setHoldingNotice(null);
    try {
      const response = await registerHeldStock({
        market: candidate.market,
        ticker: candidate.code,
        name: candidate.name,
        quantity: String(quantity),
        average_price: String(averagePrice),
        effective_at: effectiveAt,
      });
      upsertManagedStock(response.stock);
      setHoldingDialogCandidate(null);
      setHoldingNotice({
        message: `${candidate.name}을(를) ${formatNumber(quantity)}주 기존 보유 상태로 등록했습니다.`,
        candidate,
      });
    } catch (heldError) {
      setHoldingError(heldError instanceof Error ? heldError.message : "기존 보유 상태를 등록하지 못했습니다.");
    } finally {
      setHoldingActionBusyKey(null);
    }
  }

  function openCandidateInHoldings(candidate: ExplorationRow) {
    onOpenHoldings?.({
      market: candidate.market,
      ticker: candidate.code,
      name: candidate.name,
    });
  }

  function persistBeforeNavigation() {
    if (!result) return;
    const scrollY = window.scrollY;
    savedScrollRef.current = scrollY;
    writeScannerSession({
      scope,
      result,
      completedAt: completedAt ?? Date.now(),
      scrollY,
      showMore,
      expandedEvidenceIds,
      selectedCandidateKey,
    });
  }

  function analyzeCandidate(candidate: ScannerCandidate) {
    persistBeforeNavigation();
    try {
      window.sessionStorage.setItem("stockscope-scanner-analysis-context", JSON.stringify({
        code: candidate.code,
        market: candidate.market,
        data_date: candidate.data_date,
        strategy: candidate.strategy,
        strategy_easy_name: candidate.strategy_easy_name,
        strategy_name: candidate.strategy_name,
        action: candidate.action,
        action_label: candidate.action_label,
        passed: candidate.conditions.passed,
        total: candidate.conditions.total,
        risk_status: candidate.risk.status,
        saved_at: Date.now(),
      }));
    } catch {
      // Navigation still works even when sessionStorage is unavailable.
    }
    onAnalyzeStock(stockItem(candidate), result ? scannerOriginEvidence(candidate, result) : null);
  }

  function onWorkspaceTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    let target: "analysis" | "history" | null = null;
    if (event.key === "ArrowRight" || event.key === "End") target = "history";
    if (event.key === "ArrowLeft" || event.key === "Home") target = "analysis";
    if (!target) return;
    event.preventDefault();
    setWorkspaceTab(target);
    document.getElementById("scanner-tab-" + target)?.focus();
  }

  function changeScope(value: MarketScope) {
    if (!marketScopeSwitchAllowed(busy, dataTaskIsRunning(readActiveDataTask())) || value === scope) return;
    if (pollRef.current != null) window.clearTimeout(pollRef.current);
    clearScannerSession();
    setScope(value);
    setJob(null);
    setRevealJobId(null);
    setResult(null);
    setSelectedCandidateKey(null);
    setError(null);
    setShowMore(false);
    setExpandedEvidenceIds([]);
    setCompletedAt(null);
    setRestoredFromSession(false);
    setFreshnessFailure(null);
    setPendingDataPlan(null);
    setPendingEvidencePlan(null);
    setDateNotice(null);
    savedScrollRef.current = 0;
    didRestoreScrollRef.current = true;
  }

  function toggleEvidence(candidate: ScannerCandidate, open: boolean) {
    const key = evidenceKey(candidate);
    setExpandedEvidenceIds((current) => {
      if (open) return current.includes(key) ? current : [...current, key];
      return current.filter((item) => item !== key);
    });
  }

  function selectCandidateForReview(candidate: ScannerCandidate, days?:Horizon) {
    setForecastRequest(days ? {row:candidate,days} : undefined);
    setSelectedCandidateKey(candidateKey(candidate));
    // On mobile the detail follows the list. On shorter desktops it may be
    // off-screen after expanding ten additional rows. Guide to it only then.
    window.requestAnimationFrame(() => {
      const detail = document.getElementById("scanner-selected-details");
      if (!detail) return;
      const bounds = detail.getBoundingClientRect();
      const mobile = window.matchMedia("(max-width: 800px)").matches;
      const offscreen = bounds.bottom < 85 || bounds.top >= window.innerHeight;
      if (mobile || offscreen) {
        detail.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  function toggleMoreCandidates() {
    const next = !showMore;
    // Preserve a selected additional candidate; keep it visible as a pinned row
    // while the rest of the additional list is collapsed.
    setShowMore(next);
  }

  async function cancel() {
    if (!job?.job_id || !busy) return;
    if (pollRef.current != null) window.clearTimeout(pollRef.current);
    try {
      const cancelled = await cancelBacktestJob<ScannerResponse>(job.job_id);
      setJob(cancelled);
      clearActiveDataTask();
    } catch (err) {
      setError(err instanceof Error ? err.message : "작업 취소에 실패했습니다.");
    }
  }

  const marketText = useMemo(() => {
    if (!result?.market_summary?.length) return "아직 시장 상태를 계산하지 않았습니다.";
    return result.market_summary.map((item) => `${item.market} ${regimeLabel[item.regime] ?? item.regime}`).join(" · ");
  }, [result]);

  const progressDetails = (progress?.details ?? {}) as Record<string, unknown>;
  const elapsedSeconds = startedAtRef.current == null ? 0 : Math.max(0, (clock - startedAtRef.current) / 1000);
  const staleSeconds = lastProgressAtRef.current == null ? 0 : Math.max(0, (clock - lastProgressAtRef.current) / 1000);
  const progressView = scannerProgressView(job?.stage, progressDetails);
  const activeRows = progressView.analysisStarted ? progressView.analysisRows : progressView.prepRows;
  const activeStage = activeRows.find((item) => item.status === "active" || item.status === "failed");
  const stageCountText = progressView.analysisStarted
    ? `분석 단계 ${progressView.analysisDone} / ${ANALYSIS_STAGES.length}`
    : `준비 단계 ${progressView.prepDone} / ${progressView.prepRows.length}`;
  const preparationItems = result?.preparation_required ?? [];
  const preparationRequests = preparationItems.reduce((sum, item) => sum + Number(item.estimated_network_requests || 0), 0);
  const noAnalyzedData = Boolean(result && result.summary.universe_total === 0 && preparationItems.length > 0);
  const analysisDateResolution = resolveScannerDataDate(result);
  const analysisDataDate = analysisDateResolution.date;
  const analysisDateMismatch = Boolean(result && !analysisDateResolution.aligned);
  const restoredOnDifferentDay = Boolean(initialSession && restoredFromSession && localDateKey(initialSession.completedAt) !== localDateKey());
  const needsFreshnessCheck = Boolean(restoredOnDifferentDay || analysisDateMismatch);
  const allCandidates = useMemo(
    () => result ? [...result.candidates, ...result.more_candidates] : [],
    [result],
  );
  const affordable = useMemo(() => cap === null ? allCandidates
    : allCandidates.filter(row => purchase(cap, row.current_price, budget.fee)), [allCandidates, cap, budget.fee]);
  const allocationDate = result && !result.partial_data && !needsFreshnessCheck && !jobBusy
    && result.requested_as_of===analysisDataDate && holdingsReady && !holdingsLoading
    && Object.values(result.data_dates ?? {}).every(d=>d===analysisDataDate) ? analysisDataDate : null;
  const limitWon = riskPct && cap ? Math.floor(Number(budget.amount)*riskPct/100) : undefined;
  const expansion = result?.expanded_review;
  const reserve = expansion && !expansion.failed ? expansion.reserve : undefined;
  const {extra,backups} = useMemo(() => {
    if (!cap || !allocationDate || !expansion || expansion.failed) return {extra:[],backups:[]};
    const seen = new Set(allCandidates.map(row => row.code));
    function eligible(row:ScannerCandidate) {
      const evidence = row.historical_evidence;
      if (!cap || seen.has(row.code) || row.data_date !== allocationDate || !isEntryCandidate(row)
          || !evidence?.verified || !evidence.sample_sufficient || !["GOOD","FAIR"].includes(evidence.status)
          || !purchase(cap,row.current_price,budget.fee)) return false;
      seen.add(row.code);
      return true;
    }
    return {extra:expansion.candidates.filter(eligible),
      backups:reserve?.candidates.filter(row=>row.review_tier==="READY" && eligible(row)) ?? []};
  }, [expansion,reserve,allCandidates,cap,allocationDate,budget.fee]);
  const initialPool=useMemo(()=>[...affordable,...extra],[affordable,extra]);
  const [omitted,setOmitted]=useState<{result:ScannerResponse|null;codes:Set<string>}>({result:null,codes:new Set()});
  const excluded=useMemo(()=>omitted.result===result?omitted.codes:result?retainedExclusions.get(result)??new Set<string>():new Set<string>(),[omitted,result]);
  function toggleExcluded(code:string) {
    const codes=new Set(excluded);
    if(codes.has(code))codes.delete(code);else codes.add(code);
    if(result)retainedExclusions.set(result,codes);
    setOmitted({result,codes});
  }
  const auto=!!(allocationDate && cap && workspaceTab==="analysis" && !busy);
  const heldCodes=useMemo(()=>new Set(managedStocks.filter(s=>s.is_held).map(s=>s.ticker)),[managedStocks]);
  const first=useCandidateScreen(result,initialPool,budget.fee,auto);
  const initialReview=useMemo(()=>allocationDate && cap ? screenAllocation(initialPool,first.findings,
    budget,heldCodes,allocationDate,limitWon,excluded,new Set(initialPool.filter(isEntryCandidate))) : null,
    [allocationDate,cap,initialPool,first.findings,budget,heldCodes,limitWon,excluded]);
  const emptyPlan=!!initialReview?.plan && !initialReview.pending && !initialReview.plan.positions.length;
  const expanded=auto && emptyPlan && backups.length>0;
  const second=useCandidateScreen(result,backups,budget.fee,expanded);
  const additional=useMemo(()=>expanded?[...extra,...backups]:extra,[expanded,extra,backups]);
  const additionalSet=useMemo(()=>new Set(additional),[additional]);
  const comparisonPool=useMemo(()=>expanded?[...initialPool,...backups]:initialPool,[expanded,initialPool,backups]);
  const entries=useMemo(()=>new Set(comparisonPool.filter(isEntryCandidate)),[comparisonPool]);
  const findings=useMemo(()=>expanded?new Map([...first.findings,...second.findings]):first.findings,
    [expanded,first.findings,second.findings]);
  const screen={...first,findings,reload:()=>{first.reload();second.reload();}};
  const review=useMemo(()=>expanded && allocationDate ? screenAllocation(comparisonPool,findings,budget,
    heldCodes,allocationDate,limitWon,excluded,entries) : initialReview,
    [expanded,allocationDate,comparisonPool,findings,budget,heldCodes,limitWon,excluded,entries,initialReview]);
  const snapshot=useMemo(()=>result&&allocationDate&&review?
    buildEntrySnapshot(result,comparisonPool,review,budget,limitWon,managedStocks,excluded):null,
    [result,allocationDate,review,comparisonPool,budget,limitWon,managedStocks,excluded]);
  useEffect(()=>{publishEntrySnapshot(snapshot);},[snapshot]);
  const allocation=review?.plan??null;
  const entryPlan=useMemo(()=>makeEntryPlan(allocationDate,review,budget,limitWon),[allocationDate,review,budget,limitWon]);
  useEffect(()=>{configureEntryMonitor(result,entryPlan,liveKey,holdingIdentity(managedStocks));},[result,entryPlan,liveKey,managedStocks]);
  const journalSnapshot=useMemo(()=>result&&review&&!live&&!busy&&!review.pending?
    decisionSnapshot(result,comparisonPool,review,budget,limitWon):null,
    [result,review,live,busy,comparisonPool,budget,limitWon]);

  const positionFor=(row:ScannerCandidate)=>allocation?.positions.find(p=>p.row===row);
  function allocationReason(row:ScannerCandidate) {
    const reason=review?.reasons.get(row), action=review?.actions.get(row);
    if (!reason || !action) return undefined;
    return reason.startsWith(action) || reason==="비교 중" ? reason : action+" · "+reason;
  }
  const [category,setCategory] = useState("검토 대상");
  const [diagnostics,setDiagnostics]=useState(false);
  const filters=useMemo(()=>{
    const primary=comparisonPool;
    const buckets=new Map<string,ScannerCandidate[]>([["전체",primary]]);
    if (review) {
      buckets.set("검토 대상",comparisonPool.filter(row=>reviewVisible(row,review,budget.fee)));
      for (const label of ["매수 검토","가격 대기","관심","분석 중","분석 미완료","매수 제외","이미 보유","직접 제외"]) {
        const group=comparisonPool.filter(row=>review.actions.get(row)===label);
        if (group.length || label==="매수 검토") buckets.set(label,group);
      }
    } else {
      buckets.set("당시 조건 충족",[...entries]);
      buckets.set("대기·주의",comparisonPool.filter(r=>!entries.has(r)));
    }
    return buckets;
  },[comparisonPool,review,entries,budget.fee]);
  const activeCategory=filters.has(category)?category:review?"검토 대상":"전체";
  const [keyword,setKeyword] = useState("");
  function clearFilters() {
    setCategory("검토 대상");
    setDiagnostics(false);
    setKeyword("");
  }
  useEffect(clearFilters,[result]);
  const narrowed = keyword.trim() !== "" || activeCategory !== (review?"검토 대상":"전체");
  const comparisonRows = useMemo(()=>{
    const query = keyword.replace(/\s/g,"").toLowerCase();
    const group=filters.get(activeCategory)!;
    if (!query) return group;
    return group.filter(row=>row.code.includes(query) || row.name.replace(/\s/g,"").toLowerCase().includes(query));
  },[filters,activeCategory,keyword]);
  const visible = useMemo(()=>!narrowed && !review ? affordable : comparisonRows.filter(row=>!additionalSet.has(row)),[narrowed,review,affordable,comparisonRows,additionalSet]);
  const visibleAdditional = comparisonRows.filter(row=>additionalSet.has(row))
    .sort((a,b)=>Number(!!positionFor(b))-Number(!!positionFor(a)));
  function openComparison(row: ScannerCandidate, days?: Horizon) {
    if (!comparisonRows.includes(row)) {
      setKeyword("");
      setDiagnostics(true);
      setCategory(filters.get("전체")?.includes(row)?"전체":
        (review?.actions.get(row)??"전체"));
    }
    selectCandidateForReview(row,days);
  }
  const extras = useMemo(() => cap && result?.exploration_rows
    ? result.exploration_rows.filter(row => purchase(cap, row.current_price, budget.fee)) : [], [result, cap, budget.fee]);
  const selectedCandidate = comparisonRows.find(row => candidateKey(row) === selectedCandidateKey)
    ?? (result?.candidate_recheck ? null : comparisonRows[0] ?? null);
  const selectedSampleIndex = selectedCandidate ? allCandidates.indexOf(selectedCandidate) : -1;
  // Group visible ties, while keeping original sample indexes for all evidence and actions.
  const displayLayout = useMemo(() => {
    if (visible === allCandidates) return buildScannerDisplayLayout(allCandidates, result?.candidates.length ?? 0);
    const layout = buildScannerDisplayLayout(visible, result?.candidates.length ?? 0);
    for (const group of [...layout.featured, ...layout.other]) {
      for (const member of group.members) {
        member.originalIndex = allCandidates.indexOf(member.candidate);
        member.fromOriginalMore = member.originalIndex >= layout.originalFeaturedCount;
      }
    }
    return layout;
  }, [allCandidates, visible, result]);
  const selectedIsExtra = visible === allCandidates
    ? selectedSampleIndex >= displayLayout.visibleFeaturedCount
    : !!selectedCandidate && visible.indexOf(selectedCandidate) >= displayLayout.visibleFeaturedCount;
  const selectedRank = selectedSampleIndex >= 0 ? selectedSampleIndex + 1 : null;
  const [showAuxProgress, setShowAuxProgress] = useState(false);

  useEffect(() => {
    if (!result) {
      if (selectedCandidateKey != null) setSelectedCandidateKey(null);
      return;
    }
    if (live) return; // Live filters must not change the selected historical row.
    // Keep a restored extra selection until budget and holdings validation completes.
    if (cap && !holdingsReady && expansion?.candidates.some(row=>candidateKey(row)===selectedCandidateKey)) return;
    if (comparisonRows.length === 0) {
      if (selectedCandidateKey != null) setSelectedCandidateKey(null);
      return;
    }
    // For a recheck with a filtered-out target, do not silently switch to
    // another stock. A subsequent manual selection of a new stock is respected.
    if (result.candidate_recheck) {
      if (selectedCandidateKey && !comparisonRows.some((candidate) => candidateKey(candidate) === selectedCandidateKey)) {
        setSelectedCandidateKey(null);
      }
      return;
    }
    if (!selectedCandidateKey || !comparisonRows.some((candidate) => candidateKey(candidate) === selectedCandidateKey)) {
      setSelectedCandidateKey(candidateKey(comparisonRows[0]));
    }
  }, [result, comparisonRows, selectedCandidateKey, cap, holdingsReady, expansion, live]);

  return (
    <div className="scanner-workspace">
      {marketScanRequest && scope !== marketScanRequest.scope && <section className="scanner-control-card" aria-label="시장 현황에서 선택한 탐색 범위">
        <div><strong>{marketScanRequest.scope} 후보 탐색</strong>
          <p>시장 기준일 {formatDate(marketScanRequest.referenceDate)} · 실행 시 최신 확정 일봉 확인</p>
          <small>범위를 바꾸면 현재 목록이 비워집니다. 탐색은 직접 실행하세요.</small>
        </div>
        <div className="scanner-control-actions">
          <button type="button" disabled={!marketScopeSwitchAllowed(busy,dataTaskIsRunning(readActiveDataTask()))}
            onClick={() => {
              if (!marketScopeSwitchAllowed(busy,dataTaskIsRunning(readActiveDataTask()))) return;
              changeScope(marketScanRequest.scope);
              onMarketScanRequestHandled?.();
            }}>{marketScanRequest.scope} 범위 선택</button>
          <button type="button" onClick={onMarketScanRequestHandled}>기존 화면 유지</button>
        </div>
      </section>}

      <section className="scanner-control-card seed-search" data-compact-live={live && !full} data-options={optionsOpen}>
        <div>
          <div className="reading-title"><h1>종목 찾기</h1><ReadingSwitch/></div>
          {marketScanRequest?.scope === scope && <small role="status"> · 시장 기준일 {formatDate(marketScanRequest.referenceDate)} · 실행 시 최신 확정 일봉 확인</small>}
        </div>
        <div className="scanner-market-tabs" role="group" aria-label="검색 시장 선택">
          {(["ALL", "KOSPI", "KOSDAQ"] as MarketScope[]).map((value) => (
            <button key={value} type="button" className={scope === value ? "active" : ""} aria-pressed={scope === value}
              onClick={() => {
                if (!marketScopeSwitchAllowed(busy, dataTaskIsRunning(readActiveDataTask()))) return;
                changeScope(value);
                if (marketScanRequest) onMarketScanRequestHandled?.();
              }} disabled={busy}>
              {value === "ALL" ? "전체" : value}
            </button>
          ))}
        </div>
        <div className="scanner-control-actions">
          {live && !full && <button className="screen-options" aria-expanded={optionsOpen}
            onClick={()=>setOptionsOpen(v=>!v)}><TabIcon name="strategy"/>조건 · {scope==="ALL"?"전체":scope}</button>}
          <button type="button" className="scanner-run-button" onClick={() => void runScanner(false)} disabled={busy || invalid}>
            {dataPlanBusy ? "시장 데이터 확인 중..." : evidenceJobStage ? "3년 검증 데이터 준비 중..." : jobBusy && String(job?.stage || "").startsWith("scanner_prepare") ? "최신 시세 확인 중..." : jobBusy ? "후보 찾는 중..." : result ? "후보 다시 찾기" : "최신 시세로 찾기"}
          </button>

          {!busy && result && workspaceTab === "analysis" && <button type="button" className="mobile-list-jump"
            onClick={showCandidateList}>결과 보기 ↓</button>}
          {jobBusy && <button type="button" className="scanner-cancel-button" onClick={() => void cancel()}>중지</button>}
        </div>
        {controls(busy,live && !busy)}
        <details className="horizon-options" open={full || (!live && (!!jevSetup?.enabled || horizonChoice!=="LEGACY_UNSPECIFIED" || result?.strategy_selection_policy?.policy_source==="LEGACY_CURRENT_10_FALLBACK"))}>
          <summary>AI 검토 설정{horizonChoice!=="LEGACY_UNSPECIFIED" && " · "+horizonChoiceLabel(horizonChoice)}</summary>
          <div className="scanner-horizon-control">
          <label htmlFor="scanner-horizon-choice">AI 검토 기간</label>
          <select id="scanner-horizon-choice" value={horizonChoice} disabled={busy}
            onChange={(event) => {
              const value = event.target.value as HorizonChoice;
              setHorizonChoice(value);
              try { window.sessionStorage.setItem(HORIZON_STORAGE_KEY, value); } catch { /* optional */ }
            }}>
            <option value="LEGACY_UNSPECIFIED">미지정</option>
            <option value="SHORT">단기</option>
            <option value="MEDIUM">중기</option>
            <option value="LONG">장기 · V4 미지원</option>
          </select>
          <small>{jevSetup?.enabled && horizonChoice==="LEGACY_UNSPECIFIED" ? "Jev 의견 검토 시 기간 선택" : "순위·예측 미반영"}</small>
          {result?.horizon_context && (
            <small className="scanner-horizon-captured">
              저장된 분석의 선택 기간: {horizonChoiceLabel(result.horizon_context.intent)}
              {result.horizon_context.support_status === "EVALUATION_PENDING" && " · 수치 정책 미승인"}
            </small>
          )}
          {result?.strategy_selection_policy?.policy_source === "LEGACY_CURRENT_10_FALLBACK" && (
            <small className="scanner-horizon-captured">
              이 분석의 전략 기준: 기존 10개 전략 · 승인된 원본 버전 미확인
              {result.strategy_selection_policy.fallback_reason && " · 정책 확인 필요"}
            </small>
          )}
          </div>
        </details>
      </section>

      {pendingDataPlan && !jobBusy && (
        <section className="scanner-preparation-card" role="status">
          <div>
            <span>처음 필요한 시장 데이터 준비</span>
            <strong>종목을 찾기 전에 시장 데이터를 준비해야 해요.</strong>
            <p>현재 컴퓨터에 없는 자료를 준비할게요. 예상 기본 요청은 약 {formatNumber(pendingDataPlan.plan.estimated_missing_krx_slots ?? 0)}회예요. 거래일 확인이나 오류 재시도로 요청이 더 발생할 수 있어요.</p>
            {pendingDataPlan.plan.operational_eod && (
              <div>
                <p>운영 DB에 종목·지수 행이 같은 날짜로 존재하는 최신 공통일: <strong>{pendingDataPlan.plan.operational_eod.stored_same_day_stock_index_date ? formatDate(pendingDataPlan.plan.operational_eod.stored_same_day_stock_index_date) : "확인 불가"}</strong> (조회 상한 {formatDate(pendingDataPlan.plan.operational_eod.inspection_end)})</p>
                {Object.entries(pendingDataPlan.plan.operational_eod.markets).map(([market, details]) => (
                  <p key={market}>{market} · 종목 {details.last_stock_rows_date ? formatDate(details.last_stock_rows_date) : "없음"} · 지수 {details.last_index_row_date ? formatDate(details.last_index_row_date) : "없음"} · 동일일 {details.last_same_day_rows_date ? formatDate(details.last_same_day_rows_date) : "없음"}</p>
                ))}
                <small>로컬 저장 행의 존재만 확인한 결과예요. 공식 휴장·KRX 공표 시각·전체 과거 데이터·실제 Scanner 분석 성공을 증명하지 않아요.</small>
              </div>
            )}
            {(Object.values(pendingDataPlan.plan.data_markers_missing_rows ?? {}).some((count) => count > 0)) && (
              <p>저장된 '데이터 있음' 표시와 실제 종목·지수 기록이 일치하지 않는 항목이 있어 다시 확인이 필요해요.</p>
            )}
            {(Object.values(pendingDataPlan.plan.unverified_empty_slots ?? {}).some((count) => count > 0)) && (
              <p>빈 응답만 남은 날짜는 실제 휴장으로 증명된 것이 아니어서, 준비 요청 추정에 포함했어요.</p>
            )}
            {(pendingDataPlan.plan.unverified_status_samples?.length ?? 0) > 0 && (
              <p>확인할 날짜·자료(최대 12건): {(pendingDataPlan.plan.unverified_status_samples ?? []).map((item) =>
                `${item.market} ${formatDate(item.date)} ${item.kind === "stock" ? "종목" : "지수"}`
              ).join(" · ")}</p>
            )}
            <p>준비한 자료는 이 컴퓨터에 저장돼 다음 분석부터 재사용하고, 완료되면 종목 찾기를 자동으로 이어갈게요.</p>
          </div>
          <button type="button" disabled={busy} onClick={() => void runScanner(
              pendingDataPlan.recheckCandidate !== null,
              true,
              pendingDataPlan.pinnedAsOfDate,
              pendingDataPlan.recheckCandidate,
            )}>
            데이터 준비하고 종목 찾기
          </button>
          <button type="button" disabled={busy} onClick={() => setPendingDataPlan(null)}>취소</button>
        </section>
      )}

      {pendingEvidencePlan && !jobBusy && (
        <section className="scanner-preparation-card" role="status" aria-label="3년 과거 자료 대량 준비 동의">
          <div>
            <span>3년 과거 근거 준비 · 사전 승인</span>
            <strong>{pendingEvidencePlan.candidate.name}의 과거 자료를 준비할까요?</strong>
            <p>{pendingEvidencePlan.plan.warmup_start}부터 {pendingEvidencePlan.plan.data_end}까지
              {pendingEvidencePlan.candidate.market} 시장 자료를 확인합니다.
              예상 KRX 신규 기본 요청은 약 {formatNumber(pendingEvidencePlan.plan.estimated_missing_krx_slots)}회입니다.
              휴장 확인·실패 재시도로 더 발생할 수 있습니다.</p>
            <p>3년 과거 검증은 현재 후보 판단과 별개이며, 추가 자료로도 표본이 충분해진다는 보장은 없습니다.
              해당 시장의 여러 날짜를 가져오므로 요청량과 준비 시간이 커질 수 있습니다.</p>
          </div>
          <button type="button" disabled={busy}
            onClick={() => void prepareCandidateEvidence(pendingEvidencePlan.candidate, true)}>
            요청량 확인 후 3년 데이터 준비
          </button>
          <button type="button" disabled={busy} onClick={() => setPendingEvidencePlan(null)}>취소</button>
        </section>
      )}

      {dateNotice && (
        <aside className="scanner-date-toast" role="status" aria-live="polite">
          <div>
            <strong>✓ 새로운 확정 시세를 반영했습니다.</strong>
            <span>{formatDate(dateNotice)} 기준으로 분석합니다.</span>
          </div>
          <button type="button" aria-label="안내 닫기" onClick={() => setDateNotice(null)}>×</button>
        </aside>
      )}

      {freshnessFailure && (
        <section className={`scanner-freshness-failure ${freshnessFailure.current_date_valid ? "warning" : ""}`}>
          <div>
            <strong>{freshnessFailure.current_date_valid ? "새로운 확정 시세를 확인하지 못했습니다." : "현재 분석 기준 데이터를 다시 확인해야 합니다."}</strong>
            <p>{freshnessFailure.message}</p>
            {freshnessFailure.available_data_date && (
              <span>현재 사용할 수 있는 확정 일봉 · {formatDate(freshnessFailure.available_data_date)}</span>
            )}
            {freshnessFailure.failure_reason && (
              <small className="scanner-freshness-detail">확인 내용 · {freshnessFailure.failure_reason}</small>
            )}
          </div>
          <div className="scanner-freshness-actions">
            <button type="button" onClick={() => void runScanner(false)}>다시 시도</button>
            {freshnessFailure.fallback_allowed && freshnessFailure.available_data_date && (
              <button
                type="button"
                className="secondary"
                onClick={() => void runScanner(false, false, freshnessFailure.available_data_date)}
              >
                {formatDate(freshnessFailure.available_data_date)} 기준으로 분석
              </button>
            )}
          </div>
        </section>
      )}

      {jobBusy && progress && evidenceJobStage && (
        <section
          ref={progressRef}
          tabIndex={-1}
          className="scanner-progress-card progress-v24"
          aria-live="polite"
          aria-label="3년 검증 데이터 준비 진행 상황"
        >
          <div className="scanner-progress-head">
            <div>
              <span>3년 과거 근거 준비 중</span>
              <strong>{progress.message || "과거 시장 데이터를 준비하고 있습니다."}</strong>
            </div>
            <span className="scanner-progress-stage-count">Historical Evidence</span>
          </div>
          <div className="scanner-progress-current">
            <span>현재 작업</span>
            <strong>{evidencePreparationStageLabel[String(job?.stage || "")] || progress.message || "작업 상태 확인 중"}</strong>
            {progressDetails.current_item != null
              ? <small>{String(progressDetails.current_item)}</small>
              : null}
          </div>
          <div className="scanner-progress-meta">
            <span>경과 <b>{formatElapsed(elapsedSeconds)}</b></span>
            {progressDetails.items_done != null && progressDetails.items_total != null && (
              <span>준비 항목 <b>{formatNumber(Number(progressDetails.items_done))} / {formatNumber(Number(progressDetails.items_total))}</b></span>
            )}
            {progressDetails.estimated_network_requests != null && (
              <span>예상 KRX 신규 요청 <b>{formatNumber(Number(progressDetails.estimated_network_requests))}회</b></span>
            )}
            {progressDetails.eta_seconds != null && Number(progressDetails.eta_seconds) >= 0 && (
              <span>예상 남은 시간 <b>약 {formatElapsed(Number(progressDetails.eta_seconds))}</b></span>
            )}
          </div>
          <details className="scanner-progress-diagnostics">
            <summary>진행 상세</summary>
            <div>
              {progressDetails.warmup_start != null && <span>준비 시작 {formatDate(String(progressDetails.warmup_start))}</span>}
              {progressDetails.validation_start != null && <span>3년 검증 시작 {formatDate(String(progressDetails.validation_start))}</span>}
              {progressDetails.validation_end != null && <span>검증 종료 {formatDate(String(progressDetails.validation_end))}</span>}
              {progressDetails.reused_items != null && <span>저장 데이터 재사용 {formatNumber(Number(progressDetails.reused_items))}건</span>}
              {progressDetails.network_requests_so_far != null && <span>실제 KRX 요청 {formatNumber(Number(progressDetails.network_requests_so_far))}회</span>}
              {progressDetails.retry_count != null && Number(progressDetails.retry_count) > 0 && <span>재시도 {formatNumber(Number(progressDetails.retry_count))}회</span>}
            </div>
          </details>
        </section>
      )}

      {jobBusy && progress && !evidenceJobStage && (
        <section
          ref={progressRef}
          tabIndex={-1}
          className="scanner-progress-card progress-v24"
          aria-live="polite"
          aria-label={String(job?.stage || "").startsWith("scanner_prepare") ? "시장 데이터 준비 진행 상황" : "종목 찾기 진행 상황"}
        >
          <div className="scanner-progress-head">
            <div>
              <span>종목 찾기 진행 중</span>
              <strong>{progress.message || "시장 데이터를 확인하고 있습니다."}</strong>
            </div>
            <span className="scanner-progress-stage-count">{stageCountText}</span>
          </div>
          <ScannerMotionProgress status={job?.status} stage={job?.stage} details={progressDetails} />

          <div className="scanner-progress-current">
            <span>현재 작업</span>
            <strong>{activeStage?.label || progress.message || "작업 상태 확인 중"}</strong>
            {progressDetails.current_item != null
              ? <small>{String(progressDetails.current_item)}</small>
              : null}
          </div>

          <details className="scanner-motion-details">
            <summary>세부 진행 단계 보기</summary>
            <div className="scanner-progress-stages">
            {progressView.analysisStarted && (
              <div className="scanner-progress-prepared-summary">
                <i>✓</i><span>최신 확정 시세 준비 완료</span>
              </div>
            )}
            {activeRows.map((item) => (
              <div key={item.id} className={`scanner-progress-row ${item.status}`}>
                <i>{progressStatusMark(item.status)}</i>
                <span>{item.label}</span>
                {item.status === "reused" && <small>저장 데이터 재사용</small>}
                {item.status === "active" && progressDetails.items_done != null && progressDetails.items_total != null && (
                  <small>{formatNumber(Number(progressDetails.items_done))} / {formatNumber(Number(progressDetails.items_total))}</small>
                )}
              </div>
            ))}
            </div>
          </details>

          <div className="scanner-progress-meta">
            <span>경과 <b>{formatElapsed(elapsedSeconds)}</b></span>
            {progressDetails.shortlisted != null && <span>현재 후보 <b>{String(progressDetails.shortlisted)}개</b></span>}
            {progressDetails.eta_seconds != null && Number(progressDetails.eta_seconds) >= 0 && (
              <span>예상 남은 시간 <b>약 {formatElapsed(Number(progressDetails.eta_seconds))}</b></span>
            )}
          </div>

          {staleSeconds >= 8 && staleSeconds < 45 && (
            <p className="scanner-progress-connection">데이터 제공처 응답을 기다리고 있습니다 · 연결 상태를 계속 확인 중입니다.</p>
          )}
          {staleSeconds >= 45 && staleSeconds < 120 && (
            <div className="scanner-progress-warning">
              <strong>응답이 평소보다 오래 걸리고 있습니다.</strong>
              <span>작업은 계속 진행 중입니다. 중지해도 이미 정상 저장된 시장 데이터는 유지됩니다.</span>
            </div>
          )}
          {staleSeconds >= 120 && (
            <div className="scanner-progress-warning danger">
              <strong>진행 상태 갱신이 오래 지연되고 있습니다.</strong>
              <span>계속 기다리거나 위의 중지 버튼으로 안전하게 취소할 수 있습니다.</span>
            </div>
          )}

          <details className="scanner-progress-diagnostics">
            <summary>진행 상세</summary>
            <div>
              {progressDetails.estimated_network_requests != null && <span>예상 KRX 신규 요청 {String(progressDetails.estimated_network_requests)}회</span>}
              {progressDetails.network_requests_so_far != null && <span>실제 KRX 요청 {String(progressDetails.network_requests_so_far)}회</span>}
              {progressDetails.processing_rate != null && <span>처리 속도 {Number(progressDetails.processing_rate).toFixed(1)}건/초</span>}
              {progressDetails.active_requests != null && progressDetails.concurrency_limit != null && (
                <span>동시 처리 {String(progressDetails.active_requests)} / {String(progressDetails.concurrency_limit)}</span>
              )}
              {progressDetails.retry_count != null && Number(progressDetails.retry_count) > 0 && <span>재시도 {String(progressDetails.retry_count)}회</span>}
            </div>
          </details>
        </section>
      )}

      {error && (
        <section className="scanner-error-card">
          <strong>{result ? "새 분석을 완료하지 못했습니다. 기존 결과를 유지합니다." : "종목 찾기를 완료하지 못했습니다."}</strong>
          <p>{error}</p>
          <button type="button" onClick={() => void runScanner(false)}>다시 시도</button>
        </section>
      )}

      <div className="scanner-workspace-tools">
      <nav className="scanner-workspace-tabs" role="tablist" aria-label="Scanner 화면 메뉴">
        <button type="button" id="scanner-tab-analysis" role="tab"
          aria-controls="scanner-panel-analysis"
          aria-selected={workspaceTab === "analysis"}
          tabIndex={workspaceTab === "analysis" ? 0 : -1}
          onClick={() => setWorkspaceTab("analysis")}
          onKeyDown={onWorkspaceTabKeyDown}>
          <TabIcon name="candidates"/>후보 목록
          {result && <span className="candidate-total"><span className="count-prefix"> · </span>{comparisonRows.length}개</span>}
        </button>
        <button type="button" id="scanner-tab-history" role="tab"
          aria-controls="scanner-panel-history"
          aria-selected={workspaceTab === "history"}
          tabIndex={workspaceTab === "history" ? 0 : -1}
          onClick={() => setWorkspaceTab("history")}
          onKeyDown={onWorkspaceTabKeyDown}>
          <TabIcon name="single"/>저장 기록
        </button>
      </nav>
      <details className="scanner-ux-aux" onToggle={(event) => setShowAuxProgress(event.currentTarget.open)}>
        <summary>AI 검토 내역</summary>
        {showAuxProgress && (
          <AiReviewProgress
            enabled={aiReviewEnabled}
            available={aiReviewAvailable}
            featureStatus={aiReviewFeatureStatus}
            job={job}
            result={jobBusy ? null : result}
            selectedCandidate={selectedRank === null ? null : selectedCandidate}
            review={selectedCandidate && selectedRank !== null ? reviewFor(selectedCandidate, selectedSampleIndex) : null}
            reviewLoading={storedReviewLoading}
            reviewError={storedReviewError}
          />
        )}
      </details>

      </div>
      <div id="scanner-panel-analysis" role="tabpanel" aria-labelledby="scanner-tab-analysis"
        hidden={workspaceTab !== "analysis"}>

      {!result && !busy && !error && !freshnessFailure && (
        <section className="scanner-empty-start ux13-scanner-empty">
          <strong>후보 결과</strong>
          <p>시장을 선택하고 후보 찾기를 실행하세요.</p>
        </section>
      )}

      {result && !result.candidate_recheck && !busy && workspaceTab==="analysis" &&
        <LiveScanner key={liveKey} viewKey={liveKey} request={liveRequest} setNote={setLiveNote} note={liveNote} scan={result} cap={cap} fee={budget.fee} invalid={invalid} entryPlan={entryPlan} excluded={excluded}
          repairHistory={()=>void runScanner(false,false,null,null,true)} live={live} setLive={setLive} managed={managedStockMap} holdingsReady={holdingsReady}
          adding={!!holdingActionBusyKey} addWatch={addCandidateToWatch}
          notice={holdingError ?? holdingNotice?.message} openHolding={stock=>{
            persistBeforeNavigation();
            const held=managedStockMap.get(candidateKey(stock))?.is_held;
            onOpenHoldings?.({market:stock.market,ticker:stock.code,name:stock.name,openPlan:held,perspective:held?"held":"watch"});
          }}
          analyze={row=>{persistBeforeNavigation();onAnalyzeStock(stockItem(row),null);}}
          review={index=><ScannerAiReview candidate={allCandidates[index]} result={result} sampleIndex={index}
            enabled={aiReviewEnabled} available={aiReviewAvailable} featureStatus={aiReviewFeatureStatus}
            review={reviewFor(allCandidates[index],index)} loading={storedReviewLoading} loadError={storedReviewError}
            onRefresh={()=>setReviewRefresh(n=>n+1)}/>}/>}
      {result && (!live || busy || result.candidate_recheck) && (
        <>
          <section id="scanner-candidate-list" tabIndex={-1} className="scanner-result-summary scanner-ux2-result-strip" aria-label="종목 찾기 결과 요약">
            <div className="scanner-ux2-result-identity">
              {review&&<small>{comparisonPool.length}개 비교 · 검토 대상 {filters.get("검토 대상")?.length??0}개 · 자료 확인 중/불가 {(filters.get("분석 중")?.length??0)+(filters.get("분석 미완료")?.length??0)}개</small>}
              {cap === null ? <strong>전략 참고 후보 <b>{allCandidates.length}개</b></strong>
                : <strong>{additional.length ? "예산 내 기본 후보" : "예산 내 후보"} <b>{affordable.length} / {allCandidates.length}개</b></strong>}
              {preparationItems.length > 0 && <small className="scanner-ux2-result-alert">일부 시장 자료 부족 · 제한된 탐색 결과</small>}
              {jobBusy && <small className="scanner-ux3-global-ai-state">이전 결과 · 새 분석 중</small>}
              <span className="scan-mode-heading">{analysisDataDate ? formatDate(analysisDataDate) + " 확정 일봉" : "분석 기준일 확인 필요"} · 다음 거래 계획</span>
              {analysisDateMismatch && <small className="scanner-ux2-result-alert">시장별 기준일이 달라요.</small>}
              {restoredFromSession && <small>이전 결과</small>}
              {!result.candidate_recheck && !busy && liveNote && <small>{liveNote}</small>}
            </div>
            <div className="scanner-ux2-result-actions">
              {!result.candidate_recheck && <button type="button" className="scanner-freshness-check-button scanner-mode-switch"
                disabled={busy || invalid} onClick={()=>{setLiveNote("");setLive(true);setLiveRequest(n=>n+1);}}>최신 시세로 찾기</button>}
              {needsFreshnessCheck && (
                <button type="button" className="scanner-freshness-check-button" onClick={() => void runScanner(false)} disabled={busy || invalid}>
                  최신 확정 시세 확인
                </button>
              )}
              <details className="scanner-ux2-analysis-details">
                <summary>분석 정보 및 설정</summary>
                <div className="scanner-ux2-analysis-body">
                  <strong>분석 당시 시장 · {marketText}</strong>
                  <p>상단 {result.candidates.length}개 · 추가 {result.more_candidates.length}개</p>
                  <p>{result.methodology.meaning}</p>
                  <p>살펴본 종목 {formatNumber(result.summary.universe_total)}개 · 자세히 확인한 종목 {formatNumber(result.summary.deep_analyzed)}개</p>
                  <p>화면에 보여준 후보 {formatNumber(result.summary.shown_count)}개 · 발견한 후보 {formatNumber(result.summary.candidate_count)}개</p>
                  <p>{result.scanner_cache_hit ? "저장된 분석을 재사용했어요." : "분석을 완료했어요."} 마지막 결과 확인 {formatLocalTime(completedAt)}</p>
                  <p>{restoredOnDifferentDay ? "날짜가 바뀌었다면 새 확정 자료를 확인하세요." : "종목 분석에서 돌아와도 같은 결과를 다시 계산하지 않아요."}</p>
                  <div className="scanner-run-options">
                    <strong>분석 실행 옵션</strong>
                    <p>저장된 결과를 건너뛰고 다시 계산합니다.</p>
                    <button type="button" disabled={busy || invalid} onClick={() => void runScanner(true)}>강제 재계산</button>
                  </div>
                </div>
              </details>
            </div>
          </section>

          {(() => {
            const evidence = scannerPolicyReadiness(
              result.strategy_selection_policy,
              [...result.candidates, ...result.more_candidates],
              result.scanner_cache_hit,
            );
            return (
              <details className="scanner-policy-notice" aria-label="후보 원본 전략 식별 근거"
                data-policy-readiness={evidence.status}>
                <summary>
                  <strong>{evidence.headline}</strong>
                  <span className="scanner-policy-notice-action">상세</span>
                </summary>
                <div className="scanner-policy-notice-detail">
                  <p>{evidence.message}</p>
                  <small>진입 후보 {evidence.candidateEntryCount}개 · 원본 전략 버전/정의 해시 없는 진입 후보 {evidence.missingOriginalIdentityCount}개 · 저장 무결성 및 실제 S7 판정은 별도 검증</small>
                </div>
              </details>
            );
          })()}

          {result.candidate_recheck && (
            <section className="scanner-preparation-card" role="status" aria-live="polite">
              <div>
                <span>선택 후보 · 최신 일봉 재판단 결과</span>
                <strong>
                  {result.candidate_recheck.name || result.candidate_recheck.code}
                  {" · "}
                  {scannerRecheckHeadline(result.candidate_recheck)}
                </strong>
                <p>
                  이전 기준일 {formatDate(result.candidate_recheck.source_data_date)}
                  {" → "}이번 기준일 {formatDate(result.candidate_recheck.new_data_date)}
                  {" · "}
                  {result.candidate_recheck.new_eod_advanced
                    ? "새 EOD로 이동"
                    : "새 날짜로 이동하지 않음"}
                </p>
                <p>{result.candidate_recheck.reason}</p>
                {result.candidate_recheck.status === "TARGET_OUTSIDE_SCANNER_FILTER" && (
                  <p role="status">
                    <strong>기본 필터 사유 · </strong>
                    {scannerRecheckFilterDescription(result.candidate_recheck.filter_reason)}
                    {" "}이 상태는 NO_TRADE 또는 전략·Risk 심층 계산 결과가 아닙니다.
                  </p>
                )}
                {result.candidate_recheck.status === "TARGET_STOCK_ROW_MISSING" && (
                  <p>해당 종목의 새 확정일 원본 행이 없어 거래 판단을 보류합니다.</p>
                )}
                {result.candidate_recheck.policy_changed === true && (
                  <p>주의 · 이전 분석과 운영 전략 정책이 변경됐습니다.
                    전략·Risk 차이를 시장 변화만으로 해석할 수 없습니다.</p>
                )}
                {result.candidate_recheck.policy_changed == null && (
                  <p>이전 전략 정책의 일치 여부를 확인할 수 없습니다.</p>
                )}
                <div className="scanner-ux2-analysis-body" aria-label="다시 판단 작업 근거">
                  <small>실행 작업 · {result.candidate_recheck.source_job_id || "ID 확인 불가"}</small>
                  <small>신규 입력 지문 · {result.candidate_recheck.new_scanner_input_fingerprint_id || "확인 불가"}</small>
                  <small>기존 참조 입력 지문 · {result.candidate_recheck.source_input_fingerprint_id || "미제공"}</small>
                  <small>{scannerRecheckCaptureDescription(result.candidate_recheck)}</small>
                  <small>개별 순위 밖 재평가와 이전 후보 참조는 이 전체 Scanner 캡처에 저장되지 않습니다.
                    신규 시세 호가 확인도 별도입니다.</small>
                </div>
                {result.candidate_recheck.status === "TARGETED_EVALUATED_OUTSIDE_RANKING" && (
                  <p>순위 밖 개별 계산 · {result.candidate_recheck.targeted_action_label
                    || result.candidate_recheck.targeted_action || "확인 필요"}
                    {" · "}전략 {result.candidate_recheck.targeted_strategy || "확인 필요"}
                    {" · "}Risk {result.candidate_recheck.targeted_risk_status || "확인 필요"}
                    {" · "}전체 후보 순위·정식 종목 추천과는 별개입니다.
                  </p>
                )}
                {result.candidate_recheck.status === "MATCHED_RETURNED_CANDIDATE" && (
                  <p>새 반환 후보의 판단 · {result.candidate_recheck.reported_action_label
                    || result.candidate_recheck.reported_action
                    || "확인 필요"}
                    {" · "}전략 {result.candidate_recheck.reported_strategy || "확인 필요"}
                    {" · "}Risk {result.candidate_recheck.reported_risk_status || "확인 필요"}
                  </p>
                )}
                <small>이번 결과는 반환 후보와 별도의 개별 계산을 구분합니다.
                  필터 제외나 목록 누락만으로 NO_TRADE를 추론하지 않습니다.</small>
              </div>
            </section>
          )}

          {preparationItems.length > 0 && (
            <section className="scanner-preparation-card">
              <div>
                <span>빠른 검색 범위 제한</span>
                <strong>대량 다운로드 없이 저장된 데이터로 먼저 찾았습니다.</strong>
                <p>최근 기술지표 계산에 필요한 데이터가 부족해 자동 다운로드 상한 {formatNumber(result.fast_request_limit ?? 60)}회를 넘겼습니다. 현재 후보는 사용 가능한 데이터 범위에서 만든 결과입니다.</p>
                <div className="scanner-preparation-markets">
                  {preparationItems.map((item) => (
                    <span key={item.market}><b>{item.market}</b> 예상 {formatNumber(item.estimated_network_requests)}회</span>
                  ))}
                </div>
              </div>
              <button type="button" onClick={() => void runScanner(true, true)} disabled={busy}>누락 시장 데이터 준비 · 약 {formatNumber(preparationRequests)}회</button>
            </section>
          )}

          {result.candidate_recheck && !selectedCandidate && result.candidates.length > 0 && (
            <p className="scanner-s29-list-note" role="status">
              재판단 대상 종목이 새 후보 목록에 없습니다. 아래 후보는 다른 종목이므로
              자동 선택하지 않았습니다. 자세히 보려면 종목을 직접 선택하세요.
            </p>
          )}

          {(holdingNotice || (holdingError && !holdingDialogCandidate)) && (
            <div className={`scanner-holdings-notice ${holdingError ? "error" : "success"}`} role="status">
              <span>{holdingError ?? holdingNotice?.message}</span>
              {holdingNotice && onOpenHoldings && (
                <button type="button" onClick={() => openCandidateInHoldings(holdingNotice.candidate)}>
                  내 종목 관리
                </button>
              )}
              {holdingError && !holdingDialogCandidate && (
                <button type="button" onClick={() => void loadManagedStocks()} disabled={holdingsLoading}>
                  {holdingsLoading ? "확인 중..." : "등록 상태 다시 확인"}
                </button>
              )}
              <button
                type="button"
                className="dismiss"
                aria-label="내 종목 등록 알림 닫기"
                onClick={() => {
                  setHoldingNotice(null);
                  setHoldingError(null);
                }}
              >
                ×
              </button>
            </div>
          )}

          {cap !== null && !invalid && <div className="budget-results">
            {!result.partial_data && (!expansion || expansion.failed || (emptyPlan && !reserve)) &&
              <button type="button" className="expand-scan" disabled={busy || invalid} onClick={()=>void runScanner(false)}>
                <TabIcon name="scanner"/> {expansion?.failed ? "추가 검증 실패 · 다시 시도" : expansion?"범위 넓혀 다시 찾기":"후보 더 찾기"}
              </button>}
            {expansion && !expansion.failed && allocationDate && <details className="seed-note expanded-summary">
              <summary>추가 정밀 검증 {expansion.checked}개 · 이번 비교 추가 {extra.length}개</summary>
              <p>기본 목록 밖에서 진입 조건을 충족한 {expansion.ready}개를 3년간 검증했어요.
                근거 약함 {expansion.weak}개 · 자료 부족 {expansion.insufficient}개 · 양호·보통 {expansion.candidates.length}개</p>
              <p>거래대금순으로 {expansion.additional_scanned}개를 더 탐색했어요. 추가 후보는 아래 목록 맨 위에서 확인할 수 있어요.</p>
            </details>}
            {!result.exploration_rows && !expansion && <p className="seed-note">{result.partial_data
              ? "시장 자료가 부족해 기본 후보만 확인했어요."
              : "기본 후보만 확인했어요. 후보 더 찾기로 탐색 범위를 넓혀 보세요."}</p>}
            <ConditionalPlans plan={entryPlan} compact/>
            <SeedPortfolio pending={review?.pending} plan={allocation} budget={budget} date={allocationDate}
              riskPct={riskPct} setRiskPct={setRiskPct} limit={limitWon}
              onSelect={row=>{clearFilters();openComparison(row);}} />
            <ExtraStocks key={String(completedAt) + "/" + cap} rows={extras} cap={cap} fee={budget.fee}
              onAnalyze={row => { persistBeforeNavigation(); onAnalyzeStock(stockItem(row), null); }} />
          </div>}
          {emptyPlan && !busy && workspaceTab==="analysis" && reserve && <small className="reserve-status" role="status">
            {reserve.failed?"추가 탐색 실패 · 후보 다시 찾기":reserve.scanned>0?
              "범위 확대 · "+reserve.scanned+"개 더 탐색 · "+(expanded?"예산 내 "+backups.length+"개 "+(review?.pending?"검증 중":"검증 완료"):"추가 적격 후보 없음"):
              "추가로 분석할 종목 없음"}
          </small>}
          
          <QuantDecisionJournal snapshot={journalSnapshot}/>
          {comparisonPool.length > 0 && <div className="candidate-filters">
            <div className="scanner-category-group" role="group" aria-label="분석 당시 후보 구분">
              {[...filters].filter(([label])=>!review||["검토 대상","매수 검토"].includes(label)).map(([label,group])=>
                <button type="button" key={label} aria-pressed={activeCategory===label} onClick={()=>setCategory(label)}>
                  {label} <b>{group.length}</b>
                </button>)}
              {review&&<button type="button" className="scan-diagnostic-toggle" aria-expanded={diagnostics}
                onClick={()=>{setDiagnostics(!diagnostics);if(diagnostics)clearFilters();}}>분석 진단 {comparisonPool.length-(filters.get("검토 대상")?.length??0)}개 {diagnostics?"접기":"보기"}</button>}
              {review&&diagnostics&&[...filters].filter(([label])=>!["검토 대상","매수 검토"].includes(label)).map(([label,group])=>
                <button type="button" key={label} aria-pressed={activeCategory===label} onClick={()=>setCategory(label)}>{label} <b>{group.length}</b></button>)}
            </div>
            <label><TabIcon name="scanner"/><input type="search" aria-label="후보 내 검색" placeholder="종목명 · 코드"
              value={keyword} onChange={e=>setKeyword(e.currentTarget.value)}/></label>
            {narrowed && <button type="button" onClick={clearFilters}>초기화</button>}
          </div>}
          {(comparisonRows.length>0 || (review && comparisonPool.length>0)) && !busy && !analysisDateMismatch && workspaceTab==="analysis" &&
            <CandidateOutlook key={completedAt} rows={narrowed?comparisonRows:comparisonPool} additional={additionalSet} fee={budget.fee} screen={screen} review={review}
              excluded={excluded} onExclude={toggleExcluded}
              onOpen={openComparison}/>}
          {comparisonPool.length > 0 && !comparisonRows.length ? (
            <section className="scanner-no-candidate" role="status">
              <strong>{keyword.trim() ? "일치하는 후보가 없어요." : review?.pending ? "자료 확인 중 · 완료 후 검토 대상 표시" : review&&activeCategory==="검토 대상" ? "현재 검토할 수 있는 종목이 없어요." : "이 조건에 맞는 후보가 없어요."}</strong>
              {review&&activeCategory==="검토 대상"&&!keyword.trim()?<button type="button" onClick={()=>{setDiagnostics(true);setCategory("전체");}}>분석 진단 보기</button>:<button type="button" onClick={clearFilters}>검토 대상으로 돌아가기</button>}
            </section>
          ) : cap !== null && !comparisonPool.length && allCandidates.length > 0 ? (
            <section className="scanner-no-candidate" role="status">
              <strong>{invalid ? "시드머니를 확인하세요." : "종목당 한도로 한 주를 살 수 있는 적격 후보가 없어요."}</strong>
              {!invalid && <p>시드머니를 늘리거나 분산 종목 수를 줄여 보세요. 종가가 없는 후보는 제외했어요.</p>}
            </section>
          ) : !comparisonPool.length && result.candidates.length === 0 ? (
            <section className="scanner-no-candidate" role="status" aria-live="polite">
              <strong>{noAnalyzedData ? "아직 시장 데이터 준비가 필요합니다." : "현재는 관망이 정상 결과입니다."}</strong>
              <p>{emptyCandidateMessage(result, noAnalyzedData)}</p>
              {!noAnalyzedData && <small>후보가 없는 것도 정상적인 분석 결과입니다. 현재 조건을 완화해서 종목을 억지로 만들지 않습니다.</small>}
            </section>
          ) : (
            <div className="scanner-decision-workspace">
              <section className="scanner-compare-panel">
                {full && <header className="scanner-compare-head">
                  <div>
                    <strong>검토 목록</strong>
                    <small className="scanner-ux5-count">
                      {cap === null ? `상단 표시 ${displayLayout.visibleFeaturedCount}개 · 동률 포함` : "기존 순서 유지 · 종가 기준"}
                    </small>
                  </div>
                  <small>검토 순서 · 수익률 순위 아님</small>
                </header>}
                {!narrowed && cap === null && allCandidates[0]?.priority?.strict_rank === false && <p className="scanner-s29-list-note" role="status">{scannerTieSummary(allCandidates)}</p>}
                {!narrowed && cap === null && displayLayout.expandedToKeepTieTogether && (
                  <p className="scanner-s30-extension-note">
                    원래 우선 후보 {displayLayout.originalFeaturedCount}개에 속한 동률 후보를 함께 보여줘요.
                    다른 후보에서 가져온 종목도 원래 분류는 그대로 유지됩니다.
                  </p>
                )}
                <div className="scanner-compare-labels" aria-hidden="true">
                  <span>순서</span><span>종목</span><span>전략 조건 · 참고 근거</span><span>내 종목</span>
                </div>
                <div className={"scanner-compare-list" + (revealJobId && job?.job_id === revealJobId ? " scanner-motion-reveal" : "")}>
                  {visibleAdditional.map(candidate => (
                    <CandidateCompareRow key={candidateKey(candidate)} candidate={candidate} rank={null}
                      cap={cap} fee={budget.fee} position={positionFor(candidate)} allocationReason={allocationReason(candidate)}
                      selected={selectedCandidate === candidate} aiStatusLabel="" aiReviewEnabled={false} aiReviewAvailable={false}
                      managedStock={managedStockMap.get(candidateKey(candidate)) ?? null}
                      holdingsLoading={holdingsLoading} holdingsReady={holdingsReady} actionBusyKey={holdingActionBusyKey}
                      onSelect={() => selectCandidateForReview(candidate)}
                      onAddWatch={() => void addCandidateToWatch(candidate)}
                      onRegisterHeld={() => openHoldingRegistration(candidate)}
                    />
                  ))}
                  {displayLayout.featured.map((group) => (
                    <Fragment key={group.key}>
                      {group.tie && (
                        <div className="scanner-s30-group-heading">
                          <strong>{group.title}</strong>
                          <span>{group.explanation}</span>
                        </div>
                      )}
                      {group.members.map((member) => {
                        const candidate = member.candidate;
                        return (
                          <Fragment key={candidateKey(candidate)}>
                            {cap === null && member.fromOriginalMore && <span className="scanner-s30-included-from-extra">기본 우선 후보 밖의 동률 종목도 함께 표시</span>}
                            <CandidateCompareRow cap={cap} fee={budget.fee} position={positionFor(candidate)} allocationReason={allocationReason(candidate)}
                        candidate={candidate}
                        rank={member.originalIndex + 1}
                        selected={selectedCandidate ? candidateKey(selectedCandidate) === candidateKey(candidate) : false}
                        aiReviewEnabled={aiReviewEnabled}
                        aiReviewAvailable={aiReviewAvailable}
                        managedStock={managedStockMap.get(candidateKey(candidate)) ?? null}
                        holdingsLoading={holdingsLoading}
                        holdingsReady={holdingsReady}
                        actionBusyKey={holdingActionBusyKey}
                        aiStatusLabel={storedReviewLoading ? "AI 기록 확인 중" : storedReviewError ? "AI 기록 확인 실패" : scannerAiReviewStatus({
                          candidate: candidate, result, enabled: aiReviewEnabled,
                          available: aiReviewAvailable, featureStatus: aiReviewFeatureStatus,
                          review: reviewFor(candidate, member.originalIndex),
                        }).label}
                        onSelect={() => selectCandidateForReview(candidate)}
                        onAddWatch={() => void addCandidateToWatch(candidate)}
                        onRegisterHeld={() => openHoldingRegistration(candidate)}
                      />
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  ))}
                </div>

                {!narrowed && cap === null && <ScannerRankComparison result={result} />}

                {displayLayout.other.length > 0 && (
                  <div className="scanner-compare-more">
                    <button type="button" onClick={toggleMoreCandidates}>
                      {showMore ? "다른 후보 숨기기 ▲" : `그 외 후보 ${displayLayout.visibleOtherCount}개 보기 ▼`}
                    </button>
                    {!showMore && selectedIsExtra && selectedCandidate && (
                      <div className="scanner-ux5-pinned-extra">
                        <small>선택 중인 추가 후보 · 목록을 접어도 유지돼요</small>
                        <CandidateCompareRow cap={cap} fee={budget.fee} position={positionFor(selectedCandidate)} allocationReason={allocationReason(selectedCandidate)}
                        key={"pinned-" + candidateKey(selectedCandidate)}
                        candidate={selectedCandidate}
                        rank={selectedRank}
                        selected={true}
                        aiReviewEnabled={aiReviewEnabled}
                        aiReviewAvailable={aiReviewAvailable}
                        managedStock={managedStockMap.get(candidateKey(selectedCandidate)) ?? null}
                        holdingsLoading={holdingsLoading}
                        holdingsReady={holdingsReady}
                        actionBusyKey={holdingActionBusyKey}
                        aiStatusLabel={storedReviewLoading ? "AI 기록 확인 중" : storedReviewError ? "AI 기록 확인 실패" : scannerAiReviewStatus({
                          candidate: selectedCandidate, result, enabled: aiReviewEnabled,
                          available: aiReviewAvailable, featureStatus: aiReviewFeatureStatus,
                          review: reviewFor(selectedCandidate, selectedSampleIndex),
                        }).label}
                        onSelect={() => selectCandidateForReview(selectedCandidate)}
                        onAddWatch={() => void addCandidateToWatch(selectedCandidate)}
                        onRegisterHeld={() => openHoldingRegistration(selectedCandidate)}
                      />
                      </div>
                    )}
                    {showMore && (
                      <div className="scanner-compare-list more">
                        {displayLayout.other.map((group) => (
                          <Fragment key={group.key}>
                            {group.tie && (
                              <div className="scanner-s30-group-heading">
                                <strong>{group.title}</strong>
                                <span>{group.explanation}</span>
                              </div>
                            )}
                            {group.members.map((member) => {
                              const candidate = member.candidate;
                              return (<CandidateCompareRow cap={cap} fee={budget.fee} position={positionFor(candidate)} allocationReason={allocationReason(candidate)}
                        key={candidateKey(candidate)}
                        candidate={candidate}
                        rank={member.originalIndex + 1}
                        selected={selectedCandidate ? candidateKey(selectedCandidate) === candidateKey(candidate) : false}
                        aiReviewEnabled={aiReviewEnabled}
                        aiReviewAvailable={aiReviewAvailable}
                        managedStock={managedStockMap.get(candidateKey(candidate)) ?? null}
                        holdingsLoading={holdingsLoading}
                        holdingsReady={holdingsReady}
                        actionBusyKey={holdingActionBusyKey}
                        aiStatusLabel={storedReviewLoading ? "AI 기록 확인 중" : storedReviewError ? "AI 기록 확인 실패" : scannerAiReviewStatus({
                          candidate: candidate, result, enabled: aiReviewEnabled,
                          available: aiReviewAvailable, featureStatus: aiReviewFeatureStatus,
                          review: reviewFor(candidate, member.originalIndex),
                        }).label}
                        onSelect={() => selectCandidateForReview(candidate)}
                        onAddWatch={() => void addCandidateToWatch(candidate)}
                        onRegisterHeld={() => openHoldingRegistration(candidate)}
                      />);
                            })}
                          </Fragment>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {selectedCandidate && (
                <div id="scanner-selected-details" className={"scanner-ux3-detail-shell" + (showMore ? " expanded-candidates" : "")}>
                <CandidateDetail cap={cap} fee={budget.fee} position={positionFor(selectedCandidate)} allocationReason={allocationReason(selectedCandidate)}
                  requestedForecast={forecastRequest?.row===selectedCandidate ? forecastRequest : undefined}
                  key={candidateKey(selectedCandidate) + ":" + selectedCandidate.data_date + ":" + String(completedAt ?? "unconfirmed")}
                  candidate={selectedCandidate}
                  rank={selectedRank}
                  aiReviewEnabled={aiReviewEnabled}
                  aiReviewAvailable={aiReviewAvailable}
                  aiReviewFeatureStatus={aiReviewFeatureStatus}
                  result={result}
                  storedReview={selectedRank === null ? null : reviewFor(selectedCandidate, selectedSampleIndex)}
                  storedReviewLoading={storedReviewLoading}
                  storedReviewError={storedReviewError}
                  onRefreshReviews={() => setReviewRefresh(value => value + 1)}
                  onAnalyze={() => analyzeCandidate(selectedCandidate)}
                  onTrack={selectedRank !== null && onTrackCandidate ? () => {
                    persistBeforeNavigation();
                    onTrackCandidate({market:selectedCandidate.market,code:selectedCandidate.code,date:selectedCandidate.data_date});
                  } : undefined}
                  onAddWatch={() => void addCandidateToWatch(selectedCandidate)}
                  actionBusy={Boolean(holdingActionBusyKey)}
                  onRecheck={selectedRank === null ? undefined : () => void runScanner(true, false, null, {
                    market: selectedCandidate.market,
                    code: selectedCandidate.code,
                    name: selectedCandidate.name,
                    source_data_date: selectedCandidate.data_date,
                    source_action: selectedCandidate.action,
                    source_strategy: selectedCandidate.strategy,
                    source_input_fingerprint_id: result.input_fingerprint?.id ?? null,
                    source_policy_id: result.strategy_selection_policy?.policy_id ?? null,
                    source_policy_hash: result.strategy_selection_policy?.policy_hash ?? null,
                    source_capture_id: result.prospective_capture?.canonical_capture_id || result.prospective_capture?.capture_id || null,
                  })}
                  onForecastPeriod={days=>setForecastRequest({row:selectedCandidate, days})}
                  onPrepareEvidence={() => void prepareCandidateEvidence(selectedCandidate)}
                  evidenceBusy={busy}
                  evidenceOpen={expandedEvidenceIds.includes(evidenceKey(selectedCandidate))}
                  onEvidenceToggle={(open) => toggleEvidence(selectedCandidate, open)}
                  managedStock={managedStockMap.get(candidateKey(selectedCandidate)) ?? null}
                  holdingsLoading={holdingsLoading}
                  holdingsReady={holdingsReady}
                  onOpenHoldings={onOpenHoldings ? () => openCandidateInHoldings(selectedCandidate) : undefined}
                />
                </div>
              )}

            </div>
          )}

          <details className="scanner-details">
            <summary>어떤 종목을 제외했나요? <b>펼치기 ▼</b></summary>
            <div className="scanner-details-grid">
              <div><small>기본 제외</small><strong>{result.exclusion_policy.default.join(" · ")}</strong></div>
              <div><small>유동성 기준</small><strong>{result.exclusion_policy.liquidity}</strong></div>
              <div><small>특수/거래 제외</small><strong>{formatNumber(result.summary.special_excluded)}개</strong></div>
              <div><small>유동성 빠른 제외</small><strong>{formatNumber(result.summary.liquidity_filtered)}개</strong></div>
            </div>
          </details>

          <details className="scanner-details">
            <summary>개발 확인용 · Scanner 실행 진단 <b>펼치기 ▼</b></summary>
            <div className="scanner-details-grid diagnostics">
              <div><small>예상 KRX 요청</small><strong>{formatNumber(result.diagnostics.estimated_network_requests)}회</strong></div>
              <div><small>실제 KRX 요청</small><strong>{formatNumber(result.diagnostics.network_requests)}회</strong></div>
              <div><small>초기 데이터 처리속도</small><strong>{Number(result.diagnostics.bootstrap_request_rate ?? 0).toFixed(1)}건/초</strong></div>
              <div><small>최대 동시 처리</small><strong>{formatNumber(result.diagnostics.bootstrap_peak_concurrency ?? 0)}개</strong></div>
              <div><small>초기 준비 오류</small><strong>{formatNumber(result.diagnostics.bootstrap_errors ?? 0)}건</strong></div>
              <div><small>시장 저장소 재사용</small><strong>{formatNumber(result.diagnostics.market_store_reused_items)}건</strong></div>
              <div><small>기존 KRX 캐시</small><strong>{formatNumber(result.diagnostics.raw_cache_hits)} hit</strong></div>
              <div><small>오늘 KRX(앱 기록)</small><strong>{formatNumber(result.diagnostics.budget_used)} / {formatNumber(result.diagnostics.budget_limit)}</strong></div>
              <div><small>Fast Scan 자동 상한</small><strong>{formatNumber(result.diagnostics.fast_request_limit ?? result.fast_request_limit)}회</strong></div>
              <div><small>3년 과거 근거 완료</small><strong>{formatNumber(result.summary.three_year_evidence_verified ?? 0)}개</strong></div>
              <div><small>현재 조건만</small><strong>{formatNumber(result.summary.current_only ?? 0)}개</strong></div>
              <div><small>데이터 준비</small><strong>{Number(result.diagnostics.data_prepare_seconds ?? 0).toFixed(2)}초</strong></div>
              <div><small>빠른 검사</small><strong>{Number(result.diagnostics.quick_filter_seconds ?? 0).toFixed(2)}초</strong></div>
              <div><small>상위 후보 분석</small><strong>{Number(result.diagnostics.deep_analysis_seconds ?? 0).toFixed(2)}초</strong></div>
              <div><small>전체 실행</small><strong>{Number(result.diagnostics.total_seconds ?? 0).toFixed(2)}초</strong></div>
            </div>
          </details>
        </>
      )}
      </div>
      <div id="scanner-panel-history" role="tabpanel" aria-labelledby="scanner-tab-history"
        hidden={workspaceTab !== "history"}>
        <CaptureObservationJournal active={workspaceTab === "history"} currentCaptureId={captureId} />
      </div>

      {holdingDialogCandidate && (
        <div
          className="scanner-holding-dialog-backdrop"
          role="presentation"
          onMouseDown={() => {
            if (!holdingActionBusyKey) setHoldingDialogCandidate(null);
          }}
        >
          <section
            className="scanner-holding-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="scanner-holding-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>기존 보유 등록</span>
                <h3 id="scanner-holding-dialog-title">{holdingDialogCandidate.name}</h3>
                <p>{holdingDialogCandidate.market} · {holdingDialogCandidate.code}</p>
              </div>
              <button
                type="button"
                aria-label="기존 보유 등록 닫기"
                disabled={Boolean(holdingActionBusyKey)}
                onClick={() => setHoldingDialogCandidate(null)}
              >
                ×
              </button>
            </header>

            <div className="scanner-holding-reference">
              <span>현재 참고 가격</span>
              <strong>{priceText(holdingDialogCandidate.current_price)}</strong>
              <small>현재가는 입력 편의를 위한 참고값입니다. 실제 평균 매수단가를 확인해 수정하세요.</small>
            </div>

            <label className="scanner-holding-field">
              <span>보유 수량</span>
              <div className="scanner-holding-stepper">
                <button
                  type="button"
                  onClick={() => setHoldingQuantity((value) => String(Math.max(1, Math.floor(Number(value) || 1) - 1)))}
                >
                  −
                </button>
                <input
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={holdingQuantity}
                  onChange={(event) => setHoldingQuantity(event.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setHoldingQuantity((value) => String(Math.max(1, Math.floor(Number(value) || 0) + 1)))}
                >
                  +
                </button>
              </div>
            </label>

            <label className="scanner-holding-field">
              <span>평균단가</span>
              <div className="scanner-holding-price-input">
                <input
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={holdingAveragePrice}
                  onChange={(event) => setHoldingAveragePrice(event.target.value)}
                  placeholder="실제 평균 매수가"
                />
                <b>원</b>
              </div>
            </label>

            <label className="scanner-holding-field">
              <span>보유 상태 기준 시각</span>
              <input
                type="datetime-local"
                value={holdingEffectiveAt}
                onChange={(event) => setHoldingEffectiveAt(event.target.value)}
              />
            </label>

            <p className="scanner-holding-opening-note">
              이미 보유 중인 수량과 평균단가를 StockScope의 시작 보유 상태로 등록합니다. 새로운 매수 기록(BUY)을 생성하는 기능이 아닙니다.
            </p>

            {holdingError && <p className="scanner-holding-dialog-error">{holdingError}</p>}

            <footer>
              <button
                type="button"
                className="secondary"
                disabled={Boolean(holdingActionBusyKey)}
                onClick={() => setHoldingDialogCandidate(null)}
              >
                취소
              </button>
              <button
                type="button"
                className="primary"
                disabled={Boolean(holdingActionBusyKey)}
                onClick={() => void submitHoldingRegistration()}
              >
                {holdingActionBusyKey?.startsWith("held:") ? "등록 중..." : "기존 보유 등록"}
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
