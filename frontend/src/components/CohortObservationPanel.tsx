import {useEffect,useState} from "react";
import {getCohortObservation,type CohortObservationReport} from "../services/api";

const pct=(v:number|null,unit:string)=>v===null?"—":(v>0?"+":"")+v.toFixed(2)+unit;
const roleLabels:Record<string,string>={RETURNED_TOP:"상단 후보",RETURNED_MORE:"추가 후보",RANKED_UNSHOWN:"순위 밖",POLICY_EXCLUDED:"정책 제외",QUICK_LIMIT_UNEVALUATED:"빠른 분석 한도",DEEP_LIMIT_UNEVALUATED:"심층 분석 한도",QUICK_NO_RESULT:"빠른 분석 자료 부족",DEEP_NO_RESULT:"심층 분석 자료 부족",DEEP_EXCLUDED:"심층 제외"};
export default function CohortObservationPanel({captureId,revision}:{captureId:string;revision:number}){
  const [open,setOpen]=useState(false);
  const [horizon,setHorizon]=useState("5d");
  const [state,setState]=useState<{key:string;report?:CohortObservationReport;error?:boolean}|null>(null);
  const key=captureId+":"+revision;
  const report=state?.key===key?state.report:undefined;
  useEffect(()=>{
    if(!open)return;
    let active=true;
    getCohortObservation(captureId).then(report=>{if(active)setState({key,report})}).catch(()=>{if(active)setState({key,error:true})});
    return()=>{active=false};
  },[key,captureId,open]);
  const data=report?.horizons?.[horizon];
  return <details open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><strong>추천·비추천 관측 비교 보고서</strong></summary>
    {open&&<div>
      <p>동일 신호일의 원시 종가 관측만 비교합니다. 체결 수익률, 배당·분할 조정, 업종 상대성과 및 성공·실패의 인과 판정은 아직 지원하지 않습니다.</p>
      {state?.key===key&&state.error?<p role="alert">비교 보고서 조회 실패</p>:!report?<p>보고서 확인 중...</p>:report.status!=="AVAILABLE"?<p>평가 근거 부족 · {report.status}</p>:<>
        <small>신호일 {report.signal_date} · 관측 기준 {report.as_of_eod}</small>
        <label>관측 기간 <select value={horizon} onChange={e=>setHorizon(e.currentTarget.value)}><option value="5d">5거래일</option><option value="10d">10거래일</option><option value="20d">20거래일</option></select></label>
        {data&&<>
          <p>모집단 {data.all.population} · 표본 {data.all.sampled} · 저장 관측 적격 {data.all.eligible} · 만기 대기 {data.all.pending} · 기타 미사용 {data.all.other_unusable}</p>
          {data.all.eligible===0&&<p>아직 적격 관측이 없습니다. 수익률 0% 또는 투자 실패로 계산하지 않습니다.</p>}
          <div className="scanner-capture-journal-table-wrap"><table>
            <thead><tr><th>집단</th><th>모집단/표본</th><th>적격/대기</th><th>단순 초과</th><th>가중 초과 (완전 사례)</th><th>가중 관측 비중</th></tr></thead>
            <tbody>{[...Object.entries(data.groups).map(([name,m])=>({label:name==="returned"?"반환 후보":"비반환 비교군",...m})),...data.market_roles.map(m=>({...m,label:m.market+" "+(roleLabels[m.role]||m.role)}))].map(m=><tr key={m.label}>
              <th scope="row">{m.label}</th><td>{m.population}/{m.sampled}</td><td>{m.eligible}/{m.pending}</td>
              <td>{pct(m.mean_market_excess_pp,"%p")}</td><td>{pct(m.weighted_complete_case_excess_pp,"%p")}</td><td>{pct(m.weighted_coverage===null?null:100*m.weighted_coverage,"%")}</td>
            </tr>)}</tbody>
          </table></div>
          <small>가중 평균은 적격 관측에 한정되며 결측 집단의 수익률을 추정하지 않습니다. 한 신호일은 독립 검증에 충분하지 않습니다.</small>
          {data.cases.length>0&&<details><summary>개별 관측 사례 ({data.cases.length})</summary>
            <ul>{data.cases.map(c=><li key={c.market+":"+c.ticker}>{c.name||c.ticker} · {roleLabels[c.role]||c.role} · 시장 대비 {pct(c.market_excess_pp,"%p")} · {c.reason} · 관측 리비전 {c.revision_id}</li>)}</ul>
            <small>상승한 비반환 종목은 조사 대상일 뿐 실제 놓친 매수 기회로 확정하지 않습니다.</small>
          </details>}
        </>}
        <small>현재 보고서 지문 {report.report_hash?.slice(0,16)} · 고정 평가 run 저장 전의 참고 보고서</small>
      </>}
    </div>}
  </details>;
}
