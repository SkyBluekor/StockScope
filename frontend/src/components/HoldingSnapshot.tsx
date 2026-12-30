import {useEffect,useRef,useState} from "react";
import type {StockQuoteResponse} from "../services/api";
import {watchSuggestion,type WatchSuggestion,type WatchObservation} from "../services/holdingsApi";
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

export function HoldingSnapshot({stock,position,managed,performance,liveTime,proximity,watchBand,price,onPlan,onBand,nextAction,watchQuote,onWatchRefresh}:{
  nextAction: {priority:number;title:string;reason:string} | null;
  stock:HoldingStock; position?:HoldingPosition; managed?:Managed; performance:HoldingPerformanceResponse|null;
  liveTime?:string; proximity:LiveHoldingManagementProximityResponse|null;
  watchBand?:WatchBand; price?:string; onPlan:()=>void; onBand?:()=>void; watchQuote?:StockQuoteResponse|null; onWatchRefresh?:()=>void;
}) {
  if (!position) return <WatchSnapshot stock={stock} watchBand={watchBand} quote={watchQuote}
    onBand={onBand} onRefresh={onWatchRefresh}/>;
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


const observations=new Map<string,{at:number;value:WatchObservation}>();
const suggestions=new Map<string,{at:number;value:WatchSuggestion}>();
function remember<T>(map:Map<string,{at:number;value:T}>,key:string,value:T){
  map.delete(key);map.set(key,{at:Date.now(),value});
  while(map.size>32)map.delete(map.keys().next().value!);
}
function watchZone(plan:WatchSuggestion|undefined,price:number) {
  if(plan?.status!=="READY"||!plan.low||!plan.high||!plan.stop||!plan.target)return "UNAVAILABLE";
  if(!Number.isFinite(price)||price<=0)return "STALE";
  if(price<=plan.stop||price>=plan.target)return "EXCLUDE";
  return price<plan.low?"BELOW":price>plan.high?"ABOVE":"INSIDE";
}
function WatchSnapshot({stock,watchBand,quote,onBand,onRefresh}:{stock:HoldingStock;watchBand?:WatchBand;
  quote?:StockQuoteResponse|null;onBand?:()=>void;onRefresh?:()=>void}){
  const revision=stock.current_analysis?.revision_id;
  const key=stock.stock_id+":"+revision;
  const [suggested,setSuggested]=useState<{key:string;value:WatchSuggestion}>();
  const [observation,setObservation]=useState<{key:string;value:WatchObservation}>();
  const [refresh,force]=useState(0);
  const [busy,setBusy]=useState(false);
  const [minute,setMinute]=useState(0);
  const [awaiting,setAwaiting]=useState<{stamp:string;at:number}>();
  useEffect(()=>{
    if(!awaiting)return;
    if(quote?.received_at && quote.received_at!==awaiting.stamp && Date.parse(quote.received_at)>=awaiting.at-2000){
      setAwaiting(undefined);force(x=>x+1);return;
    }
    const timer=setTimeout(()=>{
      setAwaiting(undefined);setObservation({key,value:{status:"STALE",reason:"새 시세 수신 실패 · 다시 조회하세요."}});
    },Math.max(0,awaiting.at+12000-Date.now()));
    return ()=>clearTimeout(timer);
  },[awaiting,quote?.received_at,key]);
  const current=quote?.environment==="real"&&quote.ticker===stock.ticker&&quote.market===stock.market?Number(quote.current_price):NaN;
  const plan=suggested?.key===key?suggested.value:undefined;
  const zone=watchZone(plan,current);
  const latest=useRef(quote);latest.current=quote;
  useEffect(()=>{
    const cached=suggestions.get(key);
    if(cached&&Date.now()-cached.at<60000&&!refresh){setSuggested({key,value:cached.value});return;}
    const ctrl=new AbortController();
    void watchSuggestion(stock.stock_id,ctrl.signal).then(value=>{
      if(!ctrl.signal.aborted){if(value.status==="READY")remember(suggestions,key,value);setSuggested({key,value});}
    }).catch(()=>{if(!ctrl.signal.aborted)setSuggested({key,value:{status:"DATA_REQUIRED"}});});
    return ()=>ctrl.abort();
  },[key,refresh,stock.stock_id]);
  useEffect(()=>{
    if(zone!=="INSIDE")return;
    const timer=setInterval(()=>{if(!document.hidden)setMinute(x=>x+1);},60000);
    return ()=>clearInterval(timer);
  },[zone,key]);
  useEffect(()=>{
    if(zone!=="INSIDE"||!revision||plan?.revision!==revision){setBusy(false);return;}
    const q=latest.current;
    const receipt=q?.received_at;
    if(!receipt)return;
    const cacheKey=key+":"+zone;
    const old=observations.get(cacheKey);
    if(old&&!refresh&&!minute&&Date.now()-old.at<60000){setObservation({key,value:old.value});return;}
    const ctrl=new AbortController();
    setBusy(true);
    void watchSuggestion(stock.stock_id,AbortSignal.any([ctrl.signal,AbortSignal.timeout(12000)]),{received:receipt,revision}).then(value=>{
      if(ctrl.signal.aborted)return;
      if(value.status!=="READY"||!value.observation){setObservation({key,value:{status:"DATA_REQUIRED",reason:"현재 전략 자료 부족"}});return;}
      remember(observations,cacheKey,value.observation);
      setObservation({key,value:value.observation});
    }).catch(()=>{if(!ctrl.signal.aborted)setObservation({key,value:{status:"DATA_REQUIRED",reason:"현재 판단 조회 실패"}});})
      .finally(()=>{if(!ctrl.signal.aborted)setBusy(false);});
    return ()=>ctrl.abort();
  },[zone,key,revision,plan?.revision,refresh,minute,stock.stock_id]);
  const valid=observation?.key===key?observation.value:undefined;
  const exact=valid?.status==="READY"&&valid.revision===revision&&valid.price===current&&Date.parse(valid.received??"")===Date.parse(quote?.received_at??"");
  const reason=zone==="EXCLUDE"?(current<=Number(plan?.stop)?"손절 기준 이하":"목표가 이상 · 추격 금지"):
    zone==="BELOW"?"진입 하한가 도달 대기":zone==="ABOVE"?"진입 상한가 초과 · 추격 금지":
    zone==="STALE"?"최신 시세 확인 후 판단":zone==="UNAVAILABLE"?"유효한 전략 가격대 없음":
    exact?valid?.reason:busy?"현재 전략 확인 중":valid?.reason?"최근 판단 · "+valid.reason:"가격 조건 충족 · 전략 재확인 필요";
  const title=zone==="EXCLUDE"?"매수 제외":zone==="BELOW"||zone==="ABOVE"?"매수 대기":
    zone==="STALE"?"현재가 확인 필요":zone==="UNAVAILABLE"?"관망":exact&&valid?.action==="EXCLUDE"?"매수 제외":"관망";
  return <section className="portfolio-snapshot" aria-label="관심 가격 비교">
    <div className="holding-next" role="status">
      <div className="portfolio-line"><strong>{title}</strong>
        <button className="holdings-secondary" disabled={busy||!!awaiting} onClick={()=>{
          observations.delete(key+":INSIDE");suggestions.delete(key);
          if(onRefresh){setAwaiting({stamp:quote?.received_at??"",at:Date.now()});onRefresh();}
          else force(x=>x+1);
        }}>{awaiting?"최신 시세 확인 중…":"현재가 판단"}</button></div>
      <span>{reason}</span>
      {zone==="INSIDE"&&valid?.received&&<small>{quoteReceivedTime(valid.received)} · {won(String(valid.price))} 기준{exact?"":" · 이전 판단"}</small>}
      {zone==="INSIDE"&&!exact&&!busy&&<small>현재 가격대 충족은 매수 확정이 아니에요.</small>}
    </div>
    <div className="portfolio-tiles levels">
      <div><small>전략 가격대</small><strong>{plan?.low&&plan.high?won(String(plan.low))+" ~ "+won(String(plan.high)):"—"}</strong></div>
      <div><small>손절 참고</small><strong>{plan?.stop?won(String(plan.stop)):"—"}</strong></div>
      <div><small>1차 목표</small><strong>{plan?.target?won(String(plan.target)):"—"}</strong></div>
    </div>
    <div className="portfolio-line"><small>{plan?.date??"일봉 분석 필요"} · {watchBand?"알림 "+won(String(watchBand.low))+" ~ "+won(String(watchBand.high)):"알림 미설정"}</small>
      {onBand&&<button onClick={onBand}>{watchBand?"관심가 수정":"알림 설정"}</button>}</div>
  </section>;
}
