import {useEffect,useState} from "react";
import ResearchWalkForwardPanel from "./ResearchWalkForwardPanel";
import ResearchReadinessPanel from "./ResearchReadinessPanel";
import {createResearchManifest,listResearchManifests,type ResearchManifest,type ProductionSelectionPolicyStatus} from "../services/strategyGovernanceApi";
export default function StrategyResearchPanel({policy,initialOpen=false}:{policy:ProductionSelectionPolicyStatus;initialOpen?:boolean}){
 const [open,setOpen]=useState(initialOpen);
 const [rows,setRows]=useState<ResearchManifest[]>([]);
 const [message,setMessage]=useState("");
 const [busy,setBusy]=useState(false);
 const [loadState,setLoadState]=useState<"loading"|"ready"|"error">("loading");
 const [loadError,setLoadError]=useState("");
 const [retry,setRetry]=useState(0);
 const ready=loadState==="ready";
 const [hypothesis,setHypothesis]=useState("");
 const [remove,setRemove]=useState<string[]>([]);
 const [source,setSource]=useState("");
 const [values,setValues]=useState<Record<string,string>>({});
 const fields=[["development_start","개발 시작","date"],["development_end","개발 종료","date"],
 ["holdout_start","미래 검증 시작","date"],["holdout_end","미래 검증 종료","date"],
 ["minimum_delta_pp","최소 순수익 개선 (%p)","number"],["maximum_drawdown_pct","허용 최대 낙폭 (%)","number"],
 ["minimum_signal_days","최소 독립 신호일","number"],["walk_forward_folds","순차 검증 구간 수","number"]];
 useEffect(()=>{
  if(!open)return;
  let live=true;
  setLoadState("loading");setLoadError("");setRows([]);
  listResearchManifests().then(r=>{if(live){if(!Array.isArray(r))throw Error("연구 목록 응답 형식이 올바르지 않습니다.");setRows(r);setLoadState("ready")}})
   .catch(e=>{if(live){setLoadState("error");setLoadError(e instanceof Error?e.message:String(e))}});
  return()=>{live=false};
 },[open,policy.policy_hash,retry]);
 const keys=policy.operating_strategies.map(r=>r.strategy_key);
 async function save(){
  if(!ready||busy)return;
  setBusy(true);setMessage("");
  try{
   const result=await createResearchManifest({request_id:crypto.randomUUID(),hypothesis,expected_policy_hash:policy.policy_hash,
    candidate_keys:keys.filter(k=>!remove.includes(k)),source_run_id:source.trim()||null,
    development_start:values.development_start,development_end:values.development_end,
    holdout_start:values.holdout_start,holdout_end:values.holdout_end,
    minimum_delta_pp:Number(values.minimum_delta_pp),maximum_drawdown_pct:Number(values.maximum_drawdown_pct),
    minimum_signal_days:Number(values.minimum_signal_days),walk_forward_folds:Number(values.walk_forward_folds)});
   setRows(r=>[result,...r]);setMessage("연구 조건을 고정했습니다. 운영 정책은 변경하지 않았습니다.");
   setHypothesis("");setRemove([]);setSource("");setValues({});
  }catch(e){setMessage(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
 }
 return <details className="sim-research-panel" open={open} onToggle={e=>{
  // React's toggle handler receives nested details events as well.
  // Only an actual transition of this outer disclosure may reset its list.
  if(e.target!==e.currentTarget)return;
  const next=e.currentTarget.open;
  if(next===open)return;
  if(next&&!busy){setLoadState("loading");setLoadError("");setRows([]);setMessage("")}
  setOpen(next);
 }}>
  <summary onClick={e=>{if(busy)e.preventDefault()}}><strong>전략 집합 개선 연구 · 저장 기록 및 사전 등록</strong></summary>
  {open&&<>
   <p>저장 연구의 다음 검증 단계를 확인하거나 새 가설을 등록합니다. 연구 조건은 운영 승인과 별개입니다.</p>
   <p className="sim-research-baseline">기준선: <strong>{policy.policy_id}</strong> · 운영 전략 {keys.length}개 · <strong>운영 변경 없음</strong></p>
   {loadState==="loading"&&<p role="status" aria-live="polite">등록된 연구를 불러오는 중입니다…</p>}
   {loadState==="error"&&<div className="sim-notice error" role="alert"><p>연구 목록을 불러오지 못했습니다. 저장된 연구가 없는 상태로 판단하지 않습니다.</p><p>{loadError}</p><button type="button" className="sim-secondary" onClick={()=>{setLoadState("loading");setLoadError("");setRetry(n=>n+1)}}>다시 조회</button></div>}
   {message&&<p role="status">{message}</p>}
   {ready&&<><h4>등록된 연구 ({rows.length}건)</h4>
   {rows.length===0?<p>등록된 연구 없음</p>:rows.map(r=><details className="sim-research-record" key={r.id}>
    <summary><strong>{r.hypothesis}</strong><small>사전 등록 기록 · 운영 변경 불가</small></summary>
    <p>제외 {r.removed_keys.join(", ")} · {r.registered_at}</p>
    <p>검증 {r.criteria.holdout_start} ~ {r.criteria.holdout_end} · 최소 개선 {r.criteria.minimum_delta_pp}%p · 허용 낙폭 {r.criteria.maximum_drawdown_pct}%</p>
    <p>등록 기준선 {r.baseline_strategy_keys.length}개 · 비교 후보 {r.candidate_keys.length}개</p>
    <p className="sim-research-record-next">다음 확인: 검증 구간 및 독립 평가 가능 여부</p>
    <details><summary>등록 기술 정보</summary><small>지문 {r.manifest_hash} · {r.status} · {r.evaluation_status}</small></details>
    <ResearchWalkForwardPanel key={r.manifest_hash} id={r.id} hash={r.manifest_hash}/>
    <ResearchReadinessPanel manifest={r}/>
   </details>)}</>}
   {ready&&<details className="sim-research-create"><summary>+ 새 연구 조건 등록</summary><form className="sim-research-form" onSubmit={e=>{e.preventDefault();void save()}}>
    <h4>새 연구 조건</h4>
    <label>개선 가설<textarea disabled={busy} required maxLength={2000} value={hypothesis} onChange={e=>setHypothesis(e.currentTarget.value)}/></label>
    <fieldset className="sim-research-strategies" disabled={busy}><legend>연구용 제외 전략 (운영에는 반영되지 않음)</legend>
     {keys.map(k=><label key={k}><input type="checkbox" checked={remove.includes(k)} onChange={e=>{const checked=e.currentTarget.checked;setRemove(r=>checked?[...r,k]:r.filter(x=>x!==k));}}/>{k}</label>)}
    </fieldset>
    <p className="sim-research-hint">제외 {remove.length}개 · 비교 후보 {keys.length-remove.length}개. 최소 하나의 전략은 남겨야 합니다.</p>
    <label>참고 완료 평가 run ID (선택)<input disabled={busy} value={source} onChange={e=>setSource(e.currentTarget.value)}/></label>
    <h4>기간과 판정 기준</h4>
    <div className="sim-prospective-form">{fields.map(([k,label,type])=><label key={k}>{label}
     <input disabled={busy} required type={type} step={type==="number"?(k.includes("days")||k.includes("folds")?"1":"any"):undefined}
      value={values[k]??""} onChange={e=>{const v=e.currentTarget.value;setValues(old=>({...old,[k]:v}))}}/>
    </label>)}</div>
    <p className="sim-research-hint">조건은 등록 후 변경할 수 없습니다. 연구를 등록해도 성과 검증이나 운영 전략 변경이 자동으로 실행되지 않습니다.</p>
    <button className="sim-primary" type="submit" disabled={busy||remove.length===0||remove.length>=keys.length||!hypothesis.trim()||fields.some(([k])=>!values[k])}>{busy?"등록 중…":"연구 조건 고정"}</button>
   </form></details>}
  </>}
 </details>
}
