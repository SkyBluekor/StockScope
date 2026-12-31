import type {ScannerCandidate} from "./api";
import {referenceTick} from "./priceOutlook.ts";
import {priceRisk} from "./decisionEvidence.ts";

// Canonical content identity, independent of object/reference/property order.
// Include the complete candidate evidence; a genuinely changed revision fails closed.
export function canonical(value:unknown):string {
  if(value===null||typeof value!=="object")return JSON.stringify(value)??"null";
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  const record=value as Record<string,unknown>;
  return "{"+Object.keys(record).filter(k=>record[k]!==undefined).sort().map(k=>JSON.stringify(k)+":"+canonical(record[k])).join(",")+"}";
}
export const candidateIdentity=(row:ScannerCandidate)=>canonical(row);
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
