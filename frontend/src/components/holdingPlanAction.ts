import { targetTick } from "./targetFlow.ts";
import type { HoldingManagementPlan } from "../services/holdingsApi";

const level = (s: string | null) => {
  const n = Number(s);
  return s && /^\d+(\.\d+)?$/.test(s) && n > 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
};

export type PlanObservation = {
  closed?: boolean;
  quantity?: number;
  // Only a verified valuation of this position and active plan may confirm a close.
  confirmedPrice?: string | null;
  reduction?: "EXIT"|"REDUCE";
};

export function holdingPlanAction(plan: HoldingManagementPlan, current: string, conflict: boolean,
                                  observation: PlanObservation = {}) {
  const hold = (reason: string) => ({ priority: 1, title: "자료 확인 필요", reason });
  const price = level(current), stop = level(plan.stop_price);
  if (!price || !stop) return hold("시세와 손절가를 다시 확인하세요.");
  const gap = price - stop;
  const amount = Math.abs(gap).toLocaleString("ko-KR", {maximumFractionDigits: 2}) + "원";
  const distance = gap === 0 ? "손절가 일치" : gap < 0 ? "손절가보다 " + amount + " 낮음"
    : "손절까지 " + amount + " (" + (gap / price * 100).toFixed(2) + "%)";
  const eod = plan.confirmation_policy === "EOD_CONFIRMED";
  const close = eod ? level(observation.confirmedPrice ?? null) : null;
  const single = observation.quantity===1;
  const when = observation.closed ? "다음 거래 전 " : "";
  const basis = eod ? " · 확정 종가 기준" : "";
  const first = level(plan.target1_price), second = level(plan.target2_price);
  if (close && close<=stop) {
    return {priority:0,title:when+"매도 검토 · 종가가 손절가 이하",
      reason:"확정 종가 "+close.toLocaleString("ko-KR")+"원 · "+distance+" · 잔여 수량 확인"};
  }
  if (gap <= 0) {
    if (!eod) return {priority:0,title:"손절가 도달 · 매도 조건 확인",reason:distance+" · 계획의 판정 기준 확인 필요"};
    if (close) return {priority:0,title:"손절선 이탈 · 관망",
      reason:distance+" · 확정 종가는 손절가 위, 추가 매수 보류"};
    return {priority:0,title:(gap<0?"손절선 이탈":"손절가 도달")+" · 매도 준비",
      reason:distance+" · 종가 확인 대기 · 손절가 이하면 매도 검토, 위면 관망"};
  }
  if ((plan.target1_price != null && (!first || first <= stop)) ||
      (plan.target2_price != null && (!second || second <= (first ?? stop))))
    return hold(distance + " · 목표가를 다시 설정하세요.");
  if (conflict) return {priority:1,title:"계획 충돌 · 기존 손절가 확인",
    reason:distance+" · 새 계획 적용 보류"};
  if (observation.reduction) return {priority:1,title:when+(observation.reduction==="EXIT" || single?"매도 검토":"일부 매도 검토"),
    reason:"확정 판단과 잔여 수량 확인 · "+distance};
  // A later quote crossing another level must not replace the confirmed target.
  if (close && first && close>=first) {
    const last=second!=null && close>=second;
    return {priority:2,title:single?(last?"2차":"1차")+" 목표 확인 · 1주 매도 검토":last?"2차 목표 확인 · 잔여분 매도 검토":"1차 목표 확인 · 분할 매도 검토",
      reason:"확정 종가 "+close.toLocaleString("ko-KR")+"원 · 이미 매도한 수량 확인"};
  }
  const target = second && price>=second ? second : first && price>=first ? first : null;
  if (target) {
    const last=target===second;
    return {priority:2,title:(last?"2차":"1차")+" 목표 도달 · "+(close?"관망":"익절 준비"),
      reason:close?"종가는 목표 아래 · 다음 거래가 확인":eod?
        "확정 종가가 목표 이상이면 "+(single?"1주":last?"잔여분":"일부")+" 매도 검토":
        "목표가 판정 조건과 잔여 수량 확인"};
  }
  if (gap / price <= 0.01) return {priority:1,title:"손절가 근접 · 관망",
    reason:distance + basis + " · 가격 알림 확인"};
  return {priority:3,title:"보유 유지 · 관망",reason:distance+(first?" · "+targetTick(first).toLocaleString("ko-KR")+"원부터 재평가":" · 목표가 설정 필요")};
}
