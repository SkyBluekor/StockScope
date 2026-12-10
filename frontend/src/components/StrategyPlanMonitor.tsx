import { useEffect, useRef, useState } from "react";
import {
  getSavedCaptureVirtualExecution,
  type SavedStrategyPlanMonitor,
  type SavedStrategyPlanEvent,
  type SavedVirtualExecution,
} from "../services/api";

function won(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "미설정";
  return Math.round(value).toLocaleString("ko-KR") + "원";
}
function pct(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : "") + value.toFixed(2) + "%";
}
function dateText(value: string | null | undefined): string {
  if (!value) return "";
  return value.slice(0, 10);
}
function strategyPriceText(plan: SavedStrategyPlanMonitor): string {
  const rule = plan.entry_rule;
  if (!rule) return "전략 가격 기준 미저장";
  const label = rule.user_label || "전략 조건 가격";
  if (rule.kind === "RANGE") return label + " · " + won(rule.range_low) + " ~ " + won(rule.range_high);
  if (rule.kind === "ABOVE") return label + " · " + won(rule.trigger_price) + " 이상";
  if (rule.kind === "AT_OR_BELOW") return label + " · " + won(rule.trigger_price) + " 이하";
  return label + " · 기준 미설정";
}
function strategyConditionStatus(event: SavedStrategyPlanEvent | undefined): string {
  if (!event) return "판정 불가";
  switch (event.status) {
    case "TOUCHED": return "가격 기준 도달 · " + dateText(event.touch_date);
    case "NOT_TOUCHED": return "아직 미도달";
    case "NOT_COMPARABLE": return "가격 기준 미설정";
    case "AWAITING_DATA": return "관찰 대기";
    case "INCOMPLETE_DATA": return "가격 자료 일부 누락";
    default: return "판정 불가";
  }
}
function levelStatus(event: SavedStrategyPlanEvent | undefined): string {
  if (!event) return "판정 불가";
  switch (event.status) {
    case "TOUCHED": return "가격 도달 · " + dateText(event.touch_date);
    case "NOT_TOUCHED": return "미도달";
    case "NOT_COMPARABLE": return "기준 미설정";
    case "AWAITING_DATA": return "관찰 대기";
    case "INCOMPLETE_DATA": return "가격 자료 일부 누락";
    default: return "판정 불가";
  }
}
function reboundStatus(plan: SavedStrategyPlanMonitor): string {
  const rebound = plan.rebound_rule;
  if (!rebound?.available) return "이 전략에 별도 가격 확인 기준 없음";
  const status = rebound.status === "PASS" ? "추천 당시 통과" : rebound.status === "WARN" ? "추천 당시 미충족" : rebound.status;
  return status + (rebound.basis ? " · " + rebound.basis : "");
}
function policyLabel(policyId: string | undefined): string {
  switch (policyId) {
    case "TARGET1_FULL_EXIT": return "기존 1차 목표 전량 종료";
    case "ATR_TRAIL_1_5": return "2차 목표 후 ATR 1.5배 추적";
    case "ATR_TRAIL_2_0": return "2차 목표 후 ATR 2.0배 추적";
    case "ATR_TRAIL_2_5": return "2차 목표 후 ATR 2.5배 추적";
    case "MA20_TRAIL": return "2차 목표 후 MA20 추적";
    case "CONFIRMED_SWING_LOW_TRAIL": return "2차 목표 후 확정 Swing Low 추적";
    default: return policyId || "정책 정보 없음";
  }
}
function exitReasonLabel(reason: string | null | undefined): string {
  if (!reason) return "청산 사유 미확인";
  if (reason.startsWith("STOP")) return "손절 기준";
  if (reason.startsWith("TARGET_1")) return "1차 목표";
  if (reason.startsWith("TARGET_2")) return "2차 목표";
  if (reason === "TIME_EXIT" || reason === "END_OF_DATA" || reason === "PRODUCTION_HORIZON_EXIT") return "보유 기간 종료";
  return reason.replace(/_/g, " ");
}
function virtualSummary(execution?: SavedVirtualExecution): string | null {
  if (!execution) return null;
  if (execution.execution_status === "CLOSED") return "가상 청산 · " + exitReasonLabel(execution.exit_reason);
  if (execution.execution_status === "CENSORED") return "가상 진입 · 관찰 중";
  if (execution.execution_status === "RISK_PLAN_BLOCKED") return "가상 진입 보류";
  return null;
}
function executionReasonLabel(reason: string | null | undefined): string {
  switch (reason) {
    case "FROZEN_EXIT_POLICY_UNAVAILABLE": return "추천 당시 저장된 청산 정책이 없어 가상 실행을 하지 않았습니다.";
    case "INTEGRITY_NOT_VERIFIED": return "추천 원본의 무결성이 확인되지 않아 가상 실행을 보류했습니다.";
    case "MARKET_EVIDENCE_UNAVAILABLE": return "필요한 확정 일봉 자료가 없어 가상 실행을 보류했습니다.";
    case "EXECUTION_RESULT_MISSING": return "가상 실행 결과가 응답에 포함되지 않았습니다.";
    case "SAVED_STRATEGY_PLAN_PARITY_UNVERIFIED": return "현재 엔진의 전략 가격 기준이 추천 당시와 일치하는지 확인할 수 없어 시뮬레이션을 보류했습니다.";
    case "SIGNAL_PARITY_MISMATCH": return "현재 엔진으로 추천 당시 판단을 동일하게 재현하지 못해 시뮬레이션을 보류했습니다.";
    case "PRODUCTION_EXECUTION_UNAVAILABLE": return "가상 진입 시점의 위험 계획이 유효하지 않아 진입하지 않았습니다.";
    case "MARKET_DATA_CUTOFF": return "관찰 기간이 아직 끝나지 않아 가상 보유 상태입니다.";
    case "SCANNER_WAIT": return "추천 당시 Scanner 판단이 대기여서 가상 진입하지 않았습니다.";
    case "SCANNER_NO_TRADE":
    case "SCANNER_NOT_ENTRY_CANDIDATE": return "추천 당시 진입 후보가 아니어서 가상 진입하지 않았습니다.";
    case "SIGNAL_RECONSTRUCTION_FAILED":
    case "SIGNAL_SNAPSHOT_FAILED":
    case "SIGNAL_DATA_MISSING":
    case "SIGNAL_DATE_MISMATCH":
    case "STRATEGY_EVALUATION_MISSING":
      return "추천 당시 판단을 재구성할 수 없어 가상 실행을 보류했습니다.";
    default: return reason ? reason.replace(/_/g, " ") : "가상 실행 결과 없음";
  }
}
function virtualExecutionDetails(execution?: SavedVirtualExecution) {
  if (!execution || execution.execution_status === "NOT_EXECUTED") return null;
  const status = execution.execution_status;
  return (
    <div className="scanner-strategy-execution">
      <strong>가상 매매 재생</strong>
      {status === "CLOSED" || status === "CENSORED" ? (
        <>
          <div><span>가상 매수</span><strong>{dateText(execution.entry_date)} · {won(execution.entry_price)}</strong></div>
          {status === "CLOSED" ? (
            <div><span>가상 매도</span><strong>{dateText(execution.exit_date)} · {won(execution.exit_price)}</strong><small>{exitReasonLabel(execution.exit_reason)} · {execution.holding_days ?? "—"}거래일 보유</small></div>
          ) : (
            <div><span>현재 상태</span><strong>미청산 · {execution.holding_days ?? "—"}거래일 보유</strong><small>관찰 데이터가 더 쌓여야 종료 여부를 판정할 수 있습니다.</small></div>
          )}
          <div><span>가상 손절</span><strong>{won(execution.stop_price)}</strong></div>
          <div><span>가상 1차 목표</span><strong>{won(execution.target1_price)}</strong></div>
          <div><span>가상 2차 목표</span><strong>{won(execution.target2_price)}</strong></div>
          <div><span>{status === "CLOSED" ? "총수익률" : "평가변동"}</span><strong>{pct(status === "CLOSED" ? execution.gross_return_pct : execution.mark_gross_return_pct ?? execution.mark_return_pct)}</strong><small>비용 차감 전</small></div>
          <div><span>순수익률</span><strong>{execution.cost_assumption_status === "APPLIED" ? pct(status === "CLOSED" ? execution.net_return_pct : execution.mark_net_return_pct) : "미계산"}</strong><small>{execution.cost_assumption_status === "APPLIED" ? "명시된 비용 가정 반영" : "수수료·세금·슬리피지 가정이 없어 표시하지 않습니다."}</small></div>
        </>
      ) : (
        <p>{executionReasonLabel(execution.execution_reason)}</p>
      )}
      {(status === "CLOSED" || status === "CENSORED") && (
        <p className="scanner-strategy-footnote">
          저장된 청산 정책을 적용하고 다음 거래일 시가 매수를 가정한 시뮬레이션입니다. 실제 주문이나 계좌 체결 내역은 아닙니다.
          {execution.policy?.policy_id ? " 적용 정책: " + policyLabel(execution.policy.policy_id) + " · " + (execution.policy.policy_version || "") + "." : ""}
        </p>
      )}
    </div>
  );
}
function summary(plan: SavedStrategyPlanMonitor, execution?: SavedVirtualExecution): string {
  if (plan.status === "NOT_ENTRY_CANDIDATE") return "진입 후보 아님 · 참고 기록";
  if (plan.status === "INTEGRITY_NOT_VERIFIED") return "원본 근거 미검증";
  if (plan.status === "MARKET_EVIDENCE_UNAVAILABLE") return "시장 가격 자료 확인 불가";
  if (plan.status === "PLAN_UNAVAILABLE") return "당시 전략 가격 기준 미저장";
  if (plan.status === "AWAITING_MARKET_DATA") return "가격 관찰 대기";
  const parts = [strategyConditionStatus(plan.strategy_condition)];
  if (plan.same_day_stop_target_conflict) parts.push("목표·손절 같은 날 도달");
  else {
    if (plan.target1?.status === "TOUCHED") parts.push("1차 목표 도달");
    if (plan.target2?.status === "TOUCHED") parts.push("2차 목표 도달");
    if (plan.stop?.status === "TOUCHED") parts.push("손절 가격 도달");
  }
  if (plan.status === "PARTIAL_MARKET_DATA") parts.push("자료 일부 누락");
  const executionText = virtualSummary(execution);
  if (executionText) parts.push(executionText);
  return parts.join(" · ");
}
export default function StrategyPlanMonitor({
  plan, captureId, sampleIndex,
}: {
  plan?: SavedStrategyPlanMonitor;
  captureId?: string;
  sampleIndex?: number;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [execution, setExecution] = useState<SavedVirtualExecution | undefined>(undefined);
  const [executionLoading, setExecutionLoading] = useState(false);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const requestStarted = useRef(false);

  useEffect(() => {
    if (!isOpen || execution || requestStarted.current) return;
    if (!captureId || sampleIndex === undefined) {
      setExecutionError("저장된 추천 기록 식별자가 없어 가상 실행을 조회할 수 없습니다.");
      return;
    }
    let active = true;
    requestStarted.current = true;
    setExecutionLoading(true);
    setExecutionError(null);
    void getSavedCaptureVirtualExecution(captureId, sampleIndex)
      .then(reply => {
        if (!active) return;
        if (reply.virtual_execution) setExecution(reply.virtual_execution);
        else setExecutionError("가상 실행 결과를 받지 못했습니다. (" + reply.status + ")");
      })
      .catch(() => {
        if (!active) return;
        requestStarted.current = false;
        setExecutionError("가상 실행 결과를 불러오지 못했습니다. 다시 펼쳐 조회할 수 있습니다.");
      })
      .finally(() => {
        if (active) setExecutionLoading(false);
      });
    return () => {
      active = false;
      if (!execution) requestStarted.current = false;
    };
  }, [isOpen, execution, captureId, sampleIndex]);

  if (!plan) return <span className="scanner-strategy-muted">기준 정보 없음</span>;
  const simple = ["NOT_ENTRY_CANDIDATE", "INTEGRITY_NOT_VERIFIED", "MARKET_EVIDENCE_UNAVAILABLE", "PLAN_UNAVAILABLE", "AWAITING_MARKET_DATA"].includes(plan.status);
  if (simple) return <span className="scanner-strategy-muted">{summary(plan)}</span>;
  return (
    <details className="scanner-strategy-monitor" onToggle={event => setIsOpen(event.currentTarget.open)}>
      <summary>{summary(plan, execution)}</summary>
      <div className="scanner-strategy-monitor-body">
        <div><span>전략 조건 가격</span><strong>{strategyPriceText(plan)}</strong><small>{strategyConditionStatus(plan.strategy_condition)}</small></div>
        <div><span>반등 확인 기준</span><strong>{won(plan.rebound_rule?.trigger_price)}</strong><small>{reboundStatus(plan)}</small></div>
        <div><span>손절 무효화 가격</span><strong>{won(plan.stop_price)}</strong><small>{levelStatus(plan.stop)}</small></div>
        <div><span>1차 목표</span><strong>{won(plan.target1_price)}</strong><small>{levelStatus(plan.target1)}</small></div>
        <div><span>2차 목표</span><strong>{won(plan.target2_price)}</strong><small>{levelStatus(plan.target2)}</small></div>
        <p>
          추천일 종가 {won(plan.signal_close)} · 최근 확정 종가 {won(plan.latest_close)}
          {plan.latest_date ? " (" + dateText(plan.latest_date) + ")" : ""}
          {" · OHLC 확인 " + (plan.valid_ohlc_days ?? 0) + "/" + (plan.observed_trading_days ?? 0) + "거래일"}
        </p>
        {plan.same_day_stop_target_conflict && (
          <p className="scanner-strategy-warning">
            같은 거래일에 목표와 손절 가격이 모두 관측됐습니다. 일봉만으로 장중 체결 순서를 확정하지 않습니다.
          </p>
        )}
        <p className="scanner-strategy-footnote">
          전략 조건 가격은 매수 주문 가격이 아닙니다. 손절·목표 도달은 추천 당시 저장된 기준과 이후 확정 일봉의 고가·저가를 비교한 결과이며 실제 매수·매도 체결을 뜻하지 않습니다.
          {plan.risk_reference_only ? " 손절·목표 값은 참고용 위험 기준입니다." : " 손절·목표 값은 당시 진입 후보의 위험 기준입니다."}
          {plan.historical_policy?.label ? " 당시 청산 정책: " + plan.historical_policy.label + "." : ""}
        </p>
        {executionLoading && <p className="scanner-strategy-muted">가상 매매 기준을 계산하고 있습니다...</p>}
        {executionError && <p className="scanner-strategy-warning">{executionError}</p>}
        {virtualExecutionDetails(execution)}
      </div>
    </details>
  );
}
