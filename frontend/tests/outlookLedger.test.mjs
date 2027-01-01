import test from "node:test";
import assert from "node:assert/strict";
import { accuracy, profitAccuracy, readPredictions, record, score } from "../src/services/outlookLedger.ts";
import { confirmedCloses } from "../src/services/priceOutlook.ts";
import { evaluateProfit, profitOutlook, realizedNet } from "../src/services/profitOutlook.ts";

const basis={code:"000001",market:"KOSPI",data_date:"2026-12-01",current_price:100};
const chart={ticker:basis.code,market:basis.market,source:"MARKET_STORE_CONFIRMED_EOD",session_breaks:[],
  bars:["01","02","03","04","07","08","09"].map((d,i)=>({date:"2026-12-"+d,close:100+i*2})),to_date:"2026-12-09"};
const row={code:basis.code,market:basis.market,date:basis.data_date,days:5,
  saved:Date.parse("2026-12-01T17:00:00+09:00"),price:100,estimate:109,low:95,high:120};
test("score exactly the fifth following close once, compare flat on identical dates",()=>{
  const result=score(row,chart);
  assert.equal(result.actual,110);
  assert.equal(result.end,"2026-12-08");
  assert.equal(score(result,{...chart,bars:[]}),result);
  const stats=accuracy([result,row]);
  assert.equal(stats.count,1);
  assert.equal(stats.coverage,100);
  assert.equal(stats.direction,100);
  assert.ok(stats.error<stats.flat);
});
test("partial, stale, corrected or retrospective observations cannot contribute",()=>{
  for(const patch of [{bars:chart.bars.slice(0,5)},{ticker:"111111"},{source:"unknown"},
    {session_breaks:["2026-12-07"]},{session_breaks:undefined}]){
    assert.equal(score(row,{...chart,...patch}),row);
  }
  const late=score({...row,saved:Date.parse("2026-12-02T09:00:00+09:00")},chart);
  const corrected=score({...row,price:90},chart);
  assert.ok(late.excluded && corrected.excluded);
  assert.equal(accuracy([late,corrected]),null);
  assert.deepEqual(confirmedCloses({...chart,session_breaks:["2026-12-07"]},
    {...basis,data_date:chart.to_date,current_price:112}),[108,110,112]);
});
test("ledger is local, first prediction wins and historical views are not added",()=>{
  let data=null;
  globalThis.localStorage={getItem:()=>data,setItem:(_,v)=>{data=v;}};
  const prices=Array(161).fill(100);
  assert.equal(record(chart,basis,prices).length,0);
  const current={...chart,to_date:basis.data_date,bars:chart.bars.slice(0,1)};
  const first=record(current,basis,prices);
  assert.equal(first.length,3);
  record(current,basis,prices.map((_,i)=>i+1));
  assert.deepEqual(readPredictions(),first);
  data="invalid";
  assert.throws(()=>record(current,basis,prices));
  assert.equal(data,"invalid");
});

function history(count=756){
  const bars=Array.from({length:count},(_,i)=>({
    date:new Date(Date.parse(basis.data_date)-(count-1-i)*86400000).toISOString().slice(0,10),
    open:"100",close:"100",volume:"1",
  }));
  return {...chart,range:"3y",bars,to_date:basis.data_date};
}

test("profit starts at the following open and break-even after costs is not a win",()=>{
  const bars=[10000,11000,11033].map(n=>({open:n,close:n,volume:1}));
  assert.equal(realizedNet(bars,.3),0);
  assert.equal(realizedNet(bars,0),.3);
  assert.equal(realizedNet(bars,1),-.7);
  for (const change of [{open:0},{open:Infinity},{volume:0},{close:14000}]){
    assert.equal(realizedNet([bars[0],{...bars[1],...change},bars[2]],.3),null);
  }
  const v=profitOutlook(history(121),basis,5,0);
  assert.equal(v.count,20);
  assert.equal(v.wins,0);
  assert.equal(v.estimate.probability,1/22);
  assert.equal(v.averageLoss,null);
  assert.equal(profitOutlook(history(120),basis,5,0).estimate,null);
});

test("only independent eligible outcomes contribute, with no future bars or changed price window",()=>{
  const c=history();
  const extended={...c,bars:[...c.bars,{...c.bars[0],date:"2026-12-02",close:500}]};
  assert.equal(confirmedCloses(extended,basis).length,252);
  for(const [days,count] of [[5,147],[10,73],[20,36]]){
    const value=profitOutlook(c,basis,days,.3);
    assert.deepEqual(profitOutlook(extended,basis,days,.3),value);
    assert.equal(value.count,count);
    assert.equal(value.trials,count-12);
    assert.equal(value.estimate.method,"frequency");
    assert.ok(Math.abs(value.mean+.3)<1e-12);
  }
  for(const patch of [{market:"KOSDAQ"},{ticker:"002222"},{session_breaks:null},{source:"other"},
    {bars:[null,...c.bars]},{session_breaks:[c.bars.at(-10).date]},{bars:[c.bars[0],...c.bars]}])
    assert.equal(profitOutlook({...c,...patch},basis,5,.3),null);
  const gap={...c,session_breaks:[c.bars[350].date]};
  assert.equal(profitOutlook(gap,basis,5,.3).skipped,5);
  c.bars[350].volume="0";
  assert.equal(profitOutlook(c,basis,5,.3).skipped,6);
  c.bars.at(-1).volume="0";
  assert.equal(profitOutlook(c,basis,5,.3),null);
});

test("walk-forward comparisons require evidence for both trends and a recent advantage",()=>{
  const cases=Array.from({length:52},(_,i)=>({rising:i%2===0,net:i%2===0?1:-2}));
  const up=evaluateProfit(cases,true,.3);
  assert.equal(up.estimate.method,"trend");
  assert.equal(up.estimate.probability,30/34);
  assert.equal(up.mean,-.5);
  assert.equal(up.averageLoss,-2);
  assert.ok(up.trendScore<up.baseScore);
  assert.equal(evaluateProfit(cases.slice(0,31),true,.3).estimate.method,"frequency");
  assert.equal(evaluateProfit(cases.map(r=>({...r,rising:true})),true,.3).estimate.method,"frequency");
  const reversed=cases.map((r,i)=>i<38?r:{...r,net:-r.net});
  const v=evaluateProfit(reversed,true,.3);
  assert.ok(v.trendScore<v.baseScore);
  assert.equal(v.estimate.method,"frequency");
});

test("first forecast freezes fees, scores net once and excludes overlapping bets and legacy rows",()=>{
  let data=null;
  globalThis.localStorage={getItem:()=>data,setItem:(_,v)=>{data=v;}};
  const c=history(441);
  const first=record(c,basis,confirmedCloses(c,basis),.5);
  assert.deepEqual(record(c,basis,confirmedCloses(c,basis),0),first);
  assert.equal(first.filter(p=>p.profit?.fee===.5).length,3);
  const future={...chart,bars:chart.bars.map(b=>({...b,open:100,volume:10}))};
  const saved={...first.find(p=>p.days===5),saved:row.saved};
  const done=score(saved,future);
  assert.equal(done.net,9.5);
  assert.equal(score(saved,{...future,bars:future.bars.map(b=>({...b,volume:0}))}).net,undefined);
  assert.equal(score(row,future).net,undefined);
  const later={...done,date:done.end,end:"2026-12-15",net:-3.5};
  const check=profitAccuracy([later,score(row,future),{...done,date:"2026-12-02"},done,saved],5);
  assert.deepEqual([check.count,check.wins,check.average,check.actual,check.overlap],[2,1,3,50,1]);
  assert.equal(check.error,check.baseline);
  assert.equal(profitAccuracy([later,done],20),null);
  assert.equal(profitAccuracy([{...done,excluded:"late"}],5),null);
});

test("adding history enriches only the missing forecast and keeps its own release time",t=>{
  let stored=null;
  globalThis.localStorage={getItem:()=>stored,setItem:(_,data)=>{stored=data;}};
  let now=row.saved;
  t.mock.method(Date,"now",()=>now);
  const short=history(252), long=history(756);
  const pick=(c,fee)=>record(c,basis,confirmedCloses(c,basis),fee).find(x=>x.days===20);
  const original=pick(short,.3);
  assert.equal(original.profit,undefined);
  now+=5000;
  const enriched=pick(long,.5);
  assert.equal(enriched.saved,original.saved);
  assert.equal(enriched.profitSaved,now);
  assert.equal(enriched.profit.fee,.5);
  assert.equal(enriched.estimate,original.estimate);
  assert.deepEqual(pick(long,1),enriched);
  assert.equal(readPredictions().length,3);
  const bars=Array.from({length:21},(_,i)=>({date:new Date(Date.parse(basis.data_date)+i*86400000).toISOString().slice(0,10),
    open:100,close:100,volume:1}));
  assert.equal(score(enriched,{...chart,bars}).net,-.5);
  const late=score({...enriched,profitSaved:Date.parse("2026-12-02T09:00:00+09:00")},{...chart,bars});
  assert.equal(late.lateProfit,true);
  assert.equal(late.net,undefined);
  assert.equal(accuracy([late]).count,1);
});

test("discontinuities invalidate both scores and corrected prices can be checked again",()=>{
  const p={...row,profit:{probability:.6,baseline:.5,fee:.3,method:"trend"}};
  const normal={...chart,bars:chart.bars.map(b=>({...b,open:b.close,volume:10}))};
  const split={...chart,bars:normal.bars.map((b,i)=>i<2?b:{...b,close:50,open:50})};
  const first=score(p,normal);
  const invalid=score(first,split);
  assert.ok(invalid.excluded);
  assert.equal(invalid.net,undefined);
  assert.equal(invalid.actual,undefined);
  assert.equal(accuracy([invalid]),null);
  assert.equal(profitAccuracy([invalid],5),null);
  assert.deepEqual(score(invalid,normal),first);
  assert.equal(confirmedCloses(split,{...basis,data_date:chart.to_date,current_price:50}).length,5);
  const corrected=structuredClone(normal);
  corrected.bars[5].close=109;
  const updated=score(first,corrected);
  assert.equal(updated.actual,109);
  assert.equal(updated.estimate,p.estimate);
  assert.equal(updated.saved,p.saved);
});

test("profit-only history survives a recent gap without inventing a price prediction",()=>{
  let stored=null;
  globalThis.localStorage={getItem:()=>stored,setItem:(_,data)=>{stored=data;}};
  const c=history();
  c.session_breaks=[c.bars.at(-100).date];
  const p=record(c,basis,confirmedCloses(c,basis)).find(x=>x.days===20);
  assert.ok(p.profit);
  assert.equal(p.estimate,undefined);
  assert.equal(accuracy([{...p,actual:100}]),null);
  assert.equal(readPredictions().length,3);
});

test("expectancy uses the selected probability, downside and zero outcomes after costs",()=>{
  const cases=Array.from({length:40},(_,i)=>({rising:true,net:i<32?2:-10}));
  const high=evaluateProfit(cases,true,.3).estimate;
  assert.ok(high.probability>.75 && high.expected<0);
  assert.ok(Math.abs(high.expected-(high.probability*2-(1-high.probability)*10))<1e-10);
  assert.equal(evaluateProfit(cases.slice(0,25),true,0).estimate.expected,undefined);
  cases.at(-1).net=0;
  assert.equal(evaluateProfit(cases,true,0).avgOther,-8.75);
  const mixed=evaluateProfit(cases.map((_,i)=>({rising:i%2===0,net:i%2===0?1:-2})),true,.3);
  assert.ok(mixed.mean<0 && mixed.estimate.expected>0 && mixed.estimate.method==="trend");
});
