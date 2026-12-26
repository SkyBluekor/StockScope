import { profitOutlook, realizedNet, type ProfitEstimate } from "./profitOutlook.ts";
import type { StockChartResponse } from "./api";
import { forecast, horizons, type Horizon, type PriceBasis } from "./priceOutlook.ts";

export type Prediction = {
  code: string; market: PriceBasis["market"]; date: string; days: Horizon;
  price: number; estimate: number; low: number; high: number; saved: number;
  actual?: number; end?: string; excluded?: string;
  profit?: ProfitEstimate;
  net?: number;
};
const key = "stockscope.outlook.median.v1";
const positive = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0;

export function readPredictions(): Prediction[] {
  const data = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(data) || data.some(p=>!p || !["KOSPI","KOSDAQ"].includes(p.market)
    || !/^\d{6}$/.test(p.code) || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)
    || !horizons.includes(p.days) || ![p.price,p.estimate,p.low,p.high,p.saved].every(positive)
    || (p.actual!==undefined && (!positive(p.actual) || typeof p.end!=="string"))
    || (p.profit!==undefined && (!p.profit || !["trend","frequency"].includes(p.profit.method)
      || ![p.profit.probability,p.profit.baseline].every(x=>Number.isFinite(x) && x>=0 && x<=1)
      || !Number.isFinite(p.profit.fee) || p.profit.fee<0 || p.profit.fee>5))
    || (p.net!==undefined && (!p.profit || !p.actual || !Number.isFinite(p.net)))
    || (p.excluded!==undefined && typeof p.excluded!=="string"))) throw Error("기록 형식 확인 필요");
  return data;
}

export function score(p: Prediction, chart: StockChartResponse): Prediction {
  if (p.actual || p.excluded || chart.market !== p.market || chart.ticker !== p.code
    || chart.source !== "MARKET_STORE_CONFIRMED_EOD" || !Array.isArray(chart.session_breaks)) return p;
  const start = chart.bars.findIndex(b=>b.date===p.date);
  if (start<0) {
    const extended = chart.range === "3y";
    if (chart.bars.length >= (extended ? 756 : 252) && chart.bars[0].date > p.date)
      return {...p,excluded:extended ? "3년 조회 범위 초과" : "1년 조회 범위 초과"};
    return p;
  }
  const rows = chart.bars.slice(start, start+p.days+1);
  if (Number(rows[0].close)!==p.price) return {...p,excluded:"기준 종가 정정"};
  if (rows.length<=p.days) return p;
  if (rows.some((r,i)=>!positive(Number(r.close)) || (i>0 && (r.date<=rows[i-1].date || chart.session_breaks!.includes(r.date))))) return p;
  // Never credit a forecast created after the first subsequent session had begun.
  const opening = Date.parse(rows[1].date+"T09:00:00+09:00");
  if (!Number.isFinite(opening) || p.saved>=opening) return {...p,excluded:"뒤늦게 조회한 과거 자료"};
  const net=p.profit ? realizedNet(rows,p.profit.fee) : null;
  return {...p,actual:Number(rows[p.days].close),end:rows[p.days].date,...(net===null?{}:{net})};
}

export function record(chart: StockChartResponse, basis?: PriceBasis, closes?: number[], fee = .3) {
  const current = readPredictions();
  const list = current.map(p=>score(p,chart));
  let added = 0;
  if (basis && closes && basis.current_price && basis.data_date===chart.to_date
    && chart.market===basis.market && chart.ticker===basis.code && chart.source==="MARKET_STORE_CONFIRMED_EOD"
    && chart.bars[chart.bars.length-1]?.date===basis.data_date && Array.isArray(chart.session_breaks)) {
    for (const days of horizons) {
      if (list.some(p=>p.code===basis.code && p.market===basis.market && p.date===basis.data_date && p.days===days)) continue;
      const view=forecast(closes,days);
      if (!view) continue;
      const profit=profitOutlook(chart,basis,days,fee)?.estimate;
      list.unshift({...(profit ? {profit} : {}),market:basis.market,code:basis.code,date:basis.data_date,days,price:basis.current_price,
        saved:Date.now(),estimate:view.estimate,low:view.low,high:view.high});
      added++;
    }
  }
  if (added || list.some((p,i)=>p!==current[i])) localStorage.setItem(key,JSON.stringify(list));
  return list;
}

export function accuracy(rows: Prediction[]) {
  const scored = rows.filter(p=>p.actual && !p.excluded);
  if (!scored.length) return null;
  const mean=(f:(p: Prediction,actual:number)=>number)=>scored.reduce((sum,p)=>sum+f(p,p.actual!),0)*100/scored.length;
  return {count:scored.length, error:mean((p,y)=>Math.abs(p.estimate-y)/y), flat:mean((p,y)=>Math.abs(p.price-y)/y),
    direction:mean((p,y)=>Number(Math.sign(p.estimate-p.price)===Math.sign(y-p.price))),
    coverage:mean((p,y)=>Number(y>=p.low && y<=p.high))};
}


// Score one non-overlapping sequence per stock and horizon, oldest first.
// This is a sample of seen forecasts, not the return on a portfolio.
export function profitAccuracy(rows:Prediction[], days:Horizon) {
  const scored = rows.filter(p=>p.days===days && p.profit && !p.excluded && p.actual && p.end && p.net!==undefined)
    .sort((a,b)=>a.date.localeCompare(b.date));
  const through=new Map<string,string>();
  let count=0, predicted=0, wins=0, total=0, error=0, baseline=0;
  for (const row of scored) {
    const key=row.market+row.code;
    if (row.date < (through.get(key) ?? "")) continue;
    through.set(key,row.end!);
    const win=Number(row.net!>0);
    predicted+=row.profit!.probability;
    wins+=win;
    total+=row.net!;
    error+=(row.profit!.probability-win)**2;
    baseline+=(row.profit!.baseline-win)**2;
    count++;
  }
  return count ? {count,wins,average:total/count,predicted:100*predicted/count,
    actual:100*wins/count,error:error/count,baseline:baseline/count,overlap:scored.length-count} : null;
}
