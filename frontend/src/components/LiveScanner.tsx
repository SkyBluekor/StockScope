import {useEffect,useMemo,useState,useRef,type ReactNode} from "react";
import {fetchDomesticMarketSession,fetchStockQuote,type ScannerResponse,type ExplorationRow} from "../services/api";
import {getJevStockChoicePreview} from "../services/jevApi";
import {liveAction,resultState,closedVerdict,mostFrequent,diagnose,strongGroups,type Membership,compareNow,PAGE_SIZE,reviewHint,screenPool,quoteDeadline,usableQuote,type Reading,type Source} from "./liveScreen";
import {useJevSetup} from "./JevSetup";
import TabIcon from "./TabIcon";
import {Evidence,Regime,useReview} from "./LiveReview";
import type {HoldingStock} from "../services/holdingsApi";
import {Selection,useHeldLevels} from "./LiveSelection";
import "./liveScanner.css";
import {liveView,sourceKey,sessionIdentity,sessionDeadline,dueSources,nextRefresh,
  quoteForSession,savePrice,priceFailed,savedReading,cachedThemes,saveThemes,RETRY_MS,type Leader} from "./liveScannerState";

const clock=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"});
const phases:Record<string,string>={PRE_MARKET:"프리마켓",REGULAR:"정규장",AFTER_MARKET:"애프터마켓"};


type Props = {
  managed:Map<string,HoldingStock>; holdingsReady:boolean; adding:boolean;
  addWatch:(row:ExplorationRow)=>void; openHolding:(row:ExplorationRow)=>void; notice?:string|null;
  scan:ScannerResponse; viewKey:string; request:number; cap:number|null; fee:number; invalid:boolean;
  analyze:(row:ExplorationRow)=>void; review:(sample:number)=>ReactNode;
  note:string; setNote:(note:string)=>void; setLive:(active:boolean)=>void; live:boolean;
};

function JevCheck({check,capture,review,preload}:{
  check:ReturnType<typeof compareNow>; capture:string; review:Props["review"]; preload:boolean;
}){
  const {state}=useJevSetup();
  const [open,setOpen]=useState(false);
  const [hint,setHint]=useState<string|null>(null);
  const source=check.source, sample=source.sample;
  useEffect(()=>{
    setHint(null);
    if (open || !preload || !state?.enabled || !capture || sample==null) return;
    let current=true;
    void getJevStockChoicePreview(capture,sample).then(v=>{
      if (current) setHint(reviewHint(v,capture,source,check));
    }).catch(()=>{if(current)setHint("저장 기록 조회 실패");});
    return ()=>{current=false;};
  },[capture,source,sample,preload,open,state?.enabled,check.price]);
  if (sample==null || !capture) return null;
  return <>
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}><TabIcon name="ai"/> Jev 검토</button>
    {hint && !open && <small className="live-note">Jev 저장 의견 · {hint}</small>}
    {open && <div className="live-note">
      <small>분석일 기준 내 의견 검토 · 시세 전송 없음 · 비용 확인 후 1회 실행</small>
      {review(sample)}
    </div>}
  </>;
}

export function LiveScanner({scan,viewKey,request,cap,fee,invalid,analyze,review,live,setLive,note,setNote,managed,holdingsReady,adding,addWatch,openHolding,notice}:Props) {
  const memory=useMemo(()=>liveView(viewKey),[viewKey]);
  const base=useMemo(()=>screenPool(scan),[scan]);
  const [discovery,setDiscovery]=useState<ExplorationRow[]>([]);
  const [discoveryMode,setDiscoveryMode]=useState(false);
  const [discoveryStatus,setDiscoveryStatus]=useState("");
  useEffect(()=>{
    if(!live)return;
    const ctrl=new AbortController();
    setDiscoveryStatus("장중 발굴 확인 중");
    const params=new URLSearchParams({market:scan.market_scope,asof:scan.requested_as_of.replace(/-/g,"")});
    void fetch("/api/market/live-discovery?"+params,{signal:ctrl.signal}).then(async r=>{
      if(!r.ok)throw Error();
      const d=await r.json();
      if(ctrl.signal.aborted)return;
      if(d.status!=="READY"||!Array.isArray(d.rows))throw Error();
      setDiscovery(d.rows.filter((v:ExplorationRow)=>/^[0-9]{6}$/.test(v.code)&&["KOSPI","KOSDAQ"].includes(v.market)));
      setDiscoveryStatus("");
    }).catch(()=>{if(!ctrl.signal.aborted)setDiscoveryStatus("장중 순위 미확인");});
    return ()=>ctrl.abort();
  },[live,request,scan]);
  const all=useMemo(()=>[...base,...discovery.filter(x=>!base.some(b=>b.stock.code===x.code)).map(stock=>({stock}))],[base,discovery]);
  const [leaders,setLeaders]=useState<Leader[]>(()=>cachedThemes(Date.now())?.leaders??[]);
  const [rotation,setRotation]=useState<Leader|undefined>(memory.rotation);
  const pool=useMemo(()=>discoveryMode?discovery.flatMap(d=>{
    const found=all.find(x=>x.stock.code===d.code&&x.stock.market===d.market);return found?[found]:[];
  }):rotation?base.filter(({stock})=>stock.market===rotation.market&&rotation.codes.includes(stock.code)):base,[all,base,discovery,discoveryMode,rotation]);
  const [themes,setThemes]=useState<Membership>(()=>cachedThemes(Date.now())?.themes??{});
  const [filter,setFilter]=useState(memory.filter);
  useEffect(()=>{
    if (!live || cachedThemes(Date.now())) return;
    const ctrl=new AbortController();
    void fetch("/api/market/current-themes",{signal:ctrl.signal}).then(r=>r.ok?r.json():null).then(data=>{
      if (!ctrl.signal.aborted && data?.fetched_on && data.members &&
          Object.values(data.members).every(v=>Array.isArray(v) && v.every(item=>typeof item==="string")))
      {
        const items=Array.isArray(data.leaders)?data.leaders:[];
        saveThemes(data.members,items,Date.now());setThemes(data.members);setLeaders(items);
      }
    }).catch(()=>{ /* Industry labels remain usable. */ });
    return ()=>ctrl.abort();
  },[live]);
  const [offset,setOffset]=useState(memory.offset);
  const [revision,setRevision]=useState(0);
  const force=useRef(false);
  const lastRequest=useRef(request);
  const [session,setSession]=useState("");
  const [sessionKey,setSessionKey]=useState("");
  const [validUntil,setValidUntil]=useState(0);
  const [batch,setBatch]=useState<{done:number;rows:Reading[]}>({done:0,rows:[]});
  const [busy,setBusy]=useState(false);
  const [now,setNow]=useState(Date.now);
  const [tab,setTab]=useState(memory.tab);
  const [chosen,setChosen]=useState("");
  const closed=session==="장 마감";
  const empty=useMemo<Reading[]>(()=>[],[]);
  const owner=(stock:ExplorationRow)=>managed.get(stock.market+"-"+stock.code);
  const page=useMemo(()=>pool.slice(offset,offset+PAGE_SIZE),[pool,offset]);
  const capture=scan.prospective_capture?.canonical_capture_id || scan.prospective_capture?.capture_id || "";
  useEffect(()=>{
    Object.assign(memory,{offset,rotation,tab,filter});
  },[memory,offset,rotation,tab,filter]);
  useEffect(()=>{
    if (!live || invalid || !page.length) return;
    let disposed=false, running=false, timer:number|undefined;
    let sessionRequest:AbortController|undefined;
    let known:Awaited<ReturnType<typeof fetchDomesticMarketSession>>|undefined;
    let sessionAt=0, identity="";
    const attempted=new Map<string,number>();
    const work=new Map<string,AbortController>();
    const queued=new Map<string,Source>();
    let manual=force.current || lastRequest.current!==request;
    force.current=false;lastRequest.current=request;
    const schedule=(at:number)=>{
      window.clearTimeout(timer);
      if(!disposed&&!document.hidden)timer=window.setTimeout(()=>void refresh(),Math.max(0,at-Date.now()));
    };
    const publish=(id:string)=>{
      if(disposed)return;
      setNow(Date.now());
      const rows=page.flatMap(source=>{
        const reading=savedReading(memory,source,id);
        return reading?[reading]:[];
      });
      setBatch(old=>old.done===page.length && old.rows.length===rows.length &&
        old.rows.every((r,i)=>r.source===rows[i].source&&r.quote===rows[i].quote&&r.failed===rows[i].failed)?old:{done:page.length,rows});
    };
    const clearWork=()=>{
      work.forEach(c=>c.abort());work.clear();queued.clear();
      if(!disposed)setBusy(false);
    };
    // Three bounded independent flights, not a batch barrier. A slow symbol
    // can occupy one slot but cannot postpone due peers until its timeout.
    const dispatch=(id:string,end:number)=>{
      while(!disposed&&!document.hidden&&work.size<3&&queued.size&&Date.now()<end){
        const [k,source]=queued.entries().next().value!;
        queued.delete(k);
        const ctrl=new AbortController();
        work.set(k,ctrl);
        const timeout=window.setTimeout(()=>ctrl.abort(),8000);
        void (async()=>{
          let received=false,accepted=false;
          try{
            const q=await fetchStockQuote(source.stock.code,source.stock.market,{signal:ctrl.signal});
            if(!disposed&&!ctrl.signal.aborted&&identity===id&&Date.now()<end&&usableQuote(source.stock,q,Date.now())){
              const old=quoteForSession(memory,source,id);
              if(!old||Date.parse(q.received_at)>=Date.parse(old.received_at)&&
                (q.provider_timestamp==null||old.provider_timestamp==null||Date.parse(q.provider_timestamp)>=Date.parse(old.provider_timestamp))){
                savePrice(memory,source,q,id);received=true;accepted=quoteDeadline(q)-Date.now()>3000;
              }
            }
          }catch{/* Local timeout and provider errors are retried independently. */}
          finally{
            window.clearTimeout(timeout);
            if(work.get(k)!==ctrl)return;
            work.delete(k);
            if(!disposed&&identity===id&&!document.hidden){
              if(!received){
                const prior=quoteForSession(memory,source,id);
                if(!prior||!usableQuote(source.stock,prior,Date.now()))priceFailed(memory,source,id);
              }
              attempted.set(k,Date.now()+(accepted?3000:RETRY_MS));
              publish(id);dispatch(id,end);
              setBusy(work.size>0||queued.size>0);
              // Do not cancel or restart the quotes already in flight.
              if(!running)schedule(Date.now()+250);
            }
          }
        })();
      }
      if(!disposed)setBusy(work.size>0||queued.size>0);
    };
    async function refresh(){
      if(disposed||running||document.hidden)return;
      running=true;setNow(Date.now());window.clearTimeout(timer);
      let next=Date.now()+1000;
      try{
        const checked=Date.now();
        if(!known||sessionDeadline(known,checked)<=checked||sessionAt<=checked){
          const ctrl=new AbortController();sessionRequest=ctrl;
          const timeout=window.setTimeout(()=>ctrl.abort(),5000);
          try {known=await fetchDomesticMarketSession({signal:ctrl.signal});}
          finally {window.clearTimeout(timeout);}
          if(disposed||ctrl.signal.aborted||document.hidden)return;
          sessionAt=Date.now()+30000;
        }
        const now=Date.now(),market=known,end=sessionDeadline(market,now);
        if(end<=now||market.phase!=="CLOSED"&&(!phases[market.phase]||market.quote_polling_allowed!==true||market.market_active===false)){
          clearWork();known=undefined;setSession("");setSessionKey("");setValidUntil(0);setBatch({done:page.length,rows:[]});
          setNote("장 상태 미확인 · 시세 재시도");
          if(memory.live===undefined&&!manual&&!memory.prices.size)setLive(false);
          next=end>now?Math.min(end,now+15000):now+15000;
          return;
        }
        const id=sessionIdentity(market,now);
        if(identity!==id){clearWork();attempted.clear();identity=id;}
        const isClosed=market.phase==="CLOSED";
        setSession(isClosed?"장 마감":phases[market.phase]);setSessionKey(id);setValidUntil(end);setNote("");
        for(const source of dueSources(page,memory,id,isClosed,now,attempted,manual)){
          const k=sourceKey(source);
          if(!work.has(k)&&!queued.has(k))queued.set(k,source);
        }
        manual=false;publish(id);dispatch(id,end);
        next=isClosed?(work.size||queued.size?now+1000:end):Math.min(end,sessionAt,
          work.size||queued.size?now+1000:nextRefresh(page,memory,id,now,attempted));
      }catch{
        if(!disposed&&!document.hidden){
          known=undefined;clearWork();setSession("");setSessionKey("");setValidUntil(0);setBatch({done:page.length,rows:[]});
          setNote("장 상태 조회 실패 · 다시 확인 중");
          if(!manual&&!memory.prices.size&&memory.live===undefined)setLive(false);
          next=Date.now()+15000;
        }
      }finally{
        running=false;if(!disposed)schedule(next);
      }
    }
    const resume=()=>{
      setNow(Date.now());
      if(document.hidden){window.clearTimeout(timer);sessionRequest?.abort();clearWork();}
      else{known=undefined;void refresh();}
    };
    void refresh();
    document.addEventListener("visibilitychange",resume);
    return ()=>{
      disposed=true;sessionRequest?.abort();clearWork();window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",resume);
    };
  },[page,revision,request,live,invalid,memory,setLive,setNote]);
  useEffect(()=>{
    if(!live||!session)return;
    const deadline=Math.min(...[validUntil,...(closed?[]:batch.rows.map(({quote})=>quoteDeadline(quote)))].filter(t=>t>now));
    if(!Number.isFinite(deadline))return;
    const alarm=window.setTimeout(()=>setNow(Date.now()),Math.max(0,deadline-Date.now()+1));
    return ()=>window.clearTimeout(alarm);
  },[live,closed,batch.rows,now,session,validUntil]);
  function run(next:number,manual=false) {
    force.current=manual;
    if(next!==offset){setBatch({done:0,rows:[]});setChosen("");}
    setNote("");setOffset(next);
    setRevision(n=>n+1);setLive(true);
    if(next!==offset){setTab("전체");setFilter("");}
  }
  const sessionValid=!!session && now<validUntil;
  const freshSignature=batch.rows.map(r=>sessionValid && page.includes(r.source) &&
    (!r.failed&&(closed||usableQuote(r.source.stock,r.quote,now)))?"1":"0").join("");
  const freshRows=useMemo(()=>batch.rows.filter((_,i)=>freshSignature[i]==="1"),[batch.rows,freshSignature]);
  const current=useReview(freshRows,live && sessionValid && !closed,
    live && sessionValid && !closed,sessionKey+":"+viewKey+":"+offset+":"+(discoveryMode?"discovery":rotation?.name??"base"),revision);
  const heldLevels=useHeldLevels(live && sessionValid?freshRows:empty,managed);
  if (!live) return null;
  const expiredCount=batch.rows.filter(r=>page.includes(r.source)&&(!sessionValid || r.failed || !closed&&!usableQuote(r.source.stock,r.quote,now))).length;
  const groups=strongGroups(freshRows,themes);
  const strength=(code:string)=>groups.find(g=>g.codes.has(code));
  const activeGroup=groups.find(g=>g.key===filter);
  const rows=batch.rows.filter(r=>page.includes(r.source)).map(r=>{
    const expired=!sessionValid || !!r.failed || (!closed && !usableQuote(r.source.stock,r.quote,now));
    const check=compareNow(r,cap,fee);
    const held=!!owner(r.source.stock)?.is_held;
    const verdict=closed && !expired?closedVerdict(check):diagnose(check,current,expired,fee);
    if(scan.partial_data || r.source.stock.strategy!=="auto" && r.source.stock.data_date!==scan.requested_as_of)
      verdict.hold="시장 자료·기준일 확인 필요";
    if(!holdingsReady) verdict.hold="보유 여부 확인 필요";
    if(held) verdict.hold=expired?"시세 만료":heldLevels?.get(r.source.stock.code)??"보유 중 · 관리 계획 확인";
    if(expired) verdict.hold=closed?"이전 시세 · 시세 재시도":"이전 시세 · 자동 갱신 대기";
    return {...check,held,verdict,expired,state:resultState(check,verdict,current,closed,expired,held)};
  });
  const originals=rows.filter(r=>!r.expired && r.source.sample!=null && r.source.candidate?.action==="ENTRY_CANDIDATE" &&
    r.quote.change_rate?.trim() && Number.isFinite(Number(r.quote.change_rate)));
  const affordable=rows.filter(r=>!r.over || r.held);
  const primary=affordable.filter(r=>!r.held && !r.expired && r.group<=1);
  const ready=primary.filter(c=>c.state==="complete"&&!c.verdict.hold);
  const crowded=groups.find(g=>ready.filter(c=>g.codes.has(c.source.stock.code)).length>1);
  const visible=affordable.filter(r=>r.state==="complete"&&(!activeGroup||activeGroup.codes.has(r.source.stock.code)));
  const tabs:Record<string,typeof rows>={"전체":visible,"검토":visible.filter(r=>!r.verdict.hold),
    "대기":visible.filter(r=>!r.held && r.verdict.hold),"보유":visible.filter(r=>r.held)};
  const shown=tabs[tab];
  const missing=page.filter(source=>!batch.rows.some(r=>r.source===source));
  const frequent=mostFrequent(tabs["대기"].map(c=>c.verdict.hold));
  const selected=rows.find(r=>r.source.stock.code===chosen);
  const won=(n?:number|null)=>n!=null && Number.isFinite(n)?n.toLocaleString("ko-KR")+"원":"미확인";
  const options=leaders.filter(g=>all.some(({stock})=>g.market===stock.market && g.codes.includes(stock.code)));
  const finished=batch.done===page.length && !busy;
  const pending=affordable.filter(c=>c.state==="pending").length+(!finished?missing.length:0);
  const excluded=affordable.filter(c=>c.state==="unavailable"||c.state==="stale");
  const notQuoted=finished?missing:[];
  const completed=affordable.filter(c=>c.state==="complete").length;
  const waiting=pending>0||!rows.length&&!finished;
  return <section id="scanner-candidate-list" tabIndex={-1} className="live-screen" aria-label="현재가 탐색">
    <div className="live-bar">
      <button type="button" disabled={invalid || busy&&!rows.length} aria-pressed={live} onClick={()=>run(offset,true)}>
        <TabIcon name="scanner"/>{finished && missing.length?"시세 재시도":"최신 시세로 찾기"}</button>
      <button type="button" aria-pressed={!live} onClick={()=>{setLive(false);setNote("");}}>확정 일봉</button>
      <small role="status">{note || (session ? session+" · KIS 통합 "+freshRows.length+"/"+page.length+"개 확인" : "장 상태 확인 중")}</small>
      <small>{discoveryMode?"장중 순위 발굴":"일봉 기준 후보"} · {scan.requested_as_of} · {pool.length}개 중 {offset+Number(!!page.length)}~{offset+page.length}번째</small>
    </div>
    {(discovery.length>0||discoveryMode) && <div className="live-bar">
      <button aria-pressed={discoveryMode} onClick={()=>{setDiscoveryMode(!discoveryMode);setRotation(undefined);setFilter("");run(0);}}>
        {discoveryMode?"기존 후보 보기":"장중 발굴 · "+discovery.length+"개"}</button>
      <small>거래량 증가·거래대금 순위 · 신규 조건 검증 별도</small>
    </div>}
    {discoveryStatus && <small>{discoveryStatus}</small>}
    {!discoveryMode && (options.length>0 || rotation) && <details className="live-note" open={!!rotation}>
      <summary>{rotation?rotation.name+" · "+pool.length+"개 탐색":"강세 테마로 다시 탐색 · "+options.length+"개"}</summary>
      <small>현재 구성표 · 확정 일봉 5일 기준, 직전 5일과 비교 · 3개 이상 중 과반 상승, 중앙값이 지수보다 강하고 시장 거래대금 비중 증가 · 기존 탐색 대상만 조회</small>
      <div className="live-bar">
        {rotation && <button onClick={()=>{setRotation(undefined);setTab("전체");setFilter("");setChosen("");run(0);}}>전체로 돌아가기</button>}
        {options.slice(0,6).map(g=><button key={g.market+g.name} aria-pressed={rotation===g}
          onClick={()=>{setRotation(g);setTab("전체");setFilter("");setChosen("");run(0);}}>{g.name} · {g.phase}
          <small>{g.market} {g.day} · {g.up}/{g.n} 상승 · 지수 대비 +{g.excess}%p · 대금 비중 +{g.share}%p</small></button>)}
        {options.length>6 && <select aria-label="전체 강세 테마" value="" onChange={e=>{
          if (e.target.value) {setRotation(options[Number(e.target.value)]);setTab("전체");setFilter("");setChosen("");run(0);}
        }}><option value="">더 보기</option>{options.map((g,i)=><option key={g.market+g.name} value={i}>
          {g.market} · {g.name} · {g.phase}</option>)}</select>}
      </div>
    </details>}
    <div className="live-results">
      <div className="live-bar live-tabs" role="group" aria-label="시세별 후보">
        {Object.entries(tabs).map(([key,list])=><button key={key} aria-pressed={tab===key}
          onClick={()=>setTab(key)}>{key} {list.length}</button>)}
      </div>
      <strong role="status">{invalid?"시드머니를 확인하세요":
        !page.length?"분석할 후보가 없습니다":waiting&&!completed?"후보 분석 중":ready.length?
        "매수 검토 가능 "+ready.length+"개":waiting?"완료된 후보부터 표시 중":
        !rows.length?"시세 미확인 · KIS 연결 확인":!affordable.length?"이번 목록은 모두 예산 초과":
        !completed?"판단 가능한 결과 없음":closed?"장 마감 · 마지막 조회가 기준":"현재 매수 검토 가능 후보 없음"}</strong>
      {!!page.length && <small role="status">분석 완료 {completed}개{pending>0?" · 분석 중 "+pending+"개":""}{excluded.length+notQuoted.length>0?" · 판단 제외 "+(excluded.length+notQuoted.length)+"개":""}{expiredCount?" · "+expiredCount+"개 이전 시세":""}</small>}
      {batch.done===page.length && !invalid && batch.rows.length>0 && <>
        {!ready.length && frequent && (closed || current) && <small>{frequent[0]} · {frequent[1]}개</small>}
        {current && <Regime review={current}/>}
        {crowded && <small>집중 주의 · {crowded.key}에 검토 후보가 겹칩니다.</small>}
        {groups.length>0 && <div className="live-bar">
          {groups.slice(0,4).map(g=><button key={g.key} aria-pressed={g===activeGroup}
            onClick={()=>{setTab("전체");setFilter(g===activeGroup?"":g.key);}}>{g.key} +{g.median.toFixed(2)}% · {g.up}/{g.n} 상승</button>)}
        </div>}
        <details><summary>가격 조건 충족 {primary.length}개 · 예산 초과 {rows.length-affordable.length}개</summary>
          <small>가격 충족 ≠ 매수 신호 · 조회 종목 기준 강세 그룹</small>
          {originals.length>0 && <small>기존 진입 후보 전일 대비 {originals.filter(r=>Number(r.quote.change_rate)>0).length}/{originals.length} 상승 · 추천 이후 수익과 별도</small>}
        </details>
      </>}
      {scan.partial_data && <small>일부 시장 자료 누락</small>}
      {!invalid && (excluded.length>0||notQuoted.length>0) && <details className="live-note" aria-label="판단 제외 상세">
        <summary>판단 제외 {excluded.length+notQuoted.length}개 · 이유 보기</summary>
        {excluded.map(r=><div key={r.source.stock.code} className="live-missing"><b>{r.source.stock.name}</b><small>{r.expired?"이전 시세 · 자동 갱신 대기":r.verdict.hold}</small></div>)}
        {notQuoted.map(({stock})=>{const old=memory.prices.get(stock.market+":"+stock.code)?.quote;return <div key={stock.code} className="live-missing"><b>{stock.name}</b><small>시세 미확인 · KIS 연결 확인{old?" · 이전 "+won(Number(old.current_price)):""}</small></div>})}
        <button type="button" onClick={()=>run(offset,true)}>다시 확인</button>
      </details>}
      {notice && <small role="status">{notice}</small>}
      {!invalid && shown.map(check=>{
        const {source,price,quote,held,verdict,expired}=check;
        const stock=source.stock;
        return <article key={stock.code} className="live-item">
          <button type="button" className="live-open" onClick={()=>setChosen(stock.code)} aria-label={stock.name+" 상세 보기"}>
            <span><b>{stock.name}</b><small>{held?"보유 중":rotation?.codes[0]===stock.code?"테마 5일 상승률 1위":strength(stock.code)?.key || quote.industry || stock.market}</small></span>
            <span><b>{won(price)}</b><small>{clock.format(Date.parse(quote.received_at))} {expired?"이전 시세":"수신"}</small></span>
            <span><b className={verdict.hold?"":"reviewable"}>{expired?(closed?"이전 시세":"갱신 대기"):held?"계획 확인":liveAction(check,verdict.hold,closed)}</b>
              <small>{!held && check.group===3 && verdict.hold===check.label && !expired ? check.condition.reference : verdict.hold || (verdict.signal?.crossing?"20일선 회복":"가격·손익비 충족 · 체결 확인")}</small>{verdict.signal?.alternative && !held && !expired && <small>장중 다른 전략 포착 · 검증 전</small>}</span>
          </button>
          <button type="button" onClick={()=>held?openHolding(stock):setChosen(stock.code)}>{held?"내 종목":"상세"} ›</button>
        </article>;
      })}
      {!waiting && !shown.length && completed>0 && <small>조건에 맞는 완료 결과가 없습니다.</small>}
      <div className="live-bar">
        {offset>0 && <button onClick={()=>run(offset-PAGE_SIZE)}>이전 후보</button>}
        {offset+page.length<pool.length && <button onClick={()=>run(offset+page.length)}>다음 후보 확인 · {Math.min(PAGE_SIZE,pool.length-offset-page.length)}개 ›</button>}
      </div>
    </div>
    {selected && !invalid && (()=>{
      const {source,price,quote,verdict,fit,held,expired}=selected;
      const {stock,candidate}=source;
      const risk=candidate?.entry_risk_guide?.risk;
      const watching=owner(stock)?.watch_enabled;
      return <Selection stock={stock} close={()=>setChosen("")}>
        <div className="drawer-price"><strong>{won(price)}</strong> <small>{clock.format(Date.parse(quote.received_at))} 수신 · {session}</small></div>
        <b>{expired?"이전 시세 · 자동 갱신 대기":liveAction(selected,verdict.hold,closed)+(verdict.hold?" · "+verdict.hold:" · 체결 가능 여부 확인")}</b>
        {held?<button onClick={()=>openHolding(stock)}>내 종목에서 관리 계획 확인 ›</button>:<>
          <div className="drawer-facts">
            <span><small>예산 내 최대</small>{expired?"갱신 대기":fit?fit.shares+"주":"한도 미설정"}</span>
            <span><small>손절 참고</small>{won(risk?.invalidation_price??stock.price_check?.stop)}</span>
            <span><small>1차 목표</small>{won(risk?.target1_price??stock.price_check?.target)}</span>
          </div>
          <small>{stock.data_date} 전략 · {selected.condition.reference}</small>
        </>}
        <div className="live-bar">
          {!held && <button disabled={!holdingsReady || adding} onClick={()=>watching?openHolding(stock):void addWatch(stock)}>
            <TabIcon name="watch"/>{watching?"관심 등록됨":"관심 등록"}</button>}
          <button type="button" onClick={()=>analyze(stock)}>종목 분석 ›</button>
        </div>
        {notice && <small role="status">{notice}</small>}
        <Evidence check={selected} verdict={verdict}/>
        <JevCheck check={selected} capture={capture} review={review} preload={finished && primary.indexOf(selected)>=0 && primary.indexOf(selected)<3}/>
      </Selection>;
    })()}
  </section>;
}
