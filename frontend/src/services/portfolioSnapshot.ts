// Browser-only display cache; never authoritative market, strategy or account evidence.
import type { PortfolioInputs, PortfolioReport } from "../components/RecommendationPerformanceReview";

export type PortfolioSnapshot={report:PortfolioReport;inputs:PortfolioInputs;computedAt:string;stale:boolean;persisted:boolean;
  serverArchive?:{status:string;id?:string;reason?:string}};
const KEY="stockscope-paper-portfolio-snapshot-v1";
const AUTO="stockscope-paper-portfolio-auto-v1";
const AUTO_ARCHIVE="stockscope-paper-portfolio-auto-archive-v1";
const ATTEMPT="stockscope-paper-portfolio-auto-attempt-v1";
const MAX_CHARS=2_000_000;
const finite=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);
const integer=(n:unknown,min:number,max:number)=>finite(n)&&Number.isInteger(n)&&n>=min&&n<=max;
const validDate=(s:unknown):s is string=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const dateKst=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
export function normalizeConfirmedDate(d?:string|null){
  if(typeof d!=="string")return null;
  const value=/^\d{8}$/.test(d)?d.slice(0,4)+"-"+d.slice(4,6)+"-"+d.slice(6):d;
  return validDate(value)&&value<dateKst()?value:null;
}
export function validPortfolioSnapshot(snapshot:PortfolioSnapshot):boolean{
  if(!snapshot||typeof snapshot!=="object"||!snapshot.report||!snapshot.inputs||typeof snapshot.computedAt!=="string"||
    !Number.isFinite(Date.parse(snapshot.computedAt))||Date.parse(snapshot.computedAt)>Date.now()+60000)return false;
  const {report:r,inputs:i}=snapshot,a=r.assumptions,s=r.summary;
  if(r.contract!=="STOCKSCOPE_SAVED_PORTFOLIO_V1"||r.status!=="READY"||r.read_only!==true||!a||!s||
    !integer(i.initial_capital_won,1,100000000)||!integer(i.position_limit,1,20)||
    ![5,10,20].includes(i.holding_days)||![7,30,90].includes(i.window_days)||!finite(i.round_trip_cost_pct)||i.round_trip_cost_pct<0||i.round_trip_cost_pct>5||
    !validDate(a.reference_date)||!validDate(a.cutoff)||a.cutoff>a.reference_date||
    (i.reference_date!==undefined&&(!validDate(i.reference_date)||i.reference_date!==a.reference_date))||
    a.initial_capital_won!==i.initial_capital_won||a.position_limit!==i.position_limit||a.holding_days!==i.holding_days||
    a.window_days!==i.window_days||a.round_trip_cost_pct!==i.round_trip_cost_pct||a.fixed_start!==i.fixed_start||!finite(a.slot_budget_won)||
    (i.fixed_start!==undefined&&(!validDate(i.fixed_start)||i.fixed_start>a.cutoff||a.account_basis!=="FIXED_START_REPLAY_NOT_IMMUTABLE_LEDGER"||!integer(a.span_days,1,365)||a.span_days!==Math.round((Date.parse(a.reference_date)-Date.parse(i.fixed_start))/86400000)+1))||
    ![s.available_cash_won,s.unsettled_won,s.open_mark_won,s.final_equity_won,s.net_pnl_won,s.net_return_pct,s.realized_net_pnl_won,s.open_net_pnl_won,s.cost_won].every(finite)||
    ![s.open_count,s.closed_count,s.wins,s.losses].every(n=>integer(n,0,1000))||
    Math.abs(s.final_equity_won-s.available_cash_won-s.unsettled_won-s.open_mark_won)>.01||
    Math.abs(s.final_equity_won-i.initial_capital_won-s.net_pnl_won)>.01||
    !Array.isArray(r.trades)||r.trades.length>(i.fixed_start?3000:1000)||!r.trades.every(t=>t&&typeof t.capture_id==="string"&&integer(t.sample_index,0,500)&&typeof t.ticker==="string"&&typeof t.market==="string"&&typeof t.state==="string"&&validDate(t.signal_date)))return false;
  if(r.daily_equity_curve_available===true){
    const curve=r.equity_curve;
    if(!Array.isArray(curve)||!curve.length||curve.length>(i.fixed_start?365:90)||curve.length!==r.coverage?.session_count||
      !curve.every((p,index)=>p&&validDate(p.date)&&(!index||p.date>curve[index-1].date)&&
        [p.equity_won,p.return_pct,p.drawdown_pct,p.kospi_return_pct,p.kosdaq_return_pct,p.available_cash_won,p.unsettled_won,p.open_mark_won,p.realized_net_pnl_won].every(finite))||
      curve[curve.length-1].date!==a.cutoff||Math.abs(curve[curve.length-1].equity_won-s.final_equity_won)>.01)return false;
  }
  return true;
}
export function readPortfolioSnapshot():PortfolioSnapshot|null{
  try{
    const raw=window.localStorage.getItem(KEY);
    if(!raw||raw.length>MAX_CHARS)return null;
    const data=JSON.parse(raw);
    if(data?.version!==1||!validPortfolioSnapshot(data.snapshot))return null;
    // All restored values are previous calculations, even for the same date.
    return {...data.snapshot,stale:true,persisted:true};
  }catch{return null;}
}
export function writePortfolioSnapshot(snapshot:PortfolioSnapshot){
  try{
    if(!validPortfolioSnapshot(snapshot))return false;
    const raw=JSON.stringify({version:1,snapshot});
    if(raw.length>MAX_CHARS)return false;
    window.localStorage.setItem(KEY,raw);
    return true;
  }catch{return false;}
}
export function markPortfolioSnapshotStale(){
  // Restores are always stale; retain the previous successful calculation.
  // In-memory invalidation is handled by the calling review module.
}
export function readDailyPortfolioRefresh(){
  try{return window.localStorage.getItem(AUTO)==="on";}catch{return false;}
}
export function setDailyPortfolioRefresh(enabled:boolean){
  try{window.localStorage.setItem(AUTO,enabled?"on":"off");return true;}catch{return false;}
}
export function readDailyServerArchive(){
  try{return window.localStorage.getItem(AUTO_ARCHIVE)==="on";}catch{return false;}
}
export function setDailyServerArchive(enabled:boolean){
  try{window.localStorage.setItem(AUTO_ARCHIVE,enabled?"on":"off");return true;}catch{return false;}
}
export function claimDailyPortfolioRefresh(day:string){
  // Single browser storage, not a cross-process lock. Never automatically retry
  // the same confirmed date, including a failure or page reload.
  try{
    if(!readDailyPortfolioRefresh()||normalizeConfirmedDate(day)!==day)return false;
    const previous=window.localStorage.getItem(ATTEMPT);
    if(previous&&validDate(previous)&&previous>=day)return false;
    window.localStorage.setItem(ATTEMPT,day);
    return true;
  }catch{return false;}
}
