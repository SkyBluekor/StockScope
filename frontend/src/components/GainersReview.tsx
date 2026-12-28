import {useEffect,useState} from "react";
import type {JevDartLiveResponse} from "../services/jevApi";

type Leader = {
  name:string; code:string; market:string; price:number; rate:number; excess:number|null;
  intraday:number|null; volume_ratio:number|null; candidate:boolean|null;
};
type Report = {status:"READY"|"EMPTY"; date:string|null; previous:string|null; rows:Leader[]};
const pct=(value:number,unit="%")=>(value>0?"+":"")+value.toFixed(2)+unit;

function Filings({row,date,previous}:{row:Leader;date:string;previous:string|null}){
  const [result,setResult]=useState<JevDartLiveResponse|null>(null);
  const [status,setStatus]=useState("");
  async function lookup(){
    setStatus("조회 중…");
    const begin=previous && Date.parse(date)-Date.parse(previous)<=30*86400000 ? previous : date;
    const params=new URLSearchParams({market:row.market,begin_date:begin,end_date:date});
    try {
      const response=await fetch("/api/dart/stocks/"+row.code+"/disclosures?"+params,{cache:"no-store"});
      if(!response.ok)throw Error();
      const data:JevDartLiveResponse=await response.json();
      if(data.stock_code!==row.code || !Array.isArray(data.rows) ||
        data.rows.some(r=>r.stock_code && r.stock_code!==row.code))throw Error();
      setResult(data);
      setStatus(data.rows.length ? "" : "조회 기간 내 공시 없음");
    } catch {setStatus("공시 조회 실패 · DART 연결 확인");}
  }
  return <div>
    {!result && <button disabled={status==="조회 중…"} onClick={()=>void lookup()}>관련 공시 조회</button>}
    {status && <span role="status">{status}</span>}
    {result?.rows.map(r=><p key={r.receipt_no}>{r.receipt_date} · <a target="_blank" rel="noreferrer"
      href={"https://dart.fss.or.kr/dsaf001/main.do?rcpNo="+encodeURIComponent(r.receipt_no)}>{r.report_name??"공시 원문"}</a></p>)}
    {result?.truncated && <small>일부 공시만 표시</small>}
    <small>공시 시각과 상승 원인의 인과관계는 미확인</small>
  </div>;
}

function GainersList(){
  const [scope,setScope]=useState("ALL");
  const [day,setDay]=useState("");
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState<Report|null>(null);
  const [failed,setFailed]=useState(false);
  function change(next:string,market=scope){
    setResult(null);setFailed(false);setDay(next);setScope(market);setRevision(n=>n+1);
  }
  useEffect(()=>{
    const controller=new AbortController();
    const params=new URLSearchParams({scope});
    if(day)params.set("as_of",day);
    void fetch("/api/market/gainers?"+params,{signal:controller.signal,cache:"no-store"}).then(async r=>{
      if(!r.ok)throw Error();
      const data=await r.json();
      if(!Array.isArray(data.rows))throw Error();
      if(!controller.signal.aborted)setResult(data);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[scope,day,revision]);
  return <>
    <div className="ao-heading">
      <select aria-label="상승률 시장" value={scope} onChange={e=>change(day,e.target.value)}>
        <option value="ALL">전체</option><option>KOSPI</option><option>KOSDAQ</option></select>
      <input type="date" aria-label="상승률 기준일" value={day||result?.date||""} onChange={e=>change(e.target.value)}/>
      <button disabled={!result?.previous} onClick={()=>change(result?.previous??"")}>이전 저장일</button>
      <button onClick={()=>change("")}>최신</button>
    </div>
    {failed?<p role="alert">저장 시세 조회 실패</p>:!result?<p>분석 중…</p>:!result.date?<p>해당 기간에 저장된 확정 일봉이 없습니다.</p>:<>
      <small>{result.date} 확정 종가 · {result.previous ? result.previous+" 기준으로 상승일 전에 저장한 마지막 원본 후보와 비교" : "이전 저장일 없음"}</small>
      {!result.rows.length && <p>거래가 있는 상승 종목이 없습니다.</p>}
      {result.rows.map((row,i)=><details className="gainer-item" key={row.market+row.code+result.date}>
        <summary><b>{i+1}. {row.name}</b> <strong>{pct(row.rate)}</strong>
          <span>{row.candidate==null?"비교 기록 없음":row.candidate?"후보 포함":"목록 밖"}</span></summary>
        <div>
          <b>{row.market} · {row.code} · {row.price.toLocaleString("ko-KR")}원</b>
          <p>{row.intraday==null?"시가 미확인":row.intraday>0?"시가에서 종가까지 "+pct(row.intraday)+" 상승":
            row.intraday<0?"종가는 상승했지만 시가 대비 "+pct(row.intraday):"시가와 종가 동일"}
            {row.excess!=null && " · 소속 시장 지수 대비 "+pct(row.excess,"%p")}</p>
          <p>{row.volume_ratio==null?"거래량 비교 자료 부족":"직전 5개 저장일 평균 거래량의 "+row.volume_ratio.toFixed(2)+"배"}</p>
          {row.candidate===false && <small>당시 저장 목록에 없음 · 개별 제외 사유는 미기록</small>}
          <Filings row={row} date={result.date!} previous={result.previous}/>
        </div>
      </details>)}
    </>}
  </>;
}

export function GainersReview(){
  const [open,setOpen]=useState(false);
  return <details className="gainer-panel panel" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>상승률 상위 10종목 · 상승 배경과 이전 후보 비교</summary>
    {open && <GainersList/>}
  </details>;
}
