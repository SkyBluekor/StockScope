import { GainersReview } from "./GainersReview";
import TabIcon from "./TabIcon";
import { ReadingSwitch, MoreInfo } from "./ReadingMode";
import type { IndexPoint, MarketDashboard } from "../services/api";
import TodayInvestmentOverview from "./TodayInvestmentOverview";
import type {RecommendationReviewMode} from "../services/uiSession";
import type { MarketScanRequest } from "../services/investmentNavigation";
import type {
  MacroReferenceDiagnosticResponse,
  MacroReferenceFeatureId,
} from "../services/macroReferenceApi";

type Props = {
  dashboard: MarketDashboard | null;
  loading: boolean;
  error: string | null;
  macroReference: MacroReferenceDiagnosticResponse | null;
  macroReferenceLoading: boolean;
  macroReferenceError: string | null;
  onReload: () => void;
  onNavigate: (page: "analysis" | "scanner" | "holdings") => void;
  onOpenPerformance: (mode?:RecommendationReviewMode) => void;
  onOpenHolding: (target:{market:"KOSPI"|"KOSDAQ";ticker:string;name:string})=>void;
  onMarketScan?: (request: MarketScanRequest) => void;
};

function number(value: number | null | undefined, suffix = "") {
  if (value == null) return "-";
  return `${new Intl.NumberFormat("ko-KR").format(value)}${suffix}`;
}

function compactMoney(value: number | null | undefined) {
  if (value == null) return "-";
  if (Math.abs(value) >= 1_000_000_000_000) return `${(value / 1_000_000_000_000).toFixed(1)}조`;
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}억`;
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)}만`;
  return number(value);
}

function signedRate(value: number | null | undefined) {
  if (value == null) return "-";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatDate(value: string | null | undefined) {
  if (!value) return "-";
  const compact = value.replace(/-/g, "");
  if (compact.length !== 8) return value;
  return `${compact.slice(0, 4)}.${compact.slice(4, 6)}.${compact.slice(6, 8)}`;
}

function rateClass(value: number | null | undefined) {
  if ((value ?? 0) > 0) return "positive";
  if ((value ?? 0) < 0) return "negative";
  return "neutral";
}

function formatBasisPoint(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "-";
  const absolute = new Intl.NumberFormat("ko-KR", {
    maximumFractionDigits: 2,
  }).format(Math.abs(parsed));
  const sign = parsed > 0 ? "+" : parsed < 0 ? "-" : "";
  return `${sign}${absolute} bp`;
}

function Sparkline({ points }: { points: IndexPoint[] }) {
  const values = points.map((point) => point.close).filter((value): value is number => value != null);
  if (values.length < 2) return <div className="spark-empty">데이터 준비 중</div>;

  const width = 190;
  const height = 56;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const path = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - ((value - min) / range) * (height - 8) - 4;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} aria-label="최근 지수 흐름">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IndexCard({ name, point, history, session, basisDate, commonDate }: {
  name: string; point: IndexPoint; history: IndexPoint[];
  session?: NonNullable<MarketDashboard["market_sessions"]>["KOSPI"];
  basisDate?: string | null;
  commonDate: string | null;
}) {
  const indexDate = session?.index_date ?? point.date ?? basisDate;
  const stockDate = session?.stock_date ?? null;
  const ready = session?.status === "READY";
  return (
    <article className="market-r02-index" aria-label={name + " 시장 지표"}>
      <div className="market-r02-index-top">
        <span>{name}</span>
        {(!commonDate || indexDate !== commonDate) && <small>지수 {formatDate(indexDate)}</small>}
      </div>
      <div className="market-r02-index-value">
        <strong>{number(point.close)}</strong>
        <span className={rateClass(point.change_rate)}>{signedRate(point.change_rate)}</span>
      </div>
      <Sparkline points={history} />
      <div className="market-r02-index-breadth">
        {ready && session.breadth ? <>
          <span>상승 <b className="positive">{number(session.breadth.up)}</b></span>
          <span>하락 <b className="negative">{number(session.breadth.down)}</b></span>
          <span>보합 <b>{number(session.breadth.flat)}</b></span>
        </> : <span>종목 자료 확인 필요</span>}
      </div>
      {(!commonDate || stockDate !== commonDate) && <small className="market-r02-local-date">종목 {formatDate(stockDate)}</small>}
      {session?.fallback_used && !commonDate && <small className="market-r02-local-date">이전 확정일 참고</small>}
    </article>
  );
}

export default function MarketOverviewWorkspace({
  dashboard,
  loading,
  error,
  macroReference,
  macroReferenceLoading,
  macroReferenceError,
  onReload,
  onNavigate,
  onOpenPerformance,
  onOpenHolding,
  onMarketScan,
}: Props) {
  const aligned = Boolean(dashboard?.data_freshness.kospi_data_date
    && dashboard.data_freshness.kospi_data_date === dashboard.data_freshness.kosdaq_data_date);
  const aggregateAvailable = Boolean(dashboard && aligned
    && (dashboard.data_freshness.aggregate_available ?? dashboard.market.breadth.total > 0));
  const commonDate = aggregateAvailable ? dashboard?.data_date ?? null : null;
  const breadth = aggregateAvailable ? dashboard?.market.breadth : undefined;
  const fallback = dashboard?.data_freshness.status === "FALLBACK";
  const upPercent = breadth?.total ? (breadth.up / breadth.total) * 100 : 0;
  const downPercent = breadth?.total ? (breadth.down / breadth.total) * 100 : 0;
  const macroHorizons = new Map(
    (macroReference?.reference_diagnostic?.horizons ?? []).map((item) => [
      item.feature_id,
      item,
    ]),
  );
  const macroValue = (featureId: MacroReferenceFeatureId) =>
    macroHorizons.get(featureId)?.current_feature_value ?? null;
  const macroDate =
    macroReference?.reference_diagnostic?.source?.current_observation_date ?? null;

  return (
    <section className="market-overview-workspace" aria-label="시장 현황">
      <header className="market-overview-head market-r02-head">
        <div className="reading-title"><h1>오늘의 투자 현황</h1><ReadingSwitch/></div>
        <div className="date-box market-r02-date">
          <strong>{commonDate ? formatDate(commonDate) + " 확정 일봉" : dashboard ? "시장별 기준일" : "기준일 미확인"}</strong>
          {dashboard && !aggregateAvailable && <small>KOSPI {formatDate(dashboard.data_freshness.kospi_data_date)} · KOSDAQ {formatDate(dashboard.data_freshness.kosdaq_data_date)}</small>}
          {fallback && <small>요청일 {formatDate(dashboard?.data_freshness.requested_date)} 자료 미확인</small>}
          {dashboard && <MoreInfo className="market-r02-source">
            <summary>기준일·출처</summary>
            <p>{dashboard.data_freshness.message}</p>
            {dashboard.data_freshness.retry_note && <p>{dashboard.data_freshness.retry_note}</p>}
            {(["KOSPI","KOSDAQ"] as const).map(market => {
              const session = dashboard.market_sessions?.[market];
              return <p key={market}>{market} · {session?.source ?? "KRX"} · 지수 {formatDate(session?.index_date ?? dashboard.indices[market === "KOSPI" ? "kospi" : "kosdaq"].date)} · 종목 {formatDate(session?.stock_date)}{session?.fallback_used ? " · 이전 확정일" : ""}</p>;
            })}
            <p>조회·분석·성과 검증 전용이며 증권사 주문을 전송하지 않습니다.</p>
          </MoreInfo>}
        </div>
      </header>

      <section className="market-overview-next market-r02-actions" aria-label="다음 작업">
        <div><strong>추천 후보 찾기</strong></div>
        <nav aria-label="시장별 후보 찾기">
          <button type="button" className="market-overview-primary" onClick={() => onMarketScan ? onMarketScan({scope:"ALL",referenceDate:commonDate}) : onNavigate("scanner")}><TabIcon name="scanner"/>전체 후보 찾기</button>
          {onMarketScan && <>
            <button type="button" onClick={() => onMarketScan({scope:"KOSPI",referenceDate:dashboard?.data_freshness.kospi_data_date ?? null})}>KOSPI 후보 찾기</button>
            <button type="button" onClick={() => onMarketScan({scope:"KOSDAQ",referenceDate:dashboard?.data_freshness.kosdaq_data_date ?? null})}>KOSDAQ 후보 찾기</button>
          </>}
        </nav>
      </section>
      <TodayInvestmentOverview commonDate={commonDate} marketLoading={loading}
        onOpenPerformance={onOpenPerformance} onOpenHolding={onOpenHolding} onOpenHoldings={()=>onNavigate("holdings")} onMarketReload={onReload}/>
      <GainersReview/>

      {loading && <div className="market-r02-state" role="status">{dashboard ? "갱신 중 · 마지막 조회 결과" : "시장 자료 조회 중"}</div>}
      {error && (
        <div className="market-r02-state market-r02-error" role="alert">
          <strong>{dashboard ? "조회 실패 · 이전 결과" : "시장 자료 조회 실패"}</strong>
          <button type="button" onClick={onReload}>다시 조회</button>
          <details><summary>오류 상세</summary><p>{error}</p></details>
        </div>
      )}

      {dashboard && (
        <>
          {!aggregateAvailable && <div className="market-r02-state" role="status">
            <strong>통합 시장 비교 보류</strong>
            <span>{aligned ? "일부 종목·지수 자료 부족" : "시장별 기준일 다름"}</span>
          </div>}
          <section className="market-r02-board" aria-label="핵심 시장 지표">
            <IndexCard name="KOSPI" point={dashboard.indices.kospi} history={dashboard.history.kospi}
              session={dashboard.market_sessions?.KOSPI} basisDate={dashboard.data_freshness.kospi_data_date} commonDate={commonDate} />
            <IndexCard name="KOSDAQ" point={dashboard.indices.kosdaq} history={dashboard.history.kosdaq}
              session={dashboard.market_sessions?.KOSDAQ} basisDate={dashboard.data_freshness.kosdaq_data_date} commonDate={commonDate} />
            <div className="market-r02-condition">
              <div><small>시장 상태</small><strong>{aggregateAvailable ? dashboard.market.regime : "판단 보류"}</strong><span>{aggregateAvailable ? `상승 종목 ${(dashboard.market.breadth.up_ratio * 100).toFixed(1)}%` : "동일 거래일 자료 필요"}</span></div>
              {aggregateAvailable && <div className="breadth-bar" aria-label="상승 하락 종목 비중">
                <div className="breadth-up" style={{ width: `${upPercent}%` }} />
                <div className="breadth-flat" style={{ width: `${Math.max(0, 100 - upPercent - downPercent)}%` }} />
                <div className="breadth-down" style={{ width: `${downPercent}%` }} />
              </div>}
              <div><small>변동성</small><strong>{aggregateAvailable ? dashboard.market.volatility_proxy : "확인 불가"}</strong><span>{aggregateAvailable ? `평균 절대 등락 ${dashboard.market.breadth.avg_abs_change_rate.toFixed(2)}%` : "자료 확인 전"}</span></div>
            </div>
          </section>
          <MoreInfo className="market-r02-details">
            <summary>시장 상세 자료 <small>시장 폭 · 업종 · 거래대금 · 거시 참고</small></summary>
          <section className="dashboard-grid">
            {aggregateAvailable && <>
            <article className="panel market-panel">
              <div className="panel-head">
                <div>
                  <span className="panel-kicker">MARKET BREADTH</span>
                  <h2>시장 폭</h2>
                </div>
                <span className="source-chip">KRX 공식 데이터</span>
              </div>
              <div className="breadth-stats">
                <div><strong className="positive">{number(breadth?.up)}</strong><span>상승</span></div>
                <div><strong>{number(breadth?.flat)}</strong><span>보합</span></div>
                <div><strong className="negative">{number(breadth?.down)}</strong><span>하락</span></div>
              </div>
              <div className="breadth-bar" aria-label="상승 하락 종목 비중">
                <div className="breadth-up" style={{ width: `${upPercent}%` }} />
                <div className="breadth-flat" style={{ width: `${Math.max(0, 100 - upPercent - downPercent)}%` }} />
                <div className="breadth-down" style={{ width: `${downPercent}%` }} />
              </div>
              <p className="muted">총 {number(breadth?.total)}개 종목의 당일 등락률을 집계한 값입니다.</p>
            </article>

            <article className="panel group-panel">
              <div className="panel-head">
                <div>
                  <span className="panel-kicker">RELATIVE STRENGTH</span>
                  <h2>강한 업종 / 지수</h2>
                </div>
              </div>
              <div className="group-list">
                {dashboard.strong_groups.map((group, index) => (
                  <div className="group-row" key={`${group.name}-${index}`}>
                    <span className="rank">{index + 1}</span>
                    <div><strong>{group.name ?? "-"}</strong><small>{group.kind} · {group.class ?? "KRX"}</small></div>
                    <b className="positive">{signedRate(group.change_rate)}</b>
                  </div>
                ))}
                {dashboard.strong_groups.length === 0 && <p className="muted">양(+)의 업종/지수 그룹이 없습니다.</p>}
              </div>
            </article>

            <article className="panel turnover-panel">
              <div className="panel-head">
                <div>
                  <span className="panel-kicker">TURNOVER</span>
                  <h2>거래대금 상위 종목</h2>
                </div>
                <span className="source-chip">KOSPI + KOSDAQ</span>
              </div>
              <div className="table-wrap" role="region" aria-label="거래대금 상위 표" tabIndex={0}>
                <table>
                  <thead><tr><th>순위</th><th>종목</th><th>시장</th><th>확정 종가</th><th>등락률</th><th>거래대금</th></tr></thead>
                  <tbody>
                    {dashboard.top_turnover.map((row, index) => (
                      <tr key={`${row.code}-${index}`}>
                        <td>{index + 1}</td>
                        <td><strong>{row.name ?? row.code}</strong><small>{row.code}</small></td>
                        <td>{row.market ?? "-"}</td>
                        <td>{number(row.close, "원")}</td>
                        <td className={rateClass(row.change_rate)}>{signedRate(row.change_rate)}</td>
                        <td>{compactMoney(row.trade_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>

            </>}
            <article className="panel summary-panel">
              <div className="panel-head">
                <div>
                  <span className="panel-kicker">RULE-BASED SUMMARY</span>
                  <h2>현재 상황 요약</h2>
                </div>
                <span className="source-chip purple">규칙 기반</span>
              </div>
              <div className="summary-copy">
                <strong>{aggregateAvailable ? dashboard.market.regime : "통합 판단 보류"}</strong>
                <p>{aggregateAvailable ? dashboard.summary : "같은 거래일의 종목과 지수 자료를 확인할 때까지 통합 시장 폭·업종·거래대금 순위를 표시하지 않습니다."}</p>
              </div>

              <section className="macro-reference-inline" aria-label="미국 10년물 금리 참고">
                <div className="macro-reference-head">
                  <div>
                    <span>금리 참고</span>
                    <strong>미국 10년물 최근 변화</strong>
                  </div>
                  {macroDate && <small>금리 데이터 기준 {formatDate(macroDate)}</small>}
                </div>

                {macroReferenceLoading ? (
                  <p className="macro-reference-state">금리 참고 데이터를 확인하는 중입니다.</p>
                ) : macroReferenceError || !macroReference?.reference_diagnostic ? (
                  <p className="macro-reference-state">{macroReferenceError ?? "금리 참고 데이터가 아직 준비되지 않았습니다."}</p>
                ) : (
                  <>
                    <div className="macro-reference-values">
                      <div>
                        <span>1관측 변화</span>
                        <strong>{formatBasisPoint(macroValue("delta_bp_1obs"))}</strong>
                      </div>
                      <div>
                        <span>5관측 변화</span>
                        <strong>{formatBasisPoint(macroValue("delta_bp_5obs"))}</strong>
                      </div>
                      <div>
                        <span>10관측 변화</span>
                        <strong>{formatBasisPoint(macroValue("delta_bp_10obs"))}</strong>
                      </div>
                    </div>
                    <p className="macro-reference-note">
                      관측 변화량을 참고용으로 표시합니다. 급등 여부를 판정하는 기준은 아직 확정되지 않았습니다.
                    </p>
                  </>
                )}
              </section>
            </article>
          </section>
          <div className="market-r02-secondary-actions"><button type="button" onClick={() => onNavigate("analysis")}>종목 분석</button><button type="button" onClick={() => onNavigate("holdings")}>내 종목 관리</button></div>
          </MoreInfo>
        </>
      )}
    </section>
  );
}
