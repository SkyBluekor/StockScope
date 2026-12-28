import type { HoldingManagementPlan } from "../services/holdingsApi";

const level = (s: string | null) => {
  const n = Number(s);
  return s && /^\d+(\.\d+)?$/.test(s) && n > 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
};

export function holdingPlanAction(plan: HoldingManagementPlan, current: string, conflict: boolean) {
  const hold = (reason: string) => ({ priority: 1, title: "판단 보류", reason });
  const price = level(current), stop = level(plan.stop_price);
  if (!price || !stop) return hold("시세와 손절가를 다시 확인하세요.");
  const gap = price - stop;
  const amount = Math.abs(gap).toLocaleString("ko-KR", {maximumFractionDigits: 2}) + "원";
  const distance = gap === 0 ? "손절가 일치" : gap < 0 ? "손절가보다 " + amount + " 낮음"
    : "손절까지 " + amount + " (" + (gap / price * 100).toFixed(2) + "%)";
  const basis = plan.confirmation_policy === "EOD_CONFIRMED" ? " · 확정 종가로 판정" : "";
  if (gap <= 0) return {priority: 0, title: "손절가 도달 · 손절 조건 확인",
    reason: distance + basis + " · 증권사 주문·체결 내역을 확인하세요."};
  const first = level(plan.target1_price), second = level(plan.target2_price);
  if ((plan.target1_price != null && (!first || first <= stop)) ||
      (plan.target2_price != null && (!second || second <= (first ?? stop))))
    return hold(distance + " · 목표가를 다시 설정하세요.");
  if (second && price >= second) return {priority: 2, title: "2차 목표 도달 · 잔여 물량 익절 검토", reason: distance + basis};
  if (first && price >= first) return {priority: 2, title: "1차 목표 도달 · 분할 익절 검토", reason: distance + basis};
  if (gap / price <= 0.01) return {priority: 1, title: "손절가 근접 · 감시 주문 확인",
    reason: distance + basis + " · 증권사 앱에서 감시 조건을 확인하세요."};
  if (conflict) return hold(distance + " · 관리 계획 재검토");
  return {priority: 3, title: "보유 관찰 · 매도 기준 미도달", reason: distance + " · 다음 기준에 가격 알림을 설정하세요."};
}
