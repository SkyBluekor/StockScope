import {purchase} from "./priceOutlook.ts";
import type {ScannerCandidate} from "./api";

export const seedKey = "stockscope.scanner.seed.v1";
export const splits = [1, 2, 3, 5, 10];
export const reserves = [0, 10, 20, 30, 50];
export const costRates = [0, 0.1, 0.2, 0.3, 0.5, 1];
export type Budget = { amount: string; slots: number; reserve: number; fee: number };
export const empty: Budget = { amount: "", slots: 1, reserve: 0, fee: .3 };

export function seedPlan(value: Budget) {
  if (!value || typeof value.amount !== "string" || !/^[1-9]\d{0,14}$/.test(value.amount)
    || !splits.includes(value.slots) || !reserves.includes(value.reserve) || !costRates.includes(value.fee)) return null;
  const amount = Number(value.amount);
  const capital = Number(BigInt(amount) * BigInt(100 - value.reserve) / 100n);
  const cap = Math.floor(capital / value.slots);
  return cap > 0 ? { ...value, capital, cap, cash: amount - capital } : null;
}

export function readBudget(): Budget {
  try {
    const value = { ...empty, ...JSON.parse(localStorage.getItem(seedKey) ?? "null") };
    if (seedPlan(value)) return value;
  } catch { /* optional local settings */ }
  return empty;
}

export function performanceSeed() {
  const settings = seedPlan(readBudget());
  if (!settings || settings.capital > 100000000) return null;
  return {
    initial_capital_won: settings.capital, position_limit: settings.slots,
    round_trip_cost_pct: settings.fee, purchase_budget_won: settings.cap,
  };
}

export function allocate(rows: ScannerCandidate[], budget: Budget, held: Set<string>, date: string, lossLimit?: number) {
  const settings = seedPlan(budget);
  if (!settings) return null;
  if (lossLimit !== undefined && (!Number.isSafeInteger(lossLimit) || lossLimit < 0)) return null;
  const {cap, slots, fee} = settings;
  const used = new Set(held);
  const positions = [];
  let cash = Number(settings.amount);
  for (const row of rows) {
    if (positions.length === slots) break;
    const price = row.current_price;
    const risk = row.entry_risk_guide?.risk;
    const stop = risk?.display_invalidation_price ?? risk?.invalidation_price;
    const target = risk?.display_target1_price ?? risk?.target1_price;
    const second = risk?.display_target2_price ?? risk?.target2_price;
    if (row.data_date !== date || used.has(row.code) || row.action !== "ENTRY_CANDIDATE"
        || row.candidate_state !== "READY" || row.risk.warning !== false
        || row.entry_risk_guide?.action?.status !== "ENTRY_CANDIDATE"
        || row.priority?.tier === "RISK_HOLD" || row.priority?.tier === "LOW_PRIORITY"
        || !risk?.available || risk.status !== "READY" || risk.reference_only !== false
        || ["INVALID", "WARNING"].includes(row.entry_risk_guide?.price_consistency?.status ?? "")
        || !price || !Number.isSafeInteger(price) || price <= 0
        || !stop || !Number.isFinite(stop) || stop <= 0 || stop >= price
        || !target || !Number.isFinite(target) || target <= price) continue;
    // Round the stop distance up to a won before sizing. The aggregate
    // round-trip fee is reserved once by purchase(), including fractional won.
    let maxShares: number | undefined;
    if (lossLimit !== undefined) {
      const riskBp = BigInt(Math.ceil(price - stop)) * 10000n + BigInt(price) * BigInt(Math.round(fee * 100));
      maxShares = Number(BigInt(lossLimit) * 10000n / riskBp);
    }
    const order = purchase(cap, price, fee, maxShares);
    if (!order) continue;
    const {shares,cost,remaining} = order;
    const fees = cap - remaining - cost;
    const pnl = (exit: number) => Math.round((exit - price) * shares - fees);
    const target2 = second && Number.isFinite(second) && second > target ? second : null;
    positions.push({row, price, shares, cost, fees, stop, target, target2,
      loss:pnl(stop), gain:pnl(target), gain2:target2 === null ? null : pnl(target2)});
    cash -= cost + fees;
    used.add(row.code);
  }
  return {positions, cash, cost:positions.reduce((n,p)=>n+p.cost,0),
    fees:positions.reduce((n,p)=>n+p.fees,0), loss:positions.reduce((n,p)=>n+p.loss,0),
    gain:positions.reduce((n,p)=>n+p.gain,0)};
}

export type Allocation = NonNullable<ReturnType<typeof allocate>>;
export type Position = Allocation["positions"][number];

// Only restore the display projection after the server has validated its own cache.
export function restoreExploration(next: import("./api").ScannerResponse, previous?: import("./api").ScannerResponse | null) {
  if (!next.scanner_cache_hit || next.exploration_rows || next.partial_data || !previous?.exploration_rows
    || previous.partial_data || !next.input_fingerprint?.id || !next.generated_at
    || next.input_fingerprint.id !== previous.input_fingerprint?.id
    || next.market_scope !== previous.market_scope || next.version !== previous.version
    || next.requested_as_of !== previous.requested_as_of || next.generated_at !== previous.generated_at
    || !next.strategy_selection_policy?.policy_hash
    || next.strategy_selection_policy.policy_hash !== previous.strategy_selection_policy?.policy_hash) return next;
  const ids = (r: typeof next) => [...r.candidates, ...r.more_candidates].map(c => [c.market,c.code,c.data_date,c.current_price,c.strategy]);
  return JSON.stringify(ids(next)) === JSON.stringify(ids(previous))
    ? {...next, exploration_rows:previous.exploration_rows} : next;
}
