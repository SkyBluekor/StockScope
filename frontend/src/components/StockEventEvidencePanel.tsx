import { useEffect, useRef, useState } from "react";
import { ApiError, fetchStockEventEvidence, type StockEventEvidenceItem, type StockEventEvidenceResponse } from "../services/api";
import "../stock-analysis.css";

function formatTimestamp(value: string | null | undefined) {
  if (!value) return "시각 정보 없음";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "시각 정보 없음";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function eventTypeLabel(value: string) {
  const labels: Record<string, string> = {
    RIGHTS_ISSUE: "유상증자",
    CONVERTIBLE_BOND: "전환사채",
    BW: "신주인수권부사채",
    CAPITAL_REDUCTION: "감자",
    MERGER: "합병",
    SPLIT: "분할",
    DISTRESS: "재무 위험",
    MAJOR_SHAREHOLDER: "주요주주",
    LARGE_CONTRACT: "대규모 계약",
    EARNINGS_CHANGE: "실적 변동",
    LITIGATION: "소송",
    TREASURY: "자사주",
    DIVIDEND: "배당",
  };
  return labels[value] ?? "이벤트 근거";
}

function relationLabel(value: string) {
  const labels: Record<string, string> = {
    DIRECT_COMPANY: "직접 관련",
    SUBSIDIARY: "자회사 관계",
    CUSTOMER: "고객사 관계",
    SUPPLIER: "공급사 관계",
    COMPETITOR: "경쟁사 관계",
    INDUSTRY: "업종 관련",
    POLICY_EXPOSURE: "정책 노출",
    MACRO_EXPOSURE: "시장 환경 관련",
  };
  return labels[value] ?? "관계 확인";
}

function sourceKindLabel(value: string) {
  if (value === "OPENDART_DISCLOSURE") return "OpenDART";
  return value.replace(/_/g, " ");
}

function qualityLabel(value: StockEventEvidenceItem["quality_state"]) {
  return value === "USABLE" ? "참고 가능" : "제한된 참고";
}

function eventEvidenceSummary(
  evidence: StockEventEvidenceResponse | null,
  loading: boolean,
  error: string | null,
) {
  if (loading && !evidence) return "이벤트 근거 확인 중 · 방향 예측 미제공";
  if (error) return "이벤트 근거 상태를 현재 확인하지 못했습니다 · 방향 예측 미제공";
  if (!evidence) return "검증된 이벤트 근거 없음 · 방향 예측 미제공";
  if (evidence.event_evidence.status === "EVIDENCE_BLOCKED") {
    return "무결성을 확인하지 못한 이벤트 근거는 참고에서 제외 · 방향 예측 미제공";
  }
  if (evidence.event_evidence.reference_count > 0) {
    return `참고 가능한 이벤트 근거 ${evidence.event_evidence.reference_count}건 · 방향 예측은 아직 미검증`;
  }
  return "검증된 이벤트 근거 없음 · 방향 예측 미제공";
}

function eventEvidenceDetail(
  evidence: StockEventEvidenceResponse | null,
  loading: boolean,
  error: string | null,
) {
  if (loading && !evidence) return "검증된 이벤트 근거 상태를 확인하고 있습니다.";
  if (error) return "이벤트 근거 상태를 현재 확인하지 못했습니다. 기존 종목 분석은 계속 이용할 수 있습니다.";
  if (!evidence || evidence.event_evidence.status === "NO_VALIDATED_EVIDENCE") {
    return "현재 이 종목에 연결된 검증 가능한 참고 근거가 없습니다.";
  }
  if (evidence.event_evidence.status === "EVIDENCE_BLOCKED") {
    return "무결성을 확인하지 못한 근거는 사용자 참고 정보에서 제외했습니다.";
  }
  if (evidence.event_evidence.status === "REFERENCE_LIMITED") {
    return "제한 조건이 있는 참고 근거만 확인됐습니다. 방향 판단이나 점수에는 사용하지 않습니다.";
  }
  return "검증된 범위에서 참고 가능한 이벤트 근거가 있습니다. Strategy·Scanner 점수에는 반영하지 않습니다.";
}

function valueValidationDetail(evidence: StockEventEvidenceResponse | null) {
  if (!evidence || evidence.value_validation.status === "NOT_EVALUATED") {
    return "이벤트 정보의 제품 증분 가치는 아직 실제 자료로 평가되지 않았습니다.";
  }
  switch (evidence.value_validation.status) {
    case "PASS":
      return "참고 정보로 연결할 수 있는 범위가 확인됐습니다. 주가 방향 예측 승인을 뜻하지 않습니다.";
    case "HOLD":
      return "현재 검증 기준에서는 연구·보류 상태입니다.";
    case "FAIL":
      return "현재 검증 범위에서는 추가적인 제품 가치를 확인하지 못했습니다.";
    case "BLOCKED":
      return "제품 가치 검증의 무결성 또는 입력 상태를 확인하지 못했습니다.";
    default:
      return "이벤트 정보의 제품 가치 상태를 확인할 수 없습니다.";
  }
}

export default function StockEventEvidencePanel({code,market}:{code:string;market:"KOSPI"|"KOSDAQ"}) {
  const [evidence,setEvidence]=useState<StockEventEvidenceResponse|null>(null);
  const [evidenceLoading,setEvidenceLoading]=useState(false);
  const [evidenceError,setEvidenceError]=useState<string|null>(null);
  const [refresh,setRefresh]=useState(0);
  const requestIdRef=useRef(0);
  useEffect(()=>{
    setEvidence(null);setEvidenceError(null);setEvidenceLoading(false);
    if(!code)return;
    const controller=new AbortController(),requestId=++requestIdRef.current;
    setEvidenceLoading(true);
    void fetchStockEventEvidence(code,market,{signal:controller.signal})
      .then(result=>{if(requestId===requestIdRef.current&&!controller.signal.aborted)setEvidence(result);})
      .catch((reason:unknown)=>{
        if(controller.signal.aborted||requestId!==requestIdRef.current)return;
        if(reason instanceof ApiError&&reason.code==="EVENT_EVIDENCE_SCHEMA_NOT_READY")setEvidenceError("이벤트 근거 기능 준비 중");
        else setEvidenceError("이벤트 근거 상태를 현재 확인하지 못했습니다.");
      }).finally(()=>{if(requestId===requestIdRef.current&&!controller.signal.aborted)setEvidenceLoading(false);});
    return ()=>controller.abort();
  },[code,market,refresh]);
  return <section className="stock-event-evidence-panel" aria-label="공시 및 이벤트 근거">
    <header className="stock-event-evidence-head"><div><h3>공시 및 이벤트 근거</h3><p>저장된 공식 자료의 검증 상태를 확인합니다.</p></div><button type="button" onClick={()=>setRefresh(v=>v+1)} disabled={evidenceLoading}>{evidenceLoading?"확인 중":"새로고침"}</button></header>
    <p className={`stock-event-evidence-state ${evidenceError?"error":""}`}>{eventEvidenceSummary(evidence,evidenceLoading,evidenceError)}</p>
    <details className="stock-event-evidence-details">
      <summary>이벤트 근거 범위 보기</summary>
      <div>
        <strong>검증된 이벤트 근거</strong>
        <p>{eventEvidenceDetail(evidence,evidenceLoading,evidenceError)}</p>
        {evidence&&evidence.event_evidence.items.length>0&&<ul className="stock-event-evidence-detail-list">
          {evidence.event_evidence.items.map((item,index)=><li key={`${item.event_type}-${item.assessment_as_of}-${index}`}>
            <b>{eventTypeLabel(item.event_type)} · {relationLabel(item.relation_type)}</b>
            <span>{item.source_kinds.map(sourceKindLabel).join(", ")} · 확인 {formatTimestamp(item.evidence_as_of)} · {qualityLabel(item.quality_state)}</span>
          </li>)}
        </ul>}
        <strong>제품 가치 검증</strong><p>{valueValidationDetail(evidence)}</p>
        <strong>방향 예측</strong><p>주가 방향 예측은 아직 검증되지 않아 제공하지 않습니다. 이벤트 근거가 있어도 예측·확률·Strategy 점수로 자동 변환하지 않습니다.</p>
      </div>
    </details>
  </section>;
}
