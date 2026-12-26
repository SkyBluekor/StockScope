import test from "node:test";
import assert from "node:assert/strict";
import { purchase, confirmedCloses, forecast } from "../src/services/priceOutlook.ts";

test("whole shares never exceed the per-stock cap",()=>{
  assert.deepEqual(purchase(10000,4500),{shares:2,cost:9000,remaining:1000});
  assert.deepEqual(purchase(10000,10000),{shares:1,cost:10000,remaining:0});
  for (const price of [0,null,-1,NaN,Infinity,10001,0.01]) assert.equal(purchase(10000,price),null);
  assert.equal(purchase(NaN,100),null);
});

test("only matching, ordered confirmed closes up to the scan date are used",()=>{
  const basis={code:"111111",market:"KOSDAQ",data_date:"2026-12-03",current_price:110};
  const chart={ticker:basis.code,market:basis.market,source:"MARKET_STORE_CONFIRMED_EOD",
    bars:[{date:"2026-12-02",close:"100"},{date:"2026-12-03",close:"110"},{date:"2026-12-04",close:"9999"}]};
  assert.deepEqual(confirmedCloses(chart,basis),[100,110]);
  for(const patch of [{ticker:"222222"},{market:"KOSPI"},{source:"LIVE"},
    {bars:[chart.bars[0],...chart.bars]}, {bars:[...chart.bars].reverse()},
    {bars:[{date:"2026-11-01",close:"90"},...chart.bars]}, {bars:[{date:"2026-12-01",close:"0"},...chart.bars]}])
    assert.equal(confirmedCloses({...chart,...patch},basis),null);
  assert.equal(confirmedCloses(chart,{...basis,current_price:120}),null);
});

test("non-overlapping blocks and held-out error use only prior history",()=>{
  for(const days of [5,10,20]){
    const prices=Array(8*days+1).fill(100);
    assert.equal(forecast(prices.slice(1),days),null);
    const flat=forecast(prices,days);
    assert.deepEqual([flat.low,flat.estimate,flat.high,flat.count,flat.error],[100,100,100,8,null]);
    const shock=forecast([...prices,...Array(days).fill(200)],days);
    assert.deepEqual([shock.estimate,shock.count,shock.error,shock.flatError],[200,9,50,50]);
    const growth=forecast(Array.from({length:days*10+1},(_,i)=>100*1.01**Math.floor(i/days)),days);
    assert.ok(Math.abs(growth.change-1)<1e-8 && growth.error<1e-8 && growth.flatError>0.9);
  }
});
