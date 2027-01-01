import type {ScannerCandidate, ScannerResponse} from "./api";
import {seedPlan,type Budget} from "./seedPlan.ts";
import {purchase} from "./priceOutlook.ts";
import type {screenAllocation} from "./candidateScreen.ts";
import {conditionalBand} from "./entryPolicy.ts";
import {DECISION_VERSION,gate} from "./decisionEvidence.ts";

export function decisionSnapshot(scan:ScannerResponse, rows:ScannerCandidate[], review:ReturnType<typeof screenAllocation>, budget:Budget, limit?:number){
  if(review.pending || !scan.summary || !Number.isFinite(Number(budget.amount)) || Number(budget.amount)<=0)return null;
  const original=[...scan.candidates,...scan.more_candidates];
  const cap=seedPlan(budget)?.cap;
  if(!cap || !original.length)return null;
  const compared=new Set(rows.map(r=>r.market+":"+r.code));
  const omitted=original.filter(r=>!compared.has(r.market+":"+r.code));
  return {
    policy_version:DECISION_VERSION,capture_id:scan.prospective_capture?.canonical_capture_id??scan.prospective_capture?.capture_id??null,
    generated_at:scan.generated_at,as_of:scan.requested_as_of,scope:scan.market_scope,
    amount:Number(budget.amount),slots:budget.slots,reserve:budget.reserve,cost_pct:budget.fee,loss_limit:limit??null,
    universe:scan.summary.universe_total,quick:scan.summary.quick_analyzed,deep:scan.summary.deep_analyzed,returned:original.length,
    rows:[...rows,...omitted].map(row=>{
      const audit=review.audits.get(row),index=original.indexOf(row);
      const band=conditionalBand(row,budget.fee);
      const outside=omitted.includes(row), affordable=!!purchase(cap,row.current_price,budget.fee);
      return {code:row.code,market:row.market,strategy:row.strategy,strategy_version:row.strategy_version_id??null,
        sample_index:index>=0?index:null,price:row.current_price,entry_min:band?.low??null,entry_max:band?.high??null,reason:outside?(affordable?"비교 범위 외":row.current_price?"종목당 예산 초과":"가격 자료 없음"):review.reasons.get(row)??"미확인",
        action:outside?"미비교":review.actions.get(row)??"미확인",
        shares:review.plan?.positions.find(p=>p.row===row)?.shares??0,
        shadow_shares:review.shadowPlan?.positions.find(p=>p.row===row)?.shares??0,
        shadow_mean_pct:audit?.shadow?.mean_net_pct??null,shadow_n:audit?.shadow?.n??null,gates:audit?.gates??[gate("SIZE",row.current_price?affordable:null,{reason:"종목당 예산만 확인"})]};
    })
  };
}
export type Snapshot=NonNullable<ReturnType<typeof decisionSnapshot>>;
// A tab remount with identical inputs is not a new decision. The server also
// deduplicates across application restarts.
let lastSaved:{key:string;revision_id:string}|undefined;
export async function saveDecision(body:Snapshot,signal:AbortSignal){
  const key=JSON.stringify(body);
  if(lastSaved?.key===key)return {revision_id:lastSaved.revision_id,reused:true};
  const r=await fetch("/api/simulation/prospective/quant-decisions",{method:"POST",headers:{"Content-Type":"application/json"},body:key,signal});
  if(!r.ok)throw Error("판정 기록 저장 실패");
  const result=await r.json() as {revision_id:string;reused:boolean};
  if(!signal.aborted&&result.revision_id)lastSaved={key,revision_id:result.revision_id};
  return result;
}
