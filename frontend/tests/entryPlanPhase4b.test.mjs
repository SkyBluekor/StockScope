import test from "node:test";
import assert from "node:assert/strict";
import {conditionalBand,makeEntryPlan,planGate,entryEventKey,addEntryEvent} from "../src/services/entryPlan.ts";
import {allocate} from "../src/services/seedPlan.ts";
import {nextRoundAt,sessionDeadline} from "../src/components/liveScannerState.ts";
const day="2026-12-30",budget={amount:"100000",slots:1,reserve:10,fee:.3};
const row={code:"000001",market:"KOSPI",data_date:day,current_price:10000,strategy:"pullback",
  action:"ENTRY_CANDIDATE",candidate_state:"READY",risk:{warning:false},
  entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},price_rule:{kind:"RANGE",range_low:9500,range_high:11500},
    risk:{available:true,status:"READY",reference_only:false,invalidation_price:9000,target1_price:13000}}};
function plan(r=row,limit=10000){
  const allocation=allocate([r],budget,new Set(),day,limit);
  return makeEntryPlan(day,{pending:false,plan:allocation,reasons:new Map([[r,"배분"]])},budget,limit);
}
test("conditional band intersects entry rule and fee-adjusted reward/risk",()=>{
  assert.deepEqual(conditionalBand(row,.3),{low:9500,high:10960});
  assert.equal(conditionalBand({...row,entry_risk_guide:{...row.entry_risk_guide,price_rule:{kind:"ABOVE",trigger_price:11000}}},.3),null);
});
test("live sizing stays in plan budget, risk and same candidate identity",()=>{
  const p=plan(),check={source:{candidate:row,stock:row},price:10500};
  const g=planGate(check,p);
  assert.equal(g.reason,"");assert.ok(g.position.shares>0);
  assert.ok(g.position.cost+g.position.fees<=90000);
  assert.ok(-g.position.loss<=10000);
  assert.match(planGate({...check,price:11000},p).reason,/상한/);
  assert.match(planGate({...check,price:9400},p).reason,/하한/);
  assert.match(planGate({...check,price:10001},p).reason,/호가/);
  assert.equal(planGate({...check,source:{candidate:{...row},stock:row}},p).reason,"");
  assert.match(planGate({...check,source:{candidate:{...row,strategy:"breakout"},stock:row}},p).reason,/식별/);
  assert.match(planGate(check,null).reason,/계획 확인/);
});
test("pending profit review and unallocated stocks cannot be upgraded by a quote",()=>{
  const p=makeEntryPlan(day,{pending:true,plan:allocate([row],budget,new Set(),day),reasons:new Map()},budget);
  assert.equal(p.entries.size,0);
  assert.match(planGate({source:{candidate:row,stock:row},price:10000},p).reason,/검증 중/);
  const excluded=makeEntryPlan(day,{pending:false,plan:allocate([],budget,new Set(),day),reasons:new Map([[row,"5일 기대수익 부족"]])},budget);
  assert.equal(planGate({source:{candidate:row,stock:row},price:10000},excluded).reason,"5일 기대수익 부족");
});
test("entry notification deduplicates by plan and trading date",()=>{
  const p=plan(),e=p.entries.get("KOSPI:000001"),k=entryEventKey("view",day,e,p);
  assert.deepEqual(addEntryEvent([],k),[k]);
  assert.equal(addEntryEvent([k],k),null);
  assert.notEqual(k,entryEventKey("view","2026-12-31",e,p));
});
test("transient round failures retry, structural gaps wait, closed sessions do not poll",()=>{
  const started=Date.parse(day+"T09:00:00+09:00"),finished=started+1000;
  const session={phase:"REGULAR",next_transition_at:day+"T15:30:00+09:00"};
  const r={session,started,finished,review:{rows:[],missing:[{reason:"시세 다시 확인 필요"}]},failures:[]};
  assert.equal(nextRoundAt(r),finished+30000);
  assert.equal(nextRoundAt({...r,review:{rows:[],missing:[{reason:"연속 일봉 부족"}]}}),sessionDeadline(session,started));
  assert.equal(nextRoundAt({...r,review:{rows:[{}]}},true),finished+20000);
  assert.equal(nextRoundAt({...r,session:{...session,phase:"CLOSED"}},true),sessionDeadline(session,started));
});

test("qualified reserve remains reviewable without becoming an allocated alert",()=>{
  const other={...row,code:"000002"};
  const p=makeEntryPlan(day,{pending:false,plan:allocate([row],budget,new Set(),day),
    reasons:new Map([[row,"배분"],[other,"추가 후보"]])},budget);
  const check={source:{candidate:other,stock:other},price:10000};
  assert.equal(p.entries.size,1);
  assert.equal(p.qualified.size,2);
  assert.match(planGate(check,p).reason,/배분 대기/);
  assert.equal(planGate(check,p,true).reason,"");
  assert.ok(planGate(check,p,true).position.shares>0);
  assert.match(planGate({...check,price:11400},p,true).reason,/상한/);
});
