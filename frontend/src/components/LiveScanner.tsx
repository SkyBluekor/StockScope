import {reviewGate,validateObservedCandidates} from "./liveCandidate";
import {startSearch,resumeSearch,finishPage,searchCounts,searchReasons,MAX_SEARCH_MS,type SearchJob} from "./liveSearch";
import {recordEntryNotice,subscribeEntryMonitor,entryMonitorStatus} from "./entryMonitor";
import {entryKey,savedPlanReason,type EntryPlan} from "../services/entryPlan";
import ConditionalPlans from "./ConditionalPlans";
import {useEffect,useMemo,useState,useRef,useSyncExternalStore,type ReactNode} from "react";
import {type ScannerResponse,type ExplorationRow} from "../services/api";
import {getJevStockChoicePreview} from "../services/jevApi";
import {liveAction,resultState,latestVerdict,quoteBasis,mostFrequent,strongGroups,type Membership,compareNow,PAGE_SIZE,reviewHint,screenPool,type Reading,type Source,quoteDeadline} from "./liveScreen";
import {referenceTick} from "../services/priceOutlook";
import {useJevSetup} from "./JevSetup";
import TabIcon from "./TabIcon";
import {Evidence,Regime} from "./LiveReview";
import type {HoldingStock} from "../services/holdingsApi";
import CurrentEntryCheck from "./CurrentEntryCheck";
import {Selection,useHeldLevels} from "./LiveSelection";
import "./liveScanner.css";
import {liveView,sourceKey,sessionDeadline,historyFailure,nextRoundAt,RETRY_ROUND_MS,cachedThemes,saveThemes,type Leader} from "./liveScannerState";
import {cachedRound,runSharedRound,type ScanRound} from "./liveScanRound";

const clock=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"});
const historyRepairAttempts=new Set<string>();
const discoveries=new Map<string,{at:number;rows:ExplorationRow[];status:string}>();
const phases:Record<string,string>={PRE_MARKET:"프리마켓",REGULAR:"정규장",AFTER_MARKET:"애프터마켓"};


type Props = {
  managed:Map<string,HoldingStock>; holdingsReady:boolean; adding:boolean;
  addWatch:(row:ExplorationRow)=>void; openHolding:(row:ExplorationRow)=>void; notice?:string|null;
  scan:ScannerResponse; entryPlan:EntryPlan|null; excluded:ReadonlySet<string>; viewKey:string; request:number; cap:number|null; fee:number; invalid:boolean;
  analyze:(row:ExplorationRow)=>void; review:(sample:number)=>ReactNode;
  repairHistory:()=>void; note:string; setNote:(note:string)=>void; setLive:(active:boolean)=>void; live:boolean;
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

export function LiveScanner({scan,viewKey,request,cap,fee,invalid,analyze,review,live,setLive,note,setNote,managed,holdingsReady,adding,addWatch,openHolding,notice,repairHistory,entryPlan,excluded:manualExcluded}:Props) {
  const memory=useMemo(()=>liveView(viewKey),[viewKey]);
  const base=useMemo(()=>screenPool(scan),[scan]);
  const [activeSession,setActiveSession]=useState(false);
  const [discovery,setDiscovery]=useState<ExplorationRow[]>([]);
  const [discoveryMode,setDiscoveryMode]=useState(false);
  const [planOnly,setPlanOnly]=useState(memory.planOnly===true);
  const [discoveryStatus,setDiscoveryStatus]=useState("");
  const [discoveryRevision,setDiscoveryRevision]=useState(0);
  const discoveryRequest=useRef({request,revision:0});
  useEffect(()=>{
    if(!live||!activeSession){setDiscovery([]);setDiscoveryMode(false);setDiscoveryStatus("");return;}
    const key=scan.market_scope+":"+scan.requested_as_of;
    const force=discoveryRequest.current.request!==request||discoveryRequest.current.revision!==discoveryRevision;
    discoveryRequest.current={request,revision:discoveryRevision};
    const old=discoveries.get(key);
    if(!force&&old&&Date.now()-old.at<60000){setDiscovery(old.rows);setDiscoveryStatus(old.status);return;}
    const ctrl=new AbortController();
    setDiscoveryStatus("장중 발굴 확인 중");
    const params=new URLSearchParams({market:scan.market_scope,asof:scan.requested_as_of.replace(/-/g,"")});
    void fetch("/api/market/live-discovery?"+params,{signal:ctrl.signal}).then(async r=>{
      if(!r.ok)throw Error();
      const d=await r.json();
      if(ctrl.signal.aborted)return;
      if(d.status!=="READY"||!Array.isArray(d.rows))throw Error();
      const rows=d.rows.filter((v:ExplorationRow)=>/^[0-9]{6}$/.test(v.code)&&["KOSPI","KOSDAQ"].includes(v.market));
      discoveries.clear();discoveries.set(key,{at:Date.now(),rows,status:""});setDiscovery(rows);setDiscoveryStatus("");
    }).catch(()=>{if(!ctrl.signal.aborted){discoveries.clear();discoveries.set(key,{at:Date.now(),rows:[],status:"장중 순위 미확인"});setDiscovery([]);setDiscoveryStatus("장중 순위 미확인");}});
    return ()=>ctrl.abort();
  },[live,request,scan,discoveryRevision,activeSession]);
  const all=useMemo(()=>discovery.length?[...base,...discovery.filter(x=>!base.some(b=>b.stock.code===x.code)).map(stock=>({stock}))]:base,[base,discovery]);
  const [leaders,setLeaders]=useState<Leader[]>(()=>cachedThemes(Date.now())?.leaders??[]);
  const [rotation,setRotation]=useState<Leader|undefined>(memory.rotation);
  const planKeys=planOnly?JSON.stringify([...entryPlan?.entries.keys()??[]]):"[]";
  const plannedPool=useMemo(()=>base.filter(s=>JSON.parse(planKeys).includes(entryKey(s.stock))),[base,planKeys]);
  const discoveryPool=useMemo(()=>discovery.flatMap(d=>{
    const found=all.find(x=>x.stock.code===d.code&&x.stock.market===d.market);return found?[found]:[];
  }),[all,discovery]);
  const rotationPool=useMemo(()=>rotation?base.filter(({stock})=>stock.market===rotation.market&&rotation.codes.includes(stock.code)):all,[base,all,rotation]);
  const pool=planOnly?plannedPool:discoveryMode?discoveryPool:rotationPool;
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
  const searchKey=JSON.stringify([viewKey,request,planOnly,discoveryMode,rotation?.market,rotation?.name]);
  const [job,setJob]=useState<SearchJob>(()=>startSearch(searchKey));
  const attemptedTargets=useRef(new Set<string>());
  const validatedRounds=useRef(new Set<string>());
  const [checkingTargets,setCheckingTargets]=useState(false);
  const [searchRevision,restartSearch]=useState(0);
  useEffect(()=>{
    attemptedTargets.current.clear();validatedRounds.current.clear();
    setJob(planOnly?{...startSearch(searchKey),status:"stopped"}:startSearch(searchKey));
    if(!planOnly)setOffset(0);
  },[searchKey,searchRevision,planOnly]);
  // Changing the requested scope starts a new bounded foreground search.
  const jobKey=job.key===searchKey;
  const policyHash=scan.strategy_selection_policy?.policy_hash??undefined;
  const [revision,setRevision]=useState(0);
  const manual=useRef(false);
  const lastRequest=useRef(request);
  const [now,setNow]=useState(Date.now);
  const [tab,setTab]=useState(memory.tab);
  const [showDiagnostic,setShowDiagnostic]=useState(false);
  const [showIncomplete,setShowIncomplete]=useState(false);
  const [chosen,setChosen]=useState("");
  const owner=(stock:ExplorationRow)=>managed.get(stock.market+"-"+stock.code);
  const page=useMemo(()=>pool.slice(offset,offset+PAGE_SIZE),[pool,offset]);
  const roundKey=JSON.stringify([viewKey,planOnly,offset,page.map(s=>[sourceKey(s),s.stock.data_date,s.stock.strategy])]);
  const [round,setRound]=useState<ScanRound|undefined>(()=>cachedRound(roundKey));
  const [selectedUpdate,setSelectedUpdate]=useState<{base:ScanRound;round:ScanRound}>();
  const [busy,setBusy]=useState(false);
  const [progress,setProgress]=useState({done:0,quoted:0});
  const repair=useRef(repairHistory);repair.current=repairHistory;
  const snapshot=round?.key===roundKey?round:undefined;
  const capture=scan.prospective_capture?.canonical_capture_id || scan.prospective_capture?.capture_id || "";
  const sessionActive=!!snapshot && snapshot.session.market_active===true && snapshot.session.quote_polling_allowed;
  useEffect(()=>{if(snapshot)setActiveSession(sessionActive);else if(!live)setActiveSession(false);},[snapshot,sessionActive,live]);
  useEffect(()=>{Object.assign(memory,{offset,rotation,tab,filter,planOnly});},[memory,offset,rotation,tab,filter,planOnly]);
  useEffect(()=>{
    if(!live||invalid||!page.length){setBusy(false);return;}
    let disposed=false,running=false,timer:number|undefined;
    const schedule=(at:number)=>{
      window.clearTimeout(timer);
      if(!disposed&&!document.hidden)timer=window.setTimeout(()=>void refresh(false),Math.max(0,at-Date.now()));
    };
    async function refresh(force:boolean){
      if(disposed||running||document.hidden)return;
      setNow(Date.now());
      const old=cachedRound(roundKey);
      if(!force&&old&&Date.now()<nextRoundAt(old,planOnly)){
        setRound(old);setBusy(false);
        schedule(nextRoundAt(old,planOnly));
        return;
      }
      running=true;setBusy(true);setProgress({done:0,quoted:0});setNote("");
      try{
        const next=await runSharedRound(roundKey,page,(done,quoted)=>{if(!disposed)setProgress({done,quoted});},force,planOnly);
        if(disposed)return;
        setRound(next);setNow(Date.now());
        schedule(nextRoundAt(next,planOnly));
        // Only explicit scan requests can initiate the existing data preparation
        // flow. Its approval/budget controls remain in charge, once per scope/day.
        const repairKey=scan.market_scope+":"+(next.session.local_date||new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(next.started));
        const closeGap=next.session.phase==="CLOSED"&&next.session.trading_day===true&&!next.session.next_transition_at&&
          !!next.session.local_date&&scan.requested_as_of<next.session.local_date;
        const marketGap=next.review.missing?.some(m=>["연속 일봉 부족","분석 기준일 갱신 필요","과거 일봉 저장 자료 없음"].includes(m.reason));
        if(force&&!["CLOSED","INTERMISSION"].includes(next.session.phase)&&(closeGap||marketGap)&&!next.review.rows.length&&!historyRepairAttempts.has(repairKey)){
          if(historyRepairAttempts.size>=12)historyRepairAttempts.clear();
          historyRepairAttempts.add(repairKey);repair.current();
        }
      }catch{
        if(!disposed){setRound(undefined);setNote("장 상태 또는 시세 확인 실패 · 다시 조회하세요");
          if(!force&&memory.live===undefined&&!planOnly)setLive(false);
          else schedule(Date.now()+RETRY_ROUND_MS);}
      }finally{running=false;if(!disposed)setBusy(false);}
    }
    const force=manual.current||lastRequest.current!==request;
    manual.current=false;lastRequest.current=request;
    const cached=cachedRound(roundKey);
    if(cached)setRound(cached);
    void refresh(force);
    function resume(){
      if(document.hidden){window.clearTimeout(timer);return;}
      setNow(Date.now());void refresh(false);
    }
    document.addEventListener("visibilitychange",resume);
    return ()=>{disposed=true;window.clearTimeout(timer);document.removeEventListener("visibilitychange",resume);};
  },[page,roundKey,revision,request,live,invalid,setNote,setLive,memory,scan.market_scope,scan.requested_as_of,planOnly]);
  useEffect(()=>{
    if(!live||!snapshot)return;
    const deadline=Math.min(...[snapshot.until,...((snapshot.session.phase==="CLOSED"||snapshot.session.phase==="INTERMISSION")?[]:[...snapshot.rows,...(selectedUpdate?.base===snapshot?selectedUpdate.round.rows:[])].map(r=>quoteDeadline(r.quote)))].filter(t=>t>now));
    if(!Number.isFinite(deadline))return;
    const alarm=window.setTimeout(()=>setNow(Date.now()),Math.max(0,deadline-Date.now()+5));
    return ()=>window.clearTimeout(alarm);
  },[live,snapshot,selectedUpdate,now]);
  function run(next:number,force=false,auto=false){
    if(auto)restartSearch(n=>n+1);
    else setJob(j=>({...j,status:"stopped"}));
    manual.current=force;if(force){setRound(undefined);setSelectedUpdate(undefined);}if(force)setDiscoveryRevision(n=>n+1);setChosen("");setBusy(true);setNote("");setOffset(next);
    setRevision(n=>n+1);setLive(true);
    if(next!==offset){setTab("전체");setFilter("");}
  }
  const closed=!!snapshot && ["CLOSED","INTERMISSION"].includes(snapshot.session.phase);
  const session=snapshot?(closed?(snapshot.session.trading_day===false?"휴장":"거래 대기"):phases[snapshot.session.phase]):"";
  const closeGap=!!snapshot&&snapshot.session.phase==="CLOSED"&&snapshot.session.trading_day===true&&!snapshot.session.next_transition_at&&
    !!snapshot.session.local_date&&scan.requested_as_of<snapshot.session.local_date;
  const historical=!!snapshot&&(now>=snapshot.until||busy);
  const actionable=(quote:Reading["quote"])=>!!quote&&!!snapshot&&!busy&&!closed&&Math.max(now,Date.now())<sessionDeadline(snapshot.session,snapshot.started)&&Math.max(now,Date.now())<quoteDeadline(quote);
  const update=selectedUpdate?.base===snapshot && selectedUpdate?.round.session.phase===snapshot?.session.phase
    && selectedUpdate?.round.session.local_date===snapshot?.session.local_date ? selectedUpdate?.round:undefined;
  const updatedRow=update?.rows[0];
  const observations=update?new Map([...snapshot!.observations,...update.observations]):snapshot?.observations;
  const batch={done:snapshot?page.length:0,rows:(snapshot?.rows??[]).map(r=>updatedRow&&sourceKey(updatedRow.source)===sourceKey(r.source)?updatedRow:r)};
  // A round is immutable. Price age changes the whole display's actionability,
  // never replaces a receipt or changes an old recommendation into a new one.
  const freshRows=batch.rows;
  const current=snapshot?.review;
  const heldLevels=useHeldLevels(live&&!historical?freshRows:[],managed);
  // Hooks below remain active across view changes; notifications are emitted only in the active view.

  const groups=strongGroups(freshRows,themes);
  const strength=(code:string)=>groups.find(g=>g.codes.has(code));
  const activeGroup=groups.find(g=>g.key===filter);
  const rows=batch.rows.map(r=>{
    const expired=false;
    const check=compareNow(r,cap,fee);
    const held=!!owner(r.source.stock)?.is_held;
    const evidence=observations?.get(sourceKey(r.source));
    const verdict=latestVerdict(check,evidence,closed,fee);
    if(verdict.signal?.policy_hash&&policyHash&&verdict.signal.policy_hash!==policyHash)verdict.hold="전략 정책 변경 · 분석 기준 확인 필요";
    if(!verdict.hold&&(scan.partial_data || (closed||r.source.stock.strategy!=="auto") && r.source.stock.data_date!==scan.requested_as_of))
      verdict.hold="시장 자료·기준일 확인 필요";
    if(!holdingsReady) verdict.hold="보유 여부 확인 필요";
    const planCheck=reviewGate(check,entryPlan,manualExcluded,policyHash);
    const savedReason=closed&&!r.source.independent&&!verdict.hold?.includes("시장 자료")&&holdingsReady&&!scan.partial_data?savedPlanReason(check,entryPlan):undefined;
    if(!verdict.hold&&savedReason&&savedReason!=="배분"&&savedReason!=="추가 후보")verdict.hold=savedReason;
    if(!verdict.hold)verdict.hold=planCheck.reason;
    if(manualExcluded.has(r.source.stock.code)&&!held)verdict.hold="직접 제외";
    if(held) verdict.hold=expired?"시세 만료":heldLevels?.get(r.source.stock.code)??"보유 중 · 관리 계획 확인";
    return {...check,held,verdict,expired,planCheck,savedReason,state:resultState(check,verdict,evidence,!!closed,expired,held,savedReason)};
  });
  const originals=rows.filter(r=>!r.expired && r.source.sample!=null && r.source.candidate?.action==="ENTRY_CANDIDATE" &&
    r.quote?.change_rate?.trim() && Number.isFinite(Number(r.quote.change_rate)));
  const affordable=rows.filter(r=>!r.over || r.held);
  const primary=affordable.filter(r=>!r.held && !r.expired && r.group<=1);
  const ready=primary.filter(c=>(closed&&!historical||actionable(c.quote))&&c.state==="complete"&&!c.verdict.hold);
  const {notices:entryNotices}=useSyncExternalStore(subscribeEntryMonitor,entryMonitorStatus);
  useEffect(()=>{
    if(!live||closed||busy||closeGap||!entryPlan||!snapshot||!holdingsReady||document.hidden)return;
    for(const r of ready.filter(r=>r.planCheck.position&&entryPlan.entries.has(entryKey(r.source.stock))&&r.verdict.signal&&actionable(r.quote))){
      recordEntryNotice(viewKey,snapshot.session.local_date,entryPlan,entryKey(r.source.stock),r.source.stock.name);
    }
  },[live,closed,historical,entryPlan,snapshot,holdingsReady,ready,viewKey]);
  const crowded=groups.find(g=>ready.filter(c=>g.codes.has(c.source.stock.code)).length>1);
  const completeRows=affordable.filter(r=>r.state==="complete"&&(!activeGroup||activeGroup.codes.has(r.source.stock.code)));
  const actionableRows=completeRows.filter(r=>r.held||!r.verdict.hold||!!(entryPlan?.qualified??entryPlan?.entries)?.has(entryKey(r.source.stock))&&
    !manualExcluded.has(r.source.stock.code)&&/^(가격 대기|진입 가격 미달|계획 진입 하한가 대기|계획 진입 상한가 초과)/.test(r.verdict.hold));
  const hiddenComplete=completeRows.filter(r=>!actionableRows.includes(r));
  const visible=[...(showDiagnostic?completeRows:actionableRows),...(showIncomplete?affordable.filter(r=>r.state!=="complete"&&(!activeGroup||activeGroup.codes.has(r.source.stock.code))):[])];
  const tabs:Record<string,typeof rows>={"전체":visible,"검토":visible.filter(r=>!r.held&&r.state==="complete"&&(closed&&!historical||actionable(r.quote))&&!r.verdict.hold),
    "대기":visible.filter(r=>!r.held && r.verdict.hold && (showIncomplete||r.state==="complete")),"보유":visible.filter(r=>r.held)};
  // Group actual eligibility ahead of conditional and excluded rows; within
  // a group retain the stored order, not an invented return probability.
  const shown=[...tabs[tab]].sort((a,b)=>Number(!!a.verdict.hold)-Number(!!b.verdict.hold));
  const frequent=mostFrequent(tabs["대기"].map(c=>c.verdict.hold));
  const selected=visible.find(r=>r.source.stock.code===chosen);
  const won=(n?:number|null)=>n!=null && Number.isFinite(n)?n.toLocaleString("ko-KR")+"원":"미확인";
  const options=leaders.filter(g=>all.some(({stock})=>g.market===stock.market && g.codes.includes(stock.code)));
  const finished=!!snapshot&&!busy;
  const excluded=affordable.filter(c=>c.state!=="complete");
  const notQuoted=snapshot?.failures??[];
  const completed=affordable.filter(c=>c.state==="complete").length;
  const waiting=!!page.length&&(busy||!snapshot&&!note);
  const needsHistory=closeGap||excluded.some(r=>historyFailure(r.verdict.hold))||!!snapshot?.review.missing?.some(m=>historyFailure(m.reason));
  const counts=searchCounts(job);
  const reasons=searchReasons(job);
  const autoActive=jobKey&&job.status==="searching"&&!planOnly;
  useEffect(()=>{
    if(!autoActive||!live||invalid||document.hidden||busy||!holdingsReady||entryPlan?.pending)return;
    if(!snapshot){
      if(note)setJob(j=>({...j,status:"failed"}));
      return;
    }
    if(job.pages.some(p=>p.offset===offset)||!page.length)return;
    const ctrl=new AbortController();
    const stamp=snapshot.key+":"+snapshot.started;
    const completePage=()=>{
      const reasons:Record<string,number>=Object.create(null);
      const add=(reason:string)=>{reasons[reason]=(reasons[reason]??0)+1;};
      for(const r of rows)if(r.over)add("예산 초과");else if(r.verdict.hold)add(r.verdict.hold);else if(r.state!=="complete")add("판정 미완료");
      for(const r of snapshot.failures)add(r.reason);
      const outcome=finishPage(job,{offset,attempted:page.length,quoted:rows.length,
        completed:rows.filter(r=>r.state==="complete"||r.over).length,eligible:ready.length,reasons},pool.length);
      setJob(outcome.job);
      if(outcome.next!==null){
        setChosen("");setTab("전체");setFilter("");setOffset(outcome.next);
      }
    };
    if(ready.length||Date.now()-job.started>=MAX_SEARCH_MS||validatedRounds.current.has(stamp)||!entryPlan){
      completePage();return;
    }
    setCheckingTargets(true);
    const held=new Set([...managed.values()].filter(s=>s.is_held).map(s=>s.market+":"+s.ticker));
    void validateObservedCandidates(snapshot,{scan,plan:entryPlan,excluded:manualExcluded,held,fee,cap,
      signal:ctrl.signal,attempted:attemptedTargets.current,deadline:job.started+MAX_SEARCH_MS}).then(next=>{
      if(ctrl.signal.aborted)return;
      validatedRounds.current.add(stamp);
      if(next!==snapshot){setRound(next);setNow(Date.now());}
      else completePage();
    }).finally(()=>{if(!ctrl.signal.aborted)setCheckingTargets(false);});
    return ()=>{ctrl.abort();setCheckingTargets(false);};
  },[autoActive,live,invalid,busy,holdingsReady,entryPlan,snapshot,offset,page.length,pool.length,ready.length,job,note,scan,manualExcluded,managed,fee,cap]);
  if(!live)return null;
  return <section id="scanner-candidate-list" tabIndex={-1} className="live-screen" aria-label="현재가 탐색">
    <div className="scanner-mode-title">최신 시세 · 현재 판단</div>
    <div className="live-bar scanner-mode-buttons">
      <button type="button" disabled={invalid || busy || checkingTargets} aria-pressed={live} onClick={()=>run(0,true,true)}>
        <TabIcon name="scanner"/>{"최신 시세로 찾기"}</button>
      <button type="button" aria-pressed={!live} onClick={()=>{setLive(false);setNote("");}}>확정 일봉</button>
      <small role="status">{note || (busy ? "탐색 중 · 시세 "+progress.quoted+"/"+page.length+"개 · 분석 "+progress.done+"/"+page.length+"개" : session ? session+(closed?" · KIS 통합 최신 조회 ":" · KIS 통합 ")+freshRows.length+"/"+page.length+"개 확인" : "장 상태 확인 중")}</small>
      <small>{discoveryMode?"장중 순위 발굴":"확정 일봉·장중 발굴 후보"} · {scan.requested_as_of} · {pool.length}개 중 {offset+Number(!!page.length)}~{offset+page.length}번째</small>
    </div>
    {!planOnly&&jobKey&&<div className="live-bar" role="status">
      <small>자동 탐색 {Math.min(pool.length,counts.attempted+(autoActive&&busy?progress.done:0))}/{pool.length}개 · 판정 완료 {counts.completed}개 · 시세/판정 미완료 {counts.attempted-counts.completed}개 · {
        autoActive?(checkingTargets?"신규 전략 독립 검증 중":"검토 후보를 찾을 때까지 계속") :
        job.status==="found"?"검토 후보 발견 · 남은 범위 별도 확인":job.status==="exhausted"?"설정 범위 탐색 종료":job.status==="failed"?"조회 장애 · 남은 범위 미탐색":job.status==="limit"?"시간/조회 한도 · 남은 범위 미탐색":"자동 탐색 중지"}</small>
      {!!reasons.length&&<details><summary>전체 탐색 제외·미완료 사유</summary>{reasons.map(([reason,count])=><small key={reason}>{reason} · {count}개</small>)}</details>}
      {autoActive&&<button type="button" onClick={()=>setJob(j=>({...j,status:"stopped"}))}>자동 탐색 중지</button>}
      {!autoActive&&job.status!=="exhausted"&&counts.attempted<pool.length&&<button type="button" disabled={busy||checkingTargets} onClick={()=>{
        attemptedTargets.current.clear();validatedRounds.current.clear();setJob(resumeSearch(job));setOffset(job.pages.length?job.pages[job.pages.length-1].offset+job.pages[job.pages.length-1].attempted:0);
      }}>남은 범위 자동 탐색</button>}
    </div>}
    {(discovery.length>0||discoveryMode) && <div className="live-bar">
      <button disabled={busy||checkingTargets} aria-pressed={discoveryMode} onClick={()=>{setPlanOnly(false);setDiscoveryMode(!discoveryMode);setRotation(undefined);setFilter("");run(0);}}>
        {discoveryMode?"기존 후보 보기":"장중 발굴 · "+discovery.length+"개"}</button>
      <small>거래량 증가·거래대금 순위 · 신규 조건 검증 별도</small>
    </div>}
    {discoveryStatus && <small>{discoveryStatus}</small>}
    {!discoveryMode && (options.length>0 || rotation) && <details className="live-note" open={!!rotation}>
      <summary>{rotation?rotation.name+" · "+pool.length+"개 탐색":"강세 테마로 다시 탐색 · "+options.length+"개"}</summary>
      <small>현재 구성표 · 확정 일봉 5일 기준, 직전 5일과 비교 · 3개 이상 중 과반 상승, 중앙값이 지수보다 강하고 시장 거래대금 비중 증가 · 기존 탐색 대상만 조회</small>
      <div className="live-bar">
        {rotation && <button disabled={busy||checkingTargets} onClick={()=>{setRotation(undefined);setTab("전체");setFilter("");setChosen("");run(0);}}>전체로 돌아가기</button>}
        {options.slice(0,6).map(g=><button disabled={busy||checkingTargets} key={g.market+g.name} aria-pressed={rotation===g}
          onClick={()=>{setRotation(g);setTab("전체");setFilter("");setChosen("");run(0);}}>{g.name} · {g.phase}
          <small>{g.market} {g.day} · {g.up}/{g.n} 상승 · 지수 대비 +{g.excess}%p · 대금 비중 +{g.share}%p</small></button>)}
        {options.length>6 && <select disabled={busy||checkingTargets} aria-label="전체 강세 테마" value="" onChange={e=>{
          if (e.target.value) {setPlanOnly(false);setRotation(options[Number(e.target.value)]);setTab("전체");setFilter("");setChosen("");run(0);}
        }}><option value="">더 보기</option>{options.map((g,i)=><option key={g.market+g.name} value={i}>
          {g.market} · {g.name} · {g.phase}</option>)}</select>}
      </div>
    </details>}
    <ConditionalPlans plan={entryPlan} compact/>
    {(planOnly||!!entryPlan?.entries.size)&&<button type="button" aria-pressed={planOnly} disabled={busy||checkingTargets} onClick={()=>{
      setPlanOnly(!planOnly);setDiscoveryMode(false);setRotation(undefined);setFilter("");setTab("전체");run(0);
    }}>{planOnly?"전체 후보로 돌아가기":"계획 종목 자동 확인"}</button>}
    {planOnly&&<small>이 화면에서 약 20초 간격 재평가 · 휴장/일봉 부족 시 대기 · 알림은 확인 당시 기록</small>}
    {entryNotices.length>0&&<details className="live-note"><summary role="status">진입 조건 확인 알림 {entryNotices.length}건</summary>
      {entryNotices.map(n=><p key={n.key}>{n.name} · {clock.format(n.time)} 조건 확인 (당시 기록 · 주문 전 재검증)</p>)}
    </details>}
    <div className="live-results">
      <div className="live-bar live-tabs" role="group" aria-label="시세별 후보">
        {Object.entries(tabs).map(([key,list])=><button key={key} aria-pressed={tab===key}
          onClick={()=>setTab(key)}>{key} {list.length}</button>)}
      </div>
      <strong role="status">{invalid?"시드머니를 확인하세요":
        !page.length?"분석할 후보가 없습니다":waiting?"후보 분석 중 · 완료 후 표시":!snapshot?"탐색 실패 · 다시 조회하세요":ready.length?
        (closed?"다음 거래 우선 검토 ":"매수 검토 가능 ")+ready.length+"개":historical?"직전 탐색 결과 · 현재 판단은 새로 조회":!rows.length?"시세 미확인 · KIS 연결 확인":!affordable.length?"이번 목록은 모두 예산 초과":
        !completed?"판단 가능한 결과 없음":autoActive?"이번 분석 단위 검토 후보 없음 · 자동 탐색 중":closed?"거래 종료 · 최신 조회가 기준 · 우선 검토 후보 없음":"현재 매수 검토 가능 후보 없음"}</strong>
      {snapshot && <small role="status">{clock.format(snapshot.started)}~{clock.format(snapshot.finished)} 탐색 기준 · 분석 완료 {completed}개{excluded.length+notQuoted.length>0?" · 판단 제외 "+(excluded.length+notQuoted.length)+"개":""}{historical?" · 이전 결과(매매 전 최신 시세 재확인)":""}</small>}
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
          {originals.length>0 && <small>기존 진입 후보 전일 대비 {originals.filter(r=>Number(r.quote?.change_rate)>0).length}/{originals.length} 상승 · 추천 이후 수익과 별도</small>}
        </details>
      </>}
      {scan.partial_data && <small>일부 시장 자료 누락</small>}
      {rows.some(r=>r.over&&!r.held)&&<details className="live-note"><summary>예산 초과 {rows.filter(r=>r.over&&!r.held).length}개 · 조회가 보기</summary>
        {rows.filter(r=>r.over&&!r.held).map(r=><div key={sourceKey(r.source)} className="live-missing"><b>{r.source.stock.name} · {won(r.price)}</b><small>{r.quote?quoteBasis(r.quote):"저장 종가 참고"}</small></div>)}
      </details>}
      {!invalid && (excluded.length>0||notQuoted.length>0) && <details className="live-note" aria-label="판단 제외 상세">
        <summary>판단 제외 {excluded.length+notQuoted.length}개 · 이유 보기</summary>
        {excluded.map(r=><div key={r.source.stock.code} className="live-missing"><b>{r.source.stock.name} · {won(r.price)}</b><small>{r.quote?quoteBasis(r.quote):"저장 종가 참고"} · {r.verdict.hold}</small></div>)}
        {notQuoted.map(({source:{stock},reason})=><div key={stock.code} className="live-missing"><b>{stock.name}</b><small>{reason}</small></div>)}
        {needsHistory && <button type="button" disabled={busy||checkingTargets} onClick={repairHistory}>일봉 자료 보완 후 다시 분석</button>}
        {excluded.length>0&&<button type="button" onClick={()=>{setShowIncomplete(!showIncomplete);setTab("전체");}}>{showIncomplete?"검토 목록으로 돌아가기":"미완료 후보 상세 보기"}</button>}
        <button type="button" disabled={busy||checkingTargets} onClick={()=>run(offset,true)}>다시 확인</button>
      </details>}
      {!!hiddenComplete.length&&<details className="live-note"><summary>검토 목록에서 제외 {hiddenComplete.length}개 · 이유 보기</summary>
        {hiddenComplete.map(r=><div key={r.source.stock.market+r.source.stock.code} className="live-missing"><b>{r.source.stock.name} · {won(r.price)}</b><small>{r.verdict.hold}</small></div>)}
        <button type="button" onClick={()=>{setShowDiagnostic(!showDiagnostic);setTab("전체");}}>{showDiagnostic?"검토 목록으로 돌아가기":"제외 후보 상세 목록 보기"}</button>
      </details>}
      {notice && <small role="status">{notice}</small>}
      {!invalid && shown.map(check=>{
        const {source,price,quote,held,verdict,expired}=check;
        const stock=source.stock;
        return <article key={stock.code} className="live-item">
          <button type="button" className="live-open" onClick={()=>setChosen(stock.code)} aria-label={stock.name+" 상세 보기"}>
            <span><b>{stock.name}</b><small>{held?"보유 중":rotation?.codes[0]===stock.code?"테마 5일 상승률 1위":strength(stock.code)?.key || quote?.industry || stock.market}</small></span>
            <span><b>{won(price)}</b><small>{check.close?check.close.date+" 종가":quoteBasis(quote!)}</small></span>
            <span><b className={verdict.hold||!(closed&&!historical||actionable(quote))?"":"reviewable"}>{held?"계획 확인":!closed&&!actionable(quote)&&!verdict.hold?"당시 매수 검토":liveAction(check,verdict.hold,!!closed,check.savedReason)}</b>
              <small>{!held && check.group===3 && verdict.hold===check.label && !expired ? check.condition.reference : verdict.hold || (closed?"전략·가격·위험 확인 · 장중 재검증":verdict.signal?.crossing?"20일선 회복":"가격·전략·수익성·손익비 충족")}</small>{verdict.signal?.alternative && !held && !expired && <small>장중 다른 전략 포착 · 검증 전</small>}</span>
          </button>
          <button type="button" onClick={()=>held?openHolding(stock):setChosen(stock.code)}>{held?"내 종목":"상세"} ›</button>
        </article>;
      })}
      {!waiting && !shown.length && completed>0 && <small>조건에 맞는 완료 결과가 없습니다.</small>}
      <div className="live-bar">
        {offset>0 && <button disabled={busy||checkingTargets} onClick={()=>run(offset-PAGE_SIZE)}>이전 후보</button>}
        {offset+page.length<pool.length && <button disabled={busy||checkingTargets} onClick={()=>run(offset+page.length)}>다음 후보 확인 · {Math.min(PAGE_SIZE,pool.length-offset-page.length)}개 ›</button>}
      </div>
    </div>
    {selected && !invalid && (()=>{
      const {source,price,quote,verdict,fit,held,expired}=selected;
      const {stock,candidate}=source;
      const risk=candidate?.entry_risk_guide?.risk;
      const watching=owner(stock)?.watch_enabled;
      const previous=historical||!closed&&!actionable(quote);
      const label=liveAction(selected,verdict.hold,!!closed,selected.savedReason);
      const priceBasis=selected.close?selected.close.date+" KRX 종가":quoteBasis(quote!);
      return <Selection stock={stock} close={()=>setChosen("")}>
        <div className="drawer-price"><strong>{won(price)}</strong> <small>{priceBasis} · {session}</small></div>
        <b>{previous?"직전 탐색 기준 · 매매 전 재조회":label+(verdict.hold && verdict.hold!==label?" · "+verdict.hold:!verdict.hold&&closed?" · 다음 거래 때 조건 재검증":!verdict.hold?" · 체결 가능 여부 확인":"")}</b>
        {held?<button onClick={()=>openHolding(stock)}>내 종목에서 관리 계획 확인 ›</button>:<>
          <div className="drawer-facts">
            {!previous&&!verdict.hold&&selected.planCheck.position&&<span><small>{source.independent||!entryPlan?.entries.has(entryKey(source.stock))?"단독 검토 수량":"조건부 계획 수량"}</small>{selected.planCheck.position.shares}주</span>}
            <span><small>손절 참고</small>{won(referenceTick(risk?.invalidation_price??stock.price_check?.stop,"down"))}</span>
            <span><small>1차 목표</small>{won(referenceTick(risk?.target1_price??stock.price_check?.target,"up"))}</span>
          </div>
          <small>{stock.data_date} 기존 전략 · {selected.condition.reference}</small>
          <CurrentEntryCheck key={sourceKey(source)} source={source} cap={cap} fee={fee} entryPlan={entryPlan} excluded={manualExcluded} policyHash={policyHash} closedBasis={closed}
            onReviewed={r=>{if(snapshot && r.session.phase===snapshot.session.phase && r.session.local_date===snapshot.session.local_date && r.rows.length)setSelectedUpdate({base:snapshot,round:r});}}
            blocked={!holdingsReady?"보유 여부 확인 필요":scan.partial_data||
              ((closed||stock.strategy!=="auto")&&stock.data_date!==scan.requested_as_of)?"시장 자료·기준일 확인 필요":""}/>
        </>}
        <div className="live-bar">
          {!held && <button disabled={!holdingsReady || adding} onClick={()=>watching?openHolding(stock):void addWatch(stock)}>
            <TabIcon name="watch"/>{watching?"관심 등록됨":"관심 등록"}</button>}
          <button type="button" onClick={()=>analyze(stock)}>종목 분석 ›</button>
        </div>
        {notice && <small role="status">{notice}</small>}
        <Evidence check={selected} verdict={verdict} closed={closed}/>
        <JevCheck check={selected} capture={capture} review={review} preload={finished && !previous && primary.indexOf(selected)>=0 && primary.indexOf(selected)<3}/>
      </Selection>;
    })()}
  </section>;
}
