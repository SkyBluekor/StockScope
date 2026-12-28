import type { ExplorationRow, ScannerCandidate, ScannerResponse, StockQuoteResponse } from "../services/api";
import type { JevStockChoicePreview } from "../services/jevApi";
import { purchase } from "../services/priceOutlook.ts";
import { assessPriceRule } from "./scannerDecisionPresentation.ts";

export const PAGE_SIZE = 18;
export const TTL = 15000;
export type Source = {stock: ExplorationRow; candidate?: ScannerCandidate; sample?: number};
export type Reading = {source: Source; quote: StockQuoteResponse};
export function screenPool(scan: ScannerResponse) {
  const pool: Source[] = [];
  const seen = new Set<string>();
  function include(source: Source) {
    const {market,code} = source.stock;
    if (!["KOSPI","KOSDAQ"].includes(market) || !/^\d{6}$/.test(code) ||
        (scan.market_scope !== "ALL" && market !== scan.market_scope) || seen.has(code)) return;
    seen.add(code);
    pool.push(source);
  }
  const base = [...scan.candidates,...scan.more_candidates];
  // Reserve space for discoveries even when the original shortlist is long.
  base.slice(0,8).forEach((stock,sample)=>include({stock,candidate:stock,sample}));
  const extra = scan.expanded_review?.candidates ?? [];
  extra.slice(0,5).forEach(stock=>include({stock,candidate:stock}));
  scan.exploration_rows?.slice(0,5).forEach(stock=>include({stock}));
  base.slice(8).forEach((stock,i)=>include({stock,candidate:stock,sample:i+8}));
  extra.slice(5).forEach(stock=>include({stock,candidate:stock}));
  scan.exploration_rows?.slice(5).forEach(stock=>include({stock}));
  return pool;
}

export function usableQuote(s: ExplorationRow, q: StockQuoteResponse, now: number) {
  const age = now - Date.parse(q.received_at);
  const tradeAge = q.provider_timestamp == null ? age : now - Date.parse(q.provider_timestamp);
  return q.ticker===s.code && q.market===s.market && q.resource_key===s.market+":"+s.code &&
    q.provider==="KIS" && q.mode==="SNAPSHOT" && q.venue==="INTEGRATED" && q.environment==="real" &&
    Number.isSafeInteger(Number(q.current_price)) && Number(q.current_price)>0 &&
    age>=-2000 && age<TTL && tradeAge>=-2000 && tradeAge<TTL &&
    q.delivery?.cache_age_ms>=0 && q.delivery.cache_age_ms<TTL;
}

export function compareNow({source,quote}: Reading, cap: number|null, fee: number) {
  const price=Number(quote.current_price);
  const {stock,candidate:c}=source;
  const rule=c?.entry_risk_guide?.price_rule ?? stock.price_check?.rule;
  const risk=c?.entry_risk_guide?.risk;
  const stop=risk?.invalidation_price ?? stock.price_check?.stop;
  const target=risk?.target1_price ?? stock.price_check?.target;
  const condition=assessPriceRule(rule,price);
  const was=assessPriceRule(rule,stock.current_price);
  const blocked=c?.action==="NO_TRADE" || c?.priority?.tier==="RISK_HOLD" || c?.risk.warning ||
    c?.entry_risk_guide?.action?.status==="RISK_BLOCKED" || stock.price_check?.blocked;
  const [group,label] = blocked ? [4,"위험 보류"]
    : stop && price<=stop ? [4,"손절 기준 이하 · 보류"]
    : target && price>=target ? [4,"목표 도달 · 재평가"]
    : condition.state==="OUT_OF_RANGE" ? [3,"가격대 밖 · 대기"]
    : condition.state==="UNKNOWN" ? [2,"가격 조건 확인 필요"]
    : was.state==="OUT_OF_RANGE" ? [0,"새로 범위 진입 · 재검토"]
    : [1,"가격 조건 충족 · 재검토"];
  const fit=cap===null ? null : purchase(cap,price,fee);
  return {source,quote,price,group:Number(group),label,condition,fit,over:cap!==null && !fit};
}

// A saved Choice answers which aspect of the author's thesis to check.
// Derive the corresponding facts here, without sending the quotes to Jev.
export function reviewHint(view: JevStockChoicePreview, capture: string, source: Source,
                           check: ReturnType<typeof compareNow>) {
  const id=view.candidate, saved=view.latest_review, c=source.candidate;
  if (!c || !saved || saved.status!=="VALID" || !id?.snapshot_hash ||
      id.capture_id!==capture || id.sample_index!==source.sample || id.market!==c.market || id.ticker!==c.code ||
      saved.snapshot_hash!==id.snapshot_hash || saved.canonical_capture_id!==capture ||
      saved.sample_index!==source.sample || saved.market!==c.market || saved.ticker!==c.code ||
      (view.preview && saved.review_identity!==view.preview.review_identity)) return null;
  switch (saved.priority_choice) {
    case "CHECK_MISSING_EVIDENCE":
      return "근거 확인 · " + (c.historical_evidence?.sample_sufficient
        ? "분석 당시 미충족 조건 "+c.conditions.missing+"개" : "과거 검증 표본 부족 또는 미확인");
    case "CHECK_CONFLICTING_SIGNALS":
      return "신호 대조 · 분석 당시 "+c.action_label+" / 조회가 "+check.label;
    case "CHECK_RISK_CONTEXT": {
      const stop=c.entry_risk_guide?.risk.invalidation_price;
      return "위험 확인 · "+(stop && stop>0 ? "손절 기준 대비 "+((check.price/stop-1)*100).toFixed(2)+"%" : "손절 기준 미확인");
    }
    case "NO_DISTINCT_REVIEW_PRIORITY": return "별도 확인 우선순위 없음";
    default: return null;
  }
}

export type Membership = Record<string,string[]>;
export function strongGroups(readings: Reading[], members: Membership) {
  const groups=new Map<string,{codes:Set<string>;rates:number[]}>();
  for(const {quote:q} of readings) {
    if (!q.change_rate?.trim() || !Number.isFinite(Number(q.change_rate)) || !(Number(q.accumulated_volume)>0)) continue;
    const keys=(members[q.ticker]??[]).map(name=>"테마 · "+name);
    if (q.industry) keys.push("업종 · "+q.industry);
    for(const key of keys) {
      const group=groups.get(key)??{codes:new Set<string>(),rates:[] as number[]};
      if (group.codes.has(q.ticker)) continue;
      group.codes.add(q.ticker);
      group.rates.push(Number(q.change_rate));
      groups.set(key,group);
    }
  }
  return Array.from(groups,([key,{rates,codes}])=>{
    rates.sort((a,b)=>a-b);
    const n=rates.length;
    const median=(rates[Math.floor((n-1)/2)]+rates[Math.floor(n/2)])/2;
    return {key,codes,median,up:rates.filter(r=>r>0).length,n};
  }).filter(g=>g.n>=3 && g.up*3>=g.n*2 && g.median>0)
    .sort((a,b)=>b.median-a.median || b.n-a.n);
}
