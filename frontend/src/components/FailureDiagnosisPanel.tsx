import {useState} from "react";
import type {P3Diagnosis,P3DiagnosisCase} from "../services/prospectiveApi";

const roles:Record<string,string>={RETURNED_TOP:"상단 후보",RETURNED_MORE:"추가 후보",RANKED_UNSHOWN:"순위 밖",
 POLICY_EXCLUDED:"정책 제외",QUICK_LIMIT_UNEVALUATED:"빠른 분석 한도 밖",QUICK_NO_RESULT:"빠른 분석 자료 부족",
 DEEP_LIMIT_UNEVALUATED:"심층 분석 한도 밖",DEEP_NO_RESULT:"심층 분석 자료 부족",DEEP_EXCLUDED:"심층 제외"};
const patterns:Record<string,string>={DECLINE_WITH_MARKET_NOT_RELATIVE_WEAKNESS:"시장 동반 하락·상대 약세 아님",
 DECLINE_AND_RELATIVE_WEAKNESS:"종목 하락·시장 대비 약세",GAIN_AND_RELATIVE_STRENGTH:"상승·시장 대비 강세",
 GAIN_WITHOUT_RELATIVE_STRENGTH:"상승·상대 강세 아님",FLAT_OR_OTHER:"보합 및 기타"};
const questions:Record<string,[string,string,string]>={
 RETURNED_RELATIVE_WEAKNESS_REVIEW:["반환 후보의 상대 약세 조사","시장·업종·가격 기준·사후 사건도 가능한 설명입니다.","당시 조건을 맞춘 독립 기간에서 약세가 반복되는지 확인합니다."],
 UNEVALUATED_COVERAGE_REVIEW:["분석 범위·자료 부족 조사","미평가 종목의 상승은 체결 가능한 기회를 뜻하지 않습니다.","동일 과거 입력과 실행 제약에서 추가 분석의 순효과를 검증합니다."],
 NONRETURNED_SELECTION_REVIEW:["후보 선정·제외 사유 조사","필터가 다른 손실을 피했거나 거래 불가 종목을 제외했을 수 있습니다.","동일한 위험·비용·자본 제약에서 대조군과 비교합니다."]};
const pct=(n:number)=> (n>0?"+":"")+n.toFixed(2);
function Cases({rows}:{rows:P3DiagnosisCase[]}){return rows.length?<ul>{rows.map(c=><li key={c.ticker}>
 {c.ticker} · 종가 {pct(c.raw_close_pct)}% · 시장 {pct(c.market_close_pct)}% · 초과 {pct(c.market_excess_pp)}%p
 <small> · 당시 구분 {c.reason} · 관측 리비전 {c.revision_id}</small></li>)}</ul>:<p>해당 관측 사례 없음</p>}
export default function FailureDiagnosisPanel({data}:{data?:P3Diagnosis}){
 const [horizon,setHorizon]=useState("5d");
 const [page,setPage]=useState(0);
 if(!data)return <p>이 평가에는 원인 조사 자료가 저장되지 않았습니다.</p>;
 const groups=data.groups.filter(g=>g.horizon===horizon);
 const current=Math.min(page,Math.max(0,Math.ceil(groups.length/10)-1));
 return <details><summary><strong>성과 원인 조사 · 반례 포함</strong></summary>
  <p>관측된 현상과 원인 가설을 구분합니다. 원시 종가, 단일 캡처와 시장 지수만으로 인과관계나 전략 우수성을 확정하지 않습니다.</p>
  {data.status==="INSUFFICIENT_EVIDENCE"&&<p role="status">성숙한 적격 관측이 없어 원인 판단을 보류합니다.</p>}
  <label>관측 기간 <select value={horizon} onChange={e=>{setHorizon(e.currentTarget.value);setPage(0)}}><option value="5d">5거래일</option><option value="10d">10거래일</option><option value="20d">20거래일</option></select></label>
  {groups.slice(current*10,current*10+10).map(g=>{
    const h=g.hypothesis;const q=questions[h.code]??[h.question,h.alternative,h.falsifier];
    return <details key={[g.capture_id,g.market,g.role,g.horizon].join(":")}>
      <summary>{g.signal_date} · {g.market} {roles[g.role]||g.role} · {q[0]} ({h.support_count}/{g.eligible})</summary>
      <p>전체 {g.population} · 표본 {g.sampled} · 적격 {g.eligible} · 대기 {g.pending} · 기타 제외 {g.other_unusable}</p>
      <p>{Object.entries(g.patterns).map(([k,v])=>(patterns[k]||k)+" "+v+"건").join(" · ")||"적격 관측 없음"}</p>
      <p>조사 후보 {h.support_count}건 · 반례 {h.counterexample_count}건 · 관측 가중 비중 {h.weighted_coverage==null?"—":(h.weighted_coverage*100).toFixed(1)+"%"}</p>
      <p><strong>대립 설명</strong> {q[1]} <strong>검증 방법</strong> {q[2]}</p>
      <h5>조사 사례 (최대 2건)</h5><Cases rows={h.support_examples}/>
      <h5>반례 (최대 2건)</h5><Cases rows={h.counterexamples}/>
      <small>캡처 {g.capture_id} · 검증된 효과·신뢰구간 없음</small>
    </details>
  })}
  {groups.length>10&&<p><button type="button" disabled={current===0} onClick={()=>setPage(current-1)}>이전</button> {current+1}/{Math.ceil(groups.length/10)} <button type="button" disabled={(current+1)*10>=groups.length} onClick={()=>setPage(current+1)}>다음</button></p>}
  {data.unavailable_captures.length>0&&<p>비교 근거 미확인 캡처 {data.unavailable_captures.length}건 · 원인 분석에서 제외</p>}
  <small>평가 {data.evaluation_run_id} · 조사 지문 {data.diagnosis_hash.slice(0,16)}</small>
 </details>
}
