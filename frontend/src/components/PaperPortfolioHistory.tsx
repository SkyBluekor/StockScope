import {useState} from "react";
import {validPortfolioSnapshot,type PortfolioSnapshot} from "../services/portfolioSnapshot";
import type {PortfolioInputs,PortfolioReport} from "./RecommendationPerformanceReview";

type Item={id:string;sequence:number;created_at:string;cutoff:string;reference_date:string;initial_capital_won:number;window_days:number;net_pnl_won:number;net_return_pct:number};
const base="/api/simulation/prospective/paper-portfolio-history";
const money=(n:number)=>n.toLocaleString("ko-KR",{maximumFractionDigits:0})+"원";
export default function PaperPortfolioHistory({disabled,refreshKey,onRestore}:{disabled:boolean;refreshKey:string;onRestore:(snapshot:PortfolioSnapshot)=>void}){
  const [rows,setRows]=useState<Item[]|null>(null),[next,setNext]=useState<number|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[loadedKey,setLoadedKey]=useState("");
  async function load(before?:number){
    if(busy||disabled)return;setBusy(true);setError("");
    try{
      const response=await fetch(base+"?limit=20"+(before?"&before="+before:""),{cache:"no-store"});
      if(!response.ok)throw Error("서버 이력 조회 실패");
      const data=await response.json();
      if(data.contract!=="STOCKSCOPE_PAPER_HISTORY_V1"||data.status!=="READY"||data.read_only!==true||!Array.isArray(data.items)||
        data.items.some((r:Item)=>!r||!/^([0-9a-f]{64})$/.test(r.id)||!Number.isInteger(r.sequence)||![r.initial_capital_won,r.net_pnl_won,r.net_return_pct].every(Number.isFinite)))throw Error("서버 이력 자료 확인 불가");
      const items=data.items as Item[];
      setRows(old=>before?[...(old??[]),...items.filter(r=>!(old??[]).some(x=>x.id===r.id))]:items);
      setNext(Number.isInteger(data.next_before)&&data.next_before>0?data.next_before:null);setLoadedKey(refreshKey);
    }catch(e){setError(e instanceof Error?e.message:"서버 이력 조회 실패");if(!before)setRows(null);}
    finally{setBusy(false);}
  }
  async function restore(id:string){
    if(busy||disabled)return;setBusy(true);setError("");
    try{
      const response=await fetch(base+"/"+encodeURIComponent(id),{cache:"no-store"});
      if(!response.ok)throw Error("저장 결과 조회 실패");
      const data=await response.json();
      const item=data.item as (Item&{inputs:PortfolioInputs;report:PortfolioReport})|undefined;
      if(data.contract!=="STOCKSCOPE_PAPER_HISTORY_V1"||data.status!=="READY"||data.read_only!==true||!item||item.id!==id)throw Error("저장 결과 무결성 확인 실패");
      const snapshot:PortfolioSnapshot={report:item.report,inputs:item.inputs,computedAt:item.created_at,stale:true,persisted:false,serverArchive:{status:"EXISTS",id}};
      if(!validPortfolioSnapshot(snapshot))throw Error("저장 결과 형식 또는 원장 대사 불일치");
      onRestore(snapshot);
    }catch(e){setError(e instanceof Error?e.message:"저장 결과 조회 실패");}finally{setBusy(false);}
  }
  return <section className="paper-daily-performance" aria-label="서버 성과 이력">
    <div className="paper-list-head"><strong>서버 성과 이력</strong><button type="button" disabled={busy||disabled} onClick={()=>void load()}>서버 성과 이력 조회</button></div>
    <p className="scanner-capture-journal-note">명시적 저장 또는 사용자가 켠 자동 서버 저장의 성공 결과만 조회합니다. 동일 결과는 중복 저장하지 않으며, 원본이 달라진 계산은 별도 이력입니다. 이전 계산은 최신 시세로 재평가한 결과가 아닙니다.</p>
    {busy&&<p role="status">이력 확인 중…</p>}{error&&<p role="alert">{error}</p>}
    {rows&&loadedKey!==refreshKey&&<p>새 저장 결과가 있을 수 있습니다. 목록을 다시 조회하세요.</p>}
    {rows&&<>{rows.length===0?<p>저장된 서버 성과 이력 없음</p>:<div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>평가일 / 저장일</th><th>시작 투자금 / 기간</th><th>순손익</th><th>조회</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><th>{r.cutoff}<small>{new Date(r.created_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</small></th><td>{money(r.initial_capital_won)}<small>{r.window_days}일 기본 기간 · 상세에서 고정 시작 여부 확인</small></td><td>{money(r.net_pnl_won)}<small>{r.net_return_pct.toFixed(2)}%</small></td><td><button type="button" disabled={busy||disabled} onClick={()=>void restore(r.id)}>이전 결과 열기</button></td></tr>)}</tbody></table></div>}
      {next&&<button type="button" disabled={busy||disabled} onClick={()=>void load(next)}>이전 이력 더 보기</button>}</>}
  </section>;
}
