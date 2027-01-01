import test from "node:test";
import assert from "node:assert/strict";
import {liveView,savePrice,priceFailed,dueSources,nextRefresh,sessionIdentity,sessionDeadline,savedReading,RETRY_MS} from "../src/components/liveScannerState.ts";
import {usableQuote,quoteDeadline} from "../src/components/liveScreen.ts";
import {shareRead} from "../src/services/readFlight.ts";

const now=Date.parse("2026-12-30T09:13:00+09:00");
const a={stock:{code:"000001",market:"KOSPI"}}, b={stock:{code:"000002",market:"KOSPI"}};
const quote=(s,tradeAge=0)=>({ticker:s.stock.code,market:s.stock.market,resource_key:s.stock.market+":"+s.stock.code,
  provider:"KIS",mode:"SNAPSHOT",venue:"INTEGRATED",environment:"real",current_price:"10000",
  received_at:new Date(now).toISOString(),provider_timestamp:new Date(now-tradeAge).toISOString(),delivery:{cache_age_ms:0}});
const session={local_date:"2026-12-30",phase:"REGULAR",next_transition_at:"2026-12-30T15:30:00+09:00"};
const id=sessionIdentity(session,now);
test("one short-lived trade refreshes independently, and failed quotes back off",()=>{
  const v=liveView("test1"),attempt=new Map();
  savePrice(v,a,quote(a,12000),id);savePrice(v,b,quote(b),id);
  assert.equal(quoteDeadline(quote(a,12000)),now+3000);
  assert.equal(nextRefresh([a,b],v,id,now,attempt),now+1000);
  assert.deepEqual(dueSources([a,b],v,id,false,now+3000,attempt,false),[a]);
  assert.equal(usableQuote(b.stock,savedReading(v,b,id).quote,now+3000),true);
  priceFailed(v,a,id);attempt.set("KOSPI:000001",now+3000+RETRY_MS);
  assert.equal(savedReading(v,a,id).failed,true);
  assert.deepEqual(dueSources([a,b],v,id,false,now+4000,attempt,false),[]);
  assert.deepEqual(dueSources([a,b],v,id,false,now+13000,attempt,false),[b]);
  assert.deepEqual(dueSources([a,b],v,id,false,now+18000,attempt,false),[a,b]);
});
test("same closed session reuses prices and new market session or scan cannot reuse them",()=>{
  const v=liveView("test2"),closed={...session,phase:"CLOSED",next_transition_at:null};
  const cid=sessionIdentity(closed,now);
  savePrice(v,a,quote(a),cid);v.live=false;v.offset=18;
  assert.equal(liveView("test2").live,false);
  assert.equal(liveView("test2").offset,18);
  assert.deepEqual(dueSources([a],v,cid,true,now+60000,new Map(),false),[]);
  assert.deepEqual(dueSources([a],v,cid,true,now+60000,new Map(),true),[a]);
  assert.deepEqual(dueSources([a],v,id,false,now,new Map(),false),[a]);
  assert.notEqual(sessionIdentity(closed,now),sessionIdentity({...closed,local_date:"2026-12-31"},now+86400000));
  assert.equal(sessionDeadline(session,now),Date.parse(session.next_transition_at));
  assert.equal(liveView("new scan").prices.size,0);
});
test("same read shares transport, canceling one consumer cannot cancel another",async()=>{
  let count=0,finish,transport;
  const read=shareRead((_,signal)=>{count++;transport=signal;return new Promise(r=>finish=r);});
  const ctrl=new AbortController();
  const first=read("one",ctrl.signal), second=read("one");
  await Promise.resolve();
  assert.equal(count,1);
  ctrl.abort();await assert.rejects(first,{name:"AbortError"});
  assert.equal(transport.aborted,false);
  finish(7);assert.equal(await second,7);
  const third=read("one");await Promise.resolve();
  assert.equal(count,2);finish(8);assert.equal(await third,8);
});
test("last consumer cancellation releases the flight and retry is independent",async()=>{
  let calls=0;
  const read=shareRead((_,signal)=>new Promise((resolve,reject)=>{
    calls++;
    if(calls===2){resolve(9);return;}
    signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
  }));
  const c=new AbortController(),p=read("one",c.signal);
  await Promise.resolve();c.abort();await assert.rejects(p,{name:"AbortError"});
  assert.equal(await read("one"),9);
});
