import {test, expect} from "@playwright/test";

// All data is synthetic. Browser HTTP requests are intercepted before reaching
// a server backend. The only server running is the local Vite fixture server.
const host = "http://127.0.0.1:5281";

function activePlan(version=1, stop="90", target1="120", target2="130") {
  return {
    plan_id: "plan-p004-" + version,
    version,
    stop_price: stop,
    target1_price: target1,
    target2_price: target2,
    reference_price: "105",
  };
}

function createFixture(mode) {
  const initial = mode === "stale";
  let plan = activePlan();
  let applied = false;
  let proposalStop = "95";
  let proposalTarget1 = "125";
  let proposalTarget2 = "135";
  let decision = {
    decision_id: "decision-p004-old",
    position_id: "position-p004",
    decision_policy_version: "SYNTHETIC_V1",
    status: "ACTIONABLE",
    effective_status: initial ? "STALE" : "ACTIONABLE",
    primary_action: "HOLD",
    source_analysis_revision_id: initial ? "rev-p004-1" : "rev-p004-2",
    source_active_plan_id: plan.plan_id,
    source_active_plan_version: plan.version,
    source_position_status: "OPEN",
    source_position_quantity: "10",
    source_position_average_price: "100",
    valuation_market_date: "2026-10-21",
    valuation_price: "105",
    valuation_source: "CONFIRMED_EOD",
    horizon_intent: "SHORT",
    horizon_policy_version: "SYNTHETIC",
    input_fingerprint: "fingerprint-p004-1",
    evidence: {
      proposal_ready: true,
      new_plan_horizon_activatable: true,
      latest_analysis_differs_from_active_plan: !initial,
      proposal_conflict: null,
    },
    alternatives: [],
    limitations: [],
    created_at: "2026-10-21T17:00:00+09:00",
    stale: initial,
    stale_reasons: initial ? ["ACTIVE_PLAN_CHANGED"] : [],
    resolutions: [],
  };
  const state = {
    calls: [],
    violations: [],
    pageErrors: [],
    ledgerEventCount: 1,
    get plan() { return plan; },
    get decision() { return decision; },
    get applied() { return applied; },
    rotateProposal() {
      proposalStop = "96";
      proposalTarget1 = "126";
      proposalTarget2 = "136";
    },
    evaluate() {
      decision = {
        ...decision,
        decision_id: "decision-p004-refreshed",
        effective_status: "ACTIONABLE",
        source_analysis_revision_id: "rev-p004-1",
        source_active_plan_id: plan.plan_id,
        source_active_plan_version: plan.version,
        evidence: {
          ...decision.evidence,
          latest_analysis_differs_from_active_plan: false,
        },
        stale: false,
        stale_reasons: [],
      };
      return {decision};
    },
    apply() {
      if (applied) throw new Error("duplicate apply");
      applied = true;
      plan = activePlan(2, proposalStop, proposalTarget1, proposalTarget2);
      decision = {
        ...decision,
        stale: true,
        effective_status: "STALE",
        stale_reasons: ["ACTIVE_PLAN_CHANGED"],
      };
      return {decision, plan, plan_context: {
        context_version: "SYNTHETIC", source_decision_id: "decision-p004-old",
        selected_action: "HOLD",
      }};
    },
    decisionView() {
      return {
        stock_id: "stock-p004",
        market: "KOSPI", ticker: "000001",
        positions: [{position_id: "position-p004", decision}],
      };
    },
    managementView() {
      const same = initial || applied;
      return {
        stock_id: "stock-p004",
        market: "KOSPI", ticker: "000001",
        valuation: {available: true, market_date: "2026-10-21", price: "105"},
        positions: [{
          position_id: "position-p004",
          account_name: "합성 수동 계좌",
          provider: "MANUAL",
          management_state: "WITHIN_PLAN",
          active_plan: plan,
          proposal: {
            can_apply: !same,
            state: same ? "SAME_AS_ACTIVE" : "NEW_REVISION",
            reason: same ? "현재 활성 계획과 동일합니다." : null,
            analysis_revision_id: same ? "rev-p004-1" : "rev-p004-2",
            market_date: "2026-10-21",
            reference_price: "105", stop_price: proposalStop,
            target1_price: proposalTarget1, target2_price: proposalTarget2,
          },
        }],
      };
    },
  };
  return state;
}

async function setup(page, mode) {
  const state = createFixture(mode);
  page.on("pageerror", e => state.pageErrors.push(String(e)));
  page.on("console", m => {
    if (m.type() === "error") state.pageErrors.push(m.text());
  });
  await page.route("**/*", route => {
    const url = route.request().url();
    if (!url.startsWith(host + "/") && !url.startsWith("data:")) {
      state.violations.push(url);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    state.calls.push({path, method});
    const ok = (body, status=200) => route.fulfill({
      status, contentType: "application/json",
      headers: {"cache-control": "no-store"},
      body: JSON.stringify(body),
    });
    if (method === "GET" && path === "/api/holdings/stocks/stock-p004/decision-support")
      return ok(state.decisionView());
    if (method === "GET" && path === "/api/holdings/stocks/stock-p004/management")
      return ok(state.managementView());
    if (method === "POST" && path === "/api/holdings/positions/position-p004/decisions/evaluate")
      return ok(state.evaluate());
    if (method === "POST" && path === "/api/holdings/decisions/decision-p004-old/apply-plan") {
      if (mode !== "new-plan" || state.decision.stale || state.applied) {
        state.violations.push("blocked non-current apply");
        return ok({detail: "HOLD_DECISION_STALE"}, 409);
      }
      return ok(state.apply());
    }
    state.violations.push("unexpected: " + method + " " + path);
    return ok({detail: "Blocked by synthetic P0-04 UAT"}, 503);
  });
  await page.goto("/p004-test.html");
  await expect(page.locator("#holdings-decision-panel")).toBeVisible();
  return state;
}

function assertNoUnexpectedCalls(state) {
  expect(state.violations).toEqual([]);
  expect(state.pageErrors).toEqual([]);
  expect(state.ledgerEventCount).toBe(1);
}

test("STALE ACTIVE_PLAN_CHANGED -> fresh decision -> SAME_AS_ACTIVE; no redundant apply", async ({page}) => {
  const state = await setup(page, "stale");
  await expect(page.getByRole("button", {name: "최신 판단 다시 만들기"})).toBeVisible();
  await expect(page.getByText("이 판단이 참조한 활성 관리 계획이 현재 계획과 다릅니다. 기존 계획을 확인하고 판단만 다시 생성하세요.")).toBeVisible();
  await expect(page.getByRole("button", {name: "새 분석 계획 비교"})).toHaveCount(0);
  await page.getByRole("button", {name: "최신 판단 다시 만들기"}).click();
  await expect(page.getByText("현재 적용 계획을 유지할 수 있습니다.")).toBeVisible();
  await expect(page.getByRole("button", {name: "새 분석 계획 비교"})).toHaveCount(0);
  expect(state.calls.filter(x => x.method === "POST" && x.path.endsWith("/apply-plan"))).toHaveLength(0);
  expect(state.calls.filter(x => x.method === "POST" && x.path.endsWith("/decisions/evaluate"))).toHaveLength(1);
  expect(state.plan.version).toBe(1);
  await page.reload();
  await expect(page.getByText("현재 적용 계획을 유지할 수 있습니다.")).toBeVisible();
  assertNoUnexpectedCalls(state);
});

test("new analysis requires compare -> cancel -> compare -> explicit apply -> persisted reread", async ({page}) => {
  const state = await setup(page, "new-plan");
  await expect(page.getByRole("button", {name: "이 가격으로 관리 계획 적용"})).toHaveCount(0);
  const compare = page.getByRole("button", {name: "새 분석 계획 비교"});
  await compare.click();
  await expect(page.getByRole("group", {name: "새 관리 계획 적용 확인"})).toContainText("90원 → 95원");
  await expect(page.getByRole("group", {name: "새 관리 계획 적용 확인"})).toContainText("120원 → 125원");
  await page.getByRole("button", {name: "취소"}).click();
  await expect(page.getByRole("button", {name: "이 가격으로 관리 계획 적용"})).toHaveCount(0);
  expect(state.calls.filter(x => x.path.endsWith("/apply-plan"))).toHaveLength(0);
  await compare.click();
  await page.getByRole("button", {name: "이 가격으로 관리 계획 적용"}).click();
  await expect(page.getByText("새 분석의 관리 계획을 적용했습니다. 실제 매수·매도 거래는 발생하지 않았습니다.")).toBeVisible();
  expect(state.plan.version).toBe(2);
  expect(state.plan.stop_price).toBe("95");
  expect(state.applied).toBe(true);
  expect(state.calls.filter(x => x.path.endsWith("/apply-plan"))).toHaveLength(1);
  await expect(page.getByRole("button", {name: "새 분석 계획 비교"})).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", {name: "최신 판단 다시 만들기"})).toBeVisible();
  await expect(page.getByRole("button", {name: "이 가격으로 관리 계획 적용"})).toHaveCount(0);
  assertNoUnexpectedCalls(state);
});

test("changed proposal invalidates previously confirmed prices before POST", async ({page}) => {
  const state = await setup(page, "new-plan");
  await page.getByRole("button", {name: "새 분석 계획 비교"}).click();
  await expect(page.getByRole("button", {name: "이 가격으로 관리 계획 적용"})).toBeVisible();
  state.rotateProposal();
  await page.getByRole("button", {name: "테스트 데이터 재조회"}).click();
  await expect(page.getByRole("button", {name: "이 가격으로 관리 계획 적용"})).toHaveCount(0);
  expect(state.calls.filter(x => x.path.endsWith("/apply-plan"))).toHaveLength(0);
  await page.getByRole("button", {name: "새 분석 계획 비교"}).click();
  await expect(page.getByRole("group", {name: "새 관리 계획 적용 확인"})).toContainText("90원 → 96원");
  assertNoUnexpectedCalls(state);
});


test("UX-03 holding status failure is not absence and real position values start blank",async({page})=>{
  let fail=true;
  const writes=[],unexpected=[];
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(req.method()!=="GET")writes.push(path);
    if(path==="/api/holdings/stocks"&&req.method()==="GET")
      return route.fulfill({status:fail?503:200,contentType:"application/json",body:JSON.stringify(fail?{detail:"합성 조회 실패"}:[])});
    unexpected.push(path);
    return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({detail:"blocked"})});
  });
  await page.goto("/p004-test.html?ux03=1");
  const panel=page.getByRole("region",{name:"내 종목 상태"});
  await expect(panel.getByRole("alert")).toContainText("미등록으로 판단하지 않습니다");
  await expect(panel.getByText("내 종목에 등록되지 않음",{exact:true})).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"기존 보유 등록"})).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"관심종목에 추가"})).toHaveCount(0);
  fail=false;
  await panel.getByRole("button",{name:"내 종목 상태 다시 확인"}).click();
  await expect(panel.getByText("내 종목에 등록되지 않음",{exact:true})).toBeVisible();
  await panel.getByRole("button",{name:"기존 보유 등록",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"기존 보유 등록"});
  await expect(dialog.getByRole("textbox",{name:"보유 수량",exact:true})).toHaveValue("");
  await expect(dialog.getByRole("textbox",{name:"평균단가",exact:true})).toHaveValue("");
  await expect(dialog.getByText("최근 확정 종가 52,500원은 참고값입니다.",{exact:false})).toBeVisible();
  const submit=dialog.getByRole("button",{name:"기존 보유 등록",exact:true});
  await expect(submit).toBeDisabled();
  await dialog.getByRole("textbox",{name:"보유 수량",exact:true}).fill("10");
  await expect(submit).toBeDisabled();
  await dialog.getByRole("textbox",{name:"평균단가",exact:true}).fill("42000");
  await expect(submit).toBeEnabled();
  await dialog.getByRole("button",{name:"취소",exact:true}).click();
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});


test("UX-04 feedback never displays a previous cohort's report on another cohort",async({page})=>{
  const base="/api/simulation/feedback",writes=[],unexpected=[];
  let listFails=true, reportBValid=false;
  const cohorts=["a","b"].map(id=>({id,name:"비교 묶음 "+id,member_count:10,included_count:8,status:"READY"}));
  const metric=(n,average_pct)=>({sample_count:n,average_pct,median_pct:average_pct});
  const report=id=>({id:"report-"+id,cohort_id:id,status:"READY",summary:{
    cohort_id:id,evidence_state:"SAMPLE_SIZE_POLICY_UNDEFINED",
    counts:{member_count:10,included_count:8,excluded_count:2,comparison_group_count:1,metric_sample_count:3},
    comparison:{groups:[{comparison_key:id,comparison_dimensions:{origin_kind:"OBSERVATION",market:"KOSPI",strategy:id},
      member_count:8,maturity:{CENSORED:1},metrics:{return_5d:metric(6,1.23),return_10d:metric(4,0),return_20d:metric(3,id==="a"?12.34:4.56),realized_net_return:metric(0,null),censored_mark_return:metric(1,-2.5)}}]},
    exclusion_reasons:{}
  }});
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const reply=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    if(req.method()!=="GET"){writes.push(path);return reply({detail:"blocked"},405);}
    if(path===base+"/cohorts")return listFails?reply({detail:"합성 조회 실패"},503):reply(cohorts);
    const id=path.split("/").at(-1);
    if(path.startsWith(base+"/cohorts/"))return reply({...cohorts.find(x=>x.id===id),sources:[],members:[],reports:[{id:"report-"+id}]});
    if(path===base+"/reports/report-a")return reply(report("a"));
    if(path===base+"/reports/report-b")return reply(report(reportBValid?"b":"a"));
    unexpected.push(path);return reply({detail:"blocked"},503);
  });
  await page.goto("/p004-test.html?ux04=feedback");
  const panel=page.getByRole("region",{name:"성과 근거 비교"});
  await expect(panel.getByRole("alert")).toContainText("목록 조회 실패");
  await expect(panel.getByText("아직 저장된 cohort가 없습니다.")).toHaveCount(0);
  listFails=false;
  await panel.getByRole("button",{name:"목록 새로고침"}).click();
  await panel.getByRole("button",{name:/비교 묶음 a/}).click();
  const table=panel.getByRole("region",{name:"그룹별 성과 비교 표"});
  await expect(table).toContainText("+12.34%");
  await expect(table).toContainText("3 / 8건");
  await panel.getByRole("button",{name:/비교 묶음 b/}).click();
  await expect(panel.getByRole("alert")).toContainText("보고서 조회 실패");
  await expect(table).toHaveCount(0);
  await expect(panel.getByText("+12.34%",{exact:false})).toHaveCount(0);
  reportBValid=true;
  await panel.getByRole("button",{name:"저장 보고서 다시 조회"}).click();
  await expect(table).toContainText("+4.56%");
  await expect(table).toContainText("0 / 8건");
  await expect(table.getByText("집계 표본 없음",{exact:true})).toBeVisible();
  const builder=panel.locator(".sim-feedback-builder-disclosure");
  await expect(builder).not.toHaveAttribute("open","");
  expect(await table.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector(".sim-feedback-builder-disclosure")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await table.getByText("관측 기간·상태 상세",{exact:true}).click();
  await expect(table).toContainText("6 / 8건");
  await expect(table).toContainText("+0.00%");
  await expect(table).toContainText("4 / 8건");
  await expect(table).toContainText("-2.50%");
  for(const theme of ["light","dark"]){
    await page.locator("html").evaluate((el,theme)=>el.setAttribute("data-theme",theme),theme);
    for(const width of [1920,1440,1280,1024,768,390]){
      await page.setViewportSize({width,height:900});
      const actual=await panel.locator(".sim-feedback-detail").evaluate(el=>el.clientWidth-parseFloat(getComputedStyle(el).paddingLeft)-parseFloat(getComputedStyle(el).paddingRight));
      const layout=await table.evaluate(el=>({overflow:el.scrollWidth-el.clientWidth,actual:el.clientWidth,table:el.querySelector("table").getBoundingClientRect().width,header:el.querySelector("thead").getBoundingClientRect().width,offenders:[...el.querySelectorAll("tbody *")].filter(n=>n.getBoundingClientRect().right>el.getBoundingClientRect().right+2).map(n=>n.tagName+":"+n.className).slice(0,12)}));
      if(actual<=1000){
        expect(layout.overflow,theme+" "+width+" "+JSON.stringify(layout)).toBeLessThanOrEqual(2);
        for(const cell of await table.locator("tbody td").all()){
          const fits=await cell.evaluate(el=>{const b=el.getBoundingClientRect(),p=el.closest(".sim-breakdown-scroll").getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1;});
          expect(fits).toBe(true);
        }
      }
      await table.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("ux-r05-feedback-"+theme+"-"+width+".png"),animations:"disabled"});
    }
  }
  await builder.locator("summary").click();
  await expect(builder.getByLabel("비교 묶음 이름")).toBeVisible();
  await expect(builder.getByRole("button",{name:"Scanner Tracking 전체 추가"})).toBeVisible();
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});


test("UX-04 prospective distinguishes unavailable evidence from confirmed zero",async({page})=>{
  const base="/api/simulation/prospective",writes=[],unexpected=[];
  let fail=true;
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const reply=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    if(req.method()!=="GET"){writes.push(path);return reply({detail:"blocked"},405);}
    if(path===base+"/status")return fail?reply({detail:"합성 조회 실패"},503):reply({sample_count:0,capture_counts:{}});
    if([base+"/captures",base+"/protocols",base+"/evaluation-runs"].includes(path))return reply([]);
    unexpected.push(path);return reply({detail:"blocked"},503);
  });
  await page.goto("/p004-test.html?ux04=prospective");
  const panel=page.locator(".sim-prospective");
  await expect(panel.getByRole("alert")).toContainText("평가 자료 조회 실패");
  await expect(panel.locator(".sim-prospective-status strong").first()).toHaveText("—건");
  await expect(panel.getByText("아직 시간 분리 평가 결과가 없습니다.")).toHaveCount(0);
  fail=false;
  await panel.getByRole("button",{name:"새로고침",exact:true}).click();
  await expect(panel.locator(".sim-prospective-status strong").first()).toHaveText("0건");
  await expect(panel.getByText("아직 시간 분리 평가 결과가 없습니다.")).toBeVisible();
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});


test("UX-05 walk-forward calendar conflicts remain separate from actual performance",async({page})=>{
  const writes=[],unexpected=[];
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()!=="GET")writes.push(path);
    if(path!=="/api/simulation/strategy-governance/research-manifests/research-test/walk-forward")unexpected.push(path);
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({
      status:"CALENDAR_UNRESOLVED",manifest_id:"research-test",manifest_hash:"manifest-test",plan_hash:"plan-test",baseline_matches:true,
      as_of_eod:"2026-12-02",development_status:"CALENDAR_UNRESOLVED",minimum_signal_days:20,
      development_calendar:{common_session_count:10,unresolved:{KOSPI:["2026-11-11"]},conflicts:["2026-11-12"]},
      folds:[],holdout:{start:"2026-12-01",end:"2026-12-31",status:"AWAITING_FUTURE_PERIOD",window:null,
        calendar:{common_session_count:2,unresolved:{KOSDAQ:["2026-12-02"]},conflicts:[]}},
      actual_eligible_signal_days:null,performance:null,comparison_status:"NOT_RUN",production_change_allowed:false
    })});
  });
  await page.goto("/p004-test.html?ux05=1");
  const panel=page.getByRole("region",{name:"Walk-forward 검증 구간"});
  await expect(panel.getByText("실제 성과 비교 미실행 · 운영 변경 불가")).toHaveCount(0);
  await panel.getByRole("button",{name:"검증 구간 확인"}).click();
  await expect(panel.getByRole("status")).toContainText("실제 성과 비교 미실행 · 운영 변경 불가");
  await expect(panel).toContainText("공통 거래일 10일 · 충돌 1건");
  await expect(panel.getByRole("status")).toContainText("미확인·충돌 거래일을 먼저 확인하세요.");
  await expect(panel).toContainText("KOSDAQ 미확인 거래일 1건");
  await panel.getByText("미확인·충돌 날짜 보기",{exact:true}).first().click();
  await expect(panel.getByText("충돌: 2026-11-12")).toBeVisible();
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});


test("UX-R05 prospective completed evidence keeps maturity, empty metrics and execution status separate",async({page})=>{
  const base="/api/simulation/prospective",writes=[],unexpected=[];
  const run={id:"r05-prospective",protocol_id:"protocol-synthetic",status:"COMPLETED",source_sample_count:10,mature_count:4,immature_count:3,purged_count:2,excluded_count:1,completed_at:"2026-12-02T16:00:00+09:00"};
  const metric=(sample_count,average_pct)=>({sample_count,average_pct,median_pct:average_pct});
  const summary={evidence_state:"SAMPLE_SIZE_POLICY_UNDEFINED",candidate_observation:{"5d":metric(7,1.25),"10d":metric(4,0),"20d":metric(0,null)},virtual_execution:{realized_net_return:metric(0,null),censored_mark_return:metric(2,-1.25),censored_is_realized_return:false},strategy_breakdown:[{strategy:"합성 전략",sample_count:10,mature_count:4,return_20d:metric(0,null),realized_net_return:metric(0,null),execution_status:{CENSORED:2,NOT_EXECUTED:3}}]};
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const reply=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    if(req.method()!=="GET"){writes.push(path);return reply({detail:"blocked"},405);}
    if(path===base+"/status")return reply({sample_count:10,capture_counts:{COMPLETE:1}});
    if([base+"/captures",base+"/protocols"].includes(path))return reply([]);
    if(path===base+"/evaluation-runs")return reply([run]);
    if(path===base+"/evaluation-runs/"+run.id)return reply({run,report:{id:"r05-prospective-report",evaluation_run_id:run.id,summary},protocol:null,units:[]});
    if(path==="/api/simulation/strategy-governance/evidence/eligibility")return reply({strategies:[]});
    unexpected.push(path);return reply({detail:"blocked"},503);
  });
  await page.goto("/p004-test.html?ux04=prospective");
  const result=page.locator(".sim-prospective-result");
  await expect(result).toContainText("저장된 평가 결과");
  await expect(result).toContainText("4 / 10건");
  const metrics=result.locator(".sim-prospective-metrics > div");
  await expect(metrics.nth(0)).toContainText("7 / 전체 10건");
  await expect(metrics.nth(1)).toContainText("+0.00%");
  await expect(metrics.nth(2)).toContainText("집계 표본 없음");
  await expect(metrics.nth(2).locator("strong")).toHaveText("—");
  await expect(metrics.nth(3).locator("strong")).toHaveText("—");
  await expect(result).toContainText("관측 성숙은 가상 체결을 의미하지 않습니다.");
  const evidence=result.locator(".sim-prospective-execution-evidence");
  await evidence.locator("summary").click();
  await expect(evidence).toContainText("NOT_EXECUTED 3건");
  await expect(evidence).toContainText("CENSORED 2건");
  await expect(evidence).toContainText("-1.25%");
  await page.setViewportSize({width:390,height:900});
  expect(await result.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r05-prospective-completed-390.png"),animations:"disabled"});
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});


test("UX-R05 VAL.2 keeps closed, censored and non-executed denominators separate",async({page})=>{
  const base="/api/simulation/feedback",writes=[],unexpected=[];
  const metric=(sample_count,average_pct)=>({sample_count,average_pct,median_pct:average_pct});
  const group=(key,member_count,maturity,realized,censored)=>({comparison_key:key,comparison_dimensions:{origin_kind:"VIRTUAL_EXECUTION",market:"KOSPI",strategy:"pullback",exit_policy_token:key},member_count,source_types:{EXECUTION:member_count},maturity,metrics:{return_5d:metric(0,null),return_10d:metric(0,null),return_20d:metric(0,null),realized_net_return:realized,censored_mark_return:censored},censored_is_realized_return:false});
  const groups=[group("POLICY-A",5,{MATURE_REALIZED:2,CENSORED:1,NON_EXECUTED:2},metric(2,0),metric(1,-3.25)),group("POLICY-B",3,{CENSORED:1,NON_EXECUTED:1,IMMATURE:1},metric(0,null),metric(1,4.2))];
  const cohort={id:"val2",name:"VAL.2 비교",status:"READY",member_count:8,included_count:8,sources:[],members:Array.from({length:8},(_,i)=>({id:String(i),inclusion_status:"INCLUDED"})),reports:[{id:"report-val2"}]};
  const report={id:"report-val2",cohort_id:"val2",status:"READY",summary:{cohort_id:"val2",evidence_state:"SAMPLE_SIZE_POLICY_UNDEFINED",counts:{member_count:8,included_count:8,excluded_count:0,comparison_group_count:2,metric_sample_count:2},comparison:{groups,cross_group_aggregation_allowed:false},exclusion_reasons:{},performance_conclusion_allowed:false}};
  await page.route("**/*",route=>{
    const url=route.request().url();
    if(!url.startsWith(host+"/")&&!url.startsWith("data:")){unexpected.push(url);return route.abort("blockedbyclient");}
    return route.continue();
  });
  await page.route("**/api/**",route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const reply=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    if(req.method()!=="GET"){writes.push(path);return reply({detail:"blocked"},405);}
    if(path===base+"/cohorts")return reply([cohort]);
    if(path===base+"/cohorts/val2")return reply(cohort);
    if(path===base+"/reports/report-val2")return reply(report);
    unexpected.push(path);return reply({detail:"blocked"},503);
  });
  await page.goto("/p004-test.html?ux04=feedback");
  const panel=page.getByRole("region",{name:"성과 근거 비교"});
  await panel.getByRole("button",{name:/VAL.2 비교/}).click();
  const table=panel.getByRole("region",{name:"그룹별 성과 비교 표"});
  const a=table.locator("tbody tr").filter({hasText:"POLICY-A"}),b=table.locator("tbody tr").filter({hasText:"POLICY-B"});
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(a.locator(".sim-feedback-execution-counts")).toContainText("종료 2 / 5건");
  await expect(a.locator(".sim-feedback-execution-counts")).toContainText("미실행 등 2건");
  await expect(a.locator("td[data-label='가상 실행 종료 수익']")).toContainText("+0.00%");
  await expect(a.locator("td[data-label='가상 실행 종료 수익']")).toContainText("2 / 5건");
  await expect(b.locator(".sim-feedback-execution-counts")).toContainText("종료 0 / 3건");
  await expect(b.locator(".sim-feedback-execution-counts")).toContainText("진행 중 1건");
  await expect(b.locator("td[data-label='가상 실행 종료 수익']")).toContainText("집계 표본 없음");
  await expect(b.locator("td[data-label='가상 실행 종료 수익']")).not.toContainText("0.00%");
  await a.getByText("관측 기간·상태 상세",{exact:true}).click();
  await expect(a).toContainText("-3.25%");
  await expect(a).toContainText("1 / 5건");
  await page.setViewportSize({width:390,height:900});
  expect(await table.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  await a.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("ux-r05-val2-mobile.png"),animations:"disabled"});
  expect(writes).toEqual([]);
  expect(unexpected).toEqual([]);
});
