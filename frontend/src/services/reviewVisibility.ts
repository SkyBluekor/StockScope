import type {ScannerCandidate} from "./api";
import type {screenAllocation} from "./candidateScreen";
import {conditionalBand} from "./entryPolicy.ts";

const prerequisite=["UNIQUE","EXCLUDED","HELD","RISK","STRATEGY","STORED_EVIDENCE","PLAN_BAND",
  "H5_EXPECTED","H5_WITHOUT_BEST","H10_EXPECTED","H10_WITHOUT_BEST"];
// A price observation alone is not a useful conditional plan. Do not create
// new eligibility here; only project existing judgments and evidence.
export function reviewVisible(row:ScannerCandidate,review:ReturnType<typeof screenAllocation>,fee:number){
  const action=review.actions.get(row);
  if(action==="매수 검토")return true;
  if(review.reasons.get(row)==="추가 후보")return true;
  if(action!=="가격 대기"||!conditionalBand(row,fee))return false;
  const gates=review.audits.get(row)?.gates??[];
  return prerequisite.every(code=>gates.some(g=>g.code===code&&g.state==="PASS"));
}
