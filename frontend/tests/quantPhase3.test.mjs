import test from "node:test";
import assert from "node:assert/strict";
import {screenAllocation,reviewProfit} from "../src/services/candidateScreen.ts";
import {priceRisk,profitGates} from "../src/services/decisionEvidence.ts";
import {decisionSnapshot} from "../src/services/decisionJournal.ts";
const date="2026-12-30";
const row={market:"KOSPI",code:"000001",strategy:"pullback",current_price:10000,data_date:date,action:"ENTRY_CANDIDATE",candidate_state:"READY",priority:{tier:"READY"},risk:{warning:false},conditions:{passed:6,total:6},historical_evidence:{verified:true,status:"GOOD",expectancy_pct:1,sample_sufficient:true,quant_shadow:{version:"test",status:"OBSERVED",sample_count:11,cost_cases:[{cost_pct:.3,mean_net_pct:1}]}},entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},price_rule:{kind:"RANGE",range_low:9800,range_high:10100},risk:{available:true,status:"READY",reference_only:false,invalidation_price:9500,target1_price:11000,display_invalidation_price:9600}}};
const budget={amount:"5000000",slots:1,reserve:0,fee:.3};
const v=x=>({estimate:{expected:x,probability:.5},withoutBest:.1,count:20});
test("compatibility gate retains old allocation; shadow never becomes live",()=>{
 const f={5:v(-.1),10:v(.2)};
 const r=screenAllocation([row],new Map([[row,f]]),budget,new Set(),date,50000,new Set(),new Set([row]));
 assert.equal(r.reasons.get(row),"5일 기대수익 부족");
 assert.equal(r.plan.positions.length,0);assert.equal(r.shadowPlan.positions.length,1);
 assert.equal(r.audits.get(row).gates.find(x=>x.code==="H5_EXPECTED").observed,-.1);
 const body=decisionSnapshot({candidates:[row],more_candidates:[],summary:{universe_total:100,quick_analyzed:50,deep_analyzed:10},requested_as_of:date,market_scope:"ALL"},[row],r,budget,50000);
 assert.equal(body.rows[0].sample_index,0);assert.equal(body.rows[0].shares,0);
 assert.equal(body.rows[0].shadow_shares,r.shadowPlan.positions[0].shares);
});
test("gate threshold units and common displayed prices",()=>{
 assert.equal(profitGates({5:v(.0049),10:v(.005)})[0].state,"FAIL");
 assert.equal(profitGates({5:v(.005),10:v(.005)})[0].state,"PASS");
 assert.equal(priceRisk(row,10000,.3).ratio,970/430);
 assert.equal(priceRisk(row,0,.3).ratio,null);
});

test("journal also records out-of-budget returned candidates",()=>{
 const omitted={...row,code:"000002",current_price:6000000};
 const r=screenAllocation([row],new Map([[row,{5:v(-.1),10:v(.2)}]]),budget,new Set(),date,50000,new Set(),new Set([row]));
 const body=decisionSnapshot({candidates:[row,omitted],more_candidates:[],summary:{universe_total:100,quick_analyzed:50,deep_analyzed:10},requested_as_of:date,market_scope:"ALL"},[row],r,budget,50000);
 assert.equal(body.rows[1].reason,"종목당 예산 초과");
 assert.equal(body.rows[1].gates[0].state,"FAIL");
});
