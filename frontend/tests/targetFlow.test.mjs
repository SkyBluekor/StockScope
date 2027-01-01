import test from "node:test";
import assert from "node:assert/strict";
import {holdingPlanAction} from "../src/components/holdingPlanAction.ts";
import {addScenario,advance,observedTouch,reassess,sample,targetTick,windowMs} from "../src/components/targetFlow.ts";
const plan={position_id:"p",plan_id:"plan",version:1,stop_price:"20182.87",target1_price:"21600.7",target2_price:"22183.57",confirmation_policy:"EOD_CONFIRMED"};
const now=Date.parse("2026-12-29T14:15:05+09:00");
const read=(price,qty=1,p=plan)=>sample("stock","KOSPI","001440","REGULAR",now,now+15000,p,price,20700,qty);
const touch=advance({...read(21650),stamp:now-35000});
const bar=(size,open,close)=>({size,open,close,high:21900,low:21500,volume:110,status:"CLOSED"});
const e={status:"READY",ticker:"001440",stock_id:"stock",market:"KOSPI",phase:"REGULAR",
  end:new Date(now-5000).toISOString(),bars:[bar(5,21650,21750),bar(15,21500,21750)],
  prior_volume:100,breadth:{up:320,down:200,change:0.5},daily:{ma20:20500,ma20_slope_pct:0.5}};

test("real threshold, not rounded-down display, triggers the review",()=>{
  assert.equal(targetTick(21600.7),21650);
  assert.equal(advance(read(21600)),undefined);
  assert.match(holdingPlanAction(plan,"21200",false).reason,/21,650원/);
  assert.equal(advance(read(21650)).level,1);
  assert.equal(advance(read(20150),touch),undefined);
  assert.equal(reassess(read(20150),touch,e,now,21500),undefined);
  assert.notEqual(read(21650).key,read(21650,2).key);
  assert.notEqual(read(21650).key,read(21650,1,{...plan,version:2}).key);
});
test("wait for a post-touch close and require corroborating trend, activity and market",()=>{
  const s=read(21800);
  assert.equal(reassess(s,advance(s),e,now).kind,"WAIT");
  const runner=reassess(s,touch,e,now);
  assert.equal(runner.kind,"RUN");
  assert.equal(runner.line,21500);
  for(const patch of [{ticker:"000000"},{phase:"AFTER_MARKET"},{breadth:null},{daily:null},{bars:[]},{daily:{ma20:20300,ma20_slope_pct:null}},
    {bars:[e.bars[0]]},{end:new Date(now-5000-windowMs).toISOString()},{bars:[{...e.bars[0],status:"GAP"},e.bars[1]]}])
    assert.equal(reassess(s,touch,{...e,...patch},now).kind,"WAIT");
  const noContinuation=reassess(s,touch,{...e,prior_volume:200},now);
  assert.equal(noContinuation.kind,"FIRST");
  assert.match(noContinuation.title,/1주 매도 검토/);
  assert.equal(reassess(s,touch,e,now+15000),undefined);
  assert.equal(reassess(read(21400),touch,e,now,21500).kind,"PROTECT");
});
test("a retreat needs a completed weak bar, single-share review never proposes a partial sale",()=>{
  const fade={...e,bars:[bar(5,21800,21550),bar(15,21750,21550)]};
  assert.equal(reassess(read(21550),touch,e,now).kind,"RETEST");
  assert.match(reassess(read(21550),touch,fade,now).title,/1주 매도/);
  assert.match(reassess(read(21550,3),touch,fade,now).title,/분할 매도/);
  const second=advance(read(22200),touch);
  assert.equal(advance(read(21900),second).level,2);
  const close=holdingPlanAction(plan,"21700",false,{closed:true,quantity:1,confirmedPrice:"21650"});
  assert.match(close.title,/1주 매도/);
  assert.doesNotMatch(close.title,/분할/);
});

test("second target is rechecked without inventing a third target",()=>{
  const s=read(22200);
  const second=advance({...s,stamp:now-35000},touch);
  const result=reassess(s,second,e,now);
  assert.equal(result.kind,"SECOND");
  assert.match(result.title,/1주 매도/);
  assert.equal(reassess(s,second,e,now+windowMs),undefined);
});
test("adding uses full position risk, fee, affordable cash and lower stop tick",()=>{
  assert.deepEqual(addScenario(read(21000),1,21062,1525,0.3),{
    average:20850,need:21063,loss:1526,cashExceeded:true,riskExceeded:true
  });
  const simple=addScenario(read(21000),1,21000,1400,0);
  assert.ok(!simple.cashExceeded && !simple.riskExceeded);
  assert.equal(addScenario(read(20150),1,30000,5000,0.3),null);
  assert.equal(addScenario(read(21000),1.2,30000,5000,0.3),null);
});

test("live alerts recover a missed crossing across sessions for the matching plan",()=>{
  const s=read(21550);
  const hit={stock_id:s.stock,market:s.market,ticker:s.code,position_id:s.position,revision:s.revision,
    phase:s.phase,observed:new Date(now-35000).toISOString(),price:"21650",zone:"TARGET1",environment:"real",mode:"held"};
  assert.deepEqual(observedTouch(s,[hit]),touch);
  for(const change of [{revision:"plan:2"},{environment:"virtual"},{position_id:"other"},
    {observed:new Date(now+1000).toISOString()}])
    assert.equal(observedTouch(s,[{...hit,...change}]),undefined);
  assert.deepEqual(observedTouch(s,[{...hit,observed:new Date(now-86400000).toISOString(),phase:"PRE_MARKET"}]),{level:1,at:now-86400000});
  const stop={...hit,zone:"STOP",price:"20000",observed:new Date(now-10000).toISOString()};
  assert.equal(observedTouch(s,[stop,hit],touch),undefined);
  assert.equal(observedTouch(s,[hit],undefined,now-5000),undefined);
});

test("stop and stale receipt always override a prior target contact",()=>{
  const hit={stock_id:"stock",market:"KOSPI",ticker:"001440",position_id:"p",revision:"plan:1",
    phase:"REGULAR",observed:new Date(now-30000).toISOString(),price:"21650",zone:"TARGET1",environment:"real",mode:"held"};
  assert.equal(observedTouch(read(20100),[hit],touch),undefined);
  assert.equal(observedTouch(read(21500),[hit],undefined,now-10000),undefined);
  assert.equal(reassess(read(21800),touch,{...e,end:new Date(now+300000).toISOString()},now).kind,"WAIT");
});

import {readFileSync} from "node:fs";
test("foreground and background share target decision vectors",()=>{
  const cases=JSON.parse(readFileSync(new URL("./target-policy-cases.json",import.meta.url),"utf8"));
  for(const c of cases){
    const s=read(c.price,c.qty);
    const bars=c.fade?[bar(5,21800,21550),bar(15,21750,21550)]:e.bars;
    const evidence={...e,bars:[{...bars[0],volume:c.volume},bars[1],{...bar(60,21000,21800),low:20000}],breadth:c.missing?null:e.breadth};
    assert.equal(reassess(s,{level:c.level,at:now-35000},evidence,now).kind,c.kind,c.name);
  }
});
