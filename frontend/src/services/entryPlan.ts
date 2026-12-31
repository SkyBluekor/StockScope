import type {ScannerCandidate} from "./api";
import type {Budget,Position} from "./seedPlan";
import {allocate,seedPlan} from "./seedPlan.ts";
import {referenceTick,krxTickSize} from "./priceOutlook.ts";
import {priceRisk} from "./decisionEvidence.ts";
import type {screenAllocation} from "./candidateScreen";
import type {Check} from "../components/liveScreen";

export type ConditionalEntry={position:Position; low:number; high:number};
export type EntryPlan={
  date:string; budget:Budget; limit?:number; pending:boolean;
  entries:Map<string,ConditionalEntry>; reasons:Map<string,string>;
};
export const entryKey=(r:{market:string;code:string})=>r.market+":"+r.code;

// The saved allocation is a conditional plan, not a recommendation at a new price.
// Solve reward/risk >= 1 after costs, intersect with the saved entry rule and
// valid tick/stop/target boundaries. Never manufacture a replacement strategy.
export function conditionalBand(row:ScannerCandidate,fee:number){
  const {stop,target}=priceRisk(row,Number(row.current_price),fee);
  const rule=row.entry_risk_guide?.price_rule;
  if(!stop||!target||!Number.isFinite(stop)||!Number.isFinite(target)||stop<=0||target<=stop||
    !Number.isFinite(fee)||fee<0||!rule)return null;
  let low=stop+0.000001,high=Math.min(target-0.000001,(target+stop)/(2*(1+fee/100)));
  if(rule.kind==="RANGE"){
    if(!rule.range_low||!rule.range_high)return null;
    low=Math.max(low,rule.range_low);high=Math.min(high,rule.range_high);
  }else if(rule.kind==="ABOVE"&&rule.trigger_price)low=Math.max(low,rule.trigger_price);
  else if(rule.kind==="AT_OR_BELOW"&&rule.trigger_price)high=Math.min(high,rule.trigger_price);
  else return null;
  const l=referenceTick(low,"up"),h=referenceTick(high,"down");
  if(l==null||h==null||l>h||l<=stop||h>=target)return null;
  return {low:l,high:h};
}
export function makeEntryPlan(date:string|null,review:ReturnType<typeof screenAllocation>|null,budget:Budget,limit?:number):EntryPlan|null{
  if(!date||!review||!seedPlan(budget))return null;
  const entries=new Map<string,ConditionalEntry>(),reasons=new Map<string,string>();
  review.reasons.forEach((reason,row)=>reasons.set(entryKey(row),reason));
  if(!review.pending)for(const position of review.plan?.positions??[]){
    const band=conditionalBand(position.row,budget.fee);
    if(band)entries.set(entryKey(position.row),{position,...band});
    else reasons.set(entryKey(position.row),"비용 후 유효 진입 가격대 없음");
  }
  return {date,budget,limit,pending:review.pending,entries,reasons};
}

// Apply the same plan to list, single-stock recheck and notification. Use the
// latest price for sizing but retain the frozen risk plan, budget and slot cap.
export function planGate(check:Check,plan:EntryPlan|null){
  const row=check.source.candidate,key=entryKey(check.source.stock);
  const fail=(reason:string)=>({reason,position:null});
  if(!plan||!row||plan.date!==row.data_date)return fail("확정 일봉 매수 계획 확인 필요");
  if(plan.pending)return fail("일봉 수익성·배분 검증 중");
  const entry=plan.entries.get(key);
  if(!entry)return fail(plan.reasons.get(key)==="추가 후보"?"추가 후보 · 배분 대기":plan.reasons.get(key)??"일봉 매수 계획 없음");
  if(entry.position.row!==row)return fail("기존 계획과 전략 식별 불일치");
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
