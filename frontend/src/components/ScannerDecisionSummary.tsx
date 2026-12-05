import { useEffect, useState } from "react";
import {
  fetchScannerMacroRateReference,
  fetchScannerDjiLocalReference,
  type ScannerMacroRateReference,
  type ScannerDjiLocalReference,
} from "../services/api";
import { scannerMacroRatePresentation } from "./scannerMacroRateReference";
import { scannerDjiLocalPresentation } from "./scannerDjiLocalReference";
import type { ScannerCandidate } from "../services/api";
import { beginnerCandidatePresentation, compactCandidateStatus } from "./scannerDecisionPresentation";
import { scannerQuoteTruth, type ScannerQuoteSnapshot } from "./scannerQuoteTruth";
import ScannerPriorRiskRecheck from "./ScannerPriorRiskCard";

type Props = {
  candidate: ScannerCandidate;
  quoteSnapshot: ScannerQuoteSnapshot;
  onOpenPriceTab: () => void;
};

export default function ScannerDecisionSummary({ candidate, quoteSnapshot, onOpenPriceTab }: Props) {
  const macroIdentity = candidate.market + ":" + candidate.code + ":" + candidate.data_date;
  const [macro, setMacro] = useState<{
    identity: string;
    state: "LOADING" | "READY" | "UNAVAILABLE";
    value: ScannerMacroRateReference | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setMacro({ identity: macroIdentity, state: "LOADING", value: null });
    void fetchScannerMacroRateReference(controller.signal)
      .then(value => {
        if (!controller.signal.aborted) {
          setMacro({ identity: macroIdentity, state: "READY", value });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMacro({ identity: macroIdentity, state: "UNAVAILABLE", value: null });
        }
      });
    return () => controller.abort();
  }, [macroIdentity]);
  const [dji, setDji] = useState<{
    identity: string;
    state: "LOADING" | "READY" | "UNAVAILABLE";
    value: ScannerDjiLocalReference | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setDji({ identity: macroIdentity, state: "LOADING", value: null });
    void fetchScannerDjiLocalReference(controller.signal)
      .then(value => {
        if (!controller.signal.aborted) {
          setDji({ identity: macroIdentity, state: "READY", value });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDji({ identity: macroIdentity, state: "UNAVAILABLE", value: null });
        }
      });
    return () => controller.abort();
  }, [macroIdentity]);
  const djiForCandidate = dji?.identity === macroIdentity ? dji : null;
  const djiView = scannerDjiLocalPresentation(
    djiForCandidate?.state === "READY" ? djiForCandidate.value : null,
    candidate.data_date,
  );
  const macroForCandidate = macro?.identity === macroIdentity ? macro : null;
  const macroView = scannerMacroRatePresentation(
    macroForCandidate?.state === "READY" ? macroForCandidate.value : null,
    candidate.data_date,
  );
  const view = beginnerCandidatePresentation(candidate);
  const quote = scannerQuoteTruth(candidate, quoteSnapshot);
  const quoteAvailable = quoteSnapshot.quote !== null && !quoteSnapshot.loading
    && !quoteSnapshot.error && quote.state !== "ERROR";
  const keepAsOfNextStep = candidate.risk.warning
    || candidate.priority?.tier === "RISK_HOLD"
    || candidate.entry_risk_guide?.action.status === "RISK_BLOCKED"
    || candidate.action === "NO_TRADE"
    || candidate.priority?.tier === "LOW_PRIORITY"
    || candidate.conditions.missing > 0;
  const quoteStatus = quote.state === "NOT_CHECKED" ? "현재 가격 미확인 · 지금 진입 판단 불가"
    : quote.state === "CHECKING" ? "새 시세 확인 중 · 진입 판단 보류"
    : quote.state === "ERROR" ? "새 시세 확인 실패 · 현재 진입 판단 보류"
    : quote.state === "OUT_OF_RANGE" ? "새 가격이 분석일 참고 범위 밖 · 재검증 필요"
    : quote.state === "IN_RANGE" ? "당시 가격 범위 안 · 현재 전략·위험 재검증 전"
    : "현재 가격 조건 미확인 · 진입 판단 보류";
  return (
    <section className="scanner-ux-decision scanner-ux2-decision scanner-r03-decision" aria-label="선택한 종목의 쉬운 판단">
      <div className="scanner-r03-verdict">
        <small>분석일 판단</small>
        <strong>{compactCandidateStatus(candidate)}</strong>
        <span className="scanner-r03-condition-count">{candidate.conditions.total > 0 ? candidate.conditions.passed + "/" + candidate.conditions.total + " 조건 충족" : "조건 수 미확인"}</span>
      </div>
      <div className="scanner-s30-quote-hold" role="status">
        <strong>{quoteStatus}</strong>
        {quoteAvailable && <small>{quote.priceLabel} · {quote.freshnessLabel} · {quote.marketLabel}</small>}
        <button type="button" className="scanner-r03-text-action" onClick={onOpenPriceTab}>전략·가격에서 시세 확인 →</button>
      </div>
      <div className="scanner-r03-key-reasons" aria-label="핵심 근거">
        <strong>핵심 근거</strong>
        {(candidate.priority?.strengths ?? []).slice(0,2).map((item,index)=><p key={index}>+ {item}</p>)}
        {keepAsOfNextStep || view.asOfPrice.state !== "IN_RANGE" ? <p className="scanner-r03-risk"><b>확인 필요</b> {view.caution}</p>
          : <p>분석 당시 가격 조건 충족 · 현재 재검증 필요</p>}
        {view.missingConditions[0] && <p><b>대표 미충족</b> {view.missingConditions[0].label}{view.missingConditions[0].current && " · 현재 " + view.missingConditions[0].current}{view.missingConditions[0].required && " · 필요 " + view.missingConditions[0].required}</p>}
        {!candidate.risk.warning && (candidate.priority?.penalties ?? []).length > 0 && <p className="scanner-r03-risk">{candidate.priority!.penalties[0]}</p>}
      </div>
      <ScannerPriorRiskRecheck candidate={candidate} snapshot={quoteSnapshot} onOpenPriceTab={onOpenPriceTab} compact />
      <details className="scanner-r03-disclosure">
        <summary>전체 판단 근거 및 다음 확인</summary>
        <h4>분석일 기준 · {view.headline}</h4>
        <p>{view.why}</p>
        {view.missingCount > 0 && <div className="scanner-ux4-missing" aria-label="미충족 전략 조건">
          <strong>미충족 조건 · {view.missingCount}개</strong>
          {view.missingConditions.length ? <ul>{view.missingConditions.map((condition, index)=><li key={condition.label+index}>
            <b>{condition.label}</b><span>{condition.current && <small>현재: {condition.current}</small>}{condition.required && <small>필요: {condition.required}</small>}</span>{condition.detail && <p>{condition.detail}</p>}
          </li>)}</ul> : <p>부족한 조건 {view.missingCount}개는 확인됐지만 상세 항목이 제공되지 않았어요. 전략·가격 탭에서 근거를 확인하세요.</p>}
          {view.missingConditions.length > 0 && view.missingConditions.length < view.missingCount && <small>전체 미충족 조건 중 제공된 대표 항목만 표시했어요.</small>}
        </div>}
        {(candidate.priority?.strengths ?? []).length > 2 && <ul>{candidate.priority!.strengths.slice(2).map((item,index)=><li key={index}>{item}</li>)}</ul>}
        <p>{view.caution}</p>
        <p className="scanner-ux5-next">{keepAsOfNextStep ? view.next : quote.nextStep}</p>
        <p>현재 전략·위험: 재검증 전 · 분석일 후보 순위는 변경되지 않았어요.</p>
      </details>
      <details className="scanner-r03-disclosure">
        <summary>해외 참고 자료 · 계산 미반영</summary>
        <section className="scanner-ux2-decision-why" aria-label="해외 금리 참고자료">
          <strong>해외 금리 · 현재 조회 참고</strong>
          <span>{!macroForCandidate || macroForCandidate.state === "LOADING" ? "미국 10년물 국채금리 저장자료 확인 중…" : macroView.headline}</span>
          {macroForCandidate?.state === "READY" && macroView.available && <small>{macroView.detail}</small>}
          <span aria-label="미국 다우존스 참고">{!djiForCandidate || djiForCandidate.state === "LOADING" ? "미국 다우존스 참고 자료 확인 중…" : djiView.headline}</span>
          {djiForCandidate?.state === "READY" && djiView.available && <small>{djiView.detail}</small>}
        </section>
        <p>국제 사건·공시, 미국 금리·다우존스 참고 값은 이 Scanner의 전략 점수나 진입 차단에 반영되지 않았습니다.</p>
      </details>
    </section>
  );
}
