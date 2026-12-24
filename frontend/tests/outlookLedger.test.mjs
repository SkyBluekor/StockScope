import test from "node:test";
import assert from "node:assert/strict";
import { accuracy, readPredictions, record, score } from "../src/services/outlookLedger.ts";
import { confirmedCloses } from "../src/services/priceOutlook.ts";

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
