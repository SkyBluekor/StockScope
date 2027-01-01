import test from "node:test";
import assert from "node:assert/strict";
import { scannerOriginEvidence, normalizeScannerOrigin } from "../src/services/scannerOrigin.ts";

const original = {
  code:"005930",market:"KOSPI",data_date:"2026-12-01",action:"WAIT",
  action_label:"관망",strategy:"pullback",strategy_easy_name:"눌림목",
  reason:"조건 대기",conditions:{passed:3,total:4,top_missing:[{label:"거래량 확인"}]},
  risk:{status:"CAUTION",warnings:["위험 확인"]},
  priority:{rank:3},entry_risk_guide:{risk:{invalidation_price:90000}},
  user_action:{detail:"확정 시세 재확인"},
};
const response = {
  candidates:[original],more_candidates:[],generated_at:"2026-12-02T07:10:00+09:00",
  prospective_capture:{status:"DUPLICATE",capture_id:"duplicate",canonical_capture_id:"original"},
  horizon_context:{intent:"SHORT",support_status:"EVALUATION_PENDING"},
};
test("origin uses source candidate and canonical reference, not modified presentation",()=>{
  const saved=scannerOriginEvidence({...original,reason:"새 의견"},response);
  assert.equal(saved.reason,"조건 대기");
  assert.equal(saved.captureId,"original");
  assert.equal(saved.rank,3);
  assert.equal(saved.horizonStatus,"EVALUATION_PENDING");
  assert.equal(saved.invalidation,90000);
  assert.deepEqual(saved.missing,["거래량 확인"]);
  assert.deepEqual(normalizeScannerOrigin(JSON.parse(JSON.stringify(saved)),"KOSPI","005930"),saved);
});
test("different market, ticker, date or ambiguous source is rejected",()=>{
  const saved=scannerOriginEvidence(original,response);
  assert.equal(normalizeScannerOrigin(saved,"KOSDAQ","005930"),null);
  assert.equal(normalizeScannerOrigin(saved,"KOSPI","000660"),null);
  assert.equal(scannerOriginEvidence({...original,data_date:"2026-12-02"},response),null);
  assert.equal(scannerOriginEvidence(original,{...response,more_candidates:[original]}),null);
  assert.equal(normalizeScannerOrigin({...saved,basisDate:"unknown"},"KOSPI","005930"),null);
});
test("legacy missing capture and unknown risk fields remain unknown",()=>{
  const saved=scannerOriginEvidence(original,{...response,prospective_capture:undefined});
  assert.equal(saved.captureId,null);
  assert.equal(saved.captureStatus,null);
  assert.equal(normalizeScannerOrigin(null,"KOSPI","005930"),null);
});


test("equivalent compact and ISO signal dates link to the same source",()=>{
  const saved=scannerOriginEvidence({...original,data_date:"20261201"},response);
  assert.equal(saved.basisDate,"2026-12-01");
});
