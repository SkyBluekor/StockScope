import type {ScannerResponse} from "../services/api";
import {listHoldingStocks,type HoldingStock} from "../services/holdingsApi";
import {readBudget,seedPlan} from "../services/seedPlan";
import {entryKey,entryEventKey,addEntryEvent,planGate,type EntryPlan} from "../services/entryPlan";
import {compareNow,diagnose,screenPool,usableQuote,resultState,quoteDeadline} from "./liveScreen";
import {cachedRound,runSharedRound,roundInProgress,type ScanRound} from "./liveScanRound";
import {getScannerSessionSnapshot} from "./scannerSession";
import {nextRoundAt,sessionDeadline,sourceKey,RETRY_ROUND_MS} from "./liveScannerState";

type Notice={key:string;name:string;time:number};
type Status={enabled:boolean;message:string;notices:Notice[];lastAt:number|null};
type Config={scan:ScannerResponse;plan:EntryPlan;viewKey:string;held:string;key:string;identity:string;page:ReturnType<typeof screenPool>};
let config:Config|null=null,armedIdentity="",due=0,running=false;
let state:Status={enabled:false,message:"자동 감시 꺼짐",notices:[],lastAt:null};
const listeners=new Set<()=>void>();
const native=()=> (window as Window & {chrome?:{webview?:{postMessage:(s:string)=>void}}}).chrome?.webview;
export function subscribeEntryMonitor(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
export const entryMonitorStatus=()=>state;
function publish(p:Partial<Status>){state={...state,...p};listeners.forEach(fn=>fn());}
export const holdingIdentity=(stocks:HoldingStock[])=>JSON.stringify(stocks.filter(s=>s.is_held).map(s=>s.market+":"+s.ticker).sort());
export function configureEntryMonitor(scan:ScannerResponse|null,plan:EntryPlan|null,viewKey:string,held:string){
  if(!scan||!plan||plan.pending||!plan.entries.size||scan.partial_data||plan.date!==scan.requested_as_of){
    if(state.enabled&&config&&JSON.stringify(readBudget())!==JSON.stringify(config.plan.budget))stopEntryMonitor("예산 변경 · 다시 시작 필요");
    config=null;if(state.enabled)publish({message:"유효한 계획 확인 대기"});return;
  }
  const page=screenPool(scan).filter(s=>plan.entries.has(entryKey(s.stock)));
  if(page.length!==plan.entries.size){config=null;if(state.enabled)publish({message:"계획 종목 연결 확인 필요"});return;}
  const key=JSON.stringify([viewKey,true,0,page.map(s=>[sourceKey(s),s.stock.data_date,s.stock.strategy])]);
  const identity=JSON.stringify([viewKey,held,[...plan.entries.values()].map(e=>entryEventKey(viewKey,"",e,plan))]);
  if(state.enabled&&armedIdentity!==identity){stopEntryMonitor("계획 변경 · 다시 시작 필요");}
  if(config?.identity!==identity)due=0;
  config={scan,plan,viewKey,held,key,identity,page};
  if(state.enabled&&state.message==="유효한 계획 확인 대기")publish({message:"계획 확인 완료 · 감시 대기"});
}
export function stopEntryMonitor(message="자동 감시 꺼짐"){armedIdentity="";publish({enabled:false,message});}
export function toggleEntryMonitor(){
  if(state.enabled){stopEntryMonitor();return;}
  if(!config)return;
  armedIdentity=config.identity;due=0;publish({enabled:true,message:"감시 시작 · 장 상태 확인",lastAt:null});void tickEntryMonitor();
}
// All entry alerts share one bounded local ledger, including the foreground scan.
export function recordEntryNotice(view:string,day:string,plan:EntryPlan,code:string,name:string){
  const entry=plan.entries.get(code);if(!entry)return;
  const key=entryEventKey(view,day,entry,plan);
  let seen=state.notices.map(n=>n.key);
  try{const saved=JSON.parse(localStorage.getItem("stockscope.entry-notices.v1")??"[]");if(Array.isArray(saved))seen=[...new Set([...seen,...saved.filter(v=>typeof v==="string")])];}catch{}
  const next=addEntryEvent(seen,key);if(!next)return;
  try{localStorage.setItem("stockscope.entry-notices.v1",JSON.stringify(next));}catch{}
  publish({notices:[{key,name,time:Date.now()},...state.notices].slice(0,10)});
  if(state.enabled)try{native()?.postMessage("entry-monitor-alert");}catch{}
}
export function eligibleEntries(round:ScanRound,plan:EntryPlan,now:number){
  if(!round.session.market_active||!round.session.quote_polling_allowed||
     !["PRE_MARKET","REGULAR","AFTER_MARKET"].includes(round.session.phase)||
     now>=round.until||now>=sessionDeadline(round.session,round.started))return [];
  const cap=seedPlan(plan.budget)?.cap;if(cap==null)return [];
  return round.rows.filter(r=>{
    if(!r.quote||!usableQuote(r.source.stock,r.quote,now)||now>=quoteDeadline(r.quote))return false;
    const check=compareNow(r,cap,plan.budget.fee),evidence=round.observations.get(sourceKey(r.source));
    const verdict=diagnose(check,evidence,false,plan.budget.fee);
    return !check.over&&check.group<=1&&!!verdict.signal&&!verdict.hold&&
      resultState(check,verdict,evidence,false,false,false)==="complete"&&!!planGate(check,plan).position;
  });
}
export async function tickEntryMonitor(){
  if(!state.enabled||!config||running||Date.now()<due)return;
  const c=config;
  if(getScannerSessionSnapshot()?.result!==c.scan){stopEntryMonitor("새 탐색 결과 · 계획 재검증 필요");return;}
  // Never compete with an ongoing full scan. The plan-only scan shares the same key/cache.
  if(roundInProgress()){return;}
  const current=()=>state.enabled&&config?.identity===c.identity&&armedIdentity===c.identity&&getScannerSessionSnapshot()?.result===c.scan;
  const budgetMatches=()=>JSON.stringify(readBudget())===JSON.stringify(c.plan.budget);
  if(!budgetMatches()){stopEntryMonitor("예산 변경 · 다시 시작 필요");return;}
  const old=cachedRound(c.key);
  if(old&&Date.now()<nextRoundAt(old,true)){
    due=nextRoundAt(old,true);publish({message:old.session.market_active?"다음 자동 확인 대기":"거래 시간 대기",lastAt:old.finished});return;
  }
  running=true;
  try{
    const holdings=await listHoldingStocks({savedOnly:true,signal:AbortSignal.timeout(5000)});
    if(!current())return;
    if(holdingIdentity(holdings)!==c.held){stopEntryMonitor("보유 변경 · 계획 재검증 필요");return;}
    if(roundInProgress())return;
    const round=await runSharedRound(c.key,c.page,()=>{},false,true,false);
    if(!current())return;
    due=nextRoundAt(round,true);
    const candidates=eligibleEntries(round,c.plan,Date.now());
    if(candidates.length){
      const latest=await listHoldingStocks({savedOnly:true,signal:AbortSignal.timeout(5000)});
      if(!current())return;
      if(holdingIdentity(latest)!==c.held||!budgetMatches()){stopEntryMonitor("보유·예산 변경 · 다시 시작 필요");return;}
      for(const r of eligibleEntries(round,c.plan,Date.now())){
        recordEntryNotice(c.viewKey,round.session.local_date,c.plan,entryKey(r.source.stock),r.source.stock.name);
      }
    }
    const active=round.session.market_active&&round.session.quote_polling_allowed;
    publish({message:!active?"거래 시간 대기":round.review.rows.length?"자동 확인 완료":"시세·분석 자료 확인 대기",lastAt:round.finished});
  }catch{
    if(current()){due=Date.now()+RETRY_ROUND_MS;publish({message:"조회 실패 · 30초 후 재시도"});}
  }finally{running=false;}
}
