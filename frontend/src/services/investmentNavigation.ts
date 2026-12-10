import type { HoldingStock, HoldingManagementResponse } from "./holdingsApi";

export type MarketScanRequest = { scope: "ALL" | "KOSPI" | "KOSDAQ"; referenceDate: string | null };
export type HoldingReviewReference = {
  market: "KOSPI" | "KOSDAQ";
  ticker: string;
  name: string;
  stockId: string;
  held: boolean;
  watched: boolean;
  capturedAt: string;
  analysis: null | {
    revision: string; date: string; strategy: string; action: string; risk: string;
    reference: string | null; stop: string | null; target1: string | null; target2: string | null;
  };
  plans: Array<{
    positionId: string; account: string; planId: string; version: number;
    appliedAt: string; stop: string; target1: string | null; target2: string | null;
  }>;
  plansKnown: boolean;
};

export function holdingReviewReference(stock: HoldingStock, management: HoldingManagementResponse | null): HoldingReviewReference | null {
  if ((stock.market !== "KOSPI" && stock.market !== "KOSDAQ") || !stock.ticker || !stock.stock_id) return null;
  const source = management && management.stock_id === stock.stock_id
    && management.market === stock.market && management.ticker === stock.ticker ? management : null;
  const positions = new Map(stock.positions.filter(p=>p.status === "OPEN").map(p=>[p.position_id,p]));
  const plans: HoldingReviewReference["plans"] = [];
  for (const item of source?.positions ?? []) {
    const position = positions.get(item.position_id);
    const plan = item.active_plan;
    if (!position || !plan || plan.position_id !== item.position_id) continue;
    plans.push({ positionId:item.position_id, account:position.account_name ?? position.provider,
      planId:plan.plan_id, version:plan.version, appliedAt:plan.applied_at,
      stop:plan.stop_price, target1:plan.target1_price, target2:plan.target2_price });
  }
  const a=stock.current_analysis;
  return {market:stock.market,ticker:stock.ticker,name:stock.name,stockId:stock.stock_id,
    held:stock.is_held,watched:stock.watch_enabled,capturedAt:new Date().toISOString(),
    analysis:a?{revision:a.revision_id,date:a.market_date,strategy:a.strategy_key,action:a.action_state,
      risk:a.risk_state,reference:a.reference_price,stop:a.stop_price,target1:a.target1_price,target2:a.target2_price}:null,
    plans,plansKnown:!!source && [...positions.keys()].every(id => {
      const rows = source.positions.filter(p=>p.position_id === id);
      return rows.length === 1 && (!rows[0].active_plan || rows[0].active_plan.position_id === id);
    })};
}

export function matchingHoldingReference(ref: HoldingReviewReference | null, market: string, ticker: string) {
  return ref?.market === market && ref.ticker === ticker ? ref : null;
}

export function marketScopeSwitchAllowed(busy: boolean, active: boolean) {
  return !busy && !active;
}
