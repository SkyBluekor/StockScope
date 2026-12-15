import { useEffect, useRef, useState } from "react";
import { listSavedCaptureJournal, prepareScannerLatestData, type SavedCaptureJournalItem } from "../services/api";
import { listHoldingStocks, type HoldingStock } from "../services/holdingsApi";
import { HoldingsActionOverview } from "./HoldingsWorkspace";
import { calculateSavedPortfolio, defaultPortfolioInputs, invalidateLastPortfolio, portfolioLabel, readLastPortfolio } from "./RecommendationPerformanceReview";
import "./recommendationPerformanceReview.css";
import type {RecommendationReviewMode} from "../services/uiSession";
import { readDailyPortfolioRefresh, setDailyPortfolioRefresh, claimDailyPortfolioRefresh, normalizeConfirmedDate, readDailyServerArchive, setDailyServerArchive } from "../services/portfolioSnapshot";

type Props={commonDate:string|null;marketLoading:boolean;onOpenPerformance:(mode?:RecommendationReviewMode)=>void;onOpenHoldings:()=>void;
  onOpenHolding:(target:{market:"KOSPI"|"KOSDAQ";ticker:string;name:string})=>void;onMarketReload:()=>void};
const normalize=(d:string|null|undefined)=>d?.replace(/-/g,"")??null;
const won=(v:number|undefined,signed=false)=>v==null?"—":(signed&&v>0?"+":"")+v.toLocaleString("ko-KR",{maximumFractionDigits:0})+"원";
const pct=(v:number|undefined)=>v==null?"—":(v>0?"+":"")+v.toFixed(2)+"%";
const tone=(v:number|undefined)=>v==null||v===0?"":v>0?"paper-positive":"paper-negative";
export default function TodayInvestmentOverview({commonDate,marketLoading,onOpenPerformance,onOpenHoldings,onOpenHolding,onMarketReload}:Props){
  const [stocks,setStocks]=useState<HoldingStock[]|null>(null);
  const [captures,setCaptures]=useState<SavedCaptureJournalItem[]|null>(null);
  const [listError,setListError]=useState("");
  const [captureError,setCaptureError]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [details,setDetails]=useState(false);
  const [last,setLast]=useState(readLastPortfolio);
  const [auto,setAuto]=useState(readDailyPortfolioRefresh);
  const [autoArchive,setAutoArchive]=useState(readDailyServerArchive);
  const [busy,setBusy]=useState<"market"|"performance"|null>(null);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const running=useRef(false);
  const alive=useRef(true);
  const calculation=useRef<AbortController|null>(null);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;calculation.current?.abort();};},[]);
  useEffect(()=>{
    let active=true;
    const controller=new AbortController();
    setStocks(null);setCaptures(null);setListError("");setCaptureError("");
    void listHoldingStocks({savedOnly:true,signal:controller.signal}).then(rows=>{
      if(!Array.isArray(rows)||rows.some(s=>!Array.isArray(s.positions)))throw Error("보유 목록 응답 확인 실패");
      if(active)setStocks(rows);
    }).catch(()=>{if(active)setListError("저장 보유 기록 확인 불가");});
    void listSavedCaptureJournal(1).then(result=>{
      if(result.status!=="READY"||!Array.isArray(result.captures))throw Error("추천 목록 응답 확인 실패");
      if(active)setCaptures(result.captures);
    }).catch(()=>{if(active)setCaptureError("저장 추천 조회 실패");});
    return()=>{active=false;controller.abort();};
  },[refresh,commonDate]);
  const held=stocks?.filter(s=>s.positions.some(p=>p.status==="OPEN"&&["MANUAL","BROKER"].includes(p.account_kind)&&p.broker_environment!=="VIRTUAL"))??[];
  const latest=captures?.[0];
  const report=last?.report,s=report?.status==="READY"?report.summary:undefined,a=report?.assumptions;
  const mismatch=!!a&&normalize(commonDate)!==normalize(a.cutoff);
  const historical=!!last?.inputs.reference_date;
  const confirmedDay=normalizeConfirmedDate(commonDate);
  // Opt-in only. One attempt per newer confirmed date in this browser;
  // no timers, provider requests, or auto-retry on incomplete data.
  useEffect(()=>{
    if(!auto||marketLoading||busy||running.current||!confirmedDay)return;
    if(last?.report.status==="READY"&&!last.stale&&!historical&&normalizeConfirmedDate(last.report.assumptions?.cutoff)===confirmedDay)return;
    if(claimDailyPortfolioRefresh(confirmedDay))void recalculate(autoArchive,autoArchive?confirmedDay:undefined);
  },[auto,autoArchive,marketLoading,busy,confirmedDay,last,historical]);
  async function recalculate(saveToServer=false,expectedCutoff?:string){
    if(running.current)return;
    running.current=true;setBusy("performance");setMessage("");setError("");
    const controller=new AbortController();calculation.current=controller;
    const inputs={...(last?.inputs??defaultPortfolioInputs)};
    // Dashboard always follows the latest day, not a historical replay.
    delete inputs.reference_date;
    try{
      const next=await calculateSavedPortfolio(inputs,controller.signal,saveToServer,expectedCutoff);
      if(!alive.current||controller.signal.aborted)return;
      setLast(readLastPortfolio());
      setMessage(next.status==="READY"?"저장 확정 시세 기준 가상 성과를 다시 계산했습니다.":"성과 계산 보류 · "+portfolioLabel(next.reason||next.status));
      setRefresh(n=>n+1);
    }catch(e){if(alive.current&&!controller.signal.aborted)setError(e instanceof Error?e.message:"성과 재계산 실패");}
    finally{running.current=false;if(alive.current)setBusy(null);}
  }
  async function refreshMarket(){
    if(running.current||marketLoading)return;
    running.current=true;setBusy("market");setMessage("");setError("");
    // Invalidate even on failed/partial preparation: a provider may have written
    // some confirmed days before the failure. Never keep the old result as current.
    invalidateLastPortfolio();setLast(readLastPortfolio());
    try{
      const result=await prepareScannerLatestData({market_scope:"ALL",known_data_date:commonDate});
      if(!alive.current)return;
      if(!["READY","UPDATED"].includes(result.status)||!result.resolved_as_of_date)throw Error(result.message||"확정 시세 갱신 보류");
      setMessage("확정 시세 준비 "+result.resolved_as_of_date+" · 보유 조회 갱신 후 가상 성과를 다시 계산하세요.");
      onMarketReload();
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:"확정 시세 준비 실패");}
    finally{running.current=false;if(alive.current){setRefresh(n=>n+1);setBusy(null);}}
  }
  return <section className="today-investment" aria-label="오늘의 투자 현황">
    <header className="today-investment-head"><div><h2>오늘의 투자 현황</h2><small>실제 보유 관리와 추천 가상 성과를 구분해 확인합니다.</small></div>
      <div className="today-investment-actions"><button type="button" disabled={!!busy} onClick={()=>setRefresh(n=>n+1)}>저장 현황 다시 조회</button><button type="button" disabled={!!busy||marketLoading} onClick={()=>void refreshMarket()}>{busy==="market"?"확정 시세 준비 중…":"확정 시세 갱신"}</button></div></header>
    <div className="today-investment-grid">
      <article><h3>실제 보유종목</h3><p><strong>{listError?listError:stocks?"실제 보유 "+held.length+"종목":"저장 보유 확인 중…"}</strong></p>
        <p>{stocks&&held.length?held.map(s=>s.name).slice(0,4).join(" · ")+(held.length>4?" 외 "+(held.length-4)+"종목":""):"실제 보유 기록만 집계 · 가상 제외"}</p>
        <div className="today-investment-actions"><button type="button" disabled={!stocks||!held.length||!!busy} aria-expanded={details} onClick={()=>setDetails(v=>!v)}>{details?"보유 대응 접기":"손익·대응 우선순위 확인"}</button><button type="button" onClick={onOpenHoldings}>보유 관리 상세</button></div></article>
      <article><h3>최근 저장 추천</h3><p><strong>{captureError?captureError:latest?latest.actual_data_date??"기준일 미확인":captures?"저장 추천 없음":"저장 추천 확인 중…"}</strong></p>
        <p>{latest?latest.market_scope+" · "+latest.returned_candidate_count+"후보 (진입 후보만을 뜻하지 않음)":"저장 완료된 추천 회차 기준"}</p>
        {latest&&commonDate&&normalize(latest.actual_data_date)!==normalize(commonDate)&&<p>시장 기준일과 다릅니다. 이전 추천도 계속 추적합니다.</p>}
        <div className="today-investment-actions"><button type="button" onClick={()=>onOpenPerformance("series")}>추천 성과 상세</button>
        <button type="button" onClick={()=>onOpenPerformance("loss")}>실패 분석 바로가기</button>
        <button type="button" onClick={()=>onOpenPerformance("improvement")}>전략 개선 바로가기</button></div></article>
      <article><h3>가상 포트폴리오 성과</h3>
        {s&&a?<><p><strong className={tone(s.net_pnl_won)}>{won(s.net_pnl_won,true)} · {pct(s.net_return_pct)}</strong></p><p>청산 {won(s.realized_net_pnl_won,true)} · 보유 평가 {won(s.open_net_pnl_won,true)}</p><p>초기 {won(a.initial_capital_won)} · {a.fixed_start?"시작 "+a.fixed_start+" · "+a.span_days:a.window_days}일 · 평가일 {a.cutoff}</p><p>마지막 계산 {last?new Date(last.computedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}):"—"}</p>
        {(mismatch||historical||last?.stale)&&<p className="scanner-capture-journal-warning">이전 기준일의 가상 결과 · 재평가 필요</p>}</>:<p><strong>{report?"성과 계산 보류 · "+portfolioLabel(report.reason||report.status):"아직 계산한 가상 성과 없음"}</strong></p>}
        <p className="today-investment-note">{last?.persisted?"브라우저에 저장된 마지막 성공 결과를 복원할 수 있습니다.":"현재 앱 세션의 마지막 계산값입니다."} 같은 날짜의 자료 정정도 있을 수 있습니다.</p>
        <label className="today-investment-note"><input type="checkbox" checked={auto} disabled={!!busy} onChange={e=>{
          const enabled=e.currentTarget.checked;
          if(setDailyPortfolioRefresh(enabled)){setAuto(enabled);setError("");}
          else setError("브라우저 저장 설정을 변경하지 못했습니다.");
        }}/> 새 확정 거래일에 자동 평가</label>
        <label className="today-investment-note"><input type="checkbox" checked={autoArchive} disabled={!!busy} onChange={e=>{
          const enabled=e.currentTarget.checked;
          if(setDailyServerArchive(enabled)){setAutoArchive(enabled);setError("");}
          else setError("서버 자동 저장 설정을 변경하지 못했습니다.");
        }}/> 자동 평가 성공 결과 서버에도 저장</label>
        <p className="today-investment-note">자동 평가를 켠 경우 대시보드가 열린 동안 새 확정일마다 브라우저당 최대 1회 계산합니다. 서버 자동 저장도 켜면 해당 확정일과 결과 평가일이 일치하는 성공 결과만 별도 이력에 저장합니다. 이미 평가한 날짜는 수동 저장하세요. 실패 시 수동 재시도하며 외부 시세 수집·백그라운드 실행은 하지 않습니다.</p>
        <button type="button" disabled={!!busy} onClick={()=>void recalculate()}>{busy==="performance"?"성과 재계산 중…":"저장 시세로 성과 재계산"}</button>
        <button type="button" disabled={!!busy} onClick={()=>void recalculate(true)}>재계산 후 서버 이력 저장</button>
        <button type="button" onClick={()=>onOpenPerformance("portfolio")}>가상 계좌 및 이력 상세</button>
        {last?.serverArchive&&<p role="status">{["SAVED","EXISTS"].includes(last.serverArchive.status)?"서버 이력 저장 확인":"서버 이력 저장 보류 · "+portfolioLabel(last.serverArchive.reason??last.serverArchive.status)}</p>}
      </article>
    </div>
    <p className="today-investment-note">시장 확정 기준 {commonDate??"미확인"} · 시세 갱신은 사용자 요청 시 기존 수집 API를 호출합니다. 성과 재계산은 저장 자료만 읽습니다. 주문·새 추천 생성 없음.</p>
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
    {details&&stocks&&held.length>0&&<HoldingsActionOverview stocks={held} refreshKey={refresh} onSelect={id=>{
      const stock=held.find(s=>s.stock_id===id);
      if(stock&&(stock.market==="KOSPI"||stock.market==="KOSDAQ"))onOpenHolding({market:stock.market,ticker:stock.ticker,name:stock.name});else onOpenHoldings();
    }}/>}
  </section>;
}
