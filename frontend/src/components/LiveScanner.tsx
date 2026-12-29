import {useEffect,useMemo,useState,useRef,type ReactNode} from "react";
import {fetchDomesticMarketSession,fetchStockQuote,type ScannerResponse,type ExplorationRow} from "../services/api";
import {getJevStockChoicePreview} from "../services/jevApi";
import {liveAction,closedVerdict,mostFrequent,diagnose,strongGroups,type Membership,compareNow,PAGE_SIZE,reviewHint,screenPool,TTL,usableQuote,type Reading} from "./liveScreen";
import {useJevSetup} from "./JevSetup";
import TabIcon from "./TabIcon";
import {Evidence,Regime,useReview} from "./LiveReview";
import type {HoldingStock} from "../services/holdingsApi";
import {Selection,useHeldLevels} from "./LiveSelection";
import "./liveScanner.css";

const clock=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"});
const phases:Record<string,string>={PRE_MARKET:"프리마켓",REGULAR:"정규장",AFTER_MARKET:"애프터마켓"};

type Leader = {name:string;market:string;day:string;up:number;n:number;excess:number;share:number;phase:string;codes:string[]};

type Props = {
  managed:Map<string,HoldingStock>; holdingsReady:boolean; adding:boolean;
  addWatch:(row:ExplorationRow)=>void; openHolding:(row:ExplorationRow)=>void; notice?:string|null;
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

export function LiveScanner({scan,cap,fee,invalid,analyze,review,live,setLive,note,setNote,managed,holdingsReady,adding,addWatch,openHolding,notice}:Props) {
  const all=useMemo(()=>screenPool(scan),[scan]);
  const [leaders,setLeaders]=useState<Leader[]>([]);
  const [rotation,setRotation]=useState<Leader>();
  const pool=useMemo(()=>rotation?all.filter(({stock})=>stock.market===rotation.market &&
    rotation.codes.includes(stock.code)):all,[all,rotation]);
  const [themes,setThemes]=useState<Membership>({});
  const [filter,setFilter]=useState("");
  useEffect(()=>{
    if (!live) return;
    const ctrl=new AbortController();
    void fetch("/api/market/current-themes",{signal:ctrl.signal}).then(r=>r.ok?r.json():null).then(data=>{
      if (!ctrl.signal.aborted && data?.fetched_on && data.members &&
          Object.values(data.members).every(v=>Array.isArray(v) && v.every(item=>typeof item==="string")))
      {
        setThemes(data.members);
        setLeaders(Array.isArray(data.leaders)?data.leaders:[]);
      }
    }).catch(()=>{ /* Industry labels remain usable. */ });
    return ()=>ctrl.abort();
  },[live]);
  const [offset,setOffset]=useState(0);
  const [revision,setRevision]=useState(0);
  const [session,setSession]=useState("");
  const [batch,setBatch]=useState<{done:number;rows:Reading[]}>({done:0,rows:[]});
  const [now,setNow]=useState(Date.now);
  const [tab,setTab]=useState("전체");
  const [chosen,setChosen]=useState("");
  const closed=session==="장 마감";
  const previous=useRef(new Map<string,Reading>());
  const empty=useMemo<Reading[]>(()=>[],[]);
  const owner=(stock:ExplorationRow)=>managed.get(stock.market+"-"+stock.code);
  const page=useMemo(()=>pool.slice(offset,offset+PAGE_SIZE),[pool,offset]);
  const capture=scan.prospective_capture?.canonical_capture_id || scan.prospective_capture?.capture_id || "";
  useEffect(()=>{
    if (revision<0) return;
    function sessionFailure(message:string){
      if (!revision && !previous.current.size) {
        setNote(message+" · 확정 일봉");
        setLive(false);
        return;
      }
      setNote(message+" · 시세 재시도");
      setBatch({done:page.length,rows:[]});
    }
    const ctrl=new AbortController();
    const signal=ctrl.signal;
    let timer:number|undefined;
    async function start(){
      const timeout=window.setTimeout(()=>ctrl.abort(),12000);
      try {
        const market=await fetchDomesticMarketSession({signal});
        if (signal.aborted) return;
        if (market.phase!=="CLOSED" && (!phases[market.phase] || market.quote_polling_allowed!==true || market.market_active===false)) {
          sessionFailure(market.phase==="INTERMISSION"?"시장 전환 중":"장 상태 미확인");
          return;
        }
        setLive(true);
        setNote(""); setSession(market.phase==="CLOSED"?"장 마감":phases[market.phase]);
        // Holidays and post-close sessions can omit the next open. Expire at KST midnight at the latest.
        const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(Date.now());
        const midnight=Date.parse(day+"T00:00:00+09:00")+86400000;
        const transition=Date.parse(market.next_transition_at??"");
        const until=Number.isFinite(transition)?Math.min(transition,midnight):midnight;
        timer=window.setTimeout(()=>{
          ctrl.abort(); setNote("시장 상태 변경 · 다시 조회하세요."); setBatch({done:page.length,rows:[]});
        },Math.max(0,until-Date.now()));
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
            if(reading) previous.current.set(code,reading);
            setNow(Date.now());
            setBatch(b=>({done:b.done+1,rows:reading?[...b.rows,reading]:b.rows}));
          }
        }
        await Promise.all([worker(),worker()]);
      } catch {
        if (!signal.aborted) sessionFailure("장 상태 조회 실패");
      } finally {window.clearTimeout(timeout);}
    }
    signal.onabort=()=>{setNote("조회 시간 초과 · 다시 확인하세요.");setBatch(b=>({...b,done:page.length}));};
    void start();
    return ()=>{signal.onabort=null;ctrl.abort();window.clearTimeout(timer);};
  },[page,revision,setLive,setNote]);
  useEffect(()=>{
    if (!live || closed || !batch.rows.length) return;
    const deadline=Math.min(...batch.rows.map(({quote:q})=>Math.min(
      Date.parse(q.received_at),Date.parse(q.provider_timestamp??q.received_at))))+TTL;
    const alarm=window.setTimeout(()=>setNow(Date.now()),Math.max(0,deadline-Date.now()+1));
    return ()=>window.clearTimeout(alarm);
  },[live,closed,batch.rows]);
  function run(next:number) {
    setBatch({done:0,rows:[]}); setNote(""); setSession(""); setOffset(next);
    setRevision(n=>Math.max(n,0)+1); setLive(true); setTab("전체"); setChosen(""); setFilter("");
  }
  const current=useReview(batch.rows,live && !closed && batch.done===page.length);
  const heldLevels=useHeldLevels(live && batch.done===page.length?batch.rows:empty,managed);
  if (!live) return null;
  const expired=!closed && batch.rows.some(({source,quote})=>!usableQuote(source.stock,quote,now));
  const groups=batch.done===page.length ? strongGroups(batch.rows,themes) : [];
  const strength=(code:string)=>groups.find(g=>g.codes.has(code));
  const leadership=(r:Reading)=>{
    const group=strength(r.source.stock.code);
    return group && Number(r.quote.change_rate)>=group.median ? group.median : 0;
  };
  const activeGroup=groups.find(g=>g.key===filter);
  const rows=batch.rows.map(r=>{
    const check=compareNow(r,cap,fee);
    const held=!!owner(r.source.stock)?.is_held;
    const verdict=closed?closedVerdict(check):diagnose(check,current,expired,fee);
    if(scan.partial_data || r.source.stock.data_date!==scan.requested_as_of)
      verdict.hold="시장 자료·기준일 확인 필요";
    if(!holdingsReady) verdict.hold="보유 여부 확인 필요";
    if(held) verdict.hold=expired?"시세 만료":heldLevels?.get(r.source.stock.code)??"보유 중 · 관리 계획 확인";
    return {...check,held,verdict};
  }).sort((a,b)=>Number(!!a.verdict.hold)-Number(!!b.verdict.hold) || a.group-b.group ||
      leadership(b)-leadership(a) ||
      page.indexOf(a.source)-page.indexOf(b.source));
  const originals=rows.filter(r=>r.source.sample!=null && r.source.candidate?.action==="ENTRY_CANDIDATE" &&
    r.quote.change_rate?.trim() && Number.isFinite(Number(r.quote.change_rate)));
  const affordable=rows.filter(r=>!r.over || r.held);
  const primary=affordable.filter(r=>!r.held && r.group<=1);
  const ready=primary.filter(c=>!c.verdict.hold);
  const crowded=groups.find(g=>ready.filter(c=>g.codes.has(c.source.stock.code)).length>1);
  const visible=affordable.filter(r=>!activeGroup||activeGroup.codes.has(r.source.stock.code));
  const tabs:Record<string,typeof rows>={"전체":visible,"검토":visible.filter(r=>!r.verdict.hold),
    "대기":visible.filter(r=>!r.held && r.verdict.hold),"보유":visible.filter(r=>r.held)};
  const shown=tabs[tab];
  const missing=page.filter(source=>!batch.rows.some(r=>r.source===source));
  const frequent=mostFrequent(tabs["대기"].map(c=>c.verdict.hold));
  const selected=rows.find(r=>r.source.stock.code===chosen);
  const won=(n?:number|null)=>n!=null && Number.isFinite(n)?n.toLocaleString("ko-KR")+"원":"미확인";
  const options=leaders.filter(g=>all.some(({stock})=>g.market===stock.market && g.codes.includes(stock.code)));
  const finished=batch.done===page.length;
  const incomplete=affordable.filter(c=>!c.held && liveAction(c,c.verdict.hold,closed)==="분석 미완료").length;
  return <section id="scanner-candidate-list" tabIndex={-1} className="live-screen" aria-label="현재가 탐색">
    <div className="live-bar">
      <button type="button" disabled={invalid} aria-pressed={live} onClick={()=>run(offset)}>
        <TabIcon name="scanner"/>{finished && missing.length?"시세 재시도":"최신 시세로 찾기"}</button>
      <button type="button" aria-pressed={!live} onClick={()=>{setLive(false);setRevision(-1);setNote("");}}>확정 일봉</button>
      <small role="status">{note || (session ? session+" · KIS 통합 "+rows.length+"/"+page.length+"개 확인" : "장 상태 확인 중")}</small>
      <small>기존 후보 · {scan.requested_as_of} 일봉 · {pool.length}개 중 {offset+Number(!!page.length)}~{offset+page.length}번째</small>
    </div>
    {(options.length>0 || rotation) && <details className="live-note" open={!!rotation}>
      <summary>{rotation?rotation.name+" · "+pool.length+"개 탐색":"강세 테마로 다시 탐색 · "+options.length+"개"}</summary>
      <small>현재 구성표 · 확정 일봉 5일 기준, 직전 5일과 비교 · 3개 이상 중 과반 상승, 중앙값이 지수보다 강하고 시장 거래대금 비중 증가 · 기존 탐색 대상만 조회</small>
      <div className="live-bar">
        {rotation && <button onClick={()=>{setRotation(undefined);run(0);}}>전체로 돌아가기</button>}
        {options.slice(0,6).map(g=><button key={g.market+g.name} aria-pressed={rotation===g}
          onClick={()=>{setRotation(g);run(0);}}>{g.name} · {g.phase}
          <small>{g.market} {g.day} · {g.up}/{g.n} 상승 · 지수 대비 +{g.excess}%p · 대금 비중 +{g.share}%p</small></button>)}
        {options.length>6 && <select aria-label="전체 강세 테마" value="" onChange={e=>{
          if (e.target.value) {setRotation(options[Number(e.target.value)]);run(0);}
        }}><option value="">더 보기</option>{options.map((g,i)=><option key={g.market+g.name} value={i}>
          {g.market} · {g.name} · {g.phase}</option>)}</select>}
      </div>
    </details>}
    <div className="live-results">
      <div className="live-bar live-tabs" role="group" aria-label="시세별 후보">
        {Object.entries(tabs).map(([key,list])=><button key={key} aria-pressed={tab===key}
          onClick={()=>setTab(key)}>{key} {list.length}</button>)}
      </div>
      <strong role="status">{invalid?"시드머니를 확인하세요":expired?"시세 만료 · 다시 조회하세요":
        !page.length?"분석할 후보가 없습니다":!finished?"시세 확인 중":!rows.length?"시세 미확인 · KIS 연결 확인":
        !closed && !current?"전략 재계산 중":closed?"장 마감 · 마지막 조회가 기준":ready.length?
        "추가 검토 "+ready.length+"개":incomplete?"지금은 진입 보류 · 분석 미완료 "+incomplete+"개":
        !affordable.length?"이번 목록은 모두 예산 초과":"지금은 진입 보류 · 검토 후보 없음"}</strong>
      {finished && !expired && !invalid && rows.length>0 && <>
        {!ready.length && frequent && (closed || current) && <small>{frequent[0]} · {frequent[1]}개</small>}
        {current && <Regime review={current}/>}
        {crowded && <small>집중 주의 · {crowded.key}에 검토 후보가 겹칩니다.</small>}
        {groups.length>0 && <div className="live-bar">
          {groups.slice(0,4).map(g=><button key={g.key} aria-pressed={g===activeGroup}
            onClick={()=>{setTab("전체");setFilter(g===activeGroup?"":g.key);}}>{g.key} +{g.median.toFixed(2)}% · {g.up}/{g.n} 상승</button>)}
        </div>}
        <details><summary>가격 조건 충족 {primary.length}개 · 예산 초과 {rows.length-affordable.length}개</summary>
          <small>보유 제외 · 가격 조건은 매수 신호가 아닙니다. 조회 묶음 내 3종목 중 ⅔ 이상이 오른 그룹의 중앙값 이상만 우선 표시합니다.</small>
          {originals.length>0 && <small>기존 진입 후보 전일 대비 {originals.filter(r=>Number(r.quote.change_rate)>0).length}/{originals.length} 상승 · 추천 이후 수익과 별도</small>}
        </details>
      </>}
      {scan.partial_data && <small>일부 시장 자료 누락</small>}
      {finished && missing.length>0 && <small>시세 미확인 {missing.length}개 제외 · 시세 재시도</small>}
      {notice && <small role="status">{notice}</small>}
      {!invalid && shown.map(check=>{
        const {source,price,quote,held,verdict}=check;
        const stock=source.stock;
        return <article key={stock.code} className="live-item">
          <button type="button" className="live-open" onClick={()=>setChosen(stock.code)} aria-label={stock.name+" 상세 보기"}>
            <span><b>{stock.name}</b><small>{held?"보유 중":rotation?.codes[0]===stock.code?"테마 5일 상승률 1위":strength(stock.code)?.key || quote.industry || stock.market}</small></span>
            <span><b>{won(price)}</b><small>{clock.format(Date.parse(quote.received_at))} 수신</small></span>
            <span><b className={verdict.hold?"":"reviewable"}>{expired?"재조회":held?"계획 확인":liveAction(check,verdict.hold,closed)}</b>
              <small>{!held && check.group===3 && verdict.hold===check.label && !expired ? check.condition.reference : verdict.hold || (verdict.signal?.crossing?"20일선 회복":"가격·손익비 충족 · 체결 확인")}</small></span>
          </button>
          <button type="button" onClick={()=>held?openHolding(stock):setChosen(stock.code)}>{held?"내 종목":"상세"} ›</button>
        </article>;
      })}
      {tab==="전체" && !activeGroup && !invalid && missing.map(({stock})=>{
        const old=previous.current.get(stock.code)?.quote;
        return <article key={stock.code} className="live-missing"><b>{stock.name}</b>
          <small>{finished?"시세 미확인":"조회 중"}{old?" · 이전 "+won(Number(old.current_price))+" ("+clock.format(Date.parse(old.received_at))+")":""}</small></article>;
      })}
      {finished && !shown.length && (tab!=="전체" || !missing.length) && <small>조건에 맞는 종목이 없습니다.</small>}
      <div className="live-bar">
        {offset>0 && <button onClick={()=>run(offset-PAGE_SIZE)}>이전 후보</button>}
        {offset+page.length<pool.length && <button onClick={()=>run(offset+page.length)}>다음 후보 확인 · {Math.min(PAGE_SIZE,pool.length-offset-page.length)}개 ›</button>}
      </div>
    </div>
    {selected && !invalid && (()=>{
      const {source,price,quote,verdict,fit,held}=selected;
      const {stock,candidate}=source;
      const risk=candidate?.entry_risk_guide?.risk;
      const watching=owner(stock)?.watch_enabled;
      return <Selection stock={stock} close={()=>setChosen("")}>
        <div className="drawer-price"><strong>{won(price)}</strong> <small>{clock.format(Date.parse(quote.received_at))} 수신 · {session}</small></div>
        <b>{expired?"시세 만료 · 다시 조회하세요":verdict.hold || "추가 검토 · 체결 가능 여부 확인"}</b>
        {held?<button onClick={()=>openHolding(stock)}>내 종목에서 관리 계획 확인 ›</button>:<>
          <div className="drawer-facts">
            <span><small>예산 내 최대</small>{expired?"재조회":fit?fit.shares+"주":"한도 미설정"}</span>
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
