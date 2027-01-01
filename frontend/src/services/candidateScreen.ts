import type { ScannerCandidate } from "./api";
import type { Horizon } from "./priceOutlook";
import type { ProfitView } from "./profitOutlook";
import {assessPriceRule} from "../components/scannerDecisionPresentation.ts";
import { gate, profitGates, priceRisk, strategyShadow, type Gate } from "./decisionEvidence.ts";
import {conditionalBand} from "./entryPolicy.ts";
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
    if (view?.estimate && view.wins===0 && view.count>0) return hold(`${days}일 수익 사례 없음`);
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
  const counts=new Map<string,number>();
  for(const row of rows){const k=row.market+":"+row.code;counts.set(k,(counts.get(k)??0)+1);}
  const reviews: Review[] = rows.map(row => {
    const test = reviewProfit(findings.get(row));
    // Run the same hard checks as final sizing, independently of profit rank.
    let reason = "";
    if ((counts.get(row.market+":"+row.code)??0)>1) reason = "중복 분석 · 확인 필요";
    else if (excluded.has(row.code)) reason = "직접 제외";
    else if (held.has(row.code)) reason = "이미 보유";
    else if (row.risk?.warning || row.action==="NO_TRADE" || row.priority?.tier==="RISK_HOLD" ||
      row.entry_risk_guide?.action?.status==="RISK_BLOCKED") reason = "위험 경고";
    else if (row.historical_evidence?.verified && row.historical_evidence.status === "WEAK")
      reason = "전략 근거 약함";
    else if (!row.historical_evidence?.verified ||
      !row.historical_evidence.sample_sufficient || !["GOOD","FAIR"].includes(row.historical_evidence.status))
      reason = "전략 표본 부족";
    else if (!Number.isFinite(row.historical_evidence.expectancy_pct) || Number(row.historical_evidence.expectancy_pct)<=0) reason = "과거 기대수익 미확인 또는 0 이하";
    else if (!entries.has(row)) reason = assessPriceRule(row.entry_risk_guide?.price_rule,row.current_price).state==="UNKNOWN" ? "가격 기준 미확인" : "진입 조건 미충족";
    else if ((row.priority?.tier??row.review_tier)!=="READY") reason = "기존 우선 검토 조건 미충족";
    else if (!allocate([row],budget,held,date)?.positions.length) reason = "진입·위험 조건 미충족";
    else if (limit !== undefined && !allocate([row],budget,held,date,limit)?.positions.length)
      reason = "손실 한도 초과";
    // Check the conditional plan before ranking or allocating. Keep existing
    // profit/strategy gate precedence; do not manufacture missing price rules.
    const band=conditionalBand(row,budget.fee);
    if(!reason&&!test.reason){
      if(!band)reason="비용 후 유효 진입 가격대 없음";
      else if((priceRisk(row,Number(row.current_price),budget.fee).ratio??0)<1)reason="비용 후 손익비 부족";
      else if(Number(row.current_price)<band.low||Number(row.current_price)>band.high)
        reason="가격 대기 · "+band.low.toLocaleString("ko-KR")+"~"+band.high.toLocaleString("ko-KR")+"원";
    }
    return {row, ...test, reason: reason || test.reason};
  });
  const pending = reviews.some(r => r.reason === "비교 중");
  const eligible = reviews.filter(r => !r.reason)
    .sort((a,b) => b.floor-a.floor || b.probability-a.probability || (a.row.market+":"+a.row.code).localeCompare(b.row.market+":"+b.row.code));
  const ordered = [...eligible, ...reviews.filter(r => r.reason)];
  // Don't fill positions in network completion order, even momentarily.
  const plan = allocate(pending ? [] : eligible.map(r => r.row),budget,held,date,limit);
  const reasons = new Map(reviews.map(({row,reason}) => [row,reason || (pending ? "비교 중" :
    plan?.positions.some(p => p.row === row) ? "배분" : "추가 후보")]));
  const actions = new Map(reviews.map(({row})=>[row,reviewAction(reasons.get(row)!)]));
  // Diagnostics evaluate independent gates even after the representative gate fails.
  // A valid plan also requires positive saved evidence and current-price reward/risk.
  const audits = new Map(rows.map(row=>{
    const ev=row.historical_evidence;
    const rr=priceRisk(row,Number(row.current_price),budget.fee).ratio;
    const gates:Gate[]=[
      gate("EXCLUDED",!excluded.has(row.code)),gate("HELD",!held.has(row.code)),
      gate("RISK",row.risk?.warning===false&&row.action!=="NO_TRADE"&&row.priority?.tier!=="RISK_HOLD"&&row.entry_risk_guide?.action?.status!=="RISK_BLOCKED"),
      gate("ENTRY",entries.has(row),{observed:row.conditions?.passed,threshold:row.conditions?.total}),
      gate("STRATEGY",ev?.verified&&ev.sample_sufficient?["GOOD","FAIR"].includes(ev.status):null,{n:ev?.sample_count}),
      gate("SIZE",!!allocate([row],budget,held,date)?.positions.length),
      limit===undefined?{code:"LOSS",state:"NOT_RUN"}:gate("LOSS",!!allocate([row],budget,held,date,limit)?.positions.length),
      ...profitGates(findings.get(row)),gate("RATIO",rr===null?null:rr>=1,{observed:rr,threshold:1,unit:"배",reason:"비용 후 현재가 손익비"}),
      gate("PLAN_BAND",!!conditionalBand(row,budget.fee),{reason:"유효 진입 가격대"}),
      gate("STORED_EVIDENCE",Number.isFinite(ev?.expectancy_pct)?Number(ev?.expectancy_pct)>0&&((row.priority?.tier??row.review_tier)==="READY"):null,{observed:ev?.expectancy_pct,reason:"양수 과거 기대수익 및 기존 READY"}),
      gate("UNIQUE",(counts.get(row.market+":"+row.code)??0)===1)
    ];
    return [row,{gates,shadow:strategyShadow(row,budget.fee)}] as const;
  }));
  // Research arm replaces only the fixed-horizon profit gate. All existing
  // entry, risk, strategy and affordability checks stay in force.
  const shadowRows=reviews.filter(r=>{
    const g=audits.get(r.row)!;
    return g.shadow?.status==="OBSERVED" && (g.shadow.mean_net_pct??0)>0
      && (counts.get(r.row.market+":"+r.row.code)??0)===1
      && g.gates.filter(x=>!/^H(?:5|10)_(?:EXPECTED|WITHOUT_BEST)$/.test(x.code))
        .every(x=>x.state==="PASS"||x.code==="LOSS"&&x.state==="NOT_RUN")
      && (()=>{const band=conditionalBand(r.row,budget.fee);return !!band&&Number(r.row.current_price)>=band.low&&Number(r.row.current_price)<=band.high;})();
  }).sort((a,b)=>(audits.get(b.row)!.shadow!.mean_net_pct??0)-(audits.get(a.row)!.shadow!.mean_net_pct??0)||a.row.code.localeCompare(b.row.code));
  const shadowPlan=allocate(pending?[]:shadowRows.map(r=>r.row),budget,held,date,limit);
  return { pending, ordered, reasons, plan, actions, audits, shadowPlan };
}

export function reviewAction(reason:string) {
  if(reason==="배분") return "매수 검토";
  if(reason==="비교 중") return "분석 중";
  if(reason==="직접 제외" || reason==="이미 보유") return reason;
  if(reason.startsWith("가격 대기")) return "가격 대기";
  if(reason==="추가 후보") return "추가 검토";
  if(["조회 실패","시세 확인 필요","가격 기준 미확인","전략 표본 부족","중복 분석 · 확인 필요"].includes(reason)
      || reason.endsWith("일 근거 부족")) return "분석 미완료";
  return "매수 제외";
}
