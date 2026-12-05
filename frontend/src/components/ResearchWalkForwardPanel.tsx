import {useState} from "react";
import {getResearchWalkForward,type WalkForwardPlan} from "../services/strategyGovernanceApi";

const labels:Record<string,string>={BASELINE_CHANGED:"기준선 변경 · 새 연구 필요",
 AWAITING_DEVELOPMENT_EOD:"개발 종료일 확정 일봉 대기",CALENDAR_UNRESOLVED:"거래일/휴장 근거 미확인",
 CALENDAR_SPLIT_READY:"거래일 분할 가능",INSUFFICIENT_SESSIONS:"거래일 부족",
 INSUFFICIENT_EVIDENCE:"근거 부족",AWAITING_FUTURE_PERIOD:"미래 검증 기간 종료 대기",
 CALENDAR_PLAN_READY_EVIDENCE_REQUIRED:"구간 분할 가능 · 성과 검증 근거 필요",
 CALENDAR_SOURCE_UNAVAILABLE:"로컬 거래일 자료 확인 불가",NOT_CHECKED:"미확인"};
const label=(s:string)=>labels[s]??s;
export default function ResearchWalkForwardPanel({id,hash}:{id:string;hash:string}){
 const [plan,setPlan]=useState<WalkForwardPlan|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function load(){
  setBusy(true);setError("");setPlan(null);
  try{
   const p=await getResearchWalkForward(id);
   if(p.manifest_id!==id||p.manifest_hash!==hash)throw Error("연구 식별자 불일치");
   setPlan(p);
  }catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
 }
 return <section aria-label="Walk-forward 검증 구간">
  <button type="button" className="sim-secondary" disabled={busy} onClick={()=>void load()}>{busy?"확인 중…":"검증 구간 확인"}</button>
  {error&&<p role="alert">{error}</p>}
  {plan&&<>
   <div className="sim-research-plan-state" role="status"><strong>{label(plan.status)}</strong><p>검증 구간 계획 확인 · 확정 일봉 조회 상한 {plan.as_of_eod}</p><p>실제 성과 비교 미실행 · 운영 변경 불가</p></div>
   <p>개발 {label(plan.development_status)} · 미래 검증 {label(plan.holdout.status)}</p>
   <p>최소 신호일 {plan.minimum_signal_days} · 개발 평가 가능 날짜 {plan.development_test_signal_capacity??"미확인"} · 실제 적격 신호일 미검증</p>
   {([["개발",plan.development_calendar],["최종 검증",plan.holdout.calendar]] as const).map(([name,calendar])=>calendar&&<div key={name} className="sim-research-calendar-state">
    <strong>{name} 거래일 확인</strong>
    <p>공통 거래일 {calendar.common_session_count}일 · 충돌 {calendar.conflicts.length}건</p>
    {Object.entries(calendar.unresolved).map(([m,days])=>days.length>0&&<p key={m}>{m} 미확인 거래일 {days.length}건</p>)}
    {(calendar.conflicts.length>0||Object.values(calendar.unresolved).some(days=>days.length>0))&&<details><summary>미확인·충돌 날짜 보기</summary>{Object.entries(calendar.unresolved).map(([m,days])=>days.length>0&&<p key={m}>{m}: {days.join(", ")}</p>)}{calendar.conflicts.length>0&&<p>충돌: {calendar.conflicts.join(", ")}</p>}</details>}
   </div>)}
   {plan.folds.length>0&&<div className="sim-breakdown-scroll" role="region" aria-label="순차 검증 구간 표" tabIndex={0}><table className="sim-breakdown-table">
    <thead><tr><th>구간</th><th>학습 신호일 범위</th><th>경계 제외</th><th>검증 기간</th><th>검증 가능 날짜</th><th>상태</th></tr></thead>
    <tbody>{plan.folds.map(f=><tr key={f.fold}><th>{f.fold}</th><td>{f.train.start??"—"} ~ {f.train.end??"—"}</td><td>{f.purged_before_test.length}</td><td>{f.test.start??"—"} ~ {f.test.end??"—"}</td><td>{f.test.signal_capacity}</td><td>{label(f.status)}</td></tr>)}</tbody>
   </table></div>}
   <p>최종 검증 {plan.holdout.start} ~ {plan.holdout.end} · 검증 가능 날짜 {plan.holdout.window?.signal_capacity??"미확인"}</p>
   <small>거래일 수는 독립적인 실제 신호 수가 아닙니다. 검증 구간 끝의 미성숙 라벨과 다음 구간 경계를 넘는 학습 신호는 제외합니다. 개발 신호일의 동일 입력 판단 비교는 격리 CLI에서 실행할 수 있습니다. 이 화면은 실행 결과가 아닙니다. 개발 성과 참고는 별도 격리 실행 결과로 확인합니다. 실제 체결·비용·독립 검증은 미실행. 성과 결론 및 운영 변경 불가.</small>
   <details><summary>구간 계획 기술 정보</summary><p><small>구간 계획 지문 {plan.plan_hash} · 현재 조회 참고, 고정된 평가 결과 아님</small></p></details>
  </>}
 </section>
}
