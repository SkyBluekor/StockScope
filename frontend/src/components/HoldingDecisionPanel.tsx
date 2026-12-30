import {readBudget} from "../services/seedPlan";
import { useEffect, useMemo, useState } from "react";
import TabIcon from "./TabIcon";
import {
  applyHoldingDecisionPlan,
  evaluateHoldingDecision, planReviews, type PlanReviewResult,
  resolveHoldingDecision,
  type HoldingDecisionAction,
  type HoldingDecisionRecord,
  type HoldingDecisionSupportResponse,
  type HoldingPosition,
  type HoldingManagementResponse,
  type HoldingWorkspaceSourceStatus,
  type HoldingWorkspaceContext,
} from "../services/holdingsApi";
import { holdingPlanReview, type HoldingPlanReview } from "./holdingPlanReview";

type Props = {
  positions: HoldingPosition[];
  data: HoldingDecisionSupportResponse | null;
  management: HoldingManagementResponse | null;
  status?: HoldingWorkspaceSourceStatus;
  loading?: boolean;
  compact?: boolean;
  guidance?: {priority:number;title:string;reason:string} | null;
  price?: string;
  onPrepare?: (position:HoldingPosition)=>Promise<boolean>;
  onContextChanged?: () => Promise<HoldingWorkspaceContext | void> | void;
  onPlanChanged?: () => Promise<void> | void;
};

const actionLabel: Record<string, string> = {
  HOLD: "현재 계획 유지",
  ADD: "추가매수",
  REDUCE: "일부 축소",
  TAKE_PROFIT: "이익 실현",
  STOP: "손절 기준 대응",
  EXIT: "전량 종료 검토",
};

function dateText(value: string | null | undefined) {
  if (!value) return "-";
  return value.slice(0, 10).replace(/-/g, ".");
}

function money(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(number)}원`;
}

function hasLimitation(decision: HoldingDecisionRecord, code: string) {
  return decision.limitations.some((item) => item.code === code);
}

function decisionNeedText(decision: HoldingDecisionRecord) {
  if (hasLimitation(decision, "ANALYSIS_UNAVAILABLE")) {
    return {
      title: "최신 분석이 필요합니다.",
      summary: "확정 EOD 가격은 있지만 이 보유분에 연결할 최신 분석이 없습니다. 종목 분석을 갱신한 뒤 현재 판단을 다시 확인하세요.",
    };
  }
  if (hasLimitation(decision, "VALUATION_UNAVAILABLE")) {
    return {
      title: "확정 EOD 가격을 확인할 수 없습니다.",
      summary: "가격을 임의로 추정하지 않습니다. 확정 시장 데이터가 준비된 뒤 현재 판단을 다시 확인하세요.",
    };
  }
  if (
    decision.source_analysis_revision_id
    && decision.source_active_plan_id == null
    && decision.evidence.new_plan_horizon_activatable === false
  ) {
    return {
      title: "첫 관리 계획을 아직 적용할 수 없습니다.",
      summary: "최신 분석은 있지만 현재 Horizon 정책이 계획 적용 단계까지 승인되지 않았습니다. 기존 보유 원장은 그대로 유지됩니다.",
    };
  }
  if (
    decision.source_analysis_revision_id
    && decision.source_active_plan_id == null
  ) {
    return {
      title: "첫 관리 계획을 검토하세요.",
      summary: "최신 분석은 준비됐지만 아직 이 보유분에 적용한 손절·목표 계획이 없습니다. 계획을 적용하기 전까지 기존 원장은 바뀌지 않습니다.",
    };
  }
  return null;
}

function statusTitle(decision: HoldingDecisionRecord) {
  const effective = decision.effective_status ?? (decision.stale ? "STALE" : decision.status);
  if (effective === "STALE") return "보유 상태가 바뀌어 다시 판단해야 합니다.";
  const need = decisionNeedText(decision);
  if (need) return need.title;
  if (decision.status === "INSUFFICIENT_DATA") return "아직 판단할 자료가 충분하지 않습니다.";
  if (decision.status === "CONFLICT") return "새 분석과 현재 계획이 충돌합니다.";
  if (decision.status === "DEFERRED") return "현재 판단을 보류합니다.";
  if (decision.primary_action === "STOP") return "손절 기준을 확인할 시점입니다.";
  if (decision.primary_action === "TAKE_PROFIT") return "목표 구간에 도달해 이익 실현을 검토합니다.";
  if (decision.primary_action === "HOLD") return "현재 적용 계획을 유지할 수 있습니다.";
  return "보유 선택지를 검토하세요.";
}

function statusSummary(decision: HoldingDecisionRecord) {
  if (decision.stale) {
    if (decision.stale_reasons?.length === 1 && decision.stale_reasons[0] === "ACTIVE_PLAN_CHANGED") {
      return "이 판단이 참조한 활성 관리 계획이 현재 계획과 다릅니다. 기존 계획을 확인하고 판단만 다시 생성하세요.";
    }
    return "수량·평단·분석·적용 계획·확정 EOD 중 하나가 판단 생성 이후 바뀌었습니다.";
  }
  const need = decisionNeedText(decision);
  if (need) return need.summary;
  if (decision.status === "CONFLICT") {
    return "새 분석을 그대로 적용하면 기존 위험 기준을 느슨하게 만들 수 있어 자동 적용을 차단했습니다.";
  }
  if (decision.status === "INSUFFICIENT_DATA") {
    return "자료 부족을 HOLD로 바꾸지 않습니다. 최신 확정 EOD와 분석 근거를 확인한 뒤 다시 판단합니다.";
  }
  if (decision.primary_action === "STOP") {
    return "현재 확정 EOD가 이미 적용 중인 손절 가격 이하입니다. StockScope는 주문을 실행하지 않습니다.";
  }
  if (decision.primary_action === "TAKE_PROFIT") {
    return "적용 중인 목표가에 도달했습니다. 남은 수량을 확인하세요.";
  }
  if (decision.primary_action === "HOLD") {
    return "현재 확정 EOD는 적용 중인 손절·목표 범위 안에 있습니다.";
  }
  return "보유 상태와 적용 계획을 기준으로 가능한 선택지를 정리했습니다.";
}

function optionTone(state: string) {
  if (state === "AVAILABLE") return "available";
  if (state === "BLOCKED") return "blocked";
  if (state === "REVIEW" || state === "MANUAL_REVIEW") return "review";
  return "muted";
}

function optionStateText(state: string) {
  if (state === "AVAILABLE") return "현재 검토 가능";
  if (state === "BLOCKED") return "정책상 차단";
  if (state === "REVIEW") return "사용자 검토";
  if (state === "MANUAL_REVIEW") return "직접 검토";
  if (state === "DEFERRED") return "판단 보류";
  return state;
}

type Exit = {pnl:string;reason:string};
type Comparison = {n:number;old:Exit;new:Exit;hold:Exit;next_open:Exit};
function PlanComparison({id,review}:{id:string;review:string}){
  const [rows,setRows]=useState<Comparison[]>();
  const [failed,setFailed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [slip,setSlip]=useState("5");
  async function load(){
    setBusy(true); setFailed(false);
    try{
      const response=await fetch("/api/holdings/positions/"+encodeURIComponent(id)+"/reviews/"+
        encodeURIComponent(review)+"/comparison?slip_bps="+Number(slip),{cache:"no-store"});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(!Array.isArray(data.rows))throw Error();
      setRows(data.rows);
    }catch{setFailed(true);}finally{setBusy(false);}
  }
  return <details><summary>변경 전후 모의 비교</summary>
    <small>다음 거래일부터 종가로 손절·1차 목표 확인 후 다음 시가 전량 매도 가정. 미도달 시 기간 마지막 시가 기준.</small>
    <label>매도 슬리피지(0.01% 단위) <input type="number" min="0" max="1000" value={slip}
      disabled={busy} onChange={e=>{setSlip(e.target.value);setRows(undefined);}}/></label>
    <button disabled={busy||!/^\d+$/.test(slip)||Number(slip)>1000} onClick={()=>void load()}>성과 확인</button>
    {failed?"저장 시세 확인 필요":rows?.length===0?"이후 확정 일봉 부족":rows?.map(r=>
      <p key={r.n}>{r.n}일 · 이전 {money(r.old.pnl)} ({r.old.reason}) → 적용 {money(r.new.pnl)} ({r.new.reason})
        <small> · 계속 보유 {money(r.hold.pnl)} · 다음 시가 매도 {money(r.next_open.pnl)}</small></p>)}
  </details>;
}

export default function HoldingDecisionPanel({
  positions,
  data,
  management,
  status,
  loading = false,
  compact, guidance, price, onPrepare, onContextChanged,
  onPlanChanged,
}: Props) {
  const [busyPositionId, setBusyPositionId] = useState<string | null>(null);
  const [pendingPlanReview, setPendingPlanReview] = useState<{ positionId: string; key: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const migrationRequired = status?.status === "MIGRATION_REQUIRED";

  const byPosition = useMemo(() => {
    const map = new Map<string, HoldingDecisionRecord | null>();
    for (const item of data?.positions ?? []) map.set(item.position_id, item.decision);
    return map;
  }, [data]);

  const [log,setLog]=useState<PlanReviewResult[]>([]);
  const id=positions[0]?.position_id;
  useEffect(()=>{
    if (!id || !onPrepare || compact) return;
    const ctrl=new AbortController();
    planReviews(id,ctrl.signal).then(({reviews})=>{
      if (!ctrl.signal.aborted && Array.isArray(reviews)) setLog(old=>old.length?old:reviews);
    }).catch(()=>{});
    return ()=>ctrl.abort();
  },[id,compact]);
  async function evaluate(position: HoldingPosition, change?:{restore?:string|null; approval?:string|null}) {
    const positionId=position.position_id;
    if (busyPositionId !== null) return;
    setPendingPlanReview(null);
    setBusyPositionId(positionId);
    setMessage(null);
    setError(null);
    try {
      if (onPrepare && !change && !await onPrepare(position)) {
        setError("분석 또는 보유 정보 갱신 실패 · 기존 계획 유지");
        return;
      }
      const {decision,review:result} = await evaluateHoldingDecision(positionId,onPrepare ? {fee:readBudget().fee,...change} : undefined);
      if(result) setLog(rows=>[result,...rows].slice(0,20));
      const context=await onContextChanged?.();
      if (!onPrepare) {
        setMessage(decision.reused ? "판단 기준 동일 · 계획 유지" : "종가 판단 갱신 완료");
        return;
      }
      const row=context?.positions.find(p=>p.position.position_id===positionId);
      if (result) {
        if (!row || (row.management?.active_plan?.plan_id??null)!==result.plan_id)
          setError("계획 저장 결과 확인 필요 · 다시 조회해 주세요.");
        return;
      }
      if (!row?.decision || row.decision.decision_id!==decision.decision_id || row.decision.stale) {
        setError("최신 판단과 저장 기록이 달라요. 다시 확인해 주세요.");
        return;
      }
      const review=holdingPlanReview(row.decision,row.management);
      if (review) {
        setPendingPlanReview({positionId,key:review.key});
        setMessage("새 계획 준비 완료 · 아래 가격 확인 후 적용");
      } else {
        const evidence=row.decision.evidence;
        const reason=evidence.proposal_conflict==="STOP_LOOSENING_BLOCKED" ? "새 손절가가 더 낮아 변경 차단"
          : evidence.proposal_conflict ? "기존 계획과 충돌"
          : !evidence.proposal_ready ? "새 계획에 쓸 분석 또는 종가 부족"
          : !evidence.new_plan_horizon_activatable ? "현재 투자 기간은 계획 적용 미지원"
          : row.management?.proposal?.state==="SAME_AS_ACTIVE" ? "적용 중인 계획과 동일"
          : row.management?.proposal?.reason || "적용 가능한 변경 없음";
        setMessage((row.management?.active_plan ? "기존 계획 유지" : "계획 미적용")+" · "+reason);
      }
    } catch (evaluateError) {
      setError(evaluateError instanceof Error ? evaluateError.message : "현재 판단을 만들지 못했습니다.");
    } finally {
      setBusyPositionId(null);
    }
  }

  async function acknowledge(decision: HoldingDecisionRecord) {
    if (busyPositionId !== null) return;
    setPendingPlanReview(null);
    setBusyPositionId(decision.position_id);
    setMessage(null);
    setError(null);
    try {
      await resolveHoldingDecision(decision.decision_id, {
        resolution_type: decision.primary_action === "HOLD"
          ? "KEEP_CURRENT_PLAN"
          : "ACKNOWLEDGED",
        selected_action: decision.primary_action,
      });
      setMessage(
        decision.primary_action === "HOLD"
          ? "현재 적용 계획을 유지하기로 기록했습니다."
          : "현재 판단을 확인한 것으로 기록했습니다.",
      );
      await onContextChanged?.();
    } catch (resolveError) {
      setError(resolveError instanceof Error ? resolveError.message : "판단 확인을 저장하지 못했습니다.");
    } finally {
      setBusyPositionId(null);
    }
  }

  async function applyPlan(decision: HoldingDecisionRecord, review: HoldingPlanReview) {
    if (busyPositionId !== null) return;
    // Confirmation is scoped to the displayed decision and exact price proposal.
    if (pendingPlanReview?.positionId !== decision.position_id || pendingPlanReview.key !== review.key) return;
    setPendingPlanReview(null);
    setBusyPositionId(decision.position_id);
    setMessage(null);
    setError(null);
    try {
      await applyHoldingDecisionPlan(decision.decision_id, {
        selected_action: decision.primary_action,
        note: "보유 판단 화면에서 변경 가격을 확인한 뒤 새 분석 계획 명시 적용",
      });
    } catch (applyError) {
      setError(applyError instanceof Error ? applyError.message : "새 관리 계획을 적용하지 못했습니다.");
      setBusyPositionId(null);
      return;
    }
    setMessage("새 분석의 관리 계획을 적용했습니다. 실제 매수·매도 거래는 발생하지 않았습니다.");
    try {
      let evaluated=true;
      try { await onPlanChanged?.(); } catch { evaluated=false; }
      const context=await onContextChanged?.();
      if (onPrepare) {
        const row=context?.positions.find(p=>p.position.position_id===decision.position_id);
        const active=row?.management?.active_plan;
        if (!active || active.plan_id===decision.source_active_plan_id ||
            Number(active.stop_price)!==Number(review.nextStop) ||
            Number(active.target1_price)!==Number(review.nextTarget1) ||
            Number(active.target2_price)!==Number(review.nextTarget2)) {
          setMessage(null);
          setError("적용 요청 완료 · 저장된 가격 재확인 필요");
        } else {
          setMessage("계획 v"+active.version+" 적용 · 손절 "+money(active.stop_price)+" · 목표 "+money(active.target1_price));
          if (!evaluated || !row?.decision || row.decision.stale || row.decision.source_active_plan_id!==active.plan_id)
            setError("새 계획의 종가 판단을 다시 확인해 주세요.");
        }
      }
    } catch {
      setError("계획 적용은 완료됐지만 화면을 새로고침하지 못했습니다. 최신 보유 정보를 다시 확인하세요.");
    } finally {
      setBusyPositionId(null);
    }
  }

  if (positions.length === 0) return null;

  if (migrationRequired) {
    return (
      <section id="holdings-decision-panel" className="holding-decision-panel migration-required" aria-label="보유 판단">
        <div className="holding-decision-heading">
          <div>
            <span>보유 판단</span>
            <h3>판단 기록 기능 준비가 필요합니다.</h3>
            <p>기존 보유 원장과 관리 계획은 그대로 유지됩니다. P3-S1 migration 이후부터 새 판단 기록을 사용합니다.</p>
          </div>
        </div>
        <details className="holding-decision-technical">
          <summary>개발 환경 준비 명령 보기</summary>
          <code>python tools/data/migrate_holdings_decision_vnp3s1.py</code>
        </details>
      </section>
    );
  }

  const refresh = (position:HoldingPosition) => <button type="button" className="holdings-primary"
    disabled={loading || busyPositionId!==null} onClick={()=>void evaluate(position)}>
    <TabIcon name="improvement"/> {busyPositionId ? "확인 중…" : "판단 다시 하기"}
  </button>;
  if (compact) return <div className="portfolio-line holding-refresh">
    <small>현재가와 관리 계획 비교</small>{refresh(positions[0])}
  </div>;
  const position=positions[0];
  const active=management?.positions.find(item=>item.position_id===position.position_id)?.active_plan;
  const last=log[0];
  const matches=last && (active?.plan_id??null)===last.plan_id;
  return (
    <section id="holdings-decision-panel" className="holding-decision-panel" aria-label="보유 판단">
      {guidance ? <div className="holding-next" role="status" data-urgency={guidance.priority}>
        <div className="portfolio-line"><strong>{guidance.title}</strong>{refresh(position)}</div>
        <span>{guidance.reason}</span>
        <small>{Number(price)<Number(position.average_price)?"물타기":"추가 매수"} 보류 · 추가 진입 근거 미확인</small>
        {active && <div className="portfolio-tiles levels">
          <div><small>손절 · v{active.version}</small><strong>{money(active.stop_price)}</strong></div>
          <div><small>1차 목표</small><strong>{money(active.target1_price)}</strong></div>
          <div><small>2차 목표</small><strong>{money(active.target2_price)}</strong></div>
        </div>}
      </div> : <h3>관리 계획 선택</h3>}

      {loading && <div className="holding-decision-loading">저장된 판단을 확인하는 중입니다.</div>}
      {matches && <div className="holding-decision-message" role="status">
        <strong>{last.applied ? `계획 v${last.version} 적용` : active?"기존 계획 유지":"계획 미적용"}</strong> · {last.reason}
        <small> · {new Date(last.time).toLocaleString("ko-KR")}</small>
        {last.applied && last.before && last.candidate && <div>손절 {money(last.before.levels[0])} → {money(last.candidate.levels[0])}</div>}
        {last.approval && last.candidate && <div>손절 {money(last.before?.levels[0])} → {money(last.candidate.levels[0])}
          {" · "}손절 시 손익 {money(last.candidate.at_stop)} (왕복 {last.fee}%){" "}
          <button disabled={loading || !!busyPositionId} onClick={()=>void evaluate(position,{approval:last.approval,restore:last.restore})}>손절가 하향 승인</button></div>}
        {last.undo && !last.approval && <button disabled={loading || !!busyPositionId} onClick={()=>void evaluate(position,{restore:last.undo})}>이전 계획 복원</button>}
      </div>}
      {log.length>0 && <details><summary>판단 이력 · 예상 손익 비교</summary>
        {log.map((item,i)=><div key={item.id??i}>{new Date(item.time).toLocaleString("ko-KR")} · {item.reason} · 왕복 {item.fee}%
          {item.flow?.signal && <small> · 장중 미완성 일봉 · RSI {item.flow.signal.rsi?.toFixed(1)} · 20일선 {money(String(item.flow.signal.ma20))} · {item.flow.signal.risk[0]??"추가 위험 미감지"}</small>}
          {[item.before,item.candidate].map((v,j)=>v && <span key={j} style={{display:"block"}}>
            {j?"제안":"기존"} · 손절 시 {money(v.at_stop)} · 1차 도달 시 {money(v.at_target)} · 손익비 {v.reward_risk??"—"}
          </span>)}
          {item.applied && item.before && item.id && <PlanComparison id={id} review={item.id}/>}
        </div>)}
      </details>}
      {message && <div className="holding-decision-message">{message}</div>}
      {error && <div className="holding-decision-error">{error}</div>}

      {!loading && positions.map((position) => {
        const decision = byPosition.get(position.position_id) ?? null;
        const busy = busyPositionId !== null;

        const visibleOptions = decision?.alternatives.filter(
          (item) => item.state !== "NOT_TRIGGERED" && !(Number(position.quantity)===1 && item.action==="REDUCE"),
        ) ?? [];
        const hasApplicableAnalysis = Boolean(
          decision?.source_analysis_revision_id
          && (
            decision.source_active_plan_id == null
            || decision.evidence.latest_analysis_differs_from_active_plan
          ),
        );
        const positionManagement = management?.positions.find(
          (item) => item.position_id === position.position_id,
        ) ?? null;
        const review = holdingPlanReview(decision, positionManagement);
        const isReviewConfirmed = Boolean(
          review
          && pendingPlanReview?.positionId === position.position_id
          && pendingPlanReview.key === review.key,
        );

        return (
          <article className="holding-decision-position" key={position.position_id}>
            <div className="holding-decision-position-head">
              <div>
                <span>{position.account_name || (position.provider === "KIS" ? "한국투자증권" : "보유 기록")}</span>
                {decision ? (
                  <>
                    {guidance ? <details><summary>저장된 종가 판단 보기</summary>
                      <strong>{statusTitle(decision)}</strong><p>{statusSummary(decision)}</p></details>
                      : <><strong>{statusTitle(decision)}</strong><p>{statusSummary(decision)}</p></>}
                  </>
                ) : (
                  <>
                    <strong>새 계획은 ‘판단 다시 하기’에서 확인하세요.</strong>
                  </>
                )}
              </div>
              {!guidance && refresh(position)}
            </div>

            {decision && (
              <>
                <div className="holding-decision-basis">
                  <span>분석 기준</span>
                  <strong>{dateText(decision.valuation_market_date)} 종가 · {money(decision.valuation_price)}</strong>
                  {decision.source_active_plan_version != null
                    ? <small>적용 계획 v{decision.source_active_plan_version}</small>
                    : <small>현재 적용 계획 없음</small>}
                </div>

                <div className="holding-decision-actions">
                  {!isReviewConfirmed && !decision.stale && decision.status !== "INSUFFICIENT_DATA" && (
                    <button
                      type="button"
                      className="holdings-secondary-button"
                      disabled={busy}
                      onClick={() => void acknowledge(decision)}
                    >
                      {decision.primary_action === "HOLD" ? "현재 계획 유지 기록" : "이 판단 확인"}
                    </button>
                  )}
                  {review && !isReviewConfirmed && (
                    <button
                      type="button"
                      className="holdings-primary-button"
                      disabled={busy}
                      onClick={() => {
                        setPendingPlanReview({ positionId: position.position_id, key: review.key });
                        setMessage(null);
                        setError(null);
                      }}
                    >
                      새 분석 계획 비교
                    </button>
                  )}
                  {!message && hasApplicableAnalysis && !review && !decision.stale && (
                    <small>{positionManagement?.proposal?.reason ?? "분석과 관리 계획 정보가 일치하지 않아 적용할 수 없습니다. 최신 보유 정보를 확인하세요."}</small>
                  )}

                </div>

                {review && isReviewConfirmed && (
                  <div className="holding-decision-plan-review" role="group" aria-label="새 관리 계획 적용 확인">
                    <strong>적용할 손절·목표 가격을 확인하세요.</strong>
                    <p>분석 기준일 {dateText(review.proposalDate)} · {review.previousVersion == null
                      ? "첫 관리 계획 적용"
                      : `기존 계획 v${review.previousVersion} → 새 계획`}</p>
                    <div className="holding-decision-detail-grid">
                      <div><span>손절 기준</span><strong>{money(review.previousStop)} → {money(review.nextStop)}</strong></div>
                      <div><span>1차 목표</span><strong>{money(review.previousTarget1)} → {money(review.nextTarget1)}</strong></div>
                      <div><span>2차 목표</span><strong>{money(review.previousTarget2)} → {money(review.nextTarget2)}</strong></div>
                    </div>
                    <p>확정해도 실제 주문은 발생하지 않습니다. 기존 계획의 기준 가격이 교체됩니다.</p>
                    <div className="holding-decision-actions">
                      <button
                        type="button"
                        className="holdings-secondary-button"
                        disabled={busy}
                        onClick={() => setPendingPlanReview(null)}
                      >취소</button>
                      <button
                        type="button"
                        className="holdings-primary-button"
                        disabled={busy}
                        onClick={() => void applyPlan(decision, review)}
                      >이 가격으로 관리 계획 적용</button>
                    </div>
                  </div>
                )}

                {visibleOptions.length > 0 && (
                  <details className="holding-decision-technical"><summary>대응 선택지 {visibleOptions.length}개</summary>
                  <div className="holding-decision-options" aria-label="검토 가능한 선택지">
                    {visibleOptions.map((option) => (
                      <div
                        className={`holding-decision-option ${optionTone(option.state)}`}
                        key={option.action}
                      >
                        <div>
                          <strong>{actionLabel[option.action] ?? option.action}</strong>
                          <span>{optionStateText(option.state)}</span>
                        </div>
                        <p>{option.reason}</p>
                      </div>
                    ))}
                  </div></details>
                )}

                <details className="holding-decision-technical">
                  <summary>판단 근거 · 제한사항</summary>
                  <div className="holding-decision-detail-grid">
                    <div><span>상태</span><strong>{decision.effective_status ?? decision.status}</strong></div>
                    <div><span>분석 revision</span><strong>{decision.source_analysis_revision_id ? "연결됨" : "없음"}</strong></div>
                    <div><span>Horizon</span><strong>{decision.horizon_intent ?? "미지정"}</strong></div>
                    <div><span>판단 시각</span><strong>{dateText(decision.created_at)}</strong></div>
                  </div>
                  {decision.limitations.length > 0 && (
                    <ul>
                      {decision.limitations.map((item) => (
                        <li key={item.code}>{item.message}</li>
                      ))}
                    </ul>
                  )}
                  {decision.stale_reasons && decision.stale_reasons.length > 0 && (
                    <p>다시 판단이 필요한 이유: {decision.stale_reasons.join(", ")}</p>
                  )}
                </details>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
