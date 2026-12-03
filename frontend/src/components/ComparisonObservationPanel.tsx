import { useEffect, useState } from "react";
import CohortObservationPanel from "./CohortObservationPanel";
import { getComparisonObservations, type ComparisonObservationReply,
  type ComparisonObservationWindow } from "../services/api";

const labels: Record<string,string> = {
  RETURNED_TOP:"상단 후보", RETURNED_MORE:"추가 후보", RANKED_UNSHOWN:"순위 밖 후보",
  DEEP_EXCLUDED:"심층 분석 제외", DEEP_NO_RESULT:"심층 분석 자료 부족",
  DEEP_LIMIT_UNEVALUATED:"심층 분석 한도 밖", QUICK_NO_RESULT:"빠른 분석 자료 부족",
  QUICK_LIMIT_UNEVALUATED:"빠른 분석 한도 밖", POLICY_EXCLUDED:"정책 제외",
};
const statusText: Record<string,string> = {
  AWAITING_FUTURE_DAYS:"관찰 대기", UNVERIFIED_CALENDAR_OR_DATA_GAP:"시장 자료 공백",
  SIGNAL_MARKET_EOD_MISSING:"기준일 자료 없음", SIGNAL_REFERENCE_PRICE_MISSING:"기준 가격 없음",
  PRICE_MISSING:"가격 없음", CLOSURE_DATA_CONFLICT:"휴장 자료 충돌",
};
const horizons = ["5d","10d","20d"] as const;
const pct = (v:number) => (v>0?"+":"")+v.toFixed(2);
function observationLabel(w: ComparisonObservationWindow) {
  if (w.status==="OBSERVED" && w.signal_close_change_pct!==null) {
    return pct(w.signal_close_change_pct)+"%";
  }
  return statusText[w.status] || "자료 확인 불가";
}
export default function ComparisonObservationPanel({captureId,revision}: {captureId:string;revision:number}) {
  const [state,setState]=useState<{key:string;data?:ComparisonObservationReply;error?:boolean}|null>(null);
  const [open,setOpen]=useState(false);
  const [role,setRole]=useState("ALL");
  const [page,setPage]=useState(0);
  const key=captureId+"|"+revision;
  const reply=state?.key===key?state.data:undefined;
  const error=state?.key===key&&state.error;
  useEffect(()=>{
    setPage(0);
    setRole("ALL");
    if(!open) return;
    let alive=true;
    void getComparisonObservations(captureId).then(data=>{
      if(alive) setState({key,data});
    }).catch(()=>{if(alive)setState({key,error:true});});
    return ()=>{alive=false;};
  },[captureId,revision,key,open]);
  const filtered=(reply?.members||[]).filter(m=>role==="ALL"||m.role===role);
  const pageSize=20;
  const lastPage=Math.max(0,Math.ceil(filtered.length/pageSize)-1);
  const shownPage=Math.min(page,lastPage);
  return <details className="scanner-capture-journal-note" open={open}
    onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><strong>추천 밖 종목까지 비교 관찰</strong></summary>
    {open && <div>
      {error && <p role="alert">비교 자료를 불러오지 못했어요.</p>}
      {!reply&&!error&&<p role="status">비교 자료 확인 중...</p>}
      {reply && reply.status!=="AVAILABLE" && <p>
        {reply.status==="NOT_RECORDED"?"이 탐색은 비교 원장 도입 전 기록입니다. 과거 판단을 소급 생성하지 않습니다.":
          reply.status==="COMPARISON_MIGRATION_REQUIRED"?"비교 원장 DB 업데이트가 필요합니다. 기존 후보 기록은 그대로 사용할 수 있습니다.":
          "비교 관찰 자료가 아직 준비되지 않았습니다. ("+reply.status+")"}
      </p>}
      {reply?.status==="AVAILABLE"&&reply.summary&&<>
        <p>전체 {reply.summary.population_count.toLocaleString()}종목 중 상세 관측 표본 {reply.summary.sampled_count.toLocaleString()}건
          · 기준 {reply.as_of_eod} · 종가 변화이며 실제 체결 수익률·배당 포함 수익률이 아닙니다.</p>
        <p>{Object.entries(reply.summary.role_counts).map(([r,n])=>(labels[r]||r)+" "+n.toLocaleString()+"건").join(" · ")}</p>
        <label>탐색 구분 <select value={role} onChange={e=>{setRole(e.currentTarget.value);setPage(0);}}>
          <option value="ALL">전체 비교 표본</option>
          {Object.keys(reply.summary.role_counts).map(r=><option key={r} value={r}>{labels[r]||r}</option>)}
        </select></label>
        <div className="scanner-capture-journal-table-wrap"><table>
          <thead><tr><th scope="col">종목</th><th scope="col">판단 단계</th>
            {horizons.map(h=><th key={h} scope="col">{h.slice(0,-1)}거래일</th>)}
          </tr></thead>
          <tbody>{filtered.slice(shownPage*pageSize,(shownPage+1)*pageSize).map(m=>
            <tr key={m.market+":"+m.ticker}><th scope="row">{m.name||m.ticker}<small>{m.market} · {m.ticker}</small></th>
              <td>{labels[m.role]||m.role}{m.action==="WAIT"?" · 관망":m.action==="ENTRY_CANDIDATE"?" · 진입 후보":""}<small>{m.reason}</small></td>
              {horizons.map(h=>{const w=m.windows[h];return <td key={h} title={w.status}>
                {observationLabel(w)}
                {w.excess_close_change_pp!==null&&<small>시장 대비 {pct(w.excess_close_change_pp)}%p</small>}
                {w.status==="OBSERVED"&&<small>{w.saved_revision_id!==null?"저장됨":w.latest_saved_revision_id!==null?"시세 변경 · 갱신 필요":"현재 관측 · 미저장"}</small>}
              </td>;})}
            </tr>)}</tbody>
        </table></div>
        {!filtered.length&&<p>해당 구분의 표본이 없습니다.</p>}
        {lastPage>0&&<div>
          <button type="button" disabled={shownPage===0} onClick={()=>setPage(shownPage-1)}>이전</button>
          {" "+(shownPage+1)+" / "+(lastPage+1)+" "}
          <button type="button" disabled={shownPage===lastPage} onClick={()=>setPage(shownPage+1)}>다음</button>
        </div>}
        <CohortObservationPanel captureId={captureId} revision={revision}/>
        <p>미평가는 투자 부적합 판정이 아닙니다. 비교 표본이 상승했다고 곧바로 놓친 매수 기회로 평가하지 않습니다.
          시세 정정 후 현재 관측과 저장 리비전을 구분합니다. 기업행위 조정은 별도 검증 전입니다.</p>
      </>}
    </div>}
  </details>;
}
