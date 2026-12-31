import test from "node:test";
import assert from "node:assert/strict";
import {screenAllocation,reviewProfit} from "../src/services/candidateScreen.ts";
import {evaluateProfit} from "../src/services/profitOutlook.ts";

const date="2026-12-24";
const budget={amount:"56700",slots:2,reserve:0,fee:0.3};
// The user-facing figures are rounded estimates. Excluding the best
// observation is a separate synthetic assumption, not a reconstructed return.
const cases=[
  ["001440",20750,50,.43,43,-.21],
  ["028670",5340,41,-1.30,49,.21],
  ["032640",15060,35,-1,49,.34],
  ["115180",17400,43,1.18,46,2.13],
  ["261780",4370,53,1,46,1.40],
  ["356680",27200,48,3.04,49,7.79],
];
const rows=cases.map(([code,current_price])=>({code,current_price,data_date:date,action:"ENTRY_CANDIDATE",
  historical_evidence:{verified:true,sample_sufficient:true,status:"FAIR",expectancy_pct:1},
  candidate_state:"READY",priority:{tier:"READY"},risk:{warning:false},entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},
    price_rule:{kind:"RANGE",range_low:current_price-150,range_high:current_price+100},risk:{available:true,status:"READY",reference_only:false,
      invalidation_price:current_price-200,target1_price:current_price+1000}}}));
const view=(probability,expected)=>({estimate:{probability:probability/100,expected},withoutBest:expected-.1});
const observations=()=>new Map(rows.map((row,i)=>[row,{5:view(cases[i][2],cases[i][3]),10:view(cases[i][4],cases[i][5]),20:null}]));
const run=(map,held=new Set(),limit,excluded=new Set())=>screenAllocation(rows,map,budget,held,date,limit,excluded,new Set(rows));

test("six-way tie: reject a negative edge in either window, independent of 20-day coverage",()=>{
  const {plan,reasons}=run(observations());
  assert.deepEqual(plan.positions.map(p=>p.row.code),["356680","115180"]);
  assert.equal(reasons.get(rows[0]),"10일 기대수익 부족");
  assert.equal(reasons.get(rows[1]),"5일 기대수익 부족");
  assert.equal(reasons.get(rows[2]),"5일 기대수익 부족");
  assert.equal(plan.cost+plan.cash+plan.fees,56700);
  assert.equal(rows[0].code,"001440");
});
test("no stale picks during loading, no fallback when failed or insufficient",()=>{
  const map=observations();
  map.delete(rows[5]);
  assert.equal(run(map).pending,true);
  assert.equal(run(map).plan.cash,56700);
  map.set(rows[5],"failed");
  map.get(rows[3])[10]=null;
  map.get(rows[4])[5]=view(80,0.003);
  assert.equal(run(map).pending,false);
  assert.equal(run(map).plan.cash,56700);
});
test("one outsized return cannot buy a place in the plan",()=>{
  const v=evaluateProfit(Array.from({length:25},(_,i)=>({net:i===0?30:-1,rising:false})),false,.3);
  assert.ok(v.estimate.expected>0);
  assert.equal(v.withoutBest,-1);
  assert.match(reviewProfit({5:v,10:v}).reason,/최고 수익/);
});
test("manual exclusions and existing holdings, risk and weak-strategy guards survive ranking",()=>{
  const map=observations();
  const excluded=new Set(["261780","115180"]);
  const held=new Set(["356680"]);
  assert.equal(run(map,held,undefined,excluded).plan.positions.length,0);
  assert.equal(run(map,held,100).plan.positions.length,0);
  const weak={...rows[5],historical_evidence:{verified:true,status:"WEAK"}};
  const flagged={...rows[5],risk:{warning:true}};
  for(const r of [weak,flagged]) {
    const out=screenAllocation([r],new Map([[r,map.get(rows[5])]]),budget,new Set(),date,undefined,new Set(),new Set([r]));
    assert.equal(out.plan.cash,56700);
  }
});

test("budget labels distinguish a blocked trade, missing data and the price to wait for",()=>{
  const map=observations();
  map.set(rows[0],"failed");
  map.get(rows[3])[10]=null;
  const result=run(map);
  assert.equal(result.actions.get(rows[0]),"분석 미완료");
  assert.equal(result.actions.get(rows[1]),"매수 제외");
  assert.equal(result.actions.get(rows[3]),"분석 미완료");
  assert.equal(result.actions.get(rows[5]),"매수 검토");
  const r=rows[4], finding=map.get(r);
  const absent={...r,historical_evidence:null};
  const wait={...r,code:"000001",entry_risk_guide:{...r.entry_risk_guide,price_rule:{kind:"RANGE",range_low:4000,range_high:4150}}};
  const held=screenAllocation([absent,wait],new Map([[absent,finding],[wait,finding]]),budget,new Set(),
    date,undefined,new Set(),new Set([absent]));
  assert.equal(held.actions.get(absent),"분석 미완료");
  assert.equal(held.actions.get(wait),"가격 대기");
  assert.match(held.reasons.get(wait),/4,000원 ~ 4,150원/);
  assert.equal(held.plan.positions.length,0);
});
