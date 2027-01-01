import type { StockChartBar, StockChartResponse } from "./api";
import { horizons, priceBreak, type Horizon, type PriceBasis } from "./priceOutlook.ts";

export const minimumBlocks = 20;
const trendDays = 20;
export const requiredProfitBars = (days:Horizon) => trendDays + minimumBlocks*days + 1;
const warmup = 12;
const priorWeight = 8;

export type ProfitEstimate = {
  method: "frequency" | "trend";
  probability: number;
  baseline: number;
  fee: number;
  expected?: number;
};

type Observation = { rising: boolean; net: number };
type Totals = { wins: number; count: number };

function add(bucket: Totals, win: number) {
  bucket.count++;
  bucket.wins += win;
}

// Compare a pooled rate and a partially pooled trend rate by scoring each
// prediction BEFORE adding that interval's outcome to either training set.
export function evaluateProfit(sample: Observation[], rising: boolean, fee: number) {
  const all = {wins:0,count:0};
  const up = {...all}, down = {...all};
  const losses: {base:number; trend:number}[] = [];
  let sum=0, loss=0, worst=Infinity, best=-Infinity, lossCount=0;
  function predict(direction:boolean) {
    const same = direction ? up : down;
    const base = (all.wins+1)/(all.count+2);
    const trend = (same.wins + priorWeight*base)/(same.count+priorWeight);
    return {base,trend,matched:same.count};
  }
  for (const row of sample) {
    const win = Number(row.net > 0);
    if (all.count >= warmup) {
      const {base,trend} = predict(row.rising);
      losses.push({base:(base-win)**2,trend:(trend-win)**2});
    }
    add(all,win);
    add(row.rising ? up : down,win);
    sum+=row.net;
    worst=Math.min(worst,row.net);
    best=Math.max(best,row.net);
    if (row.net<0) {loss+=row.net;lossCount++;}
  }
  const {base,trend,matched}=predict(rising);
  const averageLoss = (items:typeof losses, model:"base"|"trend") =>
    items.reduce((acc,item)=>acc+item[model],0)/items.length;
  const baseScore = losses.length ? averageLoss(losses,"base") : null;
  const trendScore = losses.length ? averageLoss(losses,"trend") : null;
  const recent = losses.slice(Math.floor(losses.length/2));
  // A one-sided sample cannot establish that the trend distinguishes outcomes.
  const useTrend = losses.length >= minimumBlocks && up.count >= 8 && down.count >= 8
    && all.wins>0 && all.wins<all.count
    && trendScore !== null && baseScore !== null && trendScore < baseScore
    && averageLoss(recent,"trend") < averageLoss(recent,"base");
  // Keep zero-return trades in the nonwinning group, just as in the event
  // probability. Use the same partial pooling for the size of each outcome.
  const meanFor = (win:boolean) => {
    const side = sample.filter(x => (x.net>0)===win);
    if (!side.length) return null;
    const pooled = side.reduce((total,x)=>total+x.net,0)/side.length;
    if (!useTrend) return pooled;
    const same = side.filter(x=>x.rising===rising);
    const weight = priorWeight * (win ? base : 1-base);
    return (same.reduce((total,x)=>total+x.net,0)+weight*pooled)/(same.length+weight);
  };
  const avgWin=meanFor(true), avgOther=meanFor(false);
  const probability=useTrend ? trend : base;
  const expected=avgWin===null || avgOther===null ? null : probability*avgWin+(1-probability)*avgOther;
  const estimate:ProfitEstimate|null = all.count < minimumBlocks ? null : {
    method:useTrend ? "trend" : "frequency", probability, ...(expected===null ? {} : {expected}),
    baseline:base, fee,
  };
  return {
    estimate, avgWin, avgOther, count:all.count, wins:all.wins, matched, trials:losses.length,
    withoutBest:all.count>1 ? (sum-best)/(all.count-1) : null,
    mean:all.count ? sum/all.count : null, worst:all.count ? worst : null,
    averageLoss:lossCount ? loss/lossCount : null, lossCount, baseScore, trendScore,
  };
}

function tradable(bar:StockChartBar) {
  const values=[Number(bar.open),Number(bar.close),Number(bar.volume)];
  return values.every(v=>Number.isFinite(v) && v>0);
}

// Costs are percentage points of the entry price, with no look-ahead to
// the next open when predicting. This is a fixed holding period, no stops.
export function realizedNet(rows:StockChartBar[], fee:number) {
  if (rows.length<2 || !Number.isFinite(fee) || fee<0 || fee>5
      || rows.some((r,i)=>!tradable(r) || (i>0 && priceBreak(Number(rows[i-1].close),r)))) return null;
  const entry=Number(rows[1].open), exit=Number(rows[rows.length-1].close);
  // Compute the difference before division so a fee-only break-even isn't a win.
  const net=((exit-entry)*10000-entry*Math.round(fee*100))/(entry*100);
  return Number.isFinite(net) ? net : null;
}

export function profitOutlook(chart:StockChartResponse, basis:PriceBasis, days:Horizon, fee:number) {
  if (!horizons.includes(days) || chart.market!==basis.market || chart.ticker!==basis.code
      || chart.source!=="MARKET_STORE_CONFIRMED_EOD" || !Array.isArray(chart.session_breaks)
      || !Number.isFinite(fee) || fee<0 || fee>5 || !Array.isArray(chart.bars)) return null;
  if (chart.bars.some(b=>!b || typeof b.date!=="string")) return null;
  const bars=chart.bars.filter(b=>b.date<=basis.data_date);
  const last=bars.length-1;
  if (last<trendDays || bars[last].date!==basis.data_date || Number(bars[last].close)!==basis.current_price) return null;
  const gaps=new Set(chart.session_breaks);
  // A session gap only removes windows crossing it, preserving valid earlier history.
  const continuous:number[]=[];
  for (let i=0;i<=last;i++) {
    const bar=bars[i],prev=bars[i-1];
    const time=Date.parse(bar.date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==bar.date
        || (prev && bar.date<=prev.date)) return null;
    const reset=!prev || gaps.has(bar.date) || time-Date.parse(prev.date)>10*86400000
      || priceBreak(Number(prev.close),bar);
    continuous.push(!tradable(bar) ? 0 : reset ? 1 : continuous[i-1]+1);
  }
  if (continuous[last] <= trendDays) return null;
  const rising=(i:number)=>Number(bars[i].close)>Number(bars[i-trendDays].close);
  const sample:Observation[]=[];
  const blocks=Math.floor((last-trendDays)/days);
  for (let i=last-blocks*days;i<last;i+=days) {
    if (continuous[i+days] <= trendDays+days) continue;
    const net=realizedNet(bars.slice(i,i+days+1),fee);
    if (net!==null) sample.push({rising:rising(i),net});
  }
  return {...evaluateProfit(sample,rising(last),fee), skipped:blocks-sample.length};
}

export type ProfitView = NonNullable<ReturnType<typeof profitOutlook>>;
