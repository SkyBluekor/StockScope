import {useSyncExternalStore} from "react";
import {currentEntrySnapshot,subscribeEntrySnapshot,watchEntryDecision,entryDecisionTitle,type EntryDecision} from "../services/entryDecision";
import {readBudget} from "../services/seedPlan";
import { TradeBook } from "./TradeBook";
import { sample, type Sample } from "./targetFlow";
import { useTargetFlow, TargetDetail, TargetJournal, AddScenario } from "./TargetReview";
import { holdingPlanAction } from "./holdingPlanAction";
import { ExitReviews } from "./ExitReviews";
import { accountLabel, editable, HoldingSnapshot, type WatchDisplayJudgment } from "./HoldingSnapshot";
import { AlertBell, type Entry as PriceEvent, type WatchBand, type AlertTarget } from "./PriceAlerts";
import { ReadingSwitch, MoreInfo, useFullExplanation } from "./ReadingMode";
import TabIcon from "./TabIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchDomesticMarketSession, fetchStockQuote, searchStocks, type StockSearchItem } from "../services/api";
import { holdingReviewReference, type HoldingReviewReference } from "../services/investmentNavigation";
import { readHoldingsViewContext, writeHoldingsViewContext } from "../services/uiSession";
import useStockQuote from "../hooks/useStockQuote";
import { analysisContractMessage, contractAction, dataContractStatusLabel, dataContractTone } from "../services/dataContract";
import { quoteReceivedTime } from "../services/quote";
import { marketSessionIsPaused } from "../services/marketSession";
import HoldingsPriceChart from "./HoldingsPriceChart";
import HoldingDecisionPanel from "./HoldingDecisionPanel";
import HoldingProtectionOverview from "./HoldingProtectionOverview";
import HoldingRecoveryPanel from "./HoldingRecoveryPanel";
import HoldingWatchStatus from "./HoldingWatchStatus";
import StockQuoteStrip from "./StockQuoteStrip";
import {
  addWatchStock, refreshWatchStocks,
  evaluateHoldingDecision,
  getLiveHoldingPerformance,
  getLiveHoldingManagementProximity,
  getHoldingChart,
  getHoldingTimeline,
  getHoldingDecisionTradeHistory,
  type HoldingDecisionTradeHistory,
  type HistoricalHoldingDecision,
  getHoldingWorkspaceContext,
  listHoldingAccounts,
  listHoldingStocks,
  recordManualBuy,
  recordManualCorrection,
  registerHeldStock,
  recordManualSell,
  refreshHoldingAnalysis,
  verifyHoldingAnalysisInput,
  prepareHoldingAnalysisWithProgress,
  setWatchEnabled,
  syncKisHoldings,
  HoldingsApiError,
  type HoldingAnalysisPrepareProgress,
  type HoldingAccount,
  type HoldingDecisionContext,
  type HoldingHorizonContext,
  type HoldingPosition,
  type HoldingPerformanceResponse,
  type LiveHoldingPerformanceResponse,
  type LiveHoldingManagementProximityResponse,
  type HoldingManagementResponse,
  type HoldingStock,
  type HoldingTimelineItem,
  type HoldingWorkspaceContext,
} from "../services/holdingsApi";
import "../holdings.css";

type PortfolioTab = "summary"|"plan"|"positions"|"chart"|"history";
type Props = {
  priceEvents?: PriceEvent[];
  watchBands?: WatchBand[];
  target?: HoldingsNavigationTarget | null;
  onAlerts?: (stock:AlertTarget)=>void;
  onTracking?: () => void;
  onAnalyzeStock?: (item: StockSearchItem, reference?: HoldingReviewReference | null) => void;
};

type HoldingsNavigationTarget = {
  openPlan?:boolean;
  perspective?: "watch"|"held";
  market: "KOSPI" | "KOSDAQ";
  ticker: string;
  name?: string;
};

type StockFilter = "all" | "watch" | "held";
type TimelineFilter = "all" | "analysis" | "position";
type ManualMode = "buy" | "sell" | "correction";
type HistoryRecoveryState = {
  stockId: string;
  currentRows: number | null;
  requiredRows: number | null;
  exhausted: boolean;
};

function readHoldingsNavigationTarget(): HoldingsNavigationTarget | null {
  try {
    const raw = window.sessionStorage.getItem("stockscope-holdings-target");
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<HoldingsNavigationTarget>;
    const market = parsed.market === "KOSPI" || parsed.market === "KOSDAQ" ? parsed.market : null;
    const ticker = typeof parsed.ticker === "string" ? parsed.ticker.trim().toUpperCase() : "";
    if (!market || !ticker) return null;
    return {
      market,
      ticker,
      openPlan:parsed.openPlan===true,
      perspective: parsed.perspective==="watch"||parsed.perspective==="held"?parsed.perspective:undefined,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
    };
  } catch {
    return null;
  }
}

const strategyLabel: Record<string, string> = {
  trend_following: "상승 흐름 유지",
  pullback: "눌림 후 반등 흐름",
  breakout: "강한 돌파 흐름",
  support_bounce: "지지 가격에서 반등",
  oversold_bounce: "많이 떨어진 뒤 반등",
  range_trading: "일정 가격 사이 움직임",
  momentum_continuation: "강한 상승 지속",
  volatility_squeeze: "조용한 움직임 뒤 방향 대기",
  ma20_rebound: "최근 평균 가격에서 반등",
  trend_recovery: "다시 상승 흐름",
  no_trade: "지금은 관망",
};

const actionLabel: Record<string, string> = {
  READY: "진입 후보",
  WATCH: "관심 유지",
  NO_TRADE: "신규 진입 제외",
  NOT_READY: "현재 우선순위 낮음",
  CAUTION: "주의하며 관찰",
  BLOCKED: "위험 때문에 보류",
};

const riskLabel: Record<string, string> = {
  READY: "계산 완료",
  CAUTION: "주의 조건 있음",
  HOLD: "계산 보류",
  BLOCKED: "계산 제한",
  UNAVAILABLE: "계산 불가",
};


function strategyChangeText(context: HoldingDecisionContext | null | undefined) {
  if (!context) return "-";
  if (context.strategy.state === "INITIAL") return "첫 분석";
  if (context.strategy.state === "UNCHANGED") return "유지";
  const previous = context.strategy.previous
    ? strategyLabel[context.strategy.previous] ?? context.strategy.previous
    : "이전 전략 없음";
  const current = context.strategy.current
    ? strategyLabel[context.strategy.current] ?? context.strategy.current
    : "현재 전략 없음";
  return `${previous} → ${current}`;
}

function planStateClass(context: HoldingDecisionContext | null | undefined) {
  const state = context?.previous_plan.state;
  if (state === "STOP_BREACHED") return "alert";
  if (state === "TARGET1_REACHED" || state === "TARGET2_REACHED") return "target";
  return "";
}

function isPlanEvent(context: HoldingDecisionContext | null | undefined) {
  return ["STOP_BREACHED", "TARGET1_REACHED", "TARGET2_REACHED"].includes(
    context?.previous_plan.state ?? "",
  );
}

function holdingManagementText(context: HoldingDecisionContext | null | undefined) {
  switch (context?.previous_plan.state) {
    case "STOP_BREACHED":
      return "확인이 필요한 가격 구간";
    case "TARGET1_REACHED":
    case "TARGET2_REACHED":
      return "목표 가격 도달 구간";
    case "WITHIN_PLAN":
      return "이전 분석 범위 내";
    case "FIRST_PLAN":
      return "첫 계획 기준 저장됨";
    case "PREVIOUS_PLAN_UNAVAILABLE":
      return "이전 분석 정보 확인 필요";
    default:
      return "가격 계획 확인 필요";
  }
}

function conditionCountText(context: HoldingDecisionContext | null | undefined) {
  const total = context?.entry.total;
  const missing = context?.entry.missing;
  if (total == null || missing == null) return null;
  return `현재 전략 조건 ${total}개 중 ${missing}개가 부족합니다.`;
}

function entryGuidanceText(context: HoldingDecisionContext | null | undefined) {
  if (!context) return "현재 판단 근거를 확인할 수 없습니다.";
  const count = conditionCountText(context);
  switch (context.entry.state) {
    case "READY":
      return "현재 전략 조건과 손절·목표 위험 기준이 진입 후보로 다시 검토할 수 있는 수준입니다.";
    case "WATCH":
      return `${count ? `${count} ` : ""}일부 조건은 부족하지만 현재 전략 흐름은 남아 있어 다음 확정 일봉에서 계속 확인합니다.`;
    case "NOT_READY":
      return `${count ? `${count} ` : ""}현재는 신규 진입 관점에서 우선순위가 낮아 적극적으로 볼 단계는 아닙니다.`;
    case "BLOCKED":
      return "전략 조건은 갖춰졌지만 현재 위험 구조 때문에 신규 진입 후보로 보기 어렵습니다.";
    case "CAUTION":
      return "조건은 갖춰졌지만 손절 폭이나 목표 여유에 주의가 필요해 관찰이 필요합니다.";
    case "NO_TRADE":
      return "현재는 신규 진입 후보로 보기 어렵습니다. 다음 확정 일봉에서 조건 변화를 다시 확인합니다.";
    default:
      return context.entry.summary ?? "현재 판단 근거를 확인할 수 없습니다.";
  }
}

function planGuidanceText(
  context: HoldingDecisionContext | null | undefined,
  marketDate: string | null | undefined,
) {
  if (!context) return null;
  const plan = context.previous_plan;
  const previousDate = plan.previous_market_date ? compactDate(plan.previous_market_date) : null;
  switch (plan.state) {
    case "FIRST_PLAN":
      return `${compactDate(marketDate)}의 기준가·손절·목표 가격을 첫 비교 계획으로 저장했습니다. 다음 확정 일봉 분석부터 이 계획과 비교합니다.`;
    case "PREVIOUS_PLAN_UNAVAILABLE":
      return previousDate
        ? `${previousDate} 분석은 있지만 비교 가능한 손절·목표 가격 정보가 충분하지 않습니다.`
        : "이전 분석의 가격 계획 정보를 확인할 수 없습니다.";
    case "STOP_BREACHED":
      return `${previousDate ?? "이전"} 분석의 손절 기준 ${money(plan.previous_stop_price)}보다 현재 확정 종가 ${money(plan.current_close)}가 낮거나 같습니다.`;
    case "TARGET2_REACHED":
      return `현재 확정 종가 ${money(plan.current_close)}가 ${previousDate ?? "이전"} 분석의 2차 목표 ${money(plan.previous_target2_price)} 이상입니다.`;
    case "TARGET1_REACHED":
      return `현재 확정 종가 ${money(plan.current_close)}가 ${previousDate ?? "이전"} 분석의 1차 목표 ${money(plan.previous_target1_price)} 이상입니다.`;
    case "WITHIN_PLAN":
      return `${previousDate ?? "이전"} 분석과 현재 확정 종가를 비교했으며 현재는 이전 분석의 가격 범위 안에 있습니다.`;
    default:
      return null;
  }
}

function previousPlanActionLabel(context: HoldingDecisionContext | null | undefined) {
  const plan = context?.previous_plan;
  if (!plan || plan.state === "FIRST_PLAN" || !plan.previous_market_date) return null;
  return plan.state === "PREVIOUS_PLAN_UNAVAILABLE" ? "과거 분석 보기" : "이전 분석과 비교";
}

function money(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(parsed)}원`;
}

// Read-only portfolio overview. Use existing EOD, ledger and decision contracts;
// never derive an executable recommendation from a Scanner reference or a live quote.
type OverviewRow = {
  stock: HoldingStock;
  date: string | null;
  price?: string;
  received?: string;
  expires?: number;
  cost: number | null;
  value: number | null;
  pnl: number | null;
  valuationNote: string;
  previous?: boolean;
  unchanged?: boolean;
  liveValuation?: HoldingPerformanceResponse;
  closed?: boolean;
  actions: Array<{ flow?:Sample; id: string; account: string; priority: number; title: string; reason: string; plan: string | null; planId?:string; version?:number; stop?:string }>;
};

const overviewNumber = (value: unknown): number | null => {
  if (typeof value !== "string" || !/^-?\d+(\.\d+)?$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null;
};
const overviewActual = (stock: HoldingStock) => stock.positions.filter(p =>
  p.status === "OPEN" && ["MANUAL","BROKER"].includes(p.account_kind) && p.broker_environment?.toUpperCase() !== "VIRTUAL");
const overviewPositionKey = (p: HoldingPosition) =>
  JSON.stringify([p.position_id, p.account_id, p.account_kind, p.quantity, p.average_price, p.cost_basis]);
const overviewFallback = (stock: HoldingStock, note: string): OverviewRow => ({
  stock, date: null, cost: null, value: null, pnl: null, valuationNote: note,
  actions: overviewActual(stock).map(p => ({
    id: p.position_id, account: p.account_name ?? p.account_kind, priority: 1,
    title: "판단 확인 필요", reason: note, plan: null,
  })),
});

type OverviewQuote = { price: string; received: string; expires: number; performance: HoldingPerformanceResponse };

const overviewClock = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

// The live valuation endpoint only observes the quote cache. Prime it first.
// A newer stream tick may arrive between the GETs. Use its price and timestamp together.
async function readOverviewQuote(stock: HoldingStock, signal: AbortSignal): Promise<OverviewQuote | string> {
  const {market, ticker, stock_id} = stock;
  if ((market !== "KOSPI" && market !== "KOSDAQ") || !/^\d{6}$/.test(ticker)) return "종목 코드 확인 필요";
  const quote = await fetchStockQuote(ticker, market, {signal});
  if (quote.resource_key !== market + ":" + ticker || quote.market !== market || quote.ticker !== ticker ||
      quote.provider !== "KIS" || quote.venue !== "INTEGRATED" || !Number.isFinite(Date.parse(quote.received_at)))
    return "시세 종목 또는 수신 시각 불일치";
  if (quote.environment !== "real" && overviewActual(stock).some(p=>p.account_kind==="BROKER"))
    return "실계좌 시세 환경 확인 필요";
  const started = Date.now();
  if (quote.environment!=="real" || quote.mode!=="SNAPSHOT" ||
      [quote.received_at,quote.provider_timestamp??quote.received_at].some(stamp=>{
        const age=started-Date.parse(stamp);
        return !Number.isFinite(age) || age < -2000 || age >= 15000;
      })) return "오래된 시세 · 실전 시세 재확인";
  const live = await getLiveHoldingPerformance(stock_id, {signal});
  const basis = live.quote, valuation = live.performance;
  if (live.state==="STALE") return "오래된 시세 · 다시 조회하세요";
  if (live.stock_id!==stock_id || live.market!==market || live.ticker!==ticker) return "평가 종목 불일치";
  if (!live.available) {
    const reason=live.reason_code ?? "";
    if (reason.startsWith("WEBSOCKET_")) return "실시간 연결 끊김";
    if (reason==="KIS_QUOTE_NOT_CONFIGURED") return "KIS 연결 설정 확인 필요";
    if (reason==="HOLD_POSITION_ABSENT") return "보유 수량 변경 · 잔고 동기화 필요";
    return "시세 수신 후 평가 대기";
  }
  if (
      live.state!=="FRESH" || !basis || !valuation || basis.provider!=="KIS" || basis.venue!=="INTEGRATED")
    return "KIS 시세 평가 미확인";
  const time = Date.parse(basis.received_at), requested = Date.parse(quote.received_at);
  const providerTime = Date.parse(basis.provider_timestamp ?? basis.received_at);
  const expires = Math.min(started + basis.freshness_seconds * 1000 - basis.age_ms, time+15000,providerTime+15000);
  if (providerTime>started+2000) return "시세 기준 시각 불일치";
  if(time>started+2000) return "시세 수신 시각 불일치";
  if (!Number.isFinite(time) || time<requested || !Number.isFinite(expires) || basis.age_ms<0 ||
      expires<=Date.now() || (time===requested && Number(basis.price)!==Number(quote.current_price)) ||
      !(Number(basis.price)>0) || Number(valuation.valuation.price)!==Number(basis.price))
    return "시세와 평가 시점 불일치 · 다시 조회하세요";
  const positions = overviewActual(stock);
  if (!positions.every(p => {
    const matches = valuation.positions.filter(item => item.position_id===p.position_id);
    const item = matches[0];
    return matches.length===1 && item.account_id===p.account_id && item.account_kind===p.account_kind &&
      item.quantity===p.quantity && item.average_price===p.average_price && item.cost_basis===p.cost_basis;
  })) return "보유 수량·평단 변경 · 목록을 다시 불러오세요";
  return { price:basis.price, received:basis.received_at, expires, performance:valuation };
}

function projectHoldingOverview(stock: HoldingStock, context: HoldingWorkspaceContext | null, quote?: OverviewQuote, closed=false, phase=""): OverviewRow {
  const positions = overviewActual(stock);
  if (!context || context.stock.stock_id !== stock.stock_id
    || context.context_identity.stock_id !== stock.stock_id
    || context.stock.market !== stock.market || context.stock.ticker !== stock.ticker
    || context.source_status.ledger?.status !== "VALID"
    || JSON.stringify(positions.map(overviewPositionKey).sort()) !==
       JSON.stringify(overviewActual(context.stock).map(overviewPositionKey).sort())
    || new Set(positions.map(p => p.position_id)).size !== positions.length) {
    return overviewFallback(stock, "보유 원장 또는 조회 시점 일치 여부를 확인하지 못했습니다.");
  }
  const date = quote ? null : context.context_identity.market_confirmed_date;
  const performance = quote?.performance ?? context.performance;
  const aggregate = performance?.aggregate;
  const actualKindsValid = positions.every(p => p.account_kind === "MANUAL" || p.account_kind === "BROKER");
  const oneAccount = new Set(positions.map(p=>p.account_id)).size===1 && positions.every(p=>!!p.account_id);
  const completeValuation = actualKindsValid && oneAccount && positions.length > 0
    && (quote != null || context.source_status.performance?.status === "AVAILABLE")
    && performance?.stock_id === stock.stock_id && performance.market === stock.market
    && performance.ticker === stock.ticker && performance.valuation.available
    && (quote ? performance.valuation.market_date == null : date != null && performance.valuation.market_date === date)
    && aggregate?.available === true && aggregate.position_count === positions.length
    && aggregate.potential_overlap === false;
  const cost = completeValuation ? overviewNumber(aggregate?.cost_basis) : null;
  const value = completeValuation ? overviewNumber(aggregate?.market_value) : null;
  const pnl = completeValuation ? overviewNumber(aggregate?.unrealized_pnl) : null;
  const valid = cost != null && cost > 0 && value != null && value >= 0 && pnl != null
    && Math.abs(value - cost - pnl) <= Math.max(0.000001, Math.abs(value) * Number.EPSILON * 8);
  const valuationNote = aggregate?.potential_overlap
    ? "수동·증권사 보유 중복 가능성: 합계 제외"
    : !oneAccount ? "복수 계좌: 종목 통합 평가 제외" : valid ? (quote ? "시세 수신" : "저장 확정 종가") : "평가 또는 원장 근거 부족";
  const actions = positions.map(p => {
    const base = { id: p.position_id, account: p.account_name ?? p.account_kind, plan: null as string | null };
    const defer = (reason: string) => ({ ...base, priority: 1, title: "판단 보류", reason });
    const rows = context.positions.filter(row => row.position.position_id === p.position_id);
    const identityRows = context.context_identity.positions.filter(row => row.position_id === p.position_id);
    if (rows.length !== 1 || identityRows.length !== 1 || !["MANUAL","BROKER"].includes(p.account_kind)
      || overviewPositionKey(rows[0].position) !== overviewPositionKey(p)) return defer("포지션 근거 불일치");
    const row = rows[0], identity = identityRows[0], m = row.management, d = row.decision;
    const management = context.management;
    if (context.source_status.management?.status !== "AVAILABLE" || !m
      || m.position_id !== p.position_id || !management || management.stock_id !== stock.stock_id
      || management.market !== stock.market || management.ticker !== stock.ticker) return defer("적용 관리 계획 확인 불가");
    const active = m.active_plan;
    if (!active || active.position_id !== p.position_id || active.status !== "ACTIVE"
      || identity.active_plan_id !== active.plan_id || identity.active_plan_version !== active.version)
      return defer("현재 적용된 관리 계획 없음 또는 불일치");
    base.plan = "손절 " + money(active.stop_price) + " · 목표 " + money(active.target1_price)
      + (active.target2_price ? " / " + money(active.target2_price) : "");
    if (quote) {
      if(!valid || (m.account_id && m.account_id!==p.account_id))
        return defer("평가 또는 계좌 일치 여부 확인 필요");
      const day = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(Date.parse(quote.received));
      const valuation=management.valuation;
      const close=overviewNumber(valuation.price);
      const stop=overviewNumber(active.stop_price);
      const verified=closed && context.context_identity.market_confirmed_date===day &&
        close!=null && close>0 && stop!=null && stop>0 &&
        (close<=stop ? m.management_state==="STOP_BREACHED" :
          ["WITHIN_PLAN","TARGET1_REACHED","TARGET2_REACHED"].includes(m.management_state)) &&
        !!active.applied_at && Date.parse(active.applied_at)<=Date.parse(day+"T15:30:00+09:00") &&
        valuation.available && valuation.market_date===day && valuation.price &&
        context.source_status.performance?.status==="AVAILABLE" && context.performance?.valuation.available &&
        context.performance.valuation.market_date===day &&
        Number(context.performance.valuation.price)===Number(valuation.price);
      const bound=verified && d && context.source_status.decision?.status==="AVAILABLE" &&
        d.stale===false && d.effective_status!=="STALE" && d.position_id===p.position_id &&
        identity.decision_id===d.decision_id && d.source_active_plan_id===active.plan_id &&
        d.source_active_plan_version===active.version && d.valuation_market_date===day &&
        d.source_position_quantity===p.quantity && d.source_position_average_price===p.average_price &&
        Number(d.valuation_price)===Number(valuation.price);
      const reduction=bound && d?.status==="ACTIONABLE" &&
        (d.primary_action==="REDUCE" || d.primary_action==="EXIT") &&
        d.alternatives?.some(o=>o.action===d.primary_action && o.state==="AVAILABLE") ? d.primary_action : undefined;
      const conflict=d?.status==="CONFLICT" && d.evidence.proposal_conflict!=="STOP_LOOSENING_BLOCKED" && !d.stale;
      const action=holdingPlanAction(active,quote.price,conflict,
        {closed,confirmedPrice:verified?valuation.price:null,reduction,quantity:Number(p.quantity)});
      const flow=!closed && !conflict
        ? sample(stock.stock_id,stock.market,stock.ticker,phase,Date.parse(quote.received),quote.expires,
          active,Number(quote.price),Number(p.average_price),Number(p.quantity)) : undefined;
      return {...base,stop:active.stop_price,planId:active.plan_id,version:active.version,flow,...action};
    }
    if (!date || !management.valuation.available || management.valuation.market_date !== date)
      return defer("관리 계획에 대응하는 확정 시세 확인 필요");
    // A recorded breached plan is an attention condition, not evidence of a sell order.
    if (m.management_state === "STOP_BREACHED")
      return { ...base, priority: 0, title: "손절 기준 확인", reason: "저장 확정 종가가 적용 손절 참고선을 이탈했습니다. 현재 판단을 확인하세요." };
    if (m.management_state === "TARGET1_REACHED" || m.management_state === "TARGET2_REACHED")
      return { ...base, priority: 2, title: "익절 조건 확인", reason: "저장 확정 종가가 적용 목표 구간에 도달했습니다. 이익 실현 여부를 검토하세요." };
    if (context.source_status.decision?.status !== "AVAILABLE" || !d || d.position_id !== p.position_id
      || identity.decision_id !== d.decision_id || d.stale === true || d.effective_status === "STALE"
      || (d.stale !== false && d.effective_status !== d.status)
      || d.source_active_plan_id !== active.plan_id || d.source_active_plan_version !== active.version
      || d.valuation_market_date !== date)
      return defer("저장된 보유 판단이 없거나 현재 계획·시세와 일치하지 않습니다.");
    const option = d.alternatives?.find(o => o.action === d.primary_action
      && ["AVAILABLE", "REVIEW", "MANUAL_REVIEW"].includes(o.state));
    const reason = option?.reason;
    if (d.status === "ACTIONABLE" && d.primary_action === "STOP" && reason)
      return { ...base, priority: 0, title: "손절 기준 확인", reason };
    if (["ACTIONABLE","REVIEW_REQUIRED"].includes(d.status) && d.primary_action === "TAKE_PROFIT" && reason)
      return { ...base, priority: 2, title: "익절 검토", reason };
    if (["ACTIONABLE","REVIEW_REQUIRED"].includes(d.status) && ["REDUCE","EXIT"].includes(d.primary_action ?? "") && reason)
      return { ...base, priority: 1, title: "매도 검토", reason };
    if (d.status === "ACTIONABLE" && d.primary_action === "HOLD" && reason
      && context.current_state.analysis_current_use_allowed)
      return { ...base, priority: 3, title: "기존 계획 유지", reason };
    return defer(d.limitations?.[0]?.message ?? "현재 판단을 상세 화면에서 다시 확인하세요.");
  });
  return { stock, date, price:quote?.price ?? performance?.valuation.price ?? undefined,
    received:quote?.received, expires:closed ? undefined : quote?.expires, closed, liveValuation:quote?.performance, cost: valid ? cost : null, value: valid ? value : null,
    pnl: valid ? pnl : null, valuationNote, actions };
}

export function HoldingsActionOverview({ stocks, refreshKey, onSelect, onRows, inspect }: {
  inspect?:ReturnType<typeof useTargetFlow>["inspect"];
  stocks: HoldingStock[];
  refreshKey: number;
  onSelect: (stockId: string, positionId?:string) => void;
  onRows?: (rows:OverviewRow[])=>void;
}) {
  const held = useMemo(() => stocks.filter(s => overviewActual(s).length > 0), [stocks]);
  const [retry, setRetry] = useState(0);
  const [quotes, setQuotes] = useState(true);
  const [result, setResult] = useState<{
    stocks: HoldingStock[]; refreshKey: number; retry: number; quotes: boolean;
    rows: OverviewRow[]; checked: number; sessionNote: string; intraday: boolean; pending:boolean;
  } | null>(null);
  const [now, setNow] = useState(Date.now);
  const previous=useRef(new Map<string, OverviewRow>());
  const full=useFullExplanation();
  useEffect(()=>{onRows?.([]); return ()=>onRows?.([]);},[stocks,refreshKey,onRows]);
  useEffect(() => {
    if (!held.length) return;
    const controller = new AbortController();
    const {signal} = controller;
    let poll: number | undefined;
    let running = false, hasCompleted = false;
    let lastClosedDay="";
    let transition=0;
    async function refresh() {
      if (running || signal.aborted || document.hidden) return;
      running = true;
      window.clearTimeout(poll);
      const started = Date.now();
      let sessionNote = "";
      let closed=false,phase="";
      let index = 0;
      const rows: OverviewRow[] = [];
      if (quotes) {
        const session = await fetchDomesticMarketSession({signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])}).catch(()=>null);
        phase=session?.phase??"";
        closed=phase==="CLOSED";
        transition=Date.parse(session?.next_transition_at??"");
        if (!session?.quote_polling_allowed || marketSessionIsPaused(session.phase) || session.phase==="UNKNOWN") {
          sessionNote = session?.phase==="CLOSED" ? "장 마감" : session?.phase==="INTERMISSION" ? "시장 전환 중" : "거래 시간 미확인";
        }
      }
      if(signal.aborted) return;
      const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(started);
      if(closed && lastClosedDay===today && !(transition>0 && transition<=Date.now())) {
        running=false;
        poll=window.setTimeout(refresh,60000);
        return;
      }
      if(lastClosedDay && !closed) {
        setResult(null);
        onRows?.([]);
      }
      lastClosedDay=closed ? today : "";
      const intraday = quotes;
      const publish = (pending:boolean) => {
        if (signal.aborted) return;
        const checked = Date.now();
        setNow(checked);
        setResult({ stocks, refreshKey, retry, quotes, rows:rows.slice(), checked, sessionNote, intraday, pending });
        if (quotes) onRows?.(rows.slice());
      };
      async function worker() {
        while (!signal.aborted && index < held.length) {
          const stock = held[index++];
          const request = AbortSignal.any([signal,AbortSignal.timeout(8000)]);
          const key=JSON.stringify([stock.stock_id,stock.market,stock.ticker,overviewActual(stock).map(overviewPositionKey)]);
          const prior=previous.current.get(key);
          function failed(note:string,context?:HoldingWorkspaceContext|null){
            const fallback=overviewFallback(stock,note);
            if(prior) return {...fallback,previous:true,price:prior.price,received:prior.received};
            if(context) {
              const stored=projectHoldingOverview(stock,context);
              if (stored.date && stored.value!=null) return {...fallback,date:stored.date,price:stored.price,previous:true};
            }
            return fallback;
          }
          try {
            const [context,quote] = await Promise.all([
              getHoldingWorkspaceContext(stock.stock_id, {signal:request}),
              quotes ? (sessionNote && !closed ? sessionNote : readOverviewQuote(stock,request).catch(()=>"시세 갱신 실패 · 연결 확인")) : undefined,
            ]);
            if(signal.aborted) return;
            if(typeof quote==="string") rows.push(failed(quote,context));
            else if(quote && (quote.expires<=Date.now() || transition>0 && Date.now()>=transition))
              rows.push(failed("시세 만료 · 다시 조회",context));
            else {
              if(quote && transition>0)quote.expires=Math.min(quote.expires,transition);
              const row=projectHoldingOverview(stock,context,quote,closed,phase);
              if(quote && row.received) {
                row.unchanged=prior?.price===row.price;
                previous.current.set(key,row);
              }
              rows.push(row);
            }
          } catch {
            rows.push(quotes?failed("보유 정보 확인 실패"):overviewFallback(stock,"보유 정보 확인 실패"));
          }
          // Let a slow symbol fall behind without blocking the others.
          if (rows.length<held.length && (Date.now()-started>400 || !hasCompleted)) publish(true);
        }
      }
      await Promise.all(Array.from({ length: Math.min(3,held.length) }, worker));
      if (signal.aborted) return;
      publish(false);
      hasCompleted = true;
      const checked = Date.now();
      running = false;
      if (quotes && !document.hidden) {
        const delay = sessionNote ? 60000 : rows.some(row=>row.received) ? Math.max(1000,5000-(checked-started)) : 15000;
        poll = window.setTimeout(refresh,transition>checked?Math.min(delay,transition-checked+50):delay);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange",refresh);
    return () => {
      controller.abort();
      window.clearTimeout(poll);
      document.removeEventListener("visibilitychange",refresh);
    };
  }, [stocks, held, refreshKey, retry, quotes, onRows]);
  const ready = result?.stocks === stocks && result.refreshKey === refreshKey && result.retry === retry && result.quotes===quotes;
  const useQuotes = ready && result ? result.intraday : quotes;
  useEffect(()=>{
    if (!result || !useQuotes) return;
    const next = Math.min(...result.rows.map(row=>row.expires && row.expires>now ? row.expires : Infinity));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(()=>setNow(Math.max(next,Date.now())),Math.max(0,next-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[result,now,useQuotes]);
  const aged = useQuotes && result?.rows.some(row=>row.expires!=null && row.expires<=now);
  const rows = ready && result ? result.rows.slice().sort((a,b) =>
    Math.min(...a.actions.map(x => x.priority)) - Math.min(...b.actions.map(x => x.priority))
    || a.stock.name.localeCompare(b.stock.name, "ko") || a.stock.stock_id.localeCompare(b.stock.stock_id)) : [];
  const evaluated = rows.filter(row => row.cost != null && row.value != null && row.pnl != null);
  const dates = new Set(evaluated.map(row => row.date));
  const distinctStocks = new Set(rows.map(row => row.stock.market + ":" + row.stock.ticker)).size === rows.length;
  const sum = (field: "cost" | "value" | "pnl") => evaluated.reduce((total, row) => total + (row[field] ?? 0), 0);
  const accountIds = new Set(rows.flatMap(row=>overviewActual(row.stock).map(p=>p.account_id)));
  const oneAccount = accountIds.size===1 && !accountIds.has("");
  const complete = ready && (!useQuotes || !aged) && held.length > 0 && evaluated.length === held.length && dates.size === 1
    && oneAccount && distinctStocks && [sum("cost"), sum("value"), sum("pnl")].every(n => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER)
    && sum("cost") > 0;
  const total = complete ? { cost: sum("cost"), value: sum("value"), pnl: sum("pnl") } : null;
  const fmt = (n: number | null) => n == null ? null : String(n);
  const tone = (n:number|null) => n==null || n===0 ? "" : n>0 ? "gain" : "loss";
  return <section className="holdings-list-pane action-overview" aria-label="보유종목 통합 대응" aria-busy={!ready && held.length>0}>
    <div className="ao-heading">
      <h2><TabIcon name="portfolio"/> 보유 {held.length}종목</h2>
      <button type="button" className="holdings-secondary" disabled={!held.length || !ready || result?.pending}
        onClick={() => {setQuotes(true);setRetry(x=>x+1);}}><TabIcon name="improvement"/> {ready || !held.length ? "시세 갱신" : "조회 중…"}</button>
    </div>
    {!held.length ? <p>등록된 실제 보유 기록이 없습니다.</p> : <>
      <div className="ao-status" role="status">
        <strong>{!ready?"조회 중":!quotes?"과거 종가 비교":aged?"시세 만료":result?.sessionNote==="장 마감"?"장 마감 · 마지막 KIS 조회가":result?.sessionNote || "KIS · 자동 갱신"}</strong>
        {ready && <span>{evaluated.length}/{held.length}종목 {result?.pending?"확인 중":quotes && total && rows.every(r=>r.unchanged)?"· 변동 없음":""}</span>}
        {ready && !result.pending && !total && <span className="ao-warning">평가 일부 미확인 · 합계 보류</span>}
      </div>
      {ready && <div role="region" aria-label="보유 대응 우선순위 표">
        {rows.map(row=>{
          const stale=(quotes && !row.received) || !!row.previous || !!(row.expires && row.expires<=now);
          return <article key={row.stock.stock_id} className="ao-row" data-stale={stale}>
          <button type="button" onClick={()=>onSelect(row.stock.stock_id)}>
            <strong>{row.stock.name} ›</strong><small>{overviewActual(row.stock).length===1?overviewActual(row.stock)[0].quantity+"주":row.stock.ticker}</small>
          </button>
          <div><strong>{money(row.price)}</strong><small>{row.received ? (stale?"이전 ":"")+overviewClock.format(Date.parse(row.received))+" 수신" :
            row.date ? row.date+" 종가" : "시세 미확인"}</small></div>
          <div className={tone(row.pnl)}><strong>{signedMoney(fmt(row.pnl))}</strong>
            <small>{row.cost!=null && row.pnl!=null ? signedPercent(String(row.pnl/row.cost*100)) : "평가 미확인"}</small>
          </div>
          <div className="ao-actions">
            {stale ? <><strong>시세 확인 필요</strong><small>{row.previous || !row.received ? row.valuationNote:"시세 만료"}</small>
              <div className="ao-guidance"><div className="ao-links">
                <button type="button" disabled={result?.pending} onClick={()=>setRetry(x=>x+1)}>시세 다시 조회</button>
                <button type="button" onClick={()=>onSelect(row.stock.stock_id,row.actions[0]?.id)}>관리 계획 보기 ›</button>
              </div></div></> :
              row.actions.map(action=>({...action,...inspect?.(action.flow)}))
                .sort((a,b)=>a.priority-b.priority).map(action=><div key={action.id} className="ao-guidance" data-level={action.priority}>
              {row.actions.length>1 && <small>{action.account}</small>}
              <strong role="status">{action.title}</strong>
              {action.stop && action.priority===0 && <small>손절가 {money(action.stop)}</small>}
              <small>{action.reason}</small>
              {action.next && <small>{action.next}</small>}
              <div className="ao-links">
                <button type="button" onClick={()=>onSelect(row.stock.stock_id,action.id)}>관리 계획 보기 ›</button>
                <details><summary>근거</summary><small>{action.plan ?? "적용 계획 확인 필요"}</small>
                  <small>{row.pnl!=null && row.pnl<0 ? "물타기" : "추가 매수"} 보류 · 추가 진입 근거 미확인</small>
                  <small>{action.account}</small></details>
              </div>
            </div>)}
          </div>
        </article>})}
      </div>}
      <details className="ao-more" open={full || held.length>1 || !quotes}>
        <summary>평가 합계 · 과거 종가 비교</summary>
        <div className="holdings-summary" aria-label="보유 평가 합계">
          <div><span>보유 원금</span><strong>{money(fmt(total?.cost ?? null))}</strong></div>
          <div><span>평가금액</span><strong>{money(fmt(total?.value ?? null))}</strong></div>
          <div><span>평가손익</span><strong className={tone(total?.pnl??null)}>{signedMoney(fmt(total?.pnl ?? null))}</strong></div>
          <div><span>평가수익률</span><strong className={tone(total?.pnl??null)}>{signedPercent(total ? String(total.pnl / total.cost * 100) : null)}</strong></div>
        </div>
        <div className="ao-heading"><button aria-pressed={!quotes} onClick={()=>setQuotes(!quotes)}>{quotes?"저장 종가":"최신 시세로 돌아가기"}</button>
          <small>비용·실현손익 제외 · 주문 및 계획 변경 없음</small></div>
      </details>
    </>}
  </section>;
}

const historicalAction: Record<string, string> = {
  HOLD: "계획 유지", STOP: "손절 기준 대응", TAKE_PROFIT: "이익 실현 검토",
  REDUCE: "일부 축소 검토", EXIT: "종료 검토", ADD: "추가 매수 검토",
};
const historicalStatus: Record<string, string> = {
  ACTIONABLE: "대응 판단", REVIEW_REQUIRED: "검토 필요", DEFERRED: "판단 보류",
  INSUFFICIENT_DATA: "자료 부족", CONFLICT: "계획 충돌",
};
const historicalField: Record<string, string> = {
  status: "판단 상태", primary_action: "대응 방향", source_active_plan_id: "적용 계획",
  source_active_plan_version: "계획 버전", source_analysis_revision_id: "분석 근거",
  valuation_market_date: "평가 기준일", valuation_price: "평가 가격",
  source_position_quantity: "보유 수량", source_position_average_price: "평균단가",
  decision_policy_version: "판단 정책",
};
const historyLink: Record<string, string> = {
  NO_PRIOR_DECISION: "거래 전 저장 판단 없음", TIME_UNVERIFIED: "기록 시점 확인 불가",
  AMBIGUOUS_DECISION_TIME: "기록 순서 불확실", PRIOR_RECORD_ONLY: "시간상 앞선 저장 판단 (직접 연결 미확인)",
  PRIOR_STATE_MISMATCH: "이전 판단과 거래 직전 보유 상태 또는 분석 근거 불일치",
};
function historicDecisionText(d: HistoricalHoldingDecision) {
  return (d.primary_action ? historicalAction[d.primary_action] ?? d.primary_action : "대응 방향 미확정")
    + " · " + (historicalStatus[d.status] ?? d.status);
}
function historicReason(d: HistoricalHoldingDecision) {
  return d.alternatives?.find(o => o.action === d.primary_action)?.reason
    ?? d.limitations?.[0]?.message ?? "별도 저장된 설명 없음";
}

function HoldingDecisionTradeReview({ stock, refreshKey }: { stock: HoldingStock; refreshKey: number }) {
  const [opened, setOpened] = useState(false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ refreshKey: number; retry: number; data: HoldingDecisionTradeHistory | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void getHoldingDecisionTradeHistory(stock.stock_id, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      if (data.contract !== "HOLDING_DECISION_TRADE_HISTORY_V1" || data.stock_id !== stock.stock_id
        || data.market !== stock.market || data.ticker !== stock.ticker || data.read_only !== true
        || !Array.isArray(data.decisions) || !Array.isArray(data.trades))
        throw new Error("선택 종목의 원본 이력 응답이 일치하지 않습니다.");
      setResult({ refreshKey, retry, data, error: null });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ refreshKey, retry, data: null,
        error: readableError(error, "저장 판단과 매매 기록을 불러오지 못했습니다.") });
    });
    return () => controller.abort();
  }, [opened, stock.stock_id, stock.market, stock.ticker, refreshKey, retry]);
  const current = result?.refreshKey === refreshKey && result.retry === retry ? result : null;
  const report = current?.data;
  return <details className="holdings-secondary-details" open={opened}
    onToggle={e => setOpened(e.currentTarget.open)}>
    <summary>보유 판단 변경 및 실제 매매 사후 검토</summary>
    {opened && <section aria-label="보유 판단 변경 및 실제 매매 사후 검토" style={{padding:12}}>
      <div className="holdings-section-head">
        <div><h3>저장 판단과 거래 기록</h3><span>{stock.name} · 열린/종료된 실제 보유 기록 (가상 제외)</span></div>
        <button type="button" className="holdings-secondary" onClick={() => setRetry(n => n+1)}>이력 다시 조회</button>
      </div>
      <p>과거에 실제로 저장한 판단을 비교합니다. 전 거래일 기록이 없으면 가장 가까운 이전 저장 기록만 표시하며 과거 판단을 새로 생성하지 않습니다.</p>
      {!current && <p role="status">저장된 이력을 확인하는 중입니다.</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {report && <>
        <h4>보유 추적 시작 이후 종가 기준 고점 참고</h4>
        <p>등록 다음 날부터의 저장 확정 종가만 사용합니다. 실제 매수 시점부터의 총수익률이나 장중 최고가, 기업행위·배당·수수료를 반영한 투자 성과는 아닙니다. 수량·평단 변경 또는 자료 공백이 있으면 계산을 보류합니다.</p>
        {!report.peak_references?.length ? <p>현재 실제 보유 기록 또는 고점 참고 자료가 없습니다.</p> :
          <div className="holdings-timeline-table-wrap" role="region" aria-label="보유 종가 기준 고점 참고" tabIndex={0}>
            <table className="holdings-timeline-table"><thead><tr><th>계좌 / 기간</th><th>최고 종가 / 수익률</th><th>최근 종가 수익률</th><th>고점 대비 하락 / 상태</th></tr></thead>
            <tbody>{report.peak_references.map(row => <tr key={row.position_id}>
              <td>{row.account_name}<br/><small>{row.tracking_start_date ?? "—"} ~ {row.evaluated_through ?? "—"} · {row.observed_sessions}거래일</small></td>
              <td>{money(row.peak_close)}<br/>{signedPercent(row.peak_return_pct)}<br/><small>{row.peak_date ?? "—"}</small></td>
              <td>{signedPercent(row.current_return_pct)}<br/><small>고정 평단 {money(row.average_price)}</small></td>
              <td>{signedPercent(row.drawdown_from_peak_pct)}<br/>{row.return_decline_percentage_points!=null&&<small>수익률 차이 {Number(row.return_decline_percentage_points).toFixed(2)}%p</small>}<br/><small>{({REFERENCE_ONLY:"저장 종가 관측 참고",BASIS_UNVERIFIED:"수량·평단 이력 확인 필요",PRICE_PATH_INCOMPLETE:"거래일 또는 일봉 공백",NO_CONFIRMED_SESSIONS:"추적 이후 확정 일봉 없음",MARKET_UNAVAILABLE:"저장 시장 자료 확인 불가",RANGE_UNSUPPORTED:"관측 가능 범위 초과"} as Record<string,string>)[row.status]??"자료 확인 필요"}</small>{row.unresolved_sessions>0&&<small>미확인 {row.unresolved_sessions}일</small>}</td>
            </tr>)}</tbody></table></div>}
        <h4>판단 변경 이력 ({report.decisions.length}건)</h4>
        {report.decisions_truncated && <p>최근 100건만 표시합니다. 전체 이력이 아닙니다.</p>}
        {!report.decisions.length ? <p>저장된 보유 판단이 없습니다.</p> :
          <div className="holdings-timeline-table-wrap" role="region" aria-label="보유 판단 변경 이력" tabIndex={0}>
          <table className="holdings-timeline-table"><thead><tr><th>저장 시각 / 계좌</th><th>이전 → 당시 판단</th><th>변경 근거</th><th>평가일 / 계획</th></tr></thead>
          <tbody>{report.decisions.map(row => <tr key={row.decision.decision_id}>
            <td>{compactDateTime(row.decision.created_at)}<br/><small>{row.account_name}</small></td>
            <td>{row.previous_record ? historicDecisionText(row.previous_record) + " → " : "이전 비교 불가 · "}<strong>{historicDecisionText(row.decision)}</strong></td>
            <td>{row.previous_record ? (row.changed_fields.map(f => historicalField[f] ?? f).join(" · ") || "표시 항목 변경 없음") : (historyLink[row.comparison_status] ?? "이전 판단 없음")}<br/>{historicReason(row.decision)}</td>
            <td>{compactDate(row.decision.valuation_market_date)}<br/>{money(row.decision.valuation_price)} · 계획 {row.decision.source_active_plan_version ?? "없음"}</td>
          </tr>)}</tbody></table></div>}
        <h4>기록된 매수·매도 ({report.trades.length}건)</h4>
        {report.trades_truncated && <p>최근 100건만 표시합니다. 전체 거래 성과가 아닙니다.</p>}
        {!report.trades.length ? <p>기록된 매수·매도가 없습니다. 잔고 등록·동기화·정정은 거래로 간주하지 않습니다.</p> :
          <div className="holdings-timeline-table-wrap" role="region" aria-label="실제 매매 사후 검토 표" tabIndex={0}>
          <table className="holdings-timeline-table"><thead><tr><th>거래 시각 / 계좌</th><th>수량 / 단가</th><th>매도 손익 (비용 전)</th><th>거래 전 저장 판단 / 연결 상태</th></tr></thead>
          <tbody>{report.trades.map(trade => <tr key={trade.event_id}>
            <td>{trade.effective_at ? compactDateTime(trade.effective_at) : "시각 미확인"}<br/><small>{trade.account_name}</small></td>
            <td><strong>{trade.event_type === "SELL" ? "매도" : "매수"}</strong> {quantity(trade.quantity_delta)}주<br/>{money(trade.unit_price)}</td>
            <td className={pnlSignClass(trade.gross_realized_pnl)}>{trade.event_type === "SELL" ? signedMoney(trade.gross_realized_pnl) : "—"}{trade.event_type === "SELL" && trade.gross_realized_pnl == null && <small> 계산 근거 부족</small>}</td>
            <td>{trade.prior_decision && <><strong>{historicDecisionText(trade.prior_decision)}</strong><br/>{compactDateTime(trade.prior_decision.created_at)}<br/></>}{historyLink[trade.link_status] ?? "연결 근거 확인 불가"}</td>
          </tr>)}</tbody></table></div>}
        <small>손익은 원장에 기록한 매도 수량 × (매도가 − 매도 직전 평단)으로 계산하며 수수료·세금은 미반영입니다. 시간상 앞선 판단은 직접 연결이나 당시 유효성, 실제 체결, 판단의 옳고 그름을 증명하지 않습니다.</small>
      </>}
    </section>}
  </details>;
}

function historyRequirement(error: HoldingsApiError) {
  const directCurrent = error.detail?.current_rows;
  const directRequired = error.detail?.required_rows;
  if (typeof directCurrent === "number" && typeof directRequired === "number") {
    return { currentRows: directCurrent, requiredRows: directRequired };
  }
  const match = error.message.match(/(\d+)\s*\/\s*(\d+)/);
  return {
    currentRows: match ? Number(match[1]) : null,
    requiredRows: match ? Number(match[2]) : null,
  };
}

function quantity(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 6 }).format(parsed);
}

const HOLD_G5_POSITION_UX = true;

function quantityNumber(value: string | null | undefined) {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function signedMoney(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  const absolute = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(Math.abs(parsed));
  if (parsed > 0) return `+${absolute}원`;
  if (parsed < 0) return `-${absolute}원`;
  return "0원";
}

function signedPercent(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  const formatted = new Intl.NumberFormat("ko-KR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(parsed));
  if (parsed > 0) return `+${formatted}%`;
  if (parsed < 0) return `-${formatted}%`;
  return "0.00%";
}

function pnlSignClass(value: string | null | undefined) {
  const parsed = Number(value ?? "");
  if (!Number.isFinite(parsed) || parsed === 0) return "";
  return parsed > 0 ? "positive" : "negative";
}

function managementStateText(state: string) {
  switch (state) {
    case "NO_ACTIVE_PLAN": return "적용 중인 보유분 관리 기준 없음";
    case "WITHIN_PLAN": return "현재 계획 범위 안";
    case "STOP_BREACHED": return "손절 기준 확인 필요";
    case "TARGET1_REACHED": return "1차 목표 구간 도달";
    case "TARGET2_REACHED": return "2차 목표 구간 도달";
    case "DATA_UNAVAILABLE": return "현재 가격 확인 필요";
    default: return state;
  }
}

function proposalStateText(state: string) {
  switch (state) {
    case "NONE": return "새 제안 없음";
    case "SAME_AS_ACTIVE": return "현재 계획과 동일";
    case "NEW_REVISION": return "최신 분석의 새 계획";
    case "NOT_APPLICABLE": return "적용할 가격 계획 없음";
    default: return state;
  }
}

function horizonContextText(context: HoldingHorizonContext | null | undefined) {
  if (!context || context.intent === "LEGACY_UNSPECIFIED") return "기간 의도 기록 없음";
  const intent = context.intent === "SHORT"
    ? "단기"
    : context.intent === "MEDIUM"
      ? "중기"
      : context.intent === "LONG"
        ? "장기"
        : context.intent;
  if (context.support_status === "EVALUATION_PENDING") return `${intent} · 정책 평가 중`;
  if (context.support_status === "SUPPORTED") return `${intent} · 사용 가능`;
  return `${intent} · 미지원`;
}

function performanceStatusText(status: string) {
  switch (status) {
    case "COMPLETE_SINCE_TRACKING_START":
      return "StockScope 추적 시작 이후 기록 기준";
    case "PARTIAL":
      return "일부 거래만 확인됨";
    case "VALUATION_ONLY":
      return "현재 보유 평가만 가능";
    case "UNAVAILABLE":
      return "손익 계산 정보 부족";
    default:
      return status;
  }
}

function stockDecisionText(stock: HoldingStock, observed?:WatchDisplayJudgment, decision?:EntryDecision) {
  if(!stock.is_held && observed?.revision===stock.current_analysis?.revision_id && observed)return observed.title.startsWith("매수 제외")?"신규 매수 제외 · "+observed.reason:"신규 진입 미검증 · 가격 관찰: "+observed.title;
  if(!stock.is_held && stock.current_analysis?.close_assessment?.action==="EXCLUDE" && !decision)return "신규 매수 제외 · "+stock.current_analysis.close_assessment.title;
  if(!stock.is_held && decision)return entryDecisionTitle(decision);
  if (!stock.current_analysis) return "분석 필요";
  if (!stock.is_held && stock.watch_enabled) return stock.current_analysis.action_state==="NO_TRADE"?"저장 전략 제외":("신규 진입 미검증"+(stock.current_analysis.close_assessment?" · 가격 관찰: "+stock.current_analysis.close_assessment.title:""));
  return stock.decision_context?.entry.label
    ?? actionLabel[stock.current_analysis.action_state]
    ?? stock.current_analysis.action_state;
}

function stockPositionListSummary(stock: HoldingStock) {
  const positions = stock.positions ?? [];
  if (positions.length === 0) return { quantity: "-", average: "-" };
  if (positions.length === 1) {
    return {
      quantity: `${quantity(positions[0].quantity)}주`,
      average: money(positions[0].average_price),
    };
  }
  const total = positions.reduce((sum, position) => sum + quantityNumber(position.quantity), 0);
  return {
    quantity: `기록 합 ${quantity(String(total))}주`,
    average: `${positions.length}개 보유 기록`,
  };
}

function stockStateLabel(stock: HoldingStock) {
  if (stock.watch_enabled && stock.is_held) return "관심 · 보유";
  if (stock.is_held) return "보유";
  if (stock.watch_enabled) return "관심";
  return "등록 상태 없음";
}

function compactDate(value: string | null | undefined) {
  if (!value) return "-";
  const text = value.slice(0, 10);
  return text.replace(/-/g, ".");
}

function compactDateTime(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace("T", " ").slice(0, 16);
  return new Intl.DateTimeFormat("ko-KR", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function localDateTimeValue() {
  const date = new Date();
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function toIso(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

const HOLD_G52R_UAT_FIX_1 = true;

function analysisRevisionIdForTrade(
  analysis: HoldingStock["current_analysis"],
  effectiveAtLocal: string,
) {
  if (!analysis?.revision_id || !analysis.computed_at) return null;
  const effectiveAt = new Date(effectiveAtLocal).getTime();
  const computedAt = new Date(analysis.computed_at).getTime();
  if (!Number.isFinite(effectiveAt) || !Number.isFinite(computedAt)) return null;
  return computedAt <= effectiveAt ? analysis.revision_id : null;
}

function readableError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

function timelineLabel(item: HoldingTimelineItem) {
  if (item.kind === "ANALYSIS") return "분석 갱신";
  switch (item.event_type) {
    case "OPENING_BALANCE":
      return "기존 보유 등록";
    case "BUY":
      return "추가 매수";
    case "SELL":
      return "매도";
    case "CORRECTION":
      return "보유 정보 수정";
    case "BALANCE_OBSERVED":
      return "잔고 확인";
    case "RECONCILED":
      return "잔고 동기화";
    default:
      return "보유 기록";
  }
}

function timelineDescription(item: HoldingTimelineItem) {
  if (item.kind === "ANALYSIS") {
    const strategy = typeof item.payload.strategy_key === "string"
      ? strategyLabel[item.payload.strategy_key] ?? item.payload.strategy_key
      : null;
    return strategy ? `최신 확정 데이터 기준 분석 · ${strategy}` : "최신 확정 데이터 기준 분석을 기록했습니다.";
  }
  const note = typeof item.payload.note === "string" ? item.payload.note : null;
  if (note) return note;
  switch (item.event_type) {
    case "OPENING_BALANCE":
      return "StockScope 추적을 시작할 당시의 기존 보유 상태를 등록했습니다.";
    case "BUY":
      return "실제 추가 매수 거래를 StockScope 보유 원장에 기록했습니다.";
    case "SELL":
      return "실제 매도 거래를 StockScope 보유 원장에 기록했습니다.";
    case "CORRECTION":
      return "거래가 아닌 보유 정보 정정으로 현재 수량 또는 평균단가를 바로잡았습니다.";
    case "BALANCE_OBSERVED":
      return "한국투자증권에서 확인한 잔고를 기록했습니다.";
    case "RECONCILED":
      return "한국투자증권 잔고와 StockScope 보유 정보를 동기화했습니다.";
    default:
      return "보유 정보가 변경되었습니다.";
  }
}

export default function HoldingsWorkspace({ priceEvents, watchBands, target, onAlerts, onAnalyzeStock, onTracking }: Props) {
  const full = useFullExplanation();
  const [overviewRows, setOverviewRows] = useState<OverviewRow[]>([]);
  const planRequest=useRef<{stock:string;position:string}|null>(null);
  const [watchBatch,setWatchBatch]=useState(false);
  const [stocks, setStocks] = useState<HoldingStock[]>([]);
  const sharedDecision=useSyncExternalStore(subscribeEntrySnapshot,currentEntrySnapshot);
  const decisionFor=(stock:HoldingStock)=>watchEntryDecision(stock,sharedDecision,readBudget(),stocks);
  const [overviewRefreshKey, setOverviewRefreshKey] = useState(0);
  const [navigationTarget] = useState<HoldingsNavigationTarget | null>(() => target ?? readHoldingsNavigationTarget());
  const [initialViewContext] = useState(() => readHoldingsViewContext());
  const navigationTargetConsumedRef = useRef(false);
  const [missingTarget, setMissingTarget] = useState(false);
  const stockListRequest = useRef(0);
  useEffect(() => {
    if (!navigationTarget) return;
    try { window.sessionStorage.removeItem("stockscope-holdings-target"); } catch { /* optional */ }
  }, [navigationTarget]);
  const [selectedStockId, setSelectedStockId] = useState<string | null>(
    navigationTarget ? null : initialViewContext?.selectedStockId ?? null,
  );
  const [detail, setDetail] = useState<HoldingStock | null>(null);
  const [timeline, setTimeline] = useState<HoldingTimelineItem[]>([]);
  const [performance, setPerformance] = useState<HoldingPerformanceResponse | null>(null);
  const [livePerformance, setLivePerformance] = useState<LiveHoldingPerformanceResponse | null>(null);
  const [livePerformanceError, setLivePerformanceError] = useState<string | null>(null);
  const [livePerformanceRefreshKey, setLivePerformanceRefreshKey] = useState(0);
  const [management, setManagement] = useState<HoldingManagementResponse | null>(null);
  const [workspaceContext, setWorkspaceContext] = useState<HoldingWorkspaceContext | null>(null);
  const [liveManagementProximity, setLiveManagementProximity] = useState<LiveHoldingManagementProximityResponse | null>(null);
  const [liveManagementError, setLiveManagementError] = useState<string | null>(null);
  const [stockFilter, setStockFilter] = useState<StockFilter>(
    navigationTarget ? navigationTarget.perspective ?? "all" : initialViewContext?.stockFilter ?? "all",
  );
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>(
    navigationTarget ? "all" : initialViewContext?.timelineFilter ?? "all",
  );
  const [query, setQuery] = useState(navigationTarget ? "" : initialViewContext?.query ?? "");
  const [loadingStocks, setLoadingStocks] = useState(true);
  const [stockListError, setStockListError] = useState<string | null>(null);
  const [stockListLoaded, setStockListLoaded] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailLoadError, setDetailLoadError] = useState<{ stockId: string; message: string } | null>(null);
  const selectedDetailError = detailLoadError?.stockId === selectedStockId ? detailLoadError.message : null;
  const [refreshingAnalysis, setRefreshingAnalysis] = useState(false);
  const [verifyingAnalysisInput, setVerifyingAnalysisInput] = useState(false);
  const [preparingHistory, setPreparingHistory] = useState(false);
  const [historyRecovery, setHistoryRecovery] = useState<HistoryRecoveryState | null>(null);
  const [historyProgress, setHistoryProgress] = useState<HoldingAnalysisPrepareProgress | null>(null);
  const [chartRefreshKey, setChartRefreshKey] = useState(0);
  const [syncingKis, setSyncingKis] = useState(false);
  const [showMissingConditions, setShowMissingConditions] = useState(false);
  const [showPreviousPlan, setShowPreviousPlan] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [view,setView] = useState<PortfolioTab>("summary");
  const [accountChoice,setAccountChoice]=useState("");
  const [retiring,setRetiring]=useState<HoldingPosition|null>(null);
  const [retireBusy,setRetireBusy]=useState(false);
  const [watchBusy,setWatchBusy]=useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<HoldingStock | null>(null);
  const [addQuery, setAddQuery] = useState("");
  const [addResults, setAddResults] = useState<StockSearchItem[]>([]);
  const [addSearching, setAddSearching] = useState(false);
  const [addSelectedStock, setAddSelectedStock] = useState<StockSearchItem | null>(null);
  const [addMode, setAddMode] = useState<"held" | "watch" | null>(null);
  const [addQuantity, setAddQuantity] = useState("1");
  const [addAveragePrice, setAddAveragePrice] = useState("");
  const [addReferencePrice, setAddReferencePrice] = useState("");
  const [addEffectiveAt, setAddEffectiveAt] = useState(localDateTimeValue());
  const [addBusy, setAddBusy] = useState(false);

  const [manualOpen, setManualOpen] = useState(false);
  const [manualMode, setManualMode] = useState<ManualMode>("buy");
  const [accounts, setAccounts] = useState<HoldingAccount[]>([]);
  const [manualPositionId, setManualPositionId] = useState("");
  const [manualAccountId, setManualAccountId] = useState("");
  const [manualQuantity, setManualQuantity] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [manualAt, setManualAt] = useState(localDateTimeValue());
  const [manualNote, setManualNote] = useState("");
  const [manualBusy, setManualBusy] = useState(false);

  const [manualReferencePrice, setManualReferencePrice] = useState("");
  const [quickEditPositionId, setQuickEditPositionId] = useState<string | null>(null);
  const [quickEditField, setQuickEditField] = useState<"quantity" | "average_price" | null>(null);
  const [quickEditValue, setQuickEditValue] = useState("");
  const [quickEditBaseValue, setQuickEditBaseValue] = useState("");
  const [quickEditBusy, setQuickEditBusy] = useState(false);
  const [quickZeroConfirm, setQuickZeroConfirm] = useState(false);
  const holdDelayRef = useRef<number | null>(null);
  const holdIntervalRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const quickEditPanelRef = useRef<HTMLDivElement | null>(null);
  const quickEditInputRef = useRef<HTMLInputElement | null>(null);
  const holdingOverviewRef = useRef<HTMLDivElement | null>(null);
  const selectedStockIdRef = useRef<string | null>(selectedStockId);
  const detailRequestIdRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const livePerformanceRequestIdRef = useRef(0);
  const livePerformanceAbortRef = useRef<AbortController | null>(null);
  const liveManagementRequestIdRef = useRef(0);
  const liveManagementAbortRef = useRef<AbortController | null>(null);
  const addSearchRequestIdRef = useRef(0);

  const selectedDataContract = workspaceContext?.data_contract ?? null;
  const selectedDataContractBusy = loadingDetail;
  const {
    quote: selectedQuote,
    state: selectedQuoteState,
    streamState: selectedQuoteStreamState,
    refreshing: selectedQuoteRefreshing,
    error: selectedQuoteError,
    refresh: refreshSelectedQuote,
    marketSession: selectedMarketSession,
    marketSessionLoading: selectedMarketSessionLoading,
  } = useStockQuote({
    code: detail?.ticker ?? "",
    market: detail?.market === "KOSDAQ" ? "KOSDAQ" : "KOSPI",
    venue: "INTEGRATED",
    enabled: Boolean(detail && selectedStockId === detail.stock_id),
  });

  useEffect(() => {
    const stockId = detail?.stock_id ?? null;
    const eligible = Boolean(
      stockId
      && detail?.is_held
      && detail.positions.length > 0
      && selectedStockId === stockId
      && selectedQuote?.received_at,
    );

    livePerformanceRequestIdRef.current += 1;
    livePerformanceAbortRef.current?.abort();
    livePerformanceAbortRef.current = null;

    if (!eligible || !stockId || !selectedQuote?.received_at) {
      setLivePerformance(null);
      setLivePerformanceError(null);
      return undefined;
    }

    const requestId = livePerformanceRequestIdRef.current;
    const expectedMarket = detail?.market ?? "";
    const expectedTicker = detail?.ticker ?? "";
    const controller = new AbortController();
    livePerformanceAbortRef.current = controller;
    setLivePerformanceError(null);

    void getLiveHoldingPerformance(stockId, { signal: controller.signal })
      .then((result) => {
        if (
          requestId !== livePerformanceRequestIdRef.current
          || controller.signal.aborted
          || selectedStockIdRef.current !== stockId
          || result.stock_id !== stockId
          || result.market !== expectedMarket
          || result.ticker !== expectedTicker
        ) return;
        setLivePerformance(result);
      })
      .catch((loadError) => {
        if (isAbortError(loadError) || requestId !== livePerformanceRequestIdRef.current) return;
        if (selectedStockIdRef.current !== stockId) return;
        setLivePerformance(null);
        setLivePerformanceError(
          readableError(loadError, "현재 시세 기준 보유 평가를 확인하지 못했습니다."),
        );
      })
      .finally(() => {
        if (
          requestId === livePerformanceRequestIdRef.current
          && livePerformanceAbortRef.current === controller
        ) {
          livePerformanceAbortRef.current = null;
        }
      });

    return () => {
      if (livePerformanceAbortRef.current === controller) {
        livePerformanceAbortRef.current = null;
      }
      controller.abort();
    };
  }, [
    detail?.stock_id,
    detail?.market,
    detail?.ticker,
    detail?.is_held,
    detail?.positions.length,
    selectedStockId,
    selectedQuote?.received_at,
    livePerformanceRefreshKey,
  ]);

  useEffect(() => {
    const stockId = detail?.stock_id ?? null;
    const hasActivePlan = Boolean(
      management?.positions.some((item) => item.active_plan != null),
    );
    const eligible = Boolean(
      stockId
      && detail?.is_held
      && detail.positions.length > 0
      && hasActivePlan
      && selectedStockId === stockId
      && selectedQuote?.received_at,
    );

    liveManagementRequestIdRef.current += 1;
    liveManagementAbortRef.current?.abort();
    liveManagementAbortRef.current = null;

    if (!eligible || !stockId || !selectedQuote?.received_at) {
      setLiveManagementProximity(null);
      setLiveManagementError(null);
      return undefined;
    }

    const requestId = liveManagementRequestIdRef.current;
    const expectedMarket = detail?.market ?? "";
    const expectedTicker = detail?.ticker ?? "";
    const controller = new AbortController();
    liveManagementAbortRef.current = controller;
    setLiveManagementError(null);

    void getLiveHoldingManagementProximity(stockId, { signal: controller.signal })
      .then((result) => {
        if (
          requestId !== liveManagementRequestIdRef.current
          || controller.signal.aborted
          || selectedStockIdRef.current !== stockId
          || result.stock_id !== stockId
          || result.market !== expectedMarket
          || result.ticker !== expectedTicker
        ) return;
        setLiveManagementProximity(result);
      })
      .catch((loadError) => {
        if (isAbortError(loadError) || requestId !== liveManagementRequestIdRef.current) return;
        if (selectedStockIdRef.current !== stockId) return;
        setLiveManagementProximity(null);
        setLiveManagementError(
          readableError(loadError, "현재가와 보유분 관리 기준의 거리를 확인하지 못했습니다."),
        );
      })
      .finally(() => {
        if (
          requestId === liveManagementRequestIdRef.current
          && liveManagementAbortRef.current === controller
        ) {
          liveManagementAbortRef.current = null;
        }
      });

    return () => {
      if (liveManagementAbortRef.current === controller) {
        liveManagementAbortRef.current = null;
      }
      controller.abort();
    };
  }, [
    detail?.stock_id,
    detail?.market,
    detail?.ticker,
    detail?.is_held,
    detail?.positions.length,
    selectedStockId,
    selectedQuote?.received_at,
    management,
    livePerformanceRefreshKey,
  ]);

  selectedStockIdRef.current = selectedStockId;

  async function refreshAllWatch(){
    if(watchBatch)return;
    const ids=stocks.filter(s=>s.watch_enabled).map(s=>s.stock_id);
    setWatchBatch(true);setError(null);
    let count=0,failed=0;
    try{
      for(let i=0;i<ids.length;i+=20){
        const out=await refreshWatchStocks(ids.slice(i,i+20));
        count+=out.rows.filter(r=>r.status==="READY").length;
        failed+=out.rows.filter(r=>r.status!=="READY").length;
      }
      await reloadStocks(selectedStockIdRef.current,"preserve-current");
      if(selectedStockIdRef.current)await loadSelected(selectedStockIdRef.current);
      setMessage("관심 분석 "+count+"개 완료"+(failed?" · 자료 확인 필요 "+failed+"개":""));
    }catch(e){setError(readableError(e,"관심 분석 중단 · 완료 "+count+"개"));}
    finally{setWatchBatch(false);}
  }

  async function reloadStocks(
    preferredId?: string | null,
    selectionMode: "prefer-target" | "preserve-current" = "prefer-target",
  ) {
    const request = ++stockListRequest.current;
    setLoadingStocks(true);
    setStockListError(null);
    try {
      const rows = await listHoldingStocks();
      if (request !== stockListRequest.current) return;
      if (!Array.isArray(rows)) throw new Error("내 종목 목록 응답 형식이 올바르지 않습니다.");
      setStocks(rows);
      setOverviewRefreshKey(key => key + 1);
      setStockListLoaded(true);
      const navigationTargetId = !navigationTargetConsumedRef.current && navigationTarget
        ? rows.find(
            (row) => row.market === navigationTarget.market
              && row.ticker.trim().toUpperCase() === navigationTarget.ticker,
          )?.stock_id ?? null
        : null;
      if (!navigationTargetConsumedRef.current && navigationTarget && !navigationTargetId) {
        setMissingTarget(true);
        setSelectedStockId(null);
        return;
      }
      setMissingTarget(false);
      if(navigationTargetId && navigationTarget?.openPlan) {
        const requested=rows.find(row=>row.stock_id===navigationTargetId);
        const positions=requested && overviewActual(requested);
        if(positions?.length===1)planRequest.current={stock:navigationTargetId,position:positions[0].position_id};
      }
      navigationTargetConsumedRef.current = true;

      const currentSelection = selectedStockIdRef.current;
      const keep = navigationTargetId
        ?? (selectionMode === "preserve-current"
          && currentSelection
          && rows.some((row) => row.stock_id === currentSelection)
          ? currentSelection
          : preferredId && rows.some((row) => row.stock_id === preferredId)
            ? preferredId
            : currentSelection && rows.some((row) => row.stock_id === currentSelection)
              ? currentSelection
              : rows[0]?.stock_id ?? null);
      selectedStockIdRef.current = keep;
      setSelectedStockId(keep);
      if (!keep) {
        setDetail(null);
        setTimeline([]);
        setPerformance(null);
        setLivePerformance(null);
        setLivePerformanceError(null);
        setManagement(null);
        setWorkspaceContext(null);
        setLiveManagementProximity(null);
        setLiveManagementError(null);
      }
    } catch (loadError) {
      if (request !== stockListRequest.current) return;
      setStockListError(readableError(loadError, "내 종목 목록을 불러오지 못했습니다."));
    } finally {
      if (request === stockListRequest.current) setLoadingStocks(false);
    }
  }

  async function loadSelected(stockId: string) {
    const requestId = ++detailRequestIdRef.current;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setLoadingDetail(true);
    setDetailLoadError(null);
    if (detail?.stock_id !== stockId) {
      setWorkspaceContext(null);
      setDetail(null);
      setTimeline([]);
      setPerformance(null);
      setLivePerformance(null);
      setLivePerformanceError(null);
      setManagement(null);
      setLiveManagementProximity(null);
      setLiveManagementError(null);
    }

    try {
      const [context, rows] = await Promise.all([
        getHoldingWorkspaceContext(stockId, { signal: controller.signal }),
        getHoldingTimeline(stockId, 100, { signal: controller.signal }),
      ]);
      if (requestId !== detailRequestIdRef.current || selectedStockIdRef.current !== stockId) return;
      setWorkspaceContext(context);
      setDetail(context.stock);
      setTimeline(rows);
      setPerformance(context.performance);
      setManagement(context.management);
      setLivePerformanceRefreshKey(key=>key+1);
      return context;
    } catch (loadError) {
      if (isAbortError(loadError)) return;
      if (requestId !== detailRequestIdRef.current || selectedStockIdRef.current !== stockId) return;
      setDetailLoadError({ stockId, message: readableError(loadError, "선택한 종목 정보를 불러오지 못했습니다.") });
    } finally {
      if (requestId === detailRequestIdRef.current) {
        if (detailAbortRef.current === controller) detailAbortRef.current = null;
        setLoadingDetail(false);
      }
    }
  }

  useEffect(() => {
    void reloadStocks();
    return () => {
      stockListRequest.current++;
      detailRequestIdRef.current += 1;
      detailAbortRef.current?.abort();
      livePerformanceRequestIdRef.current += 1;
      livePerformanceAbortRef.current?.abort();
      liveManagementRequestIdRef.current += 1;
      liveManagementAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    writeHoldingsViewContext({
      stockFilter,
      timelineFilter,
      query,
      selectedStockId,
    });
  }, [stockFilter, timelineFilter, query, selectedStockId]);

  useEffect(() => {
    const request=planRequest.current;
    planRequest.current=null;
    const position=request && request.stock===selectedStockId?request.position:"";
    setView(position?"plan":"summary");
    setAccountChoice(position);
    setRetiring(null);
    closeQuickEdit();
    setShowMissingConditions(false);
    setShowPreviousPlan(false);
    setHistoryRecovery(null);
    setHistoryProgress(null);
    if (selectedStockId) {
      void loadSelected(selectedStockId);
      return;
    }
    detailRequestIdRef.current += 1;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
    setLoadingDetail(false);
    setDetail(null);
    setTimeline([]);
    setPerformance(null);
    setLivePerformance(null);
    setLivePerformanceError(null);
    setManagement(null);
    setWorkspaceContext(null);
    setLiveManagementProximity(null);
    setLiveManagementError(null);
  }, [selectedStockId]);

  useEffect(() => {
    if (!addOpen) {
      addSearchRequestIdRef.current += 1;
      setAddSearching(false);
      return undefined;
    }
    const text = addQuery.trim();
    if (text.length < 2) {
      addSearchRequestIdRef.current += 1;
      setAddResults([]);
      setAddSearching(false);
      return undefined;
    }

    let controller: AbortController | null = null;
    const timer = window.setTimeout(() => {
      controller = new AbortController();
      const requestId = ++addSearchRequestIdRef.current;
      setAddSearching(true);
      void searchStocks(text, { signal: controller.signal })
        .then((result) => {
          if (requestId !== addSearchRequestIdRef.current || addQuery.trim() !== text) return;
          setAddResults(result.rows);
        })
        .catch((error) => {
          if (isAbortError(error) || requestId !== addSearchRequestIdRef.current) return;
          if (addQuery.trim() !== text) return;
          setAddResults([]);
        })
        .finally(() => {
          if (requestId === addSearchRequestIdRef.current) setAddSearching(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [addOpen, addQuery]);

  const summary = useMemo(() => {
    const analyzed = stocks.filter((stock) => stock.current_analysis != null);
    const analysisDates = analyzed
      .map((stock) => stock.current_analysis?.market_date ?? "")
      .filter(Boolean)
      .sort();
    const latest = analysisDates.length > 0 ? analysisDates[analysisDates.length - 1] : null;
    return {
      watched: stocks.filter((stock) => stock.watch_enabled).length,
      held: stocks.filter((stock) => stock.is_held).length,
      analyzed: analyzed.length,
      pending: stocks.length - analyzed.length,
      latest,
    };
  }, [stocks]);

  const visibleStocks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return stocks.filter((stock) => {
      if (stockFilter === "watch" && !stock.watch_enabled) return false;
      if (stockFilter === "held" && !stock.is_held) return false;
      if (!needle) return true;
      return stock.name.toLowerCase().includes(needle) || stock.ticker.includes(needle);
    });
  }, [stocks, stockFilter, query]);

  useEffect(() => {
    if (loadingStocks || (missingTarget && !selectedStockId)) return;
    if (missingTarget && selectedStockId) {
      navigationTargetConsumedRef.current = true;
      setMissingTarget(false);
    }
    if (visibleStocks.length === 0) {
      if (selectedStockId != null) setSelectedStockId(null);
      return;
    }
    if (!selectedStockId || !visibleStocks.some((stock) => stock.stock_id === selectedStockId)) {
      setSelectedStockId(visibleStocks[0].stock_id);
    }
  }, [loadingStocks, selectedStockId, visibleStocks, missingTarget]);

  const visibleTimeline = useMemo(() => {
    if (timelineFilter === "analysis") return timeline.filter((item) => item.kind === "ANALYSIS");
    if (timelineFilter === "position") return timeline.filter((item) => item.kind !== "ANALYSIS");
    return timeline;
  }, [timeline, timelineFilter]);

  const editablePositions = useMemo(
    () => (detail?.positions ?? []).filter(
      (position) => position.account_kind === "MANUAL" || position.account_kind === "VIRTUAL",
    ),
    [detail],
  );

  const manualPosition = useMemo(
    () => (detail?.positions ?? []).find((position) => position.position_id === manualPositionId) ?? null,
    [detail, manualPositionId],
  );

  const singlePosition = detail?.positions.length === 1 ? detail.positions[0] : null;
  const singleEditablePosition = singlePosition
    && (singlePosition.account_kind === "MANUAL" || singlePosition.account_kind === "VIRTUAL")
      ? singlePosition
      : null;
  const totalHeldQuantity = (detail?.positions ?? []).reduce(
    (sum, position) => sum + quantityNumber(position.quantity),
    0,
  );

  const manualDialogTitle = manualMode === "buy"
    ? "추가 매수 기록"
    : manualMode === "sell"
      ? "매도 기록"
      : "보유 정보 수정";

  const manualRemainingQuantity = manualMode === "sell" && manualPosition
    ? Math.max(0, quantityNumber(manualPosition.quantity) - quantityNumber(manualQuantity))
    : null;

  const manualSellRealizedPnl = manualMode === "sell"
    && manualPosition
    && manualPosition.average_price != null
    && quantityNumber(manualQuantity) > 0
    && quantityNumber(manualPrice) > 0
      ? quantityNumber(manualQuantity)
        * (quantityNumber(manualPrice) - quantityNumber(manualPosition.average_price))
      : null;

  const manualBuyProjectedAverage = manualMode === "buy"
    && manualPosition
    && manualPosition.average_price != null
    && quantityNumber(manualPosition.quantity) > 0
    && quantityNumber(manualQuantity) > 0
    && quantityNumber(manualPrice) > 0
      ? (
          quantityNumber(manualPosition.quantity) * quantityNumber(manualPosition.average_price)
          + quantityNumber(manualQuantity) * quantityNumber(manualPrice)
        ) / (
          quantityNumber(manualPosition.quantity) + quantityNumber(manualQuantity)
        )
      : null;

  const [watchRefreshKey,setWatchRefreshKey]=useState(0);
  const [watchJudgments,setWatchJudgments]=useState<Record<string,WatchDisplayJudgment>>({});
  const updateWatchJudgment=useCallback((result:WatchDisplayJudgment)=>{
    setWatchJudgments(old=>{
      const saved=old[result.stockId];
      if(saved && saved.revision===result.revision && saved.received===result.received && saved.title===result.title && saved.reason===result.reason)return old;
      return {...old,[result.stockId]:result};
    });
  },[]);
  function watchJudgment(stock:HoldingStock){
    const saved=watchJudgments[stock.stock_id];
    return saved?.revision===stock.current_analysis?.revision_id&&(
      selectedMarketSession?.market_active===true&&!saved.closed||
      selectedMarketSession?.market_active===false&&saved.closed&&Date.parse(saved.received)>Date.now()-86400000
    )?saved:undefined;
  }
  function watchBasis(stock:HoldingStock){
    const saved=watchJudgment(stock);
    const common=decisionFor(stock);
    if(common&&!saved)return compactDate(common.date)+" 탐색 판정";
    return saved?quoteReceivedTime(saved.received)+" 조회 판단":stock.current_analysis?.close_assessment?compactDate(stock.current_analysis.market_date)+" 종가 기준":"";
  }
  async function refreshSelected() {
    const targetStockId = selectedStockIdRef.current;
    if (!targetStockId) return;
    setRefreshingAnalysis(true);
    setError(null);
    setMessage(null);
    setHistoryRecovery(null);
    try {
      const result = await refreshHoldingAnalysis(targetStockId).catch(refreshError=>{
        if (refreshError instanceof HoldingsApiError && refreshError.code==="HOLD_ANALYSIS_HISTORY_INSUFFICIENT"
            && selectedStockIdRef.current===targetStockId && detail?.stock_id===targetStockId)
          return refreshHoldingAnalysis(targetStockId,{prepareHistory:true});
        throw refreshError;
      });
      await reloadStocks(targetStockId, "preserve-current");
      if (selectedStockIdRef.current === targetStockId) {
        const updated = await loadSelected(targetStockId);
        setChartRefreshKey((value) => value + 1);
        setWatchRefreshKey(k=>k+1);
        const dateLabel = compactDate(result.market_date);
        if (detailPerspective!=="held") setMessage(
          result.data_freshness.status === "UPDATED"
            ? `새로운 확정 시세를 반영해 ${dateLabel} 기준으로 분석했습니다.`
            : `${dateLabel} 최신 확정 일봉 기준으로 분석했습니다.`,
        );
        return updated;
      }
    } catch (refreshError) {
      if (selectedStockIdRef.current !== targetStockId) return;
      if (refreshError instanceof HoldingsApiError && refreshError.code === "HOLD_ANALYSIS_HISTORY_INSUFFICIENT") {
        const requirement = historyRequirement(refreshError);
        setHistoryRecovery({
          stockId: targetStockId,
          currentRows: requirement.currentRows,
          requiredRows: requirement.requiredRows,
          exhausted: false,
        });
        return;
      }
      setError(readableError(refreshError, "최신 확정 데이터를 확인하거나 분석하지 못했습니다."));
    } finally {
      setRefreshingAnalysis(false);
    }
  }

  async function prepareHistoryAndAnalyze() {
    const targetStockId = selectedStockIdRef.current;
    if (!targetStockId) return;
    setPreparingHistory(true);
    setError(null);
    setMessage(null);
    setHistoryProgress({
      type: "progress",
      stage: "starting",
      message: "데이터 준비를 시작합니다.",
    });
    try {
      const result = await prepareHoldingAnalysisWithProgress(
        targetStockId,
        (progress) => {
          if (selectedStockIdRef.current === targetStockId) setHistoryProgress(progress);
        },
      );
      await reloadStocks(targetStockId, "preserve-current");
      if (selectedStockIdRef.current === targetStockId) {
        setHistoryRecovery(null);
        setHistoryProgress({ type: "progress", stage: "refresh", message: "화면을 갱신하고 있습니다." });
        await loadSelected(targetStockId);
        setChartRefreshKey((value) => value + 1);
        const prepared = result.history_prepare;
        const preparedText = prepared && prepared.prepared_rows > 0
          ? `과거 가격 ${prepared.prepared_rows}거래일을 추가로 준비하고 `
          : "과거 가격 데이터를 확인하고 ";
        setMessage(`${preparedText}${compactDate(result.market_date)} 기준 분석을 완료했습니다.`);
      }
      setHistoryProgress(null);
    } catch (prepareError) {
      setHistoryProgress(null);
      if (selectedStockIdRef.current !== targetStockId) return;
      if (prepareError instanceof HoldingsApiError && prepareError.code === "HOLD_ANALYSIS_HISTORY_INSUFFICIENT") {
        const requirement = historyRequirement(prepareError);
        setHistoryRecovery({
          stockId: targetStockId,
          currentRows: requirement.currentRows,
          requiredRows: requirement.requiredRows,
          exhausted: true,
        });
        return;
      }
      setError(readableError(prepareError, "과거 가격 데이터를 준비하지 못했습니다."));
    } finally {
      setPreparingHistory(false);
    }
  }

  async function syncKis() {
    setSyncingKis(true);
    setError(null);
    setMessage(null);
    try {
      const result = await syncKisHoldings();
      await reloadStocks(null, "preserve-current");
      const currentStockId = selectedStockIdRef.current;
      if (currentStockId) {
        await loadSelected(currentStockId);
        setLivePerformanceRefreshKey((value) => value + 1);
      }
      switchView("summary");
      setAccountChoice("");
      setMessage(`잔고 동기화 완료 · 확인 ${result.holding_count}종목`);
    } catch (syncError) {
      setError(readableError(syncError, "한국투자증권 잔고 동기화에 실패했습니다."));
    } finally {
      setSyncingKis(false);
    }
  }

  function beginAdd(mode:"held"|"watch") {
    setError(null);
    setMessage(null);
    setAddMode(mode);
    setAddSelectedStock(null);
    setAddQuery("");
    setAddResults([]);
    setAddOpen(true);
  }

  function closeAddDialog() {
    if (addBusy) return;
    setAddOpen(false);
    setAddQuery("");
    setAddResults([]);
    setAddSelectedStock(null);
    setAddMode(null);
    setAddQuantity("1");
    setAddAveragePrice("");
    setAddReferencePrice("");
    setAddEffectiveAt(localDateTimeValue());
  }

  function selectAddStock(item: StockSearchItem) {
    setAddSelectedStock(item);
    setAddQuantity("");
    setAddAveragePrice("");
    setAddEffectiveAt(localDateTimeValue());
    setAddQuery("");
    setAddResults([]);
    setError(null);
    const existing=stocks.find(stock=>stock.market===item.market && stock.ticker===item.code);
    setAddReferencePrice(existing?.current_analysis?.reference_price ?? "");
  }

  function openExistingHoldingRegistration() {
    if (!detail || detail.is_held) return;
    const market: "KOSPI" | "KOSDAQ" = detail.market === "KOSDAQ" ? "KOSDAQ" : "KOSPI";
    const referencePrice = detail.current_analysis?.reference_price ?? "";
    setAddSelectedStock({
      code: detail.ticker,
      standard_code: detail.ticker,
      name: detail.name,
      full_name: detail.name,
      english_name: "",
      market,
      market_name: market,
      security_group: "주식",
      section: "",
      stock_type: "보통주",
      listed_date: "",
      listed_shares: null,
      analysis_as_of_date: detail.current_analysis?.market_date ?? null,
    });
    setAddMode("held");
    setAddQuantity("");
    setAddReferencePrice(referencePrice);
    setAddAveragePrice("");
    setAddEffectiveAt(localDateTimeValue());
    setAddQuery("");
    setAddResults([]);
    setAddOpen(true);
    setError(null);
  }

  async function addSelectedAsWatch() {
    if (!addSelectedStock || addBusy) return;
    setAddBusy(true);
    setError(null);
    try {
      const result = await addWatchStock({
        market: addSelectedStock.market,
        ticker: addSelectedStock.code,
        name: addSelectedStock.name,
      });
      const stockId = result.stock.stock_id;
      setAddOpen(false);
      setAddSelectedStock(null);
      setAddMode(null);
      setAddQuery("");
      setAddResults([]);
      setQuery("");
      setStockFilter("watch");
      setView("summary");
      await reloadStocks(stockId);
      if (selectedStockIdRef.current===stockId) await loadSelected(stockId);
      setMessage(result.watch_analysis?.status==="READY"?"관심 등록 · 분석 완료":"관심 등록 · 분석 자료 확인 필요");
    } catch (addError) {
      setError(readableError(addError, "관심 종목을 추가하지 못했습니다."));
    } finally {
      setAddBusy(false);
    }
  }

  function adjustAddQuantity(delta: number) {
    setAddQuantity((value) => String(Math.max(1, quantityNumber(value) + delta)));
  }

  function setAddPriceByPercent(percent: number) {
    setAddAveragePrice((value) => {
      const current = quantityNumber(value) || quantityNumber(addReferencePrice);
      if (current <= 0) return value;
      return String(Math.max(1, Math.round(current * (1 + percent / 100))));
    });
  }

  async function addSelectedAsHeld() {
    if (!addSelectedStock || addBusy) return;
    if (quantityNumber(addQuantity) <= 0) {
      setError("보유 수량은 0보다 커야 합니다.");
      return;
    }
    if (quantityNumber(addAveragePrice) <= 0) {
      setError("평균단가를 입력해주세요.");
      return;
    }

    setAddBusy(true);
    setError(null);
    try {
      const result = await registerHeldStock({
        market: addSelectedStock.market,
        ticker: addSelectedStock.code,
        name: addSelectedStock.name,
        quantity: addQuantity,
        average_price: addAveragePrice,
        effective_at: toIso(addEffectiveAt),
      });
      const stockId = result.stock.stock_id;
      setAddOpen(false);
      setAddSelectedStock(null);
      setAddMode(null);
      setAddQuery("");
      setAddResults([]);
      setQuery("");
      setStockFilter("held");
      setView("summary");
      await reloadStocks(stockId);
      if (selectedStockIdRef.current===stockId) await loadSelected(stockId);
      setMessage(`${addSelectedStock.name}을(를) ${quantity(addQuantity)}주 기존 보유 상태로 등록했습니다.`);
    } catch (addError) {
      setError(readableError(addError, "기존 보유 상태를 등록하지 못했습니다."));
    } finally {
      setAddBusy(false);
    }
  }

  async function changeWatch(stock: HoldingStock, enabled: boolean, removedFromList = false) {
    setError(null);
    setMessage(null);
    if (watchBusy) return;
    setWatchBusy(true);
    try {
      const watchResult=await setWatchEnabled(stock.stock_id, enabled);
      setRemoveTarget(null);
      const preferred = enabled || stock.is_held ? stock.stock_id : null;
      await reloadStocks(preferred);
      if (stock.is_held && stock.stock_id === selectedStockId) {
        await loadSelected(stock.stock_id);
      }
      setMessage(
        enabled
          ? `${stock.name} 관심 등록 · ${watchResult.watch_analysis?.status==="DATA_REQUIRED"||watchResult.watch_analysis?.status==="FAILED"?"분석 자료 확인 필요":"등록 완료"}`
          : removedFromList
            ? `${stock.name}을(를) 내 종목 목록에서 제거했습니다. 저장된 분석 기록은 유지됩니다.`
            : `${stock.name}의 관심 등록을 해제했습니다. 보유 기록은 그대로 유지됩니다.`,
      );
    } catch (watchError) {
      setError(readableError(watchError, "관심 상태를 변경하지 못했습니다."));
    } finally { setWatchBusy(false); }
  }

  function requestListWatchChange(stock: HoldingStock) {
    if (!stock.watch_enabled) {
      void changeWatch(stock, true);
      return;
    }
    setError(null);
    setRemoveTarget(stock);
  }

  async function resolveRegistrationReferencePrice() {
    if (!detail) return "";
    const analysisPrice = quantityNumber(detail.current_analysis?.reference_price ?? "");
    if (analysisPrice > 0) return String(Math.round(analysisPrice));

    try {
      const chart = await getHoldingChart(detail.stock_id, "1m");
      const latest = chart.bars.length > 0 ? chart.bars[chart.bars.length - 1] : undefined;
      const latestClose = quantityNumber(latest?.close ?? "");
      return latestClose > 0 ? String(Math.round(latestClose)) : "";
    } catch {
      return "";
    }
  }

  function setManualPriceByPercent(percent: number) {
    const base = quantityNumber(manualReferencePrice);
    if (base <= 0) return;
    setManualPrice(String(Math.max(1, Math.round(base * (1 + percent / 100)))));
  }

  function openQuickEdit(field: "quantity" | "average_price", position: HoldingPosition) {
    if (position.account_kind === "BROKER") {
      setError("증권사 연동 보유는 잔고 동기화로만 변경할 수 있습니다.");
      return;
    }
    const value = field === "quantity" ? position.quantity : position.average_price;
    setView("positions");
    setQuickEditPositionId(position.position_id);
    setQuickEditField(field);
    setQuickEditValue(value ?? "");
    setQuickEditBaseValue(value ?? "");
    setQuickZeroConfirm(false);
    setError(null);
    setMessage(null);
  }

  function closeQuickEdit() {
    if (quickEditBusy) return;
    setQuickEditPositionId(null);
    setQuickEditField(null);
    setQuickEditValue("");
    setQuickEditBaseValue("");
    setQuickZeroConfirm(false);
  }

  function adjustQuickQuantity(delta: number) {
    setQuickZeroConfirm(false);
    setQuickEditValue((value) => String(Math.max(0, quantityNumber(value) + delta)));
  }

  function adjustQuickPrice(percent: number) {
    setQuickEditValue((value) => {
      const current = quantityNumber(value) || quantityNumber(quickEditBaseValue);
      if (current <= 0) return value;
      return String(Math.max(1, Math.round(current * (1 + percent / 100))));
    });
  }

  function stopHoldRepeat(clearTriggered = false) {
    if (holdDelayRef.current != null) {
      window.clearTimeout(holdDelayRef.current);
      holdDelayRef.current = null;
    }
    if (holdIntervalRef.current != null) {
      window.clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
    if (clearTriggered) holdTriggeredRef.current = false;
  }

  function startHoldRepeat(action: () => void) {
    stopHoldRepeat(true);
    holdDelayRef.current = window.setTimeout(() => {
      holdTriggeredRef.current = true;
      action();
      holdIntervalRef.current = window.setInterval(action, 110);
    }, 350);
  }

  function runClickUnlessHeld(action: () => void) {
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    action();
  }

  async function saveQuickEdit(confirmZero = false) {
    if (!detail || !quickEditPositionId || !quickEditField) return;
    const position = detail.positions.find((item) => item.position_id === quickEditPositionId);
    if (!position) {
      setError("수정할 보유 기록을 찾을 수 없습니다.");
      return;
    }
    if (position.account_kind === "BROKER") {
      setError("증권사 연동 보유는 잔고 동기화로만 변경할 수 있습니다.");
      return;
    }

    const next = quantityNumber(quickEditValue);
    if (!quickEditValue.trim() || !Number.isFinite(Number(quickEditValue))) { setError("수정할 숫자를 입력해주세요."); return; }
    if (quickEditField === "quantity" && next < 0) {
      setError("보유 수량은 0 이상이어야 합니다.");
      return;
    }
    if (quickEditField === "quantity" && next === 0 && !confirmZero) {
      setQuickZeroConfirm(true);
      return;
    }
    if (quickEditField === "average_price" && next <= 0) {
      setError("평균단가는 0보다 커야 합니다.");
      return;
    }

    setQuickEditBusy(true);
    setError(null);
    setMessage(null);
    try {
      await recordManualCorrection(position.position_id, {
        quantity: quickEditField === "quantity" ? quickEditValue : position.quantity,
        average_price: quickEditField === "average_price" ? quickEditValue : position.average_price,
        effective_at: toIso(localDateTimeValue()),
        note: quickEditField === "quantity" ? "보유 수량 직접 수정" : "평균단가 직접 수정",
      });
      const editedField = quickEditField;
      setQuickEditPositionId(null);
      setQuickEditField(null);
      setQuickEditValue("");
      setQuickEditBaseValue("");
      setQuickZeroConfirm(false);
      await Promise.all([reloadStocks(detail.stock_id), loadSelected(detail.stock_id)]);
      setLivePerformanceRefreshKey((value) => value + 1);
      window.requestAnimationFrame(() => {
        holdingOverviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      setMessage(editedField === "quantity" ? "보유 수량을 수정했습니다." : "평균단가를 수정했습니다.");
    } catch (editError) {
      setError(readableError(editError, "보유 정보를 수정하지 못했습니다."));
    } finally {
      setQuickEditBusy(false);
    }
  }

  useEffect(() => () => stopHoldRepeat(true), []);

  useEffect(() => {
    if (!quickEditField || !quickEditPositionId) return;
    const frame = window.requestAnimationFrame(() => {
      quickEditPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      quickEditInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [quickEditField, quickEditPositionId]);

  async function openManual(mode: ManualMode, position?: HoldingPosition) {
    if (!detail) return;
    if (position?.account_kind === "BROKER") {
      setError("증권사 연동 보유는 잔고 동기화로만 변경할 수 있습니다.");
      return;
    }

    setManualMode(mode);
    setManualPositionId(position?.position_id ?? "");
    setManualAccountId(position?.account_id ?? "");
    setManualNote("");
    setManualAt(localDateTimeValue());
    setError(null);

    if (mode === "correction" && position) {
      setManualQuantity(position.quantity);
      setManualPrice(position.average_price ?? "");
      setManualReferencePrice(position.average_price ?? "");
    } else if (mode === "sell" && position) {
      setManualQuantity(quantityNumber(position.quantity) >= 1 ? "1" : position.quantity);
      setManualPrice("");
      setManualReferencePrice("");
    } else {
      const referencePrice = await resolveRegistrationReferencePrice();
      setManualQuantity("1");
      setManualPrice(referencePrice);
      setManualReferencePrice(referencePrice);
    }

    try {
      if (mode === "buy" && !position) {
        const rows = await listHoldingAccounts();
        setAccounts(rows);
        const manualAccounts = rows.filter(
          (account) => account.account_kind === "MANUAL" || account.account_kind === "VIRTUAL",
        );
        setManualAccountId(manualAccounts[0]?.id ?? "");
      } else {
        setAccounts([]);
      }
      setManualOpen(true);
    } catch (accountError) {
      setError(readableError(accountError, "보유 기록 계좌를 확인하지 못했습니다."));
    }
  }

  function adjustManualQuantity(delta: number) {
    setManualQuantity((value) => {
      const current = quantityNumber(value);
      let next = Math.max(0, current + delta);
      if (manualMode === "sell" && manualPosition) {
        next = Math.min(next, quantityNumber(manualPosition.quantity));
      }
      return String(next);
    });
  }

  function adjustManualPrice(percent: number) {
    setManualPrice((value) => {
      const current = quantityNumber(value) || quantityNumber(manualReferencePrice);
      if (current <= 0) return value;
      return String(Math.max(1, Math.round(current * (1 + percent / 100))));
    });
  }

  async function saveManual() {
    if (!detail) return;
    if (!manualQuantity.trim()) {
      setError("수량을 입력해주세요.");
      return;
    }
    if (manualMode !== "correction" && quantityNumber(manualQuantity) <= 0) {
      setError("수량은 0보다 크게 입력해주세요.");
      return;
    }
    if (manualMode === "sell" && manualPosition && quantityNumber(manualQuantity) > quantityNumber(manualPosition.quantity)) {
      setError(`매도 수량은 현재 보유 ${quantity(manualPosition.quantity)}주를 넘을 수 없습니다.`);
      return;
    }
    if (manualMode !== "correction" && !manualPrice.trim()) {
      setError("가격을 입력해주세요.");
      return;
    }
    if (manualMode === "correction" && !manualPrice.trim()) {
      setError("평균단가를 입력해주세요.");
      return;
    }
    if (manualMode === "correction" && !manualNote.trim()) {
      setError("보유 정보 수정에는 수정 사유가 필요합니다.");
      return;
    }

    setManualBusy(true);
    setError(null);
    try {
      if (manualMode === "buy") {
        await recordManualBuy({
          stock_id: detail.stock_id,
          account_id: manualAccountId || null,
          quantity: manualQuantity,
          unit_price: manualPrice,
          effective_at: toIso(manualAt),
          analysis_revision_id: analysisRevisionIdForTrade(detail.current_analysis, manualAt),
          note: manualNote.trim() || null,
        });
      } else if (manualMode === "sell") {
        await recordManualSell(manualPositionId, {
          quantity: manualQuantity,
          unit_price: manualPrice,
          effective_at: toIso(manualAt),
          note: manualNote.trim() || null,
        });
      } else {
        await recordManualCorrection(manualPositionId, {
          quantity: manualQuantity,
          average_price: manualPrice,
          effective_at: toIso(manualAt),
          note: manualNote.trim(),
        });
      }
      setManualOpen(false);
      await Promise.all([reloadStocks(detail.stock_id), loadSelected(detail.stock_id)]);
      setLivePerformanceRefreshKey((value) => value + 1);
      window.requestAnimationFrame(() => {
        holdingOverviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      setMessage(
        manualMode === "buy"
          ? manualPosition
            ? `${manualQuantity}주를 추가했습니다. 보유 현황을 갱신했습니다.`
            : `${manualQuantity}주를 보유 종목으로 등록했습니다.`
          : manualMode === "sell"
            ? `${manualQuantity}주 매도를 기록했습니다. 보유 현황을 갱신했습니다.`
            : "StockScope에 저장된 보유 정보를 바로잡았습니다.",
      );
    } catch (manualError) {
      setError(readableError(manualError, "수동 기록을 저장하지 못했습니다."));
    } finally {
      setManualBusy(false);
    }
  }

  const [expiredTick,setExpiredTick] = useState<string>();
  useEffect(()=>{
    if (!selectedQuote) return;
    const tick=selectedQuote.received_at;
    const earliest=Math.min(Date.parse(tick),Date.parse(selectedQuote.provider_timestamp ?? tick));
    const timer=window.setTimeout(()=>setExpiredTick(tick),Math.max(0,earliest+15000-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[selectedQuote?.received_at,selectedQuote?.provider_timestamp]);
  const freshQuote = selectedQuote && selectedQuote.received_at!==expiredTick
    && selectedQuote.provider==="KIS" && selectedQuote.venue==="INTEGRATED"
    && (selectedQuote.environment==="real" || !detail?.positions.some(p=>p.account_kind==="BROKER" && p.broker_environment!=="virtual"))
    && [selectedQuote.received_at,selectedQuote.provider_timestamp ?? selectedQuote.received_at].every(stamp=>{
      const age=Date.now()-Date.parse(stamp);
      return age>=-2000 && age<15000;
    })
    && selectedQuoteState==="FRESH" && selectedQuote.ticker===detail?.ticker
    && selectedQuote.market===detail?.market && selectedMarketSession?.quote_polling_allowed
    && !marketSessionIsPaused(selectedMarketSession.phase) ? selectedQuote : null;
  function currentSnapshot(value:LiveHoldingPerformanceResponse|LiveHoldingManagementProximityResponse|null) {
    return Boolean(freshQuote && value?.available && value.state==="FRESH" && value.quote &&
      value.stock_id===detail?.stock_id && value.market===freshQuote.market && value.ticker===freshQuote.ticker &&
      Date.parse(value.quote.received_at)===Date.parse(freshQuote.received_at) &&
      Number(value.quote.price)===Number(freshQuote.current_price));
  }
  const currentProximity = currentSnapshot(liveManagementProximity) ? liveManagementProximity : null;
  const liveManagementByPosition = useMemo(
    () => new Map(
      (currentProximity?.positions ?? []).filter(item=>management?.positions.some(p=>
        p.position_id===item.position_id && p.active_plan && p.active_plan.plan_id===item.active_plan_id &&
        p.active_plan.version===item.plan_version)).map((item) => [item.position_id, item]),
    ),
    [currentProximity,management],
  );
  const liveManagementQuoteTime = quoteReceivedTime(liveManagementProximity?.quote?.received_at);

  const alertFocused=useRef(false);
  useEffect(()=>{
    if(!alertFocused.current && navigationTarget?.perspective && detail?.ticker===navigationTarget.ticker && detail.market===navigationTarget.market){
      alertFocused.current=true;
      window.requestAnimationFrame(()=>document.getElementById("holdings-selected-detail")?.scrollIntoView({block:"start"}));
    }
  },[navigationTarget,detail]);
  const selectedAnalysis = detail?.current_analysis ?? null;
  const usingLivePerformance = Boolean(
    currentSnapshot(livePerformance) && livePerformance?.performance &&
    livePerformance.performance.positions.length === detail?.positions.length &&
    detail.positions.every(p => livePerformance.performance?.positions.some(item =>
      item.position_id === p.position_id && item.quantity === p.quantity && item.average_price === p.average_price)),
  );
  const displayedPerformance = usingLivePerformance
    ? livePerformance?.performance ?? performance
    : performance;
  const liveQuoteTime = quoteReceivedTime(livePerformance?.quote?.received_at);
  const selectedMarketPaused = marketSessionIsPaused(selectedMarketSession?.phase);
  const selectedMarketPauseLabel = selectedMarketSession?.phase === "INTERMISSION"
    ? "시장 전환 구간"
    : "장 마감";

  const selectedAnalysisContract = selectedDataContract?.resources.analysis_result ?? null;
  const selectedLedgerContract = selectedDataContract?.resources.ledger ?? null;
  const selectedAnalysisContractMessage = analysisContractMessage(selectedDataContract);
  const selectedAnalysisVerifyAction = contractAction(
    selectedDataContract,
    "VERIFY_ANALYSIS_INPUT",
  );
  const workspaceDecisionData = workspaceContext
    ? {
        stock_id: workspaceContext.stock.stock_id,
        market: workspaceContext.stock.market,
        ticker: workspaceContext.stock.ticker,
        positions: workspaceContext.positions.map((item) => ({
          position_id: item.position.position_id,
          decision: item.decision,
        })),
      }
    : null;
  const workspaceRecoveryContexts = workspaceContext
    ? Object.fromEntries(
        workspaceContext.positions
          .filter((item) => item.recovery != null)
          .map((item) => [item.position.position_id, item.recovery!]),
      )
    : {};
  const workspaceWatchStatuses = workspaceContext
    ? Object.fromEntries(
        workspaceContext.positions.map((item) => [
          item.position.position_id,
          item.watch,
        ]),
      )
    : {};
  const detailPerspective: "watch" | "held" = stockFilter === "held"
    ? "held"
    : stockFilter === "watch"
      ? "watch"
      : detail?.is_held
        ? "held"
        : "watch";

  const account = detail?.positions.find(p=>p.position_id===accountChoice)
    ?? detail?.positions.find(p=>p.account_kind==="BROKER") ?? detail?.positions[0];
  const selectedPlan = management?.positions.find(p=>p.position_id===account?.position_id);
  const multi = (detail?.positions.length ?? 0)>1;
  const overlap = multi && detail?.positions.some(editable) && detail.positions.some(p=>p.account_kind==="BROKER");
  const existingAdd = stocks.find(s=>s.market===addSelectedStock?.market && s.ticker===addSelectedStock?.code);
  const heldView=detailPerspective==="held";
  const plan = selectedPlan?.active_plan;
  const planQuote = currentProximity?.positions.find(row=>row.position_id===account?.position_id
    && row.active_plan_id===plan?.plan_id && row.plan_version===plan?.version);
  const snapshot=overviewRows.find(row=>row.stock.stock_id===detail?.stock_id &&
    row.stock===stocks.find(s=>s.stock_id===detail?.stock_id) && account &&
    overviewActual(row.stock).some(p=>overviewPositionKey(p)===overviewPositionKey(account)));
  const closedSnapshot=snapshot?.closed && snapshot.received && !snapshot.previous && snapshot.liveValuation &&
    !freshQuote && !usingLivePerformance && (!selectedMarketSession || selectedMarketSession.phase==="CLOSED")?snapshot:null;
  // Share the latest validated price and valuation as a pair. Never carry an
  // action across accounts, plan versions, market transitions or expiry.
  const [expiredReceipt,setExpiredReceipt]=useState<number>();
  useEffect(()=>{
    const expiry=snapshot?.expires;
    if (!expiry) return;
    const timer=window.setTimeout(()=>setExpiredReceipt(expiry),Math.max(0,expiry-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[snapshot?.expires]);
  const shared=heldView && snapshot?.received && !snapshot.previous && snapshot.liveValuation &&
    snapshot.pnl!=null && snapshot.expires && snapshot.expires!==expiredReceipt && snapshot.expires>Date.now() &&
    selectedMarketSession?.quote_polling_allowed && !selectedMarketPaused && selectedMarketSession.phase!=="UNKNOWN" &&
    (!freshQuote || Date.parse(snapshot.received)>Date.parse(freshQuote.received_at) ||
      // A newer tick at the same price leaves the validated plan comparison
      // unchanged. Preserve the original receipt and its original expiry.
      (Number(snapshot.price)===Number(freshQuote.current_price) && (!planQuote || !usingLivePerformance))) ? snapshot : null;
  const receipt=shared ?? closedSnapshot;
  const matchedAction=receipt?.actions.find(a=>a.id===account?.position_id &&
    a.planId===plan?.plan_id && a.version===plan?.version);
  const baseAction = !heldView || !account ? null
    : !selectedPlan ? {priority:1,title:"계획 조회 필요",reason:"관리 계획에서 적용 상태를 확인하세요."}
    : !plan || plan.status!=="ACTIVE" || plan.position_id!==account.position_id
      ? {priority:1,title:"손절·목표 설정 필요",reason:"이 계좌에 적용할 관리 계획을 선택하세요."}
    : matchedAction ? matchedAction
    : (receipt || !planQuote || !freshQuote)
      ? {priority:1,title:receipt?"적용 계획 재확인":"현재가 확인 필요",reason:receipt?"적용 계획과 평가 시점이 달라요.":snapshot?.previous?snapshot.valuationNote:"시세 재평가를 눌러 주세요."}
    : holdingPlanAction(plan, freshQuote.current_price, workspaceDecisionData?.positions.some(row=>
        row.position_id===account.position_id && row.decision?.status==="CONFLICT" && row.decision.evidence.proposal_conflict!=="STOP_LOOSENING_BLOCKED" && !row.decision.stale) ?? false,{quantity:Number(account.quantity)});
  const currentPrice=receipt?.price ?? freshQuote?.current_price;
  const linked=snapshot?.actions.find(a=>a.id===account?.position_id && a.planId===plan?.plan_id &&
    a.version===plan?.version)?.flow;
  const targetLinked=heldView && linked && (shared || (planQuote && freshQuote && usingLivePerformance)) &&
    linked.phase===selectedMarketSession?.phase && plan?.status==="ACTIVE" && plan.position_id===account?.position_id &&
    linked.stop===Number(plan?.stop_price) && linked.first===Number(plan?.target1_price) &&
    linked.second===Number(plan?.target2_price) && !selectedDetailError &&
    !workspaceDecisionData?.positions.some(p=>p.position_id===account?.position_id &&
      p.decision?.status==="CONFLICT" && p.decision.evidence.proposal_conflict!=="STOP_LOOSENING_BLOCKED" && !p.decision.stale) ? linked : undefined;
  const eventSample=useMemo(()=>{
    if(!targetLinked || shared || !freshQuote)return targetLinked;
    const stamp=Date.parse(freshQuote.received_at);
    if(stamp<=targetLinked.stamp || freshQuote.environment!=="real")return targetLinked;
    // A same-price new receipt still advances the bar cursor. Its expiry is
    // derived from the new receipt and provider timestamp, not the old quote.
    const expires=Math.min(stamp,Date.parse(freshQuote.provider_timestamp??freshQuote.received_at))+15000;
    if(!Number.isFinite(expires)||expires<=Date.now())return targetLinked;
    return {...targetLinked,stamp,expires,price:Number(freshQuote.current_price)};
  },[targetLinked,shared,freshQuote]);
  const samples=useMemo(()=>overviewRows.flatMap(row=>row.actions.flatMap(a=>
    a.flow ? [a.flow.key===eventSample?.key?eventSample:a.flow]:[])),[overviewRows,eventSample]);
  const targetFlow=useTargetFlow(samples,priceEvents);
  const nextAction=baseAction?.priority===0?baseAction:targetFlow.inspect(eventSample) ?? baseAction;
  function reprice() {
    // The overview already polls. A concurrent second quote can replace
    // the selected receipt between the price and proximity requests.
    refreshSelectedQuote();
    setLivePerformanceRefreshKey(key=>key+1);
  }
  const page = !heldView && view==="positions" ? "summary" : view;
  const blocked = Boolean(loadingDetail || stockListError || selectedDetailError || syncingKis || refreshingAnalysis || retireBusy);
  function switchView(next:PortfolioTab) {
    setView(next);
    closeQuickEdit();
  }
  async function retirePosition() {
    if (!detail || !retiring || !editable(retiring) || blocked || retiring!==account || !selectedPlan ||
        detail.stock_id!==selectedStockIdRef.current) return;
    setRetireBusy(true);
    setError(null);
    try {
      await recordManualCorrection(retiring.position_id,{
        quantity:"0",average_price:retiring.average_price,effective_at:toIso(localDateTimeValue()),
        note:"수동 보유 기록 제거 · 수량 0주 정정",
        removal_snapshot:{quantity:retiring.quantity,average_price:retiring.average_price,
          active_plan_id:selectedPlan.active_plan?.plan_id??null}
      });
      setRetiring(null);
      setAccountChoice("");
      switchView("summary");
      if (!multi && detail.watch_enabled) setStockFilter("watch");
      await reloadStocks(detail.stock_id);
      if (selectedStockIdRef.current===detail.stock_id) await loadSelected(detail.stock_id);
      setMessage(detail.name+" · 선택한 기록을 0주로 정정했어요. 기존 내역은 보존됩니다.");
    } catch (err) {
      setError(readableError(err,"보유 기록을 정리하지 못했습니다."));
    } finally { setRetireBusy(false); }
  }

  async function verifySelectedAnalysisInput() {
    if (!detail) return;
    setVerifyingAnalysisInput(true);
    setError(null);
    setMessage(null);
    try {
      const result = await verifyHoldingAnalysisInput(detail.stock_id);
      await loadSelected(detail.stock_id);
      setMessage(
        result.proof.verification_result === "MATCH"
          ? "저장된 분석이 현재 입력과 같은 조건임을 확인했습니다."
          : "현재 입력이 저장된 분석 당시 조건과 다릅니다. 분석 갱신이 필요합니다.",
      );
    } catch (verifyError) {
      setError(readableError(verifyError, "저장 분석의 입력 조건을 검증하지 못했습니다."));
    } finally {
      setVerifyingAnalysisInput(false);
    }
  }

  function openSelectedStockAnalysis() {
    if (!detail || !onAnalyzeStock || detail.stock_id !== selectedStockIdRef.current
      || (detail.market !== "KOSPI" && detail.market !== "KOSDAQ")) return;
    const market = detail.market;
    onAnalyzeStock({
      code: detail.ticker,
      standard_code: detail.ticker,
      name: detail.name,
      full_name: detail.name,
      english_name: "",
      market,
      market_name: market,
      security_group: "주식",
      section: "",
      stock_type: "보통주",
      listed_date: "",
      listed_shares: null,
      analysis_as_of_date: detail.current_analysis?.market_date ?? null,
    }, holdingReviewReference(detail, management));
  }

  return (
    <div className="holdings-workspace portfolio" data-view={page}>
      <section className="holdings-page-head">
        <div className="reading-title"><h1>내 종목 관리</h1><ReadingSwitch/></div>
        <div className="portfolio-add">
          <TradeBook/>
          <ExitReviews/>
          <button className="holdings-secondary" onClick={()=>beginAdd("watch")}><TabIcon name="watch"/> 관심 추가</button>
          <button className="holdings-primary" onClick={()=>beginAdd("held")}><TabIcon name="holdings"/> 보유 추가</button>
          <button className="holdings-secondary" onClick={syncKis} disabled={syncingKis || retireBusy}>
            {syncingKis ? "동기화 중" : "잔고 동기화"}</button>
        </div>
      </section>

          <div className="holdings-filter-row">
            <div className="holdings-tabs" role="group" aria-label="종목 구분">
              <button aria-pressed={stockFilter === "all"} className={stockFilter === "all" ? "active" : ""} onClick={() => setStockFilter("all")}>
                <TabIcon name="summary"/>전체 {stockListLoaded ? stocks.length : "—"}
              </button>
              <button aria-pressed={stockFilter === "watch"} className={stockFilter === "watch" ? "active" : ""} onClick={() => setStockFilter("watch")}>
                <TabIcon name="watch"/>관심 {stockListLoaded ? summary.watched : "—"}
              </button>
              <button aria-pressed={stockFilter === "held"} className={stockFilter === "held" ? "active" : ""} onClick={() => setStockFilter("held")}>
                <TabIcon name="holdings"/>보유 {stockListLoaded ? summary.held : "—"}
              </button>
              {onTracking && <button type="button" onClick={onTracking}><TabIcon name="tracking"/>직접 추적 →</button>}
            </div>
            <input
              className="holdings-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="종목명 또는 종목코드 검색"
              aria-label="내 종목 검색"
            />
          </div>

      {missingTarget && !selectedStockId && <div role="alert" className="holdings-notice error">
        {navigationTarget?.name || navigationTarget?.ticker} · 목록에서 찾을 수 없습니다.
        <button onClick={() => {navigationTargetConsumedRef.current=true;setMissingTarget(false);}}>목록 보기</button>
      </div>}
      {stockListLoaded && stockListError && <p className="holdings-summary-stale" role="status">이전 목록 기준 요약 · 최신 조회 실패</p>}
      <details className="portfolio-overview" open={full}>
        <summary>분석 현황 · 분석 필요 {stockListLoaded?summary.pending:"—"}개</summary>
      <section className="holdings-summary" data-compact={!full} aria-label="내 종목 요약">
        {full && <>
        <div><span>관심 종목</span><strong>{stockListLoaded ? summary.watched : "—"}</strong></div>
        <div><span>보유 종목</span><strong>{stockListLoaded ? summary.held : "—"}</strong></div>
        </>}
        <div><span>분석 완료</span><strong>{stockListLoaded ? summary.analyzed : "—"}</strong></div>
        <div><span>분석 필요</span><strong>{stockListLoaded ? summary.pending : "—"}</strong></div>
        <div><span>최근 분석일</span><strong className="date">{compactDate(summary.latest)}</strong></div>
      </section>

      </details>
      {summary.held>0 && stockFilter !== "watch" && stockListLoaded && !stockListError && !loadingStocks && <HoldingsActionOverview
        stocks={stocks} refreshKey={overviewRefreshKey}
        onRows={setOverviewRows} inspect={targetFlow.inspect}
        onSelect={(stockId,position) => {
          if (stockId===selectedStockId) {
            setAccountChoice(position??"");
            switchView(position?"plan":"summary");
          } else planRequest.current=position?{stock:stockId,position}:null;
          setStockFilter("held"); setQuery(""); setSelectedStockId(stockId);
          window.requestAnimationFrame(() => document.getElementById("holdings-selected-detail")?.scrollIntoView({ block: "start" }));
        }}
      />}
      {(message || error) && <div className={`holdings-notice ${error ? "error" : ""}`} role="status">{error ?? message}</div>}
      <section className="holdings-main-grid">
        <div className="holdings-left-column">
        <div className="holdings-list-pane">
          <div className="holdings-section-head">
            <div>
              <h2>내 종목 목록</h2>
              <span>{stockListLoaded ? `${stocks.length}개 종목${stockListError ? " · 이전 조회" : ""}` : "목록 미확인"}</span>
            </div>
            {stockFilter==="watch" && stocks.some(s=>s.watch_enabled) && <button className="holdings-secondary" disabled={watchBatch} onClick={()=>void refreshAllWatch()}>{watchBatch?"분석 중…":"전체 관심 재분석"}</button>}
          </div>

          {stockListError && <div className="holdings-notice error" role="alert">
            <strong>{stockListLoaded ? "목록 재조회 실패 · 이전 조회 결과" : "내 종목 목록 조회 실패"}</strong>
            <p>{stockListError}</p>
            <button type="button" className="holdings-secondary" onClick={() => void reloadStocks()} disabled={loadingStocks}>목록 다시 조회</button>
          </div>}
          {loadingStocks && !stockListLoaded ? (
            <div className="holdings-empty" role="status">목록을 불러오는 중입니다.</div>
          ) : stockListError && !stockListLoaded ? (
            <div className="holdings-empty">등록된 종목 수를 확인할 수 없습니다.</div>
          ) : stocks.length === 0 ? (
            <div className="holdings-empty">
              <strong>아직 등록한 종목이 없습니다.</strong>
              <span>관심 있거나 보유한 종목을 추가해보세요.</span>
              <button className="holdings-primary" type="button" onClick={()=>beginAdd(stockFilter==="held"?"held":"watch")}>종목 추가</button>
            </div>
          ) : (
            <div className="holdings-stock-table-wrap" role="region" aria-label="내 종목 목록 표" tabIndex={0}>
              <table className={`holdings-stock-table perspective-${stockFilter}`}>
                <thead>
                  {stockFilter === "watch" ? (
                    <tr>
                      <th>종목</th>
                      <th>분석 기준가</th>
                      <th>최근 판단</th>
                      <th>마지막 분석</th>
                      <th>상태</th>
                    </tr>
                  ) : stockFilter === "held" ? (
                    <tr>
                      <th>종목</th>
                      <th>보유 수량</th>
                      <th>평균단가</th>
                      <th>분석 기준가</th>
                      <th>관리 상태</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>종목</th>
                      <th>상태</th>
                      <th>최근 판단</th>
                      <th>분석일</th>
                      <th>관리</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {visibleStocks.map((stock) => {
                    const positionSummary = stockPositionListSummary(stock);
                    return (
                      <tr
                        key={stock.stock_id}
                        className={selectedStockId === stock.stock_id ? "selected" : ""}
                        onClick={() => setSelectedStockId(stock.stock_id)}
                      >
                        <td>
                          <button type="button" className="holdings-select-stock" aria-pressed={selectedStockId === stock.stock_id} onClick={(event) => { event.stopPropagation(); setSelectedStockId(stock.stock_id); }}>
                            <strong>{stock.name}</strong>
                            <small>{stock.ticker} · {stockFilter==="all" ? (stock.is_held ? (stock.watch_enabled?"보유·관심":"보유") : "관심") : stock.market}</small>
                          </button>
                        </td>

                        {stockFilter === "watch" ? (
                          <>
                            <td className="holdings-price-cell">
                              <strong>{money(stock.current_analysis?.reference_price)}</strong>
                              <small>{compactDate(stock.current_analysis?.market_date)} 기준</small>
                            </td>
                            <td className="holdings-decision-cell">
                              <strong>{historyRecovery?.stockId === stock.stock_id ? "데이터 준비 필요" : stockDecisionText(stock,watchJudgment(stock),decisionFor(stock))}</strong>
                              {!stock.is_held && watchBasis(stock) && <small>{watchBasis(stock)}</small>}
                              {stock.is_held && stock.decision_context && isPlanEvent(stock.decision_context) && (
                                <small>{stock.decision_context.previous_plan.label}</small>
                              )}
                            </td>
                            <td>{compactDate(stock.current_analysis?.market_date)}</td>
                            <td className="holdings-state-cell">
                              <strong>{stock.is_held ? "관심 · 보유" : "관심"}</strong>
                              {stock.is_held ? (
                                <button
                                  type="button"
                                  className="holdings-list-action"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSelectedStockId(stock.stock_id);
                                    setStockFilter("held");
                                  }}
                                >
                                  보유 관리
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="holdings-list-action remove"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    requestListWatchChange(stock);
                                  }}
                                >
                                  관심 해제
                                </button>
                              )}
                            </td>
                          </>
                        ) : stockFilter === "held" ? (
                          <>
                            <td className="holdings-holding-cell"><strong>{positionSummary.quantity}</strong></td>
                            <td className="holdings-holding-cell"><strong>{positionSummary.average}</strong></td>
                            <td className="holdings-price-cell">
                              <strong>{money(stock.current_analysis?.reference_price)}</strong>
                              <small>{compactDate(stock.current_analysis?.market_date)} 기준</small>
                            </td>
                            <td className="holdings-state-cell">
                              <strong>{stock.current_analysis ? "보유 관리 확인" : "분석 필요"}</strong>
                              <small>평가손익·적용 기준은 선택 후 확인</small>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="holdings-state-cell"><strong>{stockStateLabel(stock)}</strong></td>
                            <td className="holdings-decision-cell">
                              <strong>{historyRecovery?.stockId === stock.stock_id ? "데이터 준비 필요" : stock.is_held
                                ? (detail?.stock_id===stock.stock_id && nextAction ? nextAction.title : "보유 관리")
                                : stockDecisionText(stock,watchJudgment(stock),decisionFor(stock))}</strong>
                              {!stock.is_held && watchBasis(stock) && <small>{watchBasis(stock)}</small>}
                              {stock.is_held && stock.decision_context && isPlanEvent(stock.decision_context) && (
                                <small>{stock.decision_context.previous_plan.label}</small>
                              )}
                            </td>
                            <td>{compactDate(stock.current_analysis?.market_date)}</td>
                            <td>
                              <button
                                type="button"
                                className={`holdings-list-action ${stock.watch_enabled && !stock.is_held ? "remove" : ""}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  requestListWatchChange(stock);
                                }}
                              >
                                {!stock.watch_enabled ? "관심 등록" : stock.is_held ? "관심 해제" : "제거"}
                              </button>
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visibleStocks.length === 0 && (
                <div className="holdings-empty compact holdings-perspective-empty">
                  <strong>
                    {stockFilter === "watch"
                      ? "관심 종목이 없습니다."
                      : stockFilter === "held"
                        ? "등록된 보유 종목이 없습니다."
                        : "조건에 맞는 종목이 없습니다."}
                  </strong>
                  <span>
                    {stockFilter === "watch"
                      ? "종목 후보 찾기에서 관심 종목을 추가하거나 직접 종목을 등록할 수 있습니다."
                      : stockFilter === "held"
                        ? "실제 보유 수량과 평균단가를 입력해 보유 관리를 시작할 수 있습니다."
                        : "검색어나 필터를 바꿔 다시 확인해주세요."}
                  </span>
                  {stockFilter !== "all" && (
                    <button className="holdings-secondary small" type="button" onClick={()=>beginAdd(stockFilter==="held"?"held":"watch")}>
                      종목 추가
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
          
        </div>

        <div className="holdings-detail-pane" id="holdings-selected-detail">
          {selectedStockId && selectedDetailError && (
            <div className="holdings-notice error" role="alert">
              <strong>{detail?.stock_id === selectedStockId ? "상세 재조회 실패 · 이전 조회 결과" : "선택 종목 상세 조회 실패"}</strong>
              <p>{selectedDetailError}</p>
              <button type="button" className="holdings-secondary" disabled={loadingDetail} onClick={() => void loadSelected(selectedStockId)}>상세 다시 조회</button>
            </div>
          )}
          {!selectedStockId ? (
            <div className="holdings-empty detail">왼쪽에서 종목을 선택해주세요.</div>
          ) : loadingDetail && !detail ? (
            <div className="holdings-empty detail">종목 정보를 불러오는 중입니다.</div>
          ) : detail && detail.stock_id === selectedStockId ? (
            <>
              <div className="holdings-detail-head">
                <div>
                  <div className="holdings-stock-title">
                    <h2>{detail.name}</h2>
                    <span>{detail.ticker} · {detail.market}</span>
                  </div>
                  <div className="holdings-type-line">
                    {detail.is_held && <span>보유 중</span>}
                    {detail.watch_enabled && <span>관심 종목</span>}
                  </div>
                </div>
                <div className="holdings-actions">
                  {onAlerts && (detail.is_held||detail.watch_enabled) && (
                    <button className="holdings-secondary pa-trigger" type="button" onClick={()=>onAlerts({
                      stock_id:detail.stock_id, name:detail.name, watch_enabled:detail.watch_enabled,
                      is_held:detail.is_held, mode:detailPerspective, reference:detail.current_analysis?.reference_price
                    })}><AlertBell/> 가격 알림</button>
                  )}
                  {onAnalyzeStock && (
                    <button className="holdings-text-button" type="button" onClick={openSelectedStockAnalysis}>
                      종목 분석 보기
                    </button>
                  )}
                  {!heldView && page!=="summary" && <button className="holdings-secondary" type="button" onClick={()=>switchView("summary")} disabled={blocked || preparingHistory}>판단 다시 하기 ›</button>}
                  {detailPerspective === "watch" ? (
                    <>
                      {detail.is_held ? (
                        <button className="holdings-secondary" type="button" onClick={() => setStockFilter("held")}>
                          보유 관리 보기
                        </button>
                      ) : (
                        <button className="holdings-secondary" type="button" onClick={openExistingHoldingRegistration}>
                          기존 보유 등록
                        </button>
                      )}
                      {detail.watch_enabled && (
                        <button className="holdings-text-button" type="button" onClick={() => requestListWatchChange(detail)}>
                          관심 해제
                        </button>
                      )}
                    </>
                  ) : (
                    <button className="holdings-secondary" type="button" aria-label={detail.watch_enabled?"관심 해제":"관심 등록"} disabled={watchBusy} onClick={()=>requestListWatchChange(detail)}>
                      {detail.watch_enabled?"관심 해제":"관심 추가"}</button>
                  )}
                </div>
              </div>

              <StockQuoteStrip
                quote={!heldView&&selectedMarketPaused?null:selectedQuote}
                hideRefresh={!heldView}
                state={selectedQuoteState}
                streamState={selectedQuoteStreamState}
                refreshing={selectedQuoteRefreshing}
                error={selectedQuoteError}
                marketSession={selectedMarketSession}
                marketSessionLoading={selectedMarketSessionLoading}
                refreshLabel="시세 재평가"
                savedClose={!heldView && selectedMarketPaused && detail.current_analysis?.reference_price && detail.current_analysis?.market_date ? {price:detail.current_analysis.reference_price,date:detail.current_analysis.market_date}:undefined}
                receipt={receipt?.received && receipt.price && (!freshQuote || Date.parse(receipt.received)>Date.parse(freshQuote.received_at))
                  ? {price:receipt.price,received:receipt.received,closed:receipt.closed}:undefined}
                onRefresh={reprice}
              />

              <div className="portfolio-nav" role="group" aria-label="종목 관리 메뉴">
                <button aria-pressed={page==="summary"} onClick={()=>switchView("summary")}><TabIcon name="summary"/>요약</button>
                <button aria-pressed={page==="plan"} onClick={()=>switchView("plan")}><TabIcon name="strategy"/>{heldView?"관리 계획":"진입 기준"}</button>
                {heldView && <button aria-pressed={page==="positions"} onClick={()=>switchView("positions")}><TabIcon name="portfolio"/>보유 수정</button>}
                <button aria-pressed={page==="chart"} onClick={()=>switchView("chart")}><TabIcon name="analysis"/>차트</button>
                <button aria-pressed={page==="history"} onClick={()=>switchView("history")}><TabIcon name="history"/>기록</button>
              </div>
              {heldView && account && page!=="chart" && page!=="history" && <div className="portfolio-accounts">
                {overlap && <strong role="status">수동·증권사 기록이 겹칠 수 있어요. 같은 보유분이면 수동 기록만 정리하세요.</strong>}
                <div className="portfolio-line">
                  <div className="portfolio-pick" role="group" aria-label="관리할 보유 기록">
                    {detail.positions.map(p=><button key={p.position_id} aria-pressed={p===account} onClick={()=>{
                      setAccountChoice(p.position_id); closeQuickEdit();
                    }}>{accountLabel(p)} · {quantity(p.quantity)}주 · {money(p.average_price)}</button>)}
                  </div>
                  {editable(account) && <button className="portfolio-remove" disabled={blocked || !selectedPlan || !account.average_price}
                    onClick={()=>{setError(null);setRetiring(account);}}>{account.account_kind==="MANUAL"?"수동 기록 제거":"모의 기록 제거"}</button>}
                  {overlap && !editable(account) && <button onClick={()=>setAccountChoice(detail.positions.find(editable)!.position_id)}>수동 기록 확인</button>}
                </div>
                {!selectedPlan && !loadingDetail && <small>계획 확인 후 정리 가능 · <button onClick={()=>void loadSelected(detail.stock_id)}>다시 조회</button></small>}
              </div>}
                {heldView && (page==="plan" || page==="summary") && <HoldingDecisionPanel key={account?.position_id}
                  compact={page==="summary"}
                  guidance={nextAction} price={currentPrice}
                  onPrepare={async position=>{
                    switchView("plan");
                    refreshSelectedQuote();
                    // A valid daily revision need not be regenerated on every current-price review.
                    // The backend rechecks the actual source, balance and fresh quote before applying.
                    let updated=workspaceContext?.current_state.analysis_current_use_allowed && selectedPlan
                      ? await loadSelected(detail.stock_id) : await refreshSelected();
                    if (!updated && selectedStockIdRef.current===detail.stock_id && selectedPlan)
                      updated=await loadSelected(detail.stock_id);
                    return !!updated && selectedStockIdRef.current===detail.stock_id &&
                      updated.stock.positions.some(p=>overviewPositionKey(p)===overviewPositionKey(position) && p.status==="OPEN");
                  }}
                  onPlanChanged={async ()=>{
                    if (account && selectedStockIdRef.current===detail.stock_id) {
                      refreshSelectedQuote();
                      await evaluateHoldingDecision(account.position_id);
                    }
                  }}
                  positions={account ? [account] : []}
                  data={workspaceDecisionData}
                  management={management}
                  status={workspaceContext?.source_status.decision}
                  loading={blocked || preparingHistory}
                  onContextChanged={async () => {
                    setOverviewRefreshKey(key => key + 1);
                    if (selectedStockIdRef.current===detail.stock_id) return loadSelected(detail.stock_id);
                  }}
                />}

              {page==="summary" && (!heldView || account) && <HoldingSnapshot stock={detail} entryDecision={decisionFor(detail)} nextAction={nextAction}
                position={heldView?account:undefined} managed={selectedPlan} performance={receipt?.liveValuation ?? (snapshot?.previous && !usingLivePerformance?null:displayedPerformance)}
                liveTime={receipt?.received ?? (usingLivePerformance?livePerformance?.quote?.received_at:undefined)}
                proximity={receipt && receipt.received!==freshQuote?.received_at ? null : currentProximity}
                watchBand={watchBands?.find(r=>r.stock_id===detail.stock_id)} price={currentPrice}
                watchQuote={!heldView&&selectedMarketSession?.market_active===true?freshQuote:null} watchClosed={selectedMarketPaused} watchRefreshKey={watchRefreshKey} onWatchJudgment={updateWatchJudgment}
                onWatchRefresh={async()=>{const updated=await refreshSelected();if(updated&&selectedStockIdRef.current===detail.stock_id){if(!selectedMarketPaused)reprice();return true;}return false;}}
                onPlan={()=>switchView("plan")} onBand={onAlerts?()=>onAlerts({stock_id:detail.stock_id,name:detail.name,
                  is_held:detail.is_held,watch_enabled:detail.watch_enabled,mode:detailPerspective,reference:selectedAnalysis?.reference_price}):undefined}/>}

              {eventSample && (page==="summary" || page==="plan") &&
                <TargetDetail sample={eventSample} flow={targetFlow}/>}
              {eventSample && page==="plan" && <AddScenario key={eventSample.key} sample={eventSample}/>}
              <details className="portfolio-context" hidden={page!=="plan"}>
                <summary>데이터와 감시 상태</summary>
              {detail.is_held && heldView && (
                <HoldingProtectionOverview
                  stock={detail}
                  context={workspaceContext}
                  loading={loadingDetail}
                />
              )}

              <div className="holdings-data-state" aria-live="polite">
                <div className="holdings-analysis-state">
                  <span>저장된 분석</span>
                  <strong className={selectedAnalysisContract ? `tone-${dataContractTone(selectedAnalysisContract.status)}` : ""}>
                    {selectedDataContractBusy && !selectedAnalysisContract
                      ? "확인 중"
                      : selectedAnalysisContract
                        ? dataContractStatusLabel(selectedAnalysisContract.status)
                        : "상태 미확인"}
                  </strong>
                  <small>{selectedAnalysisContractMessage ?? "선택 종목의 저장 분석 상태를 확인합니다."}</small>
                  {selectedAnalysisVerifyAction && (
                    <button
                      type="button"
                      className="holdings-text-button"
                      onClick={() => void verifySelectedAnalysisInput()}
                      disabled={verifyingAnalysisInput}
                    >
                      {verifyingAnalysisInput ? "입력 조건 검증 중..." : "현재 입력과 다시 검증"}
                    </button>
                  )}
                </div>
                <div className="holdings-analysis-state">
                  <span>보유 원장</span>
                  <strong className={selectedLedgerContract ? `tone-${dataContractTone(selectedLedgerContract.status)}` : ""}>
                    {selectedLedgerContract ? dataContractStatusLabel(selectedLedgerContract.status) : "상태 미확인"}
                  </strong>
                  <small>
                    {selectedLedgerContract?.status === "VALID"
                      ? `현재 보유 기록 ${selectedLedgerContract.open_position_count}개 · 원장 확인됨`
                      : selectedLedgerContract?.status === "ABSENT"
                        ? "현재 보유 중인 기록이 없습니다."
                        : "원장 상태를 현재 화면 값과 별도로 확인합니다."}
                  </small>
                </div>
              </div>

              </details>
              {historyRecovery?.stockId === detail.stock_id && (
                <div className={`holdings-history-recovery ${historyRecovery.exhausted ? "exhausted" : ""}`} role="status">
                  <div>
                    <strong>분석에 필요한 과거 가격 데이터가 부족합니다.</strong>
                    <p>
                      {historyRecovery.exhausted
                        ? "현재 준비 가능한 범위를 확인했지만 분석 기준에는 아직 부족합니다. 신규 상장 종목처럼 실제 거래 이력이 짧은 경우에는 더 많은 기간을 만들 수 없습니다."
                        : "이 종목에 필요한 과거 가격 데이터만 준비한 뒤 분석을 이어갈 수 있습니다."}
                    </p>
                    {historyRecovery.currentRows != null && historyRecovery.requiredRows != null && (
                      <small>확보 {historyRecovery.currentRows}거래일 · 필요 {historyRecovery.requiredRows}거래일</small>
                    )}
                  </div>
                  <div className="holdings-history-recovery-action">
                    {preparingHistory && historyProgress && (
                      <div className="holdings-history-progress" aria-live="polite">
                        <strong>{historyProgress.message}</strong>
                        {historyProgress.stock_required != null && (
                          <span>
                            종목 가격 {historyProgress.stock_current ?? 0}/{historyProgress.stock_required}거래일
                          </span>
                        )}
                        {historyProgress.index_required != null && (
                          <span>
                            시장지수 {historyProgress.index_current ?? 0}/{historyProgress.index_required}거래일
                          </span>
                        )}
                      </div>
                    )}
                    <button
                      className="holdings-primary small holdings-history-recovery-button"
                      type="button"
                      onClick={() => void prepareHistoryAndAnalyze()}
                      disabled={preparingHistory || refreshingAnalysis}
                    >
                      {preparingHistory
                        ? "준비 중..."
                        : historyRecovery.exhausted
                          ? "다시 확인"
                          : "데이터 준비 후 분석"}
                    </button>
                  </div>
                </div>
              )}

              {page==="plan" && detailPerspective === "watch" && (
                <section className="holdings-watch-overview" aria-label="관심 종목 현재 판단">
                  <div className="holdings-watch-overview-head">
                    <div>
                      <span>저장된 분석 당시 판단</span>
                      <strong>{selectedAnalysis ? stockDecisionText(detail,watchJudgment(detail),decisionFor(detail)) : "분석 필요"}</strong>
                      <p>{detail.decision_context?.entry.summary || detail.decision_context?.entry.decision_reason || "최신 분석에서 현재 조건을 확인하세요."}</p>
                    </div>
                    <div className="holdings-watch-date">
                      <span>분석 기준일</span>
                      <strong>{compactDate(selectedAnalysis?.market_date)}</strong>
                    </div>
                  </div>
                  <div className="holdings-watch-metrics">
                    <div><span>분석 기준가</span><strong>{money(selectedAnalysis?.reference_price)}</strong></div>
                    <div><span>전략</span><strong>{selectedAnalysis ? (strategyLabel[selectedAnalysis.strategy_key] ?? selectedAnalysis.strategy_key) : "분석 필요"}</strong></div>
                    <div><span>투자 기간 의도</span><strong>{selectedAnalysis ? horizonContextText(selectedAnalysis.horizon_context) : "-"}</strong></div>
                    
                  </div>
                  <p className="holdings-watch-basis-note">{selectedAnalysis ? "저장 분석 기준 · 현재 시세에서 진입 가능하다는 의미가 아닙니다." : "저장된 판단을 확인할 수 없습니다."}</p>
                  {detail.is_held && (
                    <div className="holdings-watch-held-bridge">
                      <span>이 종목은 현재 보유 중입니다. 관심 관점과 실제 보유 관리는 분리해서 확인합니다.</span>
                      <button type="button" className="holdings-text-button" onClick={() => setStockFilter("held")}>보유 관리 보기</button>
                    </div>
                  )}
                </section>
              )}

              {detailPerspective === "held" && (
                <div className="holdings-position-management" ref={holdingOverviewRef}>
                  <details className="portfolio-breakdown" hidden={page!=="summary"} open={full}>
                    <summary>보유 수량 · 손익 상세{multi?" · 계좌별":""}</summary>
                  <div className="holdings-position-quickbar" aria-label="보유 빠른 관리">
                    {detail.positions.length === 0 ? (
                      <>
                        <div className="holdings-position-quick-status">
                          <span>보유 상태</span>
                          <strong>미보유</strong>
                        </div>
                        <small className="holdings-quickbar-note">신규 종목은 ‘종목 추가’에서 관심/보유를 처음부터 선택할 수 있습니다.</small>
                      </>
                    ) : detail.positions.length === 1 && singlePosition ? (
                      <>
                        {singleEditablePosition ? (
                          <>
                            <button
                              type="button"
                              className={`holdings-direct-value ${quickEditField === "quantity" && quickEditPositionId === singleEditablePosition.position_id ? "active-edit" : ""}`}
                              aria-pressed={quickEditField === "quantity" && quickEditPositionId === singleEditablePosition.position_id}
                              onClick={() => openQuickEdit("quantity", singleEditablePosition)}
                            >
                              <span>보유 수량</span>
                              <strong>{quantity(singleEditablePosition.quantity)}주</strong>
                              <small>숫자를 눌러 바로 수정</small>
                            </button>
                            <button
                              type="button"
                              className={`holdings-direct-value ${quickEditField === "average_price" && quickEditPositionId === singleEditablePosition.position_id ? "active-edit" : ""}`}
                              aria-pressed={quickEditField === "average_price" && quickEditPositionId === singleEditablePosition.position_id}
                              onClick={() => openQuickEdit("average_price", singleEditablePosition)}
                            >
                              <span>평균단가</span>
                              <strong>{money(singleEditablePosition.average_price)}</strong>
                              <small>숫자를 눌러 바로 수정</small>
                            </button>
                          </>
                        ) : (
                          <>
                            <div className="holdings-direct-value readonly">
                              <span>보유 수량</span>
                              <strong>{quantity(singlePosition.quantity)}주</strong>
                            </div>
                            <div className="holdings-direct-value readonly">
                              <span>평균단가</span>
                              <strong>{money(singlePosition.average_price)}</strong>
                            </div>
                            <small className="holdings-quickbar-note">증권사 연동 보유는 잔고 동기화로 갱신됩니다.</small>
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="holdings-position-quick-status">
                          <span>기록 수량 합</span>
                          <strong>{quantity(String(totalHeldQuantity))}주</strong>
                          <small>실제 잔고 합계 미검증</small>
                        </div>
                        <div className="holdings-position-quick-status">
                          <span>보유 기록</span>
                          <strong>{detail.positions.length}개</strong>
                        </div>
                        <button
                          type="button"
                          className="holdings-text-button holdings-nowrap-action"
                          onClick={()=>switchView("positions")}
                        >
                          계좌별 보유 보기
                        </button>
                      </>
                    )}
                  </div>
  
                  {detail.positions.length > 0 && (!displayedPerformance || displayedPerformance.positions.length === 0) && (
                    <section className="holdings-pnl-unavailable" aria-label="보유 손익" role="status">
                      <strong>{loadingDetail ? "보유 손익 확인 중" : "보유 손익 미확인"}</strong>
                      <small>평가 자료가 확인되지 않았습니다. 0원 또는 실제 손익으로 대체하지 않습니다.</small>
                    </section>
                  )}
                  {displayedPerformance && displayedPerformance.positions.length > 0 && (
                    <div className="holdings-pnl-block" aria-label="보유 손익">
                      <div className="holdings-pnl-head">
                        <div>
                          <strong>보유 손익</strong>
                          <span>비용 제외 · {performanceStatusText(displayedPerformance.calculation_status)}</span>
                        </div>
                        <span className={usingLivePerformance && livePerformance?.state === "STALE" ? "holdings-pnl-live-basis stale" : "holdings-pnl-live-basis"}>
                          {usingLivePerformance && livePerformance?.quote
                            ? selectedMarketPaused
                              ? `마지막 KIS 시세 · ${liveQuoteTime ?? "-"} 수신 · ${selectedMarketPauseLabel}`
                              : livePerformance.state === "STALE"
                                ? `마지막 KIS 시세 · ${liveQuoteTime ?? "-"} 수신 · 갱신 지연`
                                : `KIS 현재가 · ${liveQuoteTime ?? "-"} 수신 · 스냅샷`
                            : displayedPerformance.valuation.available && displayedPerformance.valuation.market_date
                              ? `${compactDate(displayedPerformance.valuation.market_date)} 확정 종가 기준`
                              : "최신 확정 가격 없음"}
                        </span>
                      </div>
  
                      {displayedPerformance.positions.length === 1 ? (() => {
                        const pnl = displayedPerformance.positions[0];
                        return (
                          <>
                            <div className="holdings-pnl-metrics">
                              <div><span>잔여 원가</span><strong>{money(pnl.cost_basis)}</strong></div>
                              <div><span>평가 금액</span><strong>{money(pnl.market_value)}</strong></div>
                              <div className="holdings-pnl-focus">
                                <span>평가 손익</span>
                                <strong className={pnlSignClass(pnl.unrealized_pnl)}>
                                  {signedMoney(pnl.unrealized_pnl)}
                                  {pnl.unrealized_return_pct != null && <small>{signedPercent(pnl.unrealized_return_pct)}</small>}
                                </strong>
                              </div>
                              <div>
                                <span>확인된 실현손익</span>
                                <strong className={pnlSignClass(pnl.confirmed_realized_pnl)}>
                                  {pnl.confirmed_realized_pnl == null ? "미확인" : signedMoney(pnl.confirmed_realized_pnl)}
                                </strong>
                              </div>
                              <div>
                                <span>기록 기준 손익</span>
                                <strong className={pnlSignClass(pnl.tracked_pnl)}>
                                  {pnl.tracked_pnl == null ? "-" : signedMoney(pnl.tracked_pnl)}
                                </strong>
                              </div>
                            </div>
                            <div className="holdings-pnl-note">
                              <span>{pnl.calculation_message}</span>
                              {displayedPerformance.valuation.available && displayedPerformance.valuation.price && (
                                <span>
                                  평가가격 {money(displayedPerformance.valuation.price)}
                                  {usingLivePerformance ? " · KIS Snapshot" : ""}
                                </span>
                              )}
                              {usingLivePerformance && performance?.valuation.available && performance.valuation.price && (
                                <span className="holdings-pnl-baseline">
                                  확정 종가 {money(performance.valuation.price)}
                                  {performance.valuation.market_date ? ` · ${compactDate(performance.valuation.market_date)}` : ""}
                                </span>
                              )}
                            </div>
                          </>
                        );
                      })() : (
                        <div className="holdings-pnl-position-table-wrap" role="region" aria-label="계좌별 평가손익" tabIndex={0}>
                          <table className="holdings-pnl-position-table" role="table">
                            <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">계좌</th><th scope="col" role="columnheader">수량</th><th scope="col" role="columnheader">평가손익</th><th scope="col" role="columnheader">실현손익</th><th scope="col" role="columnheader">범위</th></tr></thead>
                            <tbody role="rowgroup">
                              {displayedPerformance.positions.map((pnl) => (
                                <tr key={pnl.position_id} role="row">
                                  <td role="cell" data-label="계좌">{pnl.account_name || pnl.provider}</td>
                                  <td role="cell" data-label="수량">{quantity(pnl.quantity)}주</td>
                                  <td role="cell" data-label="평가손익" className={pnlSignClass(pnl.unrealized_pnl)}>{signedMoney(pnl.unrealized_pnl)}</td>
                                  <td role="cell" data-label="실현손익" className={pnlSignClass(pnl.confirmed_realized_pnl)}>
                                    {pnl.confirmed_realized_pnl == null ? "미확인" : signedMoney(pnl.confirmed_realized_pnl)}
                                  </td>
                                  <td role="cell" data-label="범위">{performanceStatusText(pnl.calculation_status)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {displayedPerformance.aggregate.potential_overlap && (
                            <div className="holdings-pnl-warning">
                              수동 보유와 증권사 보유가 함께 있어 종목 합계를 실제 자산 합계로 단정하지 않습니다.
                            </div>
                          )}
                        </div>
                      )}
  
                      {!displayedPerformance.valuation.available && (
                        <div className="holdings-pnl-warning">
                          평가손익을 0원으로 대체하지 않았습니다. {displayedPerformance.valuation.message || "최신 확정 가격이 필요합니다."}
                        </div>
                      )}
                      {livePerformanceError && selectedQuote && (
                        <div className="holdings-pnl-warning">
                          현재 시세 평가는 갱신하지 못했습니다. 확정 종가 기준 손익을 유지합니다.
                        </div>
                      )}
                    </div>
                  )}


                  </details>
                {page==="history" && workspaceContext && (
                  <details
                    key={detail.stock_id + "-context"}
                    className="holdings-secondary-details"
                    open={full || !detail.is_held || workspaceContext.current_state.review_conditions.some(
                      code => code === "ACTIVE_PLAN_STOP_BREACHED" || code === "WATCH_GAP_PRESENT"
                    )}
                  >
                    <summary>분석·원장 근거와 추가 확인 항목 보기</summary>
                    <section className="holdings-context-overview" aria-label="현재 보유 상태">
                    <div>
                      <span>현재 상태</span>
                      <strong>{workspaceContext.current_state.held ? "보유 중" : "관심 종목"}</strong>
                    </div>
                    <div>
                      <span>분석 근거</span>
                      <strong>
                        {workspaceContext.current_state.analysis_current_use_allowed
                          ? "현재 사용 가능"
                          : "재확인 필요"}
                      </strong>
                    </div>
                    <div className="holdings-context-overview-wide">
                      <span>확인할 내용</span>
                      <strong>
                        {workspaceContext.current_state.review_conditions.length > 0
                          ? workspaceContext.current_state.review_conditions
                            .map((code) => ({
                              ANALYSIS_REFRESH_REQUIRED: "분석 갱신 필요",
                              DECISION_NOT_CREATED: "보유 판단 생성 필요",
                              DECISION_REVIEW_REQUIRED: "보유 판단 재검토",
                              ACTIVE_PLAN_NOT_APPLIED: "관리 계획 미적용",
                              ACTIVE_PLAN_STOP_BREACHED: "손절 기준 확인",
                              ACTIVE_PLAN_TARGET_REACHED: "목표 구간 확인",
                              RECOVERY_REVIEW_OPEN: "Recovery 검토 진행 중",
                              WATCH_PREPARATION_REQUIRED: "Watch 준비 필요",
                              WATCH_GAP_PRESENT: "실시간 감시 공백",
                            } as Record<string, string>)[code] ?? code)
                            .join(" · ")
                          : "즉시 확인할 조건 없음"}
                      </strong>
                    </div>
                    </section>
                  </details>
                )}

                {page==="history" && <details
                  key={detail.stock_id + "-recovery"}
                  className="holdings-secondary-details"
                  open={Boolean(
                    workspaceContext?.positions.some(row => row.recovery?.open_review != null)
                    || (workspaceContext?.source_status.recovery?.status != null
                      && workspaceContext.source_status.recovery.status !== "AVAILABLE")
                  )}
                >
                  <summary>손실·투자 이유 재검토 (필요하면 펼쳐보기)</summary>
                  <HoldingRecoveryPanel
                    positions={detail.positions}
                  contexts={workspaceRecoveryContexts}
                  status={workspaceContext?.source_status.recovery}
                  loading={loadingDetail}
                    onContextChanged={async () => {
                      setOverviewRefreshKey(key => key + 1);
                      await loadSelected(detail.stock_id);
                    }}
                  />
                </details>}

                {page==="plan" && <details className="portfolio-context">
                  <summary>실시간 감시 상세</summary>
                <HoldingWatchStatus
                  positions={detail.positions}
                  statuses={workspaceWatchStatuses}
                  status={workspaceContext?.source_status.watch}
                  loading={loadingDetail}
                />

                </details>}
                <div hidden={page!=="plan"} className="portfolio-plan">
                {detail.positions.length > 0 && (!management || management.positions.length === 0) && (
                  <section className="holdings-management-unavailable" aria-label="보유분 관리 기준" role="status">
                    <strong>{loadingDetail ? "적용 계획 확인 중" : "적용 계획 미확인"}</strong>
                    <small>관리 자료가 확인되지 않았습니다. 계획 미적용으로 단정하지 않습니다.</small>
                  </section>
                )}
                {management && management.positions.length > 0 && (
                  <div id="holdings-management-block" className="holdings-management-block" aria-label="보유분 관리 기준">
                    <div className="holdings-management-head">
                      <div>
                        <strong>보유분 관리 기준</strong>
                        <span>
                          현재 보유분에 실제 적용 중인 손절·목표 가격
                          {management.valuation.market_date ? ` · ${compactDate(management.valuation.market_date)} 확정 종가 기준` : " · 현재 가격 데이터 확인 필요"}
                        </span>
                        {currentProximity && liveManagementProximity?.quote && (
                          <span className={liveManagementProximity.state === "STALE" ? "holdings-management-live-basis stale" : "holdings-management-live-basis"}>
                            {selectedMarketPaused
                              ? `현재가 거리 · 마지막 KIS 시세 ${liveManagementQuoteTime ?? "-"} · ${selectedMarketPauseLabel}`
                              : liveManagementProximity.state === "STALE"
                                ? `현재가 거리 · 마지막 KIS 시세 ${liveManagementQuoteTime ?? "-"} · 갱신 지연`
                                : `현재가 거리 · KIS ${liveManagementQuoteTime ?? "-"} 수신`}
                          </span>
                        )}
                      </div>
                    </div>
                    {management.positions.filter(item=>item.position_id===account?.position_id).map((item) => (
                      <div className="holdings-management-position" key={item.position_id}>
                        <div className="holdings-management-status">
                          <div><span>{item.account_name || item.provider || "보유 기록"}</span><strong>{managementStateText(item.management_state)}</strong></div>
                          {management.valuation.price && <span>기준 가격 {money(management.valuation.price)}</span>}
                        </div>
                        {item.active_plan ? (
                          <div className="holdings-management-plan-grid">
                            <div><span>적용 기준일</span><strong>{compactDate(item.active_plan.applied_at)}</strong></div>
                            <div>
                              <span>손절</span>
                              <strong>{money(item.active_plan.stop_price)}</strong>
                              {liveManagementByPosition.get(item.position_id)?.distances.stop.pct != null && (
                                <small className="holdings-management-live-distance">
                                  현재가 대비 {signedPercent(liveManagementByPosition.get(item.position_id)?.distances.stop.pct)}
                                </small>
                              )}
                            </div>
                            <div>
                              <span>1차 목표</span>
                              <strong>{money(item.active_plan.target1_price)}</strong>
                              {liveManagementByPosition.get(item.position_id)?.distances.target1.pct != null && (
                                <small className="holdings-management-live-distance">
                                  현재가 대비 {signedPercent(liveManagementByPosition.get(item.position_id)?.distances.target1.pct)}
                                </small>
                              )}
                            </div>
                            <div>
                              <span>2차 목표</span>
                              <strong>{money(item.active_plan.target2_price)}</strong>
                              {liveManagementByPosition.get(item.position_id)?.distances.target2.pct != null && (
                                <small className="holdings-management-live-distance">
                                  현재가 대비 {signedPercent(liveManagementByPosition.get(item.position_id)?.distances.target2.pct)}
                                </small>
                              )}
                            </div>
                          </div>
                        ) : <div className="holdings-management-empty">현재 적용 중인 보유분 관리 기준이 없습니다. 최신 분석에 적용 가능한 제안이 있다면 아래에서 확인 후 직접 적용할 수 있습니다.</div>}
                        {item.active_plan && <small className="holdings-management-version">
                          기술 정보 · 내부 기준 v{item.active_plan.version} · {horizonContextText(item.active_plan.horizon_context)}
                        </small>}
                        {liveManagementError && item.active_plan && (
                          <small className="holdings-management-live-error">현재가 거리를 갱신하지 못했습니다. 확정 종가 기준 관리 상태는 유지됩니다.</small>
                        )}
                        <div className="holdings-management-proposal">
                          <div>
                            <span className="holdings-management-proposal-kicker">최신 분석 제안</span>
                            <span>{proposalStateText(item.proposal.state)}</span>
                            {item.proposal.analysis_revision_id && <strong>손절 {money(item.proposal.stop_price)} · 1차 {money(item.proposal.target1_price)} · 2차 {money(item.proposal.target2_price)}</strong>}
                            {item.proposal.reason && <small>{item.proposal.reason}</small>}
                          </div>
                          {item.proposal.analysis_revision_id && item.proposal.state !== "SAME_AS_ACTIVE" && item.proposal.can_apply && (
                            <span className="holdings-management-cannot-apply">위의 관리 계획 선택에서 가격을 비교한 뒤 적용하세요.</span>
                          )}
                          {item.proposal.analysis_revision_id && item.proposal.state !== "SAME_AS_ACTIVE" && !item.proposal.can_apply && (
                            <span className="holdings-management-cannot-apply">현재 적용할 수 없는 제안입니다.</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                </div>
                <div hidden={page!=="positions"} className="portfolio-edit">
                {account && <div className="holdings-position-actions-primary" aria-label="보유 작업">
                  <span>{accountLabel(account)}</span>
                  {editable(account) ? (
                    <div>
                      <button type="button" className="holdings-action-button correction" disabled={blocked} onClick={() => void openManual("correction", account)}>보유 정보 수정</button>
                      <button type="button" className="holdings-action-button buy" disabled={blocked} onClick={() => void openManual("buy", account)}>+ 추가 매수 기록</button>
                      <button type="button" className="holdings-action-button sell" disabled={blocked} onClick={() => void openManual("sell", account)}>매도 기록</button>
                    </div>
                  ) : (
                    <div>
                      <button type="button" onClick={() => void syncKis()} disabled={blocked}>
                        {syncingKis ? "동기화 중" : "잔고 동기화"}
                      </button>
                      <small>연동 수량과 평단은 증권사 잔고에서 갱신합니다.</small>
                    </div>
                  )}
                </div>}

                {quickEditField && quickEditPositionId && singleEditablePosition?.position_id === quickEditPositionId && (
                  <div
                    ref={quickEditPanelRef}
                    className="holdings-inline-position-editor"
                    tabIndex={-1}
                    aria-label={quickEditField === "quantity" ? "보유 수량 바로 수정" : "평균단가 바로 수정"}
                  >
                    <div className="holdings-inline-editor-head">
                      <strong>{quickEditField === "quantity" ? "보유 수량 바로 수정" : "평균단가 바로 수정"}</strong>
                      <button type="button" className="holdings-inline-close" onClick={closeQuickEdit} disabled={quickEditBusy}>닫기</button>
                    </div>

                    {quickEditField === "quantity" ? (
                      <>
                        <div className="holdings-adjust-buttons" aria-label="보유 수량 빠른 조정">
                          {[-10, -5, -1, 1, 5, 10].map((delta) => (
                            <button
                              key={delta}
                              type="button"
                              onPointerDown={() => startHoldRepeat(() => adjustQuickQuantity(delta))}
                              onPointerUp={() => stopHoldRepeat(false)}
                              onPointerLeave={() => stopHoldRepeat(true)}
                              onPointerCancel={() => stopHoldRepeat(true)}
                              onClick={() => runClickUnlessHeld(() => adjustQuickQuantity(delta))}
                              onContextMenu={(event) => event.preventDefault()}
                              disabled={delta < 0 && quantityNumber(quickEditValue) <= 0}
                            >
                              {delta > 0 ? `+${delta}` : delta}
                            </button>
                          ))}
                        </div>
                        <div className="holdings-editable-number inline">
                          <input
                            ref={quickEditInputRef}
                            value={quickEditValue}
                            onChange={(event) => { setQuickEditValue(event.target.value); setQuickZeroConfirm(false); }}
                            inputMode="decimal"
                            aria-label="변경할 보유 수량"
                          />
                          <span>주</span>
                        </div>
                        <small className="holdings-hold-hint">버튼은 짧게 누르면 1회, 약 0.35초 이상 누르면 연속으로 증감합니다.</small>
                      </>
                    ) : (
                      <>
                        <div className="holdings-adjust-buttons price" aria-label="평균단가 빠른 조정">
                          {[-5, -1].map((percent) => (
                            <button
                              key={percent}
                              type="button"
                              onPointerDown={() => startHoldRepeat(() => adjustQuickPrice(percent))}
                              onPointerUp={() => stopHoldRepeat(false)}
                              onPointerLeave={() => stopHoldRepeat(true)}
                              onPointerCancel={() => stopHoldRepeat(true)}
                              onClick={() => runClickUnlessHeld(() => adjustQuickPrice(percent))}
                              onContextMenu={(event) => event.preventDefault()}
                            >
                              {percent}%
                            </button>
                          ))}
                          <button type="button" onClick={() => setQuickEditValue(quickEditBaseValue)}>현재값</button>
                          {[1, 5].map((percent) => (
                            <button
                              key={percent}
                              type="button"
                              onPointerDown={() => startHoldRepeat(() => adjustQuickPrice(percent))}
                              onPointerUp={() => stopHoldRepeat(false)}
                              onPointerLeave={() => stopHoldRepeat(true)}
                              onPointerCancel={() => stopHoldRepeat(true)}
                              onClick={() => runClickUnlessHeld(() => adjustQuickPrice(percent))}
                              onContextMenu={(event) => event.preventDefault()}
                            >
                              +{percent}%
                            </button>
                          ))}
                        </div>
                        <div className="holdings-editable-number inline">
                          <input ref={quickEditInputRef} value={quickEditValue} onChange={(event) => setQuickEditValue(event.target.value)} inputMode="decimal" aria-label="변경할 평균단가" />
                          <span>원</span>
                        </div>
                        <small className="holdings-hold-hint">평균단가 +/- 버튼도 약 0.35초 이상 누르면 현재 표시값 기준으로 계속 증감합니다.</small>
                      </>
                    )}

                    <small className="holdings-editor-meaning">
                      실제 매수·매도 기록이 아니라 StockScope의 현재 보유 정보를 바로잡습니다.
                    </small>

                    {quickZeroConfirm ? (
                      <div className="holdings-zero-confirm">
                        <span>0주로 변경하면 현재 수동 보유 기록이 종료됩니다.</span>
                        <div>
                          <button type="button" className="holdings-secondary small" onClick={() => setQuickZeroConfirm(false)}>계속 수정</button>
                          <button type="button" className="holdings-remove-confirm" onClick={() => void saveQuickEdit(true)} disabled={quickEditBusy}>0주로 변경</button>
                        </div>
                      </div>
                    ) : (
                      <div className="holdings-inline-editor-actions">
                        <button type="button" className="holdings-secondary small" onClick={closeQuickEdit} disabled={quickEditBusy}>취소</button>
                        <button type="button" className="holdings-primary small holdings-nowrap-action" onClick={() => void saveQuickEdit()} disabled={quickEditBusy}>
                          {quickEditBusy ? "적용 중" : "적용"}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                </div>
                </div>
  
                )}

              {page==="chart" && <HoldingsPriceChart
                stockId={detail.stock_id}
                market={detail.market === "KOSDAQ" ? "KOSDAQ" : "KOSPI"}
                ticker={detail.ticker}
                analysis={selectedAnalysis}
                refreshKey={chartRefreshKey}
                decisionContext={detail.decision_context}
              />}

              <details
                hidden={page!==(heldView?"summary":"plan")}
                className={`holdings-analysis-disclosure perspective-${detailPerspective}`}
                open={detailPerspective === "watch" ? true : undefined}
              >
                {detailPerspective === "held" && (
                  <summary>
                    <span>추가 매수·신규 진입 관점 보기</span>
                    <small>기존 보유분 관리와 분리된 보조 분석</small>
                  </summary>
                )}
                <div className="holdings-analysis-disclosure-body">
              <div className="holdings-analysis-grid">
                <section className="holdings-analysis-block">
                  <div className="holdings-block-title">
                    <h3>{detailPerspective === "held" ? "추가 매수·신규 진입 관점" : "현재 판단 상세"}</h3>
                  </div>
                  {selectedAnalysis ? (
                    <>
                      {detailPerspective === "held" && (
                        <div className="holdings-entry-guardrail">
                          현재 시점에 새 물량을 추가한다고 가정한 분석입니다. 기존 보유분의 매도 판단이나 적용 중인 관리 기준을 변경하지 않습니다.
                        </div>
                      )}
                      <dl className="holdings-key-values">
                        <div>
                          <dt>진입 상태</dt>
                          <dd>
                            {detail.decision_context?.entry.label
                              ?? actionLabel[selectedAnalysis.action_state]
                              ?? selectedAnalysis.action_state}
                          </dd>
                        </div>
                        <div><dt>현재 전략</dt><dd>{strategyLabel[selectedAnalysis.strategy_key] ?? selectedAnalysis.strategy_key}</dd></div>
                        <div><dt>전략 변화</dt><dd>{strategyChangeText(detail.decision_context)}</dd></div>
                        <div>
                          <dt>가격 계획</dt>
                          <dd className={`holdings-plan-text ${planStateClass(detail.decision_context)}`}>
                            {detail.decision_context?.previous_plan.label ?? "가격 계획 확인 필요"}
                          </dd>
                        </div>
                        {detail.is_held && (
                          <div><dt>보유 관리</dt><dd>{holdingManagementText(detail.decision_context)}</dd></div>
                        )}
                        <div><dt>위험 계산</dt><dd>{riskLabel[selectedAnalysis.risk_state] ?? selectedAnalysis.risk_state}</dd></div>
                        <div><dt>분석 기준일</dt><dd>{compactDate(selectedAnalysis.market_date)}</dd></div>
                      </dl>

                      <div className="holdings-decision-explain">
                        <p>{entryGuidanceText(detail.decision_context)}</p>
                        {planGuidanceText(detail.decision_context, selectedAnalysis.market_date) && (
                          <p className="holdings-plan-guidance">
                            {planGuidanceText(detail.decision_context, selectedAnalysis.market_date)}
                          </p>
                        )}

                        <div className="holdings-decision-actions">
                          {(detail.decision_context?.entry.missing_details.length ?? 0) > 0 && (
                            <button
                              type="button"
                              className="holdings-inline-toggle"
                              onClick={() => setShowMissingConditions((value) => !value)}
                            >
                              {showMissingConditions
                                ? "부족한 조건 닫기"
                                : `부족한 조건 ${detail.decision_context?.entry.missing_details.length ?? 0}개 보기`}
                            </button>
                          )}
                          {previousPlanActionLabel(detail.decision_context) && (
                            <button
                              type="button"
                              className="holdings-inline-toggle"
                              onClick={() => setShowPreviousPlan((value) => !value)}
                            >
                              {showPreviousPlan
                                ? "이전 분석 비교 닫기"
                                : previousPlanActionLabel(detail.decision_context)}
                            </button>
                          )}
                        </div>

                        {showMissingConditions && detail.decision_context && (
                          <div className="holdings-decision-expand">
                            <strong>부족한 조건</strong>
                            {detail.decision_context.entry.missing_details.map((condition, index) => (
                              <div className="holdings-condition-row" key={`${condition.raw ?? condition.label}-${index}`}>
                                <strong>{condition.label}</strong>
                                {(condition.current_value || condition.required_value) && (
                                  <span>
                                    {condition.current_value ? `현재 ${condition.current_value}` : ""}
                                    {condition.current_value && condition.required_value ? " · " : ""}
                                    {condition.required_value ? `필요 ${condition.required_value}` : ""}
                                  </span>
                                )}
                                {condition.detail && <small>{condition.detail}</small>}
                              </div>
                            ))}
                          </div>
                        )}

                        {showPreviousPlan && detail.decision_context?.previous_plan.previous_market_date && (
                          <div className="holdings-decision-expand">
                            <strong>
                              이전 분석 · {compactDate(detail.decision_context.previous_plan.previous_market_date)}
                            </strong>
                            <dl className="holdings-previous-plan">
                              <div><dt>기준가</dt><dd>{money(detail.decision_context.previous_plan.previous_reference_price)}</dd></div>
                              <div><dt>손절 기준</dt><dd>{money(detail.decision_context.previous_plan.previous_stop_price)}</dd></div>
                              <div><dt>1차 목표</dt><dd>{money(detail.decision_context.previous_plan.previous_target1_price)}</dd></div>
                              <div><dt>2차 목표</dt><dd>{money(detail.decision_context.previous_plan.previous_target2_price)}</dd></div>
                              <div><dt>현재 확정 종가</dt><dd>{money(detail.decision_context.previous_plan.current_close)}</dd></div>
                            </dl>
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="holdings-inline-empty">
                      <span>아직 저장된 분석이 없습니다.</span>
                      <button className="holdings-primary small" type="button" onClick={refreshSelected}>분석 실행</button>
                    </div>
                  )}
                </section>

                <section className="holdings-analysis-block">
                  <h3>{detailPerspective === "held" ? "신규 진입 기준 가격" : "주요 가격"}</h3>
                  <dl className="holdings-price-list">
                    <div><dt>기준가</dt><dd>{money(selectedAnalysis?.reference_price)}</dd></div>
                    <div><dt>손절 기준</dt><dd>{money(selectedAnalysis?.stop_price)}</dd></div>
                    <div><dt>1차 목표</dt><dd>{money(selectedAnalysis?.target1_price)}</dd></div>
                    <div><dt>2차 목표</dt><dd>{money(selectedAnalysis?.target2_price)}</dd></div>
                  </dl>
                </section>
              </div>

              <div className="holdings-basis-note">
                {detailPerspective === "held"
                  ? "이 보조 분석의 가격은 신규 물량 기준입니다. 실제 적용 중인 보유분 관리 기준은 위의 ‘보유분 관리 기준’을 우선 확인하세요."
                  : "현재 판단은 최신 EOD 분석 기준이며 실제 매수 여부는 사용자가 별도로 결정합니다."}
              </div>
                </div>
              </details>

            </>
          ) : selectedDetailError ? (
            <div className="holdings-empty detail">보유 손익·분석·적용 계획을 확인할 수 없습니다.</div>
          ) : null}
        </div>
      </section>

      <div className="portfolio-history" hidden={page!=="history" && !selectedDetailError}>
      {page==="history" && detail && detail.stock_id===selectedStockId &&
        <TargetJournal key={"target-"+detail.stock_id} stock={detail.stock_id} market={detail.market} code={detail.ticker}/>}
      {detail && detail.stock_id === selectedStockId && !selectedDetailError &&
        <HoldingDecisionTradeReview key={detail.stock_id} stock={detail} refreshKey={overviewRefreshKey + chartRefreshKey} />}
      <section className="holdings-timeline-pane">
        <div className="holdings-section-head">
          <div>
            <h2>최근 변화</h2>
            <span>선택한 종목의 분석과 실제 보유 기록을 시간순으로 확인합니다.</span>
          </div>
          <div className="holdings-tabs compact" role="tablist" aria-label="최근 변화 필터">
            <button className={timelineFilter === "all" ? "active" : ""} onClick={() => setTimelineFilter("all")}>전체</button>
            <button className={timelineFilter === "analysis" ? "active" : ""} onClick={() => setTimelineFilter("analysis")}>분석</button>
            <button className={timelineFilter === "position" ? "active" : ""} onClick={() => setTimelineFilter("position")}>보유 기록</button>
          </div>
        </div>
        {selectedStockId && selectedDetailError && visibleTimeline.length > 0 && <p className="holdings-summary-stale" role="status">이전 조회 기준 변화 기록 · 최신 조회 실패</p>}
        {selectedStockId && visibleTimeline.length > 0 ? (
          <div className="holdings-timeline-table-wrap">
            <table className="holdings-timeline-table">
              <thead><tr><th>일시</th><th>종류</th><th>내용</th><th>기준일</th></tr></thead>
              <tbody>
                {visibleTimeline.map((item, index) => (
                  <tr key={`${item.occurred_at}-${item.analysis_revision_id ?? item.position_id ?? index}`}>
                    <td>{compactDateTime(item.occurred_at)}</td>
                    <td>{timelineLabel(item)}</td>
                    <td>{timelineDescription(item)}</td>
                    <td>{compactDate(item.market_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="holdings-empty compact">
            {!selectedStockId ? "종목을 선택하면 변화 기록을 확인할 수 있습니다." : loadingDetail ? "변화 기록 조회 중입니다." : selectedDetailError ? "변화 기록을 확인할 수 없습니다." : "아직 표시할 변화 기록이 없습니다."}
          </div>
        )}
      </section>

      </div>
      {retiring && detail && retiring===account && <div className="holdings-dialog-backdrop">
        <div className="holdings-dialog holdings-remove-dialog" role="dialog" aria-modal="true" aria-label="보유 기록 제거"
          onKeyDown={e=>{if(e.key==="Escape" && !retireBusy) setRetiring(null);}}>
          <h2>{detail.name} · 보유 기록 제거</h2>
          <p>{accountLabel(retiring)} · {quantity(retiring.quantity)}주 · 평단 {money(retiring.average_price)}</p>
          <p>선택한 기록을 0주로 정정하고 연결된 관리 계획을 종료합니다. 거래 이력과 증권사 잔고는 유지됩니다.</p>
          <p>실제로 매도했다면 ‘보유 수정’에서 매도 기록을 사용하세요.</p>
          {error && <p role="alert">{error}</p>}
          <div className="holdings-dialog-actions">
            <button autoFocus className="holdings-secondary" disabled={retireBusy} onClick={()=>setRetiring(null)}>취소</button>
            <button className="holdings-remove-confirm" disabled={blocked} onClick={()=>void retirePosition()}>선택 기록만 제거</button>
          </div>
        </div>
      </div>}
      {removeTarget && (
        <div className="holdings-dialog-backdrop" role="presentation" onMouseDown={() => setRemoveTarget(null)}>
          <div className="holdings-dialog holdings-remove-dialog" role="dialog" aria-modal="true" aria-label="목록에서 제거" onMouseDown={(event) => event.stopPropagation()}>
            <div className="holdings-dialog-head">
              <div>
                <h2>{removeTarget.is_held?"관심 해제":"목록에서 제거"}</h2>
                <p>{removeTarget.name} · {removeTarget.is_held?"보유는 유지하고 관심만 해제할까요?":"관심 목록에서 제거할까요?"}</p>
              </div>
              <button type="button" onClick={() => setRemoveTarget(null)} aria-label="닫기">×</button>
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="holdings-remove-copy">저장된 분석 기록과 과거 변화 기록은 삭제되지 않습니다.</div>
            <div className="holdings-dialog-actions">
              <button type="button" className="holdings-secondary" onClick={() => setRemoveTarget(null)}>취소</button>
              <button type="button" className="holdings-remove-confirm" disabled={watchBusy} onClick={() => void changeWatch(removeTarget, false, !removeTarget.is_held)}>제거</button>
            </div>
          </div>
        </div>
      )}

      {addOpen && (
        <div className="holdings-dialog-backdrop" role="presentation" onMouseDown={closeAddDialog}>
          <div className="holdings-dialog holdings-add-dialog" role="dialog" aria-modal="true" aria-label="종목 추가" onMouseDown={(event) => event.stopPropagation()}>
            <div className="holdings-dialog-head">
              <div>
                <h2>{addMode==="held"?"보유 추가":"관심 추가"}</h2>
                <p>{addSelectedStock ? (addMode === "held" ? "현재 수량과 평균단가를 입력하세요." : "선택한 종목을 관심 목록에 추가합니다.") : "종목명이나 종목코드로 검색한 뒤 선택하세요."}</p>
              </div>
              <button type="button" onClick={closeAddDialog} aria-label="닫기" disabled={addBusy}>×</button>
            </div>

              {error && <div role="alert" className="holdings-notice error">{error}</div>}
            {!addSelectedStock ? (
              <>
                <input
                  autoFocus aria-label="추가할 종목 검색"
                  value={addQuery}
                  onChange={(event) => setAddQuery(event.target.value)}
                  placeholder="예: 삼성전자 또는 005930"
                />
                <div className="holdings-picker-list">
                  {addSearching ? (
                    <div className="holdings-empty compact">검색 중입니다.</div>
                  ) : addQuery.trim().length < 2 ? (
                    <div className="holdings-empty compact">두 글자 이상 입력해주세요.</div>
                  ) : addResults.length === 0 ? (
                    <div className="holdings-empty compact">검색 결과가 없습니다.</div>
                  ) : (
                    addResults.map((item) => (
                      <button key={`${item.market}-${item.code}`} type="button" onClick={() => void selectAddStock(item)}>
                        <span><strong>{item.name}</strong><small>{item.code}</small></span>
                        <b>{item.market}</b>
                      </button>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="holdings-add-selected">
                <div className="holdings-add-stock-head">
                  <div>
                    <strong>{addSelectedStock.name}</strong>
                    <span>{addSelectedStock.code} · {addSelectedStock.market}</span>
                  </div>
                  <button type="button" className="holdings-inline-toggle" onClick={() => { setAddSelectedStock(null); setAddQuery(""); setError(null); }} disabled={addBusy}>다른 종목 선택</button>
                </div>

                <div className="portfolio-nav" role="group" aria-label="등록 유형">
                  <button aria-pressed={addMode!=="held"} onClick={()=>setAddMode("watch")} disabled={addBusy}>관심</button>
                  <button aria-pressed={addMode==="held"} onClick={()=>setAddMode("held")} disabled={addBusy}>보유</button>
                </div>
                {addMode!=="held" && <button className="holdings-primary" onClick={()=>void addSelectedAsWatch()}
                  disabled={addBusy || existingAdd?.watch_enabled}>{existingAdd?.watch_enabled?"이미 관심 등록됨":"관심 추가"}</button>}
                {addMode==="held" && existingAdd?.is_held && <button className="holdings-secondary" onClick={()=>{
                  closeAddDialog(); setQuery(""); setStockFilter("held"); setSelectedStockId(existingAdd.stock_id);
                }}>이미 보유 중 · 기존 기록 보기</button>}
                {addMode === "held" && !existingAdd?.is_held && (
                  <div className="holdings-add-held-form">
                    <label>
                      <span>보유 수량</span>
                      <div className="holdings-adjust-buttons" aria-label="신규 보유 수량 빠른 조정">
                        {[-10, -5, -1, 1, 5, 10].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            onPointerDown={() => startHoldRepeat(() => adjustAddQuantity(delta))}
                            onPointerUp={() => stopHoldRepeat(false)}
                            onPointerLeave={() => stopHoldRepeat(true)}
                            onPointerCancel={() => stopHoldRepeat(true)}
                            onClick={() => runClickUnlessHeld(() => adjustAddQuantity(delta))}
                            onContextMenu={(event) => event.preventDefault()}
                            disabled={delta < 0 && quantityNumber(addQuantity) <= 1}
                          >
                            {delta > 0 ? `+${delta}` : delta}
                          </button>
                        ))}
                      </div>
                      <div className="holdings-editable-number inline">
                        <input value={addQuantity} onChange={(event) => setAddQuantity(event.target.value)} inputMode="decimal" aria-label="신규 보유 수량" />
                        <span>주</span>
                      </div>
                      <small className="holdings-hold-hint">+ / - 버튼을 길게 누르면 같은 단위로 계속 증감합니다.</small>
                    </label>

                    <label>
                      <span>평균단가</span>
                      {addReferencePrice && (
                        <div className="holdings-adjust-buttons price" aria-label="신규 평균단가 빠른 조정">
                          {[-5, -1].map((percent) => (
                            <button
                              key={percent}
                              type="button"
                              onPointerDown={() => startHoldRepeat(() => setAddPriceByPercent(percent))}
                              onPointerUp={() => stopHoldRepeat(false)}
                              onPointerLeave={() => stopHoldRepeat(true)}
                              onPointerCancel={() => stopHoldRepeat(true)}
                              onClick={() => runClickUnlessHeld(() => setAddPriceByPercent(percent))}
                              onContextMenu={(event) => event.preventDefault()}
                            >
                              {percent}%
                            </button>
                          ))}
                          <button type="button" onClick={() => setAddAveragePrice(addReferencePrice)}>기준가</button>
                          {[1, 5].map((percent) => (
                            <button
                              key={percent}
                              type="button"
                              onPointerDown={() => startHoldRepeat(() => setAddPriceByPercent(percent))}
                              onPointerUp={() => stopHoldRepeat(false)}
                              onPointerLeave={() => stopHoldRepeat(true)}
                              onPointerCancel={() => stopHoldRepeat(true)}
                              onClick={() => runClickUnlessHeld(() => setAddPriceByPercent(percent))}
                              onContextMenu={(event) => event.preventDefault()}
                            >
                              +{percent}%
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="holdings-editable-number inline">
                        <input value={addAveragePrice} onChange={(event) => setAddAveragePrice(event.target.value)} inputMode="decimal" aria-label="신규 평균단가" placeholder="내 실제 평균단가 입력" />
                        <span>원</span>
                      </div>
                      <small className="holdings-reference-price">
                        {addReferencePrice ? `기준 가격 ${money(addReferencePrice)} · 실제 평단과 다르면 직접 수정하세요.` : "실제 보유 평균단가를 입력하세요."}
                      </small>
                      <small className="holdings-hold-hint">평균단가 +/- 버튼도 약 0.35초 이상 누르면 현재 표시값 기준으로 계속 증감합니다.</small>
                    </label>

                    <label>
                      <span>보유 상태 기준 시각</span>
                      <input
                        type="datetime-local"
                        value={addEffectiveAt}
                        onChange={(event) => setAddEffectiveAt(event.target.value)}
                      />
                    </label>
                    <div className="holdings-opening-balance-note">
                      기존 보유분으로 등록하며 매수 거래를 만들지 않습니다.
                    </div>
                    <div className="holdings-add-held-summary">
                      <span>등록 후</span>
                      <strong>{quantity(addQuantity)}주 · {money(addAveragePrice)}</strong>
                    </div>
                    <button type="button" className="holdings-primary holdings-nowrap-action" onClick={() => void addSelectedAsHeld()} disabled={addBusy || quantityNumber(addQuantity) <= 0 || quantityNumber(addAveragePrice) <= 0}>
                      {addBusy ? "등록 중" : "기존 보유 등록"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {manualOpen && detail && (
        <div className="holdings-dialog-backdrop" role="presentation" onMouseDown={() => setManualOpen(false)}>
          <div className="holdings-dialog manual" role="dialog" aria-modal="true" aria-label={manualDialogTitle} onMouseDown={(event) => event.stopPropagation()}>
            <div className="holdings-dialog-head">
              <div>
                <h2>{manualDialogTitle}</h2>
                <p>{detail.name} · 실제 증권사 주문이 아니라 StockScope 내부 보유 기록을 변경합니다.</p>
              </div>
              <button type="button" onClick={() => setManualOpen(false)} aria-label="닫기">×</button>
            </div>

            {manualPosition && (
              <div className="holdings-manual-summary">
                <div><span>대상</span><strong>{manualPosition.account_name || manualPosition.provider}</strong></div>
                <div><span>현재 수량</span><strong>{quantity(manualPosition.quantity)}주</strong></div>
                <div><span>현재 평균단가</span><strong>{money(manualPosition.average_price)}</strong></div>
              </div>
            )}

            <div className="holdings-form">
              {manualMode === "buy" && !manualPosition && (
                <label>
                  <span>기록 계좌</span>
                  <select value={manualAccountId} onChange={(event) => setManualAccountId(event.target.value)}>
                    <option value="">기본 수동 기록</option>
                    {accounts
                      .filter((account) => account.account_kind === "MANUAL" || account.account_kind === "VIRTUAL")
                      .map((account) => (
                        <option key={account.id} value={account.id}>{account.display_name || account.provider}</option>
                      ))}
                  </select>
                </label>
              )}

              {manualMode === "buy" && manualPosition && (
                <label>
                  <span>기록 계좌</span>
                  <div className="holdings-manual-account-fixed">{manualPosition.account_name || manualPosition.provider}</div>
                </label>
              )}

              <label>
                <span>
                  {manualMode === "buy"
                    ? manualPosition ? "추가 수량" : "보유 수량"
                    : manualMode === "sell"
                      ? "매도 수량"
                      : "보유 수량"}
                </span>
                {manualMode === "sell" ? (
                  <div className="holdings-quantity-stepper">
                    <button
                      type="button"
                      onPointerDown={() => startHoldRepeat(() => adjustManualQuantity(-1))}
                      onPointerUp={() => stopHoldRepeat(false)}
                      onPointerLeave={() => stopHoldRepeat(true)}
                      onPointerCancel={() => stopHoldRepeat(true)}
                      onClick={() => runClickUnlessHeld(() => adjustManualQuantity(-1))}
                      onContextMenu={(event) => event.preventDefault()}
                      disabled={quantityNumber(manualQuantity) <= 0}
                    >−</button>
                    <input value={manualQuantity} onChange={(event) => setManualQuantity(event.target.value)} inputMode="decimal" />
                    <button
                      type="button"
                      onPointerDown={() => startHoldRepeat(() => adjustManualQuantity(1))}
                      onPointerUp={() => stopHoldRepeat(false)}
                      onPointerLeave={() => stopHoldRepeat(true)}
                      onPointerCancel={() => stopHoldRepeat(true)}
                      onClick={() => runClickUnlessHeld(() => adjustManualQuantity(1))}
                      onContextMenu={(event) => event.preventDefault()}
                      disabled={!!manualPosition && quantityNumber(manualQuantity) >= quantityNumber(manualPosition.quantity)}
                    >+</button>
                  </div>
                ) : manualMode === "buy" ? (
                  <div className="holdings-direct-adjust">
                    <div className="holdings-adjust-buttons" aria-label="보유 수량 빠른 조정">
                      {[-10, -5, -1, 1, 5, 10].map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => adjustManualQuantity(delta))}
                          onPointerUp={() => stopHoldRepeat(false)}
                          onPointerLeave={() => stopHoldRepeat(true)}
                          onPointerCancel={() => stopHoldRepeat(true)}
                          onClick={() => runClickUnlessHeld(() => adjustManualQuantity(delta))}
                          onContextMenu={(event) => event.preventDefault()}
                          disabled={quantityNumber(manualQuantity) + delta < 1}
                        >
                          {delta > 0 ? `+${delta}` : delta}
                        </button>
                      ))}
                    </div>
                    <div className="holdings-editable-number">
                      <input value={manualQuantity} onChange={(event) => setManualQuantity(event.target.value)} inputMode="decimal" aria-label="보유 수량 직접 입력" />
                      <span>주</span>
                    </div>
                    <small className="holdings-hold-hint">+ / - 버튼을 길게 누르면 같은 단위로 계속 증감합니다.</small>
                  </div>
                ) : (
                  <input value={manualQuantity} onChange={(event) => setManualQuantity(event.target.value)} inputMode="decimal" placeholder="예: 5" />
                )}
              </label>

              <label>
                <span>
                  {manualMode === "correction"
                    ? "평균단가"
                    : manualMode === "sell"
                      ? "매도가"
                      : manualPosition ? "추가 매수가" : "평균 매수가"}
                </span>
                {manualMode === "buy" ? (
                  <div className="holdings-direct-adjust">
                    <div className="holdings-adjust-buttons price" aria-label="가격 빠른 조정">
                      {[-5, -1].map((percent) => (
                        <button
                          key={percent}
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => adjustManualPrice(percent))}
                          onPointerUp={() => stopHoldRepeat(false)}
                          onPointerLeave={() => stopHoldRepeat(true)}
                          onPointerCancel={() => stopHoldRepeat(true)}
                          onClick={() => runClickUnlessHeld(() => adjustManualPrice(percent))}
                          onContextMenu={(event) => event.preventDefault()}
                          disabled={!manualReferencePrice}
                        >
                          {percent}%
                        </button>
                      ))}
                      <button type="button" onClick={() => setManualPrice(manualReferencePrice)} disabled={!manualReferencePrice}>기준가</button>
                      {[1, 5].map((percent) => (
                        <button
                          key={percent}
                          type="button"
                          onPointerDown={() => startHoldRepeat(() => adjustManualPrice(percent))}
                          onPointerUp={() => stopHoldRepeat(false)}
                          onPointerLeave={() => stopHoldRepeat(true)}
                          onPointerCancel={() => stopHoldRepeat(true)}
                          onClick={() => runClickUnlessHeld(() => adjustManualPrice(percent))}
                          onContextMenu={(event) => event.preventDefault()}
                          disabled={!manualReferencePrice}
                        >
                          +{percent}%
                        </button>
                      ))}
                    </div>
                    <div className="holdings-editable-number">
                      <input value={manualPrice} onChange={(event) => setManualPrice(event.target.value)} inputMode="decimal" aria-label="가격 직접 입력" placeholder="가격 직접 입력" />
                      <span>원</span>
                    </div>
                    <small className="holdings-reference-price">
                      {manualReferencePrice ? `기준 가격 ${money(manualReferencePrice)}` : "기준 가격이 없어 직접 입력이 필요합니다."}
                    </small>
                  </div>
                ) : (
                  <input value={manualPrice} onChange={(event) => setManualPrice(event.target.value)} inputMode="decimal" placeholder="예: 265000" />
                )}
              </label>

              {manualMode === "buy" && !manualPosition && manualQuantity.trim() && manualPrice.trim() && (
                <div className="holdings-registration-preview">
                  <span>{quantity(manualQuantity)}주 × {money(manualPrice)}</span>
                  <strong>기록 금액 {money(String(quantityNumber(manualQuantity) * quantityNumber(manualPrice)))}</strong>
                </div>
              )}

              {manualMode === "sell" && manualPosition && (
                <div className="holdings-trade-preview">
                  <div><span>매도 후 보유</span><strong>{quantity(String(manualRemainingQuantity ?? 0))}주</strong></div>
                  <div>
                    <span>기록될 실현손익</span>
                    <strong className={pnlSignClass(manualSellRealizedPnl == null ? null : String(manualSellRealizedPnl))}>
                      {manualSellRealizedPnl == null ? "계산 불가" : signedMoney(String(manualSellRealizedPnl))}
                    </strong>
                  </div>
                  <small>매도 직전 평균단가 기준 · 비용 제외</small>
                </div>
              )}

              {manualMode === "buy" && manualPosition && manualQuantity.trim() && (
                <div className="holdings-trade-preview">
                  <div>
                    <span>추가 후 보유</span>
                    <strong>{quantity(String(quantityNumber(manualPosition.quantity) + quantityNumber(manualQuantity)))}주</strong>
                  </div>
                  <div>
                    <span>예상 평균단가</span>
                    <strong>{manualBuyProjectedAverage == null ? "계산 불가" : money(String(manualBuyProjectedAverage))}</strong>
                  </div>
                  <small>현재 평균단가와 입력한 추가 매수가 기준</small>
                </div>
              )}

              <label>
                <span>기록 시각</span>
                <input type="datetime-local" value={manualAt} onChange={(event) => setManualAt(event.target.value)} />
              </label>
              <label className="full">
                <span>{manualMode === "correction" ? "수정 사유" : "메모 (선택)"}</span>
                <input value={manualNote} onChange={(event) => setManualNote(event.target.value)} placeholder={manualMode === "correction" ? "수정 이유를 입력하세요." : "선택 입력"} />
              </label>
            </div>

            <div className="holdings-order-note">
              {manualMode === "correction"
                ? "실제 매수·매도 거래가 아니라 StockScope에 저장된 현재 수량과 평균단가를 바로잡습니다. 이전 실현손익은 다시 계산하지 않습니다."
                : manualMode === "sell"
                  ? "StockScope에 실제 매도 내역을 기록합니다. 증권사 주문은 실행되지 않습니다."
                  : "StockScope에 실제 추가 매수 내역을 기록합니다. 증권사 주문은 실행되지 않습니다."}
            </div>

            <div className="holdings-dialog-actions">
              <button type="button" className="holdings-secondary" onClick={() => setManualOpen(false)}>취소</button>
              <button type="button" className="holdings-primary" onClick={() => void saveManual()} disabled={manualBusy}>
                {manualBusy
                  ? "저장 중"
                  : manualMode === "buy"
                    ? manualPosition ? "추가 매수 기록" : "보유 등록"
                    : manualMode === "sell"
                      ? "매도 기록"
                      : "보유 정보 수정"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
