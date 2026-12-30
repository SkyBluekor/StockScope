import {useEffect, useRef, useState} from "react";
import TabIcon from "./TabIcon";
import "./tradeBook.css";

const labels={BUY:"매수",SELL:"매도",RESULT:"일별 실현",OPENING_BALANCE:"시작 잔고",CORRECTION:"수량·평단 정정"};
type Item={day:string;time?:string;name:string;ticker:string;side:keyof typeof labels;price?:string|null;
  quantity:string|null;average?:string|null;amount?:string;pnl?:string|null;cost?:string|null;revision?:number};
type Book={accounts:{id:string;name:string;kind:string}[];account:string|null;linked:boolean;broker:boolean;
  today:string;items:Item[];count:number;more:boolean;realized:string|null;holding:string|null;total:string|null;
  open_count:number;mark_date:string|null;missing:number;partial:boolean;corrections:number;gaps:number;
  differences:{day:string;ticker:string;reduction:string;sold:string}[];
  start:string|null;end:string|null;checked:string|null;wins:number;losses:number;results:number;balance_stale:boolean};
const path="/api/holdings/trade-book";
const won=(v?:string|null)=>v==null||!Number.isFinite(+v)?"—":Number(v).toLocaleString("ko-KR",{maximumFractionDigits:2})+"원";
const tone=(v?:string|null)=>v==null?"":+v>0?"gain":+v<0?"loss":"";
const ago=(day:string,n:number)=>new Date(Date.parse(day)-n*86400000).toISOString().slice(0,10);

async function request(url:string,init:RequestInit) {
  const response=await fetch(url,{cache:"no-store",...init});
  const data=await response.json();
  if(!response.ok) throw Error(typeof data?.detail==="string"?data.detail:"조회 기간과 계좌를 확인하세요.");
  return data;
}

export function TradeBook(){
  const dialog=useRef<HTMLDialogElement>(null);
  const inflight=useRef<AbortController|null>(null);
  const [book,setBook]=useState<Book>();
  const [period,setPeriod]=useState({start:"",end:""});
  const [offset,setOffset]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [dates,setDates]=useState({start:"",end:""});
  useEffect(()=>()=>inflight.current?.abort(),[]);
  async function load(account="",page=0,range={start:"",end:""},sync=false){
    inflight.current?.abort();
    const ctrl=new AbortController();
    inflight.current=ctrl;
    setBusy(true);setError("");setNotice("");
    try{
      let message="";
      if(sync){
        const r=await request(path+"/kis",{method:"POST",signal:ctrl.signal,
          headers:{"Content-Type":"application/json"},body:JSON.stringify({account,...dates})});
        message=r.start+" ~ "+r.end+" · 체결 주문 "+r.orders+"건 확인";
      }
      const params=new URLSearchParams({offset:String(page)});
      if(account) params.set("account",account);
      if(range.start) params.set("start",range.start);
      if(range.end) params.set("end",range.end);
      const next:Book=await request(path+"?"+params,{signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      if(!Array.isArray(next.accounts)||!Array.isArray(next.items))throw Error("거래 기록을 읽을 수 없어요.");
      setBook(next);setNotice(message);setOffset(page);setPeriod(range);
      if(!account||account!==book?.account)setDates({start:ago(next.today,29),end:next.today});
      dialog.current?.scrollTo(0,0);
    }catch(e){
      if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:"거래 기록을 확인할 수 없어요.");
    }finally{if(!ctrl.signal.aborted)setBusy(false);}
  }
  const all=!period.start&&!period.end;
  return <>
    <button onClick={()=>{setBook(undefined);dialog.current?.showModal();void load();}}>
      <TabIcon name="simulation"/> 내 실제 손익</button>
    <dialog ref={dialog} className="exit-reviews trade-book" aria-label="내 실제 손익" onClose={()=>inflight.current?.abort()}>
      <header><h2>내 실제 손익</h2><button onClick={()=>dialog.current?.close()}>닫기</button></header>
      {error && <p role="alert">{error}{book?" · 이전 조회 기준":""}</p>}
      {busy && <p role="status">거래 내역 확인 중…</p>}
      {notice && <p role="status">{notice}</p>}
      {!busy&&!book&&error&&<button onClick={()=>void load()}>다시 조회</button>}
      {book&&!book.account&&<p>먼저 잔고를 동기화하거나 실제 보유 내역을 등록하세요.</p>}
      {book?.account && <fieldset disabled={busy}>
        <div className="book-line">
          <select aria-label="거래 계좌" value={book.account} onChange={e=>void load(e.target.value)}>
            {book.accounts.map((a,i)=><option key={a.id} value={a.id}>{a.name}{book.accounts.filter(v=>v.name===a.name).length>1?" ("+(i+1)+")":""}</option>)}
          </select>
          <button aria-pressed={all} onClick={()=>void load(book.account!)}>누적</button>
          <button aria-pressed={!all} onClick={()=>void load(book.account!,0,{start:ago(book.today,29),end:book.today})}>최근 30일</button>
        </div>
        <div className="book-totals">
          <div><small>{book.partial?"확인된 실현손익":"실현손익"}</small><strong className={tone(book.realized)}>{won(book.realized)}</strong></div>
          {all&&<><div><small>보유 평가손익</small><strong className={tone(book.holding)}>{won(book.holding)}</strong></div>
            <div><small>기록 합계</small><strong className={tone(book.total)}>{won(book.total)}</strong></div></>}
        </div>
        <small>{book.broker?"KIS 보고 손익 · 비용 재차감 없음":"수동 기록 · 비용 전"}
          {all&&book.mark_date?" · "+book.mark_date+" 저장 종가":""}
          {all&&book.holding==null?" · 보유 평가 미확인":""}</small>
        {book.broker&&<>
          <p>{book.start?book.start+" ~ "+book.end+" · "+(book.checked?new Date(book.checked).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):"")+" 조회":"아직 가져온 체결 내역이 없어요."}</p>
          {book.linked?<div className="book-line">
            <button className="holdings-primary" onClick={()=>void load(book.account!,0,{start:"",end:""},true)}>KIS 체결 가져오기</button>
            <details><summary>{dates.start} ~ {dates.end}</summary>
              <small>최근 85일 이내 · 한 번에 최대 31일</small>
              <div className="book-line">{(["start","end"] as const).map(k=><input type="date" key={k}
                aria-label={k==="start"?"체결 시작일":"체결 종료일"} min={ago(book.today,84)} max={book.today}
                value={dates[k]} onChange={e=>setDates({...dates,[k]:e.target.value})}/>)}</div>
            </details>
          </div>:<p>현재 연결된 실계좌에서만 새 체결을 가져올 수 있어요.</p>}
          {book.gaps>0&&<p>미조회 {book.gaps}일 · 날짜를 바꿔 체결을 가져오세요.</p>}
          {book.balance_stale&&<p>최근 거래 후 잔고 확인 필요 · 잔고 동기화 후 다시 여세요.</p>}
          {book.differences.length>0&&<details><summary>잔고 감소와 당일 매도 수량이 다른 기록 {book.differences.length}건</summary>
            {book.differences.map(d=><p key={d.day+d.ticker}>{d.day} · {d.ticker} · 잔고 감소 {d.reduction}주 · 조회된 매도 {d.sold}주</p>)}
            <small>이전 거래일 매도나 출고일 수 있어요. 잔고 감소는 합산하지 않아요.</small></details>}
        </>}
        {book.missing>0&&<p>수량·원가·가격 미확인 매도 {book.missing}건 제외</p>}
        {book.corrections>0&&<small>정정 {book.corrections}건 · 이전 매도 손익 유지</small>}
        <h3>거래 기록</h3>
        <small>{book.broker?"주문별 누적 체결 · 종목별 일일 손익":"매도 기록 기준"} · 이익 {book.wins} · 손실 {book.losses} · 본전 {book.results-book.wins-book.losses}</small>
        {!book.items.length&&<p>{book.broker&&!book.start?"체결 조회 전":"조회된 거래가 없어요."}</p>}
        {book.items.map((r,i)=><div key={i} className="book-entry">
          <div><b>{r.name}</b><small>{r.day} {r.time} · {r.ticker}{(r.revision??0)>1?" · 재확인 v"+r.revision:""}</small></div>
          <div>{labels[r.side]} {r.quantity!=null?r.quantity+"주":""}
            {r.price!=null&&<small>{book.broker?"평균 ":""}{won(r.price)}{r.amount?" · "+won(r.amount):""}</small>}
            {r.side==="RESULT"&&<small>수수료·세금 {won(r.cost)}</small>}</div>
          <div>{r.pnl!=null&&<strong className={tone(r.pnl)}>{won(r.pnl)}</strong>}
            {r.side==="SELL"&&r.average&&<small>직전 평단 {won(r.average)}</small>}</div>
        </div>)}
        <div className="book-line">
          {offset>0&&<button onClick={()=>void load(book.account!,offset-20,period)}>이전</button>}
          {book.count>0&&<small>{offset+1}–{offset+book.items.length} / {book.count}</small>}
          {book.more&&<button onClick={()=>void load(book.account!,offset+20,period)}>다음</button>}
        </div>
      </fieldset>}
    </dialog>
  </>;
}
