import { useEffect, useMemo, useState } from "react";
import { fetchStockChart, type ScannerCandidate, type ScannerResponse, type StockChartResponse } from "../services/api";
import type { Finding } from "../services/candidateScreen";
import { confirmedCloses } from "../services/priceOutlook";
import { profitOutlook } from "../services/profitOutlook";
import { record } from "../services/outlookLedger";

type Evidence = {chart:StockChartResponse; history:number[]} | "failed" | "missing";
type Cache = {source: ScannerResponse | null; items: Map<ScannerCandidate,Evidence>};

export function useCandidateScreen(source:ScannerResponse|null, rows:ScannerCandidate[], fee:number, auto:boolean) {
  const [cache,setCache]=useState<Cache>({source:null,items:new Map()});
  const [openSource,setOpenSource]=useState<ScannerResponse|null>(null);
  const expanded=!!source && openSource===source;
  const setExpanded=(open:boolean)=>setOpenSource(open?source:null);
  const [retry,setRetry]=useState(0);
  const [storageError,setStorageError]=useState(false);
  const active=auto||expanded;
  useEffect(()=>{
    if (!source || !active || !rows.length) return;
    const queue=rows.filter(row=>cache.source!==source || !cache.items.has(row));
    if (!queue.length) return;
    const controller=new AbortController();
    const {signal}=controller;
    async function worker(){
      while(!signal.aborted && queue.length){
        const row=queue.shift()!;
        let item:Evidence="failed";
        // One bounded retry for failed local reads. Do not fill missing observations
        // with a quote or start provider downloads from a restored session.
        for(let attempt=0;attempt<2 && !signal.aborted;attempt++){
          const timeout=new AbortController();
          const timer=setTimeout(()=>timeout.abort(),6000);
          try {
            const chart=await fetchStockChart(row.code,row.market,"3y",AbortSignal.any([signal,timeout.signal]));
            const history=confirmedCloses(chart,row);
            item=history?.length ? {chart,history} : "missing";
            break;
          }catch{
            if (!attempt && !signal.aborted) await new Promise(resolve=>setTimeout(resolve,300));
          }finally{clearTimeout(timer);}
        }
        if(signal.aborted)return;
        setCache(old=>({source,items:new Map(old.source===source?old.items:[]).set(row,item)}));
      }
    }
    // Local, confirmed daily bars only. A short debounce avoids duplicate
    // reads when typing a budget. No preparation jobs or external providers.
    const id=setTimeout(()=>{void worker();void worker();},180);
    return ()=>{clearTimeout(id);controller.abort();};
  },[source,active,rows,retry]);

  // A new chart must not trigger a full re-evaluation of all earlier rows.
  const calculated=useMemo(()=>new WeakMap<StockChartResponse,Finding>(),[fee,source]);
  const findings=useMemo(()=>{
    const result=new Map<ScannerCandidate,Finding>();
    if (source===cache.source) for(const row of rows){
      const item=cache.items.get(row);
      if (!item) continue;
      if (typeof item==="string") result.set(row,item);
      else {
        let windows=calculated.get(item.chart);
        if(!windows){
          const view=(days:5|10|20)=>profitOutlook(item.chart,row,days,fee);
          windows={5:view(5),10:view(10),20:view(20)};
          calculated.set(item.chart,windows);
        }
        result.set(row,windows);
      }
    }
    return result;
  },[cache,source,rows,fee,calculated]);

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
    setCache({source,items:new Map()});
    setRetry(n=>n+1);
  }
  return {findings,expanded,setExpanded,storageError,reload};
}
