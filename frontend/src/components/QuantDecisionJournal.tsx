import {useEffect,useMemo,useState} from "react";
import type {Snapshot} from "../services/decisionJournal.ts";
import {saveDecision} from "../services/decisionJournal.ts";
import {gateText} from "../services/decisionEvidence.ts";

type Revision={revision_id:string;created_at:string;decision:Snapshot};
export default function QuantDecisionJournal({snapshot}:{snapshot:Snapshot|null}){
  const [status,setStatus]=useState("");
  const [history,setHistory]=useState<Revision[]>([]);
  const [open,setOpen]=useState(false);
  const [retry,setRetry]=useState(0);
  type Group={reason:string;horizon:string;observed:number;up:number;down:number;flat:number;unavailable:number};
  const [groups,setGroups]=useState<Record<string,Group[]>>({});
  const [outcomes,setOutcomes]=useState<Record<string,string>>({});
  async function evaluate(r:Revision){
    setOutcomes(old=>({...old,[r.revision_id]:"저장 자료 확인 중"}));
    try{
      const res=await fetch("/api/simulation/prospective/quant-decisions/"+r.revision_id+"/outcomes");
      if(!res.ok)throw Error();
      const d=await res.json();
      const describe=(a:any)=>a? a.selected+"개 선택 · 완료 "+(a.counts.CLOSED??0)+"개 · "+(a.complete&&a.return_pct!==null?"순수익 "+a.return_pct+"%":"전체 결과 미확정"):"자료 없음";
      const summary=d.arms?"기존 "+describe(d.arms.baseline)+" / 모의 "+describe(d.arms.shadow)+" · 제외 행 "+d.not_allocated.length+"개":"원본 회차 미확인";
      setOutcomes(old=>({...old,[r.revision_id]:summary}));
      setGroups(old=>({...old,[r.revision_id]:d.observed_by_reason??[]}));
    }catch{setOutcomes(old=>({...old,[r.revision_id]:"결과 조회 실패"}));}
  }
  const key=useMemo(()=>snapshot?JSON.stringify(snapshot):"",[snapshot]);
  useEffect(()=>{
    if(!key)return;
    const ctl=new AbortController();
    setStatus("판정 기록 저장 중");
    const id=setTimeout(()=>{
      void saveDecision(JSON.parse(key) as Snapshot,ctl.signal).then(r=>{
        if(!ctl.signal.aborted)setStatus("판정 기록 저장 완료 · "+r.revision_id.slice(0,8));
      }).catch(()=>{if(!ctl.signal.aborted)setStatus("판정 기록 저장 실패");});
    },300);
    return ()=>{clearTimeout(id);ctl.abort();};
  },[key,retry]);
  useEffect(()=>{
    if(!open)return;
    const ctl=new AbortController();
    void fetch("/api/simulation/prospective/quant-decisions?limit=5",{signal:ctl.signal})
      .then(r=>{if(!r.ok)throw Error();return r.json();})
      .then(r=>{if(!ctl.signal.aborted)setHistory(r.revisions??[]);})
      .catch(()=>{if(!ctl.signal.aborted)setHistory([]);});
    return ()=>ctl.abort();
  },[open,status]);
  return <details className="profit-guide" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>판정 기록 · 지난 탐색 확인</summary>
    <small>{status||"완료된 일봉 비교만 저장해요."}</small>
    {status.includes("실패")&&<button type="button" onClick={()=>setRetry(v=>v+1)}>기록 다시 저장</button>}
    {history.map(h=><details key={h.revision_id}><summary>{h.decision.as_of} · {h.created_at.slice(0,19).replace("T"," ")} UTC · {h.decision.rows.length}개</summary>
      <small>시드 {h.decision.amount.toLocaleString("ko-KR")}원 · 전체 시장 자료 {h.decision.universe}개 · 빠른 분석 {h.decision.quick}개 · 상세 {h.decision.deep}개</small>
      <div><button type="button" onClick={()=>void evaluate(h)} disabled={outcomes[h.revision_id]==="저장 자료 확인 중"}>이후 성과 비교</button>
      <small>{outcomes[h.revision_id]??"기존과 모의 배분의 20일 가상 체결 결과 · 자료가 성숙한 경우만"}</small></div>
      {!!groups[h.revision_id]?.length&&<details><summary>제외 종목 이후 가격 비교</summary>
        <small>실제 거래 수익이 아니라 당시 종가 대비 변화예요.</small>
        {groups[h.revision_id].map(g=><div key={g.reason+g.horizon}><small>{g.reason} · {g.horizon} · 상승 {g.up} / 하락 {g.down} / 보합 {g.flat} / 미확인 {g.unavailable}</small></div>)}
      </details>}
      {h.decision.rows.map((r,i)=><details key={r.market+r.code+i}><summary>{r.code} · {r.action} · {r.reason}</summary>
        {r.gates.map(g=><div key={g.code}><small>{gateText(g)}</small></div>)}
        <small>기존 배분 {r.shares}주 · 모의 비교 {r.shadow_shares}주</small>
      </details>)}
    </details>)}
    {open&&!history.length&&<small>저장된 판정 기록을 아직 확인하지 못했어요.</small>}
  </details>;
}
