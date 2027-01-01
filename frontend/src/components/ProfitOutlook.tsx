import {strategyLabel} from "../services/strategyLabels";
import {gateText} from "../services/decisionEvidence.ts";
import { useState } from "react";
import { type ScannerCandidate } from "../services/api";
import type { screenAllocation } from "../services/candidateScreen";
import type { useCandidateScreen } from "./useCandidateScreen";
import { horizons, type Horizon } from "../services/priceOutlook";
import { requiredProfitBars, minimumBlocks, type ProfitView } from "../services/profitOutlook";

import { MoreInfo } from "./ReadingMode";
import { compactCandidateStatus } from "./scannerDecisionPresentation";
import TabIcon from "./TabIcon";
import ScannerDartDisclosure from "./ScannerDartDisclosure";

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
      {view.withoutBest!==null && <p>최고 수익 구간 1개 제외 시 비용 후 평균 {rate(view.withoutBest)}</p>}
      <p>수익 횟수에 1, 전체 횟수에 2를 더해 기본 확률을 구해요. 최근 20거래일의 등락 방향이 같은 {view.matched}개 구간은 기본 확률을 8회분 섞어 보정해요.</p>
      <p>앞선 구간으로 다음 구간을 예측한 검증 {view.trials}회. 20회 이상 검증하고 상승·비상승 구간이 각각 8개 이상이며 수익이 난 경우와 그렇지 않은 경우가 모두 있을 때, 전체와 최근 절반에서 모두 오차가 줄어야 추세를 반영해요.</p>
      {view.baseScore!==null && view.trendScore!==null && <p>브라이어 점수 · 기본 {view.baseScore.toFixed(3)} / 추세 {view.trendScore.toFixed(3)}. 낮을수록 확률 예측 오차가 작아요.</p>}
      <p>종가 청산만 가정해요. 손절·목표가, 체결 오차, 기업행동은 반영하지 않아요. 미래 수익이나 실제 체결을 보장하지 않아요.</p>
    </MoreInfo>
  </div>;
}

type Props={
  rows:ScannerCandidate[];
  additional:Set<ScannerCandidate>;
  fee:number;
  screen:ReturnType<typeof useCandidateScreen>;
  review:ReturnType<typeof screenAllocation>|null;
  excluded:Set<string>;
  onExclude:(code:string)=>void;
  onOpen:(row:ScannerCandidate,days:Horizon)=>void;
};

function Evidence({row}:{row:ScannerCandidate}){
  const history=row.historical_evidence;
  if(!history?.verified || !history.sample_sufficient || history.win_rate_pct==null)
    return <small>전략 승률 근거 부족</small>;
  return <small>전략 승률 {history.win_rate_pct.toFixed(1)}% · {history.sample_count}건
    {history.exit_counts && <> · 손절 {history.exit_counts.stop} / 1차 목표 {history.exit_counts.target1}건</>}</small>;
}

function AlternativeEvidence({row,fee}:{row:ScannerCandidate;fee:number}) {
  const comparison=row.historical_evidence?.strategy_comparison;
  if(!comparison)return null;
  const labels:Record<string,string>={
    NO_ELIGIBLE_ALTERNATIVE:"현재 조건·위험을 통과한 다른 전략 없음",
    NO_TRAIN_CANDIDATE:"앞선 기간의 비용 후 근거 부족",
    BASELINE_TRAIN_BETTER:"기존 전략의 앞선 기간 근거가 더 나음",
    COMPARISON_INSUFFICIENT:"비교 표본 부족",
    CHECK_NOT_FAVORABLE:"최근 기간에서 개선 확인 안 됨",
    RESEARCH_FAVORABLE:"추가 검증 가치 있음 · 추천 미반영",
    COMPARISON_INCOMPLETE:"일부 전략 검증 실패 · 판단 보류",
  };
  const supported=comparison.arms[0]?.train.cost_cases.some(c=>Math.abs(c.cost_pct-fee)<1e-6);
  const cost=supported?fee:comparison.stress_cost_pct;
  const value=(period:typeof comparison.arms[number]["train"])=>{
    const mean=period.cost_cases.find(c=>Math.abs(c.cost_pct-cost)<1e-6)?.mean_net_pct;
    return mean==null?"자료 없음":rate(mean);
  };
  return <details>
    <summary>{row.name} · {labels[comparison.status]??"추가 검증 필요"}</summary>
    {comparison.proposed&&<p>앞선 기간에서 선정: {strategyLabel(comparison.proposed)} (모의)</p>}
    <small>앞선 기간 / 최근 1년 · 왕복 {cost}% {supported?"가정":"고정 비교 가정"} · 선정 기준은 왕복 {comparison.stress_cost_pct}% 및 최고 수익 1건 제외</small>
    {comparison.arms.map(arm=><div key={arm.strategy}>
      <strong>{strategyLabel(arm.strategy)}{arm.strategy===comparison.primary?" (기존)":""}</strong>
      <small> · 앞선 {value(arm.train)} ({arm.train.sample_count}/{arm.train.minimum_sample}건)
      · 최근 {value(arm.check)} ({arm.check.sample_count}/{arm.check.minimum_sample}건)
      {arm.check.median_holding_days!=null?" · 최근 보유 중앙값 "+arm.check.median_holding_days+"일":""}
      {(!arm.train.usable||!arm.check.usable)?" · 검증 근거 부족":""}</small>
    </div>)}
    {!!comparison.omitted_count&&<small>비교 제한 또는 실패 {comparison.omitted_count}개</small>}
  </details>;
}

export function CandidateOutlook({rows,additional,fee,onOpen,screen,review,excluded,onExclude}:Props) {
  const [days,setDays]=useState<Horizon>(5);
  const [disclosure,setDisclosure]=useState<string>();
  const {expanded,setExpanded,findings,storageError,reload}=screen;
  const shown=new Set(rows);
  const order=review?review.ordered.map(r=>r.row).filter(r=>shown.has(r)):rows;
  const selected=review?.plan?.positions??[];
  const shadow=review?.shadowPlan?.positions??[];
  const reasons=review?Object.entries(review.ordered.reduce<Record<string,number>>((a,r)=>{
    const key=review.reasons.get(r.row)??"미확인";a[key]=(a[key]??0)+1;return a;
  },{})).sort((a,b)=>b[1]-a[1]):[];
  const unfinished=review?.ordered.filter(r=>review.actions.get(r.row)==="분석 미완료")??[];
  const needsChart=unfinished.find(r=>!additional.has(r.row) && r.reason==="시세 확인 필요");
  const needsRetry=unfinished.some(r=>["조회 실패","시세 확인 필요"].includes(r.reason));
  const waiting=rows.some(r=>!findings.has(r));
  const incomplete=rows.some(r=>typeof findings.get(r)==="string");
  const missing=rows.filter(r=>{
    const item=findings.get(r);
    return item && (typeof item==="string" || !item[days]?.estimate);
  });

  return <>
    {review && <section className="profit-picks" aria-label="배분 검토" aria-live="polite">
      <div className="profit-title">
        <strong><TabIcon name="series"/> {review.pending?"수익성 비교 중":selected.length?"매수 검토 "+selected.length+"종목":unfinished.length?
          "매수 검토 0개 · 자료 확인 불가 "+unfinished.length+"개 · 현금 유지":"매수 검토 0개 · 현금 유지"}</strong>
        <small>일봉 기준 · 5일과 10일 모두 검증</small>
      </div>
      {selected.map(({row,shares})=>{
        const data=findings.get(row);
        if(!data||typeof data==="string")return null;
        return <button className="profit-pick" type="button" key={row.code} onClick={()=>onOpen(row,5)}>
          <strong>{additional.has(row) && "추가 · "}{row.name} · {shares}주</strong>
          <span>5일 {rate(data[5]!.estimate!.expected!)}</span><span>10일 {rate(data[10]!.estimate!.expected!)} ›</span>
        </button>;
      })}
      {!review.pending && !selected.length && <div className="review-next">
        {needsRetry && <button type="button" onClick={reload}>실패 자료 재확인</button>}
        {needsChart && <button type="button" onClick={()=>onOpen(needsChart.row,needsChart.reason.startsWith("10")?10:5)}>
          {needsChart.row.name} 일봉 확인 ›</button>}
        <button type="button" onClick={()=>setExpanded(!expanded)}>{expanded?"비교 접기":"종목별 이유 보기"}</button>
      </div>}
      {!review.pending&&<details className="profit-guide"><summary>이번 판단 이유 · {review.ordered.length}개 비교</summary>
        {reasons.map(([reason,n])=><div key={reason}><small>{reason} {n}개</small></div>)}
        <p>전략 조건과 매수 적격성은 별개예요. 5·10일은 고정 보유 수익이며 실제 전략 청산 결과와 달라요.</p>
      </details>}
      {!review.pending&&<details className="profit-guide"><summary>전략별 실제 매매 규칙 비교 · 모의 {shadow.length}개</summary>
        <small>현재 추천에 반영하지 않아요. 기존 청산 기록의 비용 후 평균을 비교하며 독립 성과 검증 전입니다.</small>
        {shadow.map(p=><div key={p.row.code}>{p.row.name} · 모의 {p.shares}주 · 과거 평균 {rate(review.audits.get(p.row)!.shadow!.mean_net_pct!)}</div>)}
        {!shadow.length&&<p>양수 근거가 있는 적격 사례가 없거나 저장된 전략 자료가 부족해요.</p>}
      </details>}
      {!review.pending&&<details className="profit-guide"><summary>대체 전략 검증 · 연구 전용</summary>
        <p>현재 조건과 위험 기준을 통과한 최대 2개 대체 전략을 기존 전략과 비교해요. 실제 매매 규칙으로 모의 계산하지만, 추천을 바꾸지는 않아요.</p>
        <small>최근 1년은 전략 선택에 사용하지 않아요. 현재 후보를 대상으로 한 과거 비교라 독립적인 미래 성과 검증은 아니에요.</small>
        {rows.filter(row=>row.historical_evidence?.strategy_comparison).map(row=>
          <AlternativeEvidence key={row.market+row.code} row={row} fee={fee}/>)}
        {!rows.some(row=>row.historical_evidence?.strategy_comparison)&&<p>새 탐색 또는 3년 일봉 준비가 필요해요.</p>}
      </details>}
      {!!selected.length && <small>비용 후 기대수익률 · 현재 진입가와 공시는 별도 확인</small>}
    </section>}
    <details className="profit-compare" open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}>
      <summary><TabIcon name="series"/>후보 수익성 비교{review&&" · 배분 이유"}</summary>
      {expanded && <>
        <div className="outlook-head"><div role="group" aria-label="후보 수익성 비교 기간">
          {horizons.map(n=><button key={n} type="button" aria-pressed={days===n} onClick={()=>setDays(n)}>{n}거래일</button>)}
        </div><small>다음 시가 → {days}거래일째 종가 · 왕복 {fee}%</small></div>
        {review&&<small>배분 기준은 5·10일로 고정돼요.</small>}
        <div className="profit-row profit-columns"><span>종목</span><span>수익 확률</span><span>기대수익률</span><span>{review?"수량·손절액":"평균 손실"}</span></div>
        {order.map(row=>{
          const item=findings.get(row);
          const pos=selected.find(p=>p.row===row);
          const result=item && typeof item!=="string"?item[days]:null;
          const reason=review?.reasons.get(row);
          return <div key={row.market+row.code} className="profit-item">
            <button type="button" className="profit-row" onClick={()=>onOpen(row,days)}>
              <span>{row.name}<small>{additional.has(row) && "추가 · "}{row.code} · {compactCandidateStatus(row)}</small></span>
              {result?.estimate ? <>
                <b>{probability(result.estimate.probability)}</b>
                <span className={result.estimate.expected===undefined?"":result.estimate.expected<0.005?"profit-loss":"profit-plus"}>
                  {result.estimate.expected===undefined ? <>—<small>과거 {rate(result.mean!)}</small></> : rate(result.estimate.expected)}
                </span>
              </> : <span className="profit-unavailable">{!item?"확인 중…":item==="failed"?"조회 실패":item==="missing"?"시세 확인 필요":"자료 부족"}</span>}
              <span>{review ? pos ? <>{pos.shares.toLocaleString("ko-KR")}주<small>{pos.loss.toLocaleString("ko-KR")}원</small></> : review.actions.get(row)
                : result?.estimate && result.averageLoss!==null ? rate(result.averageLoss) : "—"}</span>
            </button>
            {review&&<div className="profit-reason">
              <div><b className={pos?"profit-plus":""}>{reason}</b>
                <details><summary>심사 기준과 실제 계산값</summary>
                  {review.audits.get(row)?.gates.map(g=><div key={g.code}><small>{gateText(g)}{g.reason?" · "+g.reason:""}</small></div>)}
                  {review.audits.get(row)?.shadow&&<small>전략 청산 과거 평균(모의) {review.audits.get(row)?.shadow?.mean_net_pct??"미확인"}% · {review.audits.get(row)?.shadow?.n}건</small>}
                  <Evidence row={row}/>
                </details></div>
              <div className="profit-tools">
              <button type="button" aria-expanded={disclosure===row.code} aria-label={row.name+" 공시 확인"}
                onClick={()=>setDisclosure(prev=>prev===row.code?undefined:row.code)}>공시</button>
              <button type="button" aria-pressed={excluded.has(row.code)} aria-label={row.name+" 배분 제외"}
                onClick={()=>onExclude(row.code)}>{excluded.has(row.code)?"제외 해제":"제외"}</button>
              </div>
            </div>}
            {review && disclosure===row.code && <ScannerDartDisclosure inline key={row.code} ticker={row.code} market={row.market}/>}
          </div>;
        })}
        {incomplete&&!waiting&&<button type="button" className="profit-more" onClick={reload}>저장 시세 다시 확인</button>}
        {missing.length>0&&<div className="profit-missing">
          <small>{days}일 추정은 유효 구간 {minimumBlocks}개가 필요해요. 최소 일봉 {requiredProfitBars(days)}개 · 시세 공백 제외</small>
          <button type="button" className="profit-more" onClick={()=>onOpen(missing[0],days)}>{missing[0].name} {additional.has(missing[0]) ? "주가 예측" : "일봉 준비 화면"} ›</button>
        </div>}
        <details className="profit-guide"><summary>비교 기준과 한계</summary>
          {review&&<>
            <p>저장 일봉에서 5일·10일 각각 비용 후 기대수익률과 최고 수익 구간 하나를 뺀 평균이 모두 표시상 양수여야 해요. 네 값 중 가장 작은 값이 큰 순으로, 같으면 두 수익 확률 중 낮은 쪽이 높은 순으로 비교해요.</p>
            <p>보유·위험 경고·검증된 약한 전략·손실 한도 초과는 제외해요. 전략 승률은 과거 동일 전략 사례에서 계산한 값이에요. 근거 부족이면 승률을 추정하지 않아요.</p>
            <p>검색 필터는 배분에 영향을 주지 않아요. 공시·거래소 경고는 자동 반영되지 않아요. 확인이 필요한 종목은 이번 탐색에서 직접 제외할 수 있어요.</p>
          </>}
          <p>수익 확률은 과거 시가 매수와 기간 말 종가 매도를 가정해요. 손절·목표가 체결이나 향후 실제 수익을 뜻하지 않아요.</p>
        </details>
        {storageError && <p className="profit-warn">이 브라우저에 일부 예측을 저장하지 못했어요.</p>}
      </>}
    </details>
  </>;
}
