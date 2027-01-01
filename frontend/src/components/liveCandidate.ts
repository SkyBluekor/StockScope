import {fetchStockChart,type ScannerCandidate,type ScannerResponse} from "../services/api.ts";
import {profitOutlook} from "../services/profitOutlook.ts";
import {screenAllocation,type Finding} from "../services/candidateScreen.ts";
import {isEntryCandidate} from "./scannerDecisionPresentation.ts";
import {planGate,entryKey,type EntryPlan} from "../services/entryPlan.ts";
import {compareNow,latestVerdict,type Check,type Source} from "./liveScreen.ts";
import {sourceKey,sessionIdentity} from "./liveScannerState.ts";
import {runSharedRound,type ScanRound} from "./liveScanRound.ts";

export function reviewGate(check:Check,plan:EntryPlan|null,excluded:ReadonlySet<string>,policyHash?:string){
  const fail=(reason:string)=>({reason,position:null});
  if(excluded.has(check.source.stock.code))return fail("직접 제외");
  const checked=check.source.independent, row=check.source.candidate;
  if(!checked)return planGate(check,plan,true);
  if(!plan||plan.pending||!row||!policyHash||checked.policyHash!==policyHash||plan.date!==row.data_date||entryKey(row)!==entryKey(check.source.stock))return fail("독립 검증 기준 확인 필요");
  if(!isEntryCandidate(row))return fail("기존 진입 근거 미충족");
  // Reuse the exact production gates, including profit, risk, budget and cost.
  // The resulting one-stock position is a sizing scenario, not an allocated slot.
  const current={...row,current_price:check.price};
  const result=screenAllocation([current],new Map([[current,checked.finding]]),plan.budget,new Set(),plan.date,plan.limit,new Set(excluded),new Set([current]));
  const position=result.plan?.positions[0]??null;
  return {reason:position?"":result.reasons.get(current)??"독립 검증 자료 확인 필요",position};
}

type Context={scan:ScannerResponse;plan:EntryPlan|null;excluded:ReadonlySet<string>;held:ReadonlySet<string>;fee:number;cap:number|null;signal:AbortSignal;attempted:Set<string>;deadline:number};
const MAX_TARGETS_PER_PAGE=3;
export const MAX_TARGETS_PER_SEARCH=20;

// Each strategy is validated against the immutable EOD snapshot first; then
// collect a NEW quote and exact-receipt strategy observation. No promotion
// based on an unverified alternative, a stale tick, or a different policy.
export async function validateObservedCandidates(round:ScanRound,ctx:Context):Promise<ScanRound>{
  const {scan,plan,excluded,held,fee,cap,signal,attempted,deadline}=ctx;
  const policyHash=scan.strategy_selection_policy?.policy_hash;
  if(!plan||scan.partial_data||plan.pending||!policyHash||!cap||plan.date!==scan.requested_as_of||signal.aborted)return round;
  const closed=["CLOSED","INTERMISSION"].includes(round.session.phase);
  const selected:Source[]=[];
  let count=0;
  for(const reading of round.rows){
    if(signal.aborted||Date.now()>=deadline||count>=MAX_TARGETS_PER_PAGE||attempted.size>=MAX_TARGETS_PER_SEARCH)break;
    const s=reading.source,key=sourceKey(s);
    if(held.has(key)||excluded.has(s.stock.code)||s.independent||s.stock.data_date!==scan.requested_as_of)continue;
    const check=compareNow(reading,cap,fee);
    if(check.over)continue;
    const verdict=latestVerdict(check,round.observations.get(key),closed,fee);
    if(!verdict.signal||(verdict.signal.policy_hash&&verdict.signal.policy_hash!==policyHash))continue;
    const original=planGate(check,plan,true);
    if(!verdict.hold&&!original.reason)continue;
    const current=s.stock.strategy;
    const alternatives=verdict.signal.alternatives??(verdict.signal.alternative?[verdict.signal.alternative]:[]);
    const options=[...new Set([...(!verdict.signal.risk.length?[current]:[]),...alternatives.map(a=>a.strategy)])];
    for(const strategy of options){
      if(signal.aborted||Date.now()>=deadline||count>=MAX_TARGETS_PER_PAGE||attempted.size>=MAX_TARGETS_PER_SEARCH)break;
      if(!strategy||strategy==="auto"||strategy==="no_trade")continue;
      const attemptKey=key+":"+strategy;
      if(attempted.has(attemptKey))continue;
      // Hard explicit exclusions are never circumvented by independent review.
      if(plan.reasons.get(key)==="직접 제외"||plan.reasons.get(key)==="이미 보유")continue;
      attempted.add(attemptKey);count++;
      try{
        let candidate:ScannerCandidate|undefined=s.candidate?.strategy===strategy&&isEntryCandidate(s.candidate)&&s.candidate.historical_evidence?.verified?s.candidate:undefined;
        if(!candidate){
          const params=new URLSearchParams({market:s.stock.market,code:s.stock.code,asof:scan.requested_as_of,strategy,policy_hash:policyHash});
          const response=await fetch("/api/market/live-candidate?"+params,{signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),cache:"no-store"});
          if(!response.ok)continue;
          const value=await response.json();
          if(value.status!=="READY"||value.basis!=="CONFIRMED_EOD_INDEPENDENT"||value.requires_live_recheck!==true||value.policy_hash!==policyHash)continue;
          candidate=value.candidate;
        }
        if(!candidate||candidate.market!==s.stock.market||candidate.code!==s.stock.code||candidate.data_date!==scan.requested_as_of||candidate.strategy!==strategy||!isEntryCandidate(candidate))continue;
        const chart=await fetchStockChart(candidate.code,candidate.market,"3y",AbortSignal.any([signal,AbortSignal.timeout(6000)]));
        const finding:Finding={5:profitOutlook(chart,candidate,5,fee),10:profitOutlook(chart,candidate,10,fee),20:null};
        const next:Source={stock:candidate,candidate,independent:{finding,policyHash}};
        // The earlier observed quote is only a cheap precheck. The EOD close
        // anchors historical evidence, never the user's current entry price.
        // A pass must still survive the new exact-receipt quote below.
        const precheck=compareNow({...reading,source:next},cap,fee);
        if(reviewGate(precheck,plan,excluded,policyHash).reason)continue;
        selected.push(next);
        break;
      }catch{/* No fabricated fallback and no repeated expensive validation. */}
    }
  }
  if(!selected.length||signal.aborted||Date.now()>=deadline)return round;
  try{
    const next=await runSharedRound("independent:"+round.key+":"+selected.map(sourceKey).join(","),selected,()=>{},true);
    if(signal.aborted||sessionIdentity(round.session,round.started)!==sessionIdentity(next.session,next.started))return round;
    // Retain earlier observations as earlier observations. Promote only
    // independently validated rows that passed a *new* quote and strategy review.
    const replacements=new Map(next.rows.filter(row=>{
      const c=compareNow(row,cap,fee),v=latestVerdict(c,next.observations.get(sourceKey(row.source)),closed,fee);
      return !!v.signal&&(!v.signal.policy_hash||v.signal.policy_hash===policyHash)&&!v.hold&&!reviewGate(c,plan,excluded,policyHash).reason;
    }).map(row=>[sourceKey(row.source),row]));
    if(!replacements.size)return round;
    const observations=new Map(round.observations);
    for(const key of replacements.keys())observations.set(key,next.observations.get(key)!);
    const rows=round.rows.map(row=>replacements.get(sourceKey(row.source))??row);
    const review={rows:[...observations.values()].flatMap(v=>v.rows),markets:{...round.review.markets,...next.review.markets},missing:[...observations.values()].flatMap(v=>v.missing??[])};
    return {...round,rows,review,observations,finished:next.finished,until:Math.max(round.until,next.until)};
  }catch{return round;}
}
