import {useEffect,useState,useRef} from "react";
import type {Reading,Check,Review,diagnose} from "./liveScreen";

const display=(x:number|null,unit="")=>x==null?"미확인":x.toLocaleString("ko-KR",{maximumFractionDigits:2})+unit;

// Hold completed observations only for the current few view/session scopes.
// They still must match the displayed receipt and pass the normal TTL.
const remembered=new Map<string,Review>();
function remember(scope:string,value:Review){
  remembered.delete(scope);remembered.set(scope,value);
  while(remembered.size>4)remembered.delete(remembered.keys().next().value!);
}

// Quote arrivals update the queue without cancelling a live assessment. Retain
// each completed observation separately. Only an exact still-fresh receipt can pass.
export function useReview(rows:Reading[],ready:boolean,active=ready,scope="",retryKey=0) {
  const latest=useRef(rows);latest.current=rows;
  const [data,setData]=useState<{review:Review;scope:string}|undefined>(()=>remembered.has(scope)?{scope,review:remembered.get(scope)!}:undefined);
  useEffect(()=>{
    if(!active)return;
    let disposed=false,running=false;
    const ctrl=new AbortController();
    const cached=remembered.get(scope);
    const results=new Map<string,Review["rows"][number]>((cached?.rows??[]).filter(r=>r.market).map(r=>[r.market+":"+r.code,r]));
    const attempted=new Map<string,{receipt:string;at:number}>();
    let markets:Review["markets"]={...cached?.markets};
    let missing:NonNullable<Review["missing"]>=[...(cached?.missing??[])].map(m=>retryKey>0?{...m,retryAfter:undefined}:m);
    if(cached)setData({scope,review:cached});
    const run=async()=>{
      if(disposed||running||document.hidden)return;
      const now=Date.now();
      const current=latest.current.filter(r=>r.quote.received_at &&
        now-Date.parse(r.quote.received_at)<13000);
      const key=(r:Reading)=>r.source.stock.market+":"+r.source.stock.code;
      const due=current.filter(r=>{
        const k=key(r), a=attempted.get(k), previous=results.get(k);
        const blocked=missing.some(m=>m.market===r.source.stock.market&&m.code===r.source.stock.code&&(m.retryAfter??0)>now);
        return !blocked&&Date.parse(previous?.received??"")!==Date.parse(r.quote.received_at) && (!a || a.receipt!==r.quote.received_at || now-a.at>=5000);
      }).sort((a,b)=>(attempted.get(key(a))?.at??0)-(attempted.get(key(b))?.at??0)).slice(0,6);
      if(!due.length)return;
      const params=new URLSearchParams();
      for(const r of due){
        const stock=r.source.stock;
        const s=stock.strategy?.toLowerCase();
        params.append("row",[stock.market,stock.code,!s||s==="no_trade"?"auto":s,stock.data_date.replace(/-/g,""),r.quote.received_at].join(","));
        attempted.set(key(r),{receipt:r.quote.received_at,at:now});
      }
      if(!params.size)return;
      running=true;
      try {
        const res=await fetch("/api/market/live-review?"+params,{signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(12000)]),cache:"no-store"});
        const review=await res.json() as Review;
        if(!res.ok||!Array.isArray(review?.rows)||!review.markets)throw Error();
        if(disposed)return;
        for(const signal of review.rows){
          const r=due.find(v=>v.source.stock.code===signal.code && (!signal.market||signal.market===v.source.stock.market));
          const strategy=r?.source.stock.strategy?.toLowerCase();
          if(r && signal.strategy===(!strategy||strategy==="no_trade"?"auto":strategy) && Date.parse(signal.received)===Date.parse(r.quote.received_at) && signal.price===Number(r.quote.current_price))
            results.set(key(r),signal);
        }
        markets={...markets,...review.markets};
        missing=missing.filter(m=>!due.some(r=>r.source.stock.code===m.code && r.source.stock.market===m.market))
          .concat(due.flatMap(r=>{
            const stock=r.source.stock;
            const signal=results.get(key(r));
            if(signal&&Date.parse(signal.received)===Date.parse(r.quote.received_at))return [];
            const failure=review.missing?.find(m=>m.code===stock.code&&m.market===stock.market);
            const reason=failure?.reason??"분석 응답 자료 부족";
            const dataGap=["연속 일봉 부족","분석 기준일 갱신 필요","전일 종가·시세 기준 또는 지표 자료 미확인"].includes(reason);
            return [{code:stock.code,market:stock.market,received:r.quote.received_at,reason,retryAfter:dataGap?Date.now()+30000:undefined}];
          }));
      }catch {
        if(!disposed)missing=missing.filter(m=>!due.some(r=>r.source.stock.code===m.code && r.source.stock.market===m.market))
          .concat(due.map(r=>({code:r.source.stock.code,market:r.source.stock.market,received:r.quote.received_at,reason:"분석 자료 조회 실패"})));
      }finally{
        if(!disposed){
          running=false;
          const review={rows:[...results.values()],markets,missing};
          remember(scope,review);
          setData({scope,review});
        }
      }
    };
    const timer=setInterval(()=>void run(),400);
    void run();
    return ()=>{disposed=true;ctrl.abort();clearInterval(timer);};
  },[active,scope,retryKey]);
  return active && data?.scope===scope?data.review:undefined;
}

export function Regime({review}:{review:Review}) {
  return <div className="live-bar">{Object.entries(review.markets).map(([name,m])=>
    <small key={name}>{name} {m.regime==="UNKNOWN"?"시장 방향 미확인":<>
      <b>{m.regime==="TREND_DOWN"?"약세":m.regime==="TREND_UP"?"강세":"혼조"}</b> · 지수 {display(m.change,"%")} · 상승 {m.up} / 하락 {m.down}
      <details><summary>시장 판단 근거</summary>보합 {m.flat} · 상승/하락 비율 {display(m.ratio)} · 지수 20일 {display(m.momentum,"%")}<br/>
        지수의 오늘 방향과 20일 방향, 상승·하락 다수 방향이 일치해야 강세나 약세로 표시합니다.</details>
    </>}</small>)}</div>;
}

type Frames={status:string;as_of:string;bars:{size:number;status:string;end:string;change:number;elapsed:number}[]};
function Minutes({code}:{code:string}){
  const [state,setState]=useState("idle");
  const [data,setData]=useState<Frames>();
  async function load(){
    setState("loading"); setData(undefined);
    try {
      const res=await fetch("/api/market/minutes/"+code,{cache:"no-store"});
      const result=await res.json() as Frames;
      if (!res.ok || result.status!=="READY" || !Array.isArray(result.bars)) throw Error();
      setData(result); setState("ready");
    } catch {setState("failed");}
  }
  return <div className="live-bar">
    <button type="button" disabled={state==="loading"} onClick={()=>void load()}>{state==="loading"?"조회 중":"분봉 확인"}</button>
    {state==="failed" && <small>조회 실패 또는 장 전환 · 다시 확인하세요.</small>}
    {data && <small>{data.as_of.slice(11,16)} 조회 · 진행 중인 봉 제외</small>}
    {data?.bars.map(b=><small key={b.size}>{b.size}분 · {b.status==="CLOSED"?b.end+" 마감 "+display(b.change,"%"):
      b.status==="GAP"?"시세 누락":"첫 봉 대기"} · 다음 봉 {b.elapsed}분 경과</small>)}
  </div>;
}

export function Evidence({check,verdict}:{check:Check;verdict:ReturnType<typeof diagnose>}){
  const {signal:s,ratio}=verdict;
  const {stock,candidate}=check.source;
  const evidence=candidate?.historical_evidence;
  return <details className="live-note"><summary>근거 · {stock.strategy_easy_name} · 분봉 보기</summary>
    {s && <>
      <small>진행 중인 일봉 · {s.trade_time?"체결 시각 확인":"수신 시각 기준, 체결 지연 여부 미확인"} · 기존 조건 {check.label}</small>
      <small>20일선 {display(s.ma20,"원")} · RSI(14) {display(s.rsi)} · 평균 변동폭 {display(s.atr,"%")} · 직전 20일 고점 {display(s.high,"원")} · 거래대금 중앙값 {display(s.liquidity==null?null:s.liquidity/1e8,"억 원")}</small>
      <small>20일 시장 대비 {display(s.excess,"%p")} · 조회한 같은 업종 {s.peers}개 대비 {display(s.sector,"%p")}
        {" "}· 통합 누적량 / 이전 20일 KRX 평균 {display(s.volume,"배")} (채점 제외)</small>
      {!!s.positive.length && <small>충족 · {s.positive.join(" / ")}</small>}
      {!!s.missing.length && <small>미충족 또는 미확인 · {s.missing.join(" / ")}</small>}
      {!!s.risk.length && <small>주의 · {s.risk.join(" / ")}</small>}
    {s.alternative && <div><b>새 전략 관찰 · 검증 전</b><small>{({breakout:"돌파",pullback:"눌림",trend_following:"추세 추종",momentum_continuation:"추세 지속",support_bounce:"지지 반등",oversold_bounce:"과매도 반등",range_trading:"박스권",volatility_squeeze:"변동성 축소",ma20_rebound:"20일선 회복",trend_recovery:"추세 회복"} as Record<string,string>)[s.alternative.strategy]??"전략 재검토"} · 참고 손절 {display(s.alternative.stop,"원")} · 목표 {display(s.alternative.target,"원")}</small></div>}
    </>}
    <small>왕복 비용 반영 1차 손익비 {display(ratio,"배")} · {evidence?.sample_sufficient && evidence.verified?
      "기존 전략 "+evidence.sample_count+"건 · 평균 순수익 "+display(evidence.average_net_return_pct,"%"):"과거 검증 자료 부족"} · 장중 조건 성과 별도 검증 필요</small>
    <Minutes code={stock.code}/>
  </details>;
}
