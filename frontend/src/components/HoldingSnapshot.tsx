import {useEffect,useState} from "react";
import {watchSuggestion,type WatchSuggestion} from "../services/holdingsApi";
import type { HoldingStock, HoldingPosition, HoldingManagementResponse, HoldingPerformanceResponse,
  LiveHoldingManagementProximityResponse } from "../services/holdingsApi";
import type { WatchBand } from "./PriceAlerts";
import { quoteReceivedTime } from "../services/quote";

type Managed = HoldingManagementResponse["positions"][number];
const won = (s?:string|null) => s && Number.isFinite(Number(s)) ? Number(s).toLocaleString("ko-KR")+"원" : "—";
const pct = (s?:string|null) => s && Number.isFinite(Number(s)) ? (Number(s)>0?"+":"")+Number(s).toFixed(2)+"%" : "";
export function accountLabel(p:HoldingPosition) {
  const kind = p.account_kind==="BROKER" ? (p.broker_environment==="virtual"?"증권사 모의":"증권사 연동")
    : p.account_kind==="MANUAL"?"수동":p.account_kind==="VIRTUAL"?"모의":"계좌";
  return [kind,p.account_name || p.provider].filter(Boolean).join(" · ");
}
export function editable(p:HoldingPosition) {
  return p.account_kind==="MANUAL" || p.account_kind==="VIRTUAL";
}

export function HoldingSnapshot({stock,position,managed,performance,liveTime,proximity,watchBand,price,onPlan,onBand,nextAction}:{
  nextAction: {priority:number;title:string;reason:string} | null;
  stock:HoldingStock; position?:HoldingPosition; managed?:Managed; performance:HoldingPerformanceResponse|null;
  liveTime?:string; proximity:LiveHoldingManagementProximityResponse|null;
  watchBand?:WatchBand; price?:string; onPlan:()=>void; onBand?:()=>void;
}) {
  const [suggested,setSuggested]=useState<{stock:string;revision:string|undefined;value:WatchSuggestion}>();
  const revision=stock.current_analysis?.revision_id;
  useEffect(()=>{
    if(position || !stock.watch_enabled)return;
    const ctrl=new AbortController();
    void watchSuggestion(stock.stock_id,ctrl.signal).then(value=>{
      if(!ctrl.signal.aborted)setSuggested({stock:stock.stock_id,revision,value});
    }).catch(()=>{if(!ctrl.signal.aborted)setSuggested({stock:stock.stock_id,revision,value:{status:"DATA_REQUIRED"}});});
    return ()=>ctrl.abort();
  },[stock.stock_id,revision,stock.watch_enabled,!!position]);
  if (!position) {
    const analysis=stock.current_analysis;
    const proposal=suggested?.stock===stock.stock_id && suggested.revision===revision && suggested.value.status==="READY"?suggested.value:undefined;
    const low=Number(watchBand?.low??proposal?.low), high=Number(watchBand?.high??proposal?.high);
    const hasBand=low>0 && high>=low;
    const current=Number(price);
    const zone=!hasBand?(suggested?.stock===stock.stock_id?"관망 · 유효 관심 가격대 없음":"관심 가격 확인 중"):!(current>0)?"현재가 확인 필요"
      : analysis?.stop_price && current<=Number(analysis.stop_price)?"손절 기준 이하 · 재검토"
      : analysis?.target1_price && current>=Number(analysis.target1_price)?"1차 목표 이상 · 재검토"
      : current<low?"진입가 하단 이탈":current>high?"진입가 상단 초과":"관심 가격대 안 · 전략 재확인";
    return <section className="portfolio-snapshot" aria-label="관심 가격 비교">
      <div className="portfolio-line"><strong>{zone}</strong>
        {onBand && <button onClick={onBand}>{watchBand?"관심가 수정":"알림 설정"}</button>}</div>
      <div className="portfolio-tiles">
        <div><small>관심 하한</small><strong>{hasBand?won(String(low)):"—"}</strong></div>
        <div><small>관심 상한</small><strong>{hasBand?won(String(high)):"—"}</strong></div>
        <div><small>분석 기준가</small><strong>{won(analysis?.reference_price)}</strong></div>
      </div>
      <small>{analysis?.market_date ?? "분석 미완료"} · {stock.decision_context?.entry.label ?? "진입 판단 미확인"} · {watchBand?"알림 사용 중":proposal?"자동 제안 · 알림 미설정":"가격대 없음"}</small>
    </section>;
  }
  const pnl=performance?.positions.find(item=>item.position_id===position.position_id);
  const plan=managed?.active_plan;
  const live=plan && proximity?.positions.find(item=>item.position_id===position.position_id &&
    item.active_plan_id===plan.plan_id && item.plan_version===plan.version);
  const d=live?.distances;
  const status=!managed?"계획 조회 필요":!plan?"적용된 계획 없음":!d?"적용 계획"
    :d.stop.amount!=null && Number(d.stop.amount)>=0?"손절가 도달"
    :d.target2.amount!=null && Number(d.target2.amount)<=0?"2차 목표 도달"
    :d.target1.amount!=null && Number(d.target1.amount)<=0?"1차 목표 도달":"현재가 대비";
  return <section className="portfolio-snapshot" aria-label="계좌별 평가 요약">
    {nextAction && <div className="holding-next" data-urgency={nextAction.priority} role="status">
      <div className="portfolio-line">
        <strong>{nextAction.title}</strong>
        {live && onBand ? <button onClick={onBand}>가격 알림 설정 ›</button>
          : <button onClick={onPlan}>관리 계획 열기 ›</button>}
      </div>
      <span>{nextAction.reason}</span>
      <small>{Number(price)<Number(position.average_price)?"물타기":"추가 매수"} 보류 · 추가 진입 근거 미확인</small>
    </div>}
    <div className="portfolio-tiles">
      <div><small>보유 수량</small><strong>{position.quantity}주</strong></div>
      <div><small>평균단가</small><strong>{won(position.average_price)}</strong></div>
      <div><small>평가손익</small><strong className={Number(pnl?.unrealized_pnl)>0?"gain":Number(pnl?.unrealized_pnl)<0?"loss":""}>
        {Number(pnl?.unrealized_pnl)>0?"+":""}{won(pnl?.unrealized_pnl)}</strong><small>{pct(pnl?.unrealized_return_pct)}</small></div>
    </div>
    <small>{liveTime?"KIS "+quoteReceivedTime(liveTime)+" 수신":performance?.valuation.available?
      (performance.valuation.market_date+" 확정 종가 "+won(performance.valuation.price)):"평가 미확인"} · 비용 제외</small>
    <div className="portfolio-line"><strong>{status}{plan?" · v"+plan.version:""}</strong>
      <button onClick={onPlan}>{plan?"계획 검토":"계획 설정"} ›</button></div>
    {plan && <div className="portfolio-tiles levels">
      {([["손절가",plan.stop_price,d?.stop],["1차 목표",plan.target1_price,d?.target1],
        ["2차 목표",plan.target2_price,d?.target2]] as const).map(([title,value,distance])=>
        <div key={title}><small>{title}</small><strong>{won(value)}</strong><small>{pct(distance?.pct)}</small></div>)}
    </div>}
    {plan && <small>{live?"KIS "+quoteReceivedTime(proximity?.quote?.received_at)+" 대비 거리":"현재가 거리 미확인 · 저장된 계획 가격"}</small>}
  </section>;
}
