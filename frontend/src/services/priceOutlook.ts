import type { StockChartBar, StockChartResponse } from "./api";

export function krxTickSize(price: number): number {
  const safePrice = Math.max(0, price);
  if (safePrice < 2_000) return 1;
  if (safePrice < 5_000) return 5;
  if (safePrice < 20_000) return 10;
  if (safePrice < 50_000) return 50;
  if (safePrice < 200_000) return 100;
  if (safePrice < 500_000) return 500;
  return 1_000;
}

// Display-only mapping: round in the direction preserving the original
// inequality for marketable KRX stock ticks. Raw model prices remain unchanged.
export function referenceTick(value:number|null|undefined,direction:"up"|"down"){
  if(value==null||!Number.isFinite(value)||value<=0)return null;
  const tick=krxTickSize(value);
  const rounded=(direction==="up"?Math.ceil(value/tick):Math.floor(value/tick))*tick;
  return rounded>0?rounded:null;
}

export type PriceBasis = {
  code: string;
  market: "KOSPI" | "KOSDAQ";
  data_date: string;
  current_price: number | null;
};

export function purchase(cap: number, price: number | null, fee = 0, maxShares = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(cap) || cap <= 0 || price === null
    || !Number.isSafeInteger(price) || price <= 0 || price > cap) return null;
  if (!Number.isSafeInteger(maxShares) || maxShares <= 0 || !Number.isFinite(fee) || fee < 0 || fee > 5) return null;
  // Use integral basis points, reserving the full round trip rounded up to a won.
  const bp = Math.round(fee * 100);
  const affordable = Number(BigInt(cap) * 10000n / (BigInt(price) * BigInt(10000 + bp)));
  const shares = Math.min(affordable, maxShares);
  if (!shares) return null;
  const cost = shares * price;
  const fees = Number((BigInt(cost) * BigInt(bp) + 9999n) / 10000n);
  return { shares, cost, remaining: cap - cost - fees };
}

export const horizons = [5, 10, 20] as const;
export type Horizon = typeof horizons[number];
export const minSamples = 8;

// The ledger also supports older, close-only quotes. Reject observed
// zero-volume sessions and unadjusted jumps for both kinds of score.
export function unusableSession(bar: StockChartBar) {
  return [bar.volume, bar.open, bar.close].some(value =>
    value !== undefined && (!Number.isFinite(Number(value)) || Number(value) <= 0));
}

export function priceBreak(previousClose: number, bar: StockChartBar) {
  return [bar.open, bar.close].some(value=>value!==undefined && Math.abs(Number(value)/previousClose-1)>.35);
}

// Cut off later rows before reading prices, including when viewing a restored scan.
export function confirmedCloses(chart: StockChartResponse, basis: PriceBasis): number[] | null {
  if (chart.source !== "MARKET_STORE_CONFIRMED_EOD" || chart.market !== basis.market
    || chart.ticker !== basis.code || !Array.isArray(chart.bars)) return null;
  const closes: number[] = [];
  let last = "";
  // Keep the existing median forecast on its original one-year window.
  const window = chart.range === "3y"
    ? chart.bars.filter(bar=>bar?.date<=basis.data_date).slice(-252) : chart.bars;
  for (const bar of window) {
    if (!bar || typeof bar.date !== "string") return null;
    if (bar.date > basis.data_date) continue;
    const time = Date.parse(bar.date);
    const close = Number(bar.close);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== bar.date
      || bar.date <= last || !Number.isFinite(close) || close <= 0
      || (last && time - Date.parse(last) > 10 * 86400000 && !chart.session_breaks?.includes(bar.date))) return null;
    const invalid = unusableSession(bar);
    if (invalid || chart.session_breaks?.includes(bar.date)
        || (closes.length && priceBreak(closes[closes.length-1], bar))) closes.length = 0;
    if (!invalid) closes.push(close);
    last = bar.date;
  }
  return last === basis.data_date && closes[closes.length - 1] === basis.current_price ? closes : null;
}

function quantile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = fraction * (sorted.length - 1);
  const lo = Math.floor(index);
  return sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo);
}

export function forecast(closes: number[], days: Horizon) {
  if (!horizons.includes(days) || closes.length < days * minSamples + 1
    || closes.some(value => !Number.isFinite(value) || value <= 0)) return null;
  const price = closes[closes.length - 1];
  const returns: number[] = [];
  let error = 0, flatError = 0;
  // Non-overlapping blocks ending exactly on the basis date, oldest first.
  for (let end = (closes.length - 1) % days + days; end < closes.length; end += days) {
    const ratio = closes[end] / closes[end - days];
    if (!Number.isFinite(ratio) || ratio <= 0) return null;
    // Walk forward. Predict each held-out block using only earlier, completed blocks.
    if (returns.length >= minSamples) {
      error += Math.abs(quantile(returns, .5) - ratio) / ratio;
      flatError += Math.abs(1 - ratio) / ratio;
    }
    returns.push(ratio);
  }
  const trials = returns.length - minSamples;
  const median = quantile(returns, .5);
  return {
    count: returns.length, trials,
    error: trials ? error * 100 / trials : null,
    flatError: trials ? flatError * 100 / trials : null,
    change: (median - 1) * 100,
    estimate: price * median,
    low: price * quantile(returns, .2), high: price * quantile(returns, .8),
  };
}
