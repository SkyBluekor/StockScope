import test from "node:test";
import assert from "node:assert/strict";
import {screenAllocation} from "../src/services/candidateScreen.ts";
import {makeEntryPlan,planGate,savedPlanReason} from "../src/services/entryPlan.ts";
import {buildEntrySnapshot,watchEntryDecision,entryDecisionTitle} from "../src/services/entryDecision.ts";
import {compareNow,closedVerdict,liveAction} from "../src/components/liveScreen.ts";
const date="2026-12-30",budget={amount:"5000000",slots:1,reserve:0,fee:.3};
const base={code:"411080",market:"KOSDAQ",data_date:date,current_price:10000,strategy:"pullback",
 action:"ENTRY_CANDIDATE",candidate_state:"READY",risk:{warning:false},priority:{tier:"READY"},
 conditions:{total:6,passed:6,missing:0},historical_evidence:{verified:true,sample_sufficient:true,status:"GOOD",expectancy_pct:1},
 entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},price_rule:{kind:"RANGE",range_low:9500,range_high:11000},
 risk:{available:true,status:"READY",reference_only:false,invalidation_price:9000,target1_price:13000}}};
const v={estimate:{expected:.5,probability:.6},withoutBest:.3,count:25,wins:15},finding={5:v,10:v};
const scan={version:"test",requested_as_of:date,generated_at:date+"T15:30:00+09:00",market_scope:"ALL",input_fingerprint:{id:"v1"}};
const stock={market:base.market,ticker:base.code,is_held:false,current_analysis:{market_date:date,reference_price:"10000",strategy_key:"pullback"}};
const run=(row,f=finding)=>screenAllocation([row],new Map([[row,f]]),budget,new Set(),date,undefined,new Set(),new Set([row]));
test("same scanner decision appears on watched stock, without promoting price observation",()=>{
 const row={...base,historical_evidence:{...base.historical_evidence,status:"WEAK"}};
 const result=run(row),snap=buildEntrySnapshot(scan,[row],result,budget,undefined,[],new Set(),date);
 const d=watchEntryDecision(stock,snap,budget,[stock],date);
 assert.equal(d.action,"매수 제외");assert.equal(d.reason,"전략 근거 약함");
 assert.equal(watchEntryDecision({...stock,current_analysis:{...stock.current_analysis,reference_price:"10001"}},snap,budget,[stock],date),undefined);
 assert.equal(watchEntryDecision(stock,snap,{...budget,amount:"1000000"},[stock],date),undefined);
 assert.equal(watchEntryDecision(stock,snap,budget,[{...stock,is_held:true}],date),undefined);
 assert.equal(watchEntryDecision(stock,snap,budget,[stock],"2026-12-31"),undefined);
 assert.equal(buildEntrySnapshot({...scan,partial_data:true},[row],result,budget,undefined,[],new Set(),date),null);
});
test("no valid band cannot yield an allocation, and insufficient reward is excluded",()=>{
 const row={...base,entry_risk_guide:{...base.entry_risk_guide,price_rule:{kind:"ABOVE",trigger_price:10000},risk:{...base.entry_risk_guide.risk,target1_price:10100}}};
 const r=run(row);assert.equal(r.plan.positions.length,0);assert.equal(r.actions.get(row),"매수 제외");assert.equal(makeEntryPlan(date,r,budget).entries.size,0);
 const wait={...base,entry_risk_guide:{...base.entry_risk_guide,risk:{...base.entry_risk_guide.risk,target1_price:10500}}};
 const w=run(wait);assert.equal(w.actions.get(wait),"매수 제외");assert.equal(w.reasons.get(wait),"비용 후 손익비 부족");assert.equal(w.plan.positions.length,0);
});
test("closed saved quote uses identical final reason; copy identity accepted, changed risk rejected",()=>{
 const r=run(base,{5:{...v,estimate:{...v.estimate,expected:-1}},10:v}),p=makeEntryPlan(date,r,budget);
 const c=compareNow({source:{candidate:base,stock:base},quote:null,close:{price:10000,date}},5000000,.3);
 const reason=savedPlanReason(c,p);assert.equal(reason,"5일 기대수익 부족");
 assert.equal(liveAction(c,reason,true,reason),"매수 제외");
 const valid=run(base),plan=makeEntryPlan(date,valid,budget);
 assert.equal(planGate({...c,source:{...c.source,candidate:structuredClone(base)}},plan).reason,"");
 const altered=structuredClone(base);altered.entry_risk_guide.risk.target1_price=12500;
 assert.match(planGate({...c,source:{...c.source,candidate:altered}},plan).reason,/식별/);
 assert.equal(entryDecisionTitle(buildEntrySnapshot(scan,[base],valid,budget,undefined,[],new Set(),date).rows.get("KOSDAQ:411080")),"다음 거래 우선 검토");
});

test("duplicate instrument revisions fail closed before allocation",()=>{
 const other=structuredClone(base),rows=[base,other];
 const r=screenAllocation(rows,new Map(rows.map(x=>[x,finding])),budget,new Set(),date,undefined,new Set(),new Set(rows));
 assert.equal(r.plan.positions.length,0);
 assert.equal(r.actions.get(base),"분석 미완료");
 assert.equal(buildEntrySnapshot(scan,rows,r,budget,undefined,[],new Set(),date),null);
});
