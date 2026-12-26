import { MoreInfo } from "./ReadingMode";
import { ModelReview } from "./OutlookReview";
import { record, type Prediction } from "../services/outlookLedger";
import { useEffect, useState } from "react";
import { fetchStockChart, type StockChartResponse } from "../services/api";
import { readBudget } from "../services/seedPlan";
import { profitOutlook, requiredProfitBars } from "../services/profitOutlook";
import { ProfitSummary } from "./ProfitOutlook";
import { confirmedCloses, forecast, horizons, minSamples, type Horizon, type PriceBasis } from "../services/priceOutlook";
import "./priceOutlook.css";

export const won = (n: number) => Math.round(n).toLocaleString("ko-KR") + "원";

export default function PriceOutlook({ basis, fee=readBudget().fee, requested, prepare, preparing }: {
  basis: PriceBasis; fee?: number; requested?: {days:Horizon}; prepare?:(days:Horizon)=>void; preparing?:boolean;
}) {
  const { code, market, data_date, current_price } = basis;
  const [days, setDays] = useState<Horizon>(requested?.days ?? 5);
  const [chart,setChart]=useState<StockChartResponse|null>(null);
  useEffect(()=>{if (requested) setDays(requested.days);},[requested]);
  const [retry, setRetry] = useState(0);
  const [closes, setCloses] = useState<number[] | null>();
  const [saved, setSaved] = useState<string|Prediction[]>("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setSaved("");
    setCloses(undefined);
    setChart(null);
    const timer = window.setTimeout(() => {
      fetchStockChart(code, market, "3y").then(chart => {
        if (cancelled) return;
        const source = { code, market, data_date, current_price };
        const history = confirmedCloses(chart, source);
        setCloses(history);
        setChart(chart);
        if (history) {
          try {
            const rows = record(chart, source, history, fee);
            setSaved(data_date!==chart.to_date ? "과거 기준일 조회 · 새 채점 대상에서 제외"
              : rows.filter(p=>p.market===market && p.code===code && p.date===data_date));
          } catch { setSaved("브라우저에 예측을 저장하지 못했어요."); }
        }
      }).catch(() => { if (!cancelled) setFailed(true); });
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [code, market, data_date, current_price, retry, fee]);

  const entry=Array.isArray(saved) && saved.find(p=>p.days===days);
  const notice=typeof saved==="string" ? saved : !entry ? "" : entry.excluded
    ?? (entry.profit && entry.profit.fee!==fee ? "성적표는 최초 비용 "+entry.profit.fee+"%로 채점해요."
      : "최초 예측 저장 · 오늘에서 채점");
  const view = closes && forecast(closes, days);
  const profit = chart && closes ? profitOutlook(chart,basis,days,fee) : null;
  const available = chart?.bars.filter(b=>b.date<=data_date).length ?? 0;
  const prepareButton = prepare && <button type="button" disabled={preparing} onClick={()=>prepare(days)}>
    {preparing?"준비 중…":"3년 일봉 준비 및 재분석"}</button>;
  return (
    <section className="price-outlook" aria-label="주가 예측">
      <div className="outlook-head">
        <strong>주가 예측</strong>
        <div role="group" aria-label="예측 기간">
          {horizons.map(n => <button type="button" key={n} aria-pressed={days === n}
            onClick={() => setDays(n)}>{n}거래일</button>)}
        </div>
      </div>
      <div role="status">
        {failed || closes === null ? <p>
          {failed ? "저장된 일봉을 불러오지 못했어요." : "종목, 기준일 종가 또는 일봉 연속성을 확인할 수 없어요."}
          {" "}종목 분석에서 일봉을 확인하세요. <button type="button" onClick={() => setRetry(n => n + 1)}>다시 조회</button> {prepareButton}
        </p> : !closes ? <p>저장된 일봉 확인 중…</p> : <>
          <small>{data_date} 종가 {won(current_price!)} 기준 · {days}거래일 뒤</small>
          <ProfitSummary view={profit} days={days} fee={fee}/>
          {!profit?.estimate && <p>수익 추정에 필요한 일봉 최소 {requiredProfitBars(days)}개 · 저장 {available}개
            {available<756 && (prepareButton || " · 종목 찾기에서 3년 일봉을 준비하세요.")}</p>}
          {notice && <small className="profit-saved">{notice}</small>}
          {!view ? <p>{days}거래일 종가 예측에 필요한 연속 일봉 {days * minSamples + 1}개 중 {closes.length}개가 있어요.</p> : <>
          <div className="outlook-numbers">
            <div><small>예상 종가</small><strong>{won(view.estimate)} <em>{view.change > 0 ? "+" : ""}{view.change.toFixed(2)}%</em></strong></div>
            <div><small>과거 변동 기준 범위</small><strong>{won(view.low)} ~ {won(view.high)}</strong></div>
          </div>
          <small>과거 {view.count}개 구간 · 실제 가격은 범위를 벗어날 수 있어요.</small>
          {view.trials < 10 && <p>과거 검증 {view.trials}회 · 오차를 판단할 표본이 적어요.</p>}
          {view.error!==null && view.flatError!==null && view.error>=view.flatError && <p>과거에는 종가 유지 가정보다 오차가 작지 않았어요.</p>}
          <ModelReview key={days} basis={basis} days={days}/>
          <MoreInfo>
            <summary>계산 근거와 과거 오차</summary>
            <p>최대 1년의 저장 일봉을 기준일부터 {days}거래일씩 겹치지 않게 나눴어요. 구간 수익률의 중앙값과 하위 20%, 80% 지점을 기준 종가에 적용했어요.</p>
            {view.error !== null && view.flatError !== null
              ? <p>처음 {minSamples}개 구간부터 그때까지의 자료로 다음 구간을 예측했어요. {view.trials}회 평균 절대 백분율 오차는 {view.error.toFixed(2)}%, 종가가 그대로라고 가정하면 {view.flatError.toFixed(2)}%예요. 낮을수록 실제 종가에 가까워요.</p>
              : <p>과거 오차를 비교할 구간이 더 필요해요.</p>}
            <p>거래 정지, 주식 분할, 공시 등은 별도로 보정하지 않아요. 탐색 순위와 목표가 계산에는 쓰지 않아요.</p>
          </MoreInfo>
          </>}
        </>}
      </div>
    </section>
  );
}

export function StockOutlook({ basis }: { basis: PriceBasis }) {
  const [open, setOpen] = useState(false);
  return <details className="stock-outlook" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>주가 예측 · 5 / 10 / 20거래일</summary>
    {open && <PriceOutlook key={[basis.market, basis.code, basis.data_date, basis.current_price].join("/")} basis={basis} />}
  </details>;
}
