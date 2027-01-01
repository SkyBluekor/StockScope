import { MoreInfo } from "./ReadingMode";
import {performanceSeed} from "../services/seedPlan";
import {useState} from "react";
import {strategyLabel} from "../services/strategyLabels";
import "./recommendationPerformanceReview.css";

type Arm={net_pnl_won:number;net_return_pct:number;max_drawdown_pct:number|null;closed_win_rate_pct:number|null;profit_factor:number|null;average_win_won:number|null;average_loss_won:number|null;average_closed_net_pnl_won:number|null;closed_count:number;open_count:number;entered_count:number;entry_signal_day_count:number;observed_signal_day_count:number;no_entry_signal_day_count:number};
type Point={date:string;baseline_return_pct:number;candidate_return_pct:number};
type Change={capture_id:string;sample_index:number;name?:string;ticker:string;market:string;strategy:string;signal_date:string;baseline_state:string;candidate_state:string;candidate_reason?:string;baseline_shares?:number;candidate_shares?:number;baseline_net_pnl_won?:number;candidate_net_pnl_won?:number};
type Comparison={status:string;strategy_options:string[];excluded_strategy:string;baseline:Arm;candidate:Arm|null;delta:{net_pnl_won:number;net_return_pp:number;max_drawdown_pp:number|null}|null;excluded_signal_count?:number;cash_only_candidate?:boolean;changed_trades:Change[];paired_daily:Point[];production_change_allowed:boolean;independent_validation_completed:boolean;decision:string};
type Report={contract:string;status:string;reason?:string;detail?:string;read_only:boolean;production_change_allowed:boolean;performance_conclusion_allowed:boolean;assumptions?:{initial_capital_won:number;position_limit:number;holding_days:number;round_trip_cost_pct:number;window_days:number;reference_date:string;cutoff:string};coverage?:{capture_count:number;candidate_count:number;session_count:number};comparison?:Comparison};
const won=(n?:number|null)=>n==null?"—":(n>0?"+":"")+n.toLocaleString("ko-KR",{maximumFractionDigits:0})+"원";
const pct=(n?:number|null)=>n==null?"—":(n>0?"+":"")+n.toFixed(2)+"%";
const pp=(n?:number|null)=>n==null?"—":(n>0?"+":"")+n.toFixed(2)+"%p";
const num=(n?:number|null)=>n==null?"—":n.toFixed(2);
const states:Record<string,string>={OPEN:"보유 중",CLOSED:"청산",NON_ENTRY:"미진입",POSITION_LIMIT:"보유 한도",ALREADY_HELD:"중복 보유",INSUFFICIENT_AVAILABLE_CASH:"현금 부족",RESEARCH_STRATEGY_EXCLUDED:"연구용 제외"};
const reasons:Record<string,string>={NO_CAPTURES:"저장 추천 없음",CALENDAR_UNRESOLVED:"확정 거래일 자료 부족",CAPTURE_LIMIT:"회차 한도 초과",CANDIDATE_LIMIT:"후보 한도 초과",SIGNAL_EVIDENCE_UNAVAILABLE:"추천 재생 근거 부족",STRATEGY_NOT_IN_SAVED_SIGNALS:"선택 전략이 저장 신호에 없음",SOURCE_CHANGED:"계산 중 자료 변경",SOURCE_UNAVAILABLE:"저장 자료 확인 불가"};
function PairedCurve({points}:{points:Point[]}){
  if(!points.length||points.some((p,i)=>!Number.isFinite(p.baseline_return_pct)||!Number.isFinite(p.candidate_return_pct)||(i>0&&p.date<=points[i-1].date)))return <p>일별 비교 자료 확인 불가</p>;
  const vals=points.flatMap(p=>[p.baseline_return_pct,p.candidate_return_pct]),lo=Math.min(0,...vals),hi=Math.max(0,...vals),pad=Math.max(.1,(hi-lo)*.08);
  const x=(i:number)=>65+620*i/Math.max(1,points.length-1),y=(n:number)=>15+160*(hi+pad-n)/(hi-lo+2*pad);
  return <div className="paper-equity-chart"><svg viewBox="0 0 705 208" role="img" aria-label="기준 전략과 제외 후보 누적 수익률 비교">
    {[0,.25,.5,.75,1].map(f=>{const v=lo-pad+(hi-lo+2*pad)*f;return <g key={f}><line x1="65" x2="685" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".12"/><text x="59" y={y(v)+3} textAnchor="end" fill="currentColor" fontSize="10">{pct(v)}</text></g>})}
    {(["baseline_return_pct","candidate_return_pct"] as const).map((key,i)=><g key={key}><polyline fill="none" stroke={i?"#55a795":"#478cbd"} strokeWidth="2.3" strokeDasharray={i?"6 3":undefined} points={points.map((p,j)=>x(j)+","+y(p[key])).join(" ")}/>{points.length===1&&<circle cx={x(0)} cy={y(points[0][key])} r="3" fill={i?"#55a795":"#478cbd"}/>}</g>)}
    <text x="65" y="199" fontSize="10" fill="currentColor">{points[0].date}</text><text x="685" y="199" textAnchor="end" fontSize="10" fill="currentColor">{points[points.length-1].date}</text></svg><div className="paper-chart-legend"><span><i style={{background:"#478cbd"}}/>기준선</span><span><i style={{background:"#55a795"}}/>전략 제외 후보</span></div></div>;
}
export default function SavedStrategyComparison(){
  const [capital,setCapital]=useState(()=>String(performanceSeed()?.initial_capital_won??10000000)),[slots,setSlots]=useState(()=>performanceSeed()?.position_limit??5),[windowDays,setWindowDays]=useState(30),[days,setDays]=useState(20),[cost,setCost]=useState(()=>String(performanceSeed()?.round_trip_cost_pct??.3));
  const [excluded,setExcluded]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[report,setReport]=useState<Report|null>(null);
  const amount=Number(capital),fee=Number(cost),a=report?.assumptions,comp=report?.comparison;
  const valid=capital.trim()!==""&&cost.trim()!==""&&Number.isInteger(amount)&&amount>=1&&amount<=100000000&&Number.isFinite(fee)&&fee>=0&&fee<=5;
  const dirty=!!a&&(a.initial_capital_won!==amount||a.position_limit!==slots||a.window_days!==windowDays||a.holding_days!==days||a.round_trip_cost_pct!==fee);
  async function run(key:string){
    if(busy||!valid)return;
    setBusy(true);setError("");setReport(null);
    if(!key)setExcluded("");
    try{
      const q=new URLSearchParams({excluded_strategy:key,initial_capital_won:String(amount),position_limit:String(slots),window_days:String(windowDays),holding_days:String(days),round_trip_cost_pct:String(fee)});
      const res=await fetch("/api/simulation/prospective/paper-strategy-comparison?"+q,{cache:"no-store"});
      if(!res.ok)throw Error("전략 비교 조회 실패");
      const next:Report=await res.json();
      if(next.contract!=="STOCKSCOPE_SAVED_STRATEGY_COMPARISON_V1"||next.read_only!==true||next.production_change_allowed!==false||next.performance_conclusion_allowed!==false)throw Error("전략 비교 계약 확인 실패");
      if(["READY","SELECT_STRATEGY"].includes(next.status)&&(!next.assumptions||!next.comparison||!Array.isArray(next.comparison.strategy_options)||next.comparison.excluded_strategy!==key||next.comparison.independent_validation_completed!==false||
        next.assumptions.initial_capital_won!==amount||next.assumptions.position_limit!==slots||next.assumptions.window_days!==windowDays||next.assumptions.holding_days!==days||next.assumptions.round_trip_cost_pct!==fee))throw Error("전략 비교 조건 불일치");
      setReport(next);
    }catch(e){setError(e instanceof Error?e.message:"전략 비교 조회 실패");}finally{setBusy(false);}
  }
  const b=comp?.baseline,k=comp?.candidate;
  const metrics:Array<[string,string,string]>=b&&k?[
    ["누적 순손익",won(b.net_pnl_won),won(k.net_pnl_won)],["누적 수익률",pct(b.net_return_pct),pct(k.net_return_pct)],
    ["최대 낙폭",pct(b.max_drawdown_pct==null?null:-b.max_drawdown_pct),pct(k.max_drawdown_pct==null?null:-k.max_drawdown_pct)],
    ["손익계수 (PF)",num(b.profit_factor),num(k.profit_factor)],["청산 승률",pct(b.closed_win_rate_pct),pct(k.closed_win_rate_pct)],
    ["평균 이익",won(b.average_win_won),won(k.average_win_won)],["평균 손실",won(b.average_loss_won),won(k.average_loss_won)],
    ["청산당 평균 순손익",won(b.average_closed_net_pnl_won),won(k.average_closed_net_pnl_won)],
    ["청산 / 보유",b.closed_count+" / "+b.open_count,k.closed_count+" / "+k.open_count],
    ["진입 신호일 / 관측 신호일",b.entry_signal_day_count+" / "+b.observed_signal_day_count,k.entry_signal_day_count+" / "+k.observed_signal_day_count],
    ["미진입 신호일",String(b.no_entry_signal_day_count),String(k.no_entry_signal_day_count)]
  ]:[];
  return <section className="scanner-capture-journal paper-review" aria-label="저장 추천 기반 전략 개선">
    <header className="scanner-capture-journal-head"><div><strong>전략 개선 후보 비교</strong></div></header>
    <p className="scanner-capture-journal-note">독립 검증 미완료 · 연구 전용 · 운영 전략 변경 없음</p>
    <MoreInfo><summary>비교 방법</summary><p>저장된 추천에서 선택한 전략의 진입을 제외하고, 같은 자본과 날짜로 비교합니다. 원본 추천의 순위와 후보 목록은 유지합니다.</p></MoreInfo>
    <div className="paper-controls">
      <label>시작 투자금<input type="number" min="1" max="100000000" disabled={busy} value={capital} onChange={e=>setCapital(e.target.value)}/></label>
      <label>최대 보유<select disabled={busy} value={slots} onChange={e=>setSlots(Number(e.target.value))}>{[1,2,3,5,10,20].map(n=><option key={n} value={n}>{n}개</option>)}</select></label>
      <label>추천 기간<select disabled={busy} value={windowDays} onChange={e=>setWindowDays(Number(e.target.value))}>{[[7,"1주"],[30,"1개월"],[90,"3개월"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      <label>보유기간<select disabled={busy} value={days} onChange={e=>setDays(Number(e.target.value))}>{[5,10,20].map(n=><option key={n} value={n}>{n}거래일</option>)}</select></label>
      <label>왕복 비용 (%)<input type="number" min="0" max="5" step=".05" disabled={busy} value={cost} onChange={e=>setCost(e.target.value)}/></label>
      <button type="button" className="paper-run" disabled={busy||!valid} onClick={()=>void run("")}>기준 전략 확인</button>
      {comp&&<><label>제외 전략<select value={excluded} disabled={busy||dirty} onChange={e=>setExcluded(e.target.value)}><option value="">전략 선택</option>{comp.strategy_options.map(s=><option key={s} value={s} title={s}>{strategyLabel(s)}</option>)}</select></label><button type="button" className="paper-run" disabled={busy||dirty||!valid||!excluded} onClick={()=>void run(excluded)}>동일 자본 비교</button></>}
    </div>
    {busy&&<p role="status">저장 추천 원본과 확정 시세를 비교합니다.</p>}{error&&<p role="alert">{error}</p>}
    {report&&!["READY","SELECT_STRATEGY"].includes(report.status)&&<p role="status">비교 보류 · {reasons[report.reason??""]??report.reason??report.status} {report.detail}</p>}
    {a&&comp&&<><p>평가일 {a.cutoff} · {a.window_days}일 · {report?.coverage?.capture_count}회차 · {report?.coverage?.session_count}거래일</p>{dirty&&<p role="status">조건 변경됨 · 기준 전략부터 다시 확인하세요.</p>}
      {b&&<p>기준선 순손익 {won(b.net_pnl_won)} · 청산 {b.closed_count}건 · 진입 {b.entered_count}건</p>}
      {report?.status==="SELECT_STRATEGY"&&<p>확인된 저장 전략에서 비교 대상을 선택하세요. 성과가 낮다는 이유만으로 자동 제외하지 않습니다.</p>}
      {report?.status==="READY"&&k&&comp.delta&&<>
        {excluded!==comp.excluded_strategy&&<p role="status">현재 결과는 {strategyLabel(comp.excluded_strategy)} 제외 기준입니다. 다시 비교하세요.</p>}
        <p><strong>{strategyLabel(comp.excluded_strategy)} 제외</strong> · {comp.excluded_signal_count}개 진입 신호 · 변경 거래 {comp.changed_trades.length}건</p>
        {comp.cash_only_candidate&&<p role="status">제외 후보는 가상 진입이 없는 현금 보유 모형입니다. 전략 개선으로 판정하지 않습니다.</p>}
        <div className="paper-kpis"><div><small>순손익 차이</small><strong>{won(comp.delta.net_pnl_won)}</strong></div><div><small>수익률 차이</small><strong>{pp(comp.delta.net_return_pp)}</strong></div><div><small>최대 낙폭 크기 차이</small><strong>{pp(comp.delta.max_drawdown_pp)}</strong><small>음수면 감소</small></div></div>
        <PairedCurve points={comp.paired_daily}/>
        <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>성과 지표</th><th>기준선</th><th>선택 전략 제외</th></tr></thead><tbody>{metrics.map(([n,bv,cv])=><tr key={n}><th>{n}</th><td>{bv}</td><td>{cv}</td></tr>)}</tbody></table></div>
        <details><summary>진입·수량·손익 변경 거래 ({comp.changed_trades.length}건)</summary><div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>추천일 / 종목</th><th>기준선</th><th>제외 후보</th></tr></thead><tbody>{comp.changed_trades.map(t=><tr key={t.capture_id+":"+t.sample_index}><th>{t.name||t.ticker}<small>{t.signal_date} · {strategyLabel(t.strategy)}</small></th><td>{states[t.baseline_state]??t.baseline_state}<small>{t.baseline_shares??"—"}주 · {won(t.baseline_net_pnl_won)}</small></td><td>{states[t.candidate_reason??""]??states[t.candidate_state]??t.candidate_state}<small>{t.candidate_shares??"—"}주 · {won(t.candidate_net_pnl_won)}</small></td></tr>)}</tbody></table></div></details>
      </>}
    </>}
    <p className="scanner-capture-journal-note">최대 30회차·1,000후보, 고정 슬롯과 T+2 결제 가정. 같은 과거 자료에서 비교한 탐색 결과이며 시장 국면별 독립 표본, 사전 등록된 미래 검증 및 shadow 결과가 없습니다. 정식 전략 집합 개선 연구 등록·순차 검증·승인·롤백은 기존 전략 운영 메뉴에서 별도로 확인합니다.</p>
  </section>;
}
