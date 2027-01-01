import { test, expect } from "@playwright/test";

const previousDate = "2026-10-20", nextDate = "2026-10-21";
const jobId = "fixture-p003-job", captureId = "fixture-p003-capture";
const historyCaptureId = "fixture-saved-entry-capture";
function candidate(market, code, date, name) {
  return {
    market, code, name, data_date: date, current_price: 12000,
    candidate_state: "WATCH", candidate_label: "관찰",
    strategy: "BREAKOUT", strategy_easy_name: "돌파 확인",
    strategy_name: "BREAKOUT", strategy_description: "테스트용",
    action: "WAIT", action_label: "관망", headline: "테스트용", reason: "테스트용",
    conditions: {passed:6,total:9,missing:3,top_missing:[]},
    risk: {status:"REVIEW",warning:false,warnings:[]},
    historical_fit: {status:"DATA_UNAVAILABLE",verified:false,label:"3년 검증 전",summary:"데이터 부족",trades:0},
    historical_evidence: null,
    priority: {tier:"WAIT",label:"관찰",reason:"검증용",strengths:[],facts:[],penalties:[],
      entry_gap_pct:null,entry_gap_basis:null,historical_status:"DATA_UNAVAILABLE",
      ranking_rule:"DISPLAY_ONLY",rank:1,previous_rank:1,rank_change:0,strict_rank:true},
    user_action: {title:null,detail:null,next_transition:null},
  };
}
const priorStock = candidate("KOSPI","145720",previousDate,"가상 이전 후보");
const otherStock = candidate("KOSDAQ","012345",nextDate,"가상 다른 후보");
function scanner(date, stocks, recheck) {
  return {
    version:"0.21.3.9",generated_at:date+"T15:30:00+09:00",
    requested_as_of:date,market_scope:"ALL",data_dates:{KOSPI:date,KOSDAQ:date},
    scanner_cache_hit:false,partial_data:false,
    input_fingerprint:{id:date===previousDate?"old-fp":"new-fp"},
    strategy_selection_policy:{policy_id:"LEGACY_CURRENT_10_FALLBACK",policy_hash:"same-policy",fallback_used:true},
    summary:{universe_total:2762,special_excluded:0,liquidity_filtered:1,quick_analyzed:320,data_insufficient:6,
      deep_analyzed:18,candidate_count:18,shown_count:stocks.length,excluded_after_analysis:0},
    market_summary:[{market:"KOSPI",data_date:date,regime:"RANGE"},{market:"KOSDAQ",data_date:date,regime:"RANGE"}],
    candidates:stocks,more_candidates:[],
    methodology:{meaning:"EOD_ONLY",pipeline:[],guardrail:"투자 권유 아님"},
    exclusion_policy:{default:[],liquidity:"거래대금 필터"},
    diagnostics:{market_store_reused_items:0,estimated_network_requests:0,network_requests:0,
      raw_cache_hits:0,retries:0,budget_used:0,budget_limit:0,budget_remaining:0},
    empty_message:null,prospective_capture:{status:"COMPLETE",capture_id:date===previousDate?"old-cap":captureId,
      canonical_capture_id:date===previousDate?"old-cap":captureId},
    ...(recheck?{candidate_recheck:recheck}:{}),
  };
}
function recheck(matched) {
  return {
    version:"SCANNER_CANDIDATE_RECHECK_V1",reference_kind:"USER_SELECTED_PRIOR_SCANNER_CANDIDATE",
    market:"KOSPI",code:"145720",name:"가상 이전 후보",
    source_data_date:previousDate,source_action:"WAIT",source_strategy:"BREAKOUT",
    source_input_fingerprint_id:"old-fp",
    new_data_date:nextDate,new_eod_advanced:true,new_scanner_input_fingerprint_id:"new-fp",
    policy_changed:false,source_job_id:jobId,
    status:matched?"MATCHED_RETURNED_CANDIDATE":"TARGET_OUTSIDE_SCANNER_FILTER",
    reason:matched?"새 반환 후보에 존재합니다.":"현재 유동성 필터를 통과하지 못했습니다.",
    filter_reason:matched?undefined:"LOW_LIQUIDITY",
    reported_action:matched?"WAIT":null,reported_strategy:matched?"BREAKOUT":null,
    no_trade_inferred:false,independently_evaluated_when_not_returned:false,
    baseline_scanner_capture_status:"COMPLETE",baseline_scanner_capture_id:captureId,
    targeted_result_stored_in_capture:false,prior_reference_stored_in_capture:false,
  };
}
function fulfill(route,data,status=200) {
  return route.fulfill({status,contentType:"application/json",
    headers:{"cache-control":"no-store"},body:JSON.stringify(data)});
}
async function dailyDiagnostics(page,category="전체"){
  const group=page.getByRole("group",{name:"분석 당시 후보 구분"});
  const toggle=group.getByRole("button",{name:/분석 진단/});
  if(await toggle.getAttribute("aria-expanded")!=="true")await toggle.click();
  if(category)await group.getByRole("button",{name:new RegExp("^"+category+" ")}).click();
}
async function liveDiagnostics(live){
  const summary=live.locator("summary").filter({hasText:/검토 목록에서 제외/});
  await expect(summary).toBeVisible();
  if(!(await summary.evaluate(el=>el.parentElement.open)))await summary.click();
  await live.getByRole("button",{name:"제외 후보 상세 목록 보기"}).click();
}
async function setup(page,{matched=false,additional=false,verifiedHistory=false,richList=false,seed=false,allocation=false,expandedPool=false,legacyPolicy=false,featureResponse=null,searchPool=false}={}) {
  const calls=[],violations=[],pageErrors=[],journalCalls=[];
  page.on("pageerror",error=>pageErrors.push(String(error)));
  page.on("console",msg=>{if(msg.type()==="error")pageErrors.push("console: "+msg.text());});
  const oldResult=scanner(previousDate,[verifiedHistory ? {...structuredClone(priorStock),historical_evidence:{
    status:"WEAK",label:"과거 성과 근거 약함",summary:"검증용 긴 설명: 표본은 확보됐지만 평균 결과나 손실 위험이 좋지 않습니다. 과거 성과가 미래 수익을 보장하지 않습니다.",
    verified:true,sample_sufficient:true,minimum_sample:10,validation_years:3,
    period:{start:"2023-10-20",end:previousDate},sample_count:35,wins:15,losses:20,
    win_rate_pct:42.86,average_net_return_pct:-0.57,median_net_return_pct:-0.2,expectancy_pct:-0.57,
    profit_factor:0.8,max_drawdown_pct:-21.18,average_win_pct:2,average_loss_pct:-2,
    exit_counts:{stop:10,target1:15,time_exit:10,other:0},market_regime_summary:[],warnings:[],guardrail:"과거 결과는 미래 성과를 보장하지 않습니다."
  }} : structuredClone(priorStock)]);
  if(additional){oldResult.more_candidates=[candidate("KOSDAQ","012345",previousDate,"가상 추가 후보")];oldResult.summary.shown_count=2;}
  if(seed){
    oldResult.more_candidates=[{...candidate("KOSDAQ","012345",previousDate,"가상 소액 후보"),current_price:4500}];
    oldResult.exploration_rows=[{...candidate("KOSPI","233333",previousDate,"1차 분석 종목"),current_price:3500}];
  }
  if(allocation) {
    oldResult.candidates=[{...priorStock,candidate_state:"READY",candidate_label:"진입 후보",
      historical_evidence:{verified:true,sample_sufficient:true,status:"FAIR",sample_count:20,
        period:{start:"2023-10-20",end:previousDate},market_regime_summary:[],warnings:[],expectancy_pct:1},
      conditions:{passed:9,total:9,missing:0,top_missing:[]},
      action:"ENTRY_CANDIDATE",action_label:"진입 후보",entry_risk_guide:{
        action:{status:"ENTRY_CANDIDATE"},price_rule:{kind:"ABOVE",trigger_price:11000},
        risk:{status:"READY",available:true,reference_only:false,invalidation_price:11000,
          target1_price:14000,target2_price:15000}
      }}];
  }
  if(allocation==="phase5-weak")oldResult.candidates[0].historical_evidence={...oldResult.candidates[0].historical_evidence,status:"WEAK",expectancy_pct:-1};
  if(allocation)oldResult.candidates[0].priority={...oldResult.candidates[0].priority,tier:"READY"};
  if(expandedPool){
    const row=oldResult.candidates[0];
    const history={verified:true,sample_sufficient:true,status:"GOOD",sample_count:20,win_rate_pct:55,
      minimum_sample:10,period:{start:"2023-10-20",end:previousDate},exit_counts:{stop:9,target1:11},
      market_regime_summary:[],warnings:[],expectancy_pct:1.2,average_net_return_pct:1.2,max_drawdown_pct:-10};
    oldResult.expanded_review={checked:110,additional_scanned:320,ready:3,weak:1,insufficient:1,
      candidates:[{...row,name:"추가 통과 종목",priority:undefined,review_tier:"READY",historical_evidence:history}]};
    oldResult.candidates=[{...row,code:"233333",historical_evidence:{...history,status:"WEAK"}}];
  }
  if(expandedPool==="backup"){
    const extra=oldResult.expanded_review.candidates[0];
    oldResult.expanded_review.reserve={scanned:160,checked:43,candidates:[
      {...extra,review_tier:"READY",name:"범위 확대 종목"},
      {...extra,review_tier:"READY",code:"233333",name:"중복 종목"}]};
    oldResult.expanded_review.candidates=[];
  }
  if(expandedPool==="nine"){
    const extra=oldResult.expanded_review.candidates[0];
    oldResult.expanded_review.candidates=[
      {...extra,name:"추가 관찰 A",code:"312345"},extra,{...extra,name:"추가 관찰 B",code:"312346"}];
    oldResult.expanded_review.ready=5;
    oldResult.candidates[0].priority={...oldResult.candidates[0].priority,strict_rank:false,tie_size:18,tie_group:1};
    oldResult.more_candidates=Array.from({length:5},(_,i)=>({...oldResult.candidates[0],
      code:String(234560+i),name:"기본 종목 "+(i+2)}));
    oldResult.candidates.push(...oldResult.more_candidates.splice(0,4));
    oldResult.summary.shown_count=6;
  }
  if(richList){
    oldResult.candidates.push(...Array.from({length:4},(_,i)=>candidate("KOSPI",String(200000+i),previousDate,"가상 상단 후보 "+(i+2))));
    oldResult.more_candidates=Array.from({length:10},(_,i)=>candidate("KOSDAQ",String(300000+i),previousDate,"가상 추가 후보 "+(i+1)));
    oldResult.summary.shown_count=15;
    oldResult.candidates[0].risk={status:"REVIEW",warning:true,warnings:["합성 중요 위험 경고"]};
    oldResult.candidates[0].priority.strengths=["합성 긍정 근거 1","합성 긍정 근거 2","합성 상세 근거 3"];
  }
  if(searchPool){
    oldResult.strategy_selection_policy.policy_hash="a".repeat(64);
    oldResult.candidates[0].strategy="breakout";
    oldResult.more_candidates=[];
    oldResult.exploration_rows=Array.from({length:520},(_,i)=>({...candidate("KOSPI",String(300000+i),previousDate,"자동 탐색 종목 "+i),strategy:"breakout"}));
  }
  if(legacyPolicy)oldResult.strategy_selection_policy.policy_source="LEGACY_CURRENT_10_FALLBACK";
  const newResult=scanner(nextDate,matched?[candidate("KOSPI","145720",nextDate,"가상 이전 후보"),otherStock]:[otherStock],recheck(matched));
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith("http://127.0.0.1:5279/")&&!url.startsWith("data:")){
      violations.push(url);return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const entry={path,method:req.method(),body:req.postDataJSON?.()??null};
    if(path==="/api/simulation/prospective/quant-decisions"){
      journalCalls.push(entry);
      if(req.method()==="POST")return fulfill(route,{revision_id:"a".repeat(64),reused:false});
      return fulfill(route,{revisions:[]});
    }
    calls.push(entry);
    if(req.method()==="GET"&&path==="/api/simulation/prospective/capture-journal"){
      return fulfill(route,{
        version:"STOCKSCOPE_CAPTURE_JOURNAL_V1",status:"READY",read_only:true,
        captures:[{
          id:historyCaptureId,status:"COMPLETE",market_scope:"ALL",
          actual_data_date:previousDate,created_at:previousDate+"T15:30:00+09:00",
          completed_at:previousDate+"T15:31:00+09:00",returned_candidate_count:1,
        }],
        next_offset:null,limit:20,offset:0,
      });
    }
    if(req.method()==="GET"&&path===`/api/simulation/prospective/captures/${historyCaptureId}/observation-journal`){
      return fulfill(route,{
        version:"STOCKSCOPE_CAPTURE_JOURNAL_V1",status:"READY",read_only:true,
        q7_approved:false,execution_returns_measured:false,virtual_execution_available:true,
        capture:{
          id:historyCaptureId,status:"COMPLETE",market_scope:"ALL",
          actual_data_date:previousDate,created_at:previousDate+"T15:30:00+09:00",
          completed_at:previousDate+"T15:31:00+09:00",returned_candidate_count:1,sample_count:1,
        },
        market_eod_cutoff_date:"2026-10-30",
        observation_basis:"SIGNAL_DAY_EOD_CLOSE_NOT_EXECUTABLE_ENTRY",
        integrity_counts:{LOCAL_VALIDATED:1},
        candidates:[{
          sample_index:0,market:"KOSPI",ticker:"145720",name:"저장 추천 후보",
          strategy:"BREAKOUT",action:"ENTRY_CANDIDATE",rank:1,
          integrity_category:"LOCAL_VALIDATED",available_confirmed_trading_days:5,
          strategy_plan:{
            status:"OBSERVED",
            entry_rule:{
              kind:"RANGE",range_low:10000,range_high:10500,trigger_price:null,
              user_label:"전략 조건 가격대",semantic_role:"STRATEGY_CONDITION_BAND",
              semantic_note:null,executable_entry_range:false,
            },
            strategy_condition:{status:"TOUCHED",touched:true,touch_date:"2026-10-21"},
            rebound_rule:{available:true,status:"PASS",trigger_price:10600,basis:"확정 일봉 반등 확인"},
            risk_reference_only:false,risk_basis_label:"전략 위험 기준",
            historical_policy:{
              policy_id:"TARGET1_FULL_EXIT",policy_version:"EXIT_PRODUCTION_V2",
              label:"1차 목표 도달 시 전량 종료",target1_is_exit:true,target2_included:false,
            },
            signal_close:10200,latest_close:11000,latest_date:"2026-10-27",
            observed_trading_days:5,valid_ohlc_days:5,
            stop_price:9500,stop:{status:"NOT_TOUCHED",touched:false,touch_date:null},
            target1_price:11000,target1:{status:"TOUCHED",touched:true,touch_date:"2026-10-22"},
            target2_price:12000,target2:{status:"NOT_TOUCHED",touched:false,touch_date:null},
            same_day_stop_target_conflict:false,same_day_conflict_dates:[],
          },
          windows:{
            "5d":{status:"OBSERVED",signal_close_change_pct:7.84},
            "10d":{status:"AWAITING_FUTURE_DAYS",signal_close_change_pct:null},
            "20d":{status:"AWAITING_FUTURE_DAYS",signal_close_change_pct:null},
          },
        }],
      });
    }
    if(req.method()==="GET"&&path===`/api/simulation/prospective/capture-journal/${historyCaptureId}/samples/0/virtual-execution`){
      return fulfill(route,{
        version:"STOCKSCOPE_CAPTURE_JOURNAL_V1",status:"READY",
        capture_id:historyCaptureId,sample_index:0,integrity_category:"LOCAL_VALIDATED",
        virtual_execution:{
          execution_status:"CLOSED",execution_reason:"TARGET_1",
          entry_date:"2026-10-21",entry_price:10400,
          exit_date:"2026-10-22",exit_price:11000,exit_reason:"TARGET_1",
          holding_days:2,stop_price:9500,target1_price:11000,target2_price:12000,
          target1_reached:true,target2_reached:false,
          gross_return_pct:5.7692,net_return_pct:null,
          cost_assumption_status:"UNSPECIFIED",round_trip_cost_pct:null,
          max_holding_days:20,entry_price_basis:"NEXT_TRADING_DAY_OPEN",
          policy:{
            policy_id:"TARGET1_FULL_EXIT",policy_version:"EXIT_PRODUCTION_V2",
            policy_source:"CAPTURE_SNAPSHOT",holding_policy:"NOT_APPLICABLE",
          },
          exit_policy:{
            label:"1차 목표 도달 시 전량 종료",
            target1_reached:true,target2_reached:false,trailing_activated:false,
          },
        },
      });
    }
    if(path==="/api/backtest/scanner/data-plan"&&req.method()==="POST")
      return fulfill(route,{status:"AUTO_ALLOWED",provider_calls:0,db_writes:0,estimated_missing_krx_slots:0});
    if(path==="/api/backtest/scanner/jobs"&&req.method()==="POST")
      return fulfill(route,{job_id:jobId,status:"queued",stage:"queued",progress:{message:"대기 중",current:0,total:1,percent:0}},202);
    if(path==="/api/backtest/jobs/"+jobId&&req.method()==="GET")
      return fulfill(route,{job_id:jobId,status:"completed",stage:"complete",
        progress:{message:"완료",current:1,total:1,percent:100},result:newResult});
    if(req.method()==="GET"&&path==="/api/dart/stocks/145720/disclosures"){
      return fulfill(route,{
        provider:"OpenDART",stock_code:"145720",corp_code:"12345678",
        begin_date:"20261001",end_date:"20261030",
        count:1,total_count:1,total_page:1,pages_fetched:1,
        truncated:false,duplicate_receipt_count:0,
        rows:[{receipt_no:"20261022000001",corp_name:"가상 이전 후보",
          report_name:"검증용 공시",receipt_date:"20261022",remark:"",
          corp_code:"12345678",stock_code:"145720",
          viewer_url:"https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261022000001",
          source_time_quality:"DATE_ONLY",source_published_at:null}],
        fetched_at:"2026-10-30T03:00:00+00:00",
        source_publication_time_verified:false,time_quality:"DATE_ONLY",
        event_evidence_storage:"NOT_PERSISTED_RIGHTS_UNVERIFIED",
        external_ai_transfer:"BLOCKED",db_writes:0,model_calls:0,
        p6f_ingest_preview:{contract_version:"JEV_P6F_DISCLOSURE_INGEST_CONTRACT_V1",
          validated_metadata_count:1,invalid_metadata_count:0,reason_counts:{},
          stock_code:"145720",market:"KOSPI",market_verified_by_source:false,
          storage_allowed:false,event_evidence_writes:0,ai_transmission_allowed:false,
          status:"PREVIEW_ONLY_NOT_PERSISTED"},
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/event-data-audit"){
      const query=new URL(req.url()).searchParams;
      return fulfill(route,{
        version:"JEV_P6D_REAL_EVENT_INVENTORY_V1",read_only:true,
        capture_id:query.get("capture_id"),
        canonical_capture_id:query.get("capture_id"),entry_count:1,
        store:{status:"READY",schema_ready:true,
          stored_counts_not_asof:{source_refs:0,event_revisions:0,entities:0,
            entity_relevances:0,quality_assessments:0}},
        registry_status:"ABSENT_OR_EMPTY",cause_counts:{NO_INGESTED_EVENTS:1},
        rows:[{sample_index:0,ticker:"145720",market:"KOSPI",
          snapshot_hash:"authored-snapshot",reference_status:"NO_INDEPENDENT_EVIDENCE",
          assertion_status:"NO_INDEPENDENT_EVIDENCE",v5_route:"SKIPPED_NO_EVIDENCE",
          cause:"NO_INGESTED_EVENTS",reference_count:0,approved_assertions:0}],
        ready_for_live_jev:false,real_market_model_calls:0,mock_model_calls:0,db_writes:0,
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/event-v5-routing"){
      const query=new URL(req.url()).searchParams;
      return fulfill(route,{
        version:"JEV_EVENT_REVIEW_STATE_V5",capture_id:query.get("capture_id"),
        sample_index:Number(query.get("sample_index")),
        snapshot_hash:"authored-snapshot",market:"KOSPI",ticker:"145720",
        event_reference_hash:null,assertion_identity_hash:"a".repeat(64),
        event_assessment_status:"NO_INDEPENDENT_EVIDENCE",
        routing:"SKIPPED_NO_EVIDENCE",semantic_review_candidate:false,
        external_model_call_allowed:false,transmission_status:"PROVIDER_HOLD",
        model_review_executed:false,model_result:null,
        reason_codes:[],actual_provider_calls:0,db_writes:0,
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/independent-event-assessment"){
      const query=new URL(req.url()).searchParams;
      return fulfill(route,{
        version:"JEV_P6_INDEPENDENT_EVENT_ASSERTION_V1",read_only:true,
        capture_id:query.get("capture_id"),sample_index:Number(query.get("sample_index")),
        snapshot_hash:"authored-snapshot",market:"KOSPI",ticker:"145720",
        status:"NO_INDEPENDENT_EVIDENCE",
        reason_codes:["P6_NO_OBSERVED_REFERENCE_BY_CUTOFF"],
        decision_cutoff:"2026-10-20T00:00:00+00:00",reference_count:0,
        assertion_status:"NO_ASOF_REFERENCE",approved_assertion_count:0,
        reviewed_event_count:0,retrospective_assertion_count:0,
        local_review_required:false,independent_review_candidate:false,
        assessment_origin:"OPERATOR_AUTHORED_LOCAL_ONLY",
        ai_input_rights:"NOT_APPROVED",independent_conflict_proven:false,
        model_review_executed:false,external_model_call_allowed:false,
        actual_provider_calls:0,db_writes:0,
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/independent-event-reference"){
      const query=new URL(req.url()).searchParams;
      return fulfill(route,{
        version:"JEV_LIVE_04R_P6_INDEPENDENT_EVENT_REFERENCE_V1",read_only:true,
        capture_id:query.get("capture_id"),sample_index:Number(query.get("sample_index")),
        snapshot_hash:"authored-snapshot",market:"KOSPI",ticker:"145720",
        status:"NO_INDEPENDENT_EVIDENCE",reason_codes:["P6_NO_OBSERVED_REFERENCE_BY_CUTOFF"],
        decision_cutoff:"2026-10-20T00:00:00+00:00",
        cutoff_source:"CAPTURE_CREATED_AT_NOT_MARKET_PUBLICATION",
        event_reference_status:"NO_VALIDATED_EVIDENCE",projection_hash:null,
        reference_count:0,source_kinds:[],ai_input_rights:"NOT_APPROVED",
        independent_conflict_proven:false,review_needed:false,
        model_review_executed:false,external_model_call_allowed:false,
        actual_provider_calls:0,db_writes:0,
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/entry-routing"){
      const capture=new URL(req.url()).searchParams.get("capture_id");
      return fulfill(route,{
        version:"JEV_LIVE_04R_P5_ENTRY_ROUTING_V1",read_only:true,
        capture_id:capture,canonical_capture_id:capture,
        status:"COMPLETE",entry_count:1,
        counts:{LOCAL_MATCH:1,LOCAL_CONFLICT:0,LOCAL_INCOMPLETE:0,LOCAL_AMBIGUOUS:0,
          RESIDUAL_READY:0,RESIDUAL_BLOCKED:0,BLOCKED_EVIDENCE:0},
        rows:[{sample_index:0,market:"KOSPI",ticker:"145720",rank:1,
          snapshot_hash:"authored-snapshot",routing:"LOCAL_MATCH",semantic_status:"LOCAL_MATCH",
          local_v4_status:"SKIPPED_LOCAL",v4_state_hash:null,strategy_identity:"LEGACY_DERIVED",
          source_v2_valid:true,provider_decision:"HOLD",reason_codes:[]}],
        review_eligible_count:0,external_model_call_allowed:false,actual_provider_calls:0,db_writes:0,
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/review-feature"
       && new URL(req.url()).searchParams.has("capture_id")){
      const query=new URL(req.url()).searchParams;
      const cap=query.get("capture_id");
      const isOld=cap==="old-cap";
      return fulfill(route,{
        execution_mode:"BASELINE_WITH_JEV",feature_status:"DISABLED_VALIDATION_PENDING",
        available:false,reason:"FEATURE_NOT_ACTIVATED",
        candidate_review:{
          capture_id:cap,sample_index:Number(query.get("sample_index")),
          market:isOld?"KOSPI":"KOSDAQ",
          ticker:isOld?"145720":"012345",
          snapshot_hash:"mock-snapshot",question_scope:"V4_STRATEGY_RELATION_CONFLICT_ONLY",
          status:"LOCAL_ALREADY_RESOLVED",reason_code:"NO_RESIDUAL_SEMANTIC_REVIEW",
          provider_eligible:false,external_model_calls:0,db_writes:0,
          historical_pit_verified:false,source_rights_approved:false,
          requires_new_question_contract:true,
        },
      });
    }
    if(req.method()==="GET"&&path==="/api/simulation/jev/review-feature"&&featureResponse)return fulfill(route,featureResponse);
    if(req.method()==="GET"&&path==="/api/health")return fulfill(route,{status:"ok"});
    if(req.method()==="GET"&&path==="/api/providers/status")return fulfill(route,{krx:{configured:false,role:"MOCK_BLOCKED"},dart:{configured:false,role:"MOCK_BLOCKED"},kis:{enabled:false,role:"MOCK_BLOCKED"},real_trading:false});
    if(req.method()==="GET"&&path==="/api/holdings/stocks")return fulfill(route,[]);
    if(req.method()==="GET")return fulfill(route,{items:[],status:"DISABLED",available:false});
    violations.push(path);return fulfill(route,{detail:"Blocked by P0-03 E2E sandbox"},503);
  });
  await page.addInitScript((prior)=>{
    const key="stockscope.scanner.session.v0.21.4-A.3";
    if(!window.sessionStorage.getItem(key)){
      window.sessionStorage.setItem(key,JSON.stringify({
        schemaVersion:1,scope:"ALL",result:prior,completedAt:Date.now(),scrollY:0,
        showMore:false,expandedEvidenceIds:[],selectedCandidateKey:"KOSPI-145720",
      }));
    }
    window.localStorage.setItem("stockscope-jev-review-enabled","off");
  },oldResult);
  await page.goto("/scanner");
  await expect(page.getByRole("button",{name:"이 후보 최신 확정 일봉으로 다시 판단"})).toBeVisible();
  return {calls,violations,pageErrors,journalCalls};
}
test("button → job completion → LOW_LIQUIDITY → no unrelated auto-selected stock",async({page})=>{
  const {calls,violations}=await setup(page);
  await page.getByRole("button",{name:"이 후보 최신 확정 일봉으로 다시 판단"}).click();
  await expect(page.getByText("기본 필터 사유 ·")).toBeVisible();
  await expect(page.getByText(/기본 유동성 기준보다 낮습니다/)).toBeVisible();
  await expect(page.getByText(/실행 작업 · fixture-p003-job/)).toBeVisible();
  await expect(page.getByText(new RegExp(captureId))).toBeVisible();
  await expect(page.getByText(/자동 선택하지 않았습니다/)).toBeVisible();
  await expect(page.locator(".scanner-selected-detail")).toHaveCount(0);
  await expect(page.getByRole("button",{name:/가상 다른 후보 선택/})).toHaveAttribute("aria-pressed","false");
  const posted=calls.find(x=>x.path==="/api/backtest/scanner/jobs");
  expect(posted?.body?.recheck_candidate).toMatchObject({market:"KOSPI",code:"145720",source_data_date:previousDate});
  expect(posted?.body?.force_refresh).toBe(true);
  expect(posted?.body?.allow_large_sync).toBe(false);
  expect(violations).toEqual([]);
  await page.reload();
  await expect(page.locator(".scanner-selected-detail")).toHaveCount(0);
  await page.getByRole("button",{name:/가상 다른 후보 선택/}).click();
  await expect(page.locator(".scanner-selected-detail")).toContainText("가상 다른 후보");
});
test("matching target remains selected after a real browser Job",async({page})=>{
  const {calls,violations}=await setup(page,{matched:true});
  await page.getByRole("button",{name:"이 후보 최신 확정 일봉으로 다시 판단"}).click();
  await expect(page.getByText(/새 Scanner 후보 목록에서 확인/)).toBeVisible();
  await expect(page.locator(".scanner-selected-detail")).toContainText("가상 이전 후보");
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveAttribute("aria-pressed","true");
  expect(calls.find(x=>x.path==="/api/backtest/scanner/jobs")?.body?.recheck_candidate?.code).toBe("145720");
  expect(violations).toEqual([]);
});

test("G2-04 analysis/history tabs preserve current Scanner selection and rerun only on click",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page,{matched:true});
  const analysis=page.getByRole("tab",{name:/후보 목록/});
  const history=page.getByRole("tab",{name:"저장 기록"});
  await expect(analysis).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveAttribute("aria-pressed","true");
  await history.click();
  await expect(history).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("region",{name:"추천 이력과 전략 기준 추적"})).toBeVisible();
  await expect(page.getByRole("combobox",{name:"저장된 추천 기록 선택"})).toHaveValue(historyCaptureId);
  await expect(page.getByText("저장 추천 후보")).toBeVisible();
  const monitor=page.locator(".scanner-strategy-monitor").first();
  const monitorSummary=monitor.locator("summary");
  await expect(monitorSummary).toContainText("가격 기준 도달");
  expect(calls.filter(x=>x.method==="GET"&&x.path.endsWith("/virtual-execution"))).toHaveLength(0);
  await monitorSummary.click();
  await expect(monitor).toContainText("가상 매매 재생");
  await expect(monitor).toContainText("가상 매수");
  await expect(monitor).toContainText("가상 매도");
  await expect(monitor).toContainText("손절 무효화 가격");
  await expect(monitor).toContainText("순수익률");
  await expect(monitor).toContainText("미계산");
  await expect(monitor).toContainText("실제 주문이나 계좌 체결 내역은 아닙니다.");
  expect(calls.filter(x=>x.method==="GET"&&x.path.endsWith("/virtual-execution"))).toHaveLength(1);
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toBeHidden();
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  await history.press("Home");
  await expect(analysis).toHaveAttribute("aria-selected","true");
  await expect(analysis).toBeFocused();
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveAttribute("aria-pressed","true");
  await expect(page.getByRole("button",{name:"후보 다시 찾기"})).toBeVisible();
  await page.getByRole("button",{name:"후보 다시 찾기"}).click();
  await expect.poll(()=>calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs").length).toBe(1);
  const post=calls.find(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs");
  expect(post?.body?.force_refresh).toBe(false);
  expect(post?.body?.allow_large_sync).toBe(false);
  await expect(analysis).toHaveAttribute("aria-selected","true");
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});



test("P4 Horizon selector keeps the original Scanner control grid readable at desktop and mobile sizes",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page,{matched:true});
  const card=page.locator(".scanner-control-card");
  const intro=card.locator(":scope > div:first-child");
  const market=card.locator(".scanner-market-tabs");
  const actions=card.locator(".scanner-control-actions");
  const horizon=card.locator(".scanner-horizon-control");
  const choice=page.getByLabel("검토 기간");
  await expect(choice).toBeHidden();
  await card.getByText("AI 검토 설정",{exact:true}).click();

  for (const {width,maxHeight,minIntroWidth} of [
    {width:1400,maxHeight:330,minIntroWidth:170},
    {width:900,maxHeight:450,minIntroWidth:150},
    {width:420,maxHeight:550,minIntroWidth:130},
  ]) {
    await page.setViewportSize({width,height:800});
    await expect(card).toBeVisible();
    await expect(choice).toBeVisible();
    const [cardBox,introBox,marketBox,actionsBox,horizonBox]=await Promise.all([
      card.boundingBox(),intro.boundingBox(),market.boundingBox(),
      actions.boundingBox(),horizon.boundingBox(),
    ]);
    expect(cardBox?.height, "Scanner control card must not become a towering grid at "+width).toBeLessThan(maxHeight);
    expect(introBox?.width, "Market control label area must not collapse at "+width).toBeGreaterThan(minIntroWidth);
    expect(horizonBox.y, "Horizon must sit below the first row at "+width).toBeGreaterThan(actionsBox.y);
    expect(horizonBox.y, "Horizon must sit below the market row at "+width).toBeGreaterThan(marketBox.y);
    expect(horizonBox.width, "Horizon must span the control card width at "+width).toBeGreaterThan(cardBox.width*0.75);
    const overflow=await card.evaluate(el=>el.scrollWidth-el.clientWidth);
    expect(overflow,"The controls must not overflow horizontally at "+width).toBeLessThanOrEqual(2);
  }

  await page.setViewportSize({width:1400,height:800});
  await choice.selectOption("SHORT");
  await expect(choice).toHaveValue("SHORT");
  await page.getByRole("button",{name:"후보 다시 찾기"}).click();
  await expect.poll(()=>calls.filter(c=>c.path==="/api/backtest/scanner/jobs"&&c.method==="POST").length).toBe(1);
  const request=calls.find(c=>c.path==="/api/backtest/scanner/jobs"&&c.method==="POST");
  expect(request.body).toMatchObject({
    horizon_intent:"SHORT",
    horizon_purpose:"LOCAL_REVIEW_ONLY",
  });
  await page.reload();
  await expect(page.getByLabel("검토 기간")).toHaveValue("SHORT");
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("P5 selected candidate shows local-only batch verdict without any model POST or grid regression",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await page.locator('[data-jev-developer-details="true"] > summary').click();
  const summary=page.locator('[data-jev-entry-summary="p5"]');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("진입 후보:");
  await expect(summary).toContainText("의미 일치 1개");
  await expect(page.locator('[data-jev-entry-route="LOCAL_MATCH"]')).toContainText("JEV 추가 검토 불필요");
  await expect(page.locator('[data-jev-independent-event="p6a"]')).toContainText("확인된 독립 이벤트 근거 없음");
  await expect(page.locator('[data-jev-event-assessment="p6b"]')).toContainText("확인된 이벤트 근거 없음");
  await expect(page.locator('[data-jev-real-event-inventory="p6d"]')).toContainText("저장된 원천 이벤트 자료 0건");
  await expect(page.locator('[data-jev-event-v5="p6c"]')).toContainText("참고 이벤트 없음");
  await expect(page.locator('[data-jev-event-v5="p6c"]')).toContainText("모델 미실행");
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/event-v5"))).toHaveLength(0);
  expect(calls.filter(x=>x.path==="/api/simulation/jev/independent-event-reference"&&x.method==="GET").length).toBeGreaterThan(0);
  await expect(page.getByRole("button",{name:"로컬 검토 완료 · JEV 호출 불필요"})).toBeDisabled();
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/reviews"))).toHaveLength(0);
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  const card=page.locator(".scanner-control-card");
  expect((await card.boundingBox()).height).toBeLessThan(330);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("P6-E actual DART display requires explicit click; no evidence storage or model submission",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await page.locator('[data-jev-developer-details="true"] > summary').click();
  const disclosure=page.locator('[data-jev-live-dart="p6e"]');
  await expect(disclosure).toBeVisible();
  expect(calls.filter(x=>x.path.includes("/dart/stocks/"))).toHaveLength(0);
  await disclosure.locator("summary").click();
  await disclosure.getByRole("button",{name:"공시 새로 조회"}).click();
  await expect(disclosure.locator('[data-jev-live-dart-count="true"]')).toContainText("실제 조회 1건");
  await expect(disclosure.locator('[data-jev-p6f-ingest-preview="true"]')).toContainText("정규화 후보 1건");
  await expect(disclosure.locator('[data-jev-p6f-ingest-preview="true"]')).toContainText("실제 DB 저장 0건");
  await expect(disclosure.getByRole("link",{name:/검증용 공시/})).toHaveAttribute(
    "href","https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261022000001"
  );
  await expect(disclosure).toContainText("EventEvidence 영구 저장: 미승인·미실행");
  expect(calls.filter(x=>x.path==="/api/dart/stocks/145720/disclosures"&&x.method==="GET")).toHaveLength(1);
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("A: compact JEV status renders without hidden diagnostics or model calls; mobile layout fits",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  await page.getByRole("tab",{name:"AI 검토"}).click();
  const main=page.locator('[data-jev-a-summary="true"]');
  const compact=page.locator('[data-jev-primary-summary="true"]');
  const developer=page.locator('[data-jev-developer-details="true"]');
  await expect(compact).toBeVisible();
  await expect(compact).toContainText("가상 이전 후보 (145720)");
  await expect(compact).toContainText("Scanner 판단");
  await expect(compact).toContainText("관망");
  await expect(compact).toContainText("AI 기능 상태 확인 실패");
  await expect(compact.getByRole("button",{name:"JEV 검토 실행 (사용 불가)"})).toBeDisabled();
  await expect(developer).not.toHaveAttribute("open","");
  await expect(page.locator('[data-jev-entry-summary="p5"]')).toHaveCount(0);
  await expect(page.locator('[data-jev-live-dart="p6e"]')).toHaveCount(0);
  await expect(page.locator('[data-jev-event-v5="p6c"]')).toHaveCount(0);
  expect(calls.filter(x=>[
    "/api/simulation/jev/entry-routing",
    "/api/simulation/jev/independent-event-reference",
    "/api/simulation/jev/independent-event-assessment",
    "/api/simulation/jev/event-v5-routing",
    "/api/simulation/jev/event-data-audit",
  ].includes(x.path))).toHaveLength(0);
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  for(const width of [1360,390]){
    await page.setViewportSize({width,height:800});
    await expect(compact).toBeVisible();
    const rect=await compact.boundingBox();
    expect(rect?.height).toBeLessThan(265);
    const overflow=await compact.evaluate(el=>el.scrollWidth-el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(2);
  }
  await developer.locator(":scope > summary").click();
  await expect(page.locator('[data-jev-entry-summary="p5"]')).toBeVisible();
  await expect(page.locator('[data-jev-live-dart="p6e"]')).toBeVisible();
  await expect(page.locator('[data-jev-event-v5="p6c"]')).toBeVisible();
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  await developer.locator(":scope > summary").click();
  await expect(page.locator('[data-jev-entry-summary="p5"]')).toHaveCount(0);
  await expect(compact).toBeVisible();
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("B preflight: selected stored stock fit is read only, user-triggered and never invokes JEV",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  await page.getByRole("tab",{name:"AI 검토"}).click();
  const check=page.locator('[data-jev-b-fit-check="true"]');
  await expect(check).toBeVisible();
  await expect(check).not.toHaveAttribute("open","");
  const previous=calls.filter(x=>x.path==="/api/simulation/jev/review-feature").length;
  await check.locator(":scope > summary").click();
  await expect(check.locator('[data-jev-b-fit-result="true"]')).toContainText(
    "로컬에서 이미 판정됐습니다",
  );
  expect(calls.filter(x=>x.path==="/api/simulation/jev/review-feature")).toHaveLength(previous+1);
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  expect(page.locator('[data-jev-primary-summary="true"]')
    .getByRole("button",{name:"JEV 검토 실행 (사용 불가)"})).toBeDisabled();
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("B3 stored Choice is bound to selected capture, never leaked on stock switch",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page,{matched:true});
  await page.route("**/api/simulation/jev/stock-choice/preview?**",route=>{
    const query=new URL(route.request().url()).searchParams;
    const cap=query.get("capture_id"), index=Number(query.get("sample_index"));
    const old=cap==="old-cap" || index===0;
    const candidate={
      capture_id:cap, sample_index:index,
      market:old?"KOSPI":"KOSDAQ",ticker:old?"145720":"012345",
      snapshot_hash:old?"fixture-previous-snapshot":"fixture-next-snapshot",
      horizon_intent:"SHORT",
    };
    return fulfill(route,{
      version:"JEV_STOCK_REVIEW_ROUTING_V1",
      status:"NOT_READY",reason_code:"CHOICE_SOURCE_RIGHTS_UNVERIFIED",
      approved_for_paid_call:false,approved_for_market_decision:false,
      model_requested:"jev-1.14.0",real_model_calls:0,
      candidate,preview:null,approval_token:null,
      latest_review:old?{
        id:"stored-choice-only-for-old",review_identity:"fixture-choice-identity",
        canonical_capture_id:cap,sample_index:index,market:"KOSPI",ticker:"145720",
        snapshot_hash:candidate.snapshot_hash,status:"VALID",
        priority_choice:"CHECK_MISSING_EVIDENCE",model_requested:"jev-1.14.0",
        model_returned:"jev-1.14.0",approved_at:"2026-10-21T00:00:00Z",
        requested_at:"2026-10-21T00:00:00Z",completed_at:"2026-10-21T00:01:00Z",
        cost_usd:null,cost_unknown:true,error_code:null,usage:{input_tokens:10,output_tokens:5},
      }:null,
    });
  });
  await page.reload();
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await expect(page.locator('[data-jev-choice-stored="true"]')).toContainText(
    "추가 자료를 먼저 확인",
  );
  await expect(page.locator('[data-jev-unavailable-reason="true"]'))
    .toContainText("별도 의견 검토: 실제 저장된 추가 검토 있음");
  await page.getByRole("button",{name:"이 후보 최신 확정 일봉으로 다시 판단"}).click();
  await page.getByRole("button",{name:/가상 다른 후보 선택/}).click();
  await expect(page.locator(".scanner-selected-detail")).toContainText("가상 다른 후보");
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await expect(page.locator('[data-jev-choice-stored="true"]')).toHaveCount(0);
  await expect(page.locator('[data-jev-unavailable-reason="true"]'))
    .toContainText("별도 의견 검토: 실제 종목 입력의 외부 AI 전송 권한 미확인");
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("B4 optional authored note stays local until explicit one-time model approval",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let savedNote=null, authoredPosts=0, modelChecks=0, previewMismatch=false, failModelCheck=false, paidCalls=0;
  await page.route("**/api/simulation/jev/stock-choice/preview?**",route=>{
    const query=new URL(route.request().url()).searchParams;
    const ready=Boolean(savedNote && modelChecks && !failModelCheck && !previewMismatch);
    return fulfill(route,{
      version:"JEV_STOCK_REVIEW_ROUTING_V1",status:ready?"PREVIEW_READY":"NOT_READY",
      reason_code:savedNote?"B4_MODEL_NOT_DISCOVERED":"B4_NOTE_NOT_REGISTERED",
      approved_for_paid_call:false,approved_for_market_decision:false,real_model_calls:0,
      model_requested:"jev-1.14.0",latest_review:null,
      candidate:{capture_id:query.get("capture_id"),sample_index:Number(query.get("sample_index")),
        market:"KOSPI",ticker:previewMismatch?"999999":"145720",snapshot_hash:"fixture-snapshot",horizon_intent:"SHORT"},
      preview:ready?{state:{strategy_intent:"합성 가설",review_notes:savedNote,horizon_intent:"SHORT",
        internal_risk_rule_description:"검토 전용"},model:"jev-1.14.0",cost_policy:null,
        request_body_sha256:"fixture-request",review_identity:"fixture-review",question_hash:"fixture-question",
        cost_status:"UNKNOWN",expires_at_utc:"2026-12-31T00:00:00Z"}:null,
      approval_token:ready?"fixture-token":null,
    });
  });
  await page.route("**/api/simulation/jev/stock-choice/reviews",route=>{
    paidCalls++;return fulfill(route,{detail:"Paid execution forbidden in this test"},503);
  });
  await page.route("**/api/simulation/jev/stock-choice/authored?**",route=>{
    const query=new URL(route.request().url()).searchParams;
    return fulfill(route,{
      available:true,status:savedNote?"STORED":"NOT_REGISTERED",
      candidate:{capture_id:query.get("capture_id"),
        sample_index:Number(query.get("sample_index")),
        market:"KOSPI",ticker:"145720",snapshot_hash:"fixture-snapshot",
        horizon_intent:"SHORT"},
      note_version:savedNote?1:null,note:savedNote,authored_at_utc:savedNote?"2026-11-04T05:00:00Z":null,
      original_authorship_self_attested:Boolean(savedNote),
      third_party_transfer_approved:false,provider_calls:0,
    });
  });
  await page.route("**/api/simulation/jev/stock-choice/authored",route=>{
    if(route.request().method()!=="POST")return fulfill(route,{detail:"no other calls"},405);
    authoredPosts++;
    const payload=route.request().postDataJSON();
    savedNote=payload.note;
    expect(payload.original_authorship_attested).toBe(true);
    expect(payload.no_third_party_material_attested).toBe(true);
    expect(payload.external_ai_transfer_attested).toBe(true);
    expect(payload.capture_id).toBe("old-cap");
    expect(payload.sample_index).toBe(0);
    return fulfill(route,{status:"STORED",note_version:1});
  });
  await page.route("**/api/simulation/jev/stock-choice/models/verify",route=>{
    modelChecks++;
    return fulfill(route,failModelCheck?{status:"UNVERIFIED",model:null,paid_model_calls:0}:
      {status:"VERIFIED",model:"jev-1.14.0",expires_in_seconds:3600,model_count:1,paid_model_calls:0});
  });
  await page.getByRole("tab",{name:"AI 검토"}).click();
  const section=page.locator('[data-jev-b4-authored="true"]');
  await expect(section).not.toHaveAttribute("open","");
  await section.locator(":scope > summary").click();
  const note="I independently want to check the assumptions in my own scenario before drawing conclusions.";
  await section.locator("textarea").fill(note);
  await expect(section.getByRole("button",{name:"로컬 의견 저장"})).toBeDisabled();
  await section.getByRole("checkbox",{name:/내가 직접 처음 작성/}).check();
  await section.getByRole("checkbox",{name:/외부 시세/}).check();
  await section.getByRole("checkbox",{name:/이 의견을 이번 종목/}).check();
  // Saving is independent of a later read-only Choice refresh.
  previewMismatch=true;
  await section.getByRole("button",{name:"로컬 의견 저장"}).click();
  await expect(section.getByText(/로컬에 저장했어요.*검토 준비 상태 조회에 실패/)).toBeVisible();
  await expect(section.locator('[data-jev-b4-version="true"]')).toContainText("버전 1");
  await expect(section.getByRole("checkbox",{name:/내가 직접 처음 작성/})).not.toBeChecked();
  const approval=page.locator('[data-jev-choice-approval="true"]');
  await expect(approval).toHaveCount(0);
  expect(authoredPosts).toBe(1);
  expect(modelChecks).toBe(0);
  previewMismatch=false;
  await section.getByRole("button",{name:/TypeSafe 사용 모델 확인/}).click();
  await expect(section.getByText(/모델 jev-1.14.0 확인 완료/)).toBeVisible();
  await expect(approval).toBeVisible();
  const consent=approval.getByRole("checkbox");
  await expect(consent).not.toBeChecked();
  await consent.check();
  failModelCheck=true;
  await section.getByRole("button",{name:/TypeSafe 사용 모델 확인/}).click();
  await expect(section.getByText(/모델 확인 실패.*이전 실행 준비가 해제/)).toBeVisible();
  await expect(approval).toHaveCount(0);
  failModelCheck=false;
  await section.getByRole("button",{name:/TypeSafe 사용 모델 확인/}).click();
  await expect(section.getByText(/모델 jev-1.14.0 확인 완료/)).toBeVisible();
  await expect(approval.getByRole("checkbox")).not.toBeChecked();
  await expect(approval.getByRole("button",{name:"승인한 JEV 검토 1회 실행"})).toBeDisabled();
  expect(modelChecks).toBe(3);
  expect(paidCalls).toBe(0);
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("/jev/"))).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("P2 actual app: market date mismatch, explicit scope choice and no automatic scan",async({page})=>{
  const {calls,violations}=await setup(page);
  const breadth={total:2,up:1,down:1,flat:0,up_ratio:.5,avg_abs_change_rate:1};
  await page.route("**/api/market/dashboard",route=>fulfill(route,{
    real_trading:false,data_date:previousDate,requested_date:nextDate,fallback_used:true,
    data_freshness:{status:"FALLBACK",message:"테스트 기준일 불일치",requested_date:nextDate,
      data_date:previousDate,kospi_data_date:nextDate,kosdaq_data_date:previousDate,
      aggregate_available:false,aggregate_reason:"MARKET_DATE_MISMATCH",retry_note:"확정 자료 확인"},
    market_sessions:{
      KOSPI:{index_date:nextDate,stock_date:nextDate,status:"READY",fallback_used:false,breadth,source:"KRX"},
      KOSDAQ:{index_date:previousDate,stock_date:previousDate,status:"READY",fallback_used:true,breadth,source:"KRX"}},
    market:{regime:"판단 보류",volatility_proxy:"확인 불가",breadth},
    indices:{kospi:{close:3000,change_rate:1,date:nextDate},kosdaq:{close:900,change_rate:-1,date:previousDate}},
    history:{kospi:[],kosdaq:[]},strong_groups:[],top_turnover:[],summary:"테스트",sources:{}
  }));
  await page.route("**/api/market/history?**",route=>fulfill(route,{kospi:[],kosdaq:[]}));
  await page.route("**/api/macro/reference-diagnostic**",route=>fulfill(route,{reference_diagnostic:{horizons:[],source:{current_observation_date:null}}}));
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  await expect(page.getByText("통합 시장 비교 보류",{exact:true})).toBeVisible();
  await expect(page.locator(".market-overview-head .date-box")).toContainText("KOSPI 2026.10.21 · KOSDAQ 2026.10.20");
  const actions=page.getByRole("region",{name:"다음 작업"});
  await expect(actions.getByRole("button",{name:"전체 후보 찾기",exact:true})).toBeVisible();
  expect(await actions.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".dashboard-grid")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(page.getByRole("heading",{name:"거래대금 상위 종목"})).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath("ux07-market-mismatched-dates.png"),animations:"disabled"});
  await page.getByRole("button",{name:"KOSDAQ 후보 찾기",exact:true}).click();
  const choice=page.getByRole("region",{name:"시장 현황에서 선택한 탐색 범위"});
  await expect(choice).toContainText("2026.10.20");
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toBeVisible();
  await choice.getByRole("button",{name:"KOSDAQ 범위 선택"}).click();
  await expect(page.getByRole("group",{name:"검색 시장 선택"}).getByRole("button",{name:"KOSDAQ"})).toHaveClass("active");
  await expect(choice).toHaveCount(0);
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveCount(0);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});

test("P2 actual app: Scanner source survives detail reload and returns to original candidate",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  // The Scanner fixture's generic 200 response is not a valid analysis DTO.
  // All independent analysis-only lookups fail explicitly instead of emitting
  // malformed success payloads that can crash the stock-detail React tree.
  await page.route("**/api/**",route=>{
    const path=new URL(route.request().url()).pathname;
    if(new URL(page.url()).pathname === "/analysis" &&
      route.request().method()==="GET" &&
      !["/api/health","/api/providers/status","/api/holdings/stocks"].includes(path))
      return fulfill(route,{detail:"합성 자료 없음"},503);
    if(path.startsWith("/api/stocks/") || path.includes("/data-contract") ||
      path.includes("/quotes") || path.includes("/market-session"))
      return fulfill(route,{detail:"합성 자료 없음"},503);
    return route.fallback();
  });
  await page.locator(".scanner-selected-detail .scanner-ux5-primary-action").click();
  await expect(page).toHaveURL(/\/analysis$/);
  const saved=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("stockscope-analysis-context-v1")||"null"));
  expect(saved?.originEvidence).toMatchObject({market:"KOSPI",code:"145720",basisDate:"2026-10-20"});
  const origin=page.getByRole("region",{name:"선택 당시 Scanner 판단"});
  await expect(origin).toContainText("2026.10.20");
  await expect(origin).toContainText("관망");
  await expect(origin).toContainText("6/9");
  await page.screenshot({path:test.info().outputPath("ux07-analysis-original-judgment.png"),animations:"disabled"});
  await page.reload();
  await expect(origin).toContainText("2026.10.20");
  await page.getByRole("button",{name:"후보 목록으로 돌아가기"}).click();
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveAttribute("aria-pressed","true");
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("P5 research list distinguishes loading, unavailable, and confirmed empty without writes",async({page})=>{
  const {violations}=await setup(page);
  let reads=0, writes=0, release;
  const held=new Promise(resolve=>{release=resolve;});
  const scanner_baseline={scanner_version:"test",baseline_id:"baseline",production_fingerprint:"test",production_policy_fingerprint:"test"};
  let overviewFails=true;
  await page.route("**/api/simulation/strategy-governance/overview",route=>overviewFails?fulfill(route,{detail:"합성 운영 조회 실패"},503):fulfill(route,{
    registry:{operating_count:2,candidate_count:0,on_hold_count:0,demoted_count:0},
    evidence:{artifact_count:0,current_count:0,stale_or_missing_count:0},
    proposal:{latest_id:null},approval:{blocked_reason:"Q7_APPROVAL_PROTOCOL_UNAPPROVED"},
    scanner_baseline,production_policy:{policy_id:"test-policy",policy_hash:"test-hash",
      policy_source:"LEGACY_CURRENT_10_FALLBACK",rollback_available:false,
      operating_strategies:[{strategy_key:"strategy_a"},{strategy_key:"strategy_b"}]}
  }));
  await page.route("**/api/simulation/strategy-governance/research-manifests",async route=>{
    if(route.request().method()!=="GET"){writes++;return fulfill(route,{detail:"writes blocked"},405);}
    reads++;
    if(reads===1){await held;return fulfill(route,{detail:"연구 조회 실패"},503);}
    return fulfill(route,[]);
  });
  await page.route("**/api/tracking/items",route=>fulfill(route,[]));
  await page.route("**/api/simulation/validation-periods/preview?**",route=>fulfill(route,{detail:"격리 테스트에서 기간 조회 생략"},503));
  await page.route("**/api/simulation/horizon-policy",route=>fulfill(route,{options:[]}));
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  if(!await page.getByRole("navigation",{name:"성과 상세 도구"}).isVisible())await page.getByRole("button",{name:"상세 도구",exact:true}).click();
  await page.getByRole("button",{name:"전략 검증",exact:true}).click();
  const ops=page.getByRole("region",{name:"전략 운영",exact:true});
  await expect(ops.getByRole("alert")).toContainText("전략 운영 상태 조회 실패");
  overviewFails=false;
  await ops.getByRole("button",{name:"운영 상태 다시 조회"}).click();
  await expect(ops.getByText("운영 변경 잠금",{exact:true})).toBeVisible();
  await expect(ops).toContainText("실제 사용 정책 전략 2개");
  await expect(ops).toContainText("별도 격리 평가");
  await expect(ops.locator(".sim-strategy-ops-strip > div").first()).toContainText("Scanner 사용 정책");
  expect(await ops.locator(".sim-strategy-ops-lock").evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".sim-strategy-ops-strip")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  const panel=page.locator(".sim-research-panel");
  await expect(panel.locator("summary").first()).toBeVisible();
  expect(reads).toBe(0);
  await panel.locator("summary").first().click();
  await expect(panel.getByText("등록된 연구를 불러오는 중입니다…")).toBeVisible();
  await expect(panel.getByText("등록된 연구 없음",{exact:true})).toHaveCount(0);
  release();
  await expect(panel.getByRole("alert")).toContainText("연구 목록을 불러오지 못했습니다.");
  await expect(panel.getByText("등록된 연구 없음",{exact:true})).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"연구 조건 고정"})).toHaveCount(0);
  await panel.getByRole("button",{name:"다시 조회"}).click();
  await expect(panel.getByText("등록된 연구 없음",{exact:true})).toBeVisible();
  const create=panel.locator(".sim-research-create");
  await expect(create).not.toHaveAttribute("open","");
  expect(await panel.getByText("등록된 연구 없음",{exact:true}).evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".sim-research-create")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await create.locator("summary").click();
  await expect(create).toHaveAttribute("open","");
  await expect(panel.getByRole("button",{name:"연구 조건 고정"})).toBeDisabled();
  await panel.getByRole("checkbox",{name:"strategy_a",exact:true}).check();
  await expect(panel.getByText("제외 1개 · 비교 후보 1개.",{exact:false})).toBeVisible();
  expect(reads).toBe(2);
  expect(writes).toBe(0);
  expect(violations).toEqual([]);
});


test("UX-01 narrow navigation preserves the visible current page and keyboard focus",async({page})=>{
  const {violations}=await setup(page);
  await page.setViewportSize({width:390,height:844});
  await page.route("**/api/tracking/items",route=>fulfill(route,[]));
  const nav=page.getByRole("navigation",{name:"주요 기능"});
  const active=nav.locator('[aria-current="page"]');
  await expect(active).toHaveText("종목 찾기");
  await nav.getByRole("button",{name:"성과·검증",exact:true}).click();
  await expect(active).toHaveText("성과·검증");
  await expect.poll(()=>nav.evaluate(n=>{
    const a=n.querySelector('[aria-current="page"]');
    if(!a)return false;
    const outer=n.getBoundingClientRect(), inner=a.getBoundingClientRect();
    return inner.left>=outer.left-1&&inner.right<=outer.right+1;
  })).toBe(true);
  await active.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(active).toBeFocused();
  expect(await active.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe("solid");
  await page.goBack();
  await expect(active).toHaveText("종목 찾기");
  expect(violations).toEqual([]);
});


test("UX-01 tracking shows existing records first and aligns numeric comparisons",async({page})=>{
  const {violations,calls}=await setup(page);
  await page.route("**/api/tracking/items",route=>fulfill(route,[{
    id:"ux-tracking-1",ticker:"005930",name:"가상 추적 종목",market:"KOSPI",
    source:"MANUAL",has_manual_source:true,has_scanner_source:false,sources:["MANUAL"],
    recommendation_date:"2026-11-30",reference_price:"50000",status:"ACTIVE",
    performance:{market_date:"2026-12-02",latest_date:"2026-12-02",latest_close:"52500",
      price_status:"FRESH",current_return_pct:"5",mfe_pct:"7.5",mae_pct:"-2",trading_days:2}
  }]));
  const before=calls.filter(x=>x.method==="POST").length;
  await page.goto("/simulation");
  const list=page.locator(".tracking-list-always"), add=page.locator(".tracking-add-workflow");
  const table=list.getByRole("table"), row=table.getByRole("row").nth(1);
  await expect(row).toContainText("가상 추적 종목");
  await expect(row).toContainText("52,500원");
  await expect(row).toContainText("+5.00%");
  await page.screenshot({path:test.info().outputPath("ux07-tracking-saved-records.png"),animations:"disabled"});
  expect(await list.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".tracking-add-workflow")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(table.getByRole("columnheader",{name:"현재 성과"})).toBeVisible();
  expect(await row.locator("td").nth(5).evaluate(el=>getComputedStyle(el).textAlign)).toBe("right");
  expect(await row.locator("td").nth(5).evaluate(el=>getComputedStyle(el).fontVariantNumeric)).toContain("tabular-nums");
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:844});
    const region=list.getByRole("region",{name:"추적 성과 표 · 가로 스크롤 가능"});
    await region.focus();
    await expect(region).toBeFocused();
    expect(await region.evaluate(el=>el.clientWidth<=el.parentElement.clientWidth+1)).toBe(true);
  }
  await list.getByRole("button",{name:"+ 추적 종목 추가",exact:true}).click();
  await expect(add.getByRole("heading",{name:"후보를 찾거나 직접 검색"})).toBeFocused();
  expect(calls.filter(x=>x.method==="POST")).toHaveLength(before);
  expect(violations).toEqual([]);
});


test("UX-02 scanner separates featured and additional returned candidates",async({page})=>{
  const {calls,violations}=await setup(page,{additional:true});
  const summary=page.getByRole("region",{name:"종목 찾기 결과 요약"});
  await expect(summary).toContainText("전략 참고 후보 2개");
  await expect(summary).toContainText("상단 1개 · 추가 1개");
  await expect(page.getByRole("tab",{name:"후보 목록 · 2개",exact:true})).toBeVisible();
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-03 holdings workspace distinguishes failed list lookup from confirmed zero holdings",async({page})=>{
  const {calls,violations}=await setup(page);
  let fail=true;
  await page.route("**/api/holdings/stocks",route=>fulfill(route,fail?{detail:"합성 목록 조회 실패"}:[],fail?503:200));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const list=page.locator(".holdings-list-pane");
  await expect(list.getByRole("alert")).toContainText("내 종목 목록 조회 실패");
  await expect(list.getByText("아직 등록한 종목이 없습니다.",{exact:true})).toHaveCount(0);
  await page.locator(".portfolio-overview > summary").click();
  await expect(page.getByRole("region",{name:"내 종목 요약"}).locator("strong").first()).toHaveText("—");
  fail=false;
  await list.getByRole("button",{name:"목록 다시 조회"}).click();
  await expect(list.getByText("아직 등록한 종목이 없습니다.",{exact:true})).toBeVisible();
  await expect(page.getByRole("region",{name:"내 종목 요약"}).locator("strong").first()).toHaveText("0");
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-06 provider lookup failure is not missing configuration or live connectivity",async({page})=>{
  const {calls,violations}=await setup(page);
  let fail=true;
  await page.route("**/api/providers/status",route=>fail?fulfill(route,{detail:"합성 설정 조회 실패"},503):fulfill(route,{
    krx:{configured:true,role:"mock"},dart:{configured:true,role:"mock"},
    kis:{enabled:false,role:"mock"},real_trading:false
  }));
  await page.reload();
  const trigger=page.locator(".data-status-trigger");
  await expect(trigger).toContainText("데이터 설정 조회 실패");
  await trigger.click();
  const dialog=page.getByRole("dialog",{name:"데이터 상태",exact:true});
  await expect(dialog.getByRole("alert")).toContainText("미설정이나 실제 연결 실패로 단정하지 않습니다");
  await expect(dialog.getByText("백엔드 API: 정상",{exact:false})).toBeVisible();
  await expect(dialog.getByRole("button",{name:"데이터 상태 닫기"})).toBeFocused();
  const next=dialog.locator(".data-status-next");
  await expect(next).toContainText("제공처 설정 상태를 다시 확인하세요.");
  await expect(next.getByRole("button",{name:"설정 상태 다시 확인"})).toBeVisible();
  expect(await next.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".data-status-capabilities")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  fail=false;
  await dialog.getByRole("button",{name:"설정 상태 다시 확인"}).click();
  await expect(dialog).toContainText("기본 데이터 설정됨");
  await expect(next).toContainText("필요한 기능의 설정과 시장 자료 기준일을 확인하세요.");
  await expect(dialog.getByText("설정됨 · 연결 확인 전",{exact:true})).toHaveCount(2);
  await expect(dialog.locator(".data-status-capabilities")).toContainText("사용 안 함");
  await dialog.getByText("연결 오류 및 DB 복구 안내",{exact:true}).click();
  await expect(dialog.getByText("tools/data/restore_recovery.py --check",{exact:false})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-07 theme persistence, viewport and keyboard acceptance on actual app",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  const root=page.locator("html"), nav=page.getByRole("navigation",{name:"주요 기능"});
  const trigger=page.locator(".data-status-trigger"), active=nav.locator('[aria-current="page"]');
  const dialog=page.getByRole("dialog",{name:"데이터 상태",exact:true});
  const colors={};
  for(const theme of ["light","dark"]){
    await page.setViewportSize({width:1440,height:900});
    if(await root.getAttribute("data-theme")!==theme){
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    }
    await expect(root).toHaveAttribute("data-theme",theme);
    await expect(active).toHaveText("종목 찾기");
    await expect(page.getByRole("region",{name:"종목 찾기 결과 요약"})).toBeVisible();
    await page.screenshot({path:test.info().outputPath("ux07-scanner-"+theme+"-1440.png"),animations:"disabled"});
    for(const width of [1440,1280,390]){
      await page.setViewportSize({width,height:900});
      // Screenshot review found nav labels physically overlapping header controls at 1280px.
      await expect.poll(()=>page.locator(".topbar").evaluate(el=>{
        const rect=selector=>el.querySelector(selector).getBoundingClientRect();
        const b=rect(".brand"), a=rect(".header-actions"), n=rect(".topnav");
        const overlaps=(p,q)=>Math.min(p.right,q.right)-Math.max(p.left,q.left)>1 && Math.min(p.bottom,q.bottom)-Math.max(p.top,q.top)>1;
        const active=el.querySelector('[aria-current="page"]').getBoundingClientRect();
        return !overlaps(b,a)&&!overlaps(b,n)&&!overlaps(a,n)&&active.left>=n.left-1&&active.right<=n.right+1;
      })).toBe(true);
      if(width!==1440)await page.screenshot({path:test.info().outputPath("ux07-scanner-"+theme+"-"+width+".png"),animations:"disabled"});
      await expect(trigger).toHaveAccessibleName(/데이터 상태/);
      await trigger.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button",{name:"데이터 상태 닫기"})).toBeFocused();
      const bounds=await dialog.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(-1);
      expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);
      expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      if(width===1440)colors[theme]=await dialog.evaluate(el=>getComputedStyle(el).backgroundColor);
      await page.keyboard.press("Shift+Tab");
      await expect(dialog.getByRole("button",{name:"닫기",exact:true})).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button",{name:"데이터 상태 닫기"})).toBeFocused();
      await page.screenshot({path:test.info().outputPath("ux07-status-"+theme+"-"+width+".png"),animations:"disabled"});
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    await page.reload();
    await expect(root).toHaveAttribute("data-theme",theme);
    await expect(active).toHaveText("종목 찾기");
  }
  expect(colors.light).not.toBe(colors.dark);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("verified Scanner history: narrow detail column keeps verdict readable and metrics below",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page,{verifiedHistory:true});
  const detail=page.locator(".scanner-selected-detail");
  await detail.getByRole("tab",{name:"과거 검증",exact:true}).click();
  const evidence=detail.locator(".scanner-evidence-compact");
  const head=evidence.locator(".scanner-evidence-compact-head");
  const verdict=head.locator(":scope > div:first-child");
  const metrics=head.locator(".scanner-evidence-compact-metrics");
  const summary=evidence.locator(".scanner-evidence-summary").first();
  await expect(verdict).toContainText("최근 3년 검증 완료");
  await expect(verdict).toContainText("과거 성과 근거 약함");
  for(const value of ["35회","42.86%","-0.57%","-21.18%"])await expect(metrics).toContainText(value);
  await expect(summary).not.toBeVisible();
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,390]){
      await page.setViewportSize({width,height:900});
      const [h,v,m]=await Promise.all([head.boundingBox(),verdict.boundingBox(),metrics.boundingBox()]);
      expect(v.width,"verdict width "+width).toBeGreaterThan(h.width*.9);
      expect(v.height,"verdict height "+width).toBeLessThan(160);
      expect(m.y,"metrics below verdict "+width).toBeGreaterThanOrEqual(v.y+v.height-1);
      expect(await metrics.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      expect(await verdict.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      await evidence.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("scanner-verified-history-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await evidence.getByText("과거 근거 자세히 보기",{exact:true}).click();
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("검증용 긴 설명");
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("UX-R02 aligned fallback market uses one concise date, progressive detail and explicit scope",async({page})=>{
  const {calls,violations}=await setup(page);
  const breadth={total:2771,up:415,down:2163,flat:193,up_ratio:415/2771,avg_abs_change_rate:3.59};
  await page.route("**/api/market/dashboard",route=>fulfill(route,{
    real_trading:false,data_date:"2026-12-04",requested_date:"2026-12-05",fallback_used:true,
    data_freshness:{status:"FALLBACK",message:"합성 긴 요청일 자료 미확인 설명입니다. 상세 영역에서만 표시합니다.",requested_date:"2026-12-05",data_date:"2026-12-04",kospi_data_date:"2026-12-04",kosdaq_data_date:"2026-12-04",aggregate_available:true,retry_note:"합성 재조회 설명"},
    market_sessions:{
      KOSPI:{index_date:"2026-12-04",stock_date:"2026-12-04",status:"READY",fallback_used:true,breadth:{...breadth,total:935,up:127,down:759,flat:49},source:"KRX"},
      KOSDAQ:{index_date:"2026-12-04",stock_date:"2026-12-04",status:"READY",fallback_used:true,breadth:{...breadth,total:1836,up:288,down:1404,flat:144},source:"KRX"}},
    market:{regime:"강한 하락",volatility_proxy:"보통",breadth},
    indices:{kospi:{close:5241.55,change_rate:-5.01,date:"2026-12-04"},kosdaq:{close:711.39,change_rate:-5.92,date:"2026-12-04"}},
    history:{kospi:[{close:5500},{close:5241.55}],kosdaq:[{close:756},{close:711.39}]},
    strong_groups:[],top_turnover:[],summary:"합성 상세 시장 해설",sources:{}
  }));
  await page.route("**/api/market/history?**",route=>fulfill(route,{kospi:[{close:5500},{close:5241.55}],kosdaq:[{close:756},{close:711.39}]}));
  await page.route("**/api/macro/reference-diagnostic**",route=>fulfill(route,{reference_diagnostic:{horizons:[],source:{current_observation_date:null}}}));
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  const market=page.getByRole("region",{name:"시장 현황",exact:true});
  const board=market.getByRole("region",{name:"핵심 시장 지표"});
  await expect(board).toContainText("5,241.55");
  await expect(board).toContainText("711.39");
  await expect(board).toContainText("강한 하락");
  await expect(board).toContainText("15.0%");
  await expect(market.getByText("2026.12.04 확정 일봉",{exact:true})).toBeVisible();
  await expect(market.getByText("요청일 2026.12.05 자료 미확인",{exact:true})).toBeVisible();
  await expect(market.locator(".freshness-notice,.trade-lock")).toHaveCount(0);
  await expect(market.getByText("합성 긴 요청일 자료 미확인 설명입니다. 상세 영역에서만 표시합니다.")).not.toBeVisible();
  await expect(market.getByRole("heading",{name:"거래대금 상위 종목"})).not.toBeVisible();
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      expect(await market.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      expect(await board.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      for(const el of await board.locator(":scope > *").all()){
        expect(await el.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(2);
      }
      await page.screenshot({path:test.info().outputPath("ux-r02-market-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await market.getByText("기준일·출처",{exact:true}).click();
  await expect(market.getByText("합성 재조회 설명",{exact:true})).toBeVisible();
  await market.locator(".market-r02-details > summary").click();
  await expect(market.getByRole("heading",{name:"거래대금 상위 종목"})).toBeVisible();
  await market.getByRole("button",{name:"전체 후보 찾기",exact:true}).click();
  await expect(page.getByRole("region",{name:"시장 현황에서 선택한 탐색 범위"})).toHaveCount(0);
  await expect(page.getByRole("group",{name:"검색 시장 선택"}).getByRole("button",{name:"전체",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(page.getByText(/시장 기준일 2026.12.04/)).toBeVisible();
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-R03 rich Scanner keeps risk and action visible, details progressive",async({page})=>{
  const {calls,violations}=await setup(page,{richList:true,verifiedHistory:true});
  const detail=page.locator(".scanner-selected-detail");
  const decision=detail.getByRole("region",{name:"선택한 종목의 쉬운 판단"});
  await expect(page.getByRole("region",{name:"종목 찾기 결과 요약"})).toContainText("전략 참고 후보 15개");
  await expect(decision).toContainText("6/9 조건 충족");
  await expect(decision.locator(".scanner-r03-key-reasons").getByText(/합성 중요 위험 경고/)).toBeVisible();
  await expect(decision.getByText("현재 가격 미확인 · 지금 진입 판단 불가",{exact:true})).toBeVisible();
  await expect(detail.getByRole("tab",{name:"뉴스",exact:true})).toHaveCount(0);
  await expect(detail.getByRole("region",{name:"최근 뉴스",exact:true})).toHaveCount(0);
  await expect(decision.getByRole("region",{name:"해외 금리 참고자료"})).not.toBeVisible();
  await expect(detail.getByRole("button",{name:"종목 분석 →",exact:true})).toBeVisible();
  await expect(detail.getByRole("button",{name:"이 후보 최신 확정 일봉으로 다시 판단"})).toBeVisible();
  const more=page.getByRole("button",{name:/그 외 후보 10개 보기/});
  await more.click();
  await expect(page.locator(".scanner-compare-row")).toHaveCount(15);
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      for(const locator of [detail,decision,page.locator(".scanner-compare-panel")])
        expect(await locator.evaluate(el=>el.scrollWidth-el.clientWidth),width+" "+await locator.evaluate(el=>el.className)).toBeLessThanOrEqual(2);
      for(const row of await page.locator(".scanner-compare-row").all()){
        const bounds=await row.boundingBox();
        for(const button of await row.getByRole("button").all()){
          const box=await button.boundingBox();
          expect(box.x,"button left "+width).toBeGreaterThanOrEqual(bounds.x-1);
          expect(box.x+box.width,"button right "+width).toBeLessThanOrEqual(bounds.x+bounds.width+1);
          expect(box.y+box.height,"button bottom "+width).toBeLessThanOrEqual(bounds.y+bounds.height+1);
        }
      }
      expect((await detail.locator(".scanner-selected-head").boundingBox()).height,"detail header height "+width).toBeLessThan(160);
      await detail.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("ux-r03-scanner-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await decision.getByText("해외 참고 자료 · 계산 미반영",{exact:true}).click();
  await expect(decision.getByRole("region",{name:"해외 금리 참고자료"})).toBeVisible();
  await detail.getByRole("tab",{name:"과거 검증",exact:true}).click();
  await expect(detail.locator(".scanner-evidence-compact-metrics")).toContainText("-21.18%");
  await detail.getByRole("tab",{name:"요약",exact:true}).click();
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


// UX-R04: restore the real result workspace with two different strategy identities.
// Average net and expectancy deliberately differ, so a mislabeled field cannot pass.
test("UX-R04 historical result is separate from current judgment and old inputs",async({page})=>{
  const {calls,violations}=await setup(page);
  const config={market:"KOSPI",code:"005930",startDate:"2023-10-20",endDate:"2026-10-20",initialCapital:10000000,maxHoldingDays:20,roundTripCostPct:0.2};
  const row=(strategy,name,rank,history,current,trades)=>({
    strategy,label:name,rank,selector_score:80-rank,
    guide:{easy_name:name,professional_name:strategy,description:"합성 전략 설명",when_to_use:"합성 조건"},
    historical_fit:{status:history,label:history==="WEAK"?"과거 근거 약함":"표본 부족",summary:"합성 과거 비교"},
    historical_metrics:{trades,wins:15,losses:20,win_rate_pct:trades?42.86:null,average_net_return_pct:trades?-0.57:null,expectancy_pct:trades?-0.91:null,max_drawdown_pct:trades?-21.18:0},
    signal_count:35,risk_blocked_signals:2,
    current:{status:"WATCH",label:current,summary:"합성 현재 상태",score:60,passed:6,total:9,missing:3,risk_status:"REVIEW",unmet:[],reasons:[],
      unmet_details:[{raw:"합성 부족 조건",label:"합성 부족 조건",detail:"조건 미충족",status:"FAIL",current_value:"6",required_value:"9"}]},
    recent_trades:[]
  });
  const current=row("PULLBACK","현재 우선 눌림목",1,"INSUFFICIENT","조건 대기",0);
  const best=row("BREAKOUT","과거 비교 돌파",2,"WEAK","관망",35);
  const result={version:"fixture",code:config.code,market:config.market,period:{start:config.startDate,end:config.endDate},as_of_date:config.endDate,market_regime:"RANGE",
    recommendation:{strategy:current.strategy,strategy_easy_name:current.guide.easy_name,strategy_label:current.label,
      action:"WAIT",action_label:"관망",headline:"현재 조건 대기",reason:"현재 조건 부족",strategy_description:"긴 전략 설명은 기본 화면에 노출하지 않습니다.",
      strategy_when_to_use:"조건 확인 후",historical_best_strategy:best.strategy,historical_best_easy_name:best.guide.easy_name,
      change_conditions:[],change_condition_details:[],user_action:{user_task:"다음 확정 일봉 확인",title:"재확인",detail:"합성 사용자 조치"},recheck_label:"다음 분석",guardrail:"가상 검증 · 실제 주문 없음"},
    strategies:[current,best],methodology:{entry:"다음 거래일 시가"},data_window:{requested_start:config.startDate,requested_end:config.endDate,first_stock_date:"2023-10-23",last_stock_date:config.endDate,stock_rows:700,index_rows:700},
    warnings:["합성 자료 범위 주의"]};
  const signature=[config.market,config.code,config.startDate,config.endDate,config.initialCapital,config.maxHoldingDays,config.roundTripCostPct].join("|");
  await page.evaluate(({config,result,signature})=>{
    sessionStorage.setItem("stockscope-multi-strategy-result:"+signature,JSON.stringify({version:1,signature,config,result,completedAt:Date.now()}));
    sessionStorage.setItem("stockscope-multi-strategy-latest:"+config.market+":"+config.code,signature);
  },{config,result,signature});
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/stocks/") || path.includes("/data-contract") || path.includes("/market-session") || path.includes("/quotes"))
      return fulfill(route,{detail:"격리 테스트 · 종목 부가 자료 없음"},503);
    return route.fallback();
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"종목 분석"}).click();
  await page.getByRole("button",{name:"종목 과거 성과",exact:true}).click();
  const history=page.getByRole("region",{name:"과거 비교 핵심 성과"});
  const decision=page.locator(".strategy-selector-hero");
  await expect(history).toContainText("과거 비교 돌파");
  await expect(history).toContainText("35건");
  await expect(history).toContainText("42.86%");
  await expect(history).toContainText("-0.57%");
  await expect(history).toContainText("-21.18%");
  await expect(history).not.toContainText("-0.91%");
  await expect(decision.locator(".strategy-selector-main")).toContainText("현재 우선 눌림목");
  await expect(decision.locator(".strategy-selector-decision")).toContainText("관망");
  await expect(page.locator(".backtest-warning")).toContainText("합성 자료 범위 주의");
  await expect(decision.getByText("긴 전략 설명은 기본 화면에 노출하지 않습니다.",{exact:true})).not.toBeVisible();
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      for(const target of [history,decision])
        expect(await target.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width).toBeLessThanOrEqual(2);
      expect(await history.evaluate((el)=>el.getBoundingClientRect().bottom<=document.querySelector(".strategy-selector-hero").getBoundingClientRect().top+1)).toBe(true);
      const grid=await history.evaluate(el=>{
        const cs=getComputedStyle(el),available=el.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight);
        const grid=el.querySelector(".backtest-result-context-grid");
        return {available,columns:getComputedStyle(grid).gridTemplateColumns.split(" ").length};
      });
      expect(grid.columns,theme+" "+width+" actual history width "+grid.available).toBe(grid.available>=680?4:grid.available<=245?1:2);
      await history.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("ux-r04-backtest-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await decision.getByText("전략 설명 보기",{exact:true}).click();
  await expect(decision.getByText("긴 전략 설명은 기본 화면에 노출하지 않습니다.",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"설정",exact:true}).click();
  await page.getByLabel("종료일",{exact:true}).fill("2026-10-21");
  await page.getByRole("button",{name:"결과",exact:true}).click();
  await expect(page.getByText("입력 조건이 변경되었습니다. 아래는 이전 조건으로 완료된 결과입니다.",{exact:true})).toBeVisible();
  await expect(history).toContainText("-0.57%");
  // Restore a completed result with no server-selected historical winner.
  // Current rank must never substitute for an absent historical winner.
  await page.evaluate(({signature})=>{
    const key="stockscope-multi-strategy-result:"+signature;
    const entry=JSON.parse(sessionStorage.getItem(key));
    entry.result.recommendation.historical_best_strategy=null;
    entry.result.recommendation.historical_best_easy_name=null;
    sessionStorage.setItem(key,JSON.stringify(entry));
  },{signature});
  await page.reload();
  await expect(history).toContainText("과거 비교 1위 미확인");
  await expect(history.locator(".backtest-result-context-grid")).toHaveCount(0);
  await expect(decision.locator(".strategy-selector-main")).toContainText("현재 우선 눌림목");
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r04-history-no-winner-mobile.png"),animations:"disabled"});
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-R04 actual analysis preserves independent chart, risk, scenario and source return",async({page})=>{
  const {calls,violations}=await setup(page);
  let analysisReads=0, rejectRerun=false;
  const analysisQueries=[];
  const context={code:"145720",market:"KOSPI",data_date:nextDate,real_trading:false,stock:{code:"145720",name:"가상 이전 후보",close:12000,change_rate:1.25},
    company:{corp_name:"가상 이전 후보"},disclosures:{count:0,rows:[]},sources:{}};
  const signal=(key,label,status)=>({key,label,status,value:"확인",action_hint:"합성 설명 "+label,detail:"합성 상세 "+label});
  const signals=[signal("p1","긍정 조건 1","POSITIVE"),signal("p2","긍정 조건 2","POSITIVE"),signal("p3","긍정 조건 3","POSITIVE"),signal("n1","중요 위험 조건","NEGATIVE"),signal("n2","추가 주의 조건","CAUTION")];
  const analysis={code:context.code,market:context.market,data_date:nextDate,history_points:60,real_trading:false,
    data_freshness:{analysis_basis:"CONFIRMED_EOD",price_source:"KRX_EOD",eod_date:nextDate,eod_close:12000,reference:null},
    risk_gate:{active:true,decision:"BLOCK",reasons:["중요 위험 조건"],message:"합성 차단"},risk_analysis:{basis:"CONFIRMED_EOD",selected_plan:null},
    strategies:[],top_strategy:null,best_regular_strategy:null,position_context:{label:"신규 진입"},
    technical:{ma20_slope_pct:0.8,rsi14:53,volume_ratio_20:1.1,atr_pct:3.1,ma5:12000,ma20:11800,ma60:11500,ma120:11000,support:11500,resistance:13000},
    relative_strength:{available:false},sector_relative_strength:{available:false},fundamental:{available:false},
    analysis_summary:{verdict_code:"WAIT",verdict_label:"관망",risk_level:"높음",perspective:"신규 진입",summary:"합성 판단",
      top_strategy:{strategy:null,score:null},priority_signals:signals.slice(0,3),other_signals:signals.slice(3),key_reasons:["합성 근거"],change_conditions:["위험 해소"],navigation:[],
      entry_timing:{relevant:false,style_context:{}},
      action_plan:{label:"진입 보류",headline:"위험 확인 필요",summary:"합성 장문 판단",decision_scenarios:[],price_levels:[],do_now:[],avoid_now:[],conflict:{show:false,blockers:[]}}}};
  await page.route("**/api/**",route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/api/stocks/145720/context")return fulfill(route,context);
    if(path==="/api/stocks/145720/strategy-analysis"){
      analysisReads++;
      const query=new URL(route.request().url()).searchParams;
      analysisQueries.push({price:query.get("reference_price"),position:query.get("position_mode")});
      if(rejectRerun)return fulfill(route,{detail:"합성 재분석 실패"},503);
      if(query.get("reference_price")==="12300")return fulfill(route,{
        ...analysis,
        data_freshness:{...analysis.data_freshness,analysis_basis:"MANUAL_REFERENCE",price_source:"USER_INPUT"},
        risk_analysis:{...analysis.risk_analysis,basis:"MANUAL_REFERENCE",selected_plan:{basis:"MANUAL_REFERENCE",reference_only:true,entry_price:12300,invalidation_price:11700,target1_price:12900,target2_price:13500}},
      });
      return fulfill(route,analysis);
    }
    if(new URL(page.url()).pathname==="/analysis" && route.request().method()==="GET" &&
      !["/api/health","/api/providers/status","/api/holdings/stocks"].includes(path))
      return fulfill(route,{detail:"합성 부가 자료 미확인"},503);
    return route.fallback();
  });
  await page.locator(".scanner-selected-detail .scanner-ux5-primary-action").click();
  await expect(page).toHaveURL(/\/analysis$/);
  const origin=page.getByRole("region",{name:"선택 당시 Scanner 판단"});
  await expect(origin).toContainText("2026.10.20");
  await expect(page.locator(".stock-analysis-chart-stage")).toBeVisible();
  const run=page.getByRole("button",{name:"전략 분석 실행",exact:true});
  await expect(run).toBeVisible();
  const scenario=page.getByRole("region",{name:"가상 분석 설정"});
  await expect(scenario).toBeVisible();
  await expect(scenario.locator("details.stock-reference-scenario")).not.toHaveAttribute("open","");
  await expect(scenario.getByLabel("현재 참고가격",{exact:true})).not.toBeVisible();
  await expect(page.locator(".stock-analysis-expert-details")).toHaveCount(0);
  expect(await scenario.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector(".stock-analysis-execution").getBoundingClientRect().top+1)).toBe(true);
  expect(analysisReads).toBe(0);
  await run.click();
  const verdict=page.getByRole("region",{name:"전략 분석 요약"});
  await expect(verdict).toContainText("진입 보류");
  await expect(verdict).toContainText("위험 차단");
  await expect(verdict).toContainText("2026.10.21");
  await expect(page.locator(".stock-analysis-plan-section")).toContainText("가격 계획 미확인");
  await expect(page.locator(".stock-analysis-plan-section")).toContainText("확정 종가 참고");
  await expect(page.locator(".stock-analysis-evidence-columns")).toContainText("중요 위험 조건");
  await expect(page.locator(".stock-analysis-evidence-columns")).not.toContainText("긍정 조건 3");
  expect(analysisReads).toBe(1);
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      for(const target of [verdict,page.locator(".stock-analysis-plan-section"),page.locator(".stock-analysis-evidence-columns")])
        expect(await target.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width).toBeLessThanOrEqual(2);
      expect(await verdict.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector(".stock-analysis-chart-stage").getBoundingClientRect().top+1)).toBe(true);
      const planGrid=await page.locator(".stock-analysis-plan-section dl").evaluate(el=>{const w=el.closest(".stock-analysis-workspace"),cs=getComputedStyle(w);return {width:w.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight),cols:getComputedStyle(el).gridTemplateColumns.split(" ").length};});
      expect(planGrid.cols).toBe(planGrid.width>=680?4:planGrid.width<=245?1:2);
      await verdict.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("ux-r04-analysis-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await page.getByText("전체 판단 근거와 변경 조건 보기",{exact:true}).click();
  await expect(page.locator(".stock-analysis-evidence-more")).toContainText("긍정 조건 3");
  await scenario.locator(".stock-reference-scenario > summary").click();
  await expect(page.locator(".stock-analysis-expert-details")).not.toHaveAttribute("open","");
  const quick=scenario.locator(".primary-stepper-field .numeric-stepper-quick");
  await expect(quick.getByRole("button",{name:"KRX 종가",exact:true})).toBeVisible();
  for(const b of await quick.getByRole("button").all()){
    expect(await b.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
    expect(await b.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(2);
  }
  await quick.getByRole("button",{name:"KRX 종가",exact:true}).click();
  await expect(scenario.getByLabel("현재 참고가격",{exact:true})).toHaveValue("12,000");
  await scenario.getByLabel("현재 참고가격",{exact:true}).fill("12300");
  await expect(verdict).toContainText("변경 입력 미반영");
  expect(analysisReads).toBe(1);
  rejectRerun=true;
  await page.getByRole("button",{name:"변경값으로 다시 분석",exact:true}).click();
  await expect(page.locator(".stock-analysis-execution")).toContainText("새 전략 분석을 완료하지 못했습니다.");
  await expect(verdict).toContainText("변경 입력 미반영");
  expect(analysisReads).toBe(2);
  await scenario.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r04-scenario-mobile-open.png"),animations:"disabled"});
  rejectRerun=false;
  await page.getByRole("button",{name:"변경값으로 다시 분석",exact:true}).click();
  await expect(verdict).toContainText("가상 시나리오 진입 판단");
  await expect(verdict).not.toContainText("변경 입력 미반영");
  await expect(verdict).toContainText("2026.10.21");
  const plan=page.locator(".stock-analysis-plan-section");
  await expect(plan).toContainText("사용자 참고가격 기준");
  await expect(plan).toContainText("공식 확정 EOD 가격 계획이 아닙니다.");
  for(const value of ["12,300원","11,700원","12,900원","13,500원"])await expect(plan).toContainText(value);
  await expect(origin).toContainText("2026.10.20");
  expect(analysisReads).toBe(3);
  expect(analysisQueries).toEqual([{price:null,position:"NOT_HELD"},{price:"12300",position:"NOT_HELD"},{price:"12300",position:"NOT_HELD"}]);
  await scenario.locator(".stock-reference-scenario > summary").click();
  await page.setViewportSize({width:1280,height:900});
  await verdict.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r04-manual-success-1280.png"),animations:"disabled"});
  await page.getByRole("button",{name:"후보 목록으로 돌아가기"}).click();
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toHaveAttribute("aria-pressed","true");
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-R05 tracking separates failed lookup, confirmed empty and observed prices",async({page})=>{
  const {calls,violations}=await setup(page);
  let mode="failed",release;
  const tracked=[
    {id:"r05-observed",ticker:"005930",name:"가상 추적 종목 장문 이름",market:"KOSPI",source:"MANUAL",has_manual_source:true,has_scanner_source:false,sources:["MANUAL"],recommendation_date:"2026-11-30",reference_price:"50000",status:"ACTIVE",performance:{market_date:"2026-12-03",latest_date:"2026-12-02",latest_close:"52500",price_status:"STALE",current_return_pct:"5",mfe_pct:"7.5",mae_pct:"-2",trading_days:2}},
    {id:"r05-missing",ticker:"012345",name:"관측 미확인 종목",market:"KOSDAQ",source:"MANUAL",has_manual_source:true,has_scanner_source:false,sources:["MANUAL"],recommendation_date:"2026-12-01",reference_price:"10000",status:"ACTIVE",performance:null}
  ];
  await page.route("**/api/tracking/items",async route=>{
    if(route.request().method()!=="GET")return route.fallback();
    if(mode==="delayed")await new Promise(resolve=>{release=resolve;});
    return mode==="failed"?fulfill(route,{detail:"합성 추적 목록 조회 실패"},503):fulfill(route,mode==="empty"?[]:tracked);
  });
  await page.goto("/simulation");
  const list=page.locator(".tracking-list-always");
  await expect(list.getByRole("alert")).toContainText("추적 목록 조회 실패");
  await expect(list).toContainText("등록된 추적 종목 수를 확인할 수 없습니다.");
  await expect(list).not.toContainText("아직 추적 중인 종목이 없습니다.");
  await expect(page.locator(".tracking-summary strong")).toHaveText("—");
  await expect(page.getByRole("button",{name:"최신 데이터 반영",exact:true})).toBeDisabled();
  mode="delayed";
  await list.getByRole("button",{name:"목록 다시 조회"}).click();
  await expect(list.getByRole("status")).toHaveText("추적 목록 조회 중");
  await expect.poll(()=>Boolean(release)).toBe(true);
  mode="empty";release();
  await expect(list).toContainText("아직 추적 중인 종목이 없습니다.");
  await expect(page.locator(".tracking-summary strong")).toHaveText("0");
  mode="records";
  await page.reload();
  const observed=list.locator("tbody tr").filter({hasText:"가상 추적 종목 장문 이름"}).first();
  const missing=list.locator("tbody tr").filter({hasText:"관측 미확인 종목"}).first();
  await expect(observed).toContainText("52,500원");
  await expect(observed).toContainText("2026.12.02 · 지연");
  await expect(observed).toContainText("+5.00%");
  await expect(missing).toContainText("성과 미확인");
  await expect(missing).not.toContainText("0D");
  await missing.getByRole("button",{name:/관측 미확인 종목/}).click();
  await expect(list.locator(".tracking-detail")).toContainText("관측 자료를 확인하지 못했습니다.");
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      expect(await list.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width).toBeLessThanOrEqual(2);
      const region=list.locator(".tracking-table-wrap");
      const compact=await list.evaluate(el=>el.clientWidth<=1100);
      if(compact){
        expect(await region.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width+" compact table").toBeLessThanOrEqual(2);
        for(const cell of [observed.locator("td").nth(4),observed.locator("td").nth(5),list.locator(".tracking-detail dd").first()]){
          await expect(cell).toBeVisible();
          expect(await cell.evaluate(el=>{const b=el.getBoundingClientRect(),p=el.closest(".tracking-table-wrap").getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1;})).toBe(true);
        }
        await expect(list.locator(".tracking-compact-actions").getByRole("button",{name:"추적 종료"})).toBeVisible();
      }
      await list.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("ux-r05-tracking-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("UX-R05 Holdings saved rows are keyboard selectable without writes",async({page})=>{
  const {calls,violations}=await setup(page);
  const stock=(id,ticker,name,held)=>({stock_id:id,ticker,name,market:"KOSPI",watch_enabled:true,is_held:held,positions:held?[{position_id:"synthetic-position",quantity:"10",average_price:"12000",account_kind:"MANUAL",provider:"MANUAL",status:"OPEN"}]:[],current_analysis:null,decision_context:null});
  await page.route("**/api/holdings/stocks",route=>fulfill(route,[stock("r05-watch","000001","가상 관심 종목",false),stock("r05-held","000002","가상 실제 보유 종목",true)]));
  await page.route("**/api/holdings/stocks/**",route=>route.request().method()==="GET"?fulfill(route,{detail:"합성 상세 조회 미확인"},503):route.fallback());
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const list=page.getByRole("region",{name:"내 종목 목록 표"});
  const watch=list.getByRole("button",{name:/가상 관심 종목/});
  const held=list.getByRole("button",{name:/가상 실제 보유 종목/});
  await expect(watch).toBeVisible();
  await page.evaluate(()=>sessionStorage.setItem("stockscope-holdings-target",
    JSON.stringify({market:"KOSPI",ticker:"000099",name:"가상 삭제 종목"})));
  await page.reload();
  await expect(page.getByText(/가상 삭제 종목.*목록에서 찾을 수 없습니다/)).toBeVisible();
  await expect(watch).toHaveAttribute("aria-pressed","false");
  await expect(held).toHaveAttribute("aria-pressed","false");
  await held.focus();
  await expect(held).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(held).toHaveAttribute("aria-pressed","true");
  await watch.focus();
  await page.keyboard.press("Space");
  await expect(watch).toHaveAttribute("aria-pressed","true");
  await expect(held).toHaveAttribute("aria-pressed","false");
  const detail=page.locator(".holdings-detail-pane");
  await expect(detail.getByRole("alert")).toContainText("선택 종목 상세 조회 실패");
  await expect(detail).toContainText("보유 손익·분석·적용 계획을 확인할 수 없습니다.");
  await expect(page.locator(".holdings-timeline-pane")).toContainText("변화 기록을 확인할 수 없습니다.");
  await detail.getByRole("button",{name:"상세 다시 조회"}).click();
  await expect(detail.getByRole("alert")).toContainText("선택 종목 상세 조회 실패");
  await page.getByRole("group",{name:"종목 구분",exact:true}).getByRole("button",{name:"보유 1",exact:true}).click();
  await expect(held).toBeVisible();
  await expect(watch).toHaveCount(0);
  await expect(list).toContainText("10주");
  await expect(list).toContainText("12,000원");
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


async function mockHoldingDetail(page, getMode) {
  const pos={position_id:"r05-position",account_id:"r05-account",account_name:"합성 수동 계좌",account_kind:"MANUAL",provider:"MANUAL",status:"OPEN",quantity:"10",average_price:"12000",cost_basis:"120000"};
  const stock={stock_id:"r05-complete",ticker:"000001",market:"KOSPI",name:"가상 보유 상세 종목",watch_enabled:true,is_held:true,positions:[pos],current_analysis:{market_date:"2026-11-30",revision_id:"r05-revision",revision_no:1,strategy_key:"BREAKOUT",action_state:"WATCH",risk_state:"REVIEW",reference_price:"13000",stop_price:"11800",target1_price:"14500",target2_price:"15500",horizon_context:null},decision_context:null};
  const valuation={available:true,market_date:"2026-12-02",price:"12500",source:"CONFIRMED_EOD",message:null};
  const pnl={...pos,market_value:"125000",unrealized_pnl:"5000",unrealized_return_pct:"4.1667",confirmed_realized_pnl:null,tracked_pnl:null,recorded_sell_count:0,calculable_sell_count:0,calculation_status:"VALUATION_ONLY",calculation_message:"합성 평가 · 실현손익 미확인",warnings:[]};
  const plan={position_id:pos.position_id,plan_id:"r05-plan",status:"ACTIVE",version:1,applied_at:"2026-11-30T15:30:00+09:00",reference_price:"12000",stop_price:"11000",target1_price:"13500",target2_price:"15000",horizon_context:null};
  const mgmt={position_id:pos.position_id,account_id:pos.account_id,account_name:pos.account_name,provider:pos.provider,management_state:"WITHIN_PLAN",active_plan:plan,distances:{stop:{amount:"1500",pct:"12"},target1:{amount:"1000",pct:"8"},target2:{amount:"2500",pct:"20"}},proposal:{state:"NEW_REVISION",can_apply:false,reason:"합성 제안 · 적용 불가",analysis_revision_id:stock.current_analysis.revision_id,stop_price:"11800",target1_price:"14500",target2_price:"15500"}};
  const performance={stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker,valuation,positions:[pnl],aggregate:{available:true,mode:"SINGLE",position_count:1,potential_overlap:false},calculation_status:"VALUATION_ONLY",warnings:[]};
  const management={stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker,valuation,positions:[mgmt]};
  const status=(status)=>({status,reason_code:null});
  const source_status={ledger:status("VALID"),analysis:status("AVAILABLE"),performance:status("AVAILABLE"),management:status("AVAILABLE"),decision:status("AVAILABLE"),recovery:status("AVAILABLE"),watch:status("UNAVAILABLE")};

  const broker={...pos,position_id:"r05-broker",account_id:"r05-broker-account",account_name:"합성 연동 계좌",account_kind:"BROKER",provider:"KIS",quantity:"5",average_price:"12500",cost_basis:"62500"};
  const brokerPnl={...pnl,...broker,market_value:"62500",unrealized_pnl:"0",unrealized_return_pct:"0"};
  const brokerMgmt={...mgmt,position_id:broker.position_id,account_id:broker.account_id,account_name:broker.account_name,provider:broker.provider,active_plan:null,management_state:"NO_ACTIVE_PLAN"};
  const writes=[];
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=="GET"){writes.push(path);return fulfill(route,{detail:"blocked"},405);}
    const mode=getMode();
    const overlap=mode==="overlap";
    const brokerOnly=mode==="brokerOnly";
    const selectedStock=overlap?{...stock,positions:[pos,broker]}:brokerOnly?{...stock,positions:[broker]}:stock;
    if(path==="/api/holdings/stocks")return fulfill(route,[selectedStock]);
    if(path==="/api/holdings/stocks/"+stock.stock_id+"/workspace-context"){
      const missing=mode==="missing";
      const context={context_version:"HOLDINGS_WORKSPACE_CONTEXT_V1",checked_at:"2026-12-02T16:00:00+09:00",stock:selectedStock,context_identity:{stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker,market_confirmed_date:valuation.market_date},source_status:missing?{...source_status,performance:status("UNAVAILABLE"),management:status("UNAVAILABLE")}:source_status,current_state:{held:true,analysis_status:"VALID",analysis_current_use_allowed:true,valuation,attention_required:false,review_conditions:[]},data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID",open_position_count:1}},actions:[]},performance:missing?null:overlap?{...performance,positions:[pnl,brokerPnl],aggregate:{available:false,mode:"POTENTIAL_OVERLAP",position_count:2,potential_overlap:true}}:performance,management:missing?null:overlap?{...management,positions:[mgmt,brokerMgmt]}:management,positions:[{position:pos,performance:missing?null:pnl,management:missing?null:mgmt,decision:null,recovery:null,recovery_status:status("AVAILABLE"),watch:null,review_conditions:[]},...(overlap?[{position:broker,performance:brokerPnl,management:brokerMgmt,decision:null,recovery:null,recovery_status:status("AVAILABLE"),watch:null,review_conditions:[]}]:[])]};
      if(brokerOnly) {
        context.positions=[{...context.positions[0],position:broker,management:brokerMgmt,performance:brokerPnl}];
        context.management={...management,positions:[brokerMgmt]};
        context.performance={...performance,positions:[brokerPnl]};
      }
      return fulfill(route,context);
    }
    if(path==="/api/holdings/stocks/"+stock.stock_id+"/timeline")return fulfill(route,[]);
    if(path.startsWith("/api/holdings/") || path.startsWith("/api/stocks/") || path.includes("/data-contract") || path.includes("/market-session") || path.includes("/quote") || path.startsWith("/api/watch/"))return fulfill(route,{detail:"합성 보조 데이터 미확인"},503);
    return route.fallback();
  });
  return {stock,writes};
}

test("UX-R05 Holdings separates actual recorded quantities, valuation and applied plan",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let mode="complete";
  const {writes}=await mockHoldingDetail(page,()=>mode);
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const detail=page.locator(".holdings-detail-pane");
  const pnlBlock=detail.locator(".holdings-pnl-block");
  const managementBlock=detail.locator(".holdings-management-block");
  const tab=(name)=>detail.locator(".portfolio-nav").getByRole("button",{name,exact:true});
  await detail.locator(".portfolio-breakdown > summary").click();
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("10주");
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("12,000원");
  await expect(pnlBlock).toContainText("2026.12.02 확정 종가 기준");
  await expect(pnlBlock).toContainText("+5,000원");
  await expect(pnlBlock).toContainText("+4.17%");
  await expect(pnlBlock).toContainText("미확인");
  await tab("관리 계획").click();
  await expect(detail.getByRole("button",{name:"판단 다시 하기"})).toBeVisible();
  await expect(managementBlock).toBeVisible();
  await expect(managementBlock.locator(".holdings-management-plan-grid")).toContainText("11,000원");
  await expect(managementBlock.locator(".holdings-management-plan-grid")).not.toContainText("11,800원");
  await expect(managementBlock.locator(".holdings-management-proposal")).toContainText("11,800원");
  await expect(managementBlock.locator(".holdings-management-proposal")).toContainText("현재 적용할 수 없는 제안입니다.");
  await tab("요약").click();
  const disclosure=detail.locator(".holdings-analysis-disclosure");
  await expect(disclosure).not.toHaveAttribute("open","");
  await disclosure.locator("summary").click();
  await expect(disclosure).toContainText("기존 보유분의 매도 판단이나 적용 중인 관리 기준을 변경하지 않습니다.");
  await disclosure.locator("summary").click();
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      for(const [key,target] of [["pnl",pnlBlock],["plan",managementBlock]]){
        await tab(key==="plan"?"관리 계획":"요약").click();
        await expect(target).toBeVisible();
        expect(await target.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width+" "+key).toBeLessThanOrEqual(2);
        await target.scrollIntoViewIfNeeded();
        await page.screenshot({path:test.info().outputPath("ux-r05-holdings-"+key+"-"+theme+"-"+width+".png"),animations:"disabled"});
      }
    }
  }
  mode="overlap";
  await page.reload();
  await detail.locator(".portfolio-breakdown > summary").click();
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("기록 수량 합");
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("15주");
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("실제 잔고 합계 미검증");
  await expect(pnlBlock).toContainText("수동 보유와 증권사 보유가 함께 있어 종목 합계를 실제 자산 합계로 단정하지 않습니다.");
  await expect(pnlBlock.locator("tbody tr")).toHaveCount(2);
  await expect(pnlBlock.locator(".holdings-pnl-focus")).toHaveCount(0);
  const accounts=pnlBlock.getByRole("region",{name:"계좌별 평가손익"});
  expect(await accounts.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  for(const cell of await accounts.locator("tbody td").all()){
    expect(await cell.evaluate(el=>{const b=el.getBoundingClientRect(),p=el.closest(".holdings-pnl-position-table-wrap").getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1;})).toBe(true);
  }
  await expect(accounts.locator("tbody td[data-label='범위']")).toHaveCount(2);
  await pnlBlock.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r05-holdings-overlap-390.png"),animations:"disabled"});
  mode="missing";
  await page.reload();
  await expect(detail).toContainText("보유 손익 미확인");
  await expect(detail).toContainText("적용 계획 미확인");
  await expect(pnlBlock).toHaveCount(0);
  await expect(managementBlock).toHaveCount(0);
  await expect(detail.locator(".holdings-position-quickbar")).toContainText("10주");
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
  expect(writes).toEqual([]);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
});


test("Personal price alerts differentiate holdings and watch entries and open the right perspective",async({page})=>{
  const {violations,pageErrors}=await setup(page);
  const {writes,stock}=await mockHoldingDetail(page,()=>"complete");
  const changes=[], visible=[];
  const state={rules:[],events:[],unread:0,version:"a",dropped:0,error:false};
  await page.evaluate(()=>{
    window.notices=[];
    window.Notification=class {
      static permission="default";
      static async requestPermission(){return this.permission="granted";}
      constructor(title){window.notices.push(title);}
    };
  });
  await page.route("**/api/watch/price-alerts**",async route=>{
    const req=route.request();
    if(req.method()==="PUT"){
      const change=req.postDataJSON();
      changes.push(change);
      state.rules.push({...stock,...change,setting:change.mode,status:"WAITING",environment:"virtual"});
    }
    if(req.method()==="POST"){
      const path=new URL(req.url()).pathname;
      if(path.endsWith("/visible")){
        // Visibility delivery is telemetry, not the user marking a notice read.
        visible.push(...req.postDataJSON().seqs);
        return fulfill(route,{status:"OK"});
      }
      expect(path).toBe("/api/watch/price-alerts/1/read");
      state.events[0].seen=true;
      state.unread=0;
    }
    return fulfill(route,state);
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  await page.getByRole("button",{name:"가격 알림",exact:true}).click();
  const panel=page.getByRole("dialog",{name:"가격 알림"});
  await panel.getByRole("button",{name:"가격 알림 켜기"}).click();
  await expect(panel).toContainText("첫 체결 대기");
  await panel.getByRole("button",{name:"관심",exact:true}).click();
  await panel.getByLabel("관심 하한가").fill("12500");
  await panel.getByLabel("관심 상한가").fill("12700");
  await page.setViewportSize({width:390,height:844});
  await panel.getByRole("button",{name:"가격 알림 켜기"}).click();
  await expect(panel).toContainText("12,500원 ~ 12,700원");
  expect(changes).toEqual([{stock_id:stock.stock_id,mode:"held",enabled:true},
    {stock_id:stock.stock_id,mode:"watch",enabled:true,low:12500,high:12700}]);
  await panel.getByRole("button",{name:"꺼짐",exact:true}).click();
  await expect(panel.getByRole("button",{name:"켜짐",exact:true})).toBeVisible();
  expect(await panel.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  await page.screenshot({path:test.info().outputPath("price-alert-settings.png")});
  await panel.getByRole("button",{name:"가격 알림 닫기"}).click();
  state.events=[{...state.rules[1],seq:1,seen:false,zone:"HOLD",price:"12500",trade_at:new Date().toISOString()}];
  state.unread=1;
  await expect(page.locator(".pa-toast")).toContainText("진입 보류");
  await expect.poll(()=>visible).toContain(1);
  await page.getByRole("button",{name:"가격 알림함 · 미확인 1건"}).click();
  await panel.getByRole("button",{name:/관심 분석/}).click();
  await expect(page.locator(".holdings-analysis-disclosure")).toHaveClass(/perspective-watch/);
  await expect(page.getByRole("button",{name:"가격 알림함 · 미확인 0건"})).toBeVisible();
  expect(await page.evaluate(()=>window.notices)).toHaveLength(1);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
  expect(writes).toEqual([]);
  expect(violations).toEqual([]);
});

test("UX-R06 saved research and calendar plans precede creation and never imply approval",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  const base="/api/simulation/strategy-governance",writes=[];
  const keys=["pullback","breakout","trend_following"];
  const scanner_baseline={scanner_version:"test",baseline_id:"r06-baseline",production_fingerprint:"test",production_policy_fingerprint:"test"};
  const policy={policy_id:"r06-policy",policy_hash:"r06-policy-hash",policy_source:"ACTIVE_SELECTION_POLICY",fallback_used:false,rollback_available:true,operating_strategies:keys.map(strategy_key=>({strategy_key})),scanner_baseline};
  const criteria={development_start:"2025-01-02",development_end:"2026-06-30",holdout_start:"2026-07-01",holdout_end:"2026-12-31",minimum_delta_pp:0.5,maximum_drawdown_pct:15,minimum_signal_days:20,walk_forward_folds:2};
  const research={id:"r06-research",hypothesis:"검증용 연구: 후보 전략을 제외한 집합의 독립 검증 근거 비교",manifest_hash:"r06-manifest-hash",registered_at:"2026-06-30",status:"REGISTERED",evaluation_status:"NOT_RUN",baseline_strategy_keys:keys,candidate_keys:keys.slice(0,2),removed_keys:keys.slice(2),criteria,production_change_allowed:false};
  let mode="ready",planReads=0,researchReads=0,readinessReads=0;
  const calendar={common_session_count:150,unresolved:{},conflicts:[]};
  const plan=()=>({status:mode==="changed"?"BASELINE_CHANGED":mode==="conflict"?"CALENDAR_UNRESOLVED":"CALENDAR_PLAN_READY_EVIDENCE_REQUIRED",manifest_id:research.id,manifest_hash:research.manifest_hash,plan_hash:"r06-plan-hash",as_of_eod:"2026-12-04",baseline_matches:mode!=="changed",development_status:mode==="conflict"?"CALENDAR_UNRESOLVED":"CALENDAR_SPLIT_READY",development_test_signal_capacity:mode==="ready"?60:undefined,minimum_signal_days:20,development_calendar:mode==="conflict"?{...calendar,conflicts:["2026-04-01"],unresolved:{KOSPI:["2026-04-02"]}}:calendar,folds:mode==="ready"?[1,2].map(fold=>({fold,status:"CALENDAR_SPLIT_READY",train:{start:"2025-01-02",end:"2025-12-01",signal_capacity:100},test:{start:"2026-01-02",end:"2026-03-31",signal_capacity:30},purged_before_test:["2025-12-02"]})):[],holdout:{start:criteria.holdout_start,end:criteria.holdout_end,status:"AWAITING_FUTURE_PERIOD",window:null,calendar},actual_eligible_signal_days:null,performance:null,comparison_status:"NOT_RUN",production_change_allowed:false});
  await page.route("**"+base+"/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=="GET"){writes.push(path);return fulfill(route,{detail:"blocked"},405);}
    if(path===base+"/overview")return fulfill(route,{registry:{operating_count:2,candidate_count:1,on_hold_count:1,demoted_count:0},evidence:{artifact_count:4,current_count:3,stale_or_missing_count:1},proposal:{latest_id:"proposal",gate_state:"REVIEW",verification_status:"CURRENT"},approval:{production_approval_available:false,blocked_reason:"Q7_APPROVAL_PROTOCOL_UNAPPROVED"},production_policy:policy,scanner_baseline});
    if(path===base+"/research-manifests"){researchReads++;return fulfill(route,[research]);}
    if(path===base+"/research-manifests/"+research.id+"/walk-forward"){planReads++;return fulfill(route,plan());}
    if(path===base+"/research-manifests/"+research.id+"/readiness"){
      readinessReads++;
      return fulfill(route,{contract:"STOCKSCOPE_RESEARCH_READINESS_VIEW_V1",read_only:true,source_db_writes:0,production_change_allowed:false,source_execution_verified:false,input_origin:"REGISTERED_MANIFEST_ONLY",
        report:{version:"MASTER_P4_RESEARCH_READINESS_V1",status:"RESEARCH_READINESS_REFERENCE_ONLY",manifest_id:research.id,manifest_hash:research.manifest_hash,as_of:new URL(req.url()).searchParams.get("as_of"),report_hash:"ref-hash",
          holdout_period_ended:false,holdout_result_verified:false,mature_signal_days:null,missing_mature_capture_dates:null,
          paired_raw_signal_days:null,changed_mature_projection_days:null,nonoverlapping_raw_windows_reference_count:null,
          verified_independent_sample_count:null,confidence_interval_pp:null,verified_net_delta_pp:null,verified_max_drawdown_pct:null,
          reference_checks:{paired_raw_signal_day_floor:{observed:null,threshold:20,status:"NOT_ASSESSABLE",verified:false},hypothetical_net_delta:{observed:null,threshold:.5,status:"NOT_ASSESSABLE",verified:false},hypothetical_candidate_drawdown:{observed:null,threshold:15,status:"NOT_ASSESSABLE",verified:false}},
          reference_screen:"NOT_ASSESSABLE",decision:"INSUFFICIENT_VERIFIED_EVIDENCE",decision_blockers:["HOLDOUT_PERIOD_NOT_ENDED","INDEPENDENT_SHADOW_NOT_VERIFIED","Q7_UNAPPROVED"],learning_eligible:false,production_change_allowed:false,independent_shadow_verified:false,source_observation_hash:null,source_portfolio_hash:null}});
    }
    return route.fallback();
  });
  await page.route("**/api/tracking/items",route=>fulfill(route,[]));
  await page.route("**/api/simulation/validation-periods/preview?**",route=>fulfill(route,{detail:"테스트에서 기간 조회 생략"},503));
  await page.route("**/api/simulation/horizon-policy",route=>fulfill(route,{options:[]}));
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  if(!await page.getByRole("navigation",{name:"성과 상세 도구"}).isVisible())await page.getByRole("button",{name:"상세 도구",exact:true}).click();
  await page.getByRole("button",{name:"전략 검증",exact:true}).click();
  const ops=page.getByRole("region",{name:"전략 운영",exact:true});
  await expect(ops.getByText("운영 변경 잠금",{exact:true})).toBeVisible();
  await expect(ops).toContainText("실제 사용 정책 전략 3개");
  const researchPanel=ops.locator(".sim-research-panel");
  await researchPanel.locator("summary").first().click();
  await expect(researchPanel.getByRole("heading",{name:"등록된 연구 (1건)"})).toBeVisible();
  const record=researchPanel.locator(".sim-research-record");
  const create=researchPanel.locator(".sim-research-create");
  await expect(create).not.toHaveAttribute("open","");
  await record.locator("summary").first().click();
  const wf=record.getByRole("region",{name:"Walk-forward 검증 구간"});
  expect(planReads).toBe(0);
  await wf.getByRole("button",{name:"검증 구간 확인"}).click();
  await expect(wf.getByRole("status")).toContainText("실제 성과 비교 미실행 · 운영 변경 불가");
  await expect(wf).toContainText("별도 격리 평가에서 성과 근거를 검증하세요.");
  const table=wf.getByRole("region",{name:"순차 검증 구간 표"});
  await expect(table.locator("tbody tr")).toHaveCount(2);
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      for(const [key,target] of [["operations",ops],["walk-forward",wf],["fold-table",table]]){
        const layout=await target.evaluate(el=>({overflow:el.scrollWidth-el.clientWidth,client:el.clientWidth,scroll:el.scrollWidth,offenders:[...el.querySelectorAll("table,tbody tr,tbody td,tbody th")].filter(n=>n.getBoundingClientRect().right>el.getBoundingClientRect().right+2).map(n=>n.tagName+":"+n.className).slice(0,10)}));
        expect(layout.overflow,key+" "+theme+" "+width+" "+JSON.stringify(layout)).toBeLessThanOrEqual(2);
      }
      for(const cell of await table.locator("tbody tr > :is(th,td)").all()){
        expect(await cell.evaluate(el=>{const b=el.getBoundingClientRect(),p=el.closest(".sim-breakdown-scroll").getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1;})).toBe(true);
      }
      // An expanded operations panel is taller than the viewport. Anchoring
      // its entire region would capture the middle rather than the verdict.
      for(const [key,target] of [["operations",ops.locator(".sim-strategy-ops-head")],["folds",table]]){
        await target.evaluate(el=>{
          const previous=el.style.scrollMarginTop;
          const header=document.querySelector(".topbar")?.getBoundingClientRect().bottom??0;
          el.style.scrollMarginTop=Math.max(0,header+12)+"px";
          el.scrollIntoView({block:"start",inline:"nearest",behavior:"instant"});
          el.style.scrollMarginTop=previous;
        });
        await expect.poll(()=>target.evaluate(el=>{
          const top=el.getBoundingClientRect().top,header=document.querySelector(".topbar")?.getBoundingClientRect().bottom??0;
          return top>=header-2&&top<innerHeight-40;
        }),{message:key+" screenshot anchor "+theme+" "+width}).toBe(true);
        await page.screenshot({path:test.info().outputPath("ux-r06-"+key+"-"+theme+"-"+width+".png"),animations:"disabled"});
      }
    }
  }
  mode="conflict";
  await wf.getByRole("button",{name:"검증 구간 확인"}).click();
  await expect(wf.getByRole("status")).toContainText("미확인·충돌 거래일을 먼저 확인하세요.");
  await expect(table).toHaveCount(0);
  await wf.getByText("미확인·충돌 날짜 보기",{exact:true}).first().click();
  await expect(wf.getByText("충돌: 2026-04-01")).toBeVisible();
  await wf.getByText("충돌: 2026-04-01").scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r06-calendar-conflict-390.png"),animations:"disabled"});
  mode="changed";
  await wf.getByRole("button",{name:"검증 구간 확인"}).click();
  await expect(wf.getByRole("status")).toContainText("등록 당시 기준선과 현재 정책이 다릅니다.");
  await expect(wf.getByRole("status")).toContainText("운영 변경 불가");
  await expect(table).toHaveCount(0);
  expect(planReads).toBe(3);
  expect(researchReads).toBe(1);
  const readiness=record.getByRole("region",{name:"미래 성과 검증 근거"});
  expect(readinessReads).toBe(0);
  await readiness.getByLabel("관측 기준일").fill("2026-12-04");
  await readiness.getByRole("button",{name:"등록 기준 및 검증 상태 확인",exact:true}).click();
  await expect(readiness).toContainText("검증할 자료 부족");
  await expect(readiness).toContainText("독립 Shadow 검증 미완료");
  await expect(readiness).toContainText("검증된 독립 표본 없음");
  await expect(readiness).toContainText("운영 변경 불가");
  expect(readinessReads).toBe(1);
  expect(writes).toEqual([]);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});


test("UX-R06 status distinguishes unavailable backend, missing configuration and mismatched market dates",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let health=false,configured=false;
  await page.route("**/api/health",route=>health?fulfill(route,{status:"ok"}):fulfill(route,{detail:"테스트 연결 실패"},503));
  await page.route("**/api/providers/status",route=>health?fulfill(route,{krx:{configured,role:"market"},dart:{configured:true,role:"disclosure"},kis:{enabled:false,role:"broker"},real_trading:false}):fulfill(route,{detail:"설정 미확인"},503));
  const breadth={total:100,up:30,down:60,flat:10,up_ratio:.3,avg_abs_change_rate:2};
  await page.route("**/api/market/dashboard",route=>fulfill(route,{
    real_trading:false,data_date:"2026-12-03",requested_date:"2026-12-04",fallback_used:true,
    data_freshness:{status:"FALLBACK",message:"시장 기준일 불일치",requested_date:"2026-12-04",data_date:"2026-12-03",kospi_data_date:"2026-12-04",kosdaq_data_date:"2026-12-03",aggregate_available:false},
    market_sessions:{KOSPI:{index_date:"2026-12-04",stock_date:"2026-12-04",status:"READY",fallback_used:false,breadth,source:"KRX"},KOSDAQ:{index_date:"2026-12-03",stock_date:"2026-12-03",status:"READY",fallback_used:true,breadth,source:"KRX"}},
    market:{regime:"미확인",volatility_proxy:"미확인",breadth},indices:{kospi:{close:2500,change_rate:1,date:"2026-12-04"},kosdaq:{close:800,change_rate:-1,date:"2026-12-03"}},history:{kospi:[{close:2500}],kosdaq:[{close:800}]},strong_groups:[],top_turnover:[],summary:"검증용 시장 자료",sources:{}
  }));
  await page.route("**/api/market/history?**",route=>fulfill(route,{kospi:[{close:2500}],kosdaq:[{close:800}]}));
  await page.route("**/api/macro/reference-diagnostic**",route=>fulfill(route,{reference_diagnostic:{horizons:[],source:{current_observation_date:null}}}));
  await page.reload();
  const trigger=page.locator(".data-status-trigger");
  await expect(trigger).toContainText("백엔드 상태 확인 필요");
  await trigger.click();
  const dialog=page.getByRole("dialog",{name:"데이터 상태",exact:true});
  const next=dialog.locator(".data-status-next");
  await expect(next).toContainText("서버 실행 상태를 확인한 뒤 다시 조회하세요.");
  await expect(dialog).toContainText("기업·공시 정보의 설정을 확인하지 못했습니다.");
  await expect(dialog).not.toContainText("기업·공시 정보만 제한됩니다.");
  await expect(dialog.getByRole("region",{name:"기능별 데이터 설정"}).getByText("확인되지 않음",{exact:true})).toHaveCount(3);
  health=true;
  await next.getByRole("button",{name:"설정 상태 다시 확인"}).click();
  await expect(next).toContainText("신규 수집에는 KRX 설정이 필요합니다.");
  await expect(dialog).toContainText("KRX 키가 없어도 저장된 확정 일봉이 있으면");
  await dialog.getByRole("button",{name:"시장 현황에서 기준일 확인"}).click();
  await expect(page.getByRole("region",{name:"시장 현황",exact:true})).toBeVisible();
  await trigger.click();
  await expect(dialog.getByRole("region",{name:"마지막 조회 시장 자료"})).toContainText("2026-12-04");
  await expect(dialog.getByRole("region",{name:"마지막 조회 시장 자료"})).toContainText("2026-12-03");
  await expect(dialog).toContainText("시장 기준일 불일치 · 동일 날짜의 자료로 간주하지 않습니다.");
  configured=true;
  await next.getByRole("button",{name:"설정 상태 다시 확인"}).click();
  await expect(next).toContainText("시장별 기준일이 일치하는지 시장 현황에서 확인하세요.");
  await expect(dialog.getByText("설정됨 · 연결 확인 전",{exact:true})).toHaveCount(2);
  await dialog.getByText("연결 오류 및 DB 복구 안내",{exact:true}).click();
  await expect(dialog.getByText("tools/data/restore_recovery.py --check",{exact:false})).toBeVisible();
  await expect(dialog).toContainText("운영 DB에 자동 덮어쓰거나 중단 표시를 임의로 삭제하지 않습니다.");
  await dialog.getByText("연결 오류 및 DB 복구 안내",{exact:true}).click();
  await page.keyboard.press("Escape");
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      await trigger.click();
      await expect(next).toBeVisible();
      expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth),theme+" "+width).toBeLessThanOrEqual(2);
      await page.screenshot({path:test.info().outputPath("ux-r06-status-"+theme+"-"+width+".png"),animations:"disabled"});
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  }
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});


test("UX-R06 saved data task separates running progress and unavailable status without restarting",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  const id="r06-status-task";
  let available=true,reads=0,current=25;
  await page.route("**/api/backtest/jobs/"+id,route=>{
    reads++;
    return available?fulfill(route,{job_id:id,status:"running",stage:"collecting",progress:{message:"검증용 시장 자료 준비",current,total:100,percent:current},updated_at:"2026-12-04T15:40:00+09:00"}):fulfill(route,{detail:"작업 상태 조회 실패"},503);
  });
  // This task test intentionally has no available market overview. Never return
  // the generic success stub as MarketDashboard or MacroReference data.
  await page.route("**/api/market/dashboard",route=>fulfill(route,{detail:"검증용 시장 조회 불가"},503));
  await page.route("**/api/market/history?**",route=>fulfill(route,{detail:"검증용 시장 이력 조회 불가"},503));
  await page.route("**/api/macro/reference-diagnostic**",route=>fulfill(route,{detail:"검증용 거시 자료 조회 불가"},503));
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  await expect(page.getByRole("region",{name:"시장 현황",exact:true})).toBeVisible();
  await page.evaluate(id=>{
    sessionStorage.setItem("stockscope-active-data-task",JSON.stringify({kind:"scanner",jobId:id,scope:"ALL",allowLargeSync:true,status:"running",stage:"collecting",message:"작업 조회 중",current:null,total:null,percent:null,updatedAt:null,startedAt:Date.now()}));
    window.dispatchEvent(new CustomEvent("stockscope:data-task"));
  },id);
  const trigger=page.locator(".data-status-trigger");
  await trigger.click();
  const dialog=page.getByRole("dialog",{name:"데이터 상태",exact:true});
  const task=dialog.getByRole("region",{name:"저장된 데이터 작업"});
  await expect(task).toContainText("시장 데이터 준비 중");
  await expect(task).toContainText("25 / 100");
  await expect(task.getByRole("button",{name:"진행 보기"})).toBeVisible();
  current=60;
  await expect(task).toContainText("60 / 100");
  available=false;
  await expect(task).toContainText("상태 확인 필요");
  await expect(task).toContainText("마지막 확인 수치 · 60 / 100");
  await expect(task).not.toContainText("25 / 100");
  await expect(task).toContainText("작업이 종료됐다고 판단하지 않습니다.");
  await expect(task.getByRole("button",{name:"진행 보기"})).toHaveCount(0);
  await page.setViewportSize({width:390,height:900});
  await task.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r06-task-unknown-390.png"),animations:"disabled"});
  await task.getByRole("button",{name:"상태 확인",exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"종목 찾기",exact:true})).toHaveAttribute("aria-current","page");
  await expect.poll(()=>reads).toBeGreaterThanOrEqual(4);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});


test("N01 compact policy limitation and actual disabled AI reason are distinct and read only",async({page})=>{
  const disabled={execution_mode:"BASELINE_WITH_JEV",feature_status:"DISABLED_VALIDATION_PENDING",available:false,reason:"FEATURE_NOT_ACTIVATED"};
  const {calls,violations,pageErrors}=await setup(page,{legacyPolicy:true,featureResponse:disabled,richList:true});
  const notice=page.locator(".scanner-policy-notice");
  await expect(notice).toHaveAttribute("data-policy-readiness","LEGACY_IDENTITY_LIMITED");
  await expect(notice.locator("summary")).toContainText("기본 전략 사용 중 · 검증 근거 제한");
  await expect(notice).not.toHaveAttribute("open","");
  await expect(notice.locator(".scanner-policy-notice-detail")).not.toBeVisible();
  const header=page.locator(".jev-mode-toggle");
  await expect(header).toBeDisabled();
  await expect(header).toContainText("미제공");
  const before=calls.length;
  await notice.locator("summary").click();
  await expect(notice.locator(".scanner-policy-notice-detail")).toBeVisible();
  await expect(notice).toContainText("LEGACY_LIMITED");
  await expect(notice).toContainText("LOCAL_VALIDATED");
  await notice.locator("summary").click();
  expect(calls.slice(before).filter(x=>x.method==="POST")).toEqual([]);
  await expect(page.locator(".scanner-selected-detail")).toContainText("가상 이전 후보");
  for(const theme of ["light","dark"]){
    if(await page.locator("html").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:theme==="light"?"라이트 모드로 전환":"다크 모드로 전환",exact:true}).click();
    for(const width of [1440,768,390]){
      await page.setViewportSize({width,height:900});
      await notice.scrollIntoViewIfNeeded();
      expect(await notice.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      expect((await notice.boundingBox()).height).toBeLessThan(75);
      await page.screenshot({path:test.info().outputPath("n01-policy-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await page.getByRole("tab",{name:"AI 검토"}).click();
  const compact=page.locator('[data-jev-primary-summary="true"]');
  await expect(compact.locator('[data-jev-primary-status]')).toHaveAttribute("data-jev-primary-status","FEATURE_PENDING");
  await expect(compact).toContainText("AI 검토 미제공 · 검증 대기");
  await expect(compact).toContainText("실제 종목 AI 검토의 검증 및 외부 전송 조건 확인 전입니다.");
  await expect(compact.getByRole("button",{name:"JEV 검토 실행 (사용 불가)"})).toBeDisabled();
  const fit=compact.locator('[data-jev-b-fit-check="true"]');
  const prior=calls.filter(x=>x.path==="/api/simulation/jev/review-feature").length;
  await fit.locator("summary").click();
  await expect(fit).toContainText("로컬에서 이미 판정됐습니다");
  expect(calls.filter(x=>x.path==="/api/simulation/jev/review-feature")).toHaveLength(prior+1);
  await compact.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("n01-ai-disabled-390.png"),animations:"disabled"});
  // Backend failure is not a confirmed disabled feature. A valid ACTIVE
  // capability with the saved OFF preference is not a model result either.
  await page.route("**/api/simulation/jev/review-feature",route=>fulfill(route,{detail:"상태 조회 실패"},503));
  await page.reload();
  await expect(header).toContainText("상태 확인 실패");
  await expect(header).toBeDisabled();
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await expect(compact.locator('[data-jev-primary-status]')).toHaveAttribute("data-jev-primary-status","FEATURE_ERROR");
  await expect(compact).toContainText("AI 기능 상태 확인 실패");
  await page.unroute("**/api/simulation/jev/review-feature");
  await page.route("**/api/simulation/jev/review-feature",route=>fulfill(route,{...disabled,feature_status:"ACTIVE",available:true,reason:"AVAILABLE"}));
  await page.reload();
  await expect(header).toContainText("설정 꺼짐");
  await expect(header).toBeEnabled();
  await page.getByRole("tab",{name:"AI 검토"}).click();
  await expect(compact.locator('[data-jev-primary-status]')).toHaveAttribute("data-jev-primary-status","OFF");
  await expect(compact.getByRole("button",{name:"JEV 검토 실행 (사용 불가)"})).toBeDisabled();
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});


test("recommendation performance evaluates the whole saved capture with KRW amounts",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  await page.route("**/api/tracking/items",route=>fulfill(route,[]));
  let requests=0;
  await page.route("**/api/simulation/prospective/capture-journal/*/paper-review?*",route=>{
    requests++;
    const url=new URL(route.request().url());
    expect(route.request().method()).toBe("GET");
    expect(url.pathname).toContain(historyCaptureId);
    expect(url.searchParams.get("purchase_budget_won")).toBe("1000000");
    expect(url.searchParams.get("holding_days")).toBe("5");
    expect(url.searchParams.get("round_trip_cost_pct")).toBe("0.3");
    const summary={candidate_count:2,entry_candidate_count:1,non_entry_count:1,
      closed_count:1,open_count:0,unexecuted_count:0,unverified_count:0,
      realized_net_pnl_won:95836,realized_net_return_pct:9.7,closed_principal_won:988000,
      open_mark_net_pnl_won:null,closed_win_rate_pct:100,wins:1,losses:0,flat:0,
      after_assumed_entry_count:0,unverified_release_count:0};
    return fulfill(route,{status:"READY",capture:{id:historyCaptureId,actual_data_date:previousDate},
      assumptions:{purchase_budget_won:1000000,max_holding_days:5,round_trip_cost_pct:0.3,as_of_upper_bound:"2026-10-30"},
      summary,by_strategy:[{...summary,strategy:"BREAKOUT"}],rows:[
        {sample_index:0,name:"가상 진입 종목",ticker:"145720",market:"KOSPI",strategy:"BREAKOUT",
          action:"ENTRY_CANDIDATE",status:"CLOSED",rank:1,shares:76,principal_won:988000,
          entry_price:13000,entry_date:"2026-10-21",exit_date:"2026-10-23",exit_price:14300,
          exit_reason:"TARGET_1",holding_days:3,net_pnl_won:95836,net_return_pct:9.7,
          stop_price:12000,target1_price:14300,target2_price:15000},
        {sample_index:1,name:"가상 관망 종목",ticker:"005930",market:"KOSPI",strategy:"BREAKOUT",
          action:"WAIT",status:"NOT_EXECUTED",rank:2,reason:"SCANNER_NOT_ENTRY_CANDIDATE"}
      ]});
  });
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  if(!await page.getByRole("navigation",{name:"성과 상세 도구"}).isVisible())await page.getByRole("button",{name:"상세 도구",exact:true}).click();
  await page.getByRole("button",{name:"추천 기록",exact:true}).click();
  const review=page.getByRole("region",{name:"추천 성과 검증",exact:true});
  await expect(review.getByRole("combobox",{name:"성과 검증 추천 기록"})).toHaveValue(historyCaptureId);
  await review.getByRole("button",{name:"5일",exact:true}).click();
  expect(requests).toBe(0);
  await review.getByRole("button",{name:"추천 성과 계산"}).click();
  const entry=review.getByRole("row").filter({hasText:"가상 진입 종목"});
  const watch=review.getByRole("row").filter({hasText:"가상 관망 종목"});
  await expect(entry).toContainText("76주");
  await expect(entry).toContainText("+95,836원");
  await expect(entry).toContainText("1차 목표 청산");
  await expect(watch).toContainText("관망");
  await expect(watch).toContainText("미진입");
  await expect(watch).not.toContainText("0원");
  await expect(review.locator(".paper-kpis")).toContainText("+95,836원");
  await review.getByRole("checkbox",{name:"진입 후보만"}).check();
  await expect(watch).toHaveCount(0);
  expect(requests).toBe(1);
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("saved portfolio shows daily equity and benchmark with read-only refresh",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let requests=0;
  await page.route("**/api/simulation/prospective/paper-portfolio?*",route=>{
    requests++;
    expect(route.request().method()).toBe("GET");
    expect(new URL(route.request().url()).searchParams.get("initial_capital_won")).toBe("10000000");
    return fulfill(route,{contract:"STOCKSCOPE_SAVED_PORTFOLIO_V1",status:"READY",read_only:true,
      assumptions:{initial_capital_won:10000000,position_limit:5,holding_days:20,round_trip_cost_pct:0.3,window_days:30,reference_date:"2026-10-30",cutoff:"2026-10-29",slot_budget_won:2000000},
      coverage:{capture_count:1,candidate_count:2,session_count:2},
      summary:{available_cash_won:8000000,unsettled_won:2100000,open_mark_won:0,final_equity_won:10100000,net_pnl_won:100000,net_return_pct:1,realized_net_pnl_won:100000,open_net_pnl_won:0,cost_won:6000,open_count:0,closed_count:2,wins:1,losses:1,flat:0,closed_win_rate_pct:50,profit_factor:2,average_win_won:200000,average_loss_won:-100000},
      daily_equity_curve_available:true,max_drawdown_pct:0,
      benchmarks:{KOSPI:{return_pct:0.5,excess_return_pp:0.5},KOSDAQ:{return_pct:-1,excess_return_pp:2}},
      equity_curve:[
        {date:"2026-10-28",equity_won:10000000,return_pct:0,drawdown_pct:0,available_cash_won:10000000,unsettled_won:0,open_mark_won:0,open_count:0,realized_net_pnl_won:0,kospi_return_pct:0,kosdaq_return_pct:0},
        {date:"2026-10-29",equity_won:10100000,return_pct:1,drawdown_pct:0,available_cash_won:8000000,unsettled_won:2100000,open_mark_won:0,open_count:0,realized_net_pnl_won:100000,kospi_return_pct:0.5,kosdaq_return_pct:-1}],
      states:{CLOSED:2},trades:[]});
  });
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  await page.getByRole("button",{name:"가상 계좌",exact:true}).click();
  const panel=page.getByRole("region",{name:"공유자본 가상 포트폴리오",exact:true});
  expect(requests).toBe(0);
  await panel.getByRole("button",{name:"가상 포트폴리오 계산",exact:true}).click();
  const daily=panel.getByRole("region",{name:"일별 가상 성과"});
  await expect(daily).toContainText("손익계수 (PF)");
  await expect(daily).toContainText("2.00");
  await expect(daily.getByRole("img",{name:"가상 포트폴리오와 KOSPI·KOSDAQ 누적 수익률"})).toBeVisible();
  await daily.getByRole("button",{name:"자산",exact:true}).click();
  await expect(daily.getByRole("img",{name:"일별 가상 자산"})).toBeVisible();
  await daily.getByRole("button",{name:"일별 자산 원장 보기"}).click();
  await expect(daily.getByRole("region",{name:"일별 자산 원장"})).toContainText("10,100,000원");
  expect(requests).toBe(1);
  // Reload the application; last successful snapshot must restore without another replay.
  await page.reload();
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  await page.getByRole("button",{name:"가상 계좌",exact:true}).click();
  const restored=page.getByRole("region",{name:"공유자본 가상 포트폴리오"});
  await expect(restored).toContainText("10,100,000원");
  await expect(restored).toContainText("이전 저장 결과 · 재평가 필요");
  expect(requests).toBe(1);
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


for(const serverArchive of [false,true])test("today investment overview opens saved holdings and recommendation performance without automatic replay "+(serverArchive?"with opt-in server archive":"local only"),async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let listReads=0,replays=0,archives=0;
  if(!serverArchive) {
    await page.getByLabel("시드머니 (원)").fill("250000");
    await page.getByLabel("분산 종목 수").selectOption("2");
    await page.evaluate(()=>localStorage.setItem("stockscope.outlook.median.v1",JSON.stringify([{
      code:"145720",market:"KOSPI",date:"2026-10-13",days:5,price:10000,estimate:11000,low:9500,high:11200,
      profit:{method:"trend",probability:.6,baseline:.5,fee:.5},
      saved:Date.parse("2026-10-13T17:00:00+09:00")
    }])));
    await page.route("**/api/stocks/145720/chart?*",route=>fulfill(route,{
      ticker:"145720",market:"KOSPI",source:"MARKET_STORE_CONFIRMED_EOD",to_date:previousDate,session_breaks:[],
      bars:[13,14,15,16,19,20].map((day,i)=>({date:"2026-10-"+day,open:10000,close:10000+i*200,volume:25}))
    }));
  }
  await page.route("**/api/simulation/prospective/paper-portfolio-history",route=>{
    archives++;
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON().expected_cutoff).toBe(previousDate.replace(/^(\d{4})(\d{2})(\d{2})$/,"$1-$2-$3"));
    return fulfill(route,{contract:"STOCKSCOPE_PAPER_HISTORY_WRITE_V1",production_change_allowed:false,source_db_writes:0,
      report:{contract:"STOCKSCOPE_SAVED_PORTFOLIO_V1",status:"INSUFFICIENT_EVIDENCE",read_only:true,reason:"CALENDAR_UNRESOLVED"},
      archive:{status:"NOT_SAVED",reason:"EVALUATION_INCOMPLETE"}});
  });
  await page.route("**/api/holdings/stocks?*",route=>{
    listReads++;
    expect(route.request().method()).toBe("GET");
    expect(new URL(route.request().url()).searchParams.get("saved_only")).toBe("true");
    return fulfill(route,[]);
  });
  await page.route("**/api/simulation/prospective/paper-portfolio?*",route=>{
    replays++;
    if(!serverArchive && replays===1){
      const query=new URL(route.request().url()).searchParams;
      expect(query.get("initial_capital_won")).toBe("250000");
      expect(query.get("position_limit")).toBe("2");
    }
    return fulfill(route,{contract:"STOCKSCOPE_SAVED_PORTFOLIO_V1",status:"INSUFFICIENT_EVIDENCE",read_only:true,reason:"CALENDAR_UNRESOLVED"});
  });
  // The isolated setup defaults unspecified GETs to a generic disabled object.
  // A real dashboard contract (or an HTTP error) is needed, not that object.
  const breadth={total:2,up:1,down:1,flat:0,up_ratio:.5,avg_abs_change_rate:1};
  await page.route("**/api/market/dashboard**",route=>fulfill(route,{
    real_trading:false,data_date:previousDate,requested_date:previousDate,fallback_used:false,
    data_freshness:{status:"CONFIRMED",message:"합성 확정 자료",requested_date:previousDate,data_date:previousDate,
      kospi_data_date:previousDate,kosdaq_data_date:previousDate,aggregate_available:true,retry_note:""},
    market:{regime:"중립",volatility_proxy:"보통",breadth},
    indices:{kospi:{close:3000,change_rate:1,date:previousDate},kosdaq:{close:900,change_rate:-1,date:previousDate}},
    history:{kospi:[],kosdaq:[]},strong_groups:[],top_turnover:[],summary:"합성 자료",sources:{}
  }));
  await page.route("**/api/market/history?**",route=>fulfill(route,{kospi:[],kosdaq:[]}));
  await page.route("**/api/macro/reference-diagnostic**",route=>fulfill(route,{reference_diagnostic:{horizons:[],source:{current_observation_date:null}}}));
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  const today=page.getByRole("region",{name:"오늘의 투자 현황"});
  await expect(today).toBeVisible();
  if(!serverArchive) {
    await expect(today).toContainText("탐색 투자금 250,000원");
    await today.getByText("주가 예측 성적표 · 전체 1건 중 1건 채점").click();
    await expect(today).toContainText("방향 적중 100.0%");
    await expect(today).toContainText("평균 절대 백분율 오차 0.0%");
    await expect(today.locator(".profit-check")).toContainText("평균 추정 60.0%");
    await expect(today.locator(".profit-check")).toContainText("수익 비율 100.0% (1/1)");
    await expect(today.locator(".profit-check")).toContainText("가상 평균 9.5%");
    await expect(today.locator(".profit-check")).toContainText("표본 부족");
    await today.getByText("채점 기준과 수익 확률 오차").click();
    await expect(today).toContainText("확률 오차 0.160 · 기본 빈도 0.250");
  }
  await expect(today).toContainText("실제 보유 0종목");
  expect(listReads).toBeGreaterThan(0);
  expect(replays).toBe(0);
  await today.getByText("가상 계좌 계산·저장",{exact:true}).click();
  await today.getByRole("button",{name:"저장 시세로 성과 재계산",exact:true}).click();
  await expect(today).toContainText("확정 거래일 자료 부족");
  expect(replays).toBe(1);
  const archiveOption=today.getByRole("checkbox",{name:"자동 평가 성공 결과 서버에도 저장"});
  await expect(archiveOption).not.toBeChecked();
  if(serverArchive)await archiveOption.check();
  expect(archives).toBe(0);
  await today.getByRole("checkbox",{name:"새 확정 거래일에 자동 평가"}).check();
  await expect.poll(()=>replays+archives).toBe(2);
  await expect(today).toContainText("확정 거래일 자료 부족");
  if(serverArchive)await expect(today).toContainText("서버 이력 저장 보류");
  expect(replays).toBe(serverArchive?1:2);
  expect(archives).toBe(serverArchive?1:0);
  await page.reload();
  await today.locator("summary").filter({hasText:"가상 계좌 계산·저장"}).click();
  await expect(today.getByRole("checkbox",{name:"새 확정 거래일에 자동 평가"})).toBeChecked();
  if(serverArchive)await expect(archiveOption).toBeChecked();
  else await expect(archiveOption).not.toBeChecked();
  await expect(today).toContainText("실제 보유 0종목");
  expect(replays).toBe(serverArchive?1:2);
  expect(archives).toBe(serverArchive?1:0);
  await today.getByRole("checkbox",{name:"새 확정 거래일에 자동 평가"}).uncheck();
  if(serverArchive)await archiveOption.uncheck();
  await today.getByText("추천 성과",{exact:true}).click();
  await today.getByRole("button",{name:"손실 분석",exact:true}).click();
  await expect(page.getByRole("button",{name:"성과·검증",exact:true})).toHaveAttribute("aria-current","page");
  await expect(page.getByRole("button",{name:"손실 분석",exact:true})).toHaveAttribute("aria-pressed","true");
  await page.reload();
  await expect(page.getByRole("button",{name:"손실 분석",exact:true})).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  await today.getByText("추천 성과",{exact:true}).click();
  await today.getByRole("button",{name:"전략 비교",exact:true}).click();
  await expect(page.getByRole("button",{name:"전략 비교",exact:true})).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  await today.getByRole("button",{name:"가상 계좌 →",exact:true}).click();
  await expect(page.getByRole("region",{name:"공유자본 가상 포트폴리오"})).toBeVisible();
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  await today.getByText("추천 성과",{exact:true}).click();
  await today.getByRole("button",{name:"추천별 성과",exact:true}).click();
  await expect(page.getByRole("button",{name:"추천별 성과",exact:true})).toHaveAttribute("aria-pressed","true");
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  expect(violations).toEqual([]);
  expect(pageErrors).toEqual([]);
});


test("loss review shows observed losses and research-only cooldown counterexamples",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let requests=0;
  await page.route("**/api/simulation/prospective/paper-loss-review?*",route=>{
    requests++;
    expect(route.request().method()).toBe("GET");
    return fulfill(route,{contract:"STOCKSCOPE_SAVED_LOSS_REVIEW_V1",status:"READY",read_only:true,
      production_change_allowed:false,assumptions:{purchase_budget_won:1000000,holding_days:20,round_trip_cost_pct:.3,window_days:30,reference_date:"2026-10-30",cutoff:"2026-10-29"},
      coverage:{capture_count:2,candidate_count:3,closed_eligible_count:3,loss_count:1,excluded_count:0},
      losses:[{capture_id:"a",sample_index:0,market:"KOSPI",ticker:"145720",name:"가상 손실 사례",strategy:"BREAKOUT",
        signal_date:"2026-10-21",entry_date:"2026-10-22",exit_date:"2026-10-23",entry_price:10000,exit_price:9000,
        stop_price:9500,net_pnl_won:-103000,net_return_pct:-10.3,exit_reason:"STOP_GAP",classification:"GAP_STOP",
        snapshot_hash:"fixturehash",policy_id:"TARGET1_FULL_EXIT",signal_close:10000,
        diagnosis:{recommendation_verdict:"NOT_ESTABLISHED",entry_gap_pct:0,market_close_return_pct:-2,stock_close_return_pct:-8,relative_close_return_pp:-6,signal_date:"2026-10-21",exit_date:"2026-10-23"}}],
      regime_review:{groups:[{market:"KOSPI",strategy:"BREAKOUT",regime:"TREND_DOWN",days:2,closed:3,wins:2,mean_won:-333,net_won:-1000}],
        skipped:[{date:previousDate,ticker:"145720",regime:"TREND_DOWN",strategy:"BREAKOUT",causes:["GAP_STOP"],net_won:6000}],
        pending:0,baseline_won:-1000,filtered_won:-7000,avoided_won:0,missed_won:6000,delta_won:-6000},
      strategies:[{strategy:"BREAKOUT",closed_count:3,loss_count:1,loss_won:103000,net_pnl_won:-1000,types:{GAP_STOP:1}}],
      comparisons:[{cooldown_sessions:5,status:"DESCRIPTIVE_ONLY",blocked_count:2,avoided_loss_won:30000,missed_gain_won:40000,net_difference_won:-10000,baseline_closed_pnl_won:-1000,restricted_closed_pnl_won:-11000,unknown_blocked_count:0,blocked:[]} ]});
  });
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  await page.getByRole("button",{name:"손실 분석",exact:true}).click();
  const panel=page.getByRole("region",{name:"추천 실패 분석"});
  expect(requests).toBe(0);
  await panel.getByRole("button",{name:"저장 추천 실패 분석",exact:true}).click();
  await expect(panel).toContainText("손실액이 가장 큰 유형 · 갭 손절 -103,000원 (100.0%)");
  const market=panel.locator(".market-review");
  await market.locator("summary").first().click();
  await expect(market).toContainText("하락 · 돌파 매매");
  await expect(market).toContainText("-6,000원");
  await market.getByRole("button",{name:"상승"}).click();
  await expect(market).toContainText("청산 결과가 없어요");
  await market.locator("summary").first().click();
  const lossRow=panel.getByRole("row").filter({hasText:"가상 손실 사례"});
  await expect(lossRow).toContainText("갭 손절");
  await expect(lossRow).toContainText("돌파 매매");
  await lossRow.getByText("손실 원인 근거 보기",{exact:true}).click();
  await expect(lossRow).toContainText("추천 타당성: 추가 검토 필요");
  await expect(lossRow).toContainText("-6.00%p");
  let date="2026-10-21";
  await page.route("**/api/simulation/prospective/captures/a/observation-journal",route=>
    fulfill(route,{status:"READY",capture:{id:"a",actual_data_date:date,sample_count:2},
      candidates:[{market:"KOSPI",ticker:"145720",name:"일치한 후보",sample_index:0,windows:{}},
        {market:"KOSPI",ticker:"000001",name:"다른 후보",sample_index:1,windows:{}}]}));
  const open=panel.getByRole("button",{name:"당시 추천 보기"});
  await open.click();
  const source=panel.getByRole("region",{name:"손실 종목의 당시 추천"});
  await expect(source).toBeFocused();
  await expect(source).toContainText("일치한 후보");
  await expect(source).not.toContainText("다른 후보");
  await source.getByRole("button",{name:"기록 닫기",exact:true}).click();
  await expect(open).toBeFocused();
  date="2026-10-20";
  await open.click();
  await expect(source.getByRole("alert")).toContainText("날짜 또는 종목이 다릅니다");
  await expect(source).not.toContainText("일치한 후보");
  await panel.getByText("같은 종목을 다시 추천하지 않았다면? (연구용)",{exact:true}).click();
  await expect(panel).toContainText("40,000원");
  await expect(panel).toContainText("실제 추천 정책 변경 없음");
  expect(requests).toBe(1);
  expect(calls.filter(x=>x.method==="POST"&&x.path==="/api/backtest/scanner/jobs")).toHaveLength(0);
  expect(violations).toEqual([]);expect(pageErrors).toEqual([]);
});


test("strategy improvement compares same-capital saved signals without activating a policy",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page);
  let requests=0;
  const arm={net_pnl_won:-10000,net_return_pct:-.1,max_drawdown_pct:2,closed_win_rate_pct:50,
    profit_factor:.9,average_win_won:10000,average_loss_won:-20000,average_closed_net_pnl_won:-5000,
    closed_count:2,open_count:0,entered_count:2,entry_signal_day_count:2,observed_signal_day_count:2,no_entry_signal_day_count:0};
  await page.route("**/api/simulation/prospective/paper-strategy-comparison?*",route=>{
    requests++;
    expect(route.request().method()).toBe("GET");
    const key=new URL(route.request().url()).searchParams.get("excluded_strategy")||"";
    return fulfill(route,{contract:"STOCKSCOPE_SAVED_STRATEGY_COMPARISON_V1",read_only:true,production_change_allowed:false,
      performance_conclusion_allowed:false,status:key?"READY":"SELECT_STRATEGY",
      assumptions:{initial_capital_won:10000000,position_limit:5,holding_days:20,round_trip_cost_pct:.3,window_days:30,reference_date:"2026-10-30",cutoff:"2026-10-29"},
      coverage:{capture_count:2,candidate_count:2,session_count:2},
      comparison:{status:key?"READY":"SELECT_STRATEGY",strategy_options:["BREAKOUT","TREND"],excluded_strategy:key,baseline:arm,
        candidate:key?{...arm,net_pnl_won:20000,net_return_pct:.2,max_drawdown_pct:1}:null,
        delta:key?{net_pnl_won:30000,net_return_pp:.3,max_drawdown_pp:-1}:null,
        excluded_signal_count:1,changed_trades:[],paired_daily:[],production_change_allowed:false,
        independent_validation_completed:false,decision:"RESEARCH_ONLY_NOT_VALIDATED"}});
  });
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  if(!await page.getByRole("navigation",{name:"성과 상세 도구"}).isVisible())await page.getByRole("button",{name:"상세 도구",exact:true}).click();
  await page.getByRole("button",{name:"전략 비교",exact:true}).click();
  const panel=page.getByRole("region",{name:"저장 추천 기반 전략 개선"});
  expect(requests).toBe(0);
  await panel.getByRole("button",{name:"기준 전략 확인",exact:true}).click();
  await panel.getByRole("combobox",{name:"제외 전략"}).selectOption("BREAKOUT");
  await panel.getByRole("button",{name:"동일 자본 비교",exact:true}).click();
  await expect(panel).toContainText("+30,000원");
  await expect(panel).toContainText("독립 검증 미완료");
  expect(requests).toBe(2);
  expect(calls.filter(x=>x.method==="POST"&&x.path.includes("strategy-governance"))).toHaveLength(0);
  expect(violations).toEqual([]);expect(pageErrors).toEqual([]);
});


test("paper history explicitly archives and restores a prior calculation without replay",async({page})=>{
  const {violations,pageErrors}=await setup(page);
  let writes=0,reads=0,details=0;
  const id="a".repeat(64);
  const report={contract:"STOCKSCOPE_SAVED_PORTFOLIO_V1",status:"READY",read_only:true,
    assumptions:{initial_capital_won:10000000,position_limit:5,window_days:30,holding_days:20,round_trip_cost_pct:.3,reference_date:"2026-10-30",cutoff:"2026-10-29",slot_budget_won:2000000},
    coverage:{capture_count:1,candidate_count:0,session_count:2},summary:{available_cash_won:10000000,unsettled_won:0,open_mark_won:0,final_equity_won:10000000,net_pnl_won:0,net_return_pct:0,realized_net_pnl_won:0,open_net_pnl_won:0,cost_won:0,open_count:0,closed_count:0,wins:0,losses:0},trades:[]};
  const inputs={initial_capital_won:10000000,position_limit:5,window_days:30,holding_days:20,round_trip_cost_pct:.3};
  const item={id,sequence:1,created_at:"2026-10-30T01:00:00+00:00",cutoff:"2026-10-29",reference_date:"2026-10-30",initial_capital_won:10000000,window_days:30,net_pnl_won:0,net_return_pct:0};
  await page.route("**/api/simulation/prospective/paper-portfolio-history**",route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==="POST"){writes++;expect(req.postDataJSON()).toEqual(inputs);return fulfill(route,{contract:"STOCKSCOPE_PAPER_HISTORY_WRITE_V1",report,archive:{status:"SAVED",id},production_change_allowed:false,source_db_writes:0});}
    if(url.pathname.endsWith("/"+id)){details++;return fulfill(route,{contract:"STOCKSCOPE_PAPER_HISTORY_V1",status:"READY",item:{...item,inputs,report},read_only:true});}
    reads++;return fulfill(route,{contract:"STOCKSCOPE_PAPER_HISTORY_V1",status:"READY",items:writes?[item]:[],next_before:null,read_only:true});
  });
  await page.goto("/simulation");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  await page.getByRole("button",{name:"가상 계좌",exact:true}).click();
  const panel=page.getByRole("region",{name:"공유자본 가상 포트폴리오"});
  expect(writes).toBe(0);expect(reads).toBe(0);
  await panel.getByRole("button",{name:"계산 후 서버 이력 저장",exact:true}).click();
  await expect(panel).toContainText("서버 이력 저장 완료");
  await panel.getByRole("button",{name:"서버 성과 이력 조회",exact:true}).click();
  const history=panel.getByRole("region",{name:"서버 성과 이력"});
  await expect(history).toContainText("2026-10-29");
  await history.getByRole("button",{name:"이전 결과 열기",exact:true}).click();
  await expect(panel).toContainText("이전 저장 결과 · 재평가 필요");
  expect(writes).toBe(1);expect(reads).toBe(1);expect(details).toBe(1);
  expect(violations).toEqual([]);expect(pageErrors).toEqual([]);
});

test("선택한 회차만 읽고 이전 페이지와 늦은 응답을 구별한다", async({page})=>{
  const {calls, violations}=await setup(page);
  const record=(id,day)=>({id,actual_data_date:day,status:"COMPLETE",market_scope:"ALL",returned_candidate_count:0});
  const first=record("first","2026-10-20"), second=record("second","2026-10-19"), older=record("older","2026-10-18");
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  let reads=0;
  await page.route("**/api/simulation/prospective/capture-journal?**",route=>{
    reads++;
    const next=new URL(route.request().url()).searchParams.get("offset")==="20";
    return fulfill(route,{status:"READY",captures:next?[older]:[first,second],next_offset:next?null:20});
  });
  await page.route("**/api/simulation/prospective/captures/*/observation-journal",async route=>{
    const id=new URL(route.request().url()).pathname.split("/").at(-2);
    if(id==="second")await held;
    const capture=[first,second,older].find(r=>r.id===id);
    return fulfill(route,{status:"READY",capture:{...capture,sample_count:0},candidates:[]});
  });
  await page.goto("/simulation?view=single");
  const selected=page.getByLabel("성과 검증 추천 기록"),meta=page.locator(".paper-history .scanner-capture-journal-meta").first();
  await expect(meta).toContainText("2026-10-20");
  await expect(page.getByLabel("저장된 추천 기록 선택")).toHaveCount(0);
  await selected.selectOption("second");
  await expect(meta).toHaveCount(0);
  await page.getByRole("button",{name:"이전 기록 더 보기",exact:true}).click();
  await selected.selectOption("older");
  await expect(meta).toContainText("2026-10-18");
  const released=page.waitForResponse(r=>r.url().includes("/second/observation-journal"));
  release();
  await released;
  await expect(meta).toContainText("2026-10-18");
  await page.screenshot({path:test.info().outputPath("flow-records.png")});
  await expect(selected).toHaveValue("older");
  const before=reads;
  await page.getByRole("button",{name:"손실 분석",exact:true}).click();
  await page.getByRole("button",{name:"가상 계좌",exact:true}).click();
  await page.goBack();
  await expect(page.getByRole("button",{name:"손실 분석",exact:true})).toHaveAttribute("aria-pressed","true");
  expect(reads).toBe(before);
  expect(calls.filter(x=>x.method!=="GET"||x.path.includes("paper-review"))).toEqual([]);
  expect(violations).toEqual([]);
});

test("후보에서 직접 추적으로 연결하고 명시적 시작 전에는 저장하지 않는다",async({page})=>{
  const {calls,violations}=await setup(page,{richList:true,legacyPolicy:true});
  const saved=[];
  await page.route("**/api/tracking/items",route=>fulfill(route,saved));
  await page.route("**/api/tracking/items/from-scanner",route=>{
    const item={...route.request().postDataJSON(),source:"SCANNER",status:"ACTIVE",id:"tracked",performance:null};
    saved.push(item);
    return fulfill(route,{item,created:true},201);
  });
  await page.setViewportSize({width:1280,height:720});
  await expect(page.locator(".scanner-ux-row-select").first()).toBeInViewport({ratio:1});
  await expect(page.locator(".scanner-selected-head .flow-primary")).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath("flow-scanner.png")});
  const detail=page.locator(".scanner-selected-detail");
  await detail.getByRole("button",{name:"직접 추적하기"}).click();
  const target=page.getByRole("region",{name:"선택한 후보 추적"});
  await expect(target).toContainText("145720");
  const start=target.getByRole("button",{name:"추적 시작"});
  await expect(start).toBeEnabled();
  expect(saved).toEqual([]);
  await start.click();
  await expect(target.getByRole("button",{name:"추적 중"})).toBeDisabled();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ticker:"145720",market:"KOSPI",recommendation_date:previousDate});
  await page.getByRole("button",{name:"후보 목록으로 돌아가기"}).click();
  await expect(detail).toContainText("145720");
  expect(calls.filter(x=>x.method!=="GET")).toEqual([]);
  expect(violations).toEqual([]);
});

test("seed budget filters original and extended rows and preserves sample order",async({page})=>{
  const {calls,pageErrors,violations}=await setup(page,{seed:true});
  const input=page.getByLabel("시드머니 (원)");
  await input.pressSequentially("20000");
  await page.getByLabel("분산 종목 수").selectOption("2");
  await expect(input).toHaveValue("20,000");
  const incomplete=page.getByRole("group",{name:"분석 당시 후보 구분"}).getByRole("button",{name:/분석 미완료/});
  await expect(page.locator(".scanner-compare-row")).toHaveCount(0);
  await dailyDiagnostics(page,null);
  await expect(incomplete).toBeVisible();
  await incomplete.click();
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  await expect(page.locator(".scanner-compare-rank")).toHaveText("2");
  await expect(page.locator(".scanner-selected-head")).toContainText("가상 소액 후보");
  await expect(page.locator(".seed-plan:not(.seed-portfolio .seed-plan)")).toContainText("최대 2주 · 9,000원");
  await expect(page.locator(".seed-plan:not(.seed-portfolio .seed-plan)")).toContainText("잔액 973원");
  await page.locator(".seed-extra:not(.seed-portfolio) summary").click();
  await expect(page.locator(".seed-stock")).toContainText("1차 분석 종목");
  await page.reload();
  await expect(input).toHaveValue("20,000");
  await expect(page.getByLabel("분산 종목 수")).toHaveValue("2");
  await input.fill("100");
  await expect(page.locator(".scanner-no-candidate")).toBeVisible();
  await expect(page.locator(".seed-extra:not(.seed-portfolio)")).toHaveCount(0);
  await input.fill("-1");
  await expect(page.locator(".scanner-run-button")).toBeDisabled();
  await page.getByRole("button",{name:"해제",exact:true}).click();
  await expect(page.locator(".scanner-selected-head")).toContainText("가상 이전 후보");
  await input.fill("123456");
  await page.locator(".scanner-run-button").click();
  await expect.poll(()=>calls.find(c=>c.path==="/api/backtest/scanner/jobs")?.body.force_refresh).toBe(false);
  expect(calls.find(c=>c.path==="/api/backtest/scanner/jobs").body.expand_review).toBe(true);
  expect(JSON.stringify(calls)).not.toContain("123456");
  expect([...pageErrors,...violations]).toEqual([]);
});

test("price forecast uses local EOD on demand and handles short coverage",async({page})=>{
  const {pageErrors,violations}=await setup(page);
  let requests=0;
  await page.route("**/api/stocks/145720/chart?*",route=>{
    requests++;
    const bars=Array.from({length:101},(_,i)=>({
      date:new Date(Date.parse(previousDate)-(100-i)*86400000).toISOString().slice(0,10),close:String(11000+10*i),
    }));
    return fulfill(route,{ticker:"145720",market:"KOSPI",source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate});
  });
  expect(requests).toBe(0);
  await page.getByRole("tab",{name:"주가 예측"}).click();
  const view=page.getByRole("region",{name:"주가 예측"});
  await expect(view).toContainText("예상 종가");
  await view.getByRole("button",{name:"10거래일",exact:true}).click();
  await expect(view).toContainText("과거 10개 구간");
  await page.route("**/api/stocks/145720/outlook-models?*",route=>fulfill(route,{
    status:"READY",market:"KOSPI",code:"145720",as_of:previousDate,price:12000,days:10,
    trials:3,models:[{model:"similar",estimate:12200,error:2.5}]
  }));
  await view.getByText("예측 방법별 오차 비교").click();
  await expect(view).toContainText("유사 구간");
  await expect(view).toContainText("오차 2.5%");
  await view.getByText("계산 근거와 과거 오차",{exact:true}).click();
  await expect(view).toContainText("2회 평균 절대 백분율 오차");
  await view.getByRole("button",{name:"20거래일",exact:true}).click();
  await expect(view).toContainText("161개 중 101개");
  await expect(view).toContainText("최소 421개");
  let plans=0;
  await page.route("**/api/backtest/scanner/evidence/data-plan",route=>{
    plans++;
    expect(route.request().postDataJSON().code).toBe("145720");
    return fulfill(route,{status:"REVIEW_BUDGET"});
  });
  await view.getByRole("button",{name:"3년 일봉 준비 및 재분석"}).click();
  await expect(page.getByText(/3년 과거 데이터 요청량이/)).toBeVisible();
  expect(plans).toBe(1);
  await expect(view).not.toContainText("예상 종가");
  expect(requests).toBe(1);
  expect([...pageErrors,...violations]).toEqual([]);
});

// Both holding windows have enough profitable and losing observations.
// 20-day coverage is deliberately short and must not block shorter windows.
async function positiveSeedHistory(page,onRead=()=>{}) {
  const bars=Array.from({length:321},(_,i)=>({
    date:new Date(Date.parse(previousDate)-(320-i)*86400000).toISOString().slice(0,10),
    close:"12000",volume:"10000",open:i%30===1?"12100":"11600",
  }));
  await page.route("**/api/stocks/145720/chart?*",route=>{onRead();return fulfill(route,{
    ticker:"145720",market:"KOSPI",range:"3y",source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate
  });});
}

test("seed allocation respects reserve and costs at exact entry boundary",async({page})=>{
  const {pageErrors,violations}=await setup(page,{allocation:true});
  await positiveSeedHistory(page);
  const seed=page.getByLabel("시드머니 (원)");
  await seed.fill("12035");
  await expect(page.locator(".scanner-no-candidate")).toBeVisible();
  await seed.fill("15045");
  await page.locator(".seed-options summary").click();
  await page.getByLabel("현금으로 유지").selectOption("20");
  const portfolio=page.locator(".seed-portfolio");
  await expect(portfolio).toContainText("가상 배분 1 / 1종목 · 투자 12,000원 · 현금 3,009원");
  await portfolio.locator("summary").click();
  await expect(portfolio).toContainText("모두 1차 목표 도달 +1,964원");
  await expect(portfolio).toContainText("모두 손절 기준 도달 -1,036원");
  await expect(portfolio).toContainText("+2,964원");
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("region",{name:"종목별 가상 배분"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("icons and optional explanations keep risk visible without changing a scan",async({page})=>{
  const {calls,pageErrors,violations}=await setup(page,{richList:true});
  const group=page.getByRole("group",{name:"설명 표시"});
  const compact=group.getByRole("button",{name:"핵심만"});
  const full=group.getByRole("button",{name:"자세히"});
  const reasons=page.getByText("합성 상세 근거 3",{exact:true});
  const risk=page.getByText(/합성 중요 위험 경고/).first();
  const nav=page.getByRole("navigation",{name:"주요 기능"});
  const tabs=page.getByRole("tablist",{name:"종목 상세 메뉴"});
  for(const bar of [nav,tabs])await expect(bar.locator("svg[aria-hidden=true]")).toHaveCount(5);
  await expect(compact).toHaveAttribute("aria-pressed","true");
  await expect(risk).toBeVisible();
  await expect(reasons).toBeHidden();
  await page.getByText("판단 근거와 미충족 조건",{exact:true}).click();
  await expect(reasons).toBeVisible();
  await page.getByText("판단 근거와 미충족 조건",{exact:true}).click();
  await full.click();
  await expect(reasons).toBeVisible();
  await expect(page.getByLabel("검토 기간")).toBeVisible();
  await page.reload();
  await expect(full).toHaveAttribute("aria-pressed","true");
  await expect(reasons).toBeVisible();
  await compact.click();
  await expect(reasons).toBeHidden();
  await expect(risk).toBeVisible();
  for(const width of [1440,1200,768,390,320]){
    await page.setViewportSize({width,height:860});
    for(const bar of [nav,tabs,group]){
      expect(await bar.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(1);
      expect(await bar.locator("button").evaluateAll(nodes=>nodes.every(n=>n.scrollWidth<=n.clientWidth+1))).toBe(true);
    }
  }
  expect(calls.filter(c=>c.method==="POST")).toEqual([]);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("quick budget, entry filter and name or code search preserve source order and cost allowance",async({page},info)=>{
  const {calls,pageErrors,violations}=await setup(page,{allocation:true,seed:true});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect(page.getByLabel("시드머니 (원)")).toHaveValue("100,000");
  const filters=page.getByRole("group",{name:"분석 당시 후보 구분"});
  await expect(filters).toContainText("매수 검토 1");
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:865});
    for (const area of [filters,page.getByRole("group",{name:"시드머니 빠른 선택"})])
      expect(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath("quick-"+width+".png"),animations:"disabled"});
  }
  await filters.getByRole("button",{name:/매수 검토/}).click();
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toBeVisible();
  const query=page.getByRole("searchbox",{name:"후보 내 검색"});
  await query.fill("012345");
  await expect(page.getByText("일치하는 후보가 없어요.")).toBeVisible();
  await expect(page.locator(".scanner-selected-detail")).toHaveCount(0);
  await dailyDiagnostics(page,"분석 미완료");
  await expect(page.locator(".scanner-compare-rank")).toHaveText("2");
  await query.fill("소 액");
  await expect(page.locator(".scanner-selected-head")).toContainText("가상 소액 후보");
  await page.getByRole("button",{name:"초기화",exact:true}).click();
  await expect(query).toHaveValue("");
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"성과·검증"}).click();
  await page.getByRole("button",{name:"추천별 성과",exact:true}).click();
  await expect(page.getByLabel("종목당 한도 (비용 포함)")).toHaveValue("100000");
  await expect(page.getByText("매수원금 최대 99,700원",{exact:true})).toBeVisible();
  await page.getByLabel("왕복 비용 (%)",{exact:true}).fill("0");
  await expect(page.getByText("매수원금 최대 100,000원",{exact:true})).toBeVisible();
  expect(calls.filter(c=>c.method==="POST")).toEqual([]);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("Jev setup connects separately from a paid opinion, and never activates automatic review",async({page},info)=>{
  const {pageErrors,violations}=await setup(page);
  const choice="**/api/simulation/jev/stock-choice/";
  let enabled=false,model=null,note=null,paid=0,verified=0;
  const stock={capture_id:"old-cap",sample_index:0,market:"KOSPI",ticker:"145720",snapshot_hash:"saved",horizon_intent:"SHORT"};
  await page.route(choice+"setup",route=>{
    if(route.request().method()==="POST"){
      expect(route.request().postDataJSON()).toEqual({enabled:true,confirm_local_setup:true});
      enabled=true;
    }
    return fulfill(route,{enabled,managed:false,key_configured:true,paid_model_calls:0,model,
      activity:{requests:paid,successes:paid,last_request:null,last_success:null,last_status:null},
      storage:enabled?"READY":"CHOICE_MIGRATION_REQUIRED"});
  });
  await page.route(choice+"models/verify",route=>{
    verified++;
    model="jev-1.16.0";
    return fulfill(route,{model,status:"VERIFIED",paid_model_calls:0,expires_in_seconds:3600,model_count:1});
  });
  await page.route(choice+"authored?**",route=>fulfill(route,{available:true,note,note_version:note?1:null,
    status:note?"STORED":"NOT_REGISTERED",candidate:stock}));
  await page.route(choice+"authored",route=>{
    note=route.request().postDataJSON().note;
    return fulfill(route,{status:"STORED",note_version:1});
  });
  await page.route(choice+"preview?**",route=>fulfill(route,{
    status:note?"PREVIEW_READY":"NOT_READY",candidate:stock,model_requested:model,
    reason_code:"B4_NOTE_NOT_REGISTERED",latest_review:paid?{...stock,canonical_capture_id:"old-cap",status:"VALID",
      priority_choice:"CHECK_RISK_CONTEXT",model_returned:model,cost_unknown:false,cost_usd:.00001}:null,
    preview:note?{state:{strategy_intent:"test",review_notes:note,horizon_intent:"SHORT",internal_risk_rule_description:"test"},
      request_body_sha256:"fixture",cost_policy:{estimated_cost_ceiling_usd:.000504},model}:null,approval_token:note?"local":null,
  }));
  await page.route(choice+"reviews",route=>{
    expect(route.request().postDataJSON().explicit_approval).toBe(true);
    paid++;
    return fulfill(route,{status:"VALID"});
  });
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("button",{name:"Jev AI 연결 설정"}).click();
  const dialog=page.getByRole("dialog",{name:"Jev AI 연결"});
  await expect(dialog).toContainText("설정됨");
  expect(verified+paid).toBe(0);
  await dialog.getByRole("button",{name:"저장소 준비 및 모델 확인"}).click();
  await expect(dialog).toContainText("jev-1.16.0");
  await expect(dialog).toContainText("요청 기록 0건");
  await page.screenshot({path:info.outputPath("connected.png")});
  await dialog.getByRole("button",{name:"닫기"}).click();
  await page.getByRole("tab",{name:"AI 검토"}).click();
  const form=page.locator("[data-jev-b4-authored]");
  await expect(form).toBeVisible();
  await form.getByRole("textbox").fill("내가 세운 가설이 틀렸을 때 어떤 근거부터 다시 점검할지 검토하고 싶습니다.");
  for (const box of await form.getByRole("checkbox").all()) await box.check();
  await form.getByRole("button",{name:"로컬 의견 저장"}).click();
  const approval=page.locator("[data-jev-choice-approval]");
  await expect(approval).toContainText("0.000504");
  await expect(approval.getByRole("button")).toBeDisabled();
  expect(verified).toBe(1);expect(paid).toBe(0);
  await approval.getByRole("checkbox").check();
  await approval.getByRole("button").click();
  await expect(page.locator("[data-jev-choice-stored]")).toContainText("위험 조건을 먼저 재확인");
  await expect(approval).toHaveCount(0);
  expect(paid).toBe(1);expect([...pageErrors,...violations]).toEqual([]);
});

test("seed screening reads each chart once and opens the same horizon",async({page},info)=>{
  const {pageErrors,violations}=await setup(page,{seed:true,allocation:true});
  const requests=[];
  await page.route("**/api/stocks/*/chart?*",route=>{
    const url=new URL(route.request().url());
    const code=url.pathname.split("/")[3];
    requests.push([code,url.searchParams.get("range")]);
    const first=code==="145720";
    const length=first?501:90, price=first?12000:4500;
    const bars=Array.from({length},(_,i)=>({
      date:new Date(Date.parse(previousDate)-(length-i-1)*86400000).toISOString().slice(0,10),
      open:String(price-length+i+1),close:String(price-length+i+1),volume:"1000",
    }));
    return fulfill(route,{ticker:code,market:first?"KOSPI":"KOSDAQ",range:"3y",
      source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate});
  });
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const comparison=page.locator(".profit-compare");
  await expect(comparison.locator("summary")).toBeVisible();
  await expect.poll(()=>requests.length).toBe(2);
  await comparison.locator("summary").click();
  const cards=comparison.locator("button.profit-row");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("가상 이전 후보");
  await expect(cards.nth(0)).toContainText("%");
  await expect(cards.nth(1)).toContainText("자료 부족");
  await comparison.getByRole("button",{name:"10거래일"}).click();
  await expect(cards.nth(0)).toContainText("-0.22%");
  await expect(cards.nth(0)).toContainText("매수 제외");
  await expect(comparison).toContainText("기대수익률");
  expect(requests).toHaveLength(2);
  expect(requests.every(([,range])=>range==="3y")).toBe(true);
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});
    await comparison.scrollIntoViewIfNeeded();
    await comparison.screenshot({path:info.outputPath("profit"+width+".png"),animations:"disabled"});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await cards.nth(0).click();
  await expect(page.getByRole("tab",{name:"주가 예측"})).toHaveAttribute("aria-selected","true");
  const view=page.getByRole("region",{name:"주가 예측"});
  await expect(view.getByRole("button",{name:"10거래일"})).toHaveAttribute("aria-pressed","true");
  await expect(view.locator(".profit-grid")).toContainText("수익 0 / 48회");
  await expect(view.locator(".profit-warn")).toBeVisible();
  await expect(view.getByText(/확률 계산과 검증/)).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await view.screenshot({path:info.outputPath("details390.png"),animations:"disabled"});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("loss limits size only the simulated positions including fees",async({page})=>{
  const {pageErrors,violations}=await setup(page,{allocation:true});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const plan=page.locator(".seed-portfolio");
  await plan.locator("summary").click();
  await expect(plan).toContainText("8주");
  const select=plan.getByRole("group",{name:"종목당 손실 한도"});
  await select.getByRole("button",{name:"2%"}).click();
  await expect(plan).toContainText("종목당 손실 한도 · 2,000원");
  await expect(plan).toContainText("투자 12,000원 · 현금 87,964원");
  await expect(plan).toContainText("모두 손절 기준 도달 -1,036원");
  await expect(page.locator(".seed-quantity").first()).toContainText("배분 1주");
  await expect(page.locator(".scanner-selected-detail .seed-plan")).toContainText("가상 배분 1주");
  await select.getByRole("button",{name:"1%"}).click();
  await expect(plan).toContainText("가상 배분 0 / 1종목");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(0);
  await dailyDiagnostics(page,"매수 제외");
  await expect(page.locator(".scanner-compare-judgement").first()).toContainText("매수 제외 · 손실 한도 초과");
  await page.getByRole("button",{name:"초기화",exact:true}).click();
  await select.getByRole("button",{name:"기본"}).click();
  await expect(plan).toContainText("8주");
  await expect(page.getByRole("button",{name:/가상 이전 후보 선택/})).toBeVisible();
  expect([...pageErrors,...violations]).toEqual([]);
});

test("Jev expiration preserves key and only refreshes the model when clicked", async({page})=>{
  const {pageErrors,violations}=await setup(page);
  let calls=0;
  const base="**/api/simulation/jev/stock-choice/";
  await page.route(base+"setup",route=>fulfill(route,{
    key_configured:true,enabled:true,managed:false,storage:"READY",paid_model_calls:0,
    model:calls?"jev-1.16.0":null,model_expires_at:new Date(Date.now()+(calls?3600000:-60000)).toISOString()
  }));
  await page.route(base+"models/verify",route=>{
    calls++;
    return fulfill(route,{model:"jev-1.16.0",status:"VERIFIED",paid_model_calls:0,expires_in_seconds:3600});
  });
  await page.reload();
  const button=page.getByRole("button",{name:"Jev AI 연결 설정"});
  await expect(button).toContainText("재확인");
  await button.click();
  const dialog=page.getByRole("dialog",{name:"Jev AI 연결"});
  await expect(dialog).toContainText("확인 만료");
  expect(calls).toBe(0);
  await dialog.getByRole("button",{name:"모델 다시 확인"}).click();
  await expect(dialog).toContainText("한국 시간");
  expect(calls).toBe(1);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("high win frequency still warns when modeled losses outweigh gains",async({page},info)=>{
  const {pageErrors,violations}=await setup(page,{allocation:true});
  const bars=Array.from({length:521},(_,i)=>({
    date:new Date(Date.parse(previousDate)-(520-i)*86400000).toISOString().slice(0,10),
    close:"12000",volume:"10000",open:i%25===1?"13300":"11750",
  }));
  await page.route("**/api/stocks/145720/chart?*",route=>fulfill(route,{
    ticker:"145720",market:"KOSPI",range:"3y",source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate
  }));
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await page.locator(".seed-portfolio summary").click();
  await page.getByRole("group",{name:"종목당 손실 한도"}).getByRole("button",{name:"2%"}).click();
  await page.locator(".profit-compare summary").click();
  const pick=page.locator("button.profit-row");
  await expect(pick).toContainText("79%");
  await expect(pick).toContainText("-0.62%");
  await expect(pick).toContainText("매수 제외");
  await dailyDiagnostics(page,"매수 제외");
  await expect(page.locator(".scanner-selected-detail .seed-plan")).toContainText("매수 제외 · 5일 기대수익 부족");
  await expect(page.locator(".profit-reason")).toContainText("5일 기대수익 부족");
  await expect(page.locator(".seed-portfolio")).toContainText("가상 배분 0 / 1종목 · 투자 0원 · 현금 100,000원");
  await page.setViewportSize({width:390,height:844});
  await page.locator(".profit-compare").screenshot({path:info.outputPath("risk.png")});
  await pick.click();
  const view=page.getByRole("region",{name:"주가 예측"});
  await expect(view.locator(".profit-grid")).toContainText("수익 80 / 100회");
  await expect(view.locator(".profit-warn")).toContainText("기대수익률이 0% 이하");
  await expect(view.locator(".profit-grid")).toContainText("-0.62%");
  expect([...pageErrors,...violations]).toEqual([]);
});

test("Budget screen holds cash on failed reads, recovers, excludes manually and offers missing 20-day data",async({page},info)=>{
  const {calls,violations,pageErrors}=await setup(page,{allocation:true});
  await positiveSeedHistory(page);
  await page.route("**/api/stocks/145720/chart?*",route=>fulfill(route,{detail:"조회 실패"},503),{times:2});
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const shortlist=page.getByRole("region",{name:"배분 검토"});
  await expect(shortlist).toContainText("자료 확인 불가 1개");
  const panel=page.locator(".profit-compare");
  await panel.locator("summary").click();
  await expect(panel).toContainText("조회 실패");
  await panel.getByRole("button",{name:"저장 시세 다시 확인"}).click();
  await expect(shortlist).toContainText("가상 이전 후보 · 8주");
  const exclude=panel.getByRole("button",{name:"가상 이전 후보 배분 제외"});
  await exclude.click();
  await expect(shortlist).toContainText("현금 유지");
  await expect(panel).toContainText("직접 제외");
  await exclude.click();
  await expect(shortlist).toContainText("매수 검토 1종목");
  await panel.getByRole("button",{name:"20거래일",exact:true}).click();
  await expect(panel).toContainText("421개");
  await expect(shortlist).toContainText("가상 이전 후보 · 8주");
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:844});
    await shortlist.scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath("budget-review-"+width+".png")});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await panel.getByRole("button",{name:"가상 이전 후보 공시 확인"}).click();
  await expect(panel.getByRole("button",{name:"공시 새로 조회"})).toBeVisible();
  expect(calls.filter(c=>c.path.startsWith("/api/dart/")||c.method==="POST")).toEqual([]);
  await panel.getByRole("button",{name:/일봉 준비 화면/}).click();
  await expect(page.getByRole("button",{name:"3년 일봉 준비 및 재분석"})).toBeVisible();
  expect([...pageErrors.filter(e=>!e.startsWith("console: ")),...violations]).toEqual([]);
});

test("Extra verified rows can fill an empty allocation without changing the original candidate",async({page})=>{
  const {calls,violations,pageErrors}=await setup(page,{allocation:true,expandedPool:true});
  await positiveSeedHistory(page);
  await page.route("**/api/stocks/233333/chart?*",route=>fulfill(route,{bars:[]}));
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect(page.locator(".expanded-summary")).toContainText("추가 정밀 검증 110개 · 이번 비교 추가 1개");
  await expect(page.locator(".profit-pick")).toContainText("추가 · 추가 통과 종목 · 8주");
  await expect(page.locator(".scanner-selected-head")).toContainText("추가 통과 종목");
  const panel=page.locator(".profit-compare");
  await panel.locator("summary").first().click();
  await expect(panel).toContainText("전략 근거 약함");
  await page.getByLabel("후보 내 검색").fill("추가 통과");
  await expect(panel).toContainText("추가 통과 종목");
  await expect(panel).not.toContainText("가상 이전 후보");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  await expect(page.locator(".scanner-selected-head")).toContainText("추가 통과 종목");
  await expect(page.locator(".scanner-no-candidate")).toHaveCount(0);
  await panel.getByRole("button",{name:"추가 통과 종목 배분 제외"}).click();
  await expect(page.locator(".profit-picks")).toContainText("현금 유지");
  await page.setViewportSize({width:320,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(calls.filter(c=>c.method==="POST")).toEqual([]);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("Budget list separates six base and three extended rows by completed evidence with shared detail selection",async({page})=>{
  const {calls,pageErrors,violations}=await setup(page,{allocation:true,expandedPool:"nine"});
  await page.route("**/api/stocks/*/chart?*",route=>fulfill(route,{bars:[]}));
  await positiveSeedHistory(page);
  await page.getByLabel("시드머니 (원)").fill("56700");
  await page.getByLabel("분산 종목 수").selectOption("2");
  const list=page.locator(".scanner-compare-panel");
  const detail=page.locator(".scanner-selected-detail");
  const head=detail.locator(".scanner-selected-head");
  await expect(page.locator(".profit-pick")).toContainText("추가 통과 종목 · 2주");
  await expect(list.locator(".scanner-compare-row")).toHaveCount(1);
  await dailyDiagnostics(page,"전체");
  await expect(list.locator(".scanner-compare-row")).toHaveCount(9);
  await expect(list.locator(".scanner-compare-row").first()).toContainText("추가 통과 종목");
  await expect(list.locator(".scanner-compare-row").first()).toContainText("배분 2주");
  await expect(list.locator(".scanner-compare-rank").first()).toHaveText("+");
  await expect(list.locator(".scanner-s30-group-heading")).toContainText("6/18");
  await dailyDiagnostics(page,"분석 미완료");
  await expect(list.locator(".scanner-compare-row")).toHaveCount(2);
  await list.getByRole("button",{name:/추가 관찰 B 선택/}).click();
  await expect(head).toContainText("추가 관찰 B");
  await page.locator(".profit-pick").click();
  await expect(head).toContainText("추가 통과 종목");
  await expect(head).toContainText("추가 후보");
  await expect(detail.getByRole("tab",{name:"주가 예측"})).toHaveAttribute("aria-selected","true");
  await expect(detail.getByRole("tab",{name:"AI 검토"})).toHaveCount(0);
  await expect(detail.locator(".scanner-r03-recheck")).toHaveCount(0);
  await detail.getByRole("tab",{name:"과거 검증"}).click();
  await expect(detail.locator(".scanner-evidence-compact")).toContainText("20회");
  await page.locator(".profit-compare > summary").click();
  await page.locator(".profit-row").filter({hasText:"추가 관찰 A"}).click();
  await expect(head).toContainText("추가 관찰 A");
  await page.locator(".seed-portfolio > summary").click();
  await page.locator(".seed-portfolio").getByRole("button",{name:"추가 통과 종목"}).click();
  await expect(head).toContainText("추가 통과 종목");
  await expect(detail.getByRole("tab",{name:"요약"})).toHaveAttribute("aria-selected","true");
  await expect(detail).toContainText("가상 배분 2주");
  await dailyDiagnostics(page,"전체");
  await list.getByRole("button",{name:/가상 이전 후보 선택/}).click();
  await expect(head).toContainText("표시 1번");
  await expect(detail.getByRole("tab",{name:"AI 검토"})).toHaveCount(1);
  expect(calls.filter(c=>c.method==="POST")).toEqual([]);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("Portfolio sync separates the broker record and confirms only the manual correction",async({page},info)=>{
  const {pageErrors}=await setup(page);
  let mode="complete";
  const {writes}=await mockHoldingDetail(page,()=>mode);
  const corrections=[];
  await page.route("**/api/holdings/kis/sync",route=>{mode="overlap";return fulfill(route,{holding_count:1});});
  await page.route("**/api/holdings/manual/*/correction",route=>{
    corrections.push([new URL(route.request().url()).pathname,route.request().postDataJSON()]);
    if(corrections.length===1) return fulfill(route,{detail:"동시 변경"},409);
    mode="brokerOnly";
    return fulfill(route,{created:true});
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const card=page.locator(".portfolio-snapshot");
  await expect(card).toContainText("11,000원");
  await expect(card).toContainText("5,000원");
  await page.screenshot({path:info.outputPath("overview.png")});
  await page.getByRole("button",{name:"잔고 동기화",exact:true}).click();
  const accounts=page.locator(".portfolio-accounts");
  await expect(accounts).toContainText("겹칠 수 있어요");
  await expect(card).toContainText("5주");
  await expect(card).not.toContainText("15주");
  await expect(accounts.getByRole("button",{name:"수동 기록 제거"})).toHaveCount(0);
  await page.screenshot({path:info.outputPath("sync.png")});
  await accounts.getByRole("button",{name:"수동 기록 확인"}).click();
  await expect(card).toContainText("10주");
  await expect(card).toContainText("적용 계획 · v1");
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900});
    await page.screenshot({path:info.outputPath("hold-"+width+".png")});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await accounts.getByRole("button",{name:"수동 기록 제거"}).click();
  const dialog=page.getByRole("dialog",{name:"보유 기록 제거"});
  await expect(dialog).toContainText("합성 수동 계좌");
  await dialog.getByRole("button",{name:"취소"}).click();
  expect(corrections).toEqual([]);
  await accounts.getByRole("button",{name:"수동 기록 제거"}).click();
  await dialog.getByRole("button",{name:"선택 기록만 제거"}).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(corrections).toHaveLength(1);
  expect(corrections[0][0]).toBe("/api/holdings/manual/r05-position/correction");
  expect(corrections[0][1]).toMatchObject({quantity:"0",removal_snapshot:{quantity:"10",average_price:"12000",active_plan_id:"r05-plan"}});
  await dialog.getByRole("button",{name:"선택 기록만 제거"}).click();
  await expect(dialog).toHaveCount(0);
  await expect(accounts).not.toContainText("겹칠 수 있어요");
  await expect(accounts.locator(".portfolio-pick button")).toHaveCount(1);
  await expect(accounts).toContainText("증권사 연동");
  await expect(card).toContainText("5주");
  await expect(card).not.toContainText("11,000원");
  expect(corrections[1][0]).toBe(corrections[0][0]);
  expect(writes).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Portfolio live repricing matches the quote and does not apply or overwrite a saved plan",async({page})=>{
  await setup(page);
  const {writes,stock}=await mockHoldingDetail(page,()=>"complete");
  let price="13600", stale=false;
  let received_at=new Date().toISOString();
  const identification={stock_id:stock.stock_id,ticker:stock.ticker,market:stock.market};
  const live=()=>({...identification,available:true,state:stale?"STALE":"FRESH",quote:{price,received_at}});
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",quote_polling_allowed:true,checked_at:received_at}));
  await page.route("**/api/quotes/stocks/000001?*",r=>{
    received_at=new Date().toISOString();
    return fulfill(r,{...identification,resource_key:stock.market+":"+stock.ticker,mode:"SNAPSHOT",provider:"KIS",venue:"INTEGRATED",environment:"real",delivery:{source:"UPSTREAM",cache_age_ms:0},current_price:price,received_at});
  });
  await page.route("**/api/holdings/stocks/*/performance/live",r=>fulfill(r,{...live(),
    performance:{...identification,valuation:{available:true,price},aggregate:{available:true},positions:[
      {...stock.positions[0],unrealized_pnl:"16000",unrealized_return_pct:"13.33"}]}}));
  await page.route("**/api/holdings/stocks/*/management/live-proximity",r=>fulfill(r,{...live(),positions:[
    {position_id:"r05-position",active_plan_id:"r05-plan",plan_version:1,distances:{
      stop:{amount:String(11000-Number(price))},target1:{amount:String(13500-Number(price))},target2:{amount:String(15000-Number(price))}}}]}));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const card=page.locator(".portfolio-snapshot");
  await expect(card).toContainText("1차 목표 도달");
  await expect(card).toContainText("+16,000원");
  price="11050";
  await page.getByRole("button",{name:"시세 재평가"}).click();
  await expect(card.locator(".holding-next")).toContainText("손절까지 50원 (0.45%)");
  await expect(card.locator(".holding-next")).toContainText("가격 알림 확인");
  await expect(card.locator(".holding-next")).toContainText("물타기 보류");
  await expect(page.locator(".holdings-decision-cell").first()).toContainText("손절가 근접");
  stale=true; price="13610";
  await page.getByRole("button",{name:"시세 재평가"}).click();
  await expect(card).toContainText("확정 종가");
  await expect(card).not.toContainText("1차 목표 도달");
  await expect(card).toContainText("+5,000원");
  expect(writes).toEqual([]);
});

test("Portfolio add dialogs separate watch and held records and confirm watch removal",async({page})=>{
  await setup(page);
  const {stock,writes}=await mockHoldingDetail(page,()=>"complete");
  const changes=[];
  await page.route("**/api/stocks/search?*",r=>fulfill(r,{rows:[{market:"KOSPI",code:"000002",name:"가상 둘째"}]}));
  for(const path of ["held","watch","stocks/"+stock.stock_id+"/watch"]){
    await page.route("**/api/holdings/"+path,r=>{
      changes.push([path,r.request().postDataJSON()]);
      return fulfill(r,{stock,created:true});
    });
  }
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  await expect(page.locator(".portfolio-snapshot")).toBeVisible();
  const dialog=page.getByRole("dialog",{name:"종목 추가"});
  for(const type of ["관심","보유"]){
    await page.locator(".portfolio-add").getByRole("button",{name:type+" 추가"}).click();
    await dialog.getByLabel("추가할 종목 검색").fill("둘째");
    await dialog.getByRole("button",{name:/가상 둘째/}).click();
    await expect(dialog.getByRole("button",{name:type,exact:true})).toHaveAttribute("aria-pressed","true");
    if(type==="보유"){
      await expect(dialog.getByLabel("신규 보유 수량",{exact:true})).toHaveValue("");
      await dialog.getByLabel("신규 보유 수량",{exact:true}).fill("3");
      await dialog.getByLabel("신규 평균단가",{exact:true}).fill("7100");
      await dialog.getByRole("button",{name:"기존 보유 등록"}).click();
    }else{
      await expect(dialog.getByLabel("신규 평균단가",{exact:true})).toHaveCount(0);
      await dialog.getByRole("button",{name:"관심 추가"}).click();
    }
    await expect(dialog).toHaveCount(0);
  }
  await page.locator(".holdings-actions").getByRole("button",{name:"관심 해제"}).click();
  expect(changes).toHaveLength(2);
  await page.getByRole("dialog",{name:"목록에서 제거"}).getByRole("button",{name:"제거",exact:true}).click();
  await expect.poll(()=>changes.length).toBe(3);
  expect(changes).toMatchObject([["watch",{ticker:"000002"}],["held",{ticker:"000002",quantity:"3",average_price:"7100"}],
    ["stocks/"+stock.stock_id+"/watch",{enabled:false}]]);
  expect(writes).toEqual([]);
});

test("Action overview reprices both holdings, gates stale quotes and opens closed sales",async({page},info)=>{
  const {pageErrors}=await setup(page);
  const {stock,writes}=await mockHoldingDetail(page,()=>"complete");
  let price=11100, stale=false, secondCalls=0;
  const stock2={...stock,stock_id:"r05-second",ticker:"000002",name:"모의 두번째",
    positions:[{...stock.positions[0],position_id:"r05-position2",quantity:"2",average_price:"10000",cost_basis:"20000"}]};
  const stocks=[stock,stock2], moments={};
  const status={status:"AVAILABLE"};
  function valuation(item,n,live){
    const pos=item.positions[0], value=n*Number(pos.quantity);
    const aggregate={available:true,position_count:1,potential_overlap:false,cost_basis:pos.cost_basis,
      market_value:String(value),unrealized_pnl:String(value-Number(pos.cost_basis))};
    return {...item,valuation:{available:true,market_date:live?null:"2026-12-02",price:String(n)},
      positions:[{...pos,...aggregate}],aggregate};
  }
  await page.route("**/api/holdings/stocks",r=>fulfill(r,stocks));
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.stock_id));
    const pos=s.positions[0], performance=valuation(s,12500,false);
    const active_plan={position_id:pos.position_id,status:"ACTIVE",plan_id:pos.position_id+"-plan",version:1,
      stop_price:"11000",target1_price:"13500",target2_price:"15000"};
    const management={position_id:pos.position_id,active_plan,proposal:{state:"UNAVAILABLE"},management_state:"WITHIN_PLAN"};
    return fulfill(r,{stock:s,context_identity:{stock_id:s.stock_id,market_confirmed_date:"2026-12-02",
        positions:[{position_id:pos.position_id,active_plan_id:active_plan.plan_id,active_plan_version:1}]},
      source_status:{ledger:{status:"VALID"},performance:status,management:status,decision:status,recovery:status,watch:status},
      current_state:{analysis_current_use_allowed:false,review_conditions:[]},
      data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},
      performance,management:{...s,valuation:performance.valuation,positions:[management]},
      positions:[{position:pos,management,decision:null,watch:null,recovery:null,review_conditions:[]}]});
  });
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",quote_polling_allowed:true,checked_at:new Date().toISOString()}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.ticker));
    if(s===stock2)secondCalls++;
    const value=s===stock?price:12000;
    const received_at=new Date().toISOString();
    moments[s.ticker]={provider:"KIS",venue:"INTEGRATED",price:String(value),received_at,age_ms:0,freshness_seconds:15};
    return fulfill(r,{...s,resource_key:s.market+":"+s.ticker,environment:"real",mode:"SNAPSHOT",
      provider:"KIS",venue:"INTEGRATED",current_price:String(value),received_at});
  });
  await page.route("**/api/holdings/stocks/*/performance/live",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.stock_id));
    const quote=moments[s.ticker];
    return fulfill(r,{...s,available:true,state:stale&&s===stock2?"STALE":"FRESH",quote,
      performance:valuation(s,Number(quote.price),true)});
  });
  await page.route("**/api/holdings/exit-reviews?*",r=>fulfill(r,{items:[{
    id:"review-1",name:"이전 보유",kind:"RECONCILED",at:"2026-11-12T15:00:00+09:00",quantity:"2",average:"5000",
    remaining:"0",pnl:null,price:null,plan:{stop_price:"4600",plan_version:1}
  }],more:false}));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  await expect(page.locator(".portfolio-snapshot")).toBeVisible();
  await expect.poll(()=>secondCalls).toBeGreaterThan(0);
  const view=page.getByRole("region",{name:"보유종목 통합 대응"});
  const total=view.locator(".holdings-summary");
  await expect(view).toContainText("손절가 근접");
  await expect(total).toContainText("-5,000원");
  await expect(view).toContainText("물타기 보류");
  price=10900;
  await view.getByRole("button",{name:"시세 갱신"}).click();
  await expect(view).toContainText("손절가 도달");
  await expect(total).toContainText("-7,000원");
  await expect(page.locator(".portfolio-snapshot .holding-next")).toContainText("손절가 도달");
  await expect(page.locator(".holdings-detail-pane .quote-strip-main")).toContainText("10,900원");
  await view.screenshot({path:info.outputPath("actions.png")});
  price=13700;
  await expect(view).toContainText("1차 목표 도달",{timeout:11000});
  await page.setViewportSize({width:390,height:844});
  await expect(view.getByRole("button",{name:"시세 갱신"})).toBeVisible();
  expect(await view.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  stale=true;
  await view.getByRole("button",{name:"시세 갱신"}).click();
  await expect(view).toContainText("오래된 시세");
  await expect(total).not.toContainText("원금140,000원");
  await view.getByRole("button",{name:"저장 종가"}).click();
  await expect(total).toContainText("+10,000원");
  await page.getByRole("button",{name:"매도 복기"}).click();
  const review=page.getByRole("dialog",{name:"매도 복기"});
  await review.getByText(/이전 보유/).click();
  await expect(review).toContainText("손익 미확인");
  await review.getByLabel("실제 매도 평균가").fill("4500");
  await review.getByRole("button",{name:"이 브라우저에 저장"}).click();
  await expect(review).toContainText("-1,000원");
  await expect(review).toContainText("총 200원");
  expect(writes).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Gainers history only fetches filings on demand and changes as-of date",async({page})=>{
  await setup(page);
  await page.route("**/api/market/dashboard**",r=>fulfill(r,{detail:"offline"},503));
  await page.route("**/api/macro/reference-diagnostic**",r=>fulfill(r,{reference_diagnostic:{horizons:[],source:{current_observation_date:null}}}));
  await page.route("**/api/market/history?**",r=>fulfill(r,{kospi:[],kosdaq:[]}));
  let reports=0, filings=0;
  let studies=0;
  await page.route("**/api/market/screen-study?*",r=>{
    studies++;
    const params=new URL(r.request().url()).searchParams;
    return fulfill(r,params.get("market")==="KOSPI"?{status:"READY",delta:-0.3,samples:2,better:0,worse:1,metrics:{},
      first:"20261001",last:"20261020",blocks:[],loss:{},versions:1}:{status:"INSUFFICIENT"});
  });
  await page.route("**/api/market/gainers?*",route=>{
    reports++;
    const day=new URL(route.request().url()).searchParams.get("as_of")||"2026-10-22";
    return fulfill(route,{status:"READY",date:day,previous:"2026-10-21",reviews:[{
      market:"KOSPI",available:true,picks:2,breadth:{up:244,n:909},measured:{up:0,n:2},intraday:{up:1,n:2,mean:0.1},
      days:1,base:{up:0,n:2,mean:-1},strong:{up:0,n:1,mean:-2},benchmark:26.84,missed:8,known:7,strong_missed:4
    }],rows:[{
      market:"KOSPI",code:"000007",name:"가상 상승 종목",rate:12.4,intraday:6,excess:11.3,
      price:8500,volume_ratio:2.3,candidate:day==="2026-10-22"
    }]});
  });
  await page.route("**/api/dart/stocks/000007/disclosures?*",route=>{
    filings++;
    const params=new URL(route.request().url()).searchParams;
    expect(params.get("begin_date")).toBe("2026-10-21");
    expect(params.get("end_date")).toBe("2026-10-22");
    return fulfill(route,{stock_code:"000007",rows:[{report_name:"합성 공시",receipt_no:"00000001",receipt_date:"20261022"}]});
  });
  await page.getByRole("button",{name:"오늘",exact:true}).click();
  const card=page.locator(".gainer-panel");
  await expect(card).toBeVisible();
  expect(reports).toBe(0);
  await card.locator(":scope > summary").click();
  await expect(card).toContainText("후보 포함");
  await expect(card).toContainText("시장 대비 -26.84%p");
  await card.locator(".review-card summary").click();
  await expect(card).toContainText("직전 지수보다 강한 후보만 0/1");
  await card.locator(".gainer-item summary").click();
  await expect(card).toContainText("2.30배");
  expect(filings).toBe(0);
  await card.getByRole("button",{name:"관련 공시 조회"}).click();
  await expect(card.getByRole("link",{name:"합성 공시"})).toBeVisible();
  await card.getByRole("button",{name:"이전 저장일"}).click();
  await expect(card).toContainText("목록 밖");
  await expect(card).not.toContainText("합성 공시");
  expect(filings).toBe(1);
  expect(studies).toBe(0);
  await card.getByText(/추천 필터 검증/).click();
  await expect(card).toContainText("기존 대비 -0.30%p");
  await card.getByLabel("검증 시장").selectOption("KOSDAQ");
  await expect(card).toContainText("이후 확정 시세가 부족합니다");
  await expect(card).not.toContainText("기존 대비 -0.30%p");
});

test("Live search uses after-market prices and keeps stale, mismatched and unaffordable rows out",async({page})=>{
  const {calls,pageErrors}=await setup(page,{seed:true,allocation:true});
  let stale=false;
  let received="";
  let frameCalls=0;
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"UNKNOWN"}},
    rows:[{code:"145720",price:11500,strategy:"breakout",received,positive:[],missing:[],risk:["20일 고점을 넘었다가 다시 밀림"],rsi:54.2}]}));
  await page.route("**/api/market/minutes/145720",r=>{
    frameCalls++;
    return fulfill(r,{status:"READY",as_of:"2026-12-28T16:23:00+09:00",
      bars:[{size:5,status:"CLOSED",end:"16:20",change:1.2,elapsed:3},{size:60,status:"PENDING",elapsed:43}]});
  });
  const seen=[];
  await page.route("**/api/market/current-themes",r=>fulfill(r,{fetched_on:"2026-12-28",members:{"145720":["가상 테마"],"012345":["가상 테마"],"233333":["가상 테마"]}}));
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"AFTER_MARKET",quote_polling_allowed:true,market_active:true}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const url=new URL(r.request().url());
    const ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    seen.push(ticker);
    const stamp=new Date(Date.now()-(stale?60000:0)).toISOString();
    if(ticker==="145720") received=stamp;
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",change_rate:ticker==="145720"?"-1.1":"2.4",accumulated_volume:"250",current_price:ticker==="145720"?"11500":ticker==="233333"?"3210":"9000",
      received_at:stamp,delivery:{cache_age_ms:0}});
  });
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("애프터마켓 · KIS 통합 3/3개 확인");
  await page.setViewportSize({width:390,height:844});
  expect(await live.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  await page.setViewportSize({width:1280,height:800});
  await expect(live).toContainText("현재 매수 검토 가능 후보 없음");
  await liveDiagnostics(live);
  await expect(live).toContainText("11,500원");
  await expect(live).toContainText("20일 고점을 넘었다가 다시 밀림");
  await live.locator(".live-open").filter({hasText:"11,500원"}).click();
  await live.locator("dialog summary").first().click();
  await expect(live).toContainText("RSI(14) 54.2");
  expect(frameCalls).toBe(0);
  await live.getByRole("button",{name:"분봉 확인"}).click();
  await expect(live).toContainText("16:20 마감 1.2%");
  await expect(live).toContainText("첫 봉 대기");
  await live.getByRole("button",{name:/닫기/}).click();
  await expect(live).toContainText("가상 테마 +2.40% · 2/3 상승");
  await expect(live).toContainText("전일 대비 0/1 상승");
  await live.getByRole("button",{name:/가상 테마/}).click();
  await expect(live.locator("article")).toHaveCount(1);
  await live.getByRole("button",{name:/가상 테마/}).click();
  await expect(live).toContainText("가격 조건 충족 1개");
  await expect(live).not.toContainText("12,000원");
  expect([...seen].sort()).toEqual(["012345","145720","233333"]);
  await live.locator(".live-open").filter({hasText:"11,500원"}).click();
  await expect(live.locator(".live-open").filter({hasText:"3,210원"})).toHaveCount(0);
  await live.getByRole("button",{name:"Jev 검토"}).first().click();
  await expect(live).toContainText("시세 전송 없음");
  await live.getByRole("button",{name:/닫기/}).click();
  expect(calls.some(c=>c.path.includes("/stock-choice/preview"))).toBe(true);
  expect(calls.some(c=>c.method==="POST"&&c.path.includes("/jev/"))).toBe(false);
  await page.getByLabel("시드머니 (원)").fill("10000");
  await expect(live.locator(".live-open").filter({hasText:"11,500원"})).toHaveCount(0);
  await expect(live.locator("details.live-note").filter({has:page.locator("summary",{hasText:"예산 초과"})})).toContainText("11,500원");
  await page.getByLabel("시드머니 (원)").fill("");
  stale=true;
  await live.getByRole("button",{name:"최신 시세로 찾기"}).click();
  // Failed refresh cannot invalidate a still-fresh last verified quote.
  await expect(live).toContainText("시세 미확인 · KIS 연결 확인",{timeout:20000});
  await expect(live.locator(".live-open")).toHaveCount(0);
  await expect(live.getByLabel("판단 제외 상세").locator("summary")).toContainText("판단 제외 3개");
  await expect(live.getByRole("button",{name:"검토 0",exact:true})).toBeVisible();
  await live.getByRole("button",{name:"확정 일봉"}).click();
  await expect(page.locator(".scanner-selected-detail")).toContainText("12,000원");
  expect(pageErrors).toEqual([]);
});

test("Closed holdings keep the last snapshot across a session check and require a matching confirmed close",async({page},info)=>{
  await page.clock.install({time:new Date("2026-12-28T23:50:36+09:00")});
  const {pageErrors}=await setup(page);
  const {stock,writes}=await mockHoldingDetail(page,()=>"complete");
  const pos={...stock.positions[0],quantity:"1",average_price:"20700",cost_basis:"20700"};
  const s={...stock,positions:[pos]};
  let confirmed=false,fail=false,quote;
  const plan={position_id:pos.position_id,plan_id:"plan",version:1,status:"ACTIVE",applied_at:"2026-12-23T12:00:00+09:00",
    confirmation_policy:"EOD_CONFIRMED",stop_price:"20183",target1_price:"21601",target2_price:"22184"};
  function valuation(price,day){
    const aggregate={available:true,position_count:1,potential_overlap:false,cost_basis:pos.cost_basis,
      market_value:String(price),unrealized_pnl:String(price-20700)};
    return {...s,valuation:{available:true,market_date:day,price:String(price)},positions:[{...pos,...aggregate}],aggregate};
  }
  await page.route("**/api/holdings/stocks",r=>fulfill(r,[s]));
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>{
    const status={status:"AVAILABLE"}, day=confirmed?"2026-12-28":"2026-12-24";
    const performance=valuation(confirmed?20100:20750,day);
    const management={position_id:pos.position_id,account_id:pos.account_id,active_plan:plan,
      proposal:{state:"UNAVAILABLE"},management_state:confirmed?"STOP_BREACHED":"WITHIN_PLAN"};
    return fulfill(r,{stock:s,context_identity:{stock_id:s.stock_id,market_confirmed_date:day,
      positions:[{position_id:pos.position_id,active_plan_id:"plan",active_plan_version:1}]},
      source_status:{ledger:{status:"VALID"},performance:status,management:status,decision:status,recovery:status,watch:status},
      current_state:{analysis_current_use_allowed:true,review_conditions:[]},
      data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},
      performance,management:{...s,valuation:performance.valuation,positions:[management]},
      positions:[{position:pos,management,decision:null,watch:null,recovery:null,review_conditions:[]}]});
  });
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    if(fail)return fulfill(r,{detail:"failed"},503);
    const received_at=await page.evaluate(()=>new Date().toISOString());
    quote={provider:"KIS",venue:"INTEGRATED",price:"20100",received_at,age_ms:0,freshness_seconds:15};
    return fulfill(r,{...s,...quote,resource_key:s.market+":"+s.ticker,environment:"real",mode:"SNAPSHOT",
      current_price:"20100",delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/holdings/stocks/*/performance/live",r=>fulfill(r,{...s,available:true,
    state:"FRESH",quote,performance:valuation(20100,null)}));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const view=page.getByRole("region",{name:"보유종목 통합 대응"});
  await expect(view).toContainText("매도 준비");
  await expect(view).toContainText("손절가보다 83원 낮음");
  await expect(view).toContainText("손절가 20,183원");
  await expect(view).toContainText("-600원");
  await expect(view).not.toContainText("종가가 손절가 이하");
  await page.clock.fastForward(61000);
  await expect(view).toContainText("20,100원");
  await expect(view).not.toContainText("20,750원");
  await page.setViewportSize({width:390,height:844});
  expect(await view.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  await view.screenshot({path:info.outputPath("mobile-holding.png")});
  await view.getByRole("button",{name:/관리 계획 보기/}).click();
  await expect(page.getByRole("button",{name:"관리 계획",exact:true})).toHaveAttribute("aria-pressed","true");
  confirmed=true;
  await view.getByRole("button",{name:"시세 갱신"}).click();
  await expect(view).toContainText("매도 검토 · 종가가 손절가 이하");
  await expect(view).toContainText("변동 없음");
  fail=true;
  await view.getByRole("button",{name:"시세 갱신"}).click();
  await expect(view).toContainText("시세 확인 필요");
  await expect(view).toContainText("20,100원");
  await expect(view).not.toContainText("종가가 손절가 이하");
  expect(writes).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Closed latest scan uses the broker price, not saved close, and preserves filters after detail",async({page},info)=>{
  const {pageErrors,calls}=await setup(page,{seed:true,allocation:true});
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  let quotes=0;
  await page.route("**/api/quotes/stocks/*?*",r=>{
    quotes++;
    const url=new URL(r.request().url());
    const ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",change_rate:"-1.1",accumulated_volume:"250",current_price:"11500",
      received_at:new Date().toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{const [market,code,strategy,,received]=x.split(",");return {market,code,strategy,received,price:11500,risk:["돌파 실패"],positive:[],missing:[]};})}));
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("거래 종료 · 최신 조회가 기준");
  await liveDiagnostics(live);
  await expect(live.locator(".live-open").first()).toBeVisible();
  await expect(live).toContainText("검토 0");
  await live.getByRole("button",{name:/^대기 /}).click();
  await live.screenshot({path:info.outputPath("mobile-search.png")});
  await live.locator(".live-open").first().click();
  const dialog=page.getByRole("dialog");
  await expect(dialog).toContainText("11,500원");
  await expect(dialog).not.toContainText("12,000원");
  await expect(dialog).toContainText("KIS 통합");
  await expect(dialog).not.toContainText("예산상 한도");
  expect(quotes).toBe(3);
  expect(await dialog.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  await dialog.getByRole("button",{name:/닫기/}).click();
  await expect(live.getByRole("button",{name:/^대기 /})).toHaveAttribute("aria-pressed","true");
  expect(calls.some(c=>c.path.includes("/minutes/"))).toBe(false);
  await page.route("**/api/quotes/stocks/*?*",r=>fulfill(r,{detail:"KIS unavailable"},503));
  await live.getByRole("button",{name:"최신 시세로 찾기"}).click();
  await expect(live).toContainText("시세 미확인 · KIS 연결 확인");
  await expect(live.locator(".live-open")).toHaveCount(0);
  await expect(live).not.toContainText("12,000원");
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"UNKNOWN"}));
  await live.getByRole("button",{name:"최신 시세로 찾기"}).click();
  await expect(live).toContainText("장 상태 또는 시세 확인 실패");
  await expect(live.locator(".live-open")).toHaveCount(0);
  expect(pageErrors.filter(x=>!x.startsWith("console: Failed to load resource: the server responded with a status of 503"))).toEqual([]);
});

test("Budget fallback compares verified reserve once, deduplicates and retries an interrupted read",async({page},info)=>{
  const {calls,pageErrors}=await setup(page,{allocation:true,expandedPool:"backup"});
  await positiveSeedHistory(page);
  await page.route("**/api/stocks/233333/chart?*",r=>fulfill(r,{bars:[]}));
  await page.route("**/api/stocks/145720/chart?*",r=>fulfill(r,{detail:"temporary"},503),{times:1});
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect(page.locator(".profit-picks")).toContainText("범위 확대 종목 · 8주");
  await expect(page.locator(".reserve-status")).toContainText("160개 더 탐색 · 예산 내 1개 검증 완료");
  await expect(page.locator(".candidate-filters")).toContainText("매수 검토 1");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  await dailyDiagnostics(page,"전체");
  await expect(page.locator(".candidate-filters")).toContainText("매수 제외 1");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(2);
  await page.locator(".profit-pick").click();
  await expect(page.locator(".scanner-selected-head")).toContainText("범위 확대 종목");
  await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.locator(".profit-picks").screenshot({path:info.outputPath("reserve.png")});
  expect(calls.filter(c=>c.method==="POST")).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Holding refresh prepares new prices once, automatically applies protection once, verifies persistence",async({page})=>{
  const {pageErrors}=await setup(page);
  const {stock,writes}=await mockHoldingDetail(page,()=>"complete");
  const pos=stock.positions[0], calls=[];
  let version=1, decision=null;
  const identity={stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker};
  const plan=()=>({status:"ACTIVE",position_id:pos.position_id,plan_id:"plan-"+version,version,
    confirmation_policy:"EOD_CONFIRMED",stop_price:version===1?"11000":"11800",target1_price:"14500",target2_price:"15500"});
  await page.route("**/api/holdings/stocks/*/analysis/refresh?*",r=>{
    calls.push("analysis");
    return fulfill(r,{...stock.current_analysis,data_freshness:{status:"UPDATED"}});
  });
  await page.route("**/api/holdings/positions/r05-position/decisions/evaluate",r=>{
    expect(r.request().postDataJSON().fee).toBeGreaterThanOrEqual(0);
    const applied=version===1;
    if(applied){version++;calls.push("apply");}
    calls.push("evaluate-"+version);
    decision={decision_id:"decision-"+version,position_id:pos.position_id,status:"ACTIONABLE",primary_action:"HOLD",
      source_active_plan_id:plan().plan_id,source_active_plan_version:version,source_analysis_revision_id:"r05-revision",
      valuation_price:"12500",valuation_market_date:"2026-12-02",stale:false,alternatives:[],limitations:[],
      evidence:{proposal_ready:true,new_plan_horizon_activatable:true,latest_analysis_differs_from_active_plan:version===1}};
    return fulfill(r,{decision,review:{applied,version,plan_id:plan().plan_id,time:new Date().toISOString(),
      reason:applied?"위험 축소":"적용 중인 계획과 동일"}});
  });
  await page.route("**/api/holdings/decisions/decision-1/apply-plan",r=>{
    calls.push("apply");
    version=2;
    return fulfill(r,{decision,plan:plan()});
  });
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>{
    const management={position_id:pos.position_id,account_id:pos.account_id,active_plan:plan(),management_state:"WITHIN_PLAN",
      proposal:{state:version===1?"NEW_REVISION":"SAME_AS_ACTIVE",analysis_revision_id:"r05-revision",
        can_apply:version===1,stop_price:"11800",target1_price:"14500",target2_price:"15500"}};
    const status={status:"AVAILABLE"};
    return fulfill(r,{stock,context_identity:{...identity,market_confirmed_date:"2026-12-02",
      positions:[{position_id:pos.position_id,active_plan_id:plan().plan_id,active_plan_version:version,decision_id:decision?.decision_id}]},
      source_status:{ledger:{status:"VALID"},management:status,performance:status,decision:status,recovery:status,watch:status},
      current_state:{analysis_current_use_allowed:!!decision,review_conditions:[]},
      data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},
      performance:null,management:{...identity,valuation:{available:true,price:"12500",market_date:"2026-12-02"},positions:[management]},
      positions:[{position:pos,management,decision,recovery:null,watch:null,review_conditions:[]} ]});
  });
  let received_at;
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",quote_polling_allowed:true,checked_at:new Date().toISOString()}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    received_at=new Date().toISOString();
    return fulfill(r,{...identity,resource_key:stock.market+":"+stock.ticker,environment:"real",mode:"SNAPSHOT",
      provider:"KIS",venue:"INTEGRATED",current_price:"11500",received_at});
  });
  await page.route("**/api/holdings/stocks/*/performance/live",r=>fulfill(r,{...identity,available:true,state:"FRESH",
    quote:{provider:"KIS",venue:"INTEGRATED",price:"11500",received_at,age_ms:0,freshness_seconds:15},
    performance:{...identity,valuation:{available:true,market_date:null,price:"11500"},positions:[pos],
      aggregate:{available:true,position_count:1,potential_overlap:false,cost_basis:pos.cost_basis,market_value:"115000",unrealized_pnl:"-5000"}}}));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const summary=page.locator(".portfolio-snapshot .holding-next");
  await expect(summary).toContainText("보유 유지");
  // Reprice only the selected stock. The earlier overview still has the
  // same price, and the proximity endpoint is unavailable in this fixture.
  const firstReceipt=received_at;
  await page.getByRole("button",{name:"시세 재평가"}).click();
  await expect.poll(()=>received_at).not.toBe(firstReceipt);
  await expect(summary).toContainText("보유 유지");
  await page.getByRole("button",{name:"판단 다시 하기"}).click();
  const panel=page.locator("#holdings-decision-panel");
  await expect(panel).toContainText("계획 v2 적용");
  await expect(panel.locator(".holding-next")).toContainText("손절선 이탈");
  await expect(page.locator(".action-overview")).toContainText("손절선 이탈");
  expect(calls).toEqual(["analysis","apply","evaluate-2"]);
  await panel.getByRole("button",{name:"판단 다시 하기"}).click();
  await expect(panel).toContainText("적용 중인 계획과 동일");
  expect(calls.filter(x=>x==="apply")).toHaveLength(1);
  expect(calls.filter(x=>x==="analysis")).toHaveLength(1);
  expect(writes).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});


test("Holding target review waits for a close, protects a one-share winner and records only changes",async({page},info)=>{
  let time=Date.parse("2026-12-29T14:14:53+09:00");
  await page.clock.setFixedTime(new Date(time));
  const {pageErrors}=await setup(page);
  const {stock,writes}=await mockHoldingDetail(page,()=>"complete");
  Object.assign(stock.positions[0],{quantity:"1",cost_basis:"12000"});
  const stocks=[stock], moments={};
  let price=13600;
  const status={status:"AVAILABLE"};
  function valuation(item,n,live){
    const pos=item.positions[0], value=n*Number(pos.quantity);
    const aggregate={available:true,position_count:1,potential_overlap:false,cost_basis:pos.cost_basis,
      market_value:String(value),unrealized_pnl:String(value-Number(pos.cost_basis))};
    return {...item,valuation:{available:true,market_date:live?null:"2026-12-02",price:String(n)},
      positions:[{...pos,...aggregate}],aggregate};
  }
  await page.route("**/api/holdings/stocks",r=>fulfill(r,stocks));
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.stock_id));
    const pos=s.positions[0], performance=valuation(s,12500,false);
    const active_plan={position_id:pos.position_id,status:"ACTIVE",plan_id:pos.position_id+"-plan",version:1,
      stop_price:"11000",target1_price:"13500",target2_price:"15000"};
    const management={position_id:pos.position_id,active_plan,proposal:{state:"UNAVAILABLE"},management_state:"WITHIN_PLAN"};
    return fulfill(r,{stock:s,context_identity:{stock_id:s.stock_id,market_confirmed_date:"2026-12-02",
        positions:[{position_id:pos.position_id,active_plan_id:active_plan.plan_id,active_plan_version:1}]},
      source_status:{ledger:{status:"VALID"},performance:status,management:status,decision:status,recovery:status,watch:status},
      current_state:{analysis_current_use_allowed:false,review_conditions:[]},
      data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},
      performance,management:{...s,valuation:performance.valuation,positions:[management]},
      positions:[{position:pos,management,decision:null,watch:null,recovery:null,review_conditions:[]}]});
  });
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",quote_polling_allowed:true,checked_at:new Date().toISOString()}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.ticker));
    const value=price;
    const received_at=new Date(time).toISOString();
    moments[s.ticker]={provider:"KIS",venue:"INTEGRATED",price:String(value),received_at,age_ms:0,freshness_seconds:15};
    return fulfill(r,{...s,resource_key:s.market+":"+s.ticker,environment:"real",mode:"SNAPSHOT",
      provider:"KIS",venue:"INTEGRATED",current_price:String(value),received_at});
  });
  await page.route("**/api/holdings/stocks/*/performance/live",r=>{
    const s=stocks.find(i=>r.request().url().includes(i.stock_id));
    const quote=moments[s.ticker];
    return fulfill(r,{...s,available:true,state:"FRESH",quote,
      performance:valuation(s,Number(quote.price),true)});
  });
  let lookups=0;
  await page.route("**/api/holdings/stocks/*/target-flow",r=>{
    lookups++;
    if(lookups===1)return fulfill(r,{status:"GAP"});
    const bar=size=>({status:"CLOSED",size,low:13400,high:13800,open:13500,close:13600,volume:200,change:0.74});
    return fulfill(r,{status:"READY",stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker,phase:"REGULAR",
      end:new Date(Math.floor(time/300000)*300000).toISOString(),bars:[bar(5),bar(15),bar(60)],
      prior_volume:100,breadth:{change:1,up:250,down:125},daily:{ma20:12500,ma20_slope_pct:1,rsi14:60,atr14:500}});
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const view=page.locator(".action-overview"), detail=page.locator(".portfolio-snapshot .holding-next");
  await expect(view).toContainText("1차 목표 도달");
  expect(lookups).toBe(0);
  const next=async (advance,n)=>{
    time+=advance;price=n;await page.clock.setFixedTime(new Date(time));
    await view.getByRole("button",{name:"시세 갱신"}).click();
  };
  await next(9000,13700);
  await expect.poll(()=>lookups).toBe(1);
  await expect(view).toContainText("평가 자료 대기");
  await next(11000,13700);
  await expect(view).toContainText("1차 목표 돌파 · 보유 유지 검토");
  await expect(detail).toContainText("1차 목표 돌파 · 보유 유지 검토");
  await page.getByRole("button",{name:/참고 보호선 13,400원 표시/}).click();
  await expect(page.locator(".target-flow").first()).toContainText("보호선 13,400원");
  await next(1000,13300);
  await expect(view).toContainText("보호선 도달 · 1주 매도 검토");
  await expect(detail).toContainText("보호선 도달 · 1주 매도 검토");
  await expect(view).not.toContainText("분할 매도");
  await next(1000,13250);
  await expect(view).toContainText("보호선 도달");
  expect(lookups).toBe(2);
  await page.setViewportSize({width:390,height:844});
  expect(await view.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  await view.screenshot({path:info.outputPath("target-flow.png")});
  await page.locator(".portfolio-nav").getByRole("button",{name:"기록",exact:true}).click();
  await expect(page.locator(".portfolio-history")).toContainText("목표 도달 복기 · 3건");
  expect(writes).toEqual([]);
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Action pulse orders live holdings by urgency and removes expired quotes",async({page})=>{
  const {pageErrors}=await setup(page);
  await page.route("**/api/market/dashboard**",r=>fulfill(r,{detail:"offline"},503));
  const now=Date.now();
  await page.clock.setFixedTime(new Date(now));
  const common={market:"KOSPI",status:"LIVE",mode:"held",environment:"real",revision:"plan:1",stop:"90",
    target1:"120",target2:"130",average:"100",quantity:"1",trade_at:new Date(now).toISOString()};
  let stale=false;
  await page.route("**/api/watch/price-alerts**",route=>fulfill(route,{
    rules:[{...common,name:"보유A",stock_id:"a",position_id:"a",ticker:"111111",price:"115"},
      {...common,name:"보유B",stock_id:"b",position_id:"b",ticker:"222222",price:"89"}]
      .map(rule=>({...rule,status:stale?"STALE":"LIVE"})),events:[],version:"1",phase:"REGULAR",error:false,unread:0,dropped:0
  }));
  await page.evaluate(()=>window.dispatchEvent(new StorageEvent("storage",{key:"stockscope.alerts.active",newValue:"true"})));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"오늘",exact:true}).click();
  const pulse=page.getByRole("region",{name:"실시간 대응"});
  await expect(pulse.getByRole("button").first()).toContainText("손절선 이탈");
  await expect(pulse).toContainText("보유A");
  stale=true;
  await expect(pulse).toHaveCount(0);
  await page.getByRole("button",{name:"앱 설정",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"앱 설정"})).toContainText("설정 내보내기");
  expect(pageErrors.filter(x=>!x.startsWith("console: "))).toEqual([]);
});

test("Round expiry retains completed snapshot and does not poll each quote",async({page})=>{
  await page.clock.install({time:new Date("2026-12-30T09:13:00+09:00")});
  await setup(page,{seed:true,allocation:true});
  const counts=new Map();
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",local_date:"2026-12-30",
    quote_polling_allowed:true,market_active:true,next_transition_at:"2026-12-30T15:30:00+09:00"}));
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    const stamp=await page.evaluate(()=>Date.now());
    const url=new URL(r.request().url()),ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    counts.set(ticker,(counts.get(ticker)||0)+1);
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",current_price:"11500",received_at:new Date(stamp).toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{const [market,code,strategy,,received]=x.split(",");return {market,code,strategy,received,price:11500,risk:["돌파 실패"],positive:[],missing:[]};})}));
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("KIS 통합 3/3개 확인");
  await liveDiagnostics(live);
  const before=await live.locator(".live-open").count();
  expect(before).toBeGreaterThan(0);
  await page.clock.runFor(20000);
  await expect(live).toContainText("직전 탐색 결과");
  await expect(live.locator(".live-open")).toHaveCount(before);
  expect([...counts.values()]).toEqual([1,1,1]);
  await page.clock.runFor(41000);
  await expect.poll(()=>[...counts.values()].every(n=>n===2)).toBe(true);
});

test("Closed quote cache and explicit daily mode survive leaving and returning to scanner",async({page})=>{
  await setup(page,{seed:true,allocation:true});
  let quotes=0;
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    quotes++;
    const url=new URL(r.request().url()),ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",current_price:"11500",received_at:new Date().toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const nav=page.getByRole("navigation",{name:"주요 기능"});
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("KIS 통합 최신 조회 3/3개 확인");
  await nav.getByRole("button",{name:"내 종목",exact:true}).click();
  await nav.getByRole("button",{name:"종목 찾기",exact:true}).click();
  await expect(live).toContainText("KIS 통합 최신 조회 3/3개 확인");
  expect(quotes).toBe(3);
  await live.getByRole("button",{name:"확정 일봉"}).click();
  await nav.getByRole("button",{name:"내 종목",exact:true}).click();
  await nav.getByRole("button",{name:"종목 찾기",exact:true}).click();
  await expect(page.locator(".scanner-selected-detail")).toBeVisible();
  await expect(live).toHaveCount(0);
  expect(quotes).toBe(3);
});

test("Actual trade history separates account totals, manual imports and incomplete days",async({page})=>{
  await setup(page,{seed:true});
  let reads=0,syncs=0;
  const accounts=[{id:"a",name:"기록 계좌",kind:"MANUAL"},{id:"b",name:"연동 계좌",kind:"BROKER"}];
  await page.route("**/api/holdings/trade-book?*",route=>{
    reads++;
    const q=new URL(route.request().url()).searchParams;
    const account=q.get("account")||"a",broker=account==="b",second=q.get("offset")==="20";
    return fulfill(route,{account,accounts,broker,linked:broker,today:"2026-12-30",more:!broker&&!second,count:broker?0:21,
      realized:broker?null:"-31",holding:"0",total:broker?null:"-31",partial:broker,differences:[],gaps:0,
      results:2,wins:1,losses:1,items:broker?[]:Array.from({length:second?1:20},(_,i)=>({
        name:"가상"+(second?21:i+1),ticker:"000001",day:"2026-12-22",side:"BUY",price:"90",quantity:"1"
      }))});
  });
  await page.route("**/api/holdings/trade-book/kis",r=>{
    syncs++;expect(r.request().method()).toBe("POST");
    expect(r.request().postDataJSON()).toEqual({account:"b",start:"2026-12-01",end:"2026-12-30"});
    return fulfill(r,{detail:"정산 후 다시 확인하세요."},409);
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  expect(reads).toBe(0);
  await page.getByRole("button",{name:"내 실제 손익",exact:true}).click();
  const d=page.getByRole("dialog",{name:"내 실제 손익"});
  await expect(d).toContainText("-31원");
  await d.getByRole("button",{name:"다음",exact:true}).click();
  await expect(d).toContainText("가상21");
  await expect(d).toContainText("-31원");
  await d.getByLabel("거래 계좌").selectOption("b");
  await expect(d).toContainText("아직 가져온 체결");
  await expect(d).not.toContainText("-31원");
  expect(syncs).toBe(0);
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>d.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(2);
  await d.getByRole("button",{name:"KIS 체결 가져오기"}).click();
  await expect(d).toContainText("정산 후 다시 확인");
  expect(syncs).toBe(1);
  await d.getByRole("button",{name:"닫기"}).click();
  await expect(d).toHaveCount(0);
});

test("Intraday discovery reviews new symbols not present in saved scanner and binds quote receipt",async({page})=>{
  await setup(page,{seed:true,allocation:true});
  let time="",price=9500,reviewCalls=0;
  const code="999999";
  let receipt="";
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",quote_polling_allowed:true,market_active:true}));
  await page.route("**/api/market/live-discovery?*",r=>fulfill(r,{status:"READY",rows:[{
    code,market:"KOSPI",name:"장중 신규 가상 종목",current_price:9000,data_date:"2026-10-20",strategy:"auto",strategy_easy_name:"장중 전략 탐색"
  }]}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const u=new URL(r.request().url()),ticker=u.pathname.split("/").pop(),market=u.searchParams.get("market");
    const stamp=new Date().toISOString();
    if(ticker===code)time=stamp;
    return fulfill(r,{ticker,market,resource_key:market+":"+ticker,provider:"KIS",venue:"INTEGRATED",environment:"real",mode:"SNAPSHOT",
      current_price:String(ticker===code?price:9500),received_at:stamp,delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>{
    const rows=new URL(r.request().url()).searchParams.getAll("row");
    const found=rows.find(x=>x.includes(code));
    if(found){receipt=found.split(",").at(-1);reviewCalls++;}
    return fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},rows:found?[{
      code,market:"KOSPI",price,strategy:"auto",received:time,risk:[],positive:[],missing:[],
      alternative:{strategy:"breakout",stop:9000,target:10000,reasons:[],reference_only:true}
    }]:[]});
  });
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await live.getByRole("button",{name:"장중 발굴 · 1개"}).click();
  const diagnostic=live.getByLabel("판단 제외 상세");
  await expect(diagnostic).toBeVisible();
  await diagnostic.locator("summary").click();
  await diagnostic.getByRole("button",{name:"미완료 후보 상세 보기"}).click();
  await expect(live).toContainText("장중 신규 가상 종목");
  await expect(live).not.toContainText("매수 검토 가능 1개");
  expect(receipt).toBe(time);
  const callsBefore=reviewCalls;
  const row=live.getByRole("button",{name:"장중 신규 가상 종목 상세 보기"});
  await row.click();
  price=9700;
  const entry=page.getByRole("region",{name:"현재 진입 판단"});
  await entry.getByRole("button",{name:"지금 진입 판단"}).click();
  await expect(entry).toContainText("9,700원");
  await expect(entry).toContainText("자료 확인 필요");
  expect(reviewCalls).toBe(callsBefore+1);
  await expect(live.locator(".live-open").first()).toContainText("9,700원");
  await expect(page.getByRole("dialog").locator(".drawer-price")).toContainText("9,700원");

});

test("Slow quote does not publish partial results or restart completed peers",async({page})=>{
  await page.clock.install({time:new Date("2026-12-30T09:13:00+09:00")});
  await setup(page,{seed:true,allocation:true});
  const counts=new Map();
  let unblock,pending=false;
  const barrier=new Promise(resolve=>unblock=resolve);
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",local_date:"2026-12-30",quote_polling_allowed:true,market_active:true,next_transition_at:"2026-12-30T15:30:00+09:00"}));
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    const url=new URL(r.request().url()),ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    counts.set(ticker,(counts.get(ticker)||0)+1);
    if(ticker==="145720"){pending=true;await barrier;}
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",mode:"SNAPSHOT",current_price:"11500",received_at:new Date(await page.evaluate(()=>Date.now())).toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{const [market,code,strategy,,received]=x.split(",");return {market,code,strategy,received,price:11500,risk:["돌파 실패"],positive:[],missing:[]};})}));
  try{
    await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
    const live=page.getByRole("region",{name:"현재가 탐색"});
    await expect.poll(()=>pending&&counts.size===3).toBe(true);
    await expect(live.locator(".live-open")).toHaveCount(0);
    await expect(live).toContainText("후보 분석 중 · 완료 후 표시");
    await page.clock.runFor(3500);
    expect([...counts.values()]).toEqual([1,1,1]);
    unblock();
    await expect(live).toContainText("KIS 통합 3/3개 확인");
    await liveDiagnostics(live);
    await expect(live.locator(".live-open").first()).toBeVisible();
  }finally{unblock();}
});


test("Latest scan shows completed outcomes only, with delayed and missing reviews separated",async({page})=>{
  await page.clock.install({time:new Date("2026-12-30T16:33:00+09:00")});
  await setup(page,{seed:true,allocation:true});
  let unblock, started=false, missingCalls=0;
  const barrier=new Promise(resolve=>unblock=resolve);
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"AFTER_MARKET",quote_polling_allowed:true,market_active:true}));
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    const u=new URL(r.request().url()),ticker=u.pathname.split("/").pop(),market=u.searchParams.get("market");
    return fulfill(r,{ticker,market,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",mode:"SNAPSHOT",current_price:"11500",received_at:new Date(await page.evaluate(()=>Date.now())).toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",async r=>{
    started=true;await barrier;
    const requests=new URL(r.request().url()).searchParams.getAll("row").map(x=>x.split(","));
    missingCalls+=requests.filter(([,code])=>code!=="145720").length;
    return fulfill(r,{markets:{KOSPI:{regime:"UNKNOWN"}},rows:requests.filter(([,code])=>code==="145720").map(([market,code,strategy,,received])=>({code,market,strategy,received,price:11500,risk:["돌파 실패"],positive:[],missing:[]})),missing:requests.filter(([,code])=>code!=="145720").map(([market,code])=>({market,code,reason:"연속 일봉 부족"}))});
  });
  try{
    await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
    const live=page.getByRole("region",{name:"현재가 탐색"});
    await expect.poll(()=>started).toBe(true);
    await expect(live).toContainText("시세 3/3개");
    await expect(live.locator(".live-open")).toHaveCount(0);
    await expect(live).toContainText("후보 분석 중 · 완료 후 표시");
    unblock();
    await expect(live.locator("summary").filter({hasText:/검토 목록에서 제외/})).toBeVisible();
    await expect(live.locator(".live-open")).toHaveCount(0);
    await liveDiagnostics(live);
    await expect(live.locator(".live-open")).toHaveCount(1);
    await expect(live.locator(".live-open").first()).toContainText("돌파 실패");
    const detail=live.getByLabel("판단 제외 상세");
    await expect(detail.locator("summary")).toContainText("판단 제외 2개");
    await expect(detail.getByText("연속 일봉 부족").first()).not.toBeVisible();
    await detail.locator("summary").click();
    await expect(detail.getByText("연속 일봉 부족").first()).toBeVisible();
    const before=missingCalls;
    expect(before).toBe(2);
    await page.clock.runFor(11000);
    expect(missingCalls).toBe(before);
    await detail.getByRole("button",{name:"다시 확인"}).click();
    await page.clock.runFor(3000);
    await expect.poll(()=>missingCalls).toBeGreaterThan(before);
  }finally{unblock();}
});

test("Whole page remains unpublished while a later review batch is pending",async({page})=>{
  await page.clock.install({time:new Date("2026-12-30T09:13:00+09:00")});
  await setup(page,{allocation:true,expandedPool:"nine"});
  let release,requests=0;
  const barrier=new Promise(resolve=>release=resolve);
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",local_date:"2026-12-30",quote_polling_allowed:true,market_active:true,next_transition_at:"2026-12-30T15:30:00+09:00"}));
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    const url=new URL(r.request().url()),ticker=url.pathname.split("/").pop(),market=url.searchParams.get("market");
    return fulfill(r,{market,ticker,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",mode:"SNAPSHOT",current_price:"11500",received_at:new Date(await page.evaluate(()=>Date.now())).toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",async r=>{
    requests++;
    if(requests===2)await barrier;
    const entries=new URL(r.request().url()).searchParams.getAll("row").map(x=>x.split(","));
    return fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},
      rows:entries.map(([market,code,strategy,,received])=>({market,code,strategy,received,price:11500,risk:["돌파 실패"],positive:[],missing:[]}))});
  });
  try{
    await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
    const live=page.getByRole("region",{name:"현재가 탐색"});
    await expect.poll(()=>requests).toBe(2);
    await expect(live.locator(".live-open")).toHaveCount(0);
    await expect(live).toContainText("후보 분석 중 · 완료 후 표시");
    release();
    await expect(live).toContainText("분석 완료");
    await liveDiagnostics(live);
    await expect(live.locator(".live-open").first()).toBeVisible();
    await expect(live).toContainText("분석 완료");
    expect(requests).toBe(2);
    await expect(live.locator(".live-open").filter({hasText:"분석 미완료"})).toHaveCount(0);
  }finally{release();}
});

test("Watch threshold stays visible after same revision refresh and closed quote uses saved close",async({page})=>{
  await setup(page);
  const {stock}=await mockHoldingDetail(page,()=>"complete");
  const watched={...stock,positions:[],is_held:false,name:"가상 돌파 관심 종목"};
  let prepared=0, suggestions=0, quotes=0;
  const daily={date:stock.current_analysis.market_date,revision:stock.current_analysis.revision_id,
    price:13000,action:"CHECK",title:"가격 조건 충족",reason:"가격 조건 충족 · 장중 전략 재확인 필요"};
  const waiting={...watched,stock_id:"wait-stock",ticker:"000002",name:"가상 매수 대기 종목",
    current_analysis:{...watched.current_analysis,revision_id:"wait-revision",
      close_assessment:{...daily,revision:"wait-revision",action:"WAIT",title:"진입 가격 미달",reason:"기준가 돌파 대기"}}};

  await page.route("**/api/holdings/stocks",r=>fulfill(r,[watched,waiting]));
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>fulfill(r,{
    stock:watched,context_identity:{stock_id:stock.stock_id,market:stock.market,ticker:stock.ticker},
    source_status:{ledger:{status:"VALID"},analysis:{status:"AVAILABLE"},decision:{status:"AVAILABLE"},watch:{status:"UNAVAILABLE"}},
    current_state:{held:false,analysis_current_use_allowed:true,review_conditions:[]},
    data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},
    performance:null,management:null,positions:[]}));
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  await page.route("**/api/quotes/stocks/*?*",r=>{quotes++;return fulfill(r,{detail:"장 마감"},503);});
  await page.route("**/api/holdings/stocks/*/watch-suggestion*",r=>{
    suggestions++;
    return fulfill(r,prepared?{status:"READY",kind:"ABOVE",trigger:12700,stop:11800,target:14500,
      date:stock.current_analysis.market_date,revision:stock.current_analysis.revision_id,eligible:true,close_assessment:daily}:{
      status:"DATA_REQUIRED"});
  });
  await page.route("**/api/holdings/stocks/*/analysis/refresh?*",r=>{
    prepared++;
    watched.current_analysis={...watched.current_analysis,close_assessment:daily};
    return fulfill(r,{...stock.current_analysis,data_freshness:{status:"CURRENT"}});
  });
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  const card=page.getByRole("region",{name:"관심 가격 비교"});
  await expect(card).toContainText("분석 자료 필요");
  await expect(card.locator(".portfolio-tiles")).toHaveCount(0);
  await expect(page.locator(".quote-strip")).toContainText("저장 종가");
  await expect(page.locator(".quote-strip")).toContainText("13,000원");
  await card.getByRole("button",{name:"데이터 준비 후 분석"}).click();
  await expect(card).toContainText("12,700원 이상");
  await expect(card).toContainText("11,800원");
  await expect(card).toContainText("14,500원");
  await expect(card).toContainText("가격 조건 충족");
  await expect(card).toContainText("종가 13,000원");
  await expect(card).toContainText("다음 거래 시간에 재평가");
  await expect(card.getByRole("button",{name:"판단 다시 하기"})).toBeVisible();
  await expect(page.getByRole("row").filter({hasText:"가상 돌파 관심 종목"})).toContainText("가격 조건 충족");
  await expect(page.getByRole("row").filter({hasText:"가상 매수 대기 종목"})).toContainText("진입 가격 미달");
  expect(quotes).toBe(0);
  expect(prepared).toBe(1);
  expect(suggestions).toBeGreaterThan(1);
});


test("phase 3 saves completed decision evidence locally without activating research",async({page})=>{
  const {journalCalls,calls,pageErrors,violations}=await setup(page,{allocation:true,seed:true});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect.poll(()=>journalCalls.filter(x=>x.method==="POST").length).toBeGreaterThan(0);
  const payload=journalCalls.filter(x=>x.method==="POST").at(-1).body;
  expect(payload.policy_version).toBe("PHASE5A_ENTRY_CONTRACT_V1");
  expect(payload.amount).toBe(100000);
  expect(payload.rows.some(r=>r.gates.some(g=>g.code==="H5_EXPECTED"))).toBe(true);
  expect(calls.filter(x=>x.method==="POST")).toEqual([]);
  expect([...pageErrors,...violations]).toEqual([]);
});

test("phase 4B carries a conditional daily allocation to fresh live decisions and deduplicates entry alerts",async({page})=>{
  const {pageErrors,violations}=await setup(page,{allocation:"phase4b"});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const plan=page.getByRole("region",{name:"다음 거래 조건부 계획"});
  await expect(plan).toContainText("조건부 진입 계획 1개");
  await expect(plan).toContainText("11,010원");
  let price=12000;
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",local_date:"2026-10-21",
    quote_polling_allowed:true,market_active:true,next_transition_at:null}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const u=new URL(r.request().url()),ticker=u.pathname.split("/").pop(),market=u.searchParams.get("market");
    return fulfill(r,{ticker,market,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",current_price:String(price),received_at:new Date().toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE",up:5,down:2,flat:1,ratio:.6,change:0,momentum:0}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{const [market,code,strategy,,received]=x.split(",");
      return {market,code,strategy,received,price,risk:[],missing:[],positive:[],trade_time:true};})}));
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("매수 검토 가능 1개");
  await expect(live).toContainText("진입 조건 확인 알림 1건");
  await live.getByRole("button",{name:"계획 종목 자동 확인"}).click();
  await expect(live).toContainText("매수 검토 가능 1개");
  await expect(live).toContainText("진입 조건 확인 알림 1건");
  await expect(live.getByRole("button",{name:"최신 시세로 찾기"})).toBeEnabled();
  price=12900;
  await live.getByRole("button",{name:"최신 시세로 찾기"}).click();
  await expect(live).toContainText("12,900원");
  await expect(live).toContainText("현재 매수 검토 가능 후보 없음");
  await expect(live).toContainText("진입 조건 확인 알림 1건");
  expect([...pageErrors,...violations]).toEqual([]);
});

test("phase 4C monitors planned entries off scanner, shares alert ledger, stops on holdings change",async({page})=>{
  await page.clock.install({time:new Date("2026-10-21T09:13:00+09:00")});
  await page.addInitScript(()=>{
    const bridge=new EventTarget();
    bridge.postMessage=value=>window.monitorMessages.push(value);
    window.monitorMessages=[];
    window.chrome??={};
    window.chrome.webview=bridge;
  });
  const {pageErrors,violations}=await setup(page,{allocation:"phase4b"});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const plan=page.getByRole("region",{name:"다음 거래 조건부 계획"});
  await expect(plan).toContainText("조건부 진입 계획 1개");
  let price=12900,quotes=0,held=false;
  await page.route("**/api/holdings/stocks?*",r=>fulfill(r,held?[{market:"KOSPI",ticker:"145720",is_held:true}]:[]));
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"REGULAR",local_date:"2026-10-21",
    quote_polling_allowed:true,market_active:true,next_transition_at:null}));
  await page.route("**/api/quotes/stocks/*?*",async r=>{
    quotes++;
    const u=new URL(r.request().url()),ticker=u.pathname.split("/").pop(),market=u.searchParams.get("market");
    return fulfill(r,{ticker,market,resource_key:market+":"+ticker,provider:"KIS",environment:"real",venue:"INTEGRATED",
      mode:"SNAPSHOT",current_price:String(price),received_at:await page.evaluate(()=>new Date().toISOString()),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE",up:5,down:2,flat:1,ratio:.6,change:0,momentum:0}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{const [market,code,strategy,,received]=x.split(",");
      return {market,code,strategy,received,price,risk:[],missing:[],positive:[],trade_time:true};})}));
  await plan.getByRole("button",{name:"자동 감시 시작"}).click();
  await expect(plan).toContainText("자동 확인 완료");
  expect(quotes).toBe(1);
  const nav=page.getByRole("navigation",{name:"주요 기능"});
  await nav.getByRole("button",{name:"내 종목",exact:true}).click();
  await expect(page.locator(".entry-monitor-mini")).toBeVisible();
  price=12000;
  await page.clock.fastForward(26000);
  await page.evaluate(()=>window.chrome.webview.dispatchEvent(new MessageEvent("message",{data:"entry-monitor-tick"})));
  await expect.poll(()=>page.evaluate(()=>window.monitorMessages.filter(m=>m==="entry-monitor-alert").length)).toBe(1);
  expect(quotes).toBe(2);
  await page.clock.fastForward(26000);
  await expect.poll(()=>quotes).toBe(3);
  await expect.poll(()=>page.evaluate(()=>window.monitorMessages.filter(m=>m==="entry-monitor-alert").length)).toBe(1);
  held=true;
  await page.clock.fastForward(26000);
  await expect(page.locator(".entry-monitor-mini")).toHaveCount(0);
  expect(quotes).toBe(3);
  await nav.getByRole("button",{name:"종목 찾기",exact:true}).click();
  await expect(page.getByRole("region",{name:"다음 거래 조건부 계획"})).toContainText("보유 변경 · 계획 재검증 필요");
  expect([...pageErrors,...violations]).toEqual([]);
});

test("phase 4C closed plan monitoring does not poll stock quotes and reuses completed daily evidence",async({page})=>{
  await page.clock.install({time:new Date("2026-10-21T21:00:00+09:00")});
  const {pageErrors,violations}=await setup(page,{allocation:"phase4b"});
  let reads=0,quotes=0,sessions=0;
  await positiveSeedHistory(page,()=>reads++);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  const plan=page.getByRole("region",{name:"다음 거래 조건부 계획"});
  await expect(plan).toContainText("조건부 진입 계획 1개");
  const initial=reads;
  await page.route("**/api/holdings/stocks?*",r=>fulfill(r,[]));
  await page.route("**/api/market-session/domestic?*",r=>{sessions++;return fulfill(r,{phase:"CLOSED",local_date:"2026-10-21",quote_polling_allowed:false,market_active:false,next_transition_at:"2026-10-22T08:00:00+09:00"});});
  await page.route("**/api/quotes/stocks/*?*",r=>{quotes++;return fulfill(r,{},503);});
  await plan.getByRole("button",{name:"자동 감시 시작"}).click();
  await expect(plan).toContainText("거래 시간 대기");
  const before=sessions;
  const nav=page.getByRole("navigation",{name:"주요 기능"});
  await nav.getByRole("button",{name:"내 종목",exact:true}).click();
  await page.clock.fastForward(65000);
  await nav.getByRole("button",{name:"종목 찾기",exact:true}).click();
  await expect(plan).toContainText("조건부 진입 계획 1개");
  await expect(plan.getByRole("button",{name:"자동 감시 중지"})).toBeVisible();
  expect(reads).toBe(initial);
  expect(quotes).toBe(0);
  // Holdings page may independently ask for session once; there is no per-tick query.
  expect(sessions-before).toBeLessThanOrEqual(2);
  await plan.getByRole("button",{name:"자동 감시 중지"}).click();
  expect([...pageErrors,...violations]).toEqual([]);
});

test("phase 5A same confirmed candidate uses the scanner exclusion in watched detail",async({page})=>{
  await setup(page,{allocation:"phase5-weak"});
  await positiveSeedHistory(page);
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect(page.locator(".profit-picks")).toContainText("매수 검토 0개");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(0);
  await dailyDiagnostics(page,"매수 제외");
  await expect(page.locator(".scanner-r03-row-state").first()).toContainText("매수 제외 · 전략 근거 약함");
  const {stock}=await mockHoldingDetail(page,()=>"complete");
  const analysis={...stock.current_analysis,market_date:previousDate,reference_price:"12000",
    close_assessment:{date:previousDate,revision:stock.current_analysis.revision_id,price:12000,
      action:"CHECK",title:"가격 조건 충족",reason:"가격 조건 충족 · 장중 전략 재확인 필요"}};
  const watched={...stock,ticker:"145720",name:"가상 이전 후보",positions:[],is_held:false,current_analysis:analysis};
  await page.route("**/api/holdings/stocks",r=>fulfill(r,[watched]));
  await page.route("**/api/holdings/stocks/*/workspace-context",r=>fulfill(r,{
    stock:watched,context_identity:{stock_id:stock.stock_id,market:watched.market,ticker:watched.ticker},
    source_status:{ledger:{status:"VALID"},analysis:{status:"AVAILABLE"},decision:{status:"AVAILABLE"},watch:{status:"UNAVAILABLE"}},
    current_state:{held:false,analysis_current_use_allowed:true,review_conditions:[]},
    data_contract:{resources:{analysis_result:{status:"VALID"},ledger:{status:"VALID"}},actions:[]},performance:null,management:null,positions:[]}));
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  await page.route("**/api/holdings/stocks/*/watch-suggestion*",r=>fulfill(r,{status:"READY",kind:"ABOVE",trigger:11000,stop:11000,target:14000,
    date:previousDate,revision:analysis.revision_id,eligible:true,close_assessment:analysis.close_assessment}));
  await page.getByRole("navigation",{name:"주요 기능"}).getByRole("button",{name:"내 종목",exact:true}).click();
  await expect(page.getByRole("row").filter({hasText:"가상 이전 후보"})).toContainText("매수 제외");
  const card=page.getByRole("region",{name:"관심 가격 비교"});
  await expect(card).toContainText("매수 제외");
  await expect(card).toContainText("전략 근거 약함");
  await expect(card).toContainText("가격 관찰");
});

test("phase 5B diagnostics require deliberate reveal and permanent failure is not retried",async({page})=>{
  await setup(page,{allocation:true,seed:true});
  let transient=0,permanent=0;
  const bars=Array.from({length:321},(_,i)=>({date:new Date(Date.parse(previousDate)-(320-i)*86400000).toISOString().slice(0,10),close:"12000",volume:"10000",open:i%30===1?"12100":"11600"}));
  await page.route("**/api/stocks/145720/chart?*",r=>{transient++;return transient===1?fulfill(r,{detail:"temporary"},503):fulfill(r,{ticker:"145720",market:"KOSPI",range:"3y",source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate});});
  await page.route("**/api/stocks/012345/chart?*",r=>{permanent++;return fulfill(r,{detail:"not found"},404);});
  await page.getByRole("button",{name:"10만",exact:true}).click();
  await expect(page.locator(".profit-picks")).toContainText("매수 검토 1종목");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  await expect(page.locator(".scanner-compare-row")).not.toContainText("가상 소액 후보");
  expect(transient).toBe(2);
  expect(permanent).toBe(1);
  await dailyDiagnostics(page,"분석 미완료");
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  await expect(page.locator(".scanner-compare-row")).toContainText("가상 소액 후보");
  await page.getByRole("button",{name:"초기화",exact:true}).click();
  await expect(page.locator(".scanner-compare-row")).toHaveCount(1);
  expect(transient).toBe(2);
  expect(permanent).toBe(1);
});


test("Phase5C automatically advances after 18 exclusions and independently verifies a new candidate",async({page})=>{
  await setup(page,{seed:true,allocation:true,searchPool:true});
  await positiveSeedHistory(page);
  await page.getByLabel("시드머니 (원)").fill("5000000");
  const code="300017",policyHash="a".repeat(64), quoted=[];
  let verifies=0;
  await page.route("**/api/market-session/domestic?*",r=>fulfill(r,{phase:"CLOSED",market_active:false,quote_polling_allowed:false}));
  await page.route("**/api/quotes/stocks/*?*",r=>{
    const u=new URL(r.request().url()),ticker=u.pathname.split("/").pop(),market=u.searchParams.get("market");
    quoted.push(ticker);
    return fulfill(r,{ticker,market,resource_key:market+":"+ticker,provider:"KIS",venue:"INTEGRATED",environment:"real",mode:"SNAPSHOT",
      current_price:"12000",received_at:new Date().toISOString(),delivery:{cache_age_ms:0}});
  });
  await page.route("**/api/market/live-review?*",r=>fulfill(r,{markets:{KOSPI:{regime:"RANGE"}},
    rows:new URL(r.request().url()).searchParams.getAll("row").map(x=>{
      const [market,codeA,strategy,,received]=x.split(",");
      return {market,code:codeA,strategy,received,price:12000,policy_hash:policyHash,risk:codeA===code?[]:["돌파 실패"],positive:[],missing:[]};
    })}));
  await page.route("**/api/market/live-candidate?*",r=>{
    verifies++;
    const u=new URL(r.request().url());
    expect(u.searchParams.get("code")).toBe(code);
    expect(u.searchParams.get("policy_hash")).toBe(policyHash);
    const c={...candidate("KOSPI",code,previousDate,"자동 탐색 종목 17"),strategy:"breakout",candidate_state:"READY",
      action:"ENTRY_CANDIDATE",priority:{tier:"READY"},conditions:{passed:9,total:9,missing:0,top_missing:[]},
      historical_evidence:{verified:true,sample_sufficient:true,status:"GOOD",sample_count:20,expectancy_pct:1.2},
      entry_risk_guide:{action:{status:"ENTRY_CANDIDATE"},price_rule:{kind:"ABOVE",trigger_price:11000},
        risk:{status:"READY",available:true,reference_only:false,invalidation_price:11000,target1_price:14000,target2_price:15000}}};
    return fulfill(r,{status:"READY",basis:"CONFIRMED_EOD_INDEPENDENT",requires_live_recheck:true,policy_hash:policyHash,candidate:c});
  });
  const bars=Array.from({length:321},(_,i)=>({date:new Date(Date.parse(previousDate)-(320-i)*86400000).toISOString().slice(0,10),close:"12000",volume:"10000",open:i%30===1?"12100":"11600"}));
  await page.route("**/api/stocks/"+code+"/chart?*",r=>fulfill(r,{ticker:code,market:"KOSPI",range:"3y",source:"MARKET_STORE_CONFIRMED_EOD",bars,session_breaks:[],to_date:previousDate}));
  await page.getByRole("button",{name:"최신 시세로 찾기"}).click();
  const live=page.getByRole("region",{name:"현재가 탐색"});
  await expect(live).toContainText("검토 후보 발견",{timeout:25000});
  await expect(live).toContainText("자동 탐색 36/521개");
  await expect(live.locator(".live-open").filter({hasText:"자동 탐색 종목 17"})).toBeVisible();
  expect(quoted.filter(x=>x===code)).toHaveLength(2);
  expect(verifies).toBe(1);
});
