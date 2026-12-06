import test from "node:test";
import assert from "node:assert/strict";
import {holdingReviewReference,matchingHoldingReference,marketScopeSwitchAllowed} from "../src/services/investmentNavigation.ts";

const stock={stock_id:"s1",market:"KOSPI",ticker:"005930",name:"삼성전자",is_held:true,watch_enabled:true,
  current_analysis:{revision_id:"r1",market_date:"2026-12-02",strategy_key:"pullback",action_state:"WAIT",risk_state:"OK",reference_price:"90000",stop_price:"85000",target1_price:"95000",target2_price:null},
  positions:[{position_id:"p1",status:"OPEN",account_name:"계좌1",provider:"MANUAL"},
    {position_id:"p2",status:"CLOSED",account_name:"계좌2",provider:"MANUAL"}]};
const active=(id)=>({position_id:id,active_plan:{position_id:id,plan_id:"plan-"+id,version:2,applied_at:"2026-12-01",stop_price:"84000",target1_price:"97000",target2_price:null}});
const management={stock_id:"s1",market:"KOSPI",ticker:"005930",positions:[active("p1"),active("p2"),active("other")]};
test("only matching open positions are copied; analysis and applied plan remain distinct",()=>{
  const before=JSON.stringify({stock,management});
  const r=holdingReviewReference(stock,management);
  assert.equal(r.analysis.stop,"85000");
  assert.equal(r.plans.length,1);
  assert.equal(r.plans[0].stop,"84000");
  assert.equal(r.plans[0].version,2);
  assert.equal(JSON.stringify({stock,management}),before);
  assert.equal(matchingHoldingReference(r,"KOSDAQ","005930"),null);
  assert.equal(matchingHoldingReference(r,"KOSPI","000660"),null);
  assert.equal(matchingHoldingReference(r,"KOSPI","005930"),r);
});
test("unknown or mismatched management remains unknown; watch-only has no invented plan",()=>{
  const r=holdingReviewReference(stock,{...management,stock_id:"other"});
  assert.equal(r.plansKnown,false);
  assert.deepEqual(r.plans,[]);
  const watch=holdingReviewReference({...stock,is_held:false,current_analysis:null,positions:[]},null);
  assert.equal(watch.analysis,null);
  assert.equal(watch.held,false);
  assert.deepEqual(watch.plans,[]);
  assert.equal(holdingReviewReference({...stock,market:"OTHER"},null),null);
});
test("market scope transition is blocked by either active job or busy state",()=>{
  assert.equal(marketScopeSwitchAllowed(false,false),true);
  for(const [b,a] of [[true,false],[false,true],[true,true]])assert.equal(marketScopeSwitchAllowed(b,a),false);
});

test("missing or contradictory position management is not proof of no applied plan",()=>{
  assert.equal(holdingReviewReference(stock,{...management,positions:[]}).plansKnown,false);
  assert.equal(holdingReviewReference(stock,{...management,positions:[active("p1"),active("p1")]}).plansKnown,false);
  assert.equal(holdingReviewReference(stock,{...management,positions:[{position_id:"p1",active_plan:{...active("other").active_plan}}]}).plansKnown,false);
});
