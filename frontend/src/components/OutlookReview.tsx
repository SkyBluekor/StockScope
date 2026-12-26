import { useEffect, useState } from "react";
import { fetchStockChart } from "../services/api";
import { horizons, type PriceBasis, type Horizon } from "../services/priceOutlook";
import { MoreInfo } from "./ReadingMode";
import { minimumBlocks } from "../services/profitOutlook";
import { accuracy, profitAccuracy, readPredictions, record, type Prediction } from "../services/outlookLedger";

const money=(v:number)=>Math.round(v).toLocaleString("ko-KR")+"원";
const pct=(n:number)=>n.toFixed(1)+"%";
const modelNames:Record<string,string>={flat:"종가 유지",median:"수익률 중앙값",similar:"유사 구간",lightgbm:"LightGBM"};
type Comparison={status:string;market:string;code:string;price:number;days:number;as_of:string;required:number;
  trials:number;models:{model:string;estimate:number;error:number}[]};

export function ModelReview({basis,days}:{basis:PriceBasis;days:Horizon}) {
  const [result,setResult]=useState<Comparison|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  async function compare(){
    setBusy(true);setError(false);
    try{
      const query=new URLSearchParams({market:basis.market,as_of:basis.data_date,days:String(days)});
      const response=await fetch("/api/stocks/"+encodeURIComponent(basis.code)+"/outlook-models?"+query);
      if(!response.ok)throw Error();
      const value:Comparison=await response.json();
      if(value.market!==basis.market||value.code!==basis.code||value.price!==basis.current_price||
        value.days!==days||value.as_of!==basis.data_date||!["READY","INSUFFICIENT"].includes(value.status)
        ||(value.status==="READY"&&!Array.isArray(value.models)))throw Error();
      setResult(value);
    }catch{setError(true);}finally{setBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!result&&!busy)void compare();}}>
    <summary>예측 방법별 오차 비교</summary>
    {error ? <p>기준 일봉과 분석 서버를 확인하세요.</p> : busy ? <p>저장 일봉으로 비교 중…</p>
      : result?.status==="INSUFFICIENT" ? <p>연속 일봉 {result.required}개 이상 필요해요.</p>
      : result && <>
        <p>같은 시점 {result.trials}회 검증 · 평균 절대 백분율 오차가 낮을수록 실제 종가에 가까웠어요.</p>
        {result.models.map(m=><div className="outlook-line" key={m.model}><strong>{modelNames[m.model]}</strong><span>{money(m.estimate)}</span><span>오차 {pct(m.error)}</span></div>)}
        {!result.models.some(m=>m.model==="lightgbm") && <p>LightGBM이 설치되지 않았거나 실행되지 않았어요.</p>}
        <p>최근 20일의 등락과 변동성을 이용해 과거 유사 구간 10개와 비교해요. 비교 결과는 자동 적용되지 않아요.</p>
      </>}
  </details>;
}

export function PredictionReview({date}:{date?:string|null}) {
  const [rows,setRows]=useState<Prediction[]>([]);
  const [failed,setFailed]=useState(false);
  const [reload,setReload]=useState(0);
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState("ALL");
  useEffect(()=>{
    let active=true;
    const timer=window.setTimeout(async()=>{
      setBusy(true);setFailed(false);
      try{
        const list=readPredictions();
        setRows(list);
        // A trading horizon cannot mature in fewer calendar days than sessions.
        const cutoff = date && !reload ? Date.parse(date) : Date.now() + 9*3600000;
        const pending=list.filter(p=> (reload>0 || (!p.actual && !p.excluded))
          && Date.parse(p.date)+p.days*86400000<=cutoff);
        const stocks=new Map(pending.map(p=>[p.market+p.code,p]));
        for(const p of stocks.values()){
          if(!active)break;
          try{
            const chart=await fetchStockChart(p.code,p.market,"3y");
            if(active)record(chart);
          }catch{if(active)setFailed(true);}
        }
        if(active)setRows(readPredictions());
      }catch{if(active)setFailed(true);}finally{if(active)setBusy(false);}
    },0);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[date,reload]);
  if(!rows.length&&!failed)return null;
  const visible=rows.filter(p=>filter==="ALL"||filter===String(p.days));
  const stats=accuracy(visible);
  const results=horizons.map(days=>({days,check:profitAccuracy(visible,days)}));
  return <details className="seed-extra outlook-history">
    <summary>주가 예측 성적표 · 전체 {rows.length}건 중 {rows.filter(p=>p.actual).length}건 채점</summary>
    <div className="outlook-head">
      <select aria-label="채점 기간" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="ALL">모든 기간</option>
        {horizons.map(n=><option key={n} value={n}>{n}거래일</option>)}
      </select>
      <button disabled={busy} onClick={()=>setReload(n=>n+1)}>{busy?"확인 중…":"저장 시세로 다시 확인"}</button>
    </div>
    {visible.some(p=>p.excluded || p.latePrice || p.lateProfit) && <p>시세 이상·시점 문제로 일부 채점 제외 {visible.filter(p=>p.excluded || p.latePrice || p.lateProfit).length}건 · 시세 정정 후 다시 확인하세요.</p>}
    {failed && <p role="alert">일부 기록이나 일봉을 불러오지 못했어요. 미확인 결과는 채점에서 제외해요.</p>}
    {results.map(({days,check})=>{
      return check && <div key={days} className="profit-check">
        <b>{days}거래일</b><span>평균 추정 {pct(check.predicted)}</span>
        <strong>수익 비율 {pct(check.actual)} ({check.wins}/{check.count})</strong>
        <small>가상 평균 {pct(check.average)} · 중복 기간 {check.overlap}건 제외{check.count<minimumBlocks?" · 표본 부족":""}</small>
      </div>;
    })}
    {stats && <div className="seed-plan"><strong>방향 적중 {pct(stats.direction)}</strong><span>범위 안 {pct(stats.coverage)}</span>
      <span>평균 절대 백분율 오차 {pct(stats.error)} · 종가 유지 {pct(stats.flat)}</span></div>}
    <MoreInfo><summary>채점 기준과 수익 확률 오차</summary>
      {results.map(({days,check:s})=>{
        return s && <p key={days}>{days}거래일 확률 오차 {s.error.toFixed(3)} · 기본 빈도 {s.baseline.toFixed(3)} (브라이어 점수, 낮을수록 정확)</p>;
      })}
      <p>종가와 수익 확률의 첫 예측을 따로 저장해요. 다시 확인하면 최초 예측은 그대로 두고 결과만 갱신해요. 수익은 다음 시가부터 기간 말 종가까지 최초 설정 비용을 뺀 가상 결과예요. 같은 종목·기간의 겹치는 매매는 한 번만 세고, 종가 오차는 전체로 계산해요. 수익 확률이나 거래 가능한 시세가 없는 내역은 수익 집계에서 제외해요.</p>
    </MoreInfo>
    <div className="seed-table"><table><thead><tr><th>종목코드</th><th>기준일</th><th>기간</th><th>예상 종가</th><th>실제 종가</th><th>결과</th><th>수익 확률 추정</th><th>기대수익률</th><th>가상 순수익률</th></tr></thead>
      <tbody>{visible.slice(0,50).map(p=><tr key={p.market+p.code+p.date+p.days}><th>{p.code}</th><td>{p.date}</td>
        <td>{p.days}거래일</td><td>{p.estimate===undefined?"—":money(p.estimate)}</td>
        <td>{p.actual?money(p.actual):"—"}<small>{p.end}</small></td>
        <td>{p.excluded || (p.latePrice?"종가 사후 조회":p.actual?(p.estimate===undefined?"수익만 채점":"오차 "+pct(100*Math.abs(p.actual-p.estimate)/p.actual)):"대기")}</td>
        <td>{p.lateProfit?"사후 조회 제외":p.profit ? pct(100*p.profit.probability) : "—"}</td>
        <td>{p.profit?.expected===undefined?"—":pct(p.profit.expected)}</td>
        <td>{p.net===undefined?"—":pct(p.net)}{p.profit && <small>비용 {p.profit.fee}%</small>}</td></tr>)}</tbody>
    </table></div>
    {visible.length>50&&<p>최근 50건을 표시합니다. 집계는 전체 기록 기준입니다.</p>}
  </details>;
}
