import {reviewAction,type Finding} from "../services/candidateScreen.ts";
import {priceRisk} from "../services/decisionEvidence.ts";
import type { ExplorationRow, ScannerCandidate, ScannerResponse, StockQuoteResponse } from "../services/api";
import type { JevStockChoicePreview } from "../services/jevApi";
import { purchase,referenceTick } from "../services/priceOutlook.ts";
import { assessPriceRule } from "./scannerDecisionPresentation.ts";

export const PAGE_SIZE = 18;
export const TTL = 15000;
export type Source = {stock: ExplorationRow; candidate?: ScannerCandidate; sample?: number; independent?:{finding:Finding;policyHash:string}};
export type LiveReading = {source: Source; quote: StockQuoteResponse; close?:undefined; failed?: boolean};
export type CloseReading = {source: Source; quote: null; close:{price:number;date:string};failed?:boolean};
export type Reading = LiveReading | CloseReading;

// A saved KRX observation is not a fabricated KIS quote. No receipt, provider
// timestamp or volume is generated for it.
export function confirmedReading(source:Source, marketDay?:string):CloseReading|null {
  const price=source.stock.current_price,date=source.stock.data_date;
  if(price==null||!Number.isSafeInteger(price)||price<=0||!/^\d{4}-\d{2}-\d{2}$/.test(date)||
     (marketDay && date>marketDay))return null;
  return {source,quote:null,close:{price,date}};
}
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
  const expansion=scan.expanded_review;
  const extra = expansion?.candidates ?? [];
  const reserve = !scan.partial_data && expansion && !expansion.failed && !expansion.reserve?.failed ?
    expansion.reserve?.candidates.filter(row=>row.data_date===scan.requested_as_of && row.review_tier==="READY") ?? [] : [];
  extra.slice(0,5).forEach(stock=>include({stock,candidate:stock}));
  reserve.slice(0,5).forEach(stock=>include({stock,candidate:stock}));
  base.slice(8).forEach((stock,i)=>include({stock,candidate:stock,sample:i+8}));
  extra.slice(5).forEach(stock=>include({stock,candidate:stock}));
  reserve.slice(5).forEach(stock=>include({stock,candidate:stock}));
  scan.exploration_rows?.forEach(stock=>include({stock}));
  return pool;
}

export function quoteDeadline(q:StockQuoteResponse|null) {
  if(!q)return Infinity;
  return Math.min(Date.parse(q.received_at),Date.parse(q.provider_timestamp??q.received_at))+TTL;
}

export function usableQuote(s: ExplorationRow, q: StockQuoteResponse, now: number, closed=false) {
  const age = now - Date.parse(q.received_at);
  const tradeAge = q.provider_timestamp == null ? age : now - Date.parse(q.provider_timestamp);
  return q.ticker===s.code && q.market===s.market && q.resource_key===s.market+":"+s.code &&
    q.provider==="KIS" && q.mode==="SNAPSHOT" && q.venue==="INTEGRATED" && q.environment==="real" &&
    Number.isSafeInteger(Number(q.current_price)) && Number(q.current_price)>0 &&
    age>=-2000 && age<TTL && tradeAge>=-2000 && (closed||tradeAge<TTL) &&
    q.delivery?.cache_age_ms>=0 && q.delivery.cache_age_ms<TTL;
}

export function compareNow(reading: Reading, cap: number|null, fee: number) {
  const {source,quote,close}=reading;
  const price=close?.price??Number(quote?.current_price);
  const {stock,candidate:c}=source;
  const rule=c?.entry_risk_guide?.price_rule ?? stock.price_check?.rule;
  const risk=c?.entry_risk_guide?.risk;
  const {stop,target}=priceRisk(c,price,fee,stock.price_check);
  const condition=assessPriceRule(rule,price);
  const format=(value:number|null)=>value==null?"미확인":value.toLocaleString("ko-KR")+"원";
  if(rule?.kind==="ABOVE")condition.reference=format(referenceTick(rule.trigger_price,"up"))+" 이상";
  else if(rule?.kind==="AT_OR_BELOW")condition.reference=format(referenceTick(rule.trigger_price,"down"))+" 이하";
  else if(rule?.kind==="RANGE"){
    const low=referenceTick(rule.range_low,"up"),high=referenceTick(rule.range_high,"down");
    condition.reference=low!=null&&high!=null&&low<=high?format(low)+" ~ "+format(high):"주문 호가 기준 가격대 없음";
  }
  const was=assessPriceRule(rule,stock.current_price);
  const blocked=c?.action==="NO_TRADE" || c?.priority?.tier==="RISK_HOLD" || c?.risk.warning ||
    c?.entry_risk_guide?.action?.status==="RISK_BLOCKED" || stock.price_check?.blocked;
  const below=rule?.kind==="ABOVE" || rule?.kind==="RANGE" && price<Number(rule.range_low);
  const [group,label] = blocked ? [4,"위험 보류"]
    : stop && price<=stop ? [4,"손절 기준 이하 · 보류"]
    : target && price>=target ? [4,"목표 도달 · 재평가"]
    : condition.state==="OUT_OF_RANGE" ? [3,below?"진입 가격 미달":"진입 가격 초과"]
    : condition.state==="UNKNOWN" ? [2,"가격 조건 확인 필요"]
    : was.state==="OUT_OF_RANGE" ? [0,"새로 범위 진입 · 재검토"]
    : [1,"가격 조건 충족 · 재검토"];
  const fit=cap===null ? null : purchase(cap,price,fee);
  return {source,quote,close,price,group:Number(group),label,condition,fit,over:cap!==null && !fit,fee};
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
    if (!q || !q.change_rate?.trim() || !Number.isFinite(Number(q.change_rate)) || !(Number(q.accumulated_volume)>0)) continue;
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

type Alternative={strategy:string;stop:number|null;target:number|null;reasons:string[];reference_only:true};
type Signal = {
  code:string; market?:string; price:number; received:string; trade_time:boolean; strategy:string;
  reference_session_date?:string; historical_through?:string; price_basis?:string;
  alternative?:Alternative|null; alternatives?:Alternative[]; policy_hash?:string;
  high:number; volume:number; liquidity:number|null; excess:number|null; sector:number|null; peers:number;
  ma20:number; rsi:number; atr:number; risk:string[]; missing:string[]; positive:string[]; crossing:boolean;
};
type Market = {basis?:string;regime:string; up:number; down:number; flat:number; ratio:number|null; change:number; momentum:number};
export type Review = {rows:Signal[]; markets:Record<string,Market>; missing?:{code:string;market:string;reason:string;received?:string;retryAfter?:number}[]};
export type Check = ReturnType<typeof compareNow>;

// Static eligibility is shared by the closed and live paths. A favorable
// close may identify a next-session candidate, never an active buy approval.
function storedEvidence(c:Check,fee:number) {
  const candidate=c.source.candidate,risk=candidate?.entry_risk_guide?.risk,ev=candidate?.historical_evidence;
  const {ratio}=priceRisk(candidate,c.price,fee,c.source.stock.price_check);
  const hold=candidate?.action!=="ENTRY_CANDIDATE"?"기존 진입 근거 미충족":
    candidate.risk?.warning!==false || (candidate.priority?.tier ??
      (c.source.sample==null?candidate.review_tier:undefined))!=="READY"?"기존 우선 검토 조건 미충족":
    !risk?.available || risk.reference_only!==false || risk.status!=="READY" ||
      ratio==null || !Number.isFinite(ratio)?"손절·목표 기준 확인 필요":
    ratio<1?"목표까지 남은 이익이 손실폭보다 작음":
    ev?.verified && ev.status==="WEAK"?"전략 근거 약함":
    !ev?.sample_sufficient || !ev.verified || !["FAIR","GOOD"].includes(ev.status)?"과거 근거 부족":
    !Number.isFinite(ev.expectancy_pct) || ev.expectancy_pct==null || ev.expectancy_pct<=0?"과거 기대수익 미확인 또는 0 이하":"";
  return {ratio,hold};
}

// A price band is not sufficient evidence of investment eligibility. A known
// economic failure can exclude the existing thesis even without fresh signals.
export function hardEntryHold(check:Check,fee:number){
  const row=check.source.candidate, ev=row?.historical_evidence;
  const {ratio}=priceRisk(row,check.price,fee,check.source.stock.price_check);
  if(check.group===4)return check.label;
  if(ratio!==null&&ratio<1)return "목표까지 남은 이익이 손실폭보다 작음";
  if(ev?.verified&&ev.status==="WEAK")return "전략 근거 약함";
  return "";
}

export function diagnose(c:Check,review:Review|undefined,expired:boolean,fee:number){
  const {stock}=c.source;
  const signal=review?.rows.find(r=>c.quote && r.code===stock.code && r.price===c.price &&
    Date.parse(r.received)===Date.parse(c.quote.received_at) && r.strategy===(!stock.strategy||stock.strategy.toLowerCase()==="no_trade"?"auto":stock.strategy.toLowerCase()) && (!r.market || r.market===stock.market));
  const market=review?.markets[stock.market];
  const saved=storedEvidence(c,fee);
  const missing=review?.missing?.find(r=>r.code===stock.code&&r.market===stock.market);
  if(missing&&/최근 거래일과 체결일 불일치|최근 거래일 확인 필요|시세 다시 확인 필요|분석 중 시세 만료/.test(missing.reason))return {signal:undefined,ratio:saved.ratio,hold:missing.reason};
  const hold=expired?"시세 만료 · 새로고침":hardEntryHold(c,fee)||(!review?"전략 재계산 중":
    !signal?(review.missing?.find(r=>r.code===stock.code&&r.market===stock.market&&(Date.parse(r.received??"")===Date.parse(c.quote?.received_at??"")||(r.retryAfter??0)>Date.now()))?.reason??"최신 가격 재검증 중"):
    c.group>1?signal.alternative?"새 전략 관찰 · 검증 전":signal.risk[0]||c.label:signal.risk[0] ||
    (!market || !["RANGE","TREND_UP","TREND_DOWN"].includes(market.regime)?"시장 방향 미확인":saved.hold));
  return {signal,ratio:saved.ratio,hold};
}

export function closedVerdict(check:Check) {
  const saved=storedEvidence(check,check.fee);
  const hold=hardEntryHold(check,check.fee)||(check.group>1?String(check.label):saved.hold);
  return {signal:undefined,ratio:saved.ratio,hold};
}
// Closed-market quotes still need an exact-receipt strategy review. An
// unverified price can exclude an unsafe entry, but cannot promote it.
export function latestVerdict(check:Check,review:Review|undefined,closed:boolean,fee:number){
  if(!closed)return diagnose(check,review,false,fee);
  const evaluated=diagnose(check,review,false,fee);
  if(hardEntryHold(check,fee)&&evaluated.hold===hardEntryHold(check,fee))return evaluated;
  if(!evaluated.signal)return {...evaluated,hold:evaluated.hold||"최신 가격 전략 확인 필요"};
  return evaluated;
}

export function quoteBasis(quote:StockQuoteResponse) {
  const f=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  return quote.provider_timestamp
    ?"KIS 통합 · "+f.format(new Date(quote.provider_timestamp))+" 체결"
    :"KIS 통합 · "+f.format(new Date(quote.received_at))+" 조회 · 체결 시각 미확인";
}
export function liveAction(check:Check,hold:string,closed:boolean,savedReason?:string) {
  if(closed&&savedReason&&savedReason!=="배분"&&savedReason===hold)return reviewAction(savedReason);
  if (!hold) return closed?"다음 거래 우선 검토":"매수 검토 가능";
  if (check.group===4 || hold==="전략 근거 약함" || hold==="목표까지 남은 이익이 손실폭보다 작음" || hold==="비용 후 손익비 부족") return "매수 제외";
  if (hold==="새 전략 관찰 · 검증 전" || /일봉 매수 계획 없음|과거 근거 부족|일봉 수익성·배분 검증 중|독립 검증 기준 확인 필요|최신 가격 전략 확인 필요/.test(hold)) return "분석 미완료";
  if (check.group===3 && hold===check.label) return check.label;
  if (closed) return /시장 자료|기준일|가격 조건 확인 필요|저장 종가|미확인|확인 필요|재검증 중|조회 실패|일봉 부족/.test(hold)?"분석 미완료":"관망";
  if (check.group===2 || /미확인|근거 부족|재계산|재검증 중|확인 필요|조회 실패|일봉 부족/.test(hold)) return "분석 미완료";
  return "관망";
}

// A quote arrival is not a completed strategy review. Only an exact receipt
// and an actual conclusion may enter the actionable results list.
export function resultState(check:Check,verdict:ReturnType<typeof diagnose>,review:Review|undefined,closed:boolean,expired:boolean,held:boolean,savedReason?:string):"complete"|"pending"|"unavailable"|"stale" {
  if(expired)return "stale";
  if(held)return "complete";
  if(/시장 자료·기준일 확인 필요|보유 여부 확인 필요/.test(verdict.hold))return "unavailable";
  if(!verdict.signal){
    // An existing verified hard exclusion needs no new signal to block entry.
    if(hardEntryHold(check,check.fee)===verdict.hold&&verdict.hold)return "complete";
    const {stock}=check.source;
    const failure=review?.missing?.find(r=>r.code===stock.code&&r.market===stock.market&&(Date.parse(r.received??"")===Date.parse(check.quote?.received_at??"")||(r.retryAfter??0)>Date.now()));
    return failure||closed?"unavailable":"pending";
  }
  const action=liveAction(check,verdict.hold,closed,savedReason);
  if(action==="분석 중")return "pending";
  if(action==="분석 미완료")return "unavailable";
  return "complete";
}

export function mostFrequent(reasons:string[]) {
  const counts=new Map<string,number>();
  for(const reason of reasons) if(reason) counts.set(reason,(counts.get(reason)??0)+1);
  return [...counts].sort((a,b)=>b[1]-a[1])[0];
}
