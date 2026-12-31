import {useEffect,useRef,useState} from "react";
import {compareNow,diagnose,closedVerdict,liveAction,resultState,quoteDeadline,type Source} from "./liveScreen";
import {runSharedRound,type ScanRound} from "./liveScanRound";
import {sessionDeadline,sourceKey} from "./liveScannerState";

// Explicit recheck for the selected candidate, independent of the page's atomic
// scan result. No history repairs, recommendation writes or orders.
export default function CurrentEntryCheck({source,cap,fee,blocked,closedBasis,onReviewed}:{source:Source;cap:number|null;fee:number;blocked:string;closedBasis?:boolean;onReviewed?:(round:ScanRound)=>void}){
  const [round,setRound]=useState<ScanRound>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [now,setNow]=useState(Date.now());
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    if(!round)return;
    const until=Math.min(sessionDeadline(round.session,round.started),...round.rows.map(r=>quoteDeadline(r.quote)));
    const timer=setTimeout(()=>setNow(Date.now()),Math.max(0,until-Date.now()+10));
    return ()=>clearTimeout(timer);
  },[round]);
  async function check(){
    if(busy)return;
    setBusy(true);setError("");setRound(undefined);
    try{
      const result=await runSharedRound("entry:"+JSON.stringify([sourceKey(source),source.stock.data_date,source.stock.strategy]),[source],()=>{},true);
      if(alive.current){setRound(result);setNow(Date.now());onReviewed?.(result);}
    }catch{if(alive.current)setError("현재 시세와 전략을 확인하지 못했어요.");}
    finally{if(alive.current)setBusy(false);}
  }
  const reading=round?.rows[0];
  const closed=!!round&&["CLOSED","INTERMISSION"].includes(round.session.phase);
  const fresh=!!round&&!!reading&&!closed&&now<Math.min(quoteDeadline(reading.quote),sessionDeadline(round.session,round.started));
  const result=reading&&compareNow(reading,cap,fee);
  const evidence=round?.observations.get(sourceKey(source));
  const verdict=result&&(closed?closedVerdict(result):diagnose(result,evidence,false,fee));
  const complete=result&&verdict&&resultState(result,verdict,evidence,!!closed,false,false)==="complete";
  const reason=blocked||(result?.over?"예산으로 1주 매수 불가":verdict?.hold);
  const action=result&&complete?blocked?"관망":result.over?"매수 제외":liveAction(result,reason??"",!!closed):"자료 확인 필요";
  const next=action==="매수 검토 가능"?"가용 현금과 주문 호가 확인":
    result?.group===3?(result?.condition.reference??"진입 조건 재확인"):
    action==="매수 제외"?"위험 조건이 해소된 뒤 다시 탐색":"다음 시세 또는 전략 자료 확인 후 재평가";
  return <section className="live-note" aria-label="현재 진입 판단">
    <button type="button" className="holdings-primary" disabled={busy} onClick={()=>void check()}>{busy?"판단 확인 중…":closedBasis?"판단 다시 하기":"지금 진입 판단"}</button>
    {error&&<small role="status">{error}</small>}
    {round&&!reading&&<small role="status">{round.failures[0]?.reason??"현재가 확인 실패"}</small>}
    {result&&verdict&&<div role="status">
      <b>{(fresh||closed)?complete?action:"판단 제외":"이전 판단 · 다시 확인"}</b>
      <small>{result.price.toLocaleString("ko-KR")}원 · {reading.close?reading.close.date+" KRX 종가":new Date(reading.quote!.received_at).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})+" 조회"}</small>
      <small>{reason||"현재가·기존 전략·손익비 확인 · 일봉 수익 필터 및 배분 별도"}</small>
      <small>{closed?"거래 시작 후 새로운 가격·전략 조건 재검증":fresh?next:"새 시세가 필요해요."}</small>
      {fresh&&complete&&action==="매수 검토 가능"&&result.fit&&<small>설정 예산 내 최대 {result.fit.shares}주 · 실제 잔고 확인 필요</small>}
    </div>}
  </section>;
}
