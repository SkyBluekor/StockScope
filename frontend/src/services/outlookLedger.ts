import type { StockChartResponse } from "./api";
import { forecast, horizons, type Horizon, type PriceBasis } from "./priceOutlook.ts";

export type Prediction = {
  code: string; market: PriceBasis["market"]; date: string; days: Horizon;
  price: number; estimate: number; low: number; high: number; saved: number;
  actual?: number; end?: string; excluded?: string;
};
const key = "stockscope.outlook.median.v1";
const positive = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0;

export function readPredictions(): Prediction[] {
  const data = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(data) || data.some(p=>!p || !["KOSPI","KOSDAQ"].includes(p.market)
    || !/^\d{6}$/.test(p.code) || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)
    || !horizons.includes(p.days) || ![p.price,p.estimate,p.low,p.high,p.saved].every(positive)
    || (p.actual!==undefined && (!positive(p.actual) || typeof p.end!=="string"))
    || (p.excluded!==undefined && typeof p.excluded!=="string"))) throw Error("기록 형식 확인 필요");
  return data;
}

export function score(p: Prediction, chart: StockChartResponse): Prediction {
  if (p.actual || p.excluded || chart.market !== p.market || chart.ticker !== p.code
    || chart.source !== "MARKET_STORE_CONFIRMED_EOD" || !Array.isArray(chart.session_breaks)) return p;
  const start = chart.bars.findIndex(b=>b.date===p.date);
  if (start<0) {
    if (chart.bars.length >= 252 && chart.bars[0].date > p.date)
      return {...p,excluded:"1년 조회 범위 초과"};
    return p;
  }
  const rows = chart.bars.slice(start, start+p.days+1);
  if (Number(rows[0].close)!==p.price) return {...p,excluded:"기준 종가 정정"};
  if (rows.length<=p.days) return p;
  if (rows.some((r,i)=>!positive(Number(r.close)) || (i>0 && (r.date<=rows[i-1].date || chart.session_breaks!.includes(r.date))))) return p;
  // Never credit a forecast created after the first subsequent session had begun.
  const opening = Date.parse(rows[1].date+"T09:00:00+09:00");
  if (!Number.isFinite(opening) || p.saved>=opening) return {...p,excluded:"뒤늦게 조회한 과거 자료"};
  return {...p,actual:Number(rows[p.days].close),end:rows[p.days].date};
}

export function record(chart: StockChartResponse, basis?: PriceBasis, closes?: number[]) {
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
      list.unshift({market:basis.market,code:basis.code,date:basis.data_date,days,price:basis.current_price,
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
