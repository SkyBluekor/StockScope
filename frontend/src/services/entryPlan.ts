import type {ScannerCandidate} from "./api";
import type {Budget,Position} from "./seedPlan";
import {allocate,seedPlan} from "./seedPlan.ts";
import {krxTickSize} from "./priceOutlook.ts";
import {conditionalBand,candidateIdentity} from "./entryPolicy.ts";
export {conditionalBand} from "./entryPolicy.ts";
import type {screenAllocation} from "./candidateScreen";
import type {Check} from "../components/liveScreen";

export type ConditionalEntry={position:Position; low:number; high:number};
export type EntryPlan={
  date:string; budget:Budget; limit?:number; pending:boolean;
  entries:Map<string,ConditionalEntry>; qualified?:Map<string,ConditionalEntry>; reasons:Map<string,string>; candidateKeys:Map<string,string>;
};
export const entryKey=(r:{market:string;code:string})=>r.market+":"+r.code;

export function makeEntryPlan(date:string|null,review:ReturnType<typeof screenAllocation>|null,budget:Budget,limit?:number):EntryPlan|null{
  if(!date||!review||!seedPlan(budget))return null;
  const entries=new Map<string,ConditionalEntry>(),reasons=new Map<string,string>(),candidateKeys=new Map<string,string>();
  review.reasons.forEach((reason,row)=>{reasons.set(entryKey(row),reason);candidateKeys.set(entryKey(row),candidateIdentity(row));});
  if(!review.pending)for(const position of review.plan?.positions??[]){
    const band=conditionalBand(position.row,budget.fee);
    if(band)entries.set(entryKey(position.row),{position,...band});
    else reasons.set(entryKey(position.row),"비용 후 유효 진입 가격대 없음");
  }
  // Additional qualified candidates have a standalone sizing scenario, not
  // an allocated slot or a background entry alert.
  const qualified=new Map(entries);
  if(!review.pending)for(const [row,reason] of review.reasons){
    if(reason!=="추가 후보")continue;
    const band=conditionalBand(row,budget.fee);
    const position=allocate([row],budget,new Set(),date,limit)?.positions[0];
    if(band&&position)qualified.set(entryKey(row),{position,...band});
  }
  return {date,budget,limit,pending:review.pending,entries,qualified,reasons,candidateKeys};
}

// Apply the same plan to list, single-stock recheck and notification. Use the
// latest price for sizing but retain the frozen risk plan, budget and slot cap.
export function planGate(check:Check,plan:EntryPlan|null,reviewOnly=false){
  const row=check.source.candidate,key=entryKey(check.source.stock);
  const fail=(reason:string)=>({reason,position:null});
  if(!plan||!row||plan.date!==row.data_date||entryKey(row)!==key||check.source.stock.data_date!==row.data_date)return fail("확정 일봉 매수 계획 확인 필요");
  if(plan.pending)return fail("일봉 수익성·배분 검증 중");
  const entry=(reviewOnly?plan.qualified??plan.entries:plan.entries).get(key);
  if(!entry)return fail(plan.reasons.get(key)==="추가 후보"?"추가 후보 · 배분 대기":plan.reasons.get(key)??"일봉 매수 계획 없음");
  if(candidateIdentity(entry.position.row)!==candidateIdentity(row))return fail("기존 계획과 전략 식별 불일치");
  if(check.price<entry.low)return fail("계획 진입 하한가 대기");
  if(check.price>entry.high)return fail("계획 진입 상한가 초과 · 추격 금지");
  if(!Number.isSafeInteger(check.price)||check.price%krxTickSize(check.price)!==0)return fail("주문 호가 확인 필요");
  const pos=allocate([{...row,current_price:check.price}],plan.budget,new Set(),plan.date,plan.limit)?.positions[0];
  if(!pos)return fail("현재가 기준 예산·손실 한도 초과");
  return {reason:"",position:pos};
}

// Once per session/day, analysis, strategy and budget. Stale receipts and
// partial results never reach this function as eligible.
export function entryEventKey(_view:string,day:string,entry:ConditionalEntry,plan:EntryPlan){
  return JSON.stringify([plan.date,day,entryKey(entry.position.row),entry.position.row.strategy,
    entry.low,entry.high,entry.position.stop,entry.position.target,plan.budget,plan.limit??null]);
}
export function addEntryEvent(seen:string[],key:string){
  return seen.includes(key)?null:[...seen,key].slice(-200);
}

// A closed view reads exactly the same archived review reason as the daily
// screen. It must not relabel a failed profit gate as mere price observation.
export function savedPlanReason(check:Check,plan:EntryPlan|null|undefined){
  const row=check.source.candidate;
  if(!plan||!row||plan.date!==row.data_date||check.price!==row.current_price||entryKey(row)!==entryKey(check.source.stock)||check.source.stock.data_date!==row.data_date||
     plan.candidateKeys.get(entryKey(row))!==candidateIdentity(row))return undefined;
  return plan.reasons.get(entryKey(row));
}
