import {useEffect,useState} from "react";
import type {Reading,Check,Review,diagnose} from "./liveScreen";

const display=(x:number|null,unit="")=>x==null?"미확인":x.toLocaleString("ko-KR",{maximumFractionDigits:2})+unit;

export function useReview(rows:Reading[],ready:boolean,active=ready,scope="") {
  const [data,setData]=useState<{source:Reading[];review:Review;scope:string}>();
  useEffect(()=>{
    if (!ready || !rows.length) return;
    const params=new URLSearchParams();
    for (const {source:{stock}} of rows) {
      const s=stock.strategy?.toLowerCase();
      if (s && s!=="no_trade") params.append("row",[stock.market,stock.code,s,stock.data_date.replace(/-/g,"")].join(","));
    }
    const ctrl=new AbortController();
    const empty={rows:[],markets:{}};
    async function load() {
      try {
        if (!params.size) throw Error();
        const r=await fetch("/api/market/live-review?"+params,{signal:ctrl.signal,cache:"no-store"});
        const review=await r.json() as Review;
        if (!r.ok || !Array.isArray(review?.rows) || !review.markets) throw Error();
        if (!ctrl.signal.aborted) setData({source:rows,review,scope});
      } catch { if (!ctrl.signal.aborted) setData({source:rows,review:empty,scope}); }
    }
    void load();
    return ()=>ctrl.abort();
  },[rows,ready,scope]);
  // diagnose still requires the exact price, receipt time and strategy for each row.
  return active && data?.scope===scope?data.review:undefined;
}

export function Regime({review}:{review:Review}) {
  return <div className="live-bar">{Object.entries(review.markets).map(([name,m])=>
    <small key={name}>{name} {m.regime==="UNKNOWN"?"시장 방향 미확인":<>
      <b>{m.regime==="TREND_DOWN"?"약세":m.regime==="TREND_UP"?"강세":"혼조"}</b> · 지수 {display(m.change,"%")} · 상승 {m.up} / 하락 {m.down}
      <details><summary>시장 판단 근거</summary>보합 {m.flat} · 상승/하락 비율 {display(m.ratio)} · 지수 20일 {display(m.momentum,"%")}<br/>
        지수의 오늘 방향과 20일 방향, 상승·하락 다수 방향이 일치해야 강세나 약세로 표시합니다.</details>
    </>}</small>)}</div>;
}

type Frames={status:string;as_of:string;bars:{size:number;status:string;end:string;change:number;elapsed:number}[]};
function Minutes({code}:{code:string}){
  const [state,setState]=useState("idle");
  const [data,setData]=useState<Frames>();
  async function load(){
    setState("loading"); setData(undefined);
    try {
      const res=await fetch("/api/market/minutes/"+code,{cache:"no-store"});
      const result=await res.json() as Frames;
      if (!res.ok || result.status!=="READY" || !Array.isArray(result.bars)) throw Error();
      setData(result); setState("ready");
    } catch {setState("failed");}
  }
  return <div className="live-bar">
    <button type="button" disabled={state==="loading"} onClick={()=>void load()}>{state==="loading"?"조회 중":"분봉 확인"}</button>
    {state==="failed" && <small>조회 실패 또는 장 전환 · 다시 확인하세요.</small>}
    {data && <small>{data.as_of.slice(11,16)} 조회 · 진행 중인 봉 제외</small>}
    {data?.bars.map(b=><small key={b.size}>{b.size}분 · {b.status==="CLOSED"?b.end+" 마감 "+display(b.change,"%"):
      b.status==="GAP"?"시세 누락":"첫 봉 대기"} · 다음 봉 {b.elapsed}분 경과</small>)}
  </div>;
}

export function Evidence({check,verdict}:{check:Check;verdict:ReturnType<typeof diagnose>}){
  const {signal:s,ratio}=verdict;
  const {stock,candidate}=check.source;
  const evidence=candidate?.historical_evidence;
  return <details className="live-note"><summary>근거 · {stock.strategy_easy_name} · 분봉 보기</summary>
    {s && <>
      <small>진행 중인 일봉 · {s.trade_time?"체결 시각 확인":"수신 시각 기준, 체결 지연 여부 미확인"} · 기존 조건 {check.label}</small>
      <small>20일선 {display(s.ma20,"원")} · RSI(14) {display(s.rsi)} · 평균 변동폭 {display(s.atr,"%")} · 직전 20일 고점 {display(s.high,"원")} · 거래대금 중앙값 {display(s.liquidity==null?null:s.liquidity/1e8,"억 원")}</small>
      <small>20일 시장 대비 {display(s.excess,"%p")} · 조회한 같은 업종 {s.peers}개 대비 {display(s.sector,"%p")}
        {" "}· 통합 누적량 / 이전 20일 KRX 평균 {display(s.volume,"배")} (채점 제외)</small>
      {!!s.positive.length && <small>충족 · {s.positive.join(" / ")}</small>}
      {!!s.missing.length && <small>미충족 또는 미확인 · {s.missing.join(" / ")}</small>}
      {!!s.risk.length && <small>주의 · {s.risk.join(" / ")}</small>}
    </>}
    <small>왕복 비용 반영 1차 손익비 {display(ratio,"배")} · {evidence?.sample_sufficient && evidence.verified?
      "기존 전략 "+evidence.sample_count+"건 · 평균 순수익 "+display(evidence.average_net_return_pct,"%"):"과거 검증 자료 부족"} · 장중 조건 성과 별도 검증 필요</small>
    <Minutes code={stock.code}/>
  </details>;
}
