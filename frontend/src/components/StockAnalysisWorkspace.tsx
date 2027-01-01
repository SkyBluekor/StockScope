import {useSyncExternalStore} from "react";
import {currentEntrySnapshot,subscribeEntrySnapshot,entryDecisionTitle} from "../services/entryDecision";
import { ReadingSwitch, MoreInfo } from "./ReadingMode";
import { StockOutlook } from "./PriceOutlook";
import type { ReactNode } from "react";
import type { ScannerOriginEvidence } from "../services/scannerOrigin";
import type { HoldingReviewReference } from "../services/investmentNavigation";
import { CompanySourceReference, FinancialSourceReference } from "./CompanySourceReference";
import type { DomesticMarketSessionResponse, StockContext, StockDataContract, StockQuoteResponse, StockSearchItem, StrategyAnalysis } from "../services/api";
import { analysisContractMessage, dataContractStatusLabel, dataContractTone } from "../services/dataContract";
import type { StockQuotePollingState } from "../hooks/useStockQuote";
import type { StockQuoteStreamState } from "../services/quoteStream";
import StockAnalysisPriceChart from "./StockAnalysisPriceChart";
import StockEventEvidencePanel from "./StockEventEvidencePanel";
import StockTrackingActions from "./StockTrackingActions";
import StockQuoteStrip from "./StockQuoteStrip";
import MacroEventReferenceInline from "./MacroEventReferenceInline";
import "../stock-analysis.css";

type Props = {
  stockQuery: string;
  stockSearchBusy: boolean;
  stockSearchOpen: boolean;
  stockSearchResults: StockSearchItem[];
  selectedStockName: string;
  stockCode: string;
  stockMarket: "KOSPI" | "KOSDAQ";
  stockBusy: boolean;
  stockMessage: string;
  stockContextError: string | null;
  stock: StockContext | null;
  strategyAnalysis: StrategyAnalysis | null;
  strategyBusy: boolean;
  analysisOutdated: boolean;
  dataContract: StockDataContract | null;
  dataContractBusy: boolean;
  dataContractError: string | null;
  quote: StockQuoteResponse | null;
  quoteState: StockQuotePollingState;
  quoteStreamState: StockQuoteStreamState;
  quoteRefreshing: boolean;
  quoteError: string | null;
  marketSession: DomesticMarketSessionResponse | null;
  marketSessionLoading: boolean;
  onQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onChooseStock: (item: StockSearchItem) => void;
  onRetryContext: () => void;
  onRunAnalysis: () => void;
  onRefreshDataContract: () => void;
  onRefreshQuote: () => void;
  strategyMessage: string;
  scannerOrigin: boolean;
  originEvidence?: ScannerOriginEvidence | null;
  holdingReference?: HoldingReviewReference | null;
  onBackToScanner: () => void;
  onBacktest: () => void;
  onOpenHoldings: (target: { market: "KOSPI" | "KOSDAQ"; ticker: string; name: string }) => void;
  scenarioSettings?: ReactNode;
  children?: ReactNode;
};

const strategyLabel: Record<string, string> = {
  trend_following: "추세추종",
  pullback: "눌림 후 반등",
  breakout: "돌파",
  support_bounce: "지지선 반등",
  oversold_bounce: "과매도 반등",
  range_trading: "박스권",
  momentum_continuation: "모멘텀 지속",
  volatility_squeeze: "변동성 압축",
  ma20_rebound: "20일선 반등",
  trend_recovery: "추세 회복",
  no_trade: "관망",
};

function formatNumber(value: number | null | undefined, suffix = "") {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(value)}${suffix}`;
}

function formatDate(value: string | null | undefined) {
  if (!value) return "-";
  const compact = value.replace(/-/g, "");
  if (compact.length !== 8) return value;
  return `${compact.slice(0, 4)}.${compact.slice(4, 6)}.${compact.slice(6, 8)}`;
}

function signedRate(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${value.toFixed(2)}%`;
}

function trendLabel(analysis: StrategyAnalysis) {
  const slope = analysis.technical.ma20_slope_pct;
  if (slope == null) return "확인 필요";
  if (slope > 0.5) return "상승 흐름";
  if (slope < -0.5) return "하락 흐름";
  return "횡보";
}

function momentumLabel(analysis: StrategyAnalysis) {
  const rsi = analysis.technical.rsi14;
  if (rsi == null) return "확인 필요";
  if (rsi >= 70) return "과열 주의";
  if (rsi >= 55) return "강함";
  if (rsi >= 45) return "보통";
  if (rsi >= 30) return "약함";
  return "과매도 구간";
}

function volumeLabel(analysis: StrategyAnalysis) {
  const ratio = analysis.technical.volume_ratio_20;
  if (ratio == null) return "확인 필요";
  if (ratio >= 1.5) return "크게 증가";
  if (ratio >= 1.05) return "개선";
  if (ratio >= 0.8) return "보통";
  return "감소";
}

function volatilityLabel(analysis: StrategyAnalysis) {
  const atr = analysis.technical.atr_pct;
  if (atr == null) return "확인 필요";
  if (atr >= 5) return "높음";
  if (atr >= 3) return "주의";
  return "보통";
}

export default function StockAnalysisWorkspace({
  stockQuery,
  stockSearchBusy,
  stockSearchOpen,
  stockSearchResults,
  selectedStockName,
  stockCode,
  stockMarket,
  stockBusy,
  stockMessage,
  stockContextError,
  stock,
  strategyAnalysis,
  strategyBusy,
  analysisOutdated,
  dataContract,
  dataContractBusy,
  dataContractError,
  quote,
  quoteState,
  quoteStreamState,
  quoteRefreshing,
  quoteError,
  marketSession,
  marketSessionLoading,
  onQueryChange,
  onSearchFocus,
  onChooseStock,
  onRetryContext,
  onRunAnalysis,
  onRefreshDataContract,
  onRefreshQuote,
  strategyMessage,
  scannerOrigin,
  originEvidence,
  holdingReference,
  onBackToScanner,
  onBacktest,
  onOpenHoldings,
  scenarioSettings,
  children,
}: Props) {
  const common=useSyncExternalStore(subscribeEntrySnapshot,currentEntrySnapshot);
  const commonDecision=originEvidence&&common?.generatedAt===originEvidence.generatedAt?
    common.rows.get(originEvidence.market+":"+originEvidence.code):undefined;
  const originDecision=commonDecision?.date===originEvidence?.basisDate?commonDecision:undefined;
  const selectedStrategy = strategyAnalysis?.top_strategy ?? strategyAnalysis?.best_regular_strategy ?? null;
  const plan = strategyAnalysis?.risk_analysis.selected_plan ?? null;
  const summary = strategyAnalysis?.analysis_summary ?? null;
  const positiveSignals = summary
    ? [...summary.priority_signals, ...summary.other_signals].filter((item) => item.status === "POSITIVE")
    : [];
  const cautionSignals = summary
    ? [...summary.priority_signals, ...summary.other_signals].filter((item) => item.status === "NEGATIVE" || item.status === "CAUTION")
    : [];
  const styleContext = summary?.entry_timing.style_context ?? null;
  const strategyBasisDate = strategyAnalysis?.data_freshness.eod_date ?? strategyAnalysis?.data_date ?? null;
  const strategyBasis = plan?.basis
    ?? strategyAnalysis?.risk_analysis.basis
    ?? strategyAnalysis?.data_freshness.analysis_basis
    ?? null;
  const manualReferenceBasis = strategyBasis === "MANUAL_REFERENCE";
  const confirmedEodBasis = strategyBasis === "CONFIRMED_EOD";

  const eodResource = dataContract?.resources.eod ?? null;
  const storedAnalysisResource = dataContract?.resources.analysis_result ?? null;
  const storedAnalysisMessage = analysisContractMessage(dataContract);


  return (
    <section className="stock-analysis-workspace">
      <header className="stock-analysis-page-head">
        <div className="reading-title"><h1>종목 분석</h1><ReadingSwitch/></div>
        <div className="flow-actions">
          {scannerOrigin && <button type="button" onClick={onBackToScanner}>후보 목록으로 돌아가기</button>}
          <button type="button" onClick={onBacktest}>종목 과거 성과</button>
        </div>
      </header>

      {scannerOrigin && originEvidence && (
        <section className="stock-analysis-data-state" aria-label="선택 당시 Scanner 판단">
          <div className="stock-analysis-resource-state">
            <span>당시 탐색 판단 · {formatDate(originEvidence.basisDate)}</span>
            <strong>{originDecision?entryDecisionTitle(originDecision):"전략 조건 · "+originEvidence.action} · {originEvidence.strategy}</strong>
            <small>{originDecision?(originDecision.reason==="배분"?"확정 일봉 진입 계획":originDecision.reason):"최종 진입 판단 별도 · "+originEvidence.reason}</small>
            <small>조건 {originEvidence.passed ?? "?"}/{originEvidence.total ?? "?"}
              {originEvidence.rank != null ? " · 당시 순위 "+originEvidence.rank : ""}
              {" · 위험 "+(originEvidence.riskStatus === "REVIEW" ? "확인 필요" : originEvidence.riskStatus ?? "미확인")}</small>
            <details><summary>저장 기록 · {originEvidence.captureStatus === "COMPLETE" ? "완료" : originEvidence.captureStatus || "미확인"}</summary>
              <small>탐색 당시 참고 정보 · 원본 검증 별도</small>
              {originEvidence.generatedAt && <small>생성 {originEvidence.generatedAt}</small>}
              {originEvidence.captureId && <small>{originEvidence.captureId}</small>}
            </details>
          </div>
          <div className="stock-analysis-resource-state">
            <span>반대 근거와 다음 확인</span>
            <strong>{originEvidence.warnings[0] || originEvidence.missing[0] || "기록된 대표 위험·미충족 조건 없음"}</strong>
            {originEvidence.invalidation != null && <small>당시 무효화 참고 가격 {formatNumber(originEvidence.invalidation,"원")}</small>}
            {originEvidence.next && <small>{originEvidence.next}</small>}
            {originEvidence.horizon && <small>기간 의도 {originEvidence.horizon} · {originEvidence.horizonStatus ?? "지원 미확인"}</small>}
          </div>
          <div className="stock-analysis-resource-state">
            <span>현재 조회와 구분</span>
            <strong>{stock ? "현재 조회 일봉 "+formatDate(stock.data_date) : "현재 일봉 확인 전"}</strong>
            <small>{strategyBasisDate ? "별도 전략 분석 기준 "+formatDate(strategyBasisDate) : "현재 전략 재분석 전"}</small>
            <small>당시 추천과 보유 계획은 유지됩니다.</small>
          </div>
        </section>
      )}

      {holdingReference && <section className="stock-analysis-company-summary" aria-label="내 종목 재판단 비교">
        <div className="stock-analysis-section-heading"><span>REVIEW</span><h3>내 종목 재판단 비교</h3></div>
        <p>{holdingReference.name} · {holdingReference.held ? "보유 중" : "관심 종목"} · 이동 시점의 저장 기록 참고</p>
        <div className="stock-analysis-data-state">
          <div className="stock-analysis-resource-state">
            <span>기존 저장 판단</span>
            <strong>{holdingReference.analysis ? holdingReference.analysis.action+" · "+holdingReference.analysis.strategy : "저장 분석 없음"}</strong>
            {holdingReference.analysis && <small>{formatDate(holdingReference.analysis.date)} · 위험 {holdingReference.analysis.risk} · 리비전 {holdingReference.analysis.revision}</small>}
            {holdingReference.analysis && <small>기준 {holdingReference.analysis.reference ?? "미확인"} · 손절 {holdingReference.analysis.stop ?? "미확인"} · 목표 {holdingReference.analysis.target1 ?? "미확인"} / {holdingReference.analysis.target2 ?? "미확인"}</small>}
          </div>
          <div className="stock-analysis-resource-state">
            <span>새 종목 분석 · 별도 참고</span>
            <strong>{strategyAnalysis && !analysisOutdated ? selectedStrategy ? strategyLabel[selectedStrategy.strategy] ?? selectedStrategy.strategy : "전략 결과 확인" : "새 분석 실행 필요"}</strong>
            {strategyAnalysis && !analysisOutdated && <small>{formatDate(strategyBasisDate)} · {manualReferenceBasis ? "가상 참고가격 시나리오" : confirmedEodBasis ? "확정 일봉" : "기준 미확인"} · {strategyAnalysis.risk_gate.active ? "위험 차단" : "위험 차단 없음"}</small>}
            {strategyAnalysis && !analysisOutdated && plan && <small>기준 {formatNumber(plan.entry_price,"원")} · 손절 {formatNumber(plan.invalidation_price,"원")} · 목표 {formatNumber(plan.target1_price,"원")} / {formatNumber(plan.target2_price,"원")}</small>}
            <small>개별 실제 계좌의 관리 계획이나 적용 가능한 신규 제안이 아닙니다.</small>
          </div>
        </div>
        {holdingReference.held && <details open><summary>이동 당시 실제 보유 관리 계획</summary>
          {!holdingReference.plansKnown ? <p>관리 계획 조회 미확인</p> : holdingReference.plans.length === 0 ? <p>확인된 적용 계획 없음</p> :
            <ul>{holdingReference.plans.map(p=><li key={p.positionId}>{p.account} · v{p.version} · {p.appliedAt}
              <br/>손절 {p.stop} · 목표 {p.target1 ?? "미설정"} / {p.target2 ?? "미설정"}</li>)}</ul>}
          <small>보유 계획은 이동 당시 참고입니다. 최신 계획과 변경 승인은 내 종목 관리에서 확인하세요.</small>
        </details>}
        <button type="button" onClick={() => onOpenHoldings({market:holdingReference.market,ticker:holdingReference.ticker,name:holdingReference.name})}>내 종목 관리로 돌아가기</button>
        <small>이 비교 화면은 조회 전용이며 실제 보유 수량, 체결 기록, 적용 계획을 변경하지 않습니다.</small>
      </section>}

      <section className="stock-analysis-search" aria-label="분석 종목 검색">
        <div className="stock-search-box">
          <input
            value={stockQuery}
            onChange={(event) => onQueryChange(event.target.value)}
            onFocus={onSearchFocus}
            onKeyDown={(event) => {
              if (event.key === "Enter" && stockSearchResults[0]) {
                event.preventDefault();
                onChooseStock(stockSearchResults[0]);
              }
            }}
            placeholder="종목명 또는 6자리 코드 검색 · 예: 삼성전자, 005930"
            autoComplete="off"
          />
          {stockSearchBusy && <span className="search-spinner">검색 중</span>}
          {stockSearchOpen && stockQuery.trim().length >= 2 && (
            <div className="stock-suggestions">
              {stockSearchResults.map((item) => (
                <button type="button" key={`${item.market}-${item.code}`} onClick={() => onChooseStock(item)}>
                  <span className={`market-badge ${item.market.toLowerCase()}`}>{item.market}</span>
                  <div>
                    <strong>{item.name}</strong>
                    <small>{item.code} · {item.stock_type || item.security_group || "주식"}</small>
                  </div>
                  <em>선택</em>
                </button>
              ))}
              {!stockSearchBusy && stockSearchResults.length === 0 && (
                <div className="search-empty">검색 결과가 없습니다.</div>
              )}
            </div>
          )}
        </div>
        <div className="stock-analysis-search-state">
          <span>
            {selectedStockName
              ? stockBusy
                ? `${stockMarket} · ${stockCode} · 기본 정보 확인 중`
                : `${stockMarket} · ${stockCode}`
              : "분석할 종목을 검색하세요"}
          </span>
        </div>
      </section>

      {!stock ? (
        <>
          <div className="stock-analysis-empty">
            <strong>
              {selectedStockName
                ? stockBusy
                  ? "종목 기본 정보를 확인하고 있습니다."
                  : stockMessage
                : "분석할 종목을 선택하세요."}
            </strong>
            <MoreInfo><summary>조회 범위</summary><p>종목 선택 시 최근 확정 종가와 기업 기본정보를 확인합니다.</p></MoreInfo>
            {selectedStockName && !stockBusy && stockContextError && (
              <button type="button" className="stock-analysis-context-retry" onClick={onRetryContext}>
                다시 확인
              </button>
            )}
          </div>
          {selectedStockName && stockCode && (
            <StockEventEvidencePanel code={stockCode} market={stockMarket} />
          )}
        </>
      ) : (
        <>
          <section className="stock-analysis-stock-head">
            <div>
              <div className="stock-analysis-identity">
                <h2>{stock.company.corp_name ?? stock.stock.name ?? selectedStockName}</h2>
                <span>{stock.code} · {stock.market}</span>
              </div>
              <div className="stock-analysis-price-line">
                <div>
                  <span>최근 확정 종가</span>
                  <strong>{formatNumber(stock.stock.close, "원")}</strong>
                </div>
                <div>
                  <span>전일 대비</span>
                  <strong className={(stock.stock.change_rate ?? 0) >= 0 ? "positive" : "negative"}>
                    {signedRate(stock.stock.change_rate)}
                  </strong>
                </div>
                <div>
                  <span>확정 종가 기준일</span>
                  <strong>{formatDate(stock.data_date)}</strong>
                </div>
              </div>
            </div>
          </section>

          {scenarioSettings && <section className="stock-analysis-scenario-stage" aria-label="가상 분석 설정">{scenarioSettings}</section>}

          <section className={`stock-analysis-execution ${analysisOutdated ? "outdated" : strategyAnalysis ? "has-result" : "not-run"}`}>
            <div>
              <h3>전략 분석</h3>
              {!strategyAnalysis ? (
                <p>{strategyBusy ? "확정 일봉 기준 전략 분석을 계산하고 있습니다." : strategyMessage}</p>
              ) : analysisOutdated ? (
                <p>이전 입력 기준입니다. 변경한 조건으로 다시 분석하세요.</p>
              ) : strategyBusy ? (
                <p>계산 중입니다. 완료될 때까지 이전 결과를 표시합니다.</p>
              ) : (
                <p>
                  {manualReferenceBasis
                    ? "참고가격 시나리오 분석 완료"
                    : confirmedEodBasis
                      ? "확정 일봉 분석 완료"
                      : "분석 기준 확인 중"}
                  {strategyBasisDate
                    ? manualReferenceBasis
                      ? ` · 기초 확정 일봉 ${formatDate(strategyBasisDate)}`
                      : ` · 기준 ${formatDate(strategyBasisDate)}`
                    : ""}
                </p>
              )}
              {strategyAnalysis && <small className="stock-analysis-execution-status">{strategyMessage}</small>}
            </div>

            {!strategyAnalysis ? (
              <button type="button" className="stock-analysis-run" onClick={onRunAnalysis} disabled={strategyBusy}>
                {strategyBusy ? "전략 분석 중..." : "전략 분석 실행"}
              </button>
            ) : analysisOutdated ? (
              <button type="button" className="stock-analysis-run" onClick={onRunAnalysis} disabled={strategyBusy}>
                {strategyBusy ? "전략 분석 중..." : "변경값으로 다시 분석"}
              </button>
            ) : (
              <details className="stock-analysis-run-options">
                <summary>분석 실행 옵션</summary>
                <div>
                  <strong>같은 조건으로 다시 분석</strong>
                  <p>새 분석이 끝날 때까지 기존 결과를 유지합니다.</p>
                  <button type="button" onClick={onRunAnalysis} disabled={strategyBusy}>
                    {strategyBusy ? "새 분석 계산 중..." : "같은 조건으로 다시 분석"}
                  </button>
                </div>
              </details>
            )}
          </section>

          <StockQuoteStrip
            quote={quote}
            state={quoteState}
            streamState={quoteStreamState}
            refreshing={quoteRefreshing}
            error={quoteError}
            marketSession={marketSession}
            marketSessionLoading={marketSessionLoading}
            onRefresh={onRefreshQuote}
          />

          <div className="stock-analysis-data-state" aria-live="polite">
            <div className="stock-analysis-resource-state">
              <span>확정 일봉 상태</span>
              <strong className={eodResource ? `tone-${dataContractTone(eodResource.status)}` : ""}>
                {dataContractBusy && !eodResource
                  ? "확인 중"
                  : eodResource
                    ? dataContractStatusLabel(eodResource.status)
                    : "상태 미확인"}
              </strong>
              <small>
                {eodResource?.stock_date
                  ? `저장 데이터 ${formatDate(eodResource.stock_date)}${eodResource.market_confirmed_date ? ` · 시장 확정 ${formatDate(eodResource.market_confirmed_date)}` : ""}`
                  : "저장된 확정 일봉 상태를 확인합니다."}
              </small>
            </div>
            <div className="stock-analysis-resource-state">
              <span>저장된 분석 상태</span>
              <strong className={storedAnalysisResource ? `tone-${dataContractTone(storedAnalysisResource.status)}` : ""}>
                {storedAnalysisResource ? dataContractStatusLabel(storedAnalysisResource.status) : "상태 미확인"}
              </strong>
              <small>{storedAnalysisMessage ?? "내 종목에 저장한 분석을 확인합니다."}</small>
            </div>
            {dataContractError && (
              <button type="button" className="stock-analysis-contract-retry" onClick={onRefreshDataContract}>
                데이터 상태 다시 확인
              </button>
            )}
          </div>

          {strategyAnalysis && summary && (
            <>
              <section className="stock-analysis-verdict" aria-label="전략 분석 요약">
                <div className="stock-analysis-verdict-main">
                  <span>{analysisOutdated ? "이전 입력 기준 진입 판단" : strategyBusy ? "이전 완료 진입 판단" : manualReferenceBasis ? "가상 시나리오 진입 판단" : "신규 진입 판단"}</span>
                  <small>{strategyBasisDate ? `기초 확정 일봉 ${formatDate(strategyBasisDate)}` : "분석 기준일 미확인"}{analysisOutdated ? " · 변경 입력 미반영" : strategyBusy ? " · 새 계산 중" : ""}</small>
                  <strong>{summary.action_plan.label || summary.verdict_label}</strong>
                  <h3>{summary.action_plan.headline}</h3>
                  <MoreInfo><summary>판단 설명 보기</summary><p>{summary.action_plan.summary || summary.summary}</p></MoreInfo>
                </div>
                <div className="stock-analysis-strategy">
                  <span>해당 분석의 전략</span>
                  <strong>{selectedStrategy ? strategyLabel[selectedStrategy.strategy] ?? selectedStrategy.strategy : "뚜렷한 우선 전략 없음"}</strong>
                  <small>{summary.top_strategy.score == null ? "전략 적합도 계산 결과를 확인하세요." : `전략 형태 적합도 ${summary.top_strategy.score} / 100 · 진입 확률 점수가 아닙니다.`}</small>
                </div>
                <div className="stock-analysis-risk-summary">
                  <span>위험 수준</span>
                  <strong>{summary.risk_level}</strong>
                  {strategyAnalysis.risk_gate.active && <b>위험 차단</b>}
                  <small>{summary.perspective}</small>
                </div>
              </section>

              <section className="stock-analysis-plan-section">
                <div className="stock-analysis-plan">
                  <div className="stock-analysis-section-title">
                    <div>
                      <span>{manualReferenceBasis ? "SCENARIO PRICE PLAN" : "PRICE PLAN"}</span>
                      <h3>{manualReferenceBasis ? "가상 시나리오 가격 계획" : "가격 계획"}</h3>
                    </div>
                    <small>
                      {manualReferenceBasis
                        ? "사용자 참고가격 기준"
                        : confirmedEodBasis
                          ? "공식 확정 EOD 기준"
                          : "분석 응답 기준"}
                    </small>
                  </div>
                  <dl>
                    <div><dt>{plan ? "기준가" : "확정 종가 참고"}</dt><dd>{formatNumber(plan?.entry_price ?? (plan ? null : strategyAnalysis.data_freshness.eod_close), "원")}</dd></div>
                    <div><dt>손절 기준</dt><dd>{formatNumber(plan?.invalidation_price, "원")}</dd></div>
                    <div><dt>1차 목표</dt><dd>{formatNumber(plan?.target1_price, "원")}</dd></div>
                    <div><dt>2차 목표</dt><dd>{formatNumber(plan?.target2_price, "원")}</dd></div>
                  </dl>
                  <p className="stock-analysis-plan-note">
                    {!plan && <strong>가격 계획 미확인 · </strong>}
                    {analysisOutdated ? "이전 입력 기준 가격 계획입니다. 변경 입력은 아직 반영되지 않았습니다. " : strategyBusy ? "이전 완료 결과입니다. 새 계산 결과는 아직 반영되지 않았습니다. " : ""}
                    {!plan
                      ? "확정 종가는 참고용이며 손절·목표 계획이 제공되지 않았습니다."
                      : manualReferenceBasis
                      ? "사용자가 입력한 참고가격 시나리오를 기준으로 계산한 결과입니다. 공식 확정 EOD 가격 계획이 아닙니다."
                      : confirmedEodBasis
                        ? "확정 일봉을 기준으로 계산한 공식 가격 계획입니다."
                        : "가격 계획의 기준 정보가 명시되지 않았습니다. 응답의 basis를 확인해 주세요."}
                  </p>
                </div>
              </section>

              <section className="stock-analysis-evidence">
                <div className="stock-analysis-section-heading">
                  <h3>왜 이런 판단인가</h3>
                </div>
                <div className="stock-analysis-evidence-columns">
                  <article className="positive">
                    <div><span>긍정적인 조건</span><strong>{positiveSignals.length}개</strong></div>
                    {positiveSignals.length > 0 ? (
                      <ul>{positiveSignals.slice(0, 2).map((item) => <li key={item.key}><b>✓ {item.label}</b></li>)}</ul>
                    ) : <p>현재 우선순위 신호 중 뚜렷한 긍정 조건이 없습니다.</p>}
                  </article>
                  <article className="caution">
                    <div><span>아직 부족하거나 주의할 조건</span><strong>{cautionSignals.length}개</strong></div>
                    {cautionSignals.length > 0 ? (
                      <ul>{cautionSignals.map((item, index) => <li key={item.key}><b>△ {item.label}</b>{index === 0 && <span>{item.action_hint || item.detail}</span>}</li>)}</ul>
                    ) : <p>현재 우선순위 신호에서 큰 주의 조건이 확인되지 않았습니다.</p>}
                  </article>
                </div>
                {(positiveSignals.length > 0 || cautionSignals.length > 0 || summary.key_reasons.length > 0 || summary.change_conditions.length > 0) && (
                  <MoreInfo className="stock-analysis-evidence-more">
                    <summary>전체 판단 근거와 변경 조건 보기</summary>
                    <div>
                      <article><strong>전체 긍정·주의 조건</strong><ul>{[...positiveSignals, ...cautionSignals].map((item) => <li key={item.key}><b>{item.label}</b> · {item.action_hint || item.detail}</li>)}</ul></article>
                      <article><strong>핵심 근거</strong><ul>{summary.key_reasons.map((item) => <li key={item}>{item}</li>)}</ul></article>
                      <article><strong>판단이 바뀌는 조건</strong><ul>{summary.change_conditions.map((item) => <li key={item}>{item}</li>)}</ul></article>
                    </div>
                  </MoreInfo>
                )}
              </section>

              <section className="stock-analysis-health-grid">
                <article className="stock-analysis-technical-summary">
                  <div className="stock-analysis-section-heading">
                    <span>TECHNICAL</span>
                    <h3>기술적 상태</h3>
                  </div>
                  <dl>
                    <div><dt>추세</dt><dd>{trendLabel(strategyAnalysis)}</dd></div>
                    <div><dt>모멘텀</dt><dd>{momentumLabel(strategyAnalysis)}</dd></div>
                    <div><dt>거래량</dt><dd>{volumeLabel(strategyAnalysis)}</dd></div>
                    <div><dt>변동성</dt><dd>{volatilityLabel(strategyAnalysis)}</dd></div>
                    <div><dt>시장 대비</dt><dd>{strategyAnalysis.relative_strength.available ? strategyAnalysis.relative_strength.label : "데이터 없음"}</dd></div>
                    <div><dt>업종 대비</dt><dd>{strategyAnalysis.sector_relative_strength.available ? strategyAnalysis.sector_relative_strength.label : "데이터 없음"}</dd></div>
                  </dl>
                  <MoreInfo>
                    <summary>상세 기술지표 보기</summary>
                    <div className="stock-analysis-technical-detail">
                      <span>MA5 <b>{formatNumber(strategyAnalysis.technical.ma5, "원")}</b></span>
                      <span>MA20 <b>{formatNumber(strategyAnalysis.technical.ma20, "원")}</b></span>
                      <span>MA60 <b>{formatNumber(strategyAnalysis.technical.ma60, "원")}</b></span>
                      <span>MA120 <b>{formatNumber(strategyAnalysis.technical.ma120, "원")}</b></span>
                      <span>RSI14 <b>{strategyAnalysis.technical.rsi14?.toFixed(1) ?? "-"}</b></span>
                      <span>ATR <b>{strategyAnalysis.technical.atr_pct == null ? "-" : `${strategyAnalysis.technical.atr_pct.toFixed(2)}%`}</b></span>
                      <span>거래량비 <b>{strategyAnalysis.technical.volume_ratio_20 == null ? "-" : `${strategyAnalysis.technical.volume_ratio_20.toFixed(2)}배`}</b></span>
                      <span>지지 <b>{formatNumber(strategyAnalysis.technical.support, "원")}</b></span>
                      <span>저항 <b>{formatNumber(strategyAnalysis.technical.resistance, "원")}</b></span>
                    </div>
                  </MoreInfo>
                </article>

                <article className="stock-analysis-company-summary">
                  <div className="stock-analysis-section-heading">
                    <span>COMPANY</span>
                    <h3>기업 분석</h3>
                  </div>
                  {strategyAnalysis.fundamental.available ? (
                    <dl>
                      <div><dt>최근 매출 성장</dt><dd>{strategyAnalysis.fundamental.recent_performance?.revenue_yoy_pct == null ? "확인 필요" : signedRate(strategyAnalysis.fundamental.recent_performance.revenue_yoy_pct)}</dd></div>
                      <div><dt>영업이익 성장</dt><dd>{strategyAnalysis.fundamental.recent_performance?.operating_profit_yoy_pct == null ? "확인 필요" : signedRate(strategyAnalysis.fundamental.recent_performance.operating_profit_yoy_pct)}</dd></div>
                      <div><dt>부채비율</dt><dd>{strategyAnalysis.fundamental.recent_performance?.debt_ratio_pct == null ? "확인 필요" : `${strategyAnalysis.fundamental.recent_performance.debt_ratio_pct.toFixed(1)}%`}</dd></div>
                      <div><dt>현금흐름</dt><dd>{strategyAnalysis.fundamental.recent_performance?.operating_cash_flow == null ? "확인 필요" : "데이터 확인됨"}</dd></div>
                    </dl>
                  ) : <p>현재 기업 재무 분석 데이터가 없습니다.</p>}
                  <FinancialSourceReference evidence={strategyAnalysis.fundamental.reference_evidence} />
                  <small>세부 재무·공시 분석은 아래 전문 분석에서 확인합니다.</small>
                </article>

              </section>
            </>
          )}

          <MacroEventReferenceInline
            market={stock.market}
            ticker={stock.code}
            endDate={stock.data_date}
          />

          <CompanySourceReference stock={stock} />

          <StockTrackingActions
            key={stock.market+":"+stock.code}
            code={stock.code}
            market={stock.market}
            name={stock.company.corp_name ?? stock.stock.name ?? selectedStockName}
            referencePrice={stock.stock.close}
            onOpenHoldings={onOpenHoldings}
          />

          <section className="stock-analysis-chart-stage">
            <StockAnalysisPriceChart code={stock.code} market={stock.market} analysis={strategyAnalysis} />
          </section>

          <StockOutlook basis={{ code: stock.code, market: stock.market, data_date: stock.data_date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"), current_price: stock.stock.close }} />

          <StockEventEvidencePanel code={stock.code} market={stock.market} />

          {strategyAnalysis && (
            <section className="stock-analysis-style-summary stock-analysis-style-section">
              <div className="stock-analysis-section-heading">
                <span>INVESTOR STYLE</span>
                <h3>투자 관점별 분석</h3>
              </div>
              {styleContext?.label ? (
                <>
                  <strong>{styleContext.label}</strong>
                  <p>{styleContext.summary}</p>
                  <span>{styleContext.fit_label}{styleContext.score == null ? "" : ` · 조건 충족도 ${Math.round(styleContext.score)} / 100`}</span>
                </>
              ) : <p>투자 스타일 적합도는 상세 분석에서 확인할 수 있습니다.</p>}
              <small>조건 충족도는 해당 스타일 규칙과의 적합도이며 매수 확률이 아닙니다.</small>
            </section>
          )}

          {children && (
            <details className="stock-analysis-expert-details">
              <summary>
                <span>
                  <small>ADVANCED</small>
                  <strong>전문 분석·세부 설정</strong>
                  <em>전략 조건·재무·기술지표와 상세 근거를 확인합니다.</em>
                </span>
                <b>펼치기</b>
              </summary>
              <div className="stock-analysis-body">
                {children}
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
