import {fetchDomesticMarketSession,fetchStockQuote,type DomesticMarketSessionResponse} from "../services/api";
import {usableQuote,quoteDeadline,type LiveReading,type Reading,type Review,type Source} from "./liveScreen";
import {sessionDeadline,sourceKey,nextRoundAt} from "./liveScannerState";

export type Failure={source:Source;reason:string};
export type ScanRound={
  key:string;session:DomesticMarketSessionResponse;started:number;finished:number;
  until:number;rows:Reading[];review:Review;failures:Failure[];
  // The market context is attached to the analysis that actually used it.
  observations:Map<string,Review>;
};
const GROUP=6;
const strategyOf=(s:Source)=>!s.stock.strategy||s.stock.strategy.toLowerCase()==="no_trade"?"auto":s.stock.strategy.toLowerCase();


export async function collectRound(key:string,page:Source[],session:DomesticMarketSessionResponse,signal:AbortSignal,
  progress:(count:number,quoted:number)=>void, quote=fetchStockQuote, request=fetch, allowClosedSnapshot=true):Promise<ScanRound> {
  const started=Date.now(), end=sessionDeadline(session,started), closed=["CLOSED","INTERMISSION"].includes(session.phase);
  const rows:Reading[]=[],failures:Failure[]=[],observations=new Map<string,Review>();
  const review:Review={rows:[],markets:{},missing:[]};
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(90000)]);
  // A user scan queries the latest broker snapshot even outside trading hours.
  // Background plan monitoring must never poll during a closed session.
  if(closed&&!allowClosedSnapshot){
    return {key,session,started,finished:Date.now(),until:end,rows,review,failures,observations};
  }
  let count=0;
  const received=new Set<string>();
  async function quoteBatch(batch:Source[]){
    const local:LiveReading[]=[];
    let cursor=0;
    await Promise.all(Array.from({length:Math.min(3,batch.length)},async()=>{
      while(cursor<batch.length&&!deadline.aborted&&Date.now()<end){
        const source=batch[cursor++];
        try{
          const q=await quote(source.stock.code,source.stock.market,{signal:AbortSignal.any([deadline,AbortSignal.timeout(8000)])});
          if(!usableQuote(source.stock,q,Date.now(),closed)||Date.now()>=end)throw Error();
          local.push({source,quote:q});received.add(sourceKey(source));
        }catch{/* Record missing after all flights settle. */}
        progress(count,received.size);
      }
    }));
    signal.throwIfAborted();
    return local;
  }
  async function assess(local:LiveReading[]){
    if(!local.length)return [];
    const params=new URLSearchParams();
    for(const r of local){
      const s=r.source;
      params.append("row",[s.stock.market,s.stock.code,strategyOf(s),s.stock.data_date.replace(/-/g,""),r.quote.received_at].join(","));
    }
    let data:Review={rows:[],markets:{}};
    try{
      const response=await request("/api/market/live-review?"+params,{signal:AbortSignal.any([deadline,AbortSignal.timeout(12000)]),cache:"no-store"});
      const d=await response.json() as Review;
      if(!response.ok||!Array.isArray(d.rows)||!d.markets)throw Error();
      data=d;
    }catch{/* A failed review is terminal for this round. */}
    signal.throwIfAborted();
    const retry:Source[]=[];
    for(const r of local){
      const s=r.source,market=s.stock.market,code=s.stock.code;
      const match=data.rows.find(v=>v.code===code&&(!v.market||v.market===market)&&v.strategy===strategyOf(s)&&
        v.price===Number(r.quote.current_price)&&Date.parse(v.received)===Date.parse(r.quote.received_at));
      const fresh=usableQuote(s.stock,r.quote,Date.now(),closed)&&Date.now()<end;
      const valid=match&&fresh;
      const missing=data.missing?.find(v=>v.code===code&&v.market===market);
      const reason=missing?.reason??(!fresh?"분석 중 시세 만료":"최신 시세·전략 연결 확인 실패");
      if(!valid&&["시세 다시 확인 필요","분석 중 시세 만료"].includes(reason))retry.push(s);
      observations.set(sourceKey(s),{rows:valid?[match]:[],markets:data.markets,missing:valid?[]:[{
        market,code,received:r.quote.received_at,reason
      }]});
    }
    Object.assign(review.markets,data.markets);
    return retry;
  }
  for(let i=0;i<page.length;i+=GROUP){
    signal.throwIfAborted();
    const batch=page.slice(i,i+GROUP);
    let local=await quoteBatch(batch);
    // Preserve a valid observation; retry only the explicitly expired receipt
    // once. Structural daily data failures never restart the quote pipeline.
    const retry=await assess(local);
    if(retry.length&&!deadline.aborted&&Date.now()+2000<end){
      const repeated=await quoteBatch(retry);
      await assess(repeated);
      local=local.map(r=>repeated.find(x=>x.source===r.source)??r);
    }
    rows.push(...local);
    batch.filter(s=>!local.some(r=>r.source===s)).forEach(source=>failures.push({
      source,reason:deadline.aborted?"탐색 시간 초과":"최신 시세 확인 실패"
    }));
    for(const r of local){
      const evidence=observations.get(sourceKey(r.source));
      if(evidence){review.rows.push(...evidence.rows);review.missing!.push(...evidence.missing!);}
    }
    count+=batch.length;progress(count,received.size);
  }
  signal.throwIfAborted();
  // Session changes invalidate the whole result, not individual old rows.
  if(Date.now()>=end)throw Error("session-transition");
  const finished=Date.now();
  const until=closed?end:Math.min(end,...rows.map(r=>quoteDeadline(r.quote)));
  return {key,session,started,finished,until,rows:page.flatMap(s=>rows.filter(r=>r.source===s)),review,failures,observations};
}

const cache=new Map<string,ScanRound>();
type Flight={promise:Promise<ScanRound>;listeners:Set<(done:number,quoted:number)=>void>;progress:[number,number]};
const running=new Map<string,Flight>();
export const roundInProgress=()=>running.size>0;
export function cachedRound(key:string,now=Date.now()){
  const r=cache.get(key);
  return r&&sessionDeadline(r.session,r.started)>now?r:undefined;
}
export function runSharedRound(key:string,page:Source[],progress:(done:number,quoted:number)=>void,manual:boolean,planOnly=false,allowClosedSnapshot=true){
  const flightKey=allowClosedSnapshot?key:key+":monitor";
  const flight=running.get(flightKey);
  if(flight){flight.listeners.add(progress);progress(...flight.progress);return flight.promise;}
  const old=cachedRound(key);
  if(!manual&&old&&Date.now()<nextRoundAt(old,planOnly))return Promise.resolve(old);
  const ctrl=new AbortController();
  const listeners=new Set([progress]);
  const state:Flight={promise:null as unknown as Promise<ScanRound>,listeners,progress:[0,0]};
  function notify(done:number,quoted:number){state.progress=[done,quoted];for(const listener of listeners)listener(done,quoted);}
  const p=(async()=>{
    const session=await fetchDomesticMarketSession({signal:AbortSignal.timeout(5000)});
    if(session.phase!=="CLOSED"&&session.phase!=="INTERMISSION"&&(!["PRE_MARKET","REGULAR","AFTER_MARKET"].includes(session.phase)||!session.quote_polling_allowed||session.market_active===false))
      throw Error("session-unavailable");
    const round=await collectRound(key,page,session,ctrl.signal,notify,fetchStockQuote,fetch,allowClosedSnapshot);
    // A closed monitoring result is intentionally empty and must not poison UI cache.
    if(!allowClosedSnapshot&&["CLOSED","INTERMISSION"].includes(session.phase))return round;
    cache.delete(key);cache.set(key,round);
    while(cache.size>4)cache.delete(cache.keys().next().value!);
    return round;
  })().catch(error=>{cache.delete(key);throw error;}).finally(()=>running.delete(flightKey));
  state.promise=p;running.set(flightKey,state);
  return p;
}
