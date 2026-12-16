import {useState} from "react";
import {getProductionSelectionPolicy,type ProductionSelectionPolicyStatus} from "../services/strategyGovernanceApi";
import StrategyResearchPanel from "./StrategyResearchPanel";
import "./recommendationPerformanceReview.css";

export default function RegisteredResearchWorkspace(){
 const [policy,setPolicy]=useState<ProductionSelectionPolicyStatus|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function open(){
  if(busy)return;setBusy(true);setError("");setPolicy(null);
  try{
   const p=await getProductionSelectionPolicy();
   if(p.policy_hash_valid!==true||typeof p.policy_hash!=="string"||!Array.isArray(p.operating_strategies)||
     !["ACTIVE_SELECTION_POLICY","ROLLBACK_FALLBACK","LEGACY_CURRENT_10_FALLBACK"].includes(p.policy_source))throw Error("현재 운영 기준선을 확인할 수 없습니다.");
   setPolicy(p);
  }catch(e){setError(e instanceof Error?e.message:"등록 연구 조회 실패");}finally{setBusy(false);}
 }
 return <section className="scanner-capture-journal paper-review paper-registered-research" aria-label="사전 등록 전략 연구">
  <header className="scanner-capture-journal-head"><div><strong>사전 등록 연구 및 미래 검증</strong><p>과거 탐색 비교와 별개로 고정한 연구 조건, 순차 검증 구간, 미래 관측 성과의 참고 검증 상태를 확인합니다.</p></div></header>
  <button type="button" className="paper-run" disabled={busy} onClick={()=>void open()}>{busy?"기준선 확인 중…":policy?"연구 기준 다시 확인":"사전 등록 연구 열기"}</button>
  {error&&<p role="alert">{error}</p>}
  {policy&&<StrategyResearchPanel key={policy.policy_hash} policy={policy} initialOpen/>}
 </section>;
}
