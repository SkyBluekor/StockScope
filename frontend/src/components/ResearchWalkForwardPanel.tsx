import {useState} from "react";
import {getResearchWalkForward,type WalkForwardPlan} from "../services/strategyGovernanceApi";

const labels:Record<string,string>={BASELINE_CHANGED:"기준선 변경 · 새 연구 필요",
 AWAITING_DEVELOPMENT_EOD:"개발 종료일 확정 일봉 대기",CALENDAR_UNRESOLVED:"거래일/휴장 근거 미확인",
 CALENDAR_SPLIT_READY:"거래일 분할 가능",INSUFFICIENT_SESSIONS:"거래일 부족",
 INSUFFICIENT_EVIDENCE:"근거 부족",AWAITING_FUTURE_PERIOD:"미래 검증 기간 종료 대기",
 CALENDAR_PLAN_READY_EVIDENCE_REQUIRED:"구간 분할 가능 · 성과 검증 근거 필요",
 CALENDAR_SOURCE_UNAVAILABLE:"로컬 거래일 자료 확인 불가",NOT_CHECKED:"미확인"};
const label=(s:string)=>labels[s]??s;
function nextStep(plan:WalkForwardPlan){
 if(!plan.baseline_matches || plan.status==="BASELINE_CHANGED")return "등록 당시 기준선과 현재 정책이 다릅니다. 새 기준으로 연구 조건을 고정하세요.";
 if(plan.status==="CALENDAR_UNRESOLVED"||plan.status==="CALENDAR_SOURCE_UNAVAILABLE"||plan.development_status==="CALENDAR_UNRESOLVED")return "미확인·충돌 거래일을 먼저 확인하세요.";
 if(plan.status==="AWAITING_DEVELOPMENT_EOD")return "개발 종료일까지 확정 일봉을 확보한 뒤 구간을 다시 확인하세요.";
 if(plan.status==="INSUFFICIENT_SESSIONS")return "검증 가능 날짜와 사전 등록 기준을 비교하세요.";
 if(plan.status==="CALENDAR_PLAN_READY_EVIDENCE_REQUIRED"||plan.status==="CALENDAR_SPLIT_READY")return "구간 계획을 확인했습니다. 별도 격리 평가에서 성과 근거를 검증하세요.";
 return "개발·최종 검증 상태를 확인하세요. 현재 결과는 구간 계획입니다.";
}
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
 return <section className="sim-research-walk-forward" aria-label="Walk-forward 검증 구간">
  <button type="button" className="sim-secondary" disabled={busy} onClick={()=>void load()}>{busy?"확인 중…":"검증 구간 확인"}</button>
  {error&&<p role="alert">{error}</p>}
  {plan&&<>
   <div className="sim-research-plan-state" role="status"><strong>{label(plan.status)}</strong><p>검증 구간 계획 확인 · 확정 일봉 조회 상한 {plan.as_of_eod}</p><p>실제 성과 비교 미실행 · 운영 변경 불가</p><p className="sim-research-next-step"><strong>다음 확인</strong> {nextStep(plan)}</p></div>
   <p>개발 {label(plan.development_status)} · 미래 검증 {label(plan.holdout.status)}</p>
   <p>최소 신호일 {plan.minimum_signal_days} · 개발 평가 가능 날짜 {plan.development_test_signal_capacity??"미확인"} · 실제 적격 신호일 미검증</p>
   {([["개발",plan.development_calendar],["최종 검증",plan.holdout.calendar]] as const).map(([name,calendar])=>calendar&&<div key={name} className="sim-research-calendar-state">
    <strong>{name} 거래일 확인</strong>
    <p>공통 거래일 {calendar.common_session_count}일 · 충돌 {calendar.conflicts.length}건</p>
    {Object.entries(calendar.unresolved).map(([m,days])=>days.length>0&&<p key={m}>{m} 미확인 거래일 {days.length}건</p>)}
    {(calendar.conflicts.length>0||Object.values(calendar.unresolved).some(days=>days.length>0))&&<details><summary>미확인·충돌 날짜 보기</summary>{Object.entries(calendar.unresolved).map(([m,days])=>days.length>0&&<p key={m}>{m}: {days.join(", ")}</p>)}{calendar.conflicts.length>0&&<p>충돌: {calendar.conflicts.join(", ")}</p>}</details>}
   </div>)}
   {plan.folds.length>0&&<div className="sim-breakdown-scroll" role="region" aria-label="순차 검증 구간 표" tabIndex={0}><table className="sim-breakdown-table sim-research-fold-table" role="table">
    <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">구간</th><th scope="col" role="columnheader">학습 신호일 범위</th><th scope="col" role="columnheader">경계 제외</th><th scope="col" role="columnheader">검증 기간</th><th scope="col" role="columnheader">검증 가능 날짜</th><th scope="col" role="columnheader">상태</th></tr></thead>
    <tbody role="rowgroup">{plan.folds.map(f=><tr role="row" key={f.fold}><th scope="row" role="rowheader" data-label="구간">{f.fold}</th><td role="cell" data-label="학습 신호일 범위">{f.train.start??"—"} ~ {f.train.end??"—"}</td><td role="cell" data-label="경계 제외">{f.purged_before_test.length}</td><td role="cell" data-label="검증 기간">{f.test.start??"—"} ~ {f.test.end??"—"}</td><td role="cell" data-label="검증 가능 날짜">{f.test.signal_capacity}</td><td role="cell" data-label="상태">{label(f.status)}</td></tr>)}</tbody>
   </table></div>}
   <p>최종 검증 {plan.holdout.start} ~ {plan.holdout.end} · 검증 가능 날짜 {plan.holdout.window?.signal_capacity??"미확인"}</p>
   <p className="sim-research-hint">검증 가능 거래일은 실제 적격 신호 수가 아닙니다.</p>
   <details><summary>구간 분리 및 검증 제한</summary><p>검증 구간 끝의 미성숙 라벨과 다음 구간 경계를 넘는 학습 신호는 제외합니다. 개발 신호일의 동일 입력 판단 비교는 격리 CLI에서 실행할 수 있습니다. 실제 체결·비용·독립 검증은 미실행입니다. 성과 결론 및 운영 변경은 불가합니다.</p></details>
   <details><summary>구간 계획 기술 정보</summary><p><small>구간 계획 지문 {plan.plan_hash} · 현재 조회 참고, 고정된 평가 결과 아님</small></p></details>
  </>}
 </section>
}
