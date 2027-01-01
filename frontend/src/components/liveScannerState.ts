import type { DomesticMarketSessionResponse, ScannerResponse, StockQuoteResponse } from "../services/api";
import type { Source, Membership } from "./liveScreen.ts";
import { quoteDeadline, usableQuote } from "./liveScreen.ts";

export type Leader = {name:string;market:string;day:string;up:number;n:number;excess:number;share:number;phase:string;codes:string[]};
export function scannerViewKey(scan:ScannerResponse, completedAt:number|null) {
  return JSON.stringify([scan.market_scope,scan.requested_as_of,scan.generated_at,completedAt,
    scan.prospective_capture?.canonical_capture_id||scan.prospective_capture?.capture_id||""]);
}
export const sourceKey = ({stock}:Source) => stock.market+":"+stock.code;
export const localDay = (now:number) => new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(now);
export function sessionIdentity(session:DomesticMarketSessionResponse,now:number) {
  return JSON.stringify([session.local_date || localDay(now),session.phase,session.next_transition_at||""]);
}
export function sessionDeadline(session:DomesticMarketSessionResponse,now:number) {
  const midnight=Date.parse(localDay(now)+"T00:00:00+09:00")+86400000;
  const transition=Date.parse(session.next_transition_at??"");
  return Number.isFinite(transition)?Math.min(transition,midnight):midnight;
}
export const REFRESH_ROUND_MS=60000;
export const RETRY_ROUND_MS=30000;
export const historyFailure=(reason:string)=>/일봉 부족|일봉 저장|기준일 갱신|전일 종가|과거 일봉/.test(reason);
export function nextRoundAt(r:{session:DomesticMarketSessionResponse;started:number;finished:number;review:{rows:unknown[];missing?:{reason:string}[]};failures:unknown[]},planOnly=false){
  const boundary=sessionDeadline(r.session,r.started);
  if(["CLOSED","INTERMISSION"].includes(r.session.phase))return boundary;
  if(r.review.rows.length)return Math.min(boundary,r.finished+(planOnly?20000:REFRESH_ROUND_MS));
  if(r.failures.length || r.review.missing?.some(m=>!historyFailure(m.reason)))
    return Math.min(boundary,r.finished+RETRY_ROUND_MS);
  return boundary;
}
export type SavedPrice = {quote:StockQuoteResponse;session:string;failed?:boolean};
export type LiveView = {
  key:string;live?:boolean;planOnly?:boolean;offset:number;rotation?:Leader;tab:string;filter:string;chosen:string;
  prices:Map<string,SavedPrice>;
};
// Only the current analysis is retained, in process memory. No persisted credentials or quotes.
let saved:LiveView|undefined;
export function liveView(key:string):LiveView {
  if(saved?.key!==key) saved={key,offset:0,tab:"전체",filter:"",chosen:"",prices:new Map()};
  return saved;
}
export function quoteForSession(view:LiveView,source:Source,session:string) {
  const value=view.prices.get(sourceKey(source));
  return value?.session===session?value.quote:undefined;
}
export function priceFailed(view:LiveView,source:Source,session:string) {
  const entry=view.prices.get(sourceKey(source));
  if(entry?.session===session) view.prices.set(sourceKey(source),{...entry,failed:true});
}
export function savedReading(view:LiveView,source:Source,session:string) {
  const value=view.prices.get(sourceKey(source));
  return value?.session===session?{source,quote:value.quote,failed:!!value.failed}:undefined;
}
export function savePrice(view:LiveView,source:Source,quote:StockQuoteResponse,session:string) {
  const key=sourceKey(source);
  view.prices.delete(key);
  view.prices.set(key,{quote,session});
  // Bound the retained pages, without touching the currently displayed page.
  while(view.prices.size>72) view.prices.delete(view.prices.keys().next().value!);
}
export const RETRY_MS=15000;
export const REFRESH_LEAD_MS=6000;
export const MIN_ROUND_MS=1000;
export function dueSources(page:Source[],view:LiveView,session:string,closed:boolean,now:number,
                           attempted:Map<string,number>,force:boolean) {
  return page.filter(source=>{
    const q=quoteForSession(view,source,session);
    if(force) return true;
    if(q && !view.prices.get(sourceKey(source))?.failed && (closed || usableQuote(source.stock,q,now) && quoteDeadline(q)-now>REFRESH_LEAD_MS)) return false;
    return now>=(attempted.get(sourceKey(source))??-Infinity);
  });
}
export function nextRefresh(page:Source[],view:LiveView,session:string,now:number,attempted:Map<string,number>) {
  return Math.max(now+MIN_ROUND_MS,Math.min(...page.map(source=>{
    const q=quoteForSession(view,source,session);
    const retry=attempted.get(sourceKey(source))??-Infinity;
    return q && !view.prices.get(sourceKey(source))?.failed && usableQuote(source.stock,q,now)
      ? Math.max(quoteDeadline(q)-REFRESH_LEAD_MS,retry) : Math.max(now,retry);
  })));
}

let themeCache:{day:string;until:number;themes:Membership;leaders:Leader[]}|undefined;
export function cachedThemes(now:number) {
  return themeCache?.day===localDay(now)&&themeCache.until>now?themeCache:undefined;
}
export function saveThemes(themes:Membership,leaders:Leader[],now:number) {
  themeCache={day:localDay(now),until:now+300000,themes,leaders};
}
