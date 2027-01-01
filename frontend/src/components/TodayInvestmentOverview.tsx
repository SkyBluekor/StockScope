import { PredictionReview } from "./OutlookReview";
import {performanceSeed} from "../services/seedPlan";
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
  const held=stocks?.filter(s=>s.positions.some(p=>p.status==="OPEN"&&["MANUAL","BROKER"].includes(p.account_kind)&&p.broker_environment?.toUpperCase()!=="VIRTUAL"))??[];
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
    if(claimDailyPortfolioRefresh(confirmedDay))void recalculate(autoArchive,autoArchive?confirmedDay:undefined,true);
  },[auto,autoArchive,marketLoading,busy,confirmedDay,last,historical]);
  async function recalculate(saveToServer=false,expectedCutoff?:string,autoRun=false){
    if(running.current)return;
    running.current=true;setBusy("performance");setMessage("");setError("");
    const controller=new AbortController();calculation.current=controller;
    const inputs={...(last?.inputs??defaultPortfolioInputs)};
    const seed=performanceSeed();
    // Never replace an archived/fixed account or alter an existing scheduled replay.
    if(seed && !inputs.fixed_start && !autoRun) {
      inputs.initial_capital_won=seed.initial_capital_won;
      inputs.position_limit=seed.position_limit;
      inputs.round_trip_cost_pct=seed.round_trip_cost_pct;
    }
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
  const seed=performanceSeed();
  return <section className="today-investment" aria-label="오늘의 투자 현황">
    {seed && <div className="seed-plan"><strong>탐색 투자금 {won(seed.initial_capital_won)}</strong>
      <span>{seed.position_limit}종목 · 종목당 {won(seed.purchase_budget_won)} · 왕복 비용 {seed.round_trip_cost_pct}%</span>
      <button className="flow-jump" onClick={()=>onOpenPerformance("portfolio")}>가상 성과 확인 →</button>
    </div>}
    <div className="today-investment-grid">
      <article>
        <button className="flow-jump" onClick={onOpenHoldings}>보유 관리 →</button>
        <strong>{listError || (stocks ? "실제 보유 "+held.length+"종목" : "보유 확인 중…")}</strong>
        {held.length > 0 && <small>{held.slice(0,2).map(row=>row.name||row.ticker).join(" · ")}{held.length>2 && " 외 "+(held.length-2)+"종목"}</small>}
        {held.length > 0 && <button disabled={!!busy} aria-expanded={details} onClick={()=>setDetails(v=>!v)}>
          {details ? "대응 접기" : "손익·대응 확인"}
        </button>}
      </article>
      <article>
        <button className="flow-jump" onClick={()=>onOpenPerformance("single")}>추천 기록 →</button>
        <strong>{captureError || (latest ? (latest.actual_data_date??"기준일 미확인")+" · 후보 "+latest.returned_candidate_count+"개" : captures ? "저장 추천 없음" : "추천 확인 중…")}</strong>
        {latest?.market_scope && <small>{latest.market_scope==="ALL"?"전체 시장":latest.market_scope}</small>}
        {latest&&commonDate&&normalize(latest.actual_data_date)!==normalize(commonDate)&&<small>시장 기준일과 다름</small>}
      </article>
      <article>
        <button className="flow-jump" onClick={()=>onOpenPerformance("portfolio")}>가상 계좌 →</button>
        {seed && a && (a.initial_capital_won!==seed.initial_capital_won || a.position_limit!==seed.position_limit || a.round_trip_cost_pct!==seed.round_trip_cost_pct)
          && <small>이전 설정의 결과 · 투자금 {won(a.initial_capital_won)}</small>}
        {s&&a ? <>
          <strong className={tone(s.net_pnl_won)}>{won(s.net_pnl_won,true)} · {pct(s.net_return_pct)}</strong>
          <small>{a.cutoff} 평가{(mismatch||historical||last?.stale) && " · 이전 결과, 재평가 필요"}</small>
        </> : <strong>{report ? "계산 보류 · "+portfolioLabel(report.reason||report.status) : "계산 전"}</strong>}
        {last?.serverArchive&&<small role="status">{["SAVED","EXISTS"].includes(last.serverArchive.status)?"서버 이력 저장 확인":"서버 이력 저장 보류 · "+portfolioLabel(last.serverArchive.reason??last.serverArchive.status)}</small>}
      </article>
    </div>
    <PredictionReview date={confirmedDay}/>
    <div className="flow-utilities">
      <details>
        <summary>데이터 갱신</summary>
        <div className="today-investment-actions">
          <button disabled={!!busy} onClick={()=>setRefresh(n=>n+1)}>저장 기록 새로고침</button>
          <button disabled={!!busy||marketLoading} onClick={()=>void refreshMarket()}>{busy==="market"?"시세 준비 중…":"확정 시세 갱신 · 외부 수집"}</button>
        </div>
      </details>
      <details>
        <summary>추천 성과</summary>
        <div className="today-investment-actions">
          <button onClick={()=>onOpenPerformance("series")}>추천별 성과</button>
          <button onClick={()=>onOpenPerformance("loss")}>손실 분석</button>
          <button onClick={()=>onOpenPerformance("improvement")}>전략 비교</button>
        </div>
      </details>
      <details>
        <summary>가상 계좌 계산·저장{auto ? autoArchive ? " · 자동 평가 및 저장 켜짐" : " · 자동 평가 켜짐" : ""}</summary>
        {s&&a&&last&&<>
          <p>가상 원금 {won(a.initial_capital_won)} · {a.fixed_start?"시작 "+a.fixed_start:a.window_days+"일"} · 청산 {won(s.realized_net_pnl_won,true)} · 보유 평가 {won(s.open_net_pnl_won,true)}</p>
          <p>계산 {new Date(last.computedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})} · {last.persisted?"브라우저 저장":"현재 세션"} · 정정 가능</p>
        </>}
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
        <p className="today-investment-note">이 화면이 열려 있을 때 새 확정일마다 브라우저당 한 번만 평가합니다. 서버 자동 저장은 평가일이 일치하는 성공 결과에만 적용됩니다. 실패 시 직접 재시도하세요.</p>
        <div className="today-investment-actions">
        <button type="button" disabled={!!busy} onClick={()=>void recalculate()}>{busy==="performance"?"성과 재계산 중…":"저장 시세로 성과 재계산"}</button>
        <button type="button" disabled={!!busy} onClick={()=>void recalculate(true)}>재계산 후 서버 이력 저장</button>
        </div>
      </details>
    </div>
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
    {details&&stocks&&held.length>0&&<HoldingsActionOverview stocks={stocks} refreshKey={refresh} onSelect={id=>{
      const stock=held.find(s=>s.stock_id===id);
      if(stock&&(stock.market==="KOSPI"||stock.market==="KOSDAQ"))onOpenHolding({market:stock.market,ticker:stock.ticker,name:stock.name});else onOpenHoldings();
    }}/>}
  </section>;
}
