import {useEffect,useRef,useState} from "react";
import {getResearchReadiness,inspectResearchReadiness,type ResearchManifest,type ResearchReadinessView} from "../services/strategyGovernanceApi";
import "./recommendationPerformanceReview.css";

const limit=8_000_000;
const dayKst=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const labels:Record<string,string>={
 HOLDOUT_RESULT_NOT_VERIFIED:"최종 검증 성과 미확인",POINT_IN_TIME_INPUTS_NOT_VERIFIED:"당시 입력 데이터 판본 미검증",
 VERIFIED_COST_FILL_CORPORATE_ACTION_EVIDENCE_MISSING:"실제 비용·체결·기업행위 근거 부족",
 INDEPENDENT_SHADOW_NOT_VERIFIED:"독립 Shadow 검증 미완료",CONFIDENCE_LEVEL_AND_INTERVAL_NOT_VERIFIED:"신뢰수준·구간 미검증",
 VERIFIED_PORTFOLIO_RISK_NOT_AVAILABLE:"검증된 포트폴리오 위험 지표 부족",Q7_UNAPPROVED:"운영 승격 기준 미승인",
 HOLDOUT_PERIOD_NOT_ENDED:"사전 등록 미래 검증 기간 진행 중",SHADOW_OBSERVATION_NOT_PROVIDED:"미래 관측 보고서 없음",
 SHADOW_CALENDAR_UNRESOLVED:"확정 거래일 미확인",NO_MATURE_SIGNAL_DAYS:"성숙한 신호일 없음",MISSING_MATURE_CAPTURE:"성숙 신호일 원본 누락",
 REFERENCE_SIGNAL_DAY_FLOOR_NOT_MET:"최소 비교 신호일 부족",NO_CHANGED_MATURE_PROJECTION:"실제 비교 판단 변화 없음",
 HYPOTHETICAL_PORTFOLIO_NOT_AVAILABLE:"가상 자본 비교 자료 없음",
 REFERENCE_THRESHOLDS_MET:"참고 기준 충족",REFERENCE_THRESHOLDS_MISSED:"참고 기준 미충족",NOT_ASSESSABLE:"검증할 자료 부족",
 MEETS_REFERENCE_THRESHOLD:"참고 기준 충족",MISSES_REFERENCE_THRESHOLD:"참고 기준 미충족"
};
const metrics=[["paired_raw_signal_day_floor","양쪽 비교 신호일","일"],["hypothetical_net_delta","가상 순수익률 개선 폭","%p"],["hypothetical_candidate_drawdown","후보 최대 낙폭","%"]] as const;
const format=(n:number|null|undefined,unit="")=>n==null?"미확인":n.toLocaleString("ko-KR",{maximumFractionDigits:4})+unit;
const validNumber=(n:unknown)=>n===null||(typeof n==="number"&&Number.isFinite(n));
function check(view:ResearchReadinessView,manifest:ResearchManifest,asOf:string,imported:boolean){
 const r=view?.report;
 if(view?.contract!=="STOCKSCOPE_RESEARCH_READINESS_VIEW_V1"||view.read_only!==true||view.source_db_writes!==0||
   view.production_change_allowed!==false||view.source_execution_verified!==false||view.input_origin!==(imported?"CLIENT_REFERENCE_REPORTS":"REGISTERED_MANIFEST_ONLY")||
   !r||r.version!=="MASTER_P4_RESEARCH_READINESS_V1"||r.manifest_id!==manifest.id||r.manifest_hash!==manifest.manifest_hash||r.as_of!==asOf||
   r.production_change_allowed!==false||r.learning_eligible!==false||r.independent_shadow_verified!==false||r.holdout_result_verified!==false||
   r.decision!=="INSUFFICIENT_VERIFIED_EVIDENCE"||r.verified_independent_sample_count!==null||r.confidence_interval_pp!==null||
   r.verified_net_delta_pp!==null||r.verified_max_drawdown_pct!==null||!Array.isArray(r.decision_blockers)||
   !r.decision_blockers.every(x=>typeof x==="string")||!metrics.every(([k])=>r.reference_checks?.[k]?.verified===false&&validNumber(r.reference_checks[k].observed)&&
     typeof r.reference_checks[k].threshold==="number"&&Number.isFinite(r.reference_checks[k].threshold)))throw Error("미래 검증 참고 응답의 연구 식별자 또는 검증 제한이 일치하지 않습니다.");
 return view;
}
export default function ResearchReadinessPanel({manifest}:{manifest:ResearchManifest}){
 const [asOf,setAsOf]=useState(dayKst),[obs,setObs]=useState<File|null>(null),[portfolio,setPortfolio]=useState<File|null>(null);
 const [result,setResult]=useState<ResearchReadinessView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>pending.current?.abort(),[]);
 const dateValid=!!asOf&&asOf<=dayKst();
 const filesValid=!!obs&&obs.size+(portfolio?.size??0)<=limit;
 async function run(imported:boolean){
  if(busy||!dateValid||(imported&&!filesValid))return;
  const controller=new AbortController();pending.current=controller;setBusy(true);setError("");setResult(null);
  try{
   let view:ResearchReadinessView;
   if(imported){
    const observation=JSON.parse(await obs!.text()),comparison=portfolio?JSON.parse(await portfolio.text()):null;
    if(observation?.as_of!==asOf||(comparison&&comparison.as_of!==asOf))throw Error("선택한 보고서의 관측 기준일과 입력 날짜가 다릅니다.");
    if(controller.signal.aborted)return;
    view=await inspectResearchReadiness(manifest.id,asOf,observation,comparison,controller.signal);
   }else view=await getResearchReadiness(manifest.id,asOf,controller.signal);
   if(!controller.signal.aborted)setResult(check(view,manifest,asOf,imported));
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"연구 참고 근거 확인 실패");}
  finally{if(!controller.signal.aborted){setBusy(false);pending.current=null;}}
 }
 const r=result?.report;
 return <section className="paper-readiness" aria-label="미래 성과 검증 근거">
  <h4>미래 성과 검증 근거</h4>
  <p>사전 등록 연구의 검증 진행 상태와 별도 미래 관측 보고서를 검토합니다. 보고서가 없으면 성과를 추정하지 않습니다.</p>
  <div className="paper-controls"><label>관측 기준일<input type="date" value={asOf} max={dayKst()} disabled={busy} onChange={e=>{setAsOf(e.target.value);setResult(null);}}/></label>
  <button type="button" className="sim-secondary" disabled={busy||!dateValid} onClick={()=>void run(false)}>등록 기준 및 검증 상태 확인</button></div>
  <details><summary>미래 관측·가상 자본 보고서 검토</summary>
   <p>별도 P4 Shadow 관측 및 포트폴리오 CLI에서 생성한 JSON을 선택하세요. 로컬 서버에 참고 검토용으로 전달되며 저장하거나 전략 승인에 사용하지 않습니다. 합계 최대 8MB입니다.</p>
   <div className="paper-controls">
    <label>Shadow 관측 보고서 JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{setObs(e.target.files?.[0]??null);setResult(null);}}/></label>
    <label>가상 계좌 비교 보고서 JSON (선택)<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{setPortfolio(e.target.files?.[0]??null);setResult(null);}}/></label>
    <button type="button" className="sim-secondary" disabled={busy||!dateValid||!filesValid} onClick={()=>void run(true)}>보고서 참고 성과 검토</button>
   </div>
   {obs&&!filesValid&&<p role="alert">보고서 크기 제한 초과</p>}
   <p className="scanner-capture-journal-note">보고서 생성: tools/data/research_shadow_observation_p4.py · tools/data/research_shadow_portfolio_p4.py. 별도 격리 실행과 등록된 Shadow 판단 원본이 필요합니다.</p>
  </details>
  {busy&&<p role="status">연구 기준 및 보고서 연결 확인 중…</p>}{error&&<p role="alert">{error}</p>}
  {r&&<div>
   <p role="status"><strong>{labels[r.reference_screen]??r.reference_screen}</strong> · 검증 근거 부족 · 운영 변경 불가</p>
   <p>관측 기준 {r.as_of} · 미래 검증 기간 {r.holdout_period_ended?"종료":"미종료"} · 실제 성과 검증 미완료</p>
   <div className="paper-kpis">{metrics.map(([k,name,unit])=>{const m=r.reference_checks[k];return <div key={k}><small>{name}</small><strong>{format(m.observed,unit)}</strong><small>등록 기준 {format(m.threshold,unit)} · {labels[m.status]??m.status}</small></div>})}</div>
   <p>성숙 신호일 {format(r.mature_signal_days,"일")} · 변경 판단일 {format(r.changed_mature_projection_days,"일")} · 비중첩 참고 구간 {format(r.nonoverlapping_raw_windows_reference_count,"개")}</p>
   <p><strong>검증된 독립 표본 없음</strong> · 검증 수익률·낙폭·신뢰구간 미확인. 비중첩 구간도 통계적 독립성을 보장하지 않습니다.</p>
   {r.missing_mature_capture_dates?.length? <details><summary>누락된 성숙 신호일 {r.missing_mature_capture_dates.length}개</summary><p>{r.missing_mature_capture_dates.join(", ")}</p></details>:null}
   <strong>검증 및 운영 적용 보류 사유</strong><ul>{r.decision_blockers.map(b=><li key={b}>{labels[b]??b}</li>)}</ul>
   <p className="scanner-capture-journal-note">{result?.input_origin==="CLIENT_REFERENCE_REPORTS"?"선택 보고서의 상호 지문·등록 조건·산술 연결만 확인했습니다. 실행 출처·당시 시세·독립 검증을 인증하지 않습니다.":"등록 연구만 확인했습니다. 관측·비교 결과가 없습니다."} 참고 기준 충족은 전략 승격 또는 학습 근거가 아닙니다.</p>
   <details><summary>보고서 지문</summary><p>참고 검토 {r.report_hash}</p><p>관측 {r.source_observation_hash??"없음"} · 가상 자본 {r.source_portfolio_hash??"없음"}</p></details>
  </div>}
 </section>;
}
