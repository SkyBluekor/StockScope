import { useState } from "react";
import { performanceSeed } from "../services/seedPlan";
import { purchase } from "../services/priceOutlook";

// The paper API accepts principal only. Keep legacy manual principal inputs
// unchanged, and reserve round-trip costs when importing an all-in seed cap.
export function useReviewBudget() {
  const [seed] = useState(performanceSeed);
  const [budget,setBudget] = useState(String(seed?.purchase_budget_won ?? 1000000));
  const [cost,setCost] = useState(String(seed?.round_trip_cost_pct ?? .3));
  const cap = Number(budget), fee = Number(cost);
  const amount = seed ? (purchase(cap,1,fee)?.cost ?? 0) : cap;
  const valid = budget.trim() !== "" && cost.trim() !== "" && Number.isInteger(cap)
    && cap >= 1 && cap <= 100000000 && amount >= 1 && Number.isFinite(fee) && fee >= 0 && fee <= 5
    && (!seed || Math.abs(fee*100 - Math.round(fee*100)) < 1e-8);
  function input(busy:boolean, label = "종목당 가상 원금") {
    return <label>{seed ? "종목당 한도 (비용 포함)" : label}
      <input type="number" min="1" max="100000000" value={budget} disabled={busy}
        aria-label={seed ? "종목당 한도 (비용 포함)" : label} onChange={e=>setBudget(e.target.value)}/>
      {seed && (valid ? <small>매수원금 최대 {amount.toLocaleString("ko-KR")}원</small>
        : <small role="alert">한도와 비용을 확인하세요. 비용은 소수 둘째 자리까지 입력해 주세요.</small>)}
    </label>;
  }
  return {cost,setCost,amount,fee,valid,input};
}
