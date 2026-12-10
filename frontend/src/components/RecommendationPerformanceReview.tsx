import { useEffect, useState } from "react";
import { listSavedCaptureJournal, type SavedCaptureJournalItem } from "../services/api";
import CaptureObservationJournal from "./CaptureObservationJournal";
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

export default function RecommendationPerformanceReview() {
  const [captures, setCaptures] = useState<SavedCaptureJournalItem[]>([]);
  const [selected, setSelected] = useState("");
  const [offset, setOffset] = useState<number | null>(null);
  const [budget, setBudget] = useState("1000000");
  const [days, setDays] = useState(20);
  const [cost, setCost] = useState("0.3");
  const [busy, setBusy] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [report, setReport] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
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
      <div><strong>추천 성과 검증</strong><p>추천 당시 진입 후보에 동일한 매수원금을 배정하고, 저장된 청산 정책을 적용한 가상 거래 결과를 비교합니다.</p></div>
    </header>
    <div className="paper-controls">
      <label className="paper-date">추천 기록<select aria-label="성과 검증 추천 기록" disabled={busy || !captures.length} value={selected} onChange={e => {setSelected(e.target.value); setReport(null);}}>
        {!captures.length && <option value="">{listBusy ? "조회 중…" : "저장 기록 없음"}</option>}
        {captures.map(c => <option value={c.id} key={c.id}>{c.actual_data_date} 기준 · {c.market_scope} · {c.returned_candidate_count}종목 · {c.created_at ? new Date(c.created_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : ""}</option>)}
      </select></label>
      <label>종목당 매수원금<input aria-label="종목당 매수원금" type="number" min="1" max="100000000" step="10000" value={budget} disabled={busy} onChange={e=>setBudget(e.target.value)}/></label>
      <div role="group" aria-label="보유기간 설정" style={{display:"flex",flexDirection:"column",gap:6,fontSize:".84rem",minWidth:120}}><span>보유기간 설정</span><span className="paper-segments">{[5,10,20].map(d=><button key={d} type="button" aria-label={d+"일"} aria-pressed={days===d} disabled={busy} onClick={()=>setDays(d)}>{d}일</button>)}</span></div>
      <label>왕복 비용 (%)<input aria-label="왕복 비용" type="number" min="0" max="5" step="0.05" disabled={busy} value={cost} onChange={e=>setCost(e.target.value)}/></label>
      <button className="paper-run" disabled={!selected || !valid || busy} onClick={()=>void evaluate()}>{busy ? "성과 계산 중…" : "추천 성과 계산"}</button>
      {offset!==null && <button disabled={busy||listBusy} onClick={()=>void more()}>이전 기록 더 보기</button>}
    </div>
    <p className="scanner-capture-journal-note">매수는 추천 기준일 다음 거래일 시가를 가정합니다. 종목별 독립 원금 한도이며 실제 계좌나 공동 투자금 운용이 아닙니다. 거래비용은 입력한 가정으로 차감합니다.</p>
    {error && <p role="alert" className="scanner-capture-journal-error">{error}</p>}
    {busy && <p role="status">저장된 시세와 당시 전략을 대조해 선택한 추천 기록 전체를 계산 중입니다.</p>}
    {!report && !busy && !error && <p className="paper-empty">추천 날짜와 투자 가정을 선택하고 성과를 계산하세요. 관망 종목은 매수하지 않은 것으로 구분합니다.</p>}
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
          <th>{r.name || r.ticker}<small>{r.market} · {r.ticker} · {r.rank ?? "—"}위 · {label(r.action)}</small><small>{label(r.strategy)}</small></th>
          <td>{r.shares!=null && r.shares>0 ? <>{r.shares}주 · {money(r.entry_price)}<small>{r.entry_date} · 원금 {money(r.principal_won)}</small></> : "—"}</td>
          <td>{label(r.status)}<small>{label(r.exit_reason || r.reason)}{r.holding_days!=null ? " · "+r.holding_days+"거래일" : ""}</small>{r.exit_date && <small>{r.exit_date} · {money(r.exit_price)}</small>}{r.status==="CENSORED" && <small>관측 {r.evaluated_through || "미확인"}</small>}{r.release_timing==="AFTER_ASSUMED_ENTRY" && <small>사후 생성 · 가정 재생</small>}</td>
          <td className={tone(r.net_pnl_won)}><strong>{money(r.net_pnl_won,true)}</strong><small>{pct(r.net_return_pct)}{r.status==="CENSORED" ? " · 평가" : ""}</small></td>
          <td><small>손절 {money(r.stop_price)}</small><small>목표 1 {money(r.target1_price)}</small><small>목표 2 {money(r.target2_price)}</small></td>
        </tr>)}
      </tbody></table></div>
      <h3>전략별 성과</h3>
      <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>전략</th><th>진입 후보</th><th>청산 / 보유 / 보류·미진입</th><th>청산 순손익</th><th>청산 승률</th></tr></thead><tbody>{report.by_strategy?.map(g=><tr key={g.strategy}><th>{label(g.strategy)}</th><td>{g.entry_candidate_count}</td><td>{g.closed_count} / {g.open_count} / {g.unverified_count+g.unexecuted_count}</td><td className={tone(g.realized_net_pnl_won)}>{money(g.realized_net_pnl_won,true)}</td><td>{g.closed_win_rate_pct==null?"—":g.closed_win_rate_pct.toFixed(1)+"%"}</td></tr>)}</tbody></table></div>
      <p className="scanner-capture-journal-note">선택한 한 번의 추천 결과에 대한 가상 손익 합계입니다. 미진입·검증 보류는 0원 수익이나 승률 분모로 넣지 않습니다. 보유 중 평가와 청산 결과는 분리합니다. 거래량·호가·실체결 및 독립 검증은 별개입니다.</p>
    </>}
    <details onToggle={e=>setDetails(e.currentTarget.open)} className="paper-history"><summary>원본 추천 기록 및 가격 도달 상세 보기</summary>
      {details && <CaptureObservationJournal currentCaptureId={selected || null} active={details}/>}
    </details>
  </section>;
}
