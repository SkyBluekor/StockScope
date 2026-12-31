import type {ScannerCandidate,ScannerResponse} from "./api";
import type {HoldingStock} from "./holdingsApi";
import type {Budget} from "./seedPlan";
import type {screenAllocation} from "./candidateScreen";
import {canonical,candidateIdentity,conditionalBand} from "./entryPolicy.ts";
import {DECISION_VERSION} from "./decisionEvidence.ts";

export type EntryDecision={
  purpose:"NEW_ENTRY";basis:"CONFIRMED_EOD";date:string;price:number|null;strategy:string;
  action:string;reason:string;candidateKey:string;band:ReturnType<typeof conditionalBand>;
  state:"COMPLETE"|"RUNNING"|"UNAVAILABLE"|"INSUFFICIENT";
  shares:number;
};
export type EntrySnapshot={
  key:string;day:string;generatedAt:string;budgetKey:string;heldKey:string;pending:boolean;
  rows:ReadonlyMap<string,EntryDecision>;
};
const instrument=(market:string,code:string)=>market+":"+code;
const dayKey=(now=Date.now())=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(now);
export const holdingsKey=(stocks:HoldingStock[])=>canonical(stocks.filter(s=>s.is_held).map(s=>instrument(s.market,s.ticker)).sort());
export function buildEntrySnapshot(scan:ScannerResponse,rows:ScannerCandidate[],review:ReturnType<typeof screenAllocation>,
  budget:Budget,limit:number|undefined,held:HoldingStock[],excluded:Set<string>,day=dayKey()):EntrySnapshot|null{
  if(scan.partial_data||!scan.requested_as_of||rows.some(r=>r.data_date!==scan.requested_as_of))return null;
  if(new Set(rows.map(r=>instrument(r.market,r.code))).size!==rows.length)return null;
  const budgetKey=canonical(budget),heldKey=holdingsKey(held);
  const key=canonical([DECISION_VERSION,scan.version,scan.requested_as_of,scan.generated_at,scan.input_fingerprint?.id,
    scan.market_scope,scan.strategy_selection_policy?.policy_hash,budgetKey,heldKey,limit,[...excluded].sort()]);
  const map=new Map<string,EntryDecision>();
  for(const r of rows){
    const action=review.actions.get(r),reason=review.reasons.get(r);
    if(!action||!reason)continue;
    const state=action==="분석 중"?"RUNNING":action==="분석 미완료"?
      /표본 부족|일 근거 부족/.test(reason)?"INSUFFICIENT":"UNAVAILABLE":"COMPLETE";
    map.set(instrument(r.market,r.code),{purpose:"NEW_ENTRY",basis:"CONFIRMED_EOD",date:r.data_date,
      price:r.current_price,strategy:r.strategy,action,reason,candidateKey:candidateIdentity(r),state,
      band:conditionalBand(r,budget.fee),shares:review.plan?.positions.find(p=>p.row===r)?.shares??0});
  }
  return {key:canonical([key,[...map.values()].map(d=>[d.candidateKey,d.state,d.action,d.reason,d.band,d.shares])]),day,generatedAt:scan.generated_at,budgetKey,heldKey,pending:review.pending,rows:map};
}
let snapshot:EntrySnapshot|null=null;
const listeners=new Set<()=>void>();
export const currentEntrySnapshot=()=>snapshot;
export function subscribeEntrySnapshot(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)};}
export function publishEntrySnapshot(next:EntrySnapshot|null){
  if(snapshot===next||snapshot&&next&&snapshot.key===next.key&&snapshot.day===next.day)return;
  snapshot=next;listeners.forEach(fn=>fn());
}
// This projects a completed saved Scanner judgment, never approves a new quote,
// and never substitutes a single-stock revision for the Scanner input.
export function watchEntryDecision(stock:HoldingStock,s:EntrySnapshot|null,budget:Budget,holdings:HoldingStock[],day=dayKey()){
  const a=stock.current_analysis;
  if(!s||stock.is_held||!a||s.day!==day||s.budgetKey!==canonical(budget)||s.heldKey!==holdingsKey(holdings))return undefined;
  const d=s.rows.get(instrument(stock.market,stock.ticker));
  if(!d||d.date!==a.market_date||d.price!==Number(a.reference_price)||d.state==="RUNNING")return undefined;
  return d;
}
export function entryDecisionTitle(d:EntryDecision){
  return d.action==="매수 검토"?"다음 거래 우선 검토":d.action;
}
