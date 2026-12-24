import test from "node:test";
import assert from "node:assert/strict";
import { allocate, empty, seedPlan, performanceSeed, restoreExploration } from "../src/services/seedPlan.ts";

const date="2026-12-02";
const budget={amount:"100000",slots:2,reserve:20,fee:0.3};
const row={code:"000001",market:"KOSPI",data_date:date,current_price:10000,
  action:"ENTRY_CANDIDATE",candidate_state:"READY",risk:{warning:false},
  entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},risk:{available:true,status:"READY",reference_only:false,
    invalidation_price:9000,target1_price:12000,target2_price:13500}}};

test("old budgets inherit cost defaults, reserves round up, malformed values never propagate",()=>{
  globalThis.localStorage={getItem:()=>JSON.stringify({amount:"100001",slots:2})};
  assert.deepEqual(performanceSeed(),{initial_capital_won:100001,position_limit:2,round_trip_cost_pct:.3,purchase_budget_won:50000});
  assert.equal(seedPlan({...budget,amount:"100001"}).cash,20001);
  for(const v of [empty,{...budget,slots:4},{...budget,fee:-1},{...budget,amount:"0"},{...budget,amount:"1.5"}])
    assert.equal(seedPlan(v),null);
  globalThis.localStorage.getItem=()=>JSON.stringify({...budget,amount:"200000000"});
  assert.equal(performanceSeed(),null);
});
test("ranked allocation excludes holdings, duplicates, stale prices and unconfirmed risk",()=>{
  const rows=[{...row,code:"000003"},{...row,action:"WAIT"},{...row,data_date:"2026-12-01"},
    {...row,risk:{warning:true}},{...row,entry_risk_guide:null},{...row,current_price:45000},
    {...row,entry_risk_guide:{risk:{...row.entry_risk_guide.risk,reference_only:true}}},
    row,row,{...row,code:"000002"},{...row,code:"000004"}];
  const p=allocate(rows,budget,new Set(["000003"]),date);
  assert.deepEqual(p.positions.map(p=>p.row.code),["000001","000002"]);
  assert.equal(p.cost,60000);
  assert.equal(p.fees,180);
  assert.equal(p.cash,39820);
  assert.equal(p.gain,11820);
  assert.equal(p.loss,-6180);
  assert.equal(p.positions[0].gain2,10410);
  assert.equal(p.cost+p.fees+p.cash,Number(budget.amount));
});
test("round trip cost reserves the last won and never inflates available funds",()=>{
  for(const [amount,shares] of [["10029",0],["10030",1],["20059",1],["20060",2]]){
    const plan=allocate([row],{...empty,amount},new Set(),date);
    assert.equal(plan.positions[0]?.shares??0,shares);
  }
});
test("only identical server-confirmed results can reclaim extended exploration",()=>{
  const last={input_fingerprint:{id:"a"},strategy_selection_policy:{policy_hash:"p"},requested_as_of:date,
    market_scope:"ALL",generated_at:date,version:"1",candidates:[row],more_candidates:[],exploration_rows:[row]};
  const next={...last,scanner_cache_hit:true,exploration_rows:undefined};
  assert.deepEqual(restoreExploration(next,last).exploration_rows,[row]);
  for(const change of [{generated_at:"other"},{scanner_cache_hit:false},{candidates:[]},{partial_data:true},
    {input_fingerprint:{id:"b"}},{strategy_selection_policy:{policy_hash:"changed"}}])
    assert.equal(restoreExploration({...next,...change},last).exploration_rows,undefined);
});
