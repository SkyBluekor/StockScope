import test from "node:test";
import assert from "node:assert/strict";
import {confirmedReading,closedVerdict,latestVerdict,quoteBasis,liveAction,resultState,diagnose, screenPool, usableQuote, compareNow, reviewHint, strongGroups} from "../src/components/liveScreen.ts";
import {holdingPlanAction} from "../src/components/holdingPlanAction.ts";

const candidate={code:"000001",market:"KOSPI",current_price:12000,risk:{warning:false},
  action:"ENTRY_CANDIDATE",entry_risk_guide:{price_rule:{kind:"RANGE",range_low:9000,range_high:11000},
    risk:{invalidation_price:8900,target1_price:13000}}};
const scan={market_scope:"KOSPI",candidates:[candidate],more_candidates:[],
  exploration_rows:[candidate,{...candidate,code:"000002"}]};
const source=screenPool(scan)[0];
const now=Date.now();
const quote={ticker:candidate.code,market:candidate.market,current_price:"10000",resource_key:"KOSPI:000001",
  mode:"SNAPSHOT",provider:"KIS",venue:"INTEGRATED",environment:"real",received_at:new Date(now).toISOString(),
  delivery:{cache_age_ms:0}};

test("live price includes a formerly over-budget symbol, with costs and risk guards",()=>{
  assert.equal(screenPool(scan).length,2);
  assert.equal(usableQuote(candidate,quote,now),true);
  assert.equal(usableQuote(candidate,quote,now+15000),false);
  for (const patch of [{market:"KOSDAQ"},{ticker:"000002"},{environment:"virtual"},
    {provider_timestamp:new Date(now-30000).toISOString()},{delivery:{cache_age_ms:16000}}])
    assert.equal(usableQuote(candidate,{...quote,...patch},now),false);
  const r=compareNow({source,quote},10030,0.3);
  assert.equal(r.group,0);
  assert.equal(r.fit.shares,1);
  assert.equal(compareNow({source,quote},10029,0.3).over,true);
  assert.equal(compareNow({source,quote:{...quote,current_price:"8800"}},null,0).group,4);
  assert.equal(candidate.current_price,12000);
});

test("Jev applies the saved priority only to its own capture, sample and snapshot",()=>{
  const id={market:"KOSPI",ticker:"000001",sample_index:0,snapshot_hash:"H"};
  const view={candidate:{...id,capture_id:"C"},latest_review:{...id,status:"VALID",canonical_capture_id:"C",
    review_identity:"R",priority_choice:"CHECK_RISK_CONTEXT"}};
  const check=compareNow({source,quote},null,0);
  assert.match(reviewHint(view,"C",source,check),/위험 확인/);
  assert.equal(reviewHint(view,"D",source,check),null);
  for(const patch of [{snapshot_hash:"X"},{status:"RESERVED"},{sample_index:1},{ticker:"000002"}])
    assert.equal(reviewHint({...view,latest_review:{...view.latest_review,...patch}},"C",source,check),null);
});

test("one large gainer, duplicates or a single peer do not establish a strong theme",()=>{
  const m={"000001":["가상"],"000002":["가상"],"000003":["가상"]};
  const group=rates=>strongGroups(rates.map((v,i)=>({quote:{ticker:"00000"+(i+1),change_rate:String(v),accumulated_volume:"1"}})),m);
  assert.deepEqual(group([29,-1,-1]),[]);
  assert.deepEqual(group([1,1]),[]);
  const [g]=group([2,3,-4]);
  assert.equal(g.median,2);
  assert.equal(g.up,2);
});

test("near-stop, confirmed-close policy, each target and conflicts remain distinguishable",()=>{
  const plan={stop_price:"20182.87",target1_price:"21600.7",target2_price:"22183.57",confirmation_policy:"EOD_CONFIRMED"};
  const next=p=>holdingPlanAction(plan,p,false);
  assert.match(next("20250").reason,/67.13원 \(0.33%\).*확정 종가/);
  assert.match(next("20182.87").title,/손절가 도달/);
  assert.match(next("21601").title,/1차 목표/);
  assert.match(next("22184").title,/2차 목표/);
  assert.equal(holdingPlanAction(plan,"20900",true).title,"계획 충돌 · 기존 손절가 확인");
});

test("price and theme cannot override an expired, mismatched, weak or poor reward setup",()=>{
  const stock={...candidate,strategy:"breakout",priority:{tier:"READY"},
    historical_evidence:{sample_sufficient:true,verified:true,status:"GOOD",expectancy_pct:1},
    entry_risk_guide:{...candidate.entry_risk_guide,risk:{...candidate.entry_risk_guide.risk,
      status:"READY",available:true,reference_only:false}}};
  const c=compareNow({source:{stock,candidate:stock},quote},null,.3);
  const signal={code:stock.code,price:c.price,received:quote.received_at,strategy:"breakout",risk:[]};
  const review={rows:[signal],markets:{KOSPI:{regime:"RANGE"}}};
  const reason=()=>diagnose(c,review,false,.3).hold;
  assert.equal(reason(),"");
  assert.match(diagnose(c,review,true,.3).hold,/만료/);
  signal.price++;
  assert.match(reason(),/재검증 중/);
  signal.price--;
  signal.risk=["돌파 실패"];
  assert.equal(reason(),"돌파 실패");
  signal.risk=[];
  stock.historical_evidence.expectancy_pct=-1;
  assert.match(reason(),/기대수익/);
  stock.entry_risk_guide.risk.target1_price=11100;
  assert.match(reason(),/손실폭/);
});

test("stop observation, confirmed breach and recovery lead to different actions",()=>{
  const plan={stop_price:"20183",target1_price:"21601",target2_price:"22184",confirmation_policy:"EOD_CONFIRMED"};
  const review=(price,confirmedPrice)=>holdingPlanAction(plan,price,false,{closed:true,confirmedPrice});
  assert.match(review("20100").reason,/83원 낮음.*매도 검토.*관망/);
  assert.match(review("20100").title,/매도 준비/);
  assert.match(review("20100","20183").title,/매도 검토/);
  assert.match(review("20100","20750").reason,/종가는 손절가 위/);
  assert.match(review("21200","20100").title,/종가가 손절가 이하/);
  assert.match(review("21200").title,/보유 유지/);
  assert.match(review("21700","21601").title,/분할 매도/);
  assert.match(review("22300","21601").title,/1차 목표 확인.*분할 매도/);
  assert.match(review("22300","22184").title,/잔여분 매도/);
  assert.equal(holdingPlanAction({...plan,stop_price:"0"},"20100",false).title,"자료 확인 필요");
});

test("reserve candidates can pass the same live guards without inventing a frozen rank",()=>{
  const row={...candidate,code:"000002",data_date:"2026-12-28",strategy:"breakout",review_tier:"READY",
    historical_evidence:{sample_sufficient:true,verified:true,status:"GOOD",expectancy_pct:1},
    entry_risk_guide:{...candidate.entry_risk_guide,risk:{...candidate.entry_risk_guide.risk,
      status:"READY",available:true,reference_only:false}}};
  const expanded={...scan,requested_as_of:row.data_date,expanded_review:{candidates:[],reserve:{candidates:[row]}}};
  assert.equal(screenPool({...expanded,partial_data:true})[1].candidate,undefined);
  assert.equal(screenPool({...expanded,requested_as_of:"2026-12-29"})[1].candidate,undefined);
  const pool=screenPool(expanded);
  assert.equal(pool.length,2);
  assert.equal(pool[1].candidate,row);
  assert.equal(pool[1].sample,undefined);
  const c=compareNow({source:pool[1],quote:{...quote,ticker:row.code}},null,.3);
  const signal={code:row.code,price:c.price,received:quote.received_at,strategy:"breakout",risk:[]};
  const review={rows:[signal],markets:{KOSPI:{regime:"RANGE"}}};
  const reason=()=>diagnose(c,review,false,.3).hold;
  assert.equal(reason(),"");
  row.review_tier="WAIT";
  assert.ok(reason());
  row.review_tier="READY";
  row.historical_evidence.status="WEAK";
  assert.equal(reason(),"전략 근거 약함");
  assert.equal(liveAction(c,closedVerdict(c).hold,true),"매수 제외");
});


test("candidate list only exposes a completed exact receipt, not waiting or missing data",()=>{
  const stock={...candidate,strategy:"breakout",priority:{tier:"READY"},historical_evidence:{sample_sufficient:true,verified:true,status:"GOOD",expectancy_pct:1},entry_risk_guide:{...candidate.entry_risk_guide,risk:{...candidate.entry_risk_guide.risk,status:"READY",available:true,reference_only:false}}};
  const c=compareNow({source:{stock,candidate:stock},quote},null,.3);
  const check=(review,expired=false)=>resultState(c,diagnose(c,review,expired,.3),review,false,expired,false);
  const signal={code:stock.code,market:stock.market,price:c.price,received:quote.received_at,strategy:"breakout",risk:[]};
  const review={rows:[signal],markets:{KOSPI:{regime:"RANGE"}}};
  assert.equal(check(undefined),"pending");
  const unavailable={rows:[],markets:{},missing:[{code:stock.code,market:stock.market,received:quote.received_at,reason:"연속 일봉 부족"}]};
  assert.equal(check(unavailable),"unavailable");
  assert.equal(check({...unavailable,missing:[{...unavailable.missing[0],received:new Date(now-5000).toISOString()}]}),"pending");
  assert.equal(check({...unavailable,missing:[{...unavailable.missing[0],received:new Date(now-5000).toISOString(),retryAfter:Date.now()+30000}]}),"unavailable");
  assert.equal(check(review),"complete");
  assert.equal(check({...review,rows:[{...signal,received:new Date(now-5000).toISOString()}]}),"pending");
  assert.equal(check(review,true),"stale");
  assert.equal(check({...review,markets:{}}),"unavailable");
});

test("closed results use dated saved closes, not receipts, and never relax eligibility",()=>{
  const stock={...candidate,current_price:10000,data_date:"2026-12-30",strategy:"breakout",priority:{tier:"READY"},
    historical_evidence:{sample_sufficient:true,verified:true,status:"GOOD",expectancy_pct:1},
    entry_risk_guide:{...candidate.entry_risk_guide,risk:{...candidate.entry_risk_guide.risk,status:"READY",available:true,reference_only:false}}};
  const src={stock,candidate:stock,sample:0};
  const reading=confirmedReading(src,"2026-12-31");
  assert.deepEqual(reading.close,{price:10000,date:"2026-12-30"});
  assert.equal(reading.quote,null);
  assert.equal(confirmedReading(src,"2026-12-29"),null);
  const c=compareNow(reading,null,.3);
  const verdict=()=>closedVerdict(c);
  assert.equal(liveAction(c,verdict().hold,true),"다음 거래 우선 검토");
  assert.equal(resultState(c,{...verdict(),hold:"시장 자료·기준일 확인 필요"},undefined,true,false,false),"unavailable");
  stock.historical_evidence.expectancy_pct=-1;
  assert.match(verdict().hold,/기대수익/);
  stock.historical_evidence.expectancy_pct=1;
  stock.entry_risk_guide.risk.target1_price=10500;
  assert.equal(liveAction(c,verdict().hold,true),"매수 제외");
  const below=compareNow({...reading,close:{price:8950,date:reading.close.date}},null,.3);
  assert.equal(liveAction(below,closedVerdict(below).hold,true),"진입 가격 미달");
});

test("5B-1: Biatron after-close quote disqualifies the old entry plan even without updated daily bars",()=>{
  const stock={...candidate,code:"141000",market:"KOSDAQ",current_price:14700,data_date:"2026-12-29",
    strategy:"breakout",priority:{tier:"READY"},historical_evidence:{sample_sufficient:true,verified:true,status:"GOOD",expectancy_pct:1},
    entry_risk_guide:{price_rule:{kind:"RANGE",range_low:14110,range_high:14960},
      risk:{invalidation_price:13270,target1_price:16740,status:"READY",available:true,reference_only:false}}};
  const latest={...quote,ticker:stock.code,market:stock.market,resource_key:stock.market+":"+stock.code,current_price:"16430"};
  const read={source:{stock,candidate:stock},quote:latest};
  const before=compareNow(confirmedReading(read.source),15000,0);
  const after=compareNow(read,15000,0);
  assert.equal(before.over,false);
  assert.equal(after.over,true);
  assert.equal(after.price,16430);
  assert.equal(latestVerdict(after,undefined,true,0).hold,"목표까지 남은 이익이 손실폭보다 작음");
  assert.ok(latestVerdict(after,undefined,true,0).ratio<0.11);
  assert.equal(stock.current_price,14700);
  assert.match(quoteBasis(latest),/체결 시각 미확인/);
  const inside=compareNow({...read,quote:{...latest,current_price:"14700"}},null,0);
  assert.ok(latestVerdict(inside,undefined,true,0).hold);
});

test("invalid live strategy is not relabelled as price wait outside its range",()=>{
  const stock={...candidate,strategy:"breakout"};
  const tick={...quote,current_price:"8950"};
  const c=compareNow({source:{stock,candidate:stock},quote:tick},null,.3);
  assert.equal(c.group,3);
  const signal={code:stock.code,market:stock.market,price:c.price,received:tick.received_at,strategy:"breakout",risk:["돌파 실패"]};
  const review={rows:[signal],markets:{KOSPI:{regime:"RANGE"}}};
  const verdict=diagnose(c,review,false,.3);
  assert.equal(verdict.hold,"돌파 실패");
  assert.notEqual(liveAction(c,verdict.hold,false),c.label);
});
