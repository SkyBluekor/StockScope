import type { SavedStrategyPlanMonitor, SavedStrategyPlanEvent } from "../services/api";

function won(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "미설정";
  return Math.round(value).toLocaleString("ko-KR") + "원";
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
function summary(plan: SavedStrategyPlanMonitor): string {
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
  return parts.join(" · ");
}
export default function StrategyPlanMonitor({ plan }: { plan?: SavedStrategyPlanMonitor }) {
  if (!plan) return <span className="scanner-strategy-muted">기준 정보 없음</span>;
  const simple = ["NOT_ENTRY_CANDIDATE", "INTEGRITY_NOT_VERIFIED", "MARKET_EVIDENCE_UNAVAILABLE", "PLAN_UNAVAILABLE", "AWAITING_MARKET_DATA"].includes(plan.status);
  if (simple) return <span className="scanner-strategy-muted">{summary(plan)}</span>;
  return (
    <details className="scanner-strategy-monitor">
      <summary>{summary(plan)}</summary>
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
      </div>
    </details>
  );
}
