import test from "node:test";
import assert from "node:assert/strict";
import {startSearch,finishPage,resumeSearch,searchCounts,searchReasons} from "../src/components/liveSearch.ts";

const page=(offset,attempted=18,eligible=0,quoted=attempted)=>({offset,attempted,quoted,completed:quoted,eligible});
test("zero candidates in first 18 continues to second page, then stops at eligible",()=>{
  let r=finishPage(startSearch("scope",0),page(0),521,1);
  assert.equal(r.next,18);
  r=finishPage(r.job,page(18,18,1),521,2);
  assert.equal(r.job.status,"found");
  assert.equal(searchCounts(r.job).attempted,36);
  assert.equal(r.next,null);
});
test("all 521 candidates examined without inventing recommendations",()=>{
  let job=startSearch("scope",0);
  for(let offset=0;offset<521;offset+=18){
    const r=finishPage(job,page(offset,Math.min(18,521-offset)),521,1);
    job=r.job;
  }
  assert.equal(job.status,"exhausted");
  assert.deepEqual(searchCounts(job),{attempted:521,quoted:521,completed:521,eligible:0});
});
test("outage, limit and resume preserve counts",()=>{
  let r=finishPage(startSearch("scope",0),page(0,18,0,0),521,1);
  r=finishPage(r.job,page(18,18,0,0),521,2);
  assert.equal(r.job.status,"failed");
  r=finishPage(resumeSearch(r.job,10),page(36),521,300011);
  assert.equal(r.job.status,"limit");
  assert.equal(searchCounts(r.job).attempted,54);
  let job=startSearch("large",0);
  for(let offset=0;offset<600&&job.status==="searching";offset+=18)job=finishPage(job,page(offset),1000,1).job;
  assert.equal(job.status,"limit");
  assert.equal(searchCounts(job).attempted,594);
});

test("exclusion reasons accumulate over pages without double-counting",()=>{
  let r=finishPage(startSearch("scope",0),{...page(0),reasons:{"위험 경고":10,"자료 부족":8}},521,1);
  r=finishPage(r.job,{...page(18),reasons:{"위험 경고":3,"자료 부족":15}},521,2);
  assert.deepEqual(searchReasons(r.job),[["자료 부족",23],["위험 경고",13]]);
});
