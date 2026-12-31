import type {EntryPlan} from "../services/entryPlan";
const won=(v:number)=>v.toLocaleString("ko-KR")+"원";
export default function ConditionalPlans({plan}:{plan:EntryPlan|null}){
  const entries=plan?[...plan.entries.values()]:[];
  return <section className="live-note" aria-label="다음 거래 조건부 계획">
    <strong>조건부 진입 계획 {entries.length}개</strong>
    {!plan?<small>최신 확정 일봉·보유·예산 확인이 필요합니다.</small>:plan.pending?<small>수익성과 자금 배분 확인 중</small>:
      !entries.length?<small>확정 일봉 심사를 통과한 유효 계획 없음 · 현금 유지</small>:
      <><small>{plan.date} 기준 · 허용 가격에서 장중 전략 및 위험 확인 후 검토</small>
      {entries.map(({position:p,low,high})=><div key={p.row.market+p.row.code}>
        <b>{p.row.name} · {won(low)}{low!==high?" ~ "+won(high):""}</b>
        <small>손절 {won(p.stop)} · 목표 {won(p.target)} · 종가 계획 {p.shares}주 (현재가 재산정)</small>
      </div>)}</>}
    <small>장중 최신 시세 화면에서 자동 확인 · 가격만 충족해도 매수 승인되지 않습니다.</small>
  </section>;
}
