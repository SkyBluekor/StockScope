import type { ScannerCandidate } from "./api";
import type { Horizon } from "./priceOutlook";
import type { ProfitView } from "./profitOutlook";
import { allocate, type Budget } from "./seedPlan.ts";

export type Estimates = Record<Horizon, ProfitView | null>;
export type Finding = Estimates | "failed" | "missing";
type Review = { row: ScannerCandidate; reason: string; floor: number; probability: number };

// A local, hypothetical allocation only. The scanner result and its recorded
// sample indexes, forecasts and original strategy order are never changed.
export function reviewProfit(finding?: Finding) {
  const hold = (reason: string) => ({ reason, floor: 0, probability: 0 });
  if (!finding) return hold("비교 중");
  if (finding === "failed") return hold("조회 실패");
  if (finding === "missing") return hold("시세 확인 필요");
  let floor = Infinity, probability = 1;
  for (const days of [5, 10] as const) {
    const view = finding[days];
    const expected = view?.estimate?.expected;
    if (expected === undefined || !Number.isFinite(expected) || !view?.estimate)
      return hold(`${days}일 근거 부족`);
    // Never approve an edge that rounds to 0.00% in the displayed comparison.
    if (expected < 0.005) return hold(`${days}일 기대수익 부족`);
    if (view.withoutBest === null || !Number.isFinite(view.withoutBest) || view.withoutBest < 0.005)
      return hold(`${days}일 최고 수익 제외 시 부족`);
    floor = Math.min(floor, expected, view.withoutBest);
    probability = Math.min(probability, view.estimate.probability);
  }
  return {reason: "", floor, probability};
}

export function screenAllocation(rows: ScannerCandidate[], findings: Map<ScannerCandidate, Finding>,
  budget: Budget, held: Set<string>, date: string, limit: number | undefined, excluded: Set<string>, entries: Set<ScannerCandidate>) {
  const reviews: Review[] = rows.map(row => {
    const test = reviewProfit(findings.get(row));
    // Run the same hard checks as final sizing, independently of profit rank.
    let reason = "";
    if (excluded.has(row.code)) reason = "직접 제외";
    else if (held.has(row.code)) reason = "이미 보유";
    else if (!entries.has(row)) reason = "진입 조건 미충족";
    else if (row.historical_evidence?.verified && row.historical_evidence.status === "WEAK")
      reason = "전략 근거 약함";
    else if (!allocate([row],budget,held,date)?.positions.length) reason = "진입·위험 조건 미충족";
    else if (limit !== undefined && !allocate([row],budget,held,date,limit)?.positions.length)
      reason = "손실 한도 초과";
    return {row, ...test, reason: reason || test.reason};
  });
  const pending = reviews.some(r => r.reason === "비교 중");
  const eligible = reviews.filter(r => !r.reason)
    .sort((a,b) => b.floor-a.floor || b.probability-a.probability);
  const ordered = [...eligible, ...reviews.filter(r => r.reason)];
  // Don't fill positions in network completion order, even momentarily.
  const plan = allocate(pending ? [] : eligible.map(r => r.row),budget,held,date,limit);
  const reasons = new Map(reviews.map(({row,reason}) => [row,reason || (pending ? "비교 중" :
    plan?.positions.some(p => p.row === row) ? "배분" : "추가 후보")]));
  return { pending, ordered, reasons, plan };
}
