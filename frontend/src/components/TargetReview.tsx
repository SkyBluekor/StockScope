import { useEffect, useRef, useState } from "react";
import { readBudget, seedPlan } from "../services/seedPlan";
import type { Entry as PriceEvent } from "./PriceAlerts";
import { addScenario, observedTouch, reassess, tradingDay, validFlow, windowMs, won,
  type Evidence,type Review,type Sample,type Touch } from "./targetFlow";

type Trace={touch:Touch;guard?:number;last?:string};
type Entry={sample:Sample;review:Review;guard?:number};
const logKey="stockscope.target.v1";
const milestoneKey="stockscope.target.milestones.v2";
const identity=(s:Sample)=>JSON.stringify([s.stock,s.position,s.market,s.code,s.first,s.second]);
const stopKey="stockscope.target.cleared.v1";
function read<T>(storage:"localStorage"|"sessionStorage",key:string,fallback:T):T{
  try{return JSON.parse(window[storage].getItem(key)??"null")??fallback;}catch{return fallback;}
}
function traces():Record<string,Trace>{
  const entries=read<Record<string,Trace>>("sessionStorage",logKey,{});
  const today=tradingDay(Date.now());
  return Object.fromEntries(Object.entries(entries).filter(([,v])=>v?.touch?.at>0 &&
    Number.isFinite(v.touch.at) && tradingDay(v.touch.at)===today));
}
function journal():Entry[]{
  const rows=read<Entry[]>("localStorage",logKey,[]);
  return Array.isArray(rows)?rows.filter(r=>r?.sample?.key && r.review?.kind):[];
}

// Price requests never await the optional context request. One in flight per stock.
export function useTargetFlow(samples:Sample[], events?:PriceEvent[]){
  const cleared=useRef(read<Record<string,number>>("localStorage",stopKey,{}));
  const [records,setRecords]=useState(traces);
  const milestones=useRef(read<Record<string,Touch>>("localStorage",milestoneKey,{}));
  const [feeds,setFeeds]=useState<Record<string,Evidence>>({});
  const [unavailable,setUnavailable]=useState(false);
  const requests=useRef(new Map<string,{until:number;ctrl:AbortController}>());
  const [clockTick,clock]=useState(0);
  const [status,setStatus]=useState<Record<string,string>>({});
  useEffect(()=>{
    const pending=requests.current;
    return ()=>{pending.forEach(r=>r.ctrl.abort()); pending.clear();};
  },[]);
  useEffect(()=>{
    let next=Infinity;
    const now=Date.now(), updated={...records};
    let changed=false,milestoneChanged=false,clearedChanged=false;
    for(const s of samples){
      if(s.expires<=now)continue;
      const old=updated[s.key];
      const id=identity(s);
      // A stop cancels an earlier target even across tabs/restarts. A stop
      // observed between polls is also binding; never resurrect an old touch.
      const stopped=(events??[]).filter(e=>e.mode==="held"&&e.environment==="real"&&e.stock_id===s.stock&&
        e.position_id===s.position&&e.revision===s.revision&&e.zone==="STOP"&&
        Number(e.price)>0&&Number(e.price)<=s.stop&&Date.parse(e.observed??"")<=s.stamp)
        .reduce((n,e)=>Math.max(n,Date.parse(e.observed??"")),0);
      const clear=Math.max(cleared.current[id]??0,stopped,s.price<=s.stop?s.stamp:0);
      if(clear>(cleared.current[id]??0)){cleared.current[id]=clear;clearedChanged=true;}
      if(milestones.current[id]?.at<=clear){delete milestones.current[id];milestoneChanged=true;}
      const prior=old?.touch??milestones.current[id];
      const touch=observedTouch(s,events,prior&&prior.at>clear?prior:undefined,clear);
      if(touch && (!milestones.current[id] || touch.level!==milestones.current[id].level || touch.at!==milestones.current[id].at)){
        milestones.current[id]=touch;milestoneChanged=true;
      }
      if(!touch){
        if(old){delete updated[s.key];changed=true;}
        continue;
      }
      const trace=old && (old.touch.level!==touch.level || old.touch.at!==touch.at)
        ? {touch,guard:old.touch.at>clear?old.guard:undefined,last:undefined} : {...old,touch};
      if(!old || old.touch.level!==touch.level || old.touch.at!==touch.at){updated[s.key]=trace;changed=true;}
      const review=reassess(s,touch,feeds[s.stock],now,trace.guard);
      if(!review)continue;
      const signature=touch.level+"-"+review.kind;
      // A new window briefly has no evidence. Do not log a spurious
      // RUN -> WAIT -> RUN transition on every background request.
      const loading=touch.at===old?.touch.at && !review.evidence && ["RETEST","WAIT"].includes(review.kind);
      if(trace.last!==signature && !loading){
        changed=true;
        updated[s.key]={...trace,last:signature};
        try{
          const rows=journal();
          if(!rows.some(r=>r.sample.key===s.key && r.sample.stamp===s.stamp && r.review.kind===review.kind)){
            localStorage.setItem(logKey,JSON.stringify([{sample:s,review,guard:trace.guard},...rows].slice(0,150)));
          }
        }catch{setUnavailable(true);}
      }
      const end=Math.floor(now/windowMs)*windowMs;
      const expected=(Math.floor(touch.at/windowMs)+1)*windowMs;
      next=Math.min(next,end+windowMs,s.expires);
      if(now<expected){next=Math.min(next,expected);continue;}
      if(validFlow(s,feeds[s.stock],now) && Date.parse(feeds[s.stock].end)>=expected)continue;
      const prev=requests.current.get(s.stock);
      if(prev && prev.until>now){next=Math.min(next,prev.until);continue;}
      prev?.ctrl.abort();
      const ctrl=new AbortController();
      requests.current.set(s.stock,{ctrl,until:now+20000});
      next=Math.min(next,now+20000);
      setStatus(v=>({...v,[s.stock]:"마감 자료 확인 중"}));
      void fetch("/api/holdings/stocks/"+encodeURIComponent(s.stock)+"/target-flow",{
        cache:"no-store",signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(18000)])})
        .then(async res=>{
          if(!res.ok)throw Error();
          const e=await res.json() as Evidence;
          if(ctrl.signal.aborted)return;
          if(e.status==="READY" && e.stock_id===s.stock && e.ticker===s.code && e.market===s.market && e.phase===s.phase
             && Date.parse(e.end)>=expected && Date.parse(e.end)<=Date.now()){
            setFeeds(v=>({...v,[s.stock]:e}));
            setStatus(v=>({...v,[s.stock]:"마감 자료 수신"}));
          }else setStatus(v=>({...v,[s.stock]:e.status==="STALE"?"현재가 확인 필요":"마감 자료 지연"}));
        }).catch(()=>{if(!ctrl.signal.aborted)setStatus(v=>({...v,[s.stock]:"마감 자료 조회 실패"}));})
        .finally(()=>{
          if(!ctrl.signal.aborted && requests.current.get(s.stock)?.ctrl===ctrl){
            requests.current.set(s.stock,{ctrl,until:Date.now()+10000});
            clock(x=>x+1);
          }
        });
    }
    if(changed)setRecords(updated);
    if(clearedChanged)try{
      localStorage.setItem(stopKey,JSON.stringify(Object.fromEntries(Object.entries(cleared.current).slice(-500))));
    }catch{setUnavailable(true);}
    if(milestoneChanged)try{
      localStorage.setItem(milestoneKey,JSON.stringify(Object.fromEntries(Object.entries(milestones.current).slice(-500))));
    }catch{setUnavailable(true);}
    if(next<Infinity){
      const timer=setTimeout(()=>clock(x=>x+1),Math.max(250,next-now));
      return ()=>clearTimeout(timer);
    }
  },[samples,feeds,records,events,clockTick]);
  useEffect(()=>{
    try{sessionStorage.setItem(logKey,JSON.stringify(records));}catch{setUnavailable(true);}
  },[records]);
  function inspect(s?:Sample){
    if(!s)return;
    const record=records[s.key];
    const id=identity(s), before=cleared.current[id]??0;
    const prior=record?.touch??milestones.current[id];
    return reassess(s,observedTouch(s,events,prior&&prior.at>before?prior:undefined,before),feeds[s.stock],Date.now(),record&&record.touch.at>before?record.guard:undefined);
  }
  function protect(s:Sample,level:number){
    if(inspect(s)?.line!==level || !(level>s.stop && level>s.avg && level<s.price))return;
    setRecords(v=>{
      const r=v[s.key];
      if(!r || (r.guard??0)>=level)return v;
      return {...v,[s.key]:{...r,guard:level}};
    });
  }
  return {inspect,protect,records,unavailable,status};
}

export function TargetDetail({sample:s,flow}:{sample:Sample;flow:ReturnType<typeof useTargetFlow>}){
  const review=flow.inspect(s);
  if(!review)return null;
  const guard=flow.records[s.key]?.guard;
  const e=review.evidence;
  const line=review.line;
  return <section className="target-flow" aria-label="목표 도달 재평가">
    <strong>{review.next}</strong>
    <small>{s.qty===1?"매도 검토 시 1주 전량":review.touch.level===2?"매도 검토 시 잔여 "+s.qty+"주":"부분 익절 검토 범위 1~"+(s.qty-1)+"주 · 수량은 별도 결정"}</small>
    <small>{e ? "마감 "+new Date(e.end).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour:"2-digit",minute:"2-digit"})+" 평가 완료" : flow.status[s.stock]}</small>
    {guard && <span>보호선 {won(guard)} · 이 탭에서 오늘 해당 거래 시간 동안만 표시</span>}
    {line && line>(guard??0) && <button type="button" className="holdings-secondary"
      onClick={()=>flow.protect(s,line)}>참고 보호선 {won(line)} 표시</button>}
    <details><summary>판단 근거 · 시험 중</summary>
      <p>도달 후 마감한 5분봉과 최근 마감한 15분·60분봉을 비교해요. 보호선은 이 탭의 보조 기준이며 기존 계획과 주문은 그대로예요.</p>
      {e ? <>
        <p>{e.bars.map(b=>b.size+"분 "+(b.status==="CLOSED"?b.end+" 마감 "+b.change+"%":"미확인")).join(" · ")}</p>
        <p>5분 거래량 {e.prior_volume?.toLocaleString("ko-KR")??"—"} → {e.bars[0].volume?.toLocaleString("ko-KR")??"—"}
          {e.breadth?" · 시장 상승 "+e.breadth.up+" / 하락 "+e.breadth.down:" · 시장 미확인"}</p>
        <p>{e.daily?e.daily.date_to+" 기준 · 20일선 "+won(e.daily.ma20)+" · RSI "+e.daily.rsi14+" · ATR "+e.daily.atr14:"일봉 추세 미확인"}</p>
      </>:<p>완료된 분봉을 확인하지 못했어요. 다음 조회 때 다시 확인해요.</p>}
      <small>추가 상승 여부와 수익 개선 효과는 검증 중입니다.</small>
    </details>
    {flow.unavailable && <small role="alert">브라우저 기록 저장 실패</small>}
  </section>;
}

type Result={n:number;day:string;close:number;next_open:number;high:number;low:number};
export function TargetJournal({stock,code,market,position,before}:{stock:string;code:string;market:string;position?:string;before?:string}){
  const [selection,select]=useState<Entry>();
  const [rows,show]=useState<Result[]>();
  const [error,fail]=useState(false);
  const [cost,setCost]=useState(0);
  const entries=journal().filter(r=>r.sample.stock===stock && r.sample.code===code && r.sample.market===market &&
    (!position || r.sample.position===position) && (!before || r.sample.stamp<=Date.parse(before)));
  useEffect(()=>{
    if(!selection)return;
    const controller=new AbortController();
    const day=tradingDay(selection.sample.stamp);
    show(undefined);fail(false);
    void fetch("/api/holdings/stocks/"+encodeURIComponent(stock)+"/target-outcomes?day="+day,
      {signal:controller.signal,cache:"no-store"}).then(async r=>{
        if(!r.ok)throw Error();
        const data=await r.json();
        if(data.stock_id!==stock || data.market!==market || data.ticker!==code || data.day!==day || !Array.isArray(data.rows))throw Error();
        if(!controller.signal.aborted)show(data.rows);
      }).catch(()=>{if(!controller.signal.aborted)fail(true);});
    return ()=>controller.abort();
  },[selection,stock,code,market]);
  if(!entries.length)return null;
  return <details className="target-flow"><summary>목표 도달 복기 · {entries.length}건</summary>
    <small>이 브라우저에 최근 150건 저장 · 매매 체결 기록과 별도</small>
    <select aria-label="재평가 기록" value={selection?String(entries.findIndex(r=>r.sample.key===selection.sample.key && r.sample.stamp===selection.sample.stamp && r.review.kind===selection.review.kind)):""} onChange={e=>select(entries[Number(e.target.value)])}>
      <option value="" disabled>기록 선택</option>
      {entries.map((item,i)=><option key={i} value={i}>{new Date(item.sample.stamp).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})} · {item.review.title}</option>)}
    </select>
    {selection && <><p>{won(selection.sample.price)} · {selection.review.reason} · {selection.review.next}</p>
      <small>다음 시가 매도와 계속 보유 후 종가 매도의 주당 차이 · 양수면 보유가 유리</small>
      <label>매도 비용·슬리피지 가정(%) <input type="number" min="0" max="10" step="0.01" value={cost}
        onChange={e=>setCost(Math.min(10,Math.max(0,Number(e.target.value))))}/></label>
      {error?"저장 일봉 조회 실패":!rows?"확인 중…":!rows.length?"이후 확정 일봉 부족":rows.map(r=>
        <p key={r.n}>{r.n}일 · {won((r.close-r.next_open)*(1-cost/100))} · 기간 저가 {won(r.low)} / 고가 {won(r.high)}</p>)}
    </>}
  </details>;
}

export function AddScenario({sample:s}:{sample:Sample}){
  const [qty,setQty]=useState("1"), [cash,setCash]=useState(""), [risk,setRisk]=useState("");
  const [assets,setAssets]=useState("");
  const budget=readBudget(), fee=budget.fee;
  const cap=seedPlan(budget)?.cap;
  const before=Math.max(0,Math.ceil(s.qty*(s.avg*(1+fee/100)-s.stop)));
  const weight=Number(assets)>0 && Number(assets)>=s.qty*s.price+Number(cash) ?
    ((s.qty+Number(qty))*s.price/Number(assets)*100).toFixed(1)+"%" : null;
  const result=addScenario(s,Number(qty),Number(cash),Number(risk),fee);
  return <details className="target-flow"><summary>추가 매수 가정 · 손실 계산</summary>
    <small>현재가 {won(s.price)} · 왕복 비용 {fee}% 반영 · 매수 추천 아님</small>
    <div className="portfolio-line">
      <label>수량 <input type="number" min="1" value={qty} onChange={e=>setQty(e.target.value)}/>주</label>
      <label>가용 현금 <input type="number" min="1" value={cash} onChange={e=>setCash(e.target.value)}/>원</label>
      <label>종목 손실 한도 <input type="number" min="1" value={risk} onChange={e=>setRisk(e.target.value)}/>원</label>
    </div>
    <label>총자산 (선택) <input type="number" min="1" value={assets} onChange={e=>setAssets(e.target.value)}/>원</label>
    {result?<><p>{s.price<s.avg?"물타기 · 반등 근거 확인 전 보류":"추가 매수 · 추세와 잔여 상승 여력 확인"} · 필요 금액 {won(result.need)} · 변경 평단 {won(result.average)} · 손절 시 예상 손실 {won(result.loss)}</p>
      <p>비용 포함 본전 약 {won(Math.ceil(result.average*(1+fee/100)))} · 손실 위험 {won(before)} → {won(result.loss)}
        {weight && " · 매수 후 비중 "+weight}</p>
      <strong>{result.cashExceeded?"현금 부족":result.riskExceeded?"손실 한도 초과":cap && s.qty*s.price+result.need>cap?"종목 예산 초과":"입력 한도 이내 · 추가 매수 근거 별도 확인"}</strong>
      <small>가격 급락이나 체결 지연으로 실제 손실은 더 커질 수 있어요.</small></>:
      <small>{s.price<=s.stop?"손절 기준 도달 · 추가 매수 보류":"수량·현금·손실 한도를 입력하세요."}</small>}
  </details>;
}
