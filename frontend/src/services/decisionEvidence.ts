import type {ScannerCandidate} from "./api";
import type {Finding} from "./candidateScreen.ts";

export const DECISION_VERSION="PHASE5A_ENTRY_CONTRACT_V1";
export type Gate={code:string;state:"PASS"|"FAIL"|"UNKNOWN"|"NOT_RUN";observed?:number|null;threshold?:number;unit?:string;n?:number;reason?:string};
export const gate=(code:string,ok:boolean|null,fields:Partial<Omit<Gate,"code"|"state">>={}):Gate=>
  ({code,state:ok===null?"UNKNOWN":ok?"PASS":"FAIL",...fields});
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
export function priceRisk(row:ScannerCandidate|undefined,price:number,fee:number,fallback?:{stop?:number|null;target?:number|null}){
  const risk=row?.entry_risk_guide?.risk;
  const stop=risk?.display_invalidation_price??risk?.invalidation_price??fallback?.stop;
  const target=risk?.display_target1_price??risk?.target1_price??fallback?.target;
  const cost=price*fee/100;
  const valid=finite(price)&&price>0&&finite(fee)&&fee>=0&&finite(stop)&&finite(target)&&stop>0&&stop<price&&target>price;
  return {stop,target,ratio:valid?(target-price-cost)/(price-stop+cost):null};
}
export function profitGates(finding?:Finding):Gate[]{
  const data=typeof finding==="object"?finding:undefined;
  return ([5,10] as const).flatMap(days=>{
    const v=data?.[days],e=v?.estimate?.expected,b=v?.withoutBest;
    return [
      gate("H"+days+"_EXPECTED",finite(e)?e>=.005:null,{observed:finite(e)?e:null,threshold:.005,unit:"%",n:v?.count}),
      gate("H"+days+"_WITHOUT_BEST",finite(b)?b>=.005:null,{observed:finite(b)?b:null,threshold:.005,unit:"%",n:v?.count})
    ];
  });
}
export function gateLabel(code:string){
  return ({HELD:"미보유",EXCLUDED:"사용자 제외 안 함",RISK:"위험 경고 없음",ENTRY:"진입 조건",
    STRATEGY:"과거 전략 근거",SIZE:"진입·예산·위험",LOSS:"손실 한도",RATIO:"비용 후 1차 손익비",PLAN_BAND:"유효 진입 가격대",STORED_EVIDENCE:"저장 전략 적격성",UNIQUE:"종목 식별 유일성",
    H5_EXPECTED:"5일 보유 기대수익",H5_WITHOUT_BEST:"5일 최고 수익 제외 평균",
    H10_EXPECTED:"10일 보유 기대수익",H10_WITHOUT_BEST:"10일 최고 수익 제외 평균"} as Record<string,string>)[code]??code;
}
export function gateText(g:Gate){
  return gateLabel(g.code)+" · "+({PASS:"충족",FAIL:"미충족",UNKNOWN:"미확인",NOT_RUN:"미실행"}[g.state])
    +(finite(g.observed)?" · "+g.observed.toFixed(4)+(g.unit??""):"")
    +(finite(g.threshold)?" / 기준 "+g.threshold+(g.unit??"")+" 이상":"")
    +(finite(g.n)?" · "+g.n+"건":"");
}
export function strategyShadow(row:ScannerCandidate,fee:number){
  const model=row.historical_evidence?.quant_shadow;
  const case_=model?.cost_cases.find(c=>c.cost_pct===fee);
  return case_?{...case_,n:model!.sample_count,status:model!.status,version:model!.version}:null;
}
