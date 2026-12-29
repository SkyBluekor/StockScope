import { TargetJournal } from "./TargetReview";
import { useEffect, useRef, useState } from "react";
import TabIcon from "./TabIcon";

type Exit = {
  id:string; stock_id?:string; position_id?:string;market:string; at:string; kind:"SELL"|"RECONCILED"; name:string; ticker:string;
  average:string|null; price:string|null; pnl:string|null; quantity:string|null; remaining:string;
  plan:null|{stop_price:string; target1_price:string|null; target2_price:string|null;plan_version:number};
};
type Page = {items:Exit[]; more:boolean};
const won=(amount:number)=>Number.isFinite(amount)?amount.toLocaleString("ko-KR",{maximumFractionDigits:2})+"원":"—";

function Review({row}:{row:Exit}) {
  const key="stockscope.exit-note.v1."+row.id;
  const synced=row.kind==="RECONCILED";
  const [saved,setSaved]=useState(()=>{
    try {return synced ? localStorage.getItem(key)??"" : "";} catch {return "";}
  });
  const [draft,setDraft]=useState(saved);
  const [error,setError]=useState("");
  function store(value:string) {
    try {
      if(value) localStorage.setItem(key,value);
      else localStorage.removeItem(key);
      setSaved(value);setDraft(value);setError("");
    } catch {setError("이 브라우저에 저장할 수 없습니다.");}
  }
  const price=Number(synced?saved:row.price), avg=Number(row.average);
  const qty=Number(row.quantity), stop=Number(row.plan?.stop_price);
  const pnl=synced?(price>0 && avg>0 && qty>0?(price-avg)*qty:null):row.pnl==null?null:Number(row.pnl);
  const loss=pnl!=null && pnl<0;
  const time=new Date(row.at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"});
  return <details className="exit-row">
    <summary><b>{row.name} · {row.quantity}주</b> {synced?"잔고 감소":Number(row.remaining)>0?"일부 매도":"전량 매도"}
      <strong className={loss?"loss":pnl?"gain":""}>{pnl==null?"손익 미확인":(synced?"직접 입력 ":"")+won(pnl)}</strong></summary>
    <p>{time} {synced?"잔고 확인":"매도"} · 직전 평단 {avg>0?won(avg):"미확인"} · 매도가 {price>0?won(price):"미확인"}</p>
    {synced && <>
      <p>잔고 감소만으로 매도 여부는 알 수 없어요. 감소분 전부를 매도했다면 체결 평균가를 입력하세요.</p>
      <form onSubmit={e=>{e.preventDefault();store(draft);}}>
        <input aria-label="실제 매도 평균가" type="number" required min="0.01" max="10000000000" step="0.01" value={draft}
          placeholder="실제 매도 평균가" onChange={e=>setDraft(e.target.value)}/>
        <button>이 브라우저에 저장</button>
        {saved && <button type="button" onClick={()=>store("")}>입력 삭제</button>}
      </form>{error && <p role="alert">{error}</p>}
    </>}
    {row.plan && <p>{synced?"잔고 확인":"매도"} 당시 계획 v{row.plan.plan_version} · 손절 {won(stop)}
      {row.plan.target1_price && " · 1차 "+won(Number(row.plan.target1_price))}
      {row.plan.target2_price && " · 2차 "+won(Number(row.plan.target2_price))}</p>}
    {row.stock_id && row.position_id && <TargetJournal stock={row.stock_id} position={row.position_id}
      code={row.ticker} market={row.market} before={row.at}/>}
    {pnl!=null && <div className="exit-feedback">
      <b>{loss?"평단보다 주당 "+won(avg-price)+" 낮게 매도":pnl===0?"평단과 같은 가격에 매도":"평단보다 주당 "+won(price-avg)+" 높게 매도"}</b>
      {stop>0 && price<stop && <p>손절 기준보다 주당 {won(stop-price)} 낮았어요. 기준가와 매도가 차이는 총 {won((stop-price)*qty)}입니다.
        당시 확정 종가와 주문 시각, 급락으로 가격이 건너뛰었는지 확인하세요. 기준가 체결 가능 여부는 알 수 없어요.</p>}
      {loss && price===stop && <p>손절 기준과 같은 가격입니다. 다음 진입 전 수량에 따른 예상 손실을 확인하세요.</p>}
      {loss && price>stop && stop>0 && <p>매도가는 손절가보다 {won(price-stop)} 높았어요. 손절 외에 계획을 바꾼 근거가 있었는지 확인하세요.</p>}
      {!row.plan && <p>당시 계획을 확인할 수 없어요. 다음 매수 전 손절가와 허용 손실액을 기록하세요.</p>}
      {synced && <small>실제 매도 시점과 동기화 시점의 계획은 다를 수 있어요.</small>}
    </div>}
  </details>;
}

export function ExitReviews() {
  const dialog=useRef<HTMLDialogElement>(null);
  const [offset,setOffset]=useState<number|null>(null);
  const [page,setPage]=useState<Page|null>(null);
  const [failed,setFailed]=useState(false);
  function open(start:number) {
    setPage(null);setFailed(false);setOffset(start);
    dialog.current?.showModal();
  }
  useEffect(()=>{
    if(offset===null)return;
    const controller=new AbortController();
    void fetch("/api/holdings/exit-reviews?limit=20&offset="+offset,{signal:controller.signal,cache:"no-store"})
      .then(async r=>{if(!r.ok)throw Error();const data=await r.json();if(!Array.isArray(data.items))throw Error();
        if(!controller.signal.aborted)setPage(data);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[offset]);
  return <>
    <button onClick={()=>open(0)}><TabIcon name="history"/> 매도 복기</button>
    <dialog className="exit-reviews" ref={dialog} aria-label="매도 복기" onClose={()=>setOffset(null)}>
      <header><h2>매도 복기</h2><button onClick={()=>dialog.current?.close()}>닫기</button></header>
      <small>기록된 매도와 연동 잔고 감소 · 매매비용 제외</small>
      {failed?<p role="alert">기록 조회 실패 · 원장을 확인하세요.</p>:!page?<p>불러오는 중…</p>:
        !page.items.length?<p>기록된 매도나 잔고 감소가 없습니다.</p>:page.items.map(item=><Review key={item.id} row={item}/>)}
      {offset!=null && offset>0 && <button onClick={()=>open(offset-20)}>이전</button>}
      {page?.more && <button onClick={()=>open((offset??0)+20)}>다음</button>}
    </dialog>
  </>;
}
