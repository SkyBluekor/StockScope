import {canonical} from "../services/entryPolicy.ts";
import { useEffect, useMemo, useState } from "react";
import { ApiError, fetchStockChart, type ScannerCandidate, type ScannerResponse, type StockChartResponse } from "../services/api";
import type { Finding } from "../services/candidateScreen";
import { confirmedCloses } from "../services/priceOutlook";
import { profitOutlook } from "../services/profitOutlook";
import { record } from "../services/outlookLedger";

type Evidence = {chart:StockChartResponse; history:number[]} | "failed" | "missing";
type Cache = {source: ScannerResponse | null; items: Map<ScannerCandidate,Evidence>};
const retained=new WeakMap<ScannerResponse,Map<ScannerCandidate,Evidence>>();
const historyCache=new Map<string,Map<string,Evidence>>();
function sourceIdentity(source:ScannerResponse){
  return source.input_fingerprint?.id&&source.generated_at&&!source.partial_data?
    canonical([source.version,source.input_fingerprint.id,source.generated_at,source.market_scope,source.requested_as_of,source.strategy_selection_policy?.policy_hash]):null;
}
const rowIdentity=(row:ScannerCandidate)=>canonical([row.market,row.code,row.data_date,row.current_price]);
function sharedHistory(source:ScannerResponse){
  const key=sourceIdentity(source);
  if(!key)return undefined;
  let map=historyCache.get(key);
  if(!map){map=new Map();historyCache.set(key,map);while(historyCache.size>4)historyCache.delete(historyCache.keys().next().value!);}
  return map;
}
const calculatedByRow=new WeakMap<ScannerCandidate,Map<number,{chart:StockChartResponse;finding:Finding}>>();

const inflight=new Map<string,Promise<Evidence>>();
function readEvidence(source:ScannerResponse,row:ScannerCandidate):Promise<Evidence>{
  const identity=sourceIdentity(source);
  const key=identity?canonical([identity,rowIdentity(row)]):null;
  const existing=key&&inflight.get(key);
  if(existing)return existing;
  async function read():Promise<Evidence>{
    for(let attempt=0;attempt<2;attempt++){
      const timeout=new AbortController(),timer=setTimeout(()=>timeout.abort(),6000);
      try{
        const chart=await fetchStockChart(row.code,row.market,"3y",timeout.signal);
        const history=confirmedCloses(chart,row);
        return history?.length?{chart,history}:"missing";
      }catch(error){
        if(attempt||error instanceof ApiError&&!error.retryable)return "failed";
        const delay=error instanceof ApiError?(error.retryAfter??0)*1000:0;
        // Do not hold the UI indefinitely or bypass provider backoff.
        if(delay>6000)return "failed";
        await new Promise(resolve=>setTimeout(resolve,Math.max(300,delay)));
      }finally{clearTimeout(timer);}
    }
    return "failed";
  }
  const pending=read().finally(()=>{if(key)inflight.delete(key);});
  if(key)inflight.set(key,pending);
  return pending;
}

export function useCandidateScreen(source:ScannerResponse|null, rows:ScannerCandidate[], fee:number, auto:boolean) {
  const [cache,setCache]=useState<Cache>(()=>({source,items:source?new Map(retained.get(source)):new Map()}));
  const [openSource,setOpenSource]=useState<ScannerResponse|null>(null);
  const expanded=!!source && openSource===source;
  const setExpanded=(open:boolean)=>setOpenSource(open?source:null);
  const [retry,setRetry]=useState(0);
  const [storageError,setStorageError]=useState(false);
  const active=auto||expanded;
  useEffect(()=>{
    if (!source || !active || !rows.length) return;
    const existing=retained.get(source)??new Map<ScannerCandidate,Evidence>();
    retained.set(source,existing);
    const shared=sharedHistory(source);
    for(const row of rows){const cached=shared?.get(rowIdentity(row));if(!existing.has(row)&&cached)existing.set(row,cached);}
    if(cache.source!==source||existing.size>cache.items.size)setCache({source,items:new Map(existing)});
    const queue=rows.filter(row=>!existing.has(row));
    if (!queue.length) return;
    const controller=new AbortController();
    const {signal}=controller;
    async function worker(){
      while(!signal.aborted && queue.length){
        const row=queue.shift()!;
        const item=await readEvidence(source!,row);
        if(typeof item!=="string")shared?.set(rowIdentity(row),item);
        if(signal.aborted)return;
        existing.set(row,item);
        setCache({source,items:new Map(existing)});
      }
    }
    // Local, confirmed daily bars only. A short debounce avoids duplicate
    // reads when typing a budget. No preparation jobs or external providers.
    const id=setTimeout(()=>{void worker();void worker();},180);
    return ()=>{clearTimeout(id);controller.abort();};
  },[source,active,rows,retry]);

  // A new chart must not trigger a full re-evaluation of all earlier rows.
  const findings=useMemo(()=>{
    const result=new Map<ScannerCandidate,Finding>();
    if (source===cache.source) for(const row of rows){
      const item=cache.items.get(row);
      if (!item) continue;
      if (typeof item==="string") result.set(row,item);
      else {
        const saved=calculatedByRow.get(row)??new Map<number,{chart:StockChartResponse;finding:Finding}>();
        calculatedByRow.set(row,saved);
        const cached=saved.get(fee);
        let windows=cached?.chart===item.chart?cached.finding:undefined;
        if(!windows){
          const view=(days:5|10|20)=>profitOutlook(item.chart,row,days,fee);
          windows={5:view(5),10:view(10),20:view(20)};
          saved.set(fee,{chart:item.chart,finding:windows});
        }
        result.set(row,windows);
      }
    }
    return result;
  },[cache,source,rows,fee]);

  // Auto screening is read-only. Preserve forecast tracking on explicit comparison.
  useEffect(()=>{
    if (!expanded || source!==cache.source || findings.size!==rows.length) return;
    try {
      for(const row of rows){
        const item=cache.items.get(row);
        if(item && typeof item!=="string")record(item.chart,row,item.history,fee);
      }
      setStorageError(false);
    }catch{setStorageError(true);}
  },[expanded,cache,source,rows,fee,findings]);
  function reload(){
    const valid=new Map<ScannerCandidate,Evidence>();
    if(source){
      for(const [row,item] of retained.get(source)??[])if(typeof item!=="string")valid.set(row,item);
      retained.set(source,valid);
    }
    setCache({source,items:new Map(valid)});
    setRetry(n=>n+1);
  }
  return {findings,expanded,setExpanded,storageError,reload};
}
