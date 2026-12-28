import {useEffect,useState} from "react";

type Metric={positive_slots:number;average:number|null;trades:number;hit:number|null;excess:number|null;mdd:number|null;
  expectancy:number|null;cash:number;unfilled:number;payoff:number|null;sharpe:number|null;index_days:number};
type Study={better:number;worse:number;status:string;samples:number;first:string;last:string;delta:number;versions:number;
  metrics:Record<string,Metric>;loss:Record<string,number>;excluded?:Record<string,number>;
  blocks:{start:string;n:number;delta:number}[];ic:number|null;rank_ic:number|null;ic_days:number};
const labels:Record<string,string>={base:"기존 순서",momentum:"20일 상승률순",breakout:"돌파 실패 제외",
  room:"손익비 확인",combined:"두 조건 모두"};
const omitted:Record<string,string>={invalid:"자료 불완전",late:"시각 부적합",empty:"진입 후보 없음",pending:"평가 전",overlap:"기간 중복"};
const fmt=(n:number|null,unit="%")=>n==null?"—":n.toFixed(2)+unit;

function Comparison(){
  const [market,setMarket]=useState("KOSPI");
  const [period,setPeriod]=useState("5");
  const [cost,setCost]=useState("30");
  const [slip,setSlip]=useState("5");
  const [report,setReport]=useState<{key:string;data:Study}|null>();
  const key=new URLSearchParams({market,horizon:period,cost_bp:cost,slip_bp:slip}).toString();
  useEffect(()=>{
    const ctrl=new AbortController();
    const timer=setTimeout(()=>{
      void fetch("/api/market/screen-study?"+key,{signal:ctrl.signal,cache:"no-store"}).then(async r=>{
        if (!r.ok) throw Error();
        const data=await r.json();
        if (!ctrl.signal.aborted) setReport({key,data});
      }).catch(()=>{if(!ctrl.signal.aborted)setReport(null);});
    },150);
    return ()=>{clearTimeout(timer);ctrl.abort();};
  },[key]);
  const v=report?.key===key?report.data:null;
  return <div className="review-card">
    <div className="live-bar">
      <select aria-label="검증 시장" value={market} onChange={e=>setMarket(e.target.value)}>
        <option>KOSPI</option><option>KOSDAQ</option>
      </select>
      <select aria-label="보유 기간" value={period} onChange={e=>setPeriod(e.target.value)}>
        <option value="1">당일 종가</option><option value="5">5거래일째 종가</option>
      </select>
      <label>왕복 비용 <select value={cost} onChange={e=>setCost(e.target.value)}>
        {["0","20","30","50"].map(x=><option key={x} value={x}>{Number(x)/100}%</option>)}</select></label>
      <label>체결 오차 편도 <select value={slip} onChange={e=>setSlip(e.target.value)}>
        {["0","5","10","20"].map(x=><option key={x} value={x}>{Number(x)/100}%</option>)}</select></label>
    </div>
    {!v?<p>{report===null?"기록 조회 실패":"기록 대조 중"}</p>:v.status!=="READY"?
      <p>비교할 추천 기록과 이후 확정 시세가 부족합니다.</p>:<>
      <p><b>두 조건 적용 시 기존 대비 {fmt(v.delta,"%p")}</b> · 구간당 평균 · {v.samples}회 ({v.first}~{v.last})</p>
      <small>기존보다 개선 {v.better}회 · 악화 {v.worse}회 · 같은 값 {v.samples-v.better-v.worse}회 · 과거 비교용</small>
      {Object.entries(v.metrics).map(([name,m])=><details key={name}>
        <summary>{labels[name]} · 평균 {fmt(m.average)} · 수익 거래 {fmt(m.hit)} ({m.trades}건 중)</summary>
        <p>세 자리 중 수익 비율 {fmt(m.positive_slots)} · 거래당 순수익 {fmt(m.expectancy)} · 평균 이익/손실 {fmt(m.payoff,"배")} · 현금 {m.cash}칸 · 미체결 가정 {m.unfilled}칸</p>
        <p>지수 대비 {fmt(m.excess,"%p")} ({m.index_days}회) · 구간 말 기준 최대 낙폭 {fmt(m.mdd)} · 구간 샤프 {fmt(m.sharpe,"")} (무위험 0, 연율화 제외)</p>
      </details>)}
      <details><summary>손실 {v.loss.total??0}건과 시기별 차이</summary>
        <p>기존 후보 손실과 겹친 상황 · 지수 하락 {v.loss.market_down??0} · 돌파 후 밀림 {v.loss.failed??0} · 시가가 목표 이상 {v.loss.gap??0} {period==="5" && "· 첫날 상승 후 반락 "+(v.loss.decay??0)} (중복 가능, 인과 미확인)</p>
        {v.blocks.map(b=><div key={b.start}>{b.start}부터 {b.n}회 · 기존 대비 {fmt(b.delta,"%p")}</div>)}
        <p>20일 상승률과 이후 순수익의 상관 · IC {fmt(v.ic,"")} · 순위 IC {fmt(v.rank_ic,"")} ({v.ic_days}회) · 스캐너 버전 {v.versions}개</p>
      </details>
    </>}
    {v?.excluded && <small>{Object.entries(v.excluded).map(([k,n])=>omitted[k]+" "+n+"건").join(" · ")}</small>}
    <details><summary>계산 방법과 한계</summary>
      <p>다음 거래일 08시 전 저장된 마지막 추천에서 진입 후보 앞 3개를 동일 비중으로 비교합니다. 다음 시가 진입, 단일가 하루는 미체결 가정, 중간 손절 없이 선택한 종가까지 보유합니다.</p>
      <p>당일 고가가 이전 20일 고점을 넘고 종가가 다시 내려온 경우를 제외하거나, 비용을 뺀 1차 목표 이익이 손절 손실 이상인 경우만 남깁니다. 빈자리는 현금입니다.</p>
      <small>보유 기간 중복과 시세 누락일 제외 · 실제 체결 및 장중 재평가 성과 미확인 · 표본 누락과 시세 정정의 영향이 있을 수 있습니다.</small>
    </details>
  </div>;
}

export function ScreenStudy(){
  const [open,setOpen]=useState(false);
  return <details onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>추천 필터 검증 · 비용을 빼도 나아졌을까?</summary>
    {open && <Comparison/>}
  </details>;
}
