import {entryDecisionTitle,type EntryDecision} from "../services/entryDecision";
import {useEffect,useRef,useState} from "react";
import {fetchStockQuote,type StockQuoteResponse} from "../services/api";
import {usableQuote,quoteBasis} from "./liveScreen";
import {watchSuggestion,type WatchSuggestion,type WatchObservation} from "../services/holdingsApi";
import type { HoldingStock, HoldingPosition, HoldingManagementResponse, HoldingPerformanceResponse,
  LiveHoldingManagementProximityResponse } from "../services/holdingsApi";
import type { WatchBand } from "./PriceAlerts";
import {referenceTick} from "../services/priceOutlook";
import { quoteReceivedTime } from "../services/quote";

export type WatchDisplayJudgment = {stockId:string;revision:string;received:string;title:string;reason:string;closed?:boolean};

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

export function HoldingSnapshot({stock,position,managed,performance,liveTime,proximity,watchBand,price,onPlan,onBand,nextAction,watchQuote,onWatchRefresh,watchClosed,watchRefreshKey,onWatchJudgment,entryDecision}:{
  entryDecision?:EntryDecision;
  nextAction: {priority:number;title:string;reason:string} | null;
  stock:HoldingStock; position?:HoldingPosition; managed?:Managed; performance:HoldingPerformanceResponse|null;
  liveTime?:string; proximity:LiveHoldingManagementProximityResponse|null;
  watchBand?:WatchBand; price?:string; onPlan:()=>void; onBand?:()=>void; watchQuote?:StockQuoteResponse|null; onWatchRefresh?:()=>Promise<boolean>; watchClosed?:boolean; watchRefreshKey?:number; onWatchJudgment?:(result:WatchDisplayJudgment)=>void;
}) {
  if (!position) return <WatchSnapshot stock={stock} watchBand={watchBand} quote={watchQuote}
    onBand={onBand} onRefresh={onWatchRefresh} closed={watchClosed} refreshKey={watchRefreshKey} onJudgment={onWatchJudgment} entryDecision={entryDecision}/>;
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
  if(!plan)return "LOADING";
  if(plan.status==="DATA_REQUIRED")return "DATA";
  if(plan.saved_action==="NO_TRADE")return "EXCLUDE";
  if(plan.status!=="READY")return "UNAVAILABLE";
  if(!Number.isFinite(price)||price<=0)return "STALE";
  if((plan.stop&&price<=plan.stop)||(plan.target&&price>=plan.target))return "EXCLUDE";
  if(plan.kind==="ABOVE"&&plan.trigger)return price<plan.trigger?"BELOW":"INSIDE";
  if(plan.kind==="AT_OR_BELOW"&&plan.trigger)return price>plan.trigger?"ABOVE":"INSIDE";
  if(plan.low&&plan.high)return price<plan.low?"BELOW":price>plan.high?"ABOVE":"INSIDE";
  return "UNAVAILABLE";
}
function WatchSnapshot({stock,watchBand,quote,onBand,onRefresh,closed,refreshKey,onJudgment,entryDecision}:{entryDecision?:EntryDecision;stock:HoldingStock;watchBand?:WatchBand;
  quote?:StockQuoteResponse|null;onBand?:()=>void;onRefresh?:()=>Promise<boolean>;closed?:boolean;refreshKey?:number;onJudgment?:(result:WatchDisplayJudgment)=>void}){
  const revision=stock.current_analysis?.revision_id;
  const key=stock.stock_id+":"+revision;
  const [suggested,setSuggested]=useState<{key:string;value:WatchSuggestion}>();
  const [observation,setObservation]=useState<{key:string;value:WatchObservation}>();
  const [refresh,force]=useState(0);
  const [busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(false);
  const [closedReading,setClosedReading]=useState<{key:string;quote:StockQuoteResponse;observation:WatchObservation}>();
  const [closedError,setClosedError]=useState("");
  const closedResult=closed&&closedReading?.key===key?closedReading:undefined;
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
  const current=closedResult?Number(closedResult.quote.current_price):
    quote?.environment==="real"&&quote.ticker===stock.ticker&&quote.market===stock.market?Number(quote.current_price):NaN;
  const plan=suggested?.key===key?suggested.value:undefined;
  const daily=closed && !closedResult && plan?.close_assessment && plan.close_assessment.revision===revision && plan.close_assessment.date===stock.current_analysis?.market_date
    ?plan.close_assessment:undefined;
  const zone=watchZone(plan,current);
  const latest=useRef(quote);latest.current=quote;
  useEffect(()=>{
    const cached=suggestions.get(key);
    if(cached&&Date.now()-cached.at<60000&&!refresh&&!refreshKey){setSuggested({key,value:cached.value});return;}
    const ctrl=new AbortController();
    void watchSuggestion(stock.stock_id,ctrl.signal).then(value=>{
      if(!ctrl.signal.aborted){if(value.status==="READY")remember(suggestions,key,value);setSuggested({key,value});}
    }).catch(()=>{if(!ctrl.signal.aborted)setSuggested({key,value:{status:"DATA_REQUIRED"}});});
    return ()=>ctrl.abort();
  },[key,refresh,refreshKey,stock.stock_id]);
  useEffect(()=>{
    if(closed||zone!=="INSIDE")return;
    const timer=setInterval(()=>{if(!document.hidden)setMinute(x=>x+1);},60000);
    return ()=>clearInterval(timer);
  },[zone,key,closed]);
  useEffect(()=>{
    if(zone!=="INSIDE"||!revision||closed||plan?.eligible===false||plan?.revision!==revision){setBusy(false);return;}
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
  },[zone,key,revision,plan?.revision,plan?.eligible,closed,refresh,refreshKey,minute,stock.stock_id]);
  const valid=observation?.key===key?observation.value:undefined;
  const exact=valid?.status==="READY"&&valid.revision===revision&&valid.price===current&&Date.parse(valid.received??"")===Date.parse(quote?.received_at??"");
  const reward=plan?.stop&&plan?.target&&current>plan.stop&&current<plan.target?{gain:plan.target-current,loss:current-plan.stop}:undefined;
  const reason=checking?"최신 분석 확인 중":closedResult?.observation.reason??(daily?daily.reason:zone==="LOADING"?"저장 분석 확인 중":
    zone==="DATA"?"일봉 자료 또는 저장 분석 확인 필요":zone==="EXCLUDE"?(plan?.saved_action==="NO_TRADE"?"저장 전략은 매수 제외":current<=Number(plan?.stop)?"손절 기준 이하":"목표가 이상 · 추격 금지"):
    reward&&reward.gain<reward.loss?"목표까지 "+won(String(Math.round(reward.gain)))+" · 손절까지 "+won(String(Math.round(reward.loss))):zone==="BELOW"?(plan?.kind==="ABOVE"?"기준가 돌파 대기":"전략 하한가 도달 대기"):
    zone==="ABOVE"?(plan?.kind==="AT_OR_BELOW"?"기준가 이하 대기":"전략 상한가 초과 · 추격 금지"):
    zone==="UNAVAILABLE"?plan?.reason??"저장 전략 가격 조건 없음":
    zone==="STALE"?(closed?"저장 종가 기준 판단을 확인하세요.":valid?.status==="STALE"?valid.reason:"최신 시세 확인 후 판단"):
    plan?.eligible===false?plan.reason:exact?valid?.reason:busy?"현재 전략 확인 중":valid?.reason?"이전 판단 · "+valid.reason:"가격 조건 충족 · 전략 재확인 필요");
  const title=closedResult?.observation.action==="EXCLUDE"?"매수 제외":daily?daily.action==="EXCLUDE"&&daily.title!=="매수 제외"?"매수 제외 · "+daily.title:daily.title:zone==="LOADING"?"분석 확인 중":zone==="DATA"?"분석 자료 필요":zone==="EXCLUDE"?"매수 제외":
    reward&&reward.gain<reward.loss?"매수 제외 · 목표 여력 부족":zone==="BELOW"?"진입 가격 미달":zone==="ABOVE"?"진입 가격 초과":zone==="STALE"?(closed?"종가 판단 확인 필요":"현재가 확인 필요"):
    zone==="INSIDE"?(exact&&valid?.conditions_met?"전략 조건 충족 · 관망":"가격 충족 · 관망"):"관망";
  useEffect(()=>{
    if(closed||checking||busy||!quote?.received_at||!revision||!reason||!onJudgment||
      ["LOADING","DATA","STALE","UNAVAILABLE"].includes(zone)||plan?.revision!==revision)return;
    onJudgment({stockId:stock.stock_id,revision,received:quote.received_at,title,reason});
  },[closed,checking,busy,quote?.received_at,revision,reason,title,zone,plan?.revision,stock.stock_id,onJudgment]);
  async function check(){
    if(checking)return;
    const stamp=latest.current?.received_at??"";
    setChecking(true);
    observations.delete(key+":INSIDE");suggestions.delete(key);
    try{
      if(closed&&revision&&plan?.status==="READY"){
        setClosedError("");setClosedReading(undefined);
        if(stock.market!=="KOSPI"&&stock.market!=="KOSDAQ")throw Error("market");
        const q=await fetchStockQuote(stock.ticker,stock.market,{signal:AbortSignal.timeout(8000)});
        if(!usableQuote({code:stock.ticker,market:stock.market} as Parameters<typeof usableQuote>[0],q,Date.now(),true))throw Error("quote");
        const result=await watchSuggestion(stock.stock_id,AbortSignal.timeout(12000),{received:q.received_at,revision});
        const observation=result.observation;
        if(observation?.status!=="READY"||observation.revision!==revision||Number(observation.price)!==Number(q.current_price)||Date.parse(observation.received??"")!==Date.parse(q.received_at))throw Error("receipt");
        setSuggested({key,value:result});
        setClosedReading({key,quote:q,observation});
        onJudgment?.({stockId:stock.stock_id,revision,received:q.received_at,closed:true,title:observation.action==="EXCLUDE"?"매수 제외":"신규 진입 미검증",reason:observation.reason});
        return;
      }
      const ok=onRefresh?await onRefresh():true;
      if(ok && !closed && latest.current?.received_at===stamp)setAwaiting({stamp,at:Date.now()});
      if(!ok)setObservation({key,value:{status:"DATA_REQUIRED",reason:"분석 자료 확인 필요"}});
      // A successful analysis may reuse the same revision. Force a new GET anyway.
      force(x=>x+1);
    }catch{setClosedError("최신 조회가 확인 실패 · 저장 분석은 참고만 표시");}
    finally{setChecking(false);}
  }
  return <section className="portfolio-snapshot" aria-label="관심 가격 비교">
    <div className="holding-next" role="status">
      <div className="portfolio-line"><strong>{title.startsWith("매수 제외")?"신규 매수 제외":!closedResult&&entryDecision?entryDecisionTitle(entryDecision):"신규 진입 미검증"}</strong>
        <button className="holdings-secondary" disabled={checking||busy||!!awaiting} onClick={()=>void check()}>
          {checking?"분석 확인 중…":awaiting?"최신 시세 확인 중…":zone==="DATA"?"데이터 준비 후 분석":"판단 다시 하기"}</button></div>
      {entryDecision&&!closedResult&&<><span>{entryDecision.reason==="배분"?"확정 일봉 진입 계획 · 다음 거래 조건 확인":entryDecision.reason}</span>
        <small>{entryDecision.date} 탐색 판정 · {entryDecision.price?.toLocaleString("ko-KR")}원 · {entryDecision.strategy}</small>
        {entryDecision.band&&entryDecision.state==="COMPLETE"&&entryDecision.shares>0&&<small>유효 진입 {entryDecision.band.low.toLocaleString("ko-KR")}~{entryDecision.band.high.toLocaleString("ko-KR")}원</small>}</>}
      <span>가격 관찰 · {title} · {reason}</span>
      {closedError&&<small role="status">{closedError}</small>}
      {closedResult&&<small>{won(closedResult.quote.current_price)} · {quoteBasis(closedResult.quote)} · 다음 거래 재평가</small>}
      {closed&&!closedResult&&<small>{daily?daily.date+" 종가 "+won(String(daily.price??""))+" · ":""}다음 거래 시간에 재평가</small>}
      {!closed&&zone==="INSIDE"&&valid?.received&&<small>{quoteReceivedTime(valid.received)} · {won(String(valid.price))} 기준{exact?"":" · 이전 판단"}</small>}
    </div>
    {(plan?.low!=null&&plan.high!=null||plan?.trigger||plan?.stop||plan?.target)&&<div className="portfolio-tiles levels">
      {plan?.low!=null&&plan.high!=null?<div><small>전략 가격대</small><strong>{won(String(referenceTick(plan.low,"up")))+" ~ "+won(String(referenceTick(plan.high,"down")))}</strong></div>:
        plan?.trigger?<div><small>전략 기준가</small><strong>{won(String(referenceTick(plan.trigger,plan.kind==="ABOVE"?"up":"down")))}{plan.kind==="ABOVE"?" 이상":" 이하"}</strong></div>:null}
      {plan?.stop&&<div><small>손절 참고</small><strong>{won(String(referenceTick(plan.stop,"down")))}</strong></div>}
      {plan?.target&&<div><small>1차 목표 참고</small><strong>{won(String(referenceTick(plan.target,"up")))}</strong></div>}
    </div>}
    <div className="portfolio-line"><small>{plan?.date??stock.current_analysis?.market_date??"일봉 분석 필요"} · {watchBand?"알림 "+won(String(watchBand.low))+" ~ "+won(String(watchBand.high)):"알림 미설정"}</small>
      {onBand&&<button onClick={onBand}>{watchBand?"관심가 수정":"알림 설정"}</button>}</div>
  </section>;
}
