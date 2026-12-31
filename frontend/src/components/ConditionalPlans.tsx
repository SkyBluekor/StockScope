import {useSyncExternalStore} from "react";
import type {EntryPlan} from "../services/entryPlan";
import {entryMonitorStatus,subscribeEntryMonitor,toggleEntryMonitor} from "./entryMonitor";
const won=(v:number)=>v.toLocaleString("ko-KR")+"원";
export default function ConditionalPlans({plan,compact=false}:{plan:EntryPlan|null;compact?:boolean}){
  const entries=plan?[...plan.entries.values()]:[];
  const monitor=useSyncExternalStore(subscribeEntryMonitor,entryMonitorStatus);
  if(compact&&!entries.length&&!monitor.enabled)return null;
  return <section className="live-note conditional-plan" aria-label="다음 거래 조건부 계획">
    <div className="plan-heading"><strong>조건부 진입 계획 {entries.length}개</strong>
      {(entries.length>0||monitor.enabled)&&<button type="button" aria-pressed={monitor.enabled} onClick={toggleEntryMonitor}>{monitor.enabled?"자동 감시 중지":"자동 감시 시작"}</button>}
    </div>
    {!plan?<small>최신 확정 일봉·보유·예산 확인이 필요합니다.</small>:plan.pending?<small>수익성과 자금 배분 확인 중</small>:
      !entries.length?<small>유효한 진입 계획 없음 · 현금 유지</small>:
      <><small>{plan.date} 확정 일봉 · 가격대 도달 시 프로그램이 장중 전략·위험·수량을 재확인</small>
      {entries.map(({position:p,low,high})=><div className="plan-row" key={p.row.market+p.row.code}>
        <b>{p.row.name}</b><span>진입 {won(low)}{low!==high?" ~ "+won(high):""}</span>
        <small>손절 {won(p.stop)} · 목표 {won(p.target)} · 계획 {p.shares}주</small>
      </div>)}</>}
    <small role="status">{monitor.message}{monitor.lastAt?" · "+new Date(monitor.lastAt).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}):""}</small>
    {entries.length>0&&<small>자동 감시를 켜면 다른 탭·트레이에서도 계획을 확인합니다. 종료하면 중지됩니다.</small>}
  </section>;
}
