import {performanceSeed} from "../services/seedPlan";
import { useEffect, useState } from "react";
import {strategyLabel,strategySearch} from "../services/strategyLabels";
import { readPortfolioSnapshot, writePortfolioSnapshot, markPortfolioSnapshotStale, type PortfolioSnapshot } from "../services/portfolioSnapshot";
import PaperPortfolioHistory from "./PaperPortfolioHistory";
import { listSavedCaptureJournal, type SavedCaptureJournalItem } from "../services/api";
import CaptureObservationJournal from "./CaptureObservationJournal";
import SavedLossReview from "./SavedLossReview";
import SavedStrategyComparison from "./SavedStrategyComparison";
import RegisteredResearchWorkspace from "./RegisteredResearchWorkspace";
import {type RecommendationReviewMode} from "../services/uiSession";
import "./captureObservationJournal.css";
import "./recommendationPerformanceReview.css";

type Row = {
  sample_index: number; name: string; ticker: string; market: string; strategy: string;
  action: string; rank: number | null; status: string; reason?: string; shares?: number;
  principal_won?: number; entry_price?: number; entry_date?: string; exit_date?: string;
  exit_price?: number; exit_reason?: string; holding_days?: number; net_pnl_won?: number;
  net_return_pct?: number; stop_price?: number; target1_price?: number; target2_price?: number;
  evaluated_through?: string; release_timing?: string;
};
type Summary = {
  candidate_count: number; entry_candidate_count: number; non_entry_count: number;
  closed_count: number; open_count: number; unexecuted_count: number; unverified_count: number;
  realized_net_pnl_won: number | null; realized_net_return_pct: number | null;
  closed_principal_won: number | null; open_mark_net_pnl_won: number | null;
  closed_win_rate_pct: number | null; wins: number; losses: number; flat: number;
  after_assumed_entry_count: number; unverified_release_count: number;
};
type Review = {
  status: string; capture?: SavedCaptureJournalItem; rows: Row[];
  assumptions?: { purchase_budget_won: number; max_holding_days: number; round_trip_cost_pct: number; as_of_upper_bound: string };
  summary?: Summary; by_strategy?: (Summary & {strategy: string})[];
};
type SeriesRow = Row & {capture_id: string; capture_date: string; capture_scope: string; timing_eligible: boolean};
type Series = {
  contract: string; status: string; read_only: boolean; portfolio_simulated: boolean;
  rows: SeriesRow[]; captures: Array<{id: string; actual_data_date: string; status: string}>;
  assumptions: NonNullable<Review["assumptions"]> & {reference_date: string; window_days: number};
  coverage: {capture_total: number; page_offset: number; page_limit: number; page_capture_count: number;
    ready_capture_count: number; failed_capture_count: number; invalid_capture_date_count: number; next_offset: number | null};
};

function seriesSummary(rows: SeriesRow[]) {
  const entries = rows.filter(r => r.action === "ENTRY_CANDIDATE");
  const executed = entries.filter(r => (r.status === "CLOSED" || r.status === "CENSORED")
    && r.timing_eligible && typeof r.net_pnl_won === "number" && Number.isFinite(r.net_pnl_won));
  const closed = executed.filter(r => r.status === "CLOSED");
  const open = executed.filter(r => r.status === "CENSORED");
  const sum = (rs: SeriesRow[]) => rs.length ? rs.reduce((n,r)=>n+(r.net_pnl_won ?? 0),0) : null;
  const wins = closed.filter(r=>(r.net_pnl_won ?? 0)>0).length;
  const counts = new Map<string,number>();
  entries.forEach(r => {const key=r.market+":"+r.ticker; counts.set(key,(counts.get(key)??0)+1);});
  return {entries:entries.length, closed:closed.length, open:open.length,
    realized:sum(closed), marked:sum(open), wins, losses:closed.filter(r=>(r.net_pnl_won ?? 0)<0).length,
    winRate:closed.length ? wins/closed.length*100 : null,
    excluded:entries.filter(r=>(r.status==="CLOSED"||r.status==="CENSORED")&&!r.timing_eligible).length,
    unverified:entries.filter(r=>r.status!=="CLOSED"&&r.status!=="CENSORED"&&r.status!=="NOT_EXECUTED").length,
    unexecuted:entries.filter(r=>r.status==="NOT_EXECUTED").length,
    repeated:[...counts.values()].reduce((n,v)=>n+Math.max(0,v-1),0)};
}

const money = (n?: number | null, signed = false) => n == null ? "—" : (signed && n > 0 ? "+" : "") + n.toLocaleString("ko-KR", {maximumFractionDigits: 0}) + "원";
const pct = (n?: number | null) => n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const tone = (n?: number | null) => n == null || n === 0 ? "" : n > 0 ? "paper-positive" : "paper-negative";
const labels: Record<string,string> = {
  ENTRY_CANDIDATE:"진입 후보", WAIT:"관망", NO_TRADE:"매매 제외",
  CLOSED:"청산 완료", CENSORED:"보유 중 · 평가", NOT_EXECUTED:"미진입", NOT_EVALUATED:"검증 보류",
  RISK_PLAN_BLOCKED:"위험 기준 차단", FAILED:"검증 실패", TARGET_1:"1차 목표 청산",
  TARGET_1_GAP:"1차 목표 갭 청산", TARGET_2:"2차 목표 청산", STOP:"손절",
  STOP_GAP:"갭 손절", STOP_SAME_DAY_PRIORITY:"동일봉 손절 우선", TIME_EXIT:"기간 종료",
  MARKET_DATA_CUTOFF:"관찰 종료 전 자료 부족", SCANNER_NOT_ENTRY_CANDIDATE:"당시 매수 대상 아님",
  FROZEN_EXIT_POLICY_UNAVAILABLE:"당시 청산 정책 확인 불가", INTEGRITY_NOT_VERIFIED:"원본 근거 미검증",
  SAVED_STRATEGY_PLAN_PARITY_UNVERIFIED:"당시 전략 계획 재현 불가", SIGNAL_PARITY_MISMATCH:"당시 신호 재현 불가",
  AWAITING_CONFIRMED_DATA:"확정 시세 대기", INCOMPLETE_OHLC:"종목 일봉 누락",
  MARKET_OR_EXECUTION_EVIDENCE_UNAVAILABLE:"시장·체결 근거 부족",
  BUDGET_BELOW_ONE_SHARE:"1주 매수원금 부족", RETURN_OR_COST_UNVERIFIED:"수익률·비용 근거 부족",
  PRODUCTION_EXECUTION_UNAVAILABLE:"진입·위험 조건 불충족",
};
const label = (s?: string) => s ? labels[s] || s.replace(/_/g, " ") : "—";

function RecommendationSeriesReview() {
  const [windowDays,setWindowDays]=useState(30);
  const [budget,setBudget]=useState(()=>String(performanceSeed()?.purchase_budget_won??1000000));
  const [days,setDays]=useState(20);
  const [cost,setCost]=useState(()=>String(performanceSeed()?.round_trip_cost_pct??.3));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [pages,setPages]=useState<Series[]>([]);
  const [filter,setFilter]=useState("ENTRY");
  const [search,setSearch]=useState("");
  const [page,setPage]=useState(0);
  const amount=Number(budget), fee=Number(cost);
  const valid=budget.trim()!==""&&cost.trim()!==""&&Number.isInteger(amount)&&amount>=1&&amount<=100000000&&Number.isFinite(fee)&&fee>=0&&fee<=5;
  const first=pages[0], last=pages[pages.length-1];
  const dirty=!!first&&(first.assumptions.window_days!==windowDays||first.assumptions.purchase_budget_won!==amount||first.assumptions.max_holding_days!==days||first.assumptions.round_trip_cost_pct!==fee);
  const rows=pages.flatMap(p=>p.rows);
  const captures=pages.flatMap(p=>p.captures);
  const stats=seriesSummary(rows);
  const failed=captures.filter(c=>c.status!=="READY");
  const complete=!!first&&last?.coverage.next_offset===null&&captures.length===first.coverage.capture_total&&!failed.length&&first.coverage.invalid_capture_date_count===0;
  const needle=search.trim().toLowerCase();
  const visible=rows.filter(r=>(!needle||[r.name,r.ticker,strategySearch(r.strategy),r.capture_date].some(v=>String(v??"").toLowerCase().includes(needle)))
    &&(filter==="ALL"||filter==="ENTRY"&&r.action==="ENTRY_CANDIDATE"||filter==="LOSS"&&r.status==="CLOSED"&&r.timing_eligible&&(r.net_pnl_won??0)<0||filter==="OPEN"&&r.status==="CENSORED"||filter==="PENDING"&&r.action==="ENTRY_CANDIDATE"&&r.status!=="CLOSED"&&r.status!=="CENSORED"));
  const pageSize=20;
  const pageCount=Math.max(1,Math.ceil(visible.length/pageSize));
  const currentPage=Math.min(page,pageCount-1);
  async function run(more=false){
    if(!valid||busy||(more&&(!last||dirty||last.coverage.next_offset===null)))return;
    const offset=more?last.coverage.next_offset??0:0;
    setBusy(true);setError("");if(!more){setPages([]);setPage(0);}
    try{
      const params=new URLSearchParams({purchase_budget_won:String(amount),holding_days:String(days),round_trip_cost_pct:String(fee),window_days:String(windowDays),offset:String(offset),limit:"10"});
      if(more&&first)params.set("reference_date",first.assumptions.reference_date);
      const response=await fetch("/api/simulation/prospective/paper-review-series?"+params,{cache:"no-store"});
      if(!response.ok)throw Error("추천 지속 추적 조회 실패");
      const next:Series=await response.json();
      if(next.status!=="READY"||next.contract!=="STOCKSCOPE_CAPTURE_PAPER_SERIES_V1"||next.read_only!==true||next.portfolio_simulated!==false||!Array.isArray(next.rows)||!Array.isArray(next.captures)||!next.coverage||!next.assumptions)throw Error("추천 추적 보류: "+next.status);
      const ids=new Set(next.captures.map(c=>c.id));
      if(ids.size!==next.captures.length||next.coverage.page_offset!==offset||next.coverage.page_capture_count!==ids.size
        ||next.rows.some(r=>!ids.has(r.capture_id))||new Set(next.rows.map(r=>r.capture_id+":"+r.sample_index)).size!==next.rows.length
        ||next.assumptions.purchase_budget_won!==amount||next.assumptions.max_holding_days!==days||next.assumptions.round_trip_cost_pct!==fee||next.assumptions.window_days!==windowDays
        ||(more&&first&&(next.coverage.capture_total!==first.coverage.capture_total||next.assumptions.reference_date!==first.assumptions.reference_date||next.assumptions.as_of_upper_bound!==first.assumptions.as_of_upper_bound||next.captures.some(c=>captures.some(x=>x.id===c.id)))))throw Error("저장 추천 목록 또는 기준일이 변경되었습니다. 처음부터 다시 계산하세요.");
      setPages(old=>more?[...old,next]:[next]);
    }catch(e){setError(e instanceof Error?e.message:"추천 지속 추적 조회 실패");}
    finally{setBusy(false);}
  }
  return <section className="scanner-capture-journal paper-review" aria-label="추천 지속 추적">
    <header className="scanner-capture-journal-head"><div><strong>추천별 가상 성과</strong><p>추천마다 별도 원금을 적용합니다. 최근 목록에서 빠진 종목도 포함합니다.</p></div></header>
    <div className="paper-controls">
      <label>조회 기간<select value={windowDays} disabled={busy} onChange={e=>setWindowDays(Number(e.target.value))}>{[[7,"1주"],[30,"1개월"],[90,"3개월"],[180,"6개월"],[365,"1년"],[0,"전체"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      <label>종목당 가상 원금<input type="number" min="1" max="100000000" value={budget} disabled={busy} onChange={e=>setBudget(e.target.value)}/></label>
      <label>보유기간<select value={days} disabled={busy} onChange={e=>setDays(Number(e.target.value))}>{[5,10,20].map(n=><option key={n} value={n}>{n}거래일</option>)}</select></label>
      <label>왕복 비용 (%)<input type="number" min="0" max="5" step=".05" value={cost} disabled={busy} onChange={e=>setCost(e.target.value)}/></label>
      <button className="paper-run" disabled={!valid||busy} onClick={()=>void run()}>{busy?"계산 중…":"추천별 성과 계산"}</button>
      {last&&last.coverage.next_offset!==null&&<button type="button" disabled={busy||dirty||!!error} onClick={()=>void run(true)}>이전 10회차 추가 계산</button>}
    </div>
    <p className="scanner-capture-journal-note">다음 거래일 시가 전에 생성된 추천만 합산합니다. 가상 계산이며 자본 공유와 중복 매수 제한은 적용하지 않습니다.</p>
    {busy&&<p role="status">저장 추천과 확정 시세를 대조하는 중입니다. 기존 시세를 읽기만 하며 새 수집을 실행하지 않습니다.</p>}
    {error&&<p role="alert" className="scanner-capture-journal-error">{error}</p>}
    {first&&<>
      {dirty&&<p className="scanner-capture-journal-warning">이전 계산 조건의 결과입니다. 현재 조건으로 다시 계산하세요.</p>}
      <p className="scanner-capture-journal-meta">추천 기준일 조회 범위: {first.assumptions.window_days||"전체"}{first.assumptions.window_days?"일":""} · 기준 {first.assumptions.reference_date} · 평가 상한 {first.assumptions.as_of_upper_bound} · {money(first.assumptions.purchase_budget_won)} / 신호 · 비용 {first.assumptions.round_trip_cost_pct}%</p>
      <p role="status"><strong>{captures.length}/{first.coverage.capture_total}회차 조회</strong> · {captures.length-failed.length}회차 계산 · {failed.length}회차 보류{complete?" · 조회 범위 전체 처리":" · 아래는 현재 확인한 회차의 부분 집계"}{first.coverage.invalid_capture_date_count>0?" · 기준일 확인 불가 "+first.coverage.invalid_capture_date_count+"회차":""}</p>
      <div className="paper-kpis">
        <div><small>청산 순손익 · {stats.closed}건</small><strong className={tone(stats.realized)}>{money(stats.realized,true)}</strong><small>생성시각 확인된 독립 신호</small></div>
        <div><small>보유 중 평가손익 · {stats.open}건</small><strong className={tone(stats.marked)}>{money(stats.marked,true)}</strong><small>비용 가정 반영 · 실현 아님</small></div>
        <div><small>청산 승률</small><strong>{pct(stats.winRate)}</strong><small>이익 {stats.wins} · 손실 {stats.losses}</small></div>
        <div><small>진입 후보 {stats.entries}건</small><strong>{stats.unverified}건 보류</strong><small>미진입 {stats.unexecuted} · 사후 생성/시점 미확인 {stats.excluded} · 반복 신호 {stats.repeated}</small></div>
      </div>
      {failed.length>0&&<details><summary>계산 보류 회차 {failed.length}건</summary>{failed.map(c=><p key={c.id}>{c.actual_data_date} · {label(c.status)}</p>)}</details>}
      <div className="paper-list-head"><strong>추천별 가상 매매 기록</strong><label>상태 <select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>{[["ENTRY","진입 후보"],["LOSS","손실 청산"],["OPEN","보유 중"],["PENDING","미진입/보류"],["ALL","전체"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label><label>검색 <input value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}} placeholder="종목명, 코드, 전략, 추천일"/></label></div>
      <div className="scanner-capture-journal-table-wrap" role="region" aria-label="여러 추천일 가상 매매 기록" tabIndex={0}>
        <table className="paper-table"><thead><tr><th>추천일 / 종목</th><th>당시 전략 / 가상 매수</th><th>추적 상태 / 청산</th><th>순손익</th><th>손절 / 목표</th></tr></thead>
        <tbody>{visible.slice(currentPage*pageSize,(currentPage+1)*pageSize).map(r=><tr key={r.capture_id+":"+r.sample_index}>
          <th>{r.name||r.ticker}<small>{r.capture_date} · {r.market} {r.ticker}</small><small>{label(r.action)}</small></th>
          <td><span title={r.strategy}>{strategyLabel(r.strategy)}</span>{r.shares!=null&&r.shares>0&&<small>{r.entry_date} · {r.shares}주 × {money(r.entry_price)} · 원금 {money(r.principal_won)}</small>}</td>
          <td>{label(r.status)}<small>{label(r.exit_reason||r.reason)}</small>{r.exit_date&&<small>{r.exit_date} · {money(r.exit_price)}</small>}{r.status==="CENSORED"&&<small>관측 {r.evaluated_through||"미확인"}</small>}</td>
          <td className={r.timing_eligible?tone(r.net_pnl_won):""}>{money(r.net_pnl_won,true)}<small>{pct(r.net_return_pct)}</small>{(r.status==="CLOSED"||r.status==="CENSORED")&&!r.timing_eligible&&<small>시점 미확인/사후 재생 · 합계 제외</small>}</td>
          <td><small>손절 {money(r.stop_price)}</small><small>목표 1 {money(r.target1_price)}</small><small>목표 2 {money(r.target2_price)}</small></td>
        </tr>)}</tbody></table>{!visible.length&&<p>해당 조건의 확인된 추천 기록이 없습니다.</p>}
      </div>
      <div className="paper-pagination" role="group" aria-label="추천 결과 페이지">
        <span>총 {visible.length}건 · {currentPage+1}/{pageCount}페이지</span>
        <button type="button" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>이전</button>
        <button type="button" disabled={currentPage+1>=pageCount} onClick={()=>setPage(currentPage+1)}>다음</button>
      </div>
      <details className="paper-secondary"><summary>전략별 추적 성과</summary>
      <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>전략</th><th>진입 후보</th><th>청산 / 보유 중</th><th>청산 순손익</th><th>승률</th></tr></thead><tbody>{[...new Set(rows.map(r=>r.strategy||"UNKNOWN"))].sort().map(strategy=>{const s=seriesSummary(rows.filter(r=>(r.strategy||"UNKNOWN")===strategy));return <tr key={strategy}><th title={strategy}>{strategyLabel(strategy)}</th><td>{s.entries}</td><td>{s.closed} / {s.open}</td><td className={tone(s.realized)}>{money(s.realized,true)}</td><td>{pct(s.winRate)}</td></tr>;})}</tbody></table></div>
      </details>
      <p className="scanner-capture-journal-note">저장된 캡처를 읽어 계산한 결과입니다. 자료가 없거나 청산 조건이 확인되지 않은 거래는 0원 손익으로 처리하지 않습니다. 생성 시각 확인은 독립적인 실제 게시·체결 가능성 검증을 대체하지 않습니다.</p>
    </>}
  </section>;
}

type PortfolioTrade = {
  capture_id:string; sample_index:number; market:string; ticker:string; name?:string;
  signal_date:string; entry_date?:string; exit_date?:string; state:string; reason?:string;
  shares?:number; entry_price?:number; principal_won?:number; cost_won?:number; net_pnl_won?:number;
  settlement_date?:string|null;
};
type EquityPoint = {date:string;equity_won:number;return_pct:number;drawdown_pct:number;available_cash_won:number;unsettled_won:number;open_mark_won:number;open_count:number;realized_net_pnl_won:number;kospi_return_pct:number;kosdaq_return_pct:number};
export type PortfolioReport = {
  contract:string; status:string; reason?:string; detail?:string; read_only:boolean;
  assumptions?:{initial_capital_won:number;position_limit:number;holding_days:number;round_trip_cost_pct:number;window_days:number;reference_date:string;cutoff:string;slot_budget_won:number;fixed_start?:string;span_days?:number;account_basis?:string};
  coverage?:{capture_count:number;candidate_count:number;session_count:number};
  summary?:{available_cash_won:number;unsettled_won:number;open_mark_won:number;final_equity_won:number;net_pnl_won:number;net_return_pct:number;realized_net_pnl_won:number;open_net_pnl_won:number;cost_won:number;open_count:number;closed_count:number;wins:number;losses:number;flat?:number;closed_win_rate_pct?:number|null;average_win_won?:number|null;average_loss_won?:number|null;profit_factor?:number|null;profit_factor_status?:string};
  states?:Record<string,number>; trades?:PortfolioTrade[];
  daily_equity_curve_available?:boolean;max_drawdown_pct?:number|null;equity_curve?:EquityPoint[];
  benchmarks?:Record<string,{return_pct:number;excess_return_pp:number}>;
};
export type PortfolioInputs = {initial_capital_won:number;position_limit:number;window_days:number;holding_days:number;round_trip_cost_pct:number;reference_date?:string;fixed_start?:string};
export const defaultPortfolioInputs:PortfolioInputs = {initial_capital_won:10000000,position_limit:5,window_days:30,holding_days:20,round_trip_cost_pct:.3};
let lastPortfolio: PortfolioSnapshot | null | undefined;
let lastPortfolioAttempt=0;
export function readLastPortfolio(){
  if(lastPortfolio===undefined)lastPortfolio=readPortfolioSnapshot();
  return lastPortfolio;
}
export function invalidateLastPortfolio(){
  lastPortfolioAttempt++;
  markPortfolioSnapshotStale();
  const previous=readLastPortfolio();
  lastPortfolio=previous?{...previous,stale:true}:null;
}
export async function calculateSavedPortfolio(inputs:PortfolioInputs,signal?:AbortSignal,saveToServer=false,expectedCutoff?:string):Promise<PortfolioReport>{
  const attempt=++lastPortfolioAttempt;
  const q=new URLSearchParams(Object.entries(inputs).filter(([,v])=>v!=null&&v!=="").map(([k,v])=>[k,String(v)]));
  const response=saveToServer
    ?await fetch("/api/simulation/prospective/paper-portfolio-history",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...inputs,...(expectedCutoff?{expected_cutoff:expectedCutoff}:{})}),cache:"no-store",signal})
    :await fetch("/api/simulation/prospective/paper-portfolio?"+q,{cache:"no-store",signal});
  if(!response.ok)throw Error("가상 포트폴리오 조회 실패");
  const payload=await response.json();
  if(saveToServer&&(payload.contract!=="STOCKSCOPE_PAPER_HISTORY_WRITE_V1"||payload.production_change_allowed!==false||payload.source_db_writes!==0))throw Error("서버 저장 응답 확인 실패");
  const next:PortfolioReport=saveToServer?payload.report:payload;
  const archive=saveToServer?payload.archive:undefined;
  if(next.contract!=="STOCKSCOPE_SAVED_PORTFOLIO_V1"||next.read_only!==true)throw Error("가상 원장 응답 확인 실패");
  if(next.status==="READY"&&(!next.summary||!next.assumptions||!Array.isArray(next.trades)
    ||next.assumptions.initial_capital_won!==inputs.initial_capital_won||next.assumptions.position_limit!==inputs.position_limit
    ||next.assumptions.window_days!==inputs.window_days||next.assumptions.holding_days!==inputs.holding_days||next.assumptions.fixed_start!==inputs.fixed_start
    ||next.assumptions.round_trip_cost_pct!==inputs.round_trip_cost_pct||(inputs.reference_date&&next.assumptions.reference_date!==inputs.reference_date)
    ||![next.summary.final_equity_won,next.summary.net_pnl_won,next.summary.net_return_pct,next.summary.realized_net_pnl_won,next.summary.open_net_pnl_won].every(Number.isFinite)))throw Error("계산 조건 또는 성과 근거 불일치");
  if(attempt===lastPortfolioAttempt&&!signal?.aborted){
    const snapshot:PortfolioSnapshot={report:next,inputs:{...inputs},computedAt:new Date().toISOString(),stale:false,persisted:false,
      ...(saveToServer?{serverArchive:{status:typeof archive?.status==="string"?archive.status:"UNAVAILABLE",id:typeof archive?.id==="string"?archive.id:undefined,reason:typeof archive?.reason==="string"?archive.reason:undefined}}:{})};
    if(next.status==="READY")snapshot.persisted=writePortfolioSnapshot(snapshot);
    else markPortfolioSnapshotStale();
    lastPortfolio=snapshot;
  }
  return next;
}
const portfolioLabels:Record<string,string> = {
  CLOSED:"청산", OPEN:"보유 중", ALREADY_HELD:"중복 보유 차단", POSITION_LIMIT:"보유 한도",
  INSUFFICIENT_AVAILABLE_CASH:"현금 부족", NO_ENTRY:"미진입", AFTER_ASSUMED_ENTRY:"사후 생성 제외",
  PENDING_NEXT_SESSION:"다음 확정 거래일 대기", NON_ENTRY:"당시 매수 대상 아님",
  CAPTURE_LIMIT:"추천 회차 한도 초과", CANDIDATE_LIMIT:"추천 후보 한도 초과", CALENDAR_UNRESOLVED:"확정 거래일 자료 부족",
  CAPTURE_UNAVAILABLE:"저장 추천 조회 불가", SIGNAL_EVIDENCE_UNAVAILABLE:"진입·청산 근거 부족",
  SOURCE_CHANGED:"계산 중 저장 자료 변경", NO_CAPTURES:"저장 추천 없음",
  MARK_UNAVAILABLE:"보유 평가 기준일 불일치", SOURCE_UNAVAILABLE:"저장 자료 확인 불가",
  INVALID_FIXED_START:"고정 시작일 또는 365일 범위 확인 필요", INVALID_QUERY:"입력 범위 확인 필요", INVALID_SIGNAL:"신호일 또는 가격 근거 불일치",
  EMPTY_CALENDAR:"확정 거래일 없음", DAILY_MARK_UNAVAILABLE:"보유 일별 종가 확인 불가",
  ACCOUNT_HISTORY_CHANGED:"이전 확정 거래 또는 일별 자산 변경 · 누적 저장 보류",
  ACCOUNT_DATE_REGRESSION:"마지막 확정 평가일보다 이전 날짜 · 누적 저장 보류",
  CONFIRMED_DATE_CHANGED:"요청 확정일과 평가일 불일치", EVALUATION_INCOMPLETE:"평가 미완료", ARCHIVE_LIMIT:"서버 저장 한도 초과", ARCHIVE_UNAVAILABLE:"서버 이력 저장소 확인 불가",
};
export const portfolioLabel=(v?:string)=>v?(portfolioLabels[v]||label(v)):"—";
function PortfolioDailyPerformance({report}:{report:PortfolioReport}){
  const points=report.equity_curve??[],s=report.summary;
  const [metric,setMetric]=useState<"return"|"equity"|"drawdown">("return");
  const [showTable,setShowTable]=useState(false);
  const [selected,setSelected]=useState<number|null>(null);
  if(!s)return null;
  const valid=report.daily_equity_curve_available===true&&points.length>0&&points.length===report.coverage?.session_count&&
    points.every((p,i)=>[p.equity_won,p.return_pct,p.drawdown_pct,p.kospi_return_pct,p.kosdaq_return_pct,p.available_cash_won,p.unsettled_won,p.open_mark_won,p.realized_net_pnl_won].every(Number.isFinite)&&(!i||p.date>points[i-1].date))&&
    Math.abs(points[points.length-1].equity_won-s.final_equity_won)<.01;
  const curves=metric==="return"?[
    {name:"가상 포트폴리오",color:"#478cbd",values:points.map(p=>p.return_pct),dash:""},
    {name:"KOSPI",color:"#c58343",values:points.map(p=>p.kospi_return_pct),dash:"6 4"},
    {name:"KOSDAQ",color:"#55a795",values:points.map(p=>p.kosdaq_return_pct),dash:"2 4"},
  ]:[{name:metric==="equity"?"가상 자산":"고점 대비 낙폭",color:"#478cbd",values:points.map(p=>metric==="equity"?p.equity_won:-p.drawdown_pct),dash:""}];
  const all=curves.flatMap(c=>c.values),baseline=metric==="equity"?(report.assumptions?.initial_capital_won??s.final_equity_won):0;
  const low=Math.min(baseline,...all),high=Math.max(baseline,...all);
  const pad=Math.max((high-low)*.08,metric==="equity"?Math.max(1,baseline*.002):.2);
  const min=low-pad,max=high+pad,x=(i:number)=>88+i*604/Math.max(1,points.length-1),y=(v:number)=>18+(max-v)*174/(max-min);
  const fmt=(v:number)=>metric==="equity"?money(v):pct(v);
  const active=points[selected??points.length-1];
  return <section className="paper-daily-performance" aria-label="일별 가상 성과">
    <h3>누적 성과 및 위험 지표</h3>
    <div className="paper-kpis">
      <div><small>최대 낙폭 (MDD)</small><strong>{valid&&report.max_drawdown_pct!=null?pct(-report.max_drawdown_pct):"—"}</strong><small>초기 자산 포함 · 종가 기준</small></div>
      <div><small>손익계수 (PF)</small><strong>{s.profit_factor==null?"—":s.profit_factor.toFixed(2)}</strong><small>{s.profit_factor_status==="NO_LOSS_DENOMINATOR"?"손실 분모 없음":s.profit_factor_status==="NO_CLOSED_TRADES"?"청산 거래 없음":"청산 이익 합계 ÷ 손실 절댓값 합계"}</small></div>
      <div><small>청산 승률</small><strong>{s.closed_win_rate_pct==null?"—":s.closed_win_rate_pct.toFixed(1)+"%"}</strong><small>이익 {s.wins} · 손실 {s.losses} · 보합 {s.flat??0}</small></div>
      <div><small>평균 이익 / 평균 손실</small><strong>{money(s.average_win_won,true)} / {money(s.average_loss_won,true)}</strong><small>비용 차감 청산 거래</small></div>
    </div>
    {!valid?<p role="status">연속된 일별 평가 자료를 확인할 수 없어 자산곡선과 낙폭을 표시하지 않습니다.</p>:<>
      <div className="paper-list-head"><strong>일별 누적 자산 변화</strong><div className="paper-segments" role="group" aria-label="성과 그래프 지표">{([["return","수익률 비교"],["equity","자산"],["drawdown","낙폭"]] as const).map(([key,n])=><button type="button" key={key} aria-pressed={metric===key} onClick={()=>setMetric(key)}>{n}</button>)}</div></div>
      <div className="paper-equity-chart"><svg viewBox="0 0 712 224" role="img" aria-label={metric==="return"?"가상 포트폴리오와 KOSPI·KOSDAQ 누적 수익률":metric==="equity"?"일별 가상 자산":"일별 고점 대비 낙폭"}>
        {[0,.25,.5,.75,1].map(f=>{const v=min+(max-min)*f;return <g key={f}><line x1={88} x2={692} y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".12"/><text x={82} y={y(v)+3} textAnchor="end" fill="currentColor" fontSize="9">{fmt(v)}</text></g>;})}
        {curves.map(curve=><g key={curve.name}><polyline fill="none" stroke={curve.color} strokeWidth="2.2" strokeDasharray={curve.dash} points={curve.values.map((v,i)=>x(i)+","+y(v)).join(" ")}/>{curve.values.length===1&&<circle cx={x(0)} cy={y(curve.values[0])} r="3" fill={curve.color}/>}</g>)}
        <text x={88} y={214} fontSize="10" fill="currentColor">{points[0].date}</text><text x={692} y={214} textAnchor="end" fontSize="10" fill="currentColor">{points[points.length-1].date}</text>
        {active&&<line x1={x(selected??points.length-1)} x2={x(selected??points.length-1)} y1={18} y2={192} stroke="currentColor" opacity=".3" strokeDasharray="3 3"/>}
      </svg>
      <div className="paper-chart-legend">{curves.map(curve=><span key={curve.name}><i style={{background:curve.color}}/>{curve.name}</span>)}</div>
      <label className="paper-chart-date">평가일 선택 <input aria-label="일별 평가일 선택" type="range" min={0} max={points.length-1} value={selected??points.length-1} onChange={e=>setSelected(Number(e.target.value))}/><strong>{active?.date}</strong></label>
      {active&&<p>{money(active.equity_won)} · 누적 {pct(active.return_pct)} · 낙폭 {pct(-active.drawdown_pct)} · 보유 {active.open_count}개</p>}</div>
      <div className="paper-kpis">{Object.entries(report.benchmarks??{}).map(([market,b])=><div key={market}><small>{market} 지수 수익률</small><strong className={tone(b.return_pct)}>{pct(b.return_pct)}</strong><small>가상 포트폴리오 차이 {b.excess_return_pp>0?"+":""}{b.excess_return_pp.toFixed(2)}%p</small></div>)}</div>
      <button className="paper-run" type="button" aria-expanded={showTable} onClick={()=>setShowTable(v=>!v)}>{showTable?"일별 자산 원장 접기":"일별 자산 원장 보기"}</button>
      {showTable&&<div className="scanner-capture-journal-table-wrap" role="region" aria-label="일별 자산 원장" tabIndex={0}><table className="paper-table"><thead><tr><th>확정일</th><th>가용 현금</th><th>결제 대기</th><th>보유 평가액</th><th>총 자산</th><th>누적 수익률</th><th>낙폭</th></tr></thead><tbody>{points.map(p=><tr key={p.date}><th>{p.date}</th><td>{money(p.available_cash_won)}</td><td>{money(p.unsettled_won)}</td><td>{money(p.open_mark_won)}</td><td>{money(p.equity_won)}</td><td className={tone(p.return_pct)}>{pct(p.return_pct)}</td><td>{pct(-p.drawdown_pct)}</td></tr>)}</tbody></table></div>}
      <p className="scanner-capture-journal-note">시장 비교는 동일한 첫·마지막 확정 거래일의 가격 지수이며 배당·비용을 포함하지 않습니다. 일별 낙폭은 장중 손실이 아닌 종가 평가이고, 기업행위 및 실제 체결 검증은 별도입니다.</p>
    </>}
  </section>;
}

function SavedPortfolioReview(){
  const [seed]=useState(performanceSeed);
  const [initial]=useState(()=>readLastPortfolio());
  const defaults=initial?.inputs.fixed_start || initial?.inputs.reference_date ? initial.inputs : seed??initial?.inputs;
  const [capital,setCapital]=useState(String(defaults?.initial_capital_won??10000000));
  const [slots,setSlots]=useState(defaults?.position_limit??5);
  const [windowDays,setWindowDays]=useState(initial?.inputs.window_days??30);
  const [days,setDays]=useState(initial?.inputs.holding_days??20);
  const [cost,setCost]=useState(String(defaults?.round_trip_cost_pct??.3));
  const [reference,setReference]=useState(initial?.inputs.reference_date??"");
  const [fixed,setFixed]=useState(Boolean(initial?.inputs.fixed_start));
  const [fixedStart,setFixedStart]=useState(initial?.inputs.fixed_start??"");
  const [busy,setBusy]=useState(false);
  const [report,setReport]=useState<PortfolioReport|null>(initial?.report??null);
  const [snapshot,setSnapshot]=useState<PortfolioSnapshot|null>(initial);
  const [error,setError]=useState("");
  const [filter,setFilter]=useState("ALL");
  const [shown,setShown]=useState(100);
  const amount=Number(capital),fee=Number(cost);
  const valid=capital.trim()!==""&&cost.trim()!==""&&Number.isInteger(amount)&&amount>=1&&amount<=100000000&&Number.isFinite(fee)&&fee>=0&&fee<=5&&(!fixed||!!fixedStart);
  async function run(saveToServer=false){
    if(busy||!valid)return;
    setBusy(true);setError("");setReport(null);
    try{
      const next=await calculateSavedPortfolio({initial_capital_won:amount,position_limit:slots,window_days:windowDays,holding_days:days,round_trip_cost_pct:fee,...(reference?{reference_date:reference}:{}),...(fixed?{fixed_start:fixedStart}:{})},undefined,saveToServer);
      setReport(next);setSnapshot(readLastPortfolio());setShown(100);
    }catch(e){setError(e instanceof Error?e.message:"가상 포트폴리오 계산 실패");}
    finally{setBusy(false);}
  }
  const a=report?.assumptions,s=report?.summary;
  const dirty=!!a&&(a.initial_capital_won!==amount||a.position_limit!==slots||a.window_days!==windowDays||a.holding_days!==days||a.round_trip_cost_pct!==fee||(reference!==""&&reference!==a.reference_date)||a.fixed_start!==(fixed?fixedStart:undefined));
  const rows=(report?.trades||[]).filter(r=>filter==="ALL"||filter==="OPEN"&&r.state==="OPEN"||filter==="CLOSED"&&r.state==="CLOSED"||filter==="SKIPPED"&&!["OPEN","CLOSED"].includes(r.state));
  return <section className="scanner-capture-journal paper-review" aria-label="공유자본 가상 포트폴리오">
    {seed && <p className="scanner-capture-journal-note">탐색 설정 · 현금 유보 후 {money(seed.initial_capital_won)} / {seed.position_limit}종목 · 저장 추천 전체를 재계산합니다. 오늘의 배분표와 종목이 다를 수 있어요.</p>}
    <header className="scanner-capture-journal-head"><div><strong>공유자본 가상 포트폴리오</strong><p>한 계좌에서 추천 순서대로 매수·청산·재투자한 가상 결과입니다.</p></div></header>
    <div className="paper-controls">
      <label>시작 투자금<input type="number" min="1" max="100000000" value={capital} disabled={busy} onChange={e=>setCapital(e.target.value)}/></label>
      <label>최대 보유 종목<select value={slots} disabled={busy} onChange={e=>setSlots(Number(e.target.value))}>{[1,2,3,5,10,20].map(n=><option key={n} value={n}>{n}개</option>)}</select></label>
      <label>계좌 평가 방식<select value={fixed?"FIXED":"ROLLING"} disabled={busy} onChange={e=>{setFixed(e.target.value==="FIXED");setReport(null);}}><option value="ROLLING">기간별 재생</option><option value="FIXED">시작일 고정 누적</option></select></label>
      {fixed?<label>계좌 시작일<input type="date" value={fixedStart} disabled={busy} onChange={e=>{setFixedStart(e.target.value);setReport(null);}}/></label>:<label>추천 기간<select value={windowDays} disabled={busy} onChange={e=>setWindowDays(Number(e.target.value))}>{[[7,"1주"],[30,"1개월"],[90,"3개월"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>}
      <label>기준일 (비우면 오늘)<input type="date" value={reference} disabled={busy} onChange={e=>{setReference(e.target.value);setReport(null);}}/></label>
      <label>보유기간<select value={days} disabled={busy} onChange={e=>setDays(Number(e.target.value))}>{[5,10,20].map(n=><option key={n} value={n}>{n}거래일</option>)}</select></label>
      <label>왕복 비용 (%)<input type="number" min="0" max="5" step=".05" value={cost} disabled={busy} onChange={e=>setCost(e.target.value)}/></label>
      <button className="paper-run" type="button" disabled={busy||!valid} onClick={()=>void run()}>{busy?"계산 중…":"가상 포트폴리오 계산"}</button>
      <button className="paper-run" type="button" disabled={busy||!valid} onClick={()=>void run(true)}>계산 후 서버 이력 저장</button>
    </div>
    <p className="scanner-capture-journal-note">종목당 한도는 시작 투자금 ÷ 최대 보유 수입니다. 중복 보유 금지 · 매도대금 T+2 거래일 결제 가정</p>
    <details className="paper-history">
      <summary>계산 기준과 한도 · {fixed ? "최대 365일, 120회차, 3,000후보" : "최대 30회차, 1,000후보"}</summary>
      <p>정수 수량만 매수하고 왕복 비용을 미리 확보합니다. 당일 매도대금과 중간 분할 청산액은 새 매수에 쓰지 않습니다.</p>
      {fixed && <p>고정 시작일부터 거래와 자산을 매번 다시 계산합니다. 서버에 저장한 확정 거래나 일별 자산이 달라지면 새 저장을 보류합니다.</p>}
    </details>
    <PaperPortfolioHistory disabled={busy} refreshKey={snapshot?.serverArchive?.id??""} onRestore={saved=>{
      setCapital(String(saved.inputs.initial_capital_won));setSlots(saved.inputs.position_limit);setWindowDays(saved.inputs.window_days);
      setDays(saved.inputs.holding_days);setCost(String(saved.inputs.round_trip_cost_pct));setReference(saved.inputs.reference_date??"");
      setFixed(Boolean(saved.inputs.fixed_start));setFixedStart(saved.inputs.fixed_start??"");setShown(100);
      setSnapshot(saved);setReport(saved.report);setError("");
    }}/>
    {snapshot?.serverArchive&&<p role="status">{["SAVED","EXISTS"].includes(snapshot.serverArchive.status)?"서버 이력 "+(snapshot.serverArchive.status==="EXISTS"?"중복 결과 확인":"저장 완료"):"서버 이력 저장 보류 · "+portfolioLabel(snapshot.serverArchive.reason??snapshot.serverArchive.status)}</p>}
    {busy&&<p role="status">저장 추천 전체와 확정 거래일을 확인하고 있습니다.</p>}
    {error&&<p role="alert" className="scanner-capture-journal-error">{error}</p>}
    {report&&report.status!=="READY"&&<div role="status" className="scanner-capture-journal-warning"><strong>성과 계산 보류 · {portfolioLabel(report.reason||report.status)}</strong>{report.detail&&<p>{report.detail}</p>}<p>불완전한 자료를 정상 수익이나 현금으로 처리하지 않습니다. 필요한 확정 시세를 확보하거나 조회 기간을 조정해 다시 계산하세요.</p></div>}
    {report?.status==="READY"&&a&&s&&<>
      {dirty&&<p className="scanner-capture-journal-warning">이전 계산 조건입니다. 다시 계산하세요.</p>}
      {snapshot&&<p className="scanner-capture-journal-note">{snapshot.stale?"이전 저장 결과 · 재평가 필요":snapshot.persisted?"마지막 계산 결과 로컬 저장됨":"로컬 저장 불가 · 이번 세션에서만 확인"} · 계산 {new Date(snapshot.computedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}. 저장 결과는 현재 시세와 동일하다는 보장이 없습니다.</p>}
      <p className="scanner-capture-journal-meta">{a.fixed_start?"고정 시작 "+a.fixed_start+" · "+a.span_days+"일 · ":""}기준 {a.reference_date} · 확정 평가일 {a.cutoff} · {report.coverage?.capture_count}회차 · {report.coverage?.session_count}거래일 · 종목당 한도 {money(a.slot_budget_won)}</p>
      <div className="paper-kpis">
        <div><small>가상 최종 자산</small><strong>{money(s.final_equity_won)}</strong><small>초기 {money(a.initial_capital_won)}</small></div>
        <div><small>가상 누적 순손익</small><strong className={tone(s.net_pnl_won)}>{money(s.net_pnl_won,true)}</strong><small>{pct(s.net_return_pct)}</small></div>
        <div><small>청산 순손익 · {s.closed_count}건</small><strong className={tone(s.realized_net_pnl_won)}>{money(s.realized_net_pnl_won,true)}</strong><small>이익 {s.wins} · 손실 {s.losses}</small></div>
        <div><small>보유 평가손익 · {s.open_count}건</small><strong className={tone(s.open_net_pnl_won)}>{money(s.open_net_pnl_won,true)}</strong><small>평가액 {money(s.open_mark_won)}</small></div>
        <div><small>가용 현금</small><strong>{money(s.available_cash_won)}</strong><small>결제 대기 {money(s.unsettled_won)} · 비용 {money(s.cost_won)}</small></div>
      </div>
      <PortfolioDailyPerformance key={a.reference_date+":"+a.window_days+":"+a.initial_capital_won+":"+a.position_limit+":"+a.holding_days+":"+a.round_trip_cost_pct} report={report}/>
      <p>{Object.entries(report.states||{}).map(([k,v])=>portfolioLabel(k)+" "+v+"건").join(" · ")}</p>
      <div className="paper-list-head"><strong>가상 거래 원장</strong><label>상태 <select value={filter} onChange={e=>setFilter(e.target.value)}>{[["ALL","전체"],["OPEN","보유 중"],["CLOSED","청산"],["SKIPPED","미진입·제외"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label></div>
      <div className="scanner-capture-journal-table-wrap" role="region" aria-label="공유자본 가상 거래 원장" tabIndex={0}><table className="paper-table"><thead><tr><th>추천일 / 종목</th><th>진입 / 수량</th><th>상태 / 청산</th><th>순손익</th></tr></thead><tbody>{rows.slice(0,shown).map(r=><tr key={r.capture_id+":"+r.sample_index}><th>{r.name||r.ticker}<small>{r.signal_date} · {r.market} {r.ticker}</small></th><td>{r.shares? <>{r.shares}주 × {money(r.entry_price)}<small>{r.entry_date} · 원금 {money(r.principal_won)}</small></>:"—"}</td><td>{portfolioLabel(r.state)}<small>{portfolioLabel(r.reason)}{r.exit_date?" · "+r.exit_date:""}</small>{r.settlement_date&&<small>결제 {r.settlement_date}</small>}</td><td className={tone(r.net_pnl_won)}>{money(r.net_pnl_won,true)}</td></tr>)}</tbody></table></div>
      {shown<rows.length&&<button type="button" className="paper-run" onClick={()=>setShown(n=>n+100)}>거래 더 보기 ({Math.min(shown,rows.length)} / {rows.length})</button>}
      <p className="scanner-capture-journal-note">저장된 추천의 시점·정책을 재생한 가상 결과입니다. 기간 시작 전 보유분은 없다고 가정하며, 실제 체결·기업행위·독립 검증은 미확인입니다. 확정 자료를 다시 조회하여 계산하며 장중 낙폭·실계좌 성과와는 구분합니다.</p>
    </>}
  </section>;
}

export default function RecommendationPerformanceReview({mode}:{mode:RecommendationReviewMode}) {
  switch (mode) {
    case "series": return <RecommendationSeriesReview/>;
    case "portfolio": return <SavedPortfolioReview/>;
    case "loss": return <SavedLossReview/>;
    case "improvement": return <><SavedStrategyComparison/><details className="paper-secondary"><summary>등록 연구 및 독립 검증</summary><RegisteredResearchWorkspace/></details></>;
    case "single": return <SingleRecommendationPerformanceReview/>;
  }
}

function SingleRecommendationPerformanceReview() {
  const [captures, setCaptures] = useState<SavedCaptureJournalItem[]>([]);
  const [selected, setSelected] = useState("");
  const [offset, setOffset] = useState<number | null>(null);
  const [budget, setBudget] = useState(()=>String(performanceSeed()?.purchase_budget_won??1000000));
  const [days, setDays] = useState(20);
  const [cost, setCost] = useState(()=>String(performanceSeed()?.round_trip_cost_pct??.3));
  const [busy, setBusy] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [report, setReport] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(true);
  const [entriesOnly, setEntriesOnly] = useState(false);
  useEffect(() => {
    let alive = true;
    setListBusy(true);
    void listSavedCaptureJournal().then(r => {
      if (!alive) return;
      if (r.status !== "READY") throw new Error("저장 추천 목록을 확인할 수 없습니다.");
      setCaptures(r.captures); setSelected(r.captures[0]?.id || ""); setOffset(r.next_offset ?? null);
    }).catch(() => { if (alive) setError("저장 추천 목록 조회 실패"); }).finally(() => { if (alive) setListBusy(false); });
    return () => { alive = false; };
  }, []);
  async function more() {
    if (offset === null || listBusy || busy) return;
    setListBusy(true);
    setError("");
    try {
      const r = await listSavedCaptureJournal(20, offset);
      if (r.status !== "READY") throw new Error("목록 조회 실패");
      setCaptures(old => [...old, ...r.captures.filter(c => !old.some(x => x.id === c.id))]);
      setOffset(r.next_offset ?? null);
    } catch { setError("이전 추천 목록 조회 실패"); }
    finally { setListBusy(false); }
  }
  const amount = Number(budget), fee = Number(cost);
  const valid = budget.trim() !== "" && cost.trim() !== "" && Number.isInteger(amount) && amount >= 1 && amount <= 100000000 && Number.isFinite(fee) && fee >= 0 && fee <= 5;
  async function evaluate() {
    if (!selected || !valid || busy) return;
    setBusy(true); setError(""); setReport(null);
    try {
      const qs = new URLSearchParams({purchase_budget_won: String(amount), holding_days: String(days), round_trip_cost_pct: String(fee)});
      const r = await fetch("/api/simulation/prospective/capture-journal/" + encodeURIComponent(selected) + "/paper-review?" + qs, {cache:"no-store"});
      if (!r.ok) throw new Error("성과 계산 요청 실패");
      const next: Review = await r.json();
      if (next.status === "READY" && next.capture?.id !== selected) throw new Error("회차가 일치하지 않아 결과를 표시할 수 없습니다.");
      if (next.status !== "READY" || !next.summary || !Array.isArray(next.rows)) throw new Error("성과 계산 보류: " + next.status);
      setReport(next);
    } catch(e) { setError(e instanceof Error ? e.message : "성과 계산 실패"); }
    finally { setBusy(false); }
  }
  const s = report?.summary;
  const assumptions = report?.assumptions;
  const dirty = !!assumptions && (report?.capture?.id !== selected || assumptions.purchase_budget_won !== amount || assumptions.max_holding_days !== days || assumptions.round_trip_cost_pct !== fee);
  const rows = (report?.rows || []).filter(r => !entriesOnly || r.action === "ENTRY_CANDIDATE");
  return <section className="scanner-capture-journal paper-review" aria-label="추천 성과 검증">
    <header className="scanner-capture-journal-head">
      <div><strong>추천 기록</strong><p>추천 당시의 종목과 가격 조건을 확인하고 가상 손익을 비교합니다.</p></div>
    </header>
    <div className="paper-controls">
      <label className="paper-date">추천 기록<select aria-label="성과 검증 추천 기록" disabled={busy || !captures.length} value={selected} onChange={e => {setSelected(e.target.value); setReport(null);}}>
        {!captures.length && <option value="">{listBusy ? "조회 중…" : error ? "조회 실패" : "저장 기록 없음"}</option>}
        {captures.map(c => <option value={c.id} key={c.id}>{c.actual_data_date} 기준 · {c.market_scope === "ALL" ? "전체 시장" : c.market_scope} · {c.returned_candidate_count}종목{c.created_at ? " · "+new Date(c.created_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : ""}</option>)}
      </select></label>
      {offset!==null && <button disabled={busy||listBusy} onClick={()=>void more()}>이전 기록 더 보기</button>}
    </div>
    {selected && <details open className="paper-history" onToggle={e=>setDetails(e.currentTarget.open)}>
      <summary>당시 추천과 가격 도달 기록</summary>
      {details && <CaptureObservationJournal key={selected} fixed choices={captures} currentCaptureId={selected} active/>}
    </details>}
    {!selected && !listBusy && !error && <p role="status">종목 찾기에서 분석을 마치면 저장된 추천을 여기서 확인할 수 있습니다.</p>}
    {selected && <>
    <h3>회차별 가상 손익</h3>
    <div className="paper-controls">
      <label>종목당 매수원금<input aria-label="종목당 매수원금" type="number" min="1" max="100000000" step="10000" value={budget} disabled={busy} onChange={e=>setBudget(e.target.value)}/></label>
      <div role="group" aria-label="보유기간 설정" style={{display:"flex",flexDirection:"column",gap:6,fontSize:".84rem",minWidth:120}}><span>보유기간 설정</span><span className="paper-segments">{[5,10,20].map(d=><button key={d} type="button" aria-label={d+"일"} aria-pressed={days===d} disabled={busy} onClick={()=>setDays(d)}>{d}일</button>)}</span></div>
      <label>왕복 비용 (%)<input aria-label="왕복 비용" type="number" min="0" max="5" step="0.05" disabled={busy} value={cost} onChange={e=>setCost(e.target.value)}/></label>
      <button className="paper-run" disabled={!selected || !valid || busy} onClick={()=>void evaluate()}>{busy ? "성과 계산 중…" : "추천 성과 계산"}</button>
    </div>
    <p className="scanner-capture-journal-note">종목별 독립 원금 · 다음 거래일 시가 진입 가정 · 입력 비용 차감 · 관망 종목은 미진입으로 분류합니다.</p>
    </>}
    {error && <p role="alert" className="scanner-capture-journal-error">{error}</p>}
    {busy && <p role="status">저장된 시세와 당시 전략을 대조해 선택한 추천 기록 전체를 계산 중입니다.</p>}
    {report && s && assumptions && <>
      {dirty && <p className="scanner-capture-journal-warning">아래는 이전 계산 조건의 결과입니다. 변경한 조건으로 다시 계산하세요.</p>}
      <p className="scanner-capture-journal-meta">{report.capture?.actual_data_date} 기준 · {money(assumptions.purchase_budget_won)} / 종목 · {assumptions.max_holding_days}거래일 설정 · 비용 {assumptions.round_trip_cost_pct}% · 자료 조회 상한 {assumptions.as_of_upper_bound}</p>
      <div className="paper-kpis">
        <div><small>청산 순손익 · {s.closed_count}건</small><strong className={tone(s.realized_net_pnl_won)}>{money(s.realized_net_pnl_won,true)}</strong><small>매수원금 {money(s.closed_principal_won)} · {pct(s.realized_net_return_pct)}</small></div>
        <div><small>보유 중 평가손익 · {s.open_count}건</small><strong className={tone(s.open_mark_net_pnl_won)}>{money(s.open_mark_net_pnl_won,true)}</strong><small>가정 비용 반영 · 실현손익 아님</small></div>
        <div><small>청산 승률</small><strong>{s.closed_win_rate_pct==null ? "—" : s.closed_win_rate_pct.toFixed(1)+"%"}</strong><small>이익 {s.wins} · 손실 {s.losses} · 보합 {s.flat}</small></div>
        <div><small>진입 후보 / 전체</small><strong>{s.entry_candidate_count} / {s.candidate_count}</strong><small>미진입 {s.unexecuted_count} · 검증 보류 {s.unverified_count} · 관망 등 {s.non_entry_count}</small></div>
      </div>
      {(s.after_assumed_entry_count+s.unverified_release_count>0) && <p className="scanner-capture-journal-warning">가상 매수 이후 생성된 추천 {s.after_assumed_entry_count}건, 생성 시점 미확인 {s.unverified_release_count}건이 포함됩니다. 당시 실제로 거래할 수 있었다는 증거가 아니며 독립 전략 검증으로 사용할 수 없습니다.</p>}
      <div className="paper-list-head"><strong>종목별 가상 매매 결과</strong><label><input type="checkbox" checked={entriesOnly} onChange={e=>setEntriesOnly(e.target.checked)}/> 진입 후보만</label></div>
      <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>종목 / 당시 판단</th><th>가상 매수</th><th>청산 / 보유 상태</th><th>순손익</th><th>전략 기준</th></tr></thead><tbody>
        {rows.map(r=><tr key={r.sample_index}>
          <th>{r.name || r.ticker}<small>{r.market} · {r.ticker} · {r.rank ?? "—"}위 · {label(r.action)}</small><small title={r.strategy}>{strategyLabel(r.strategy)}</small></th>
          <td>{r.shares!=null && r.shares>0 ? <>{r.shares}주 · {money(r.entry_price)}<small>{r.entry_date} · 원금 {money(r.principal_won)}</small></> : "—"}</td>
          <td>{label(r.status)}<small>{label(r.exit_reason || r.reason)}{r.holding_days!=null ? " · "+r.holding_days+"거래일" : ""}</small>{r.exit_date && <small>{r.exit_date} · {money(r.exit_price)}</small>}{r.status==="CENSORED" && <small>관측 {r.evaluated_through || "미확인"}</small>}{r.release_timing==="AFTER_ASSUMED_ENTRY" && <small>사후 생성 · 가정 재생</small>}</td>
          <td className={tone(r.net_pnl_won)}><strong>{money(r.net_pnl_won,true)}</strong><small>{pct(r.net_return_pct)}{r.status==="CENSORED" ? " · 평가" : ""}</small></td>
          <td><small>손절 {money(r.stop_price)}</small><small>목표 1 {money(r.target1_price)}</small><small>목표 2 {money(r.target2_price)}</small></td>
        </tr>)}
      </tbody></table></div>
      <h3>전략별 성과</h3>
      <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>전략</th><th>진입 후보</th><th>청산 / 보유 / 보류·미진입</th><th>청산 순손익</th><th>청산 승률</th></tr></thead><tbody>{report.by_strategy?.map(g=><tr key={g.strategy}><th title={g.strategy}>{strategyLabel(g.strategy)}</th><td>{g.entry_candidate_count}</td><td>{g.closed_count} / {g.open_count} / {g.unverified_count+g.unexecuted_count}</td><td className={tone(g.realized_net_pnl_won)}>{money(g.realized_net_pnl_won,true)}</td><td>{g.closed_win_rate_pct==null?"—":g.closed_win_rate_pct.toFixed(1)+"%"}</td></tr>)}</tbody></table></div>
      <p className="scanner-capture-journal-note">선택한 한 번의 추천 결과에 대한 가상 손익 합계입니다. 미진입·검증 보류는 0원 수익이나 승률 분모로 넣지 않습니다. 보유 중 평가와 청산 결과는 분리합니다. 거래량·호가·실체결 및 독립 검증은 별개입니다.</p>
    </>}
  </section>;
}
