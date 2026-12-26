import {useReviewBudget} from "./ReviewBudget";
import {MoreInfo} from "./ReadingMode";

import CaptureObservationJournal from "./CaptureObservationJournal";
import {strategyLabel,strategySearch} from "../services/strategyLabels";
import {useEffect, useRef, useState} from "react";
import "./recommendationPerformanceReview.css";
type Diagnosis={recommendation_verdict:string;entry_gap_pct?:number|null;entry_to_stop_pct?:number|null;entry_to_target1_pct?:number|null;stop_to_exit_pct?:number|null;cost_drag_pp?:number|null;modeled_cost_won?:number|null;stock_close_return_pct?:number|null;market_close_return_pct?:number|null;relative_close_return_pp?:number|null;gross_return_pct?:number|null;net_return_pct?:number|null;signal_date?:string;exit_date?:string};
type Loss={diagnosis?:Diagnosis;capture_id:string;sample_index:number;market:string;ticker:string;name?:string;strategy:string;signal_date:string;entry_date:string;exit_date:string;entry_price?:number;exit_price?:number;stop_price?:number;signal_close?:number;signal_reference_stop?:number;target1_price?:number;net_pnl_won:number;net_return_pct?:number;exit_reason?:string;classification:string;snapshot_hash?:string;policy_id?:string;source_scanner_version?:string;source_input_fingerprint?:string;integrity_category?:string};
type Blocked={capture_id:string;sample_index:number;market:string;ticker:string;name?:string;signal_date:string;prior_loss_capture_id:string;prior_loss_sample_index:number;prior_loss_exit_date:string;net_pnl_won:number|null};
type Comparison={cooldown_sessions:number;status:string;blocked_count:number;avoided_loss_won:number|null;missed_gain_won:number|null;net_difference_won:number|null;baseline_closed_pnl_won:number|null;restricted_closed_pnl_won:number|null;unknown_blocked_count:number;blocked:Blocked[]};
type Report={regime_review?:RegimeReview;contract:string;status:string;read_only:boolean;production_change_allowed:boolean;reason?:string;detail?:string;
  assumptions?:{purchase_budget_won:number;holding_days:number;round_trip_cost_pct:number;window_days:number;reference_date:string;cutoff:string};
  coverage?:{capture_count:number;candidate_count:number;closed_eligible_count:number;loss_count:number;excluded_count:number;excluded?:Record<string,number>};
  losses?:Loss[];strategies?:{strategy:string;closed_count:number;loss_count:number;loss_won:number;net_pnl_won:number;types:Record<string,number>;distinct_signal_days?:number;loss_rate_pct?:number;average_loss_won?:number|null;average_win_won?:number|null}[];comparisons?:Comparison[]};
const classes:Record<string,string>={GAP_STOP:"갭 손절",STOP:"손절",SAME_DAY_STOP_PRIORITY:"동일봉 손절 우선",COST_ERODED_GAIN:"거래비용으로 손실 전환",TRAILING_LOSS:"추적 보호선 청산 손실",TIME_EXIT_LOSS:"기간 종료 손실",OTHER_LOSS:"기타 청산 손실"};
const reasons:Record<string,string>={CAPTURE_LIMIT:"추천 회차 한도 초과",CANDIDATE_LIMIT:"후보 수 한도 초과",CALENDAR_UNRESOLVED:"확정 거래일 자료 부족",NO_CAPTURES:"저장 추천 없음",CAPTURE_UNAVAILABLE:"추천 원본 확인 불가",SOURCE_CHANGED:"조회 중 자료 변경",SOURCE_UNAVAILABLE:"저장 자료 확인 불가",INVALID_SIGNAL:"추천 근거 불일치",INVALID_QUERY:"입력 범위 확인 필요"};
const money=(v?:number|null,signed=false)=>v==null?"—":(signed&&v>0?"+":"")+v.toLocaleString("ko-KR",{maximumFractionDigits:0})+"원";
const hypothesis=(k:string)=>({GAP_STOP:"갭 위험 또는 종목 변동성 조건이 부족했는지 조사",STOP:"진입 조건·손절 거리와 시장 환경 조사",SAME_DAY_STOP_PRIORITY:"일봉 내 체결 순서 불확실성 검토",COST_ERODED_GAIN:"비용 대비 목표 이익 폭 검토",TRAILING_LOSS:"보호선 갱신 및 이익 반납 범위 조사",TIME_EXIT_LOSS:"보유기간·추세 지속성 검토"} as Record<string,string>)[k]??"당시 청산 정책과 가격 근거 검토";
const percent=(v?:number|null)=>typeof v==="number"&&Number.isFinite(v)?(v>0?"+":"")+v.toFixed(2)+"%":"미확인";
const points=(v?:number|null)=>typeof v==="number"&&Number.isFinite(v)?(v>0?"+":"")+v.toFixed(2)+"%p":"미확인";
type RegimeReview = {
  groups: {market:string;strategy:string;regime:string;days:number;wins:number;closed:number;net_won:number;mean_won:number}[];
  skipped: {market:string;strategy:string;regime:string;date:string;ticker:string;causes:string[];net_won:number|null}[];
  pending:number; avoided_won:number; missed_won:number; baseline_won:number|null;
  filtered_won:number|null; delta_won:number|null;
};

const regimes:Record<string,string>={TREND_UP:"상승",TREND_DOWN:"하락",RANGE:"횡보",UNKNOWN:"자료 부족"};

function MarketReview({review:r}:{review:RegimeReview}) {
  const [filter,setFilter]=useState("");
  const groups=r.groups.filter(g=>!filter || g.regime===filter);
  return <details className="loss-diagnostic market-review">
    <summary>장세별 전략 성과 · 반복 손실 회피 실험</summary>
    <div className="outlook-head">
      <div role="group" aria-label="추천일 장세">{["","TREND_UP","RANGE","TREND_DOWN","UNKNOWN"].map(k=>
        <button type="button" key={k} aria-pressed={filter===k} onClick={()=>setFilter(k)}>{regimes[k]??"전체"}</button>)}</div>
    </div>
    {groups.length ? <div className="scanner-capture-journal-table-wrap"><table className="paper-table">
      <thead><tr><th>추천일 장세 · 전략</th><th>수익 / 청산</th><th>건당 순손익</th><th>총 순손익</th></tr></thead>
      <tbody>{groups.map(g=><tr key={[g.market,g.regime,g.strategy].join("/")}>
        <th>{regimes[g.regime]} · {strategyLabel(g.strategy)}<small>{g.market} · 추천일 {g.days}일</small></th>
        <td>{g.wins} / {g.closed}</td><td>{money(g.mean_won,true)}</td><td>{money(g.net_won,true)}</td>
      </tr>)}</tbody></table></div> : <p>선택한 장세에 청산 결과가 없어요.</p>}
    <p>추천일 시장 지수가 1% 이상 오르면 상승, 1% 이상 내리면 하락으로 분류해요. 나머지는 횡보예요.</p>
    <strong>전체 장세 · 반복 손실 후 {r.skipped.length}건을 건너뛰었다면</strong>
    {!r.skipped.length ? <p>반복 조건에 맞는 후속 신호가 없어요.</p> : <>
      <div className="paper-kpis">
        <div><small>피한 손실</small><strong>{money(r.avoided_won)}</strong></div>
        <div><small>놓친 이익</small><strong>{money(r.missed_won)}</strong></div>
        <div><small>순손익 차이</small><strong>{r.pending ? r.pending+"건 미확정" : money(r.delta_won,true)}</strong></div>
      </div>
      {r.delta_won!=null && <p>기존 {money(r.baseline_won,true)} → 가정 적용 {money(r.filtered_won,true)}</p>}
      <details><summary>건너뛴 신호 보기</summary>{r.skipped.map((s,i)=>
        <p key={i}>{s.date} · {s.ticker} · {regimes[s.regime]} · {strategyLabel(s.strategy)} · {s.causes.map(k=>classes[k]??k).join(", ")} 반복 · 원래 손익 {money(s.net_won,true)}</p>)}</details>
    </>}
    <p>같은 시장·장세·전략에서 직전 10거래일에 같은 유형으로 손실이 확정된 추천일이 둘 이상이면 건너뛰어요. 당일 청산과 건너뛴 건은 다음 판단에서 제외해요. 조회 기간 안의 개별 가상 손익이며 실제 추천에는 적용하지 않아요.</p>
  </details>;
}

function LossPatterns({losses}:{losses:Loss[]}) {
  const groups = new Map<string,{amount:number; count:number; days:Set<string>}>();
  let total = 0;
  for (const row of losses) {
    if (!Number.isFinite(row.net_pnl_won) || row.net_pnl_won >= 0) continue;
    const group = groups.get(row.classification) ?? {amount:0, count:0, days:new Set<string>()};
    group.amount -= row.net_pnl_won;
    group.count++;
    group.days.add(row.signal_date);
    total -= row.net_pnl_won;
    groups.set(row.classification,group);
  }
  if (!total) return null;
  const ranked = [...groups].sort((a,b)=>b[1].amount-a[1].amount);
  const [key,top] = ranked[0];
  return <details className="loss-diagnostic">
    <summary>손실액이 가장 큰 유형 · {classes[key]??key} {money(-top.amount)} ({(top.amount*100/total).toFixed(1)}%)</summary>
    {ranked.map(([kind,group])=><p key={kind}>
      <strong>{classes[kind]??kind} · {money(-group.amount)}</strong> · {group.count}건 / 추천일 {group.days.size}일 · {hypothesis(kind)}
    </p>)}
    <p>개별 가상 손실을 유형별로 더한 금액입니다. 같은 날의 중복 신호도 포함하며 개선 가설은 실제 추천에 적용되지 않습니다.</p>
  </details>;
}

function LossEvidence({row}:{row:Loss}){
  const d=row.diagnosis;
  return <details className="loss-diagnostic"><summary>손실 원인 근거 보기</summary>
    <p><strong>추천 타당성: 추가 검토 필요</strong> · 손실만으로 잘못된 추천이라고 단정할 수 없습니다.</p>
    <p>{hypothesis(row.classification)}</p>
    {d?<><dl>
      <div><dt>추천 종가 대비 진입가</dt><dd>{percent(d.entry_gap_pct)}</dd></div>
      <div><dt>진입가 대비 손절선</dt><dd>{percent(d.entry_to_stop_pct)}</dd></div>
      <div><dt>진입가 대비 1차 목표</dt><dd>{percent(d.entry_to_target1_pct)}</dd></div>
      {row.classification==="GAP_STOP"&&<div><dt>손절선 대비 청산가</dt><dd>{percent(d.stop_to_exit_pct)}</dd></div>}
      <div><dt>거래 비용 영향</dt><dd>{points(d.cost_drag_pp)} · {money(d.modeled_cost_won)}</dd></div>
      <div><dt>종목 종가 변화</dt><dd>{percent(d.stock_close_return_pct)}</dd></div>
      <div><dt>시장 지수 변화</dt><dd>{percent(d.market_close_return_pct)}</dd></div>
      <div><dt>시장 대비 종목</dt><dd>{points(d.relative_close_return_pp)}</dd></div>
    </dl><p>{d.signal_date}~{d.exit_date} 확정 종가 비교이며 가상 체결 수익률과 별개입니다. {d.relative_close_return_pp==null?"비교 근거 부족":d.relative_close_return_pp<0?"시장보다 종목이 약했습니다. 종목 선정 및 진입 조건을 우선 검토할 단서입니다.": "시장보다 약하지 않았습니다. 진입·청산 조건과 다른 원인을 함께 검토해야 합니다."}</p></>:<p>세부 가격 비교 근거가 아직 없습니다.</p>}
    <p>시장·업종·기업행위 등 원인과 당시 추천의 적정성은 별도 검증이 필요합니다.</p>
  </details>;
}
export default function SavedLossReview(){
  const [source,setSource]=useState<Loss|null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const sourcePanel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (source) {
      sourcePanel.current?.focus({preventScroll:true});
      sourcePanel.current?.scrollIntoView({block:"start"});
    }
  }, [source]);
  const [windowDays,setWindowDays]=useState(30),[days,setDays]=useState(20);
  const {cost,setCost,amount,fee,valid,input}=useReviewBudget();
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[report,setReport]=useState<Report|null>(null);
  const [filter,setFilter]=useState("ALL"),[search,setSearch]=useState(""),[cooldown,setCooldown]=useState(5),[page,setPage]=useState(0);
  const a=report?.assumptions,c=report?.coverage;
  const dirty=!!a&&(a.window_days!==windowDays||a.holding_days!==days||a.purchase_budget_won!==amount||a.round_trip_cost_pct!==fee);
  const rows=(report?.losses??[]).filter(r=>(filter==="ALL"||r.classification===filter)&&[r.name,r.ticker,strategySearch(r.strategy)].some(v=>String(v??"").toLowerCase().includes(search.trim().toLowerCase())));
  const pageCount=Math.max(1,Math.ceil(rows.length/20)),currentPage=Math.min(page,pageCount-1);
  const comparison=report?.comparisons?.find(r=>r.cooldown_sessions===cooldown);
  async function run(){
    if(!valid||busy)return;setBusy(true);setError("");setReport(null);setSource(null);setPage(0);
    try{
      const q=new URLSearchParams({window_days:String(windowDays),holding_days:String(days),purchase_budget_won:String(amount),round_trip_cost_pct:String(fee)});
      const response=await fetch("/api/simulation/prospective/paper-loss-review?"+q,{cache:"no-store"});
      if(!response.ok)throw Error("실패 분석 조회 실패");
      const result:Report=await response.json();
      if(result.contract!=="STOCKSCOPE_SAVED_LOSS_REVIEW_V1"||result.read_only!==true||result.production_change_allowed!==false)throw Error("실패 분석 계약 확인 실패");
      if(result.status==="READY"&&(!result.assumptions||!result.coverage||!Array.isArray(result.losses)||!Array.isArray(result.strategies)||!Array.isArray(result.comparisons)
        ||result.assumptions.window_days!==windowDays||result.assumptions.holding_days!==days||result.assumptions.purchase_budget_won!==amount||result.assumptions.round_trip_cost_pct!==fee))throw Error("조회 조건 불일치");
      setReport(result);
    }catch(e){setError(e instanceof Error?e.message:"실패 분석 조회 실패");}finally{setBusy(false);}
  }
  return <section className="scanner-capture-journal paper-review" aria-label="추천 실패 분석">
    <header className="scanner-capture-journal-head"><div><strong>추천 실패 분석</strong></div></header>
    <div className="paper-controls"><label>조회 기간<select value={windowDays} disabled={busy} onChange={e=>setWindowDays(Number(e.target.value))}>{[[7,"1주"],[30,"1개월"],[90,"3개월"]].map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      {input(busy)}
      <label>보유기간<select value={days} disabled={busy} onChange={e=>setDays(Number(e.target.value))}>{[5,10,20].map(v=><option key={v} value={v}>{v}거래일</option>)}</select></label>
      <label>왕복 비용 (%)<input type="number" min="0" max="5" step=".05" value={cost} disabled={busy} onChange={e=>setCost(e.target.value)}/></label>
      <button type="button" className="paper-run" disabled={busy||!valid} onClick={()=>void run()}>{busy?"분석 중…":"저장 추천 실패 분석"}</button></div>
    <MoreInfo><summary>가상 손실 · 실제 추천 정책 변경 없음</summary><p>최대 30회차, 1,000후보를 비교합니다. 손실 원인은 가설입니다.</p></MoreInfo>
    {error&&<p role="alert">{error}</p>}{busy&&<p role="status">저장 추천과 확정 시세를 대조합니다.</p>}
    {report&&report.status!=="READY"&&<p role="status">분석 보류 · {reasons[report.reason??""]??report.reason??report.status} {report.detail}</p>}
    {report?.status==="READY"&&a&&c&&<>
      {dirty&&<p className="scanner-capture-journal-warning">이전 조회 조건의 결과입니다. 다시 계산하세요.</p>}
      <p>평가일 {a.cutoff} · {a.window_days}일 · {c.capture_count}회차 / {c.candidate_count}후보 · 청산 적격 {c.closed_eligible_count}건 · 비진입/미확인 등 제외 {c.excluded_count}건</p>
      <div className="paper-kpis"><div><small>청산 손실 신호</small><strong>{c.loss_count}건</strong></div><div><small>독립 신호 손실 합계</small><strong className="paper-negative">{money(c.loss_count?-(report.losses??[]).reduce((sum,r)=>sum-r.net_pnl_won,0):null,true)}</strong></div><div><small>청산 손실 비율</small><strong>{c.closed_eligible_count?(100*c.loss_count/c.closed_eligible_count).toFixed(1)+"%":"—"}</strong></div></div>
      {report.regime_review && <MarketReview review={report.regime_review}/>}
      <LossPatterns losses={report.losses??[]}/>
      <h3>어떤 추천 전략에서 손실이 반복됐나요?</h3>
      <p className="scanner-capture-journal-note">청산 표본과 서로 다른 추천일을 함께 확인하세요. 반복 종목·신호는 독립 검증 표본이 아닙니다.</p>
      <div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>전략</th><th>청산 / 손실</th><th>손실 합계</th><th>청산 순손익</th><th>관측 유형</th></tr></thead><tbody>{[...(report.strategies??[])].sort((a,b)=>b.loss_won-a.loss_won).map(r=><tr key={r.strategy}><th title={r.strategy}>{strategyLabel(r.strategy)}</th><td>{r.closed_count} / {r.loss_count}<small>{r.loss_rate_pct==null?"":r.loss_rate_pct.toFixed(1)+"% 손실"}{r.distinct_signal_days==null?"":" · "+r.distinct_signal_days+"추천일"}</small><small>평균 손실 {money(r.average_loss_won==null?null:-r.average_loss_won,true)} / 평균 이익 {money(r.average_win_won,true)}</small></td><td>{money(-r.loss_won,true)}</td><td>{money(r.net_pnl_won,true)}</td><td>{Object.entries(r.types).map(([k,v])=>(classes[k]??k)+" "+v+"건").join(" · ")||"손실 없음"}</td></tr>)}</tbody></table></div>
      <div className="paper-list-head"><strong>개별 손실 사례</strong><label>유형 <select value={filter} onChange={e=>{setSource(null);setFilter(e.target.value);setPage(0);}}><option value="ALL">전체</option>{Object.entries(classes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label>종목·전략 <input value={search} onChange={e=>{setSource(null);setSearch(e.target.value);setPage(0);}}/></label></div>
      <div className="scanner-capture-journal-table-wrap" role="region" aria-label="개별 추천 손실 사례" tabIndex={0}><table className="paper-table"><thead><tr><th>추천일 / 종목</th><th>진입 / 청산</th><th>손실 / 관측 유형</th><th>당시 근거와 조사 가설</th></tr></thead><tbody>{rows.slice(currentPage*20,(currentPage+1)*20).map(r=><tr key={r.capture_id+":"+r.sample_index}><th>{r.name||r.ticker}<small>{r.signal_date} · {r.market} {r.ticker}</small><small title={r.strategy}>{strategyLabel(r.strategy)}</small></th><td>{r.entry_date} · {money(r.entry_price)}<small>{r.exit_date} · {money(r.exit_price)}</small><small>적용 손절 {money(r.stop_price)}</small></td><td className="paper-negative">{money(r.net_pnl_won,true)}<small>{r.net_return_pct?.toFixed(2)}%</small><small>{classes[r.classification]??r.classification}</small></td><td>{hypothesis(r.classification)}
        <LossEvidence row={r}/>
        <button className="flow-jump" aria-expanded={source===r}
          onClick={event=>{opener.current=event.currentTarget;setSource(source===r?null:r);}}>{source===r?"닫기":"당시 추천 보기"}</button>
        <details><summary>추천 원본 식별 정보</summary><small>회차 {r.capture_id} / 후보 {r.sample_index}</small><small>원본 지문 {r.snapshot_hash??"미확인"}</small><small>신호 종가 {money(r.signal_close)} · 당시 손절 참고 {money(r.signal_reference_stop)}</small><small>당시 정책 {r.policy_id??"미확인"} · {r.source_scanner_version??"버전 미확인"}</small><small>근거 {r.integrity_category??"미확인"} · 시장/업종/기업행위 등 대립 설명 미검증</small></details></td></tr>)}</tbody></table>{!rows.length&&<p>해당 조건의 적격 손실 사례가 없습니다.</p>}</div>
      <div className="paper-pagination" role="group" aria-label="손실 사례 페이지"><span>총 {rows.length}건 · {currentPage+1}/{pageCount}페이지</span><button type="button" disabled={currentPage===0} onClick={()=>{setSource(null);setPage(currentPage-1);}}>이전</button><button type="button" disabled={currentPage+1>=pageCount} onClick={()=>{setSource(null);setPage(currentPage+1);}}>다음</button></div>
      {source && <section className="loss-origin" ref={sourcePanel} tabIndex={-1} aria-label="손실 종목의 당시 추천">
        <h3>{source.name || source.ticker} · {source.signal_date}</h3>
        <CaptureObservationJournal key={source.capture_id+":"+source.sample_index} active fixed
          currentCaptureId={source.capture_id} sample={source} />
        <button type="button" onClick={()=>{setSource(null);opener.current?.focus();}}>기록 닫기</button>
      </section>}
      <details className="paper-secondary"><summary>같은 종목을 다시 추천하지 않았다면? (연구용)</summary><p>이전 허용 신호의 손실 청산일 다음 날 이후에 생성된 같은 종목의 추천만 제한합니다. 제한된 거래는 대기 기간을 다시 연장하지 않습니다. 조회 기간 이전 손실은 포함되지 않으며 독립 가상 원금 기준입니다.</p>
      <div className="paper-segments" role="group" aria-label="재추천 대기 거래일">{[5,10,20].map(n=><button type="button" key={n} aria-pressed={cooldown===n} onClick={()=>setCooldown(n)}>{n}거래일</button>)}</div>
      {comparison&&<><p>{comparison.status==="PARTIAL_DESCRIPTIVE_ONLY"?"미확인 결과 포함 · 부분 관측":"관측된 결과의 설명적 비교 · 독립 검증 전"} · 제한 {comparison.blocked_count}건 · 결과 미확인 {comparison.unknown_blocked_count}건</p>
      <div className="paper-kpis"><div><small>피했을 손실</small><strong>{money(comparison.avoided_loss_won)}</strong></div><div><small>놓쳤을 이익</small><strong>{money(comparison.missed_gain_won)}</strong></div><div><small>관측 순손익 차이</small><strong>{money(comparison.net_difference_won,true)}</strong></div></div>
      <p>기존 적격 청산 {money(comparison.baseline_closed_pnl_won,true)} · 제한 가정 청산 {money(comparison.restricted_closed_pnl_won,true)}</p>
      <details><summary>제한 사례 및 반례 ({comparison.blocked.length}건)</summary><div className="scanner-capture-journal-table-wrap"><table className="paper-table"><thead><tr><th>새 추천</th><th>이전 손실 청산</th><th>제한하지 않았을 때 손익</th></tr></thead><tbody>{comparison.blocked.map(r=><tr key={r.capture_id+":"+r.sample_index}><th>{r.name||r.ticker} · {r.signal_date}</th><td>{r.prior_loss_exit_date}<small>{r.prior_loss_capture_id} / {r.prior_loss_sample_index}</small></td><td>{money(r.net_pnl_won,true)}</td></tr>)}</tbody></table></div></details></>}
      <p className="scanner-capture-journal-note">재추천 제한의 효과·최적 기간을 확정하는 검증이 아닙니다. 새 증거 기반 제한 해제, 독립 기간 검증, 공유자본·놓친 기회 대체 진입, 운영 정책 승인은 별도입니다.</p></details>
    </>}
  </section>;
}
