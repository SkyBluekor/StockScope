import type { P3FrozenReference } from "../services/prospectiveApi";
import FailureDiagnosisPanel from "./FailureDiagnosisPanel";
const labels:Record<string,string>={OUTSIDE_PROTOCOL:"기간 분리 제외",NOT_ENTRY_CANDIDATE:"진입 후보 아님",
 SIMULATED_CLOSED_UNVERIFIED:"가상 종료 · 미검증",SIMULATED_OPEN_UNVERIFIED:"가상 미종료 · 미검증",
 NOT_EXECUTED_UNCLASSIFIED:"미실행 · 원인 미확정",EXECUTION_UNAVAILABLE:"실행 확인 불가"};
const reasonLabels:Record<string,string>={ENTRY_TIME_UNVERIFIED:"진입 시각 미확인",ENTRY_NOT_PROVEN_AFTER_CAPTURE:"판단 이후 진입 증거 부족",
 COST_SCHEDULE_UNVERIFIED:"비용표 미검증",FILL_AND_PRICE_BASIS_UNVERIFIED:"체결·가격 기준 미검증",
 SOURCE_SNAPSHOT_HASH_MISMATCH:"원 판단 해시 불일치",EXIT_TIME_UNVERIFIED:"종료 시각 미확인",NET_RETURN_UNAVAILABLE:"순수익 계산 불가"};
const pct=(v:number|null)=>v==null?"—":v.toFixed(2)+"%";
export default function FrozenEvaluationReference({data}:{data?:P3FrozenReference}){
 if(!data)return <p>이 평가에는 P3 고정 비교 근거가 없습니다. 기존 보고서를 소급 변경하지 않습니다.</p>;
 return <section aria-label="고정 평가 근거">
  <h4>저장 당시 평가 근거</h4>
  <p>평가 {data.run_id} · 관측 기준 {data.observation_cutoff} · 표본 {data.unit_count}건</p>
  <p>가격 관측과 가상 거래는 별개입니다. 실제 보유 손익은 별도 내 종목 관리에서 확인합니다. 검증된 실행 성과 {data.verified_executable_count}건.</p>
  <p>{Object.entries(data.categories).map(([k,v])=>(labels[k]||k)+" "+v+"건").join(" · ")||"평가 표본 없음"}</p>
  <small>비용은 저장 기준의 가정값이며 0%도 검증된 실제 무비용으로 인정하지 않습니다.</small>
  <details><summary>가상 실행 참고 및 제한</summary>
    <p>{Object.entries(data.limitations_by_reason).map(([k,v])=>(reasonLabels[k]||k)+" "+v+"건").join(" · ")}</p>
    <div className="sim-prospective-p5-table-wrap"><table className="sim-prospective-p5-table"><thead><tr><th>종목</th><th>구간</th><th>가상 상태</th><th>가정 비용 후 참고</th><th>미종료 평가액 참고</th></tr></thead>
    <tbody>{data.units.slice(0,100).map(u=><tr key={u.capture_id+":"+u.sample_index}><th>{u.market} {u.ticker}<small>{u.signal_date}</small></th><td>{u.split}</td><td>{labels[u.execution.category]||u.execution.category}<small>{u.execution.legacy_reason}</small></td><td>{pct(u.execution.hypothetical_net_pct)}</td><td>{pct(u.execution.hypothetical_open_mark_pct)}</td></tr>)}</tbody></table></div>
    {data.units.length>100&&<small>첫 100건 표시 · 전체 {data.units.length}건은 저장된 평가 응답에 보존</small>}
  </details>
  <details><summary>저장 당시 캡처별 관측 비교</summary>
   <p>전체 캡처 기준이며 전략·시간 분리 필터가 적용된 가상 평가와 합산하지 않습니다.</p>
   {data.comparisons.status==="CAPTURE_LIMIT_EXCEEDED"?<p>캡처 범위가 너무 넓습니다. 더 좁은 평가 기준이 필요합니다.</p>:data.comparisons.reports.map(c=><div key={c.capture_id}>
    <strong>{c.report.signal_date||c.capture_id} · {c.report.status==="AVAILABLE"?"비교 자료 있음":"비교 자료 미기록 또는 미확인"}</strong>
    {c.report.horizons&&<ul>{Object.entries(c.report.horizons).map(([h,w])=><li key={h}>{h} · 저장 관측 {w.all.eligible} · 대기 {w.all.pending} · 가중 초과 {w.all.weighted_complete_case_excess_pp==null?"—":w.all.weighted_complete_case_excess_pp.toFixed(2)+"%p"}</li>)}</ul>}
    <small>캡처 {c.capture_id} · 비교 지문 {c.report.report_hash?.slice(0,16)||"미기록"}</small>
   </div>)}
  </details>
  <FailureDiagnosisPanel key={data.manifest_hash} data={data.diagnosis}/>
  <small>고정 보고서 지문 {data.manifest_hash} · 학습 및 정책 변경 승인 아님</small>
 </section>;
}
