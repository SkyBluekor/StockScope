import {useEffect,useMemo,useState,type ReactNode} from "react";
import {fetchDomesticMarketSession,fetchStockQuote,type ScannerResponse,type ExplorationRow} from "../services/api";
import {getJevStockChoicePreview} from "../services/jevApi";
import {strongGroups,type Membership,compareNow,PAGE_SIZE,reviewHint,screenPool,TTL,usableQuote,type Reading} from "./liveScreen";
import {useJevSetup} from "./JevSetup";
import TabIcon from "./TabIcon";
import "./liveScanner.css";

const clock=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"});
const phases:Record<string,string>={PRE_MARKET:"프리마켓",REGULAR:"정규장",AFTER_MARKET:"애프터마켓"};

type Props = {
  scan:ScannerResponse; cap:number|null; fee:number; invalid:boolean;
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

export function LiveScanner({scan,cap,fee,invalid,analyze,review,live,setLive,note,setNote}:Props) {
  const pool=useMemo(()=>screenPool(scan),[scan]);
  const [themes,setThemes]=useState<Membership>({});
  const [filter,setFilter]=useState("");
  useEffect(()=>{
    if (!live) return;
    const ctrl=new AbortController();
    void fetch("/api/market/current-themes",{signal:ctrl.signal}).then(r=>r.ok?r.json():null).then(data=>{
      if (!ctrl.signal.aborted && data?.fetched_on && data.members &&
          Object.values(data.members).every(v=>Array.isArray(v) && v.every(item=>typeof item==="string")))
        setThemes(data.members);
    }).catch(()=>{ /* Industry labels remain usable. */ });
    return ()=>ctrl.abort();
  },[live]);
  const [offset,setOffset]=useState(0);
  const [revision,setRevision]=useState(0);
  const [session,setSession]=useState("");
  const [batch,setBatch]=useState<{done:number;rows:Reading[]}>({done:0,rows:[]});
  const [now,setNow]=useState(Date.now);
  const [showAll,setShowAll]=useState(false);
  const page=useMemo(()=>pool.slice(offset,offset+PAGE_SIZE),[pool,offset]);
  const capture=scan.prospective_capture?.canonical_capture_id || scan.prospective_capture?.capture_id || "";
  useEffect(()=>{
    if (revision<0) return;
    const ctrl=new AbortController();
    const signal=ctrl.signal;
    let timer:number|undefined;
    async function start(){
      const timeout=window.setTimeout(()=>ctrl.abort(),12000);
      try {
        const market=await fetchDomesticMarketSession({signal});
        if (signal.aborted) return;
        if (!phases[market.phase] || market.quote_polling_allowed!==true || market.market_active===false) {
          setNote(market.phase==="CLOSED"?"장 마감 · 확정 일봉":market.phase==="INTERMISSION"?"시장 전환 중":"장 상태 미확인 · 확정 일봉");
          setLive(false);
          return;
        }
        setLive(true);
        setNote(""); setSession(phases[market.phase]);
        const transition=Date.parse(market.next_transition_at??"");
        if (Number.isFinite(transition)) timer=window.setTimeout(()=>{
          ctrl.abort(); setNote("시장 상태 변경 · 다시 조회하세요."); setBatch({done:page.length,rows:[]});
        },Math.max(0,transition-Date.now()));
        let cursor=0;
        async function worker(){
          while (!signal.aborted && cursor<page.length) {
            const source=page[cursor++];
            const {code,market}=source.stock;
            let item:Reading|undefined;
            try {
              const quote=await fetchStockQuote(code,market,{signal});
              if (usableQuote(source.stock,quote,Date.now())) item={source,quote};
            } catch { /* Isolate missing quotes. Never substitute an analysis close. */ }
            if (signal.aborted) return;
            const reading=item;
            setNow(Date.now());
            setBatch(b=>({done:b.done+1,rows:reading?[...b.rows,reading]:b.rows}));
          }
        }
        await Promise.all([worker(),worker()]);
      } catch {
        if (!signal.aborted) {setNote("장 상태 조회 실패 · 확정 일봉");setLive(false);}
      } finally {window.clearTimeout(timeout);}
    }
    signal.onabort=()=>{setNote("조회 시간 초과 · 다시 확인하세요.");setBatch(b=>({...b,done:page.length}));};
    void start();
    return ()=>{signal.onabort=null;ctrl.abort();window.clearTimeout(timer);};
  },[page,revision,setLive,setNote]);
  useEffect(()=>{
    if (!live || !batch.rows.length) return;
    const deadline=Math.min(...batch.rows.map(({quote:q})=>Math.min(
      Date.parse(q.received_at),Date.parse(q.provider_timestamp??q.received_at))))+TTL;
    const alarm=window.setTimeout(()=>setNow(Date.now()),Math.max(0,deadline-Date.now()+1));
    return ()=>window.clearTimeout(alarm);
  },[live,batch.rows]);
  function run(next:number) {
    setBatch({done:0,rows:[]}); setNote(""); setSession(""); setOffset(next);
    setRevision(n=>Math.max(n,0)+1); setLive(true); setShowAll(false); setFilter("");
  }
  if (!live) return null;
  const expired=batch.rows.some(({source,quote})=>!usableQuote(source.stock,quote,now));
  const groups=batch.done===page.length ? strongGroups(batch.rows,themes) : [];
  const strength=(code:string)=>groups.find(g=>g.codes.has(code));
  const activeGroup=groups.find(g=>g.key===filter);
  const rows=batch.rows.map(r=>compareNow(r,cap,fee))
    .sort((a,b)=>a.group-b.group ||
      (strength(b.source.stock.code)?.median??0)-(strength(a.source.stock.code)?.median??0) ||
      page.indexOf(a.source)-page.indexOf(b.source));
  const originals=rows.filter(r=>r.source.sample!=null && r.source.candidate?.action==="ENTRY_CANDIDATE" &&
    r.quote.change_rate?.trim() && Number.isFinite(Number(r.quote.change_rate)));
  const affordable=rows.filter(r=>!r.over);
  const primary=affordable.filter(r=>r.group<=1);
  const shown=activeGroup ? affordable.filter(r=>activeGroup.codes.has(r.source.stock.code)) : showAll || primary.length===0 ? affordable : primary;
  const finished=batch.done===page.length;
  return <section id="scanner-candidate-list" tabIndex={-1} className="live-screen" aria-label="현재가 탐색">
    <div className="live-bar">
      <button type="button" disabled={invalid} aria-pressed={live} onClick={()=>run(offset)}>
        <TabIcon name="scanner"/>현재가 새로고침</button>
      <button type="button" aria-pressed={!live} onClick={()=>{setLive(false);setRevision(-1);setNote("");}}>확정 일봉</button>
      <small role="status">{note || (session ? session+" · KIS 통합 "+batch.done+"/"+page.length+"개 확인" : "장 상태 확인 중")}</small>
    </div>
    <div className="live-results">
      <strong>{invalid?"시드머니를 확인하세요":expired?"조회 시점 결과 · 현재가 새로고침 필요":
        !page.length?"분석할 후보가 없습니다":finished&&!rows.length?"시세 없음 · KIS 실계좌 시세 연결 확인":
        "가격 조건 충족 "+primary.length+"개"+(cap!==null?" · 예산 내 "+affordable.length+"개":"")}</strong>
      <small>기본·추가 후보 {pool.length}개 중 {offset+Number(!!page.length)}~{offset+page.length}번째 · {scan.requested_as_of} 전략 가격과 비교 · 매수 신호 아님</small>
      {scan.partial_data && <small>일부 시장 자료 누락 · 확인 가능한 후보만 비교합니다.</small>}
      {finished && originals.length>0 && <small>이 묶음의 기존 진입 후보 · 전일 대비 {originals.filter(r=>Number(r.quote.change_rate)>0).length}/{originals.length} 상승 · 추천 후 수익률과 별도</small>}
      {batch.done>rows.length && <small>시세 미확인 {batch.done-rows.length}개 제외</small>}
      {finished && rows.length>0 && <>
        <div className="live-bar">
          {groups.slice(0,4).map(g=><button key={g.key} aria-pressed={g===activeGroup}
            onClick={()=>setFilter(g===activeGroup?"":g.key)}>{g.key} +{g.median.toFixed(2)}% · {g.up}/{g.n} 상승</button>)}
          <small>{Object.keys(themes).length===0?"테마 자료 미확인 · ":""}{groups.length?"조회 묶음 내 등락률 중앙값 · 같은 조건에서 우선 표시":"동반 강세 미확인 · 조회 묶음 내 3종목 이상, ⅔ 이상 상승 기준"}</small>
        </div>
        {groups.length>0 && <small>테마·업종별 3종목 이상 중 ⅔ 이상 상승 · 시장 전체 순위는 미확인</small>}
        {activeGroup && !shown.length && <small>이 그룹에 예산 내 종목이 없습니다.</small>}
      </>}
      {!invalid && shown.map(check=>{
        const {source,price,quote,fit}=check;
        const stock=source.stock;
        return <article key={stock.code} className="live-item">
          <div><b>{stock.name}</b><small>{stock.code} · {clock.format(Date.parse(quote.received_at))} 수신</small><small>{strength(stock.code)?.key ?? quote.industry}</small></div>
          <div><b>{price.toLocaleString("ko-KR")}원</b><small>{quote.change_rate?.trim() && Number.isFinite(Number(quote.change_rate)) && (Number(quote.change_rate)>0?"+":"")+Number(quote.change_rate).toFixed(2)+"% · "}{fit?"예산상 최대 "+fit.shares+"주":stock.market}</small></div>
          <div><b>{check.label}</b><small>{check.condition.reference}</small></div>
          <button type="button" onClick={()=>analyze(stock)}>종목 분석 ›</button>
          <JevCheck check={check} capture={capture} review={review} preload={finished && primary.indexOf(check)>=0 && primary.indexOf(check)<3}/>
        </article>;
      })}
      <div className="live-bar">
        {!activeGroup && primary.length>0 && affordable.length>primary.length && <button onClick={()=>setShowAll(!showAll)}>
          {showAll?"가격 조건 충족만":"대기·확인 "+(affordable.length-primary.length)+"개 보기"}</button>}
        {offset>0 && <button onClick={()=>run(offset-PAGE_SIZE)}>이전 묶음</button>}
        {offset+page.length<pool.length && <button onClick={()=>run(offset+page.length)}>다음 {Math.min(PAGE_SIZE,pool.length-offset-page.length)}개 탐색 ›</button>}
      </div>
    </div>
  </section>;
}
