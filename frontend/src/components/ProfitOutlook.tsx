import { useEffect, useState } from "react";
import { fetchStockChart, type ScannerCandidate, type StockChartResponse } from "../services/api";
import type { Allocation } from "../services/seedPlan";
import { horizons, confirmedCloses, type Horizon } from "../services/priceOutlook";
import { profitOutlook, minimumBlocks, type ProfitView } from "../services/profitOutlook";
import { record } from "../services/outlookLedger";
import { MoreInfo } from "./ReadingMode";
import { compactCandidateStatus } from "./scannerDecisionPresentation";
import TabIcon from "./TabIcon";

const rate=(n:number)=> (n>0?"+":"")+n.toFixed(2)+"%";
const probability=(p:number)=> p<.01 ? "1% 미만" : p>.99 ? "99% 초과" : Math.round(100*p)+"%";

export function ProfitSummary({view,days,fee}:{view:ProfitView|null;days:Horizon;fee:number}) {
  if (!view?.estimate) return <p className="profit-muted">
    수익 확률 추정 보류 · {view ? "유효 구간 "+view.count+" / "+minimumBlocks+"개" : "연속 시세 확인 필요"}
  </p>;
  const estimate=view.estimate;
  return <div className="profit-summary">
    <div className="profit-grid">
      <div><span>비용 후 수익 확률 <small>추정</small></span>
        <strong>{probability(estimate.probability)}</strong>
        <div className="profit-track" aria-hidden="true"><i style={{width:(100*estimate.probability)+"%"}}/></div>
      </div>
      <div><span>기대수익률</span><strong>{estimate.expected===undefined?"근거 부족":rate(estimate.expected)}</strong>
        <small>수익 {view.wins} / {view.count}회 · 과거 평균 {rate(view.mean!)}</small>
      </div>
      <div><span>손실 시 평균</span><strong>{view.averageLoss===null?"—":rate(view.averageLoss)}</strong>
        <small>최저 {rate(view.worst!)}</small>
      </div>
    </div>
    <small>다음 시가 → {days}거래일째 종가 · 왕복 {fee}% 가정</small>
    {estimate.expected!==undefined && estimate.expected<=0
      ? <p className="profit-warn">비용을 빼면 기대수익률이 0% 이하예요.</p>
      : view.mean!<=0 && <p className="profit-warn">과거에는 비용을 빼면 평균 수익이 남지 않았어요.</p>}
    <MoreInfo><summary>확률 계산과 검증 · {estimate.method==="trend"?"추세 반영":"기본 빈도"}</summary>
      {estimate.expected!==undefined ? <p>수익 확률에 이익 평균 {rate(view.avgWin!)}을, 나머지 확률에 본전·손실 평균 {rate(view.avgOther!)}을 곱해 더해요. 추세 반영 시 두 평균도 전체 기록과 섞어 보정해요.</p>
        : <p>수익이 난 구간과 그렇지 않은 구간이 모두 있어야 기대수익률을 표시해요.</p>}
      <p>이 종목의 최대 3년치 일봉에서 보유 기간이 겹치지 않는 구간을 사용했어요. 시세 단절·거래량 부족 등으로 {view.skipped}개를 제외했어요. 과거 추천의 승률과는 달라요.</p>
      <p>수익 횟수에 1, 전체 횟수에 2를 더해 기본 확률을 구해요. 최근 20거래일의 등락 방향이 같은 {view.matched}개 구간은 기본 확률을 8회분 섞어 보정해요.</p>
      <p>앞선 구간으로 다음 구간을 예측한 검증 {view.trials}회. 20회 이상 검증하고 상승·비상승 구간이 각각 8개 이상이며 수익이 난 경우와 그렇지 않은 경우가 모두 있을 때, 전체와 최근 절반에서 모두 오차가 줄어야 추세를 반영해요.</p>
      {view.baseScore!==null && view.trendScore!==null && <p>브라이어 점수 · 기본 {view.baseScore.toFixed(3)} / 추세 {view.trendScore.toFixed(3)}. 낮을수록 확률 예측 오차가 작아요.</p>}
      <p>종가 청산만 가정해요. 손절·목표가, 체결 오차, 기업행동은 반영하지 않아요. 미래 수익이나 실제 체결을 보장하지 않아요.</p>
    </MoreInfo>
  </div>;
}

type Props={rows:ScannerCandidate[];fee:number;allocation:Allocation|null;onOpen:(row:ScannerCandidate,days:Horizon)=>void};
type Item={chart:StockChartResponse} | {failed:true};

// Only expanded rows trigger local reads. Two workers bound SQLite load even
// when the user asks to compare a long list. Never start data collection.
export function CandidateOutlook({rows,fee,onOpen,allocation}:Props) {
  const [open,setOpen]=useState(false);
  const [days,setDays]=useState<Horizon>(5);
  const [limit,setLimit]=useState(5);
  const [items,setItems]=useState<Record<string,Item>>({});
  const [storageError,setStorageError]=useState(false);
  const key=(row:ScannerCandidate)=>[row.market,row.code,row.data_date,row.current_price].join("/");
  useEffect(()=>{
    if (!open) return;
    let cancelled=false;
    const queue=rows.slice(0,limit).filter(row=>!items[key(row)]);
    async function worker() {
      while (!cancelled && queue.length) {
        const row=queue.shift()!;
        let item:Item;
        try {
          const chart=await fetchStockChart(row.code,row.market,"3y");
          if (cancelled) return;
          const history=confirmedCloses(chart,row);
          if (!history) throw Error();
          try { record(chart,row,history,fee); } catch { setStorageError(true); }
          item={chart};
        } catch { item={failed:true}; }
        if (!cancelled) setItems(previous=>({...previous,[key(row)]:item}));
      }
    }
    void worker();
    void worker();
    return ()=>{cancelled=true;};
  },[open,rows,limit,fee]);

  return <details className="profit-compare" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><TabIcon name="series"/>후보 수익성 비교</summary>
    {open && <>
      <div className="outlook-head"><div role="group" aria-label="후보 수익성 비교 기간">
        {horizons.map(n=><button key={n} type="button" aria-pressed={days===n} onClick={()=>setDays(n)}>{n}거래일</button>)}
      </div><small>다음 시가 → {days}거래일째 종가 · 왕복 {fee}% 가정</small></div>
      <div className="profit-row profit-columns"><span>종목</span><span>수익 확률</span><span>기대수익률</span><span>{allocation?"수량·손절액":"평균 손실"}</span></div>
      {rows.slice(0,limit).map(row=>{
        const item=items[key(row)];
        const pos=allocation?.positions.find(p=>p.row===row);
        const result=item && "chart" in item
          ? profitOutlook(item.chart,row,days,fee) : null;
        return <button type="button" className="profit-row" key={key(row)} onClick={()=>onOpen(row,days)}>
          <span>{row.name}<small>{row.code} · {compactCandidateStatus(row)}</small></span>
          {result?.estimate ? <>
            <b>{probability(result.estimate.probability)}</b>
            <span>{result.estimate.expected===undefined ? <>—<small>과거 {rate(result.mean!)}</small></> : rate(result.estimate.expected)}</span>
          </> : <span className="profit-unavailable">{!item?"확인 중…":"failed" in item?"시세 확인 필요":"자료 부족"}</span>}
          <span>{allocation ? pos ? <>{pos.shares.toLocaleString("ko-KR")}주<small>{pos.loss.toLocaleString("ko-KR")}원</small></> : "미배분"
            : result?.estimate && result.averageLoss!==null ? rate(result.averageLoss) : "—"}</span>
        </button>;
      })}
      {rows.length>limit && <button type="button" className="profit-more" onClick={()=>setLimit(n=>n+5)}>다음 {Math.min(5,rows.length-limit)}개 비교</button>}
      <small>과거 시세 기반 추정 · 종목을 눌러 근거 확인{allocation && " · 수량은 기준일 종가 기준"}</small>
      {storageError && <p role="alert">이 브라우저에 일부 예측을 저장하지 못했어요.</p>}
    </>}
  </details>;
}
