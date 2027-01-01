import { useEffect, useMemo, useState } from "react";
import {
  createFeedbackCohort,
  createFeedbackReport,
  getFeedbackCohort,
  getFeedbackReport,
  listFeedbackCohorts,
  type FeedbackCohort,
  type FeedbackCohortListItem,
  type FeedbackReport,
  type FeedbackMetric,
  type FeedbackSelector,
  type FeedbackSourceType,
} from "../services/feedbackApi";
import { SimulationApiError } from "../services/simulationApi";
import { listProspectiveRuns, type ProspectiveRun } from "../services/prospectiveApi";
import FrozenEvaluationReference from "./FrozenEvaluationReference";

type Props = {
  selectedValidationId?: string | null;
};

function feedbackError(error: unknown) {
  if (error instanceof SimulationApiError) return error.message;
  return error instanceof Error ? error.message : "Feedback 정보를 처리하지 못했습니다.";
}

function count(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("ko-KR");
}

function pct(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function sourceLabel(value: FeedbackSourceType) {
  if (value === "TRACKING") return "Tracking 관찰";
  if (value === "VALIDATION") return "VAL.1 관찰";
  if (value === "EXECUTION") return "VAL.2 가상 실행";
  if (value === "PROSPECTIVE") return "실제 탐색 고정 평가";
  return "Backtest";
}

function evidenceStateLabel(value: string) {
  if (value === "INSUFFICIENT_EVIDENCE") return "비교할 근거 부족";
  if (value === "SAMPLE_SIZE_POLICY_UNDEFINED") return "표본 기준 미정 · 성능 결론 보류";
  return value;
}

function dimensionText(value: unknown) {
  if (value == null || value === "") return "미지정";
  return String(value);
}

function FeedbackMetricValue({ metric, total }: { metric?: FeedbackMetric; total: number }) {
  return <div className="sim-feedback-metric-value">
    <strong>{metric?.sample_count === 0 ? "—" : pct(metric?.average_pct)}</strong>
    <small>{count(metric?.sample_count)} / {count(total)}건</small>
    {metric?.sample_count === 0 && <small>집계 표본 없음</small>}
    {metric == null && <small>자료 미확인</small>}
  </div>;
}

export default function FeedbackPanel({ selectedValidationId }: Props) {
  const [cohorts, setCohorts] = useState<FeedbackCohortListItem[]>([]);
  const [listState, setListState] = useState<"loading"|"ready"|"error">("loading");
  const [listError, setListError] = useState<string|null>(null);
  const [reportError, setReportError] = useState<string|null>(null);
  const [selected, setSelected] = useState<FeedbackCohort | null>(null);
  const [report, setReport] = useState<FeedbackReport | null>(null);
  const [selectors, setSelectors] = useState<FeedbackSelector[]>([]);
  const [sourceType, setSourceType] = useState<FeedbackSourceType>("VALIDATION");
  const [prospectiveRuns,setProspectiveRuns] = useState<ProspectiveRun[]>([]);
  const [prospectiveError,setProspectiveError] = useState<string|null>(null);
  useEffect(()=>{
    if(sourceType!=="PROSPECTIVE")return;
    let alive=true;
    setProspectiveError(null);
    listProspectiveRuns().then(rows=>{if(alive)setProspectiveRuns(rows.filter(r=>r.status==="COMPLETED"))})
      .catch(error=>{if(alive){setProspectiveRuns([]);setProspectiveError(feedbackError(error));}});
    return()=>{alive=false};
  },[sourceType]);
  const [sourceId, setSourceId] = useState(selectedValidationId ?? "");
  const [name, setName] = useState("검증 근거 비교");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [migrationRequired, setMigrationRequired] = useState(false);

  useEffect(() => {
    if (selectedValidationId) {
      setSourceType("VALIDATION");
      setSourceId(selectedValidationId);
    }
  }, [selectedValidationId]);

  async function loadCohorts() {
    setListState("loading");
    setListError(null);
    try {
      const rows = await listFeedbackCohorts();
      if (!Array.isArray(rows)) throw new Error("비교 묶음 목록 응답 형식이 올바르지 않습니다.");
      setCohorts(rows);
      setListState("ready");
      setMigrationRequired(false);
    } catch (error) {
      if (error instanceof SimulationApiError && error.code === "FEEDBACK_MIGRATION_REQUIRED") {
        setMigrationRequired(true);
        setCohorts([]);
        return;
      }
      setListState("error");
      setListError(feedbackError(error));
    }
  }

  useEffect(() => {
    void loadCohorts();
  }, []);

  const selectorKeySet = useMemo(
    () => new Set(selectors.map((item) => `${item.source_type}:${item.source_id}`)),
    [selectors],
  );

  function addSelector(next: FeedbackSelector) {
    const source = {
      ...next,
      source_id: next.source_id.trim(),
    };
    if (!source.source_id) return;
    const key = `${source.source_type}:${source.source_id}`;
    if (selectorKeySet.has(key)) return;
    setSelectors((rows) => [...rows, source]);
  }

  async function chooseCohort(cohortId: string) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setReportError(null);
    setSelected(null);
    setReport(null);
    try {
      const detail = await getFeedbackCohort(cohortId);
      if (detail.id !== cohortId) throw new Error("선택한 비교 묶음과 응답 ID가 다릅니다.");
      setSelected(detail);
      const latest = detail.reports?.[0];
      if (latest) {
        try {
          const next = await getFeedbackReport(latest.id);
          if (next.id !== latest.id || next.cohort_id !== detail.id || next.summary.cohort_id !== detail.id)
            throw new Error("선택한 비교 묶음과 보고서 원본이 일치하지 않습니다.");
          setReport(next);
        } catch (error) {
          setReportError(feedbackError(error));
        }
      }
    } catch (error) {
      setMessage(feedbackError(error));
    } finally {
      setBusy(false);
    }
  }

  async function makeCohort() {
    if (selectors.length === 0) {
      setMessage("비교할 원본을 하나 이상 추가하세요.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const created = await createFeedbackCohort({
        client_request_id: crypto.randomUUID(),
        name: name.trim() || "검증 근거 비교",
        sources: selectors,
        filters: { purpose: "VN-P2-S1_FEEDBACK_COMPARISON" },
      });
      setSelected(created);
      setReport(null);
      setReportError(null);
      setSelectors([]);
      await loadCohorts();
    } catch (error) {
      setMessage(feedbackError(error));
    } finally {
      setBusy(false);
    }
  }

  async function makeReport() {
    if (!selected || busy) return;
    setBusy(true);
    setMessage(null);
    setReportError(null);
    try {
      const created = await createFeedbackReport(selected.id);
      if (created.cohort_id !== selected.id || created.summary.cohort_id !== selected.id)
        throw new Error("생성된 보고서와 선택한 비교 묶음이 일치하지 않습니다.");
      setReport(created);
      const detail = await getFeedbackCohort(selected.id);
      if (detail.id !== selected.id) throw new Error("비교 묶음 응답 ID가 다릅니다.");
      setSelected(detail);
    } catch (error) {
      setMessage(feedbackError(error));
    } finally {
      setBusy(false);
    }
  }

  if (migrationRequired) {
    return (
      <section className="sim-feedback">
        <div className="sim-feedback-head">
          <div>
            <span className="sim-section-kicker">Feedback / Validation</span>
            <h4>비교 근거 연결</h4>
          </div>
        </div>
        <div className="sim-feedback-blocked">
          <strong>Feedback 저장 구조 준비가 필요합니다.</strong>
          <p>조회 화면이 DB를 자동 변경하지 않도록 migration은 명시적으로 실행하게 되어 있습니다.</p>
          <code>python tools/data/migrate_feedback_vnp2s1.py</code>
        </div>
      </section>
    );
  }

  return (
    <section className="sim-feedback" aria-label="성과 근거 비교">
      <div className="sim-feedback-head">
        <div>
          <span className="sim-section-kicker">Feedback / Validation</span>
          <h4>성과 근거 비교</h4>
          <p>가격 관찰과 가상 실행 결과를 구분해 비교합니다.</p>
        </div>
        <button className="sim-secondary" disabled={busy || listState === "loading"} onClick={() => void loadCohorts()}>
          목록 새로고침
        </button>
      </div>

      {message && <p className="sim-feedback-message" role="status">{message}</p>}

      <div className="sim-feedback-layout">
        <aside className="sim-feedback-cohorts">
          <strong>저장된 비교 묶음</strong>
          {listState === "loading" && <p role="status">비교 묶음 조회 중…</p>}
          {listState === "error" && <p role="alert">목록 조회 실패 · {listError}{cohorts.length > 0 ? " · 이전 조회 목록" : ""}</p>}
          {listState === "ready" && cohorts.length === 0 && <p>아직 저장된 cohort가 없습니다.</p>}
          {cohorts.map((item) => (
            <button
              key={item.id}
              className={selected?.id === item.id ? "selected" : undefined}
              disabled={busy}
              aria-pressed={selected?.id === item.id}
              onClick={() => void chooseCohort(item.id)}
            >
              <span>{item.name}</span>
              <small>{item.status} · 포함 {count(item.included_count)} / 전체 {count(item.member_count)}</small>
            </button>
          ))}
        </aside>

        <div className="sim-feedback-detail">
          {!selected ? (
            <div className="sim-empty">
              <strong>비교할 cohort를 선택하세요.</strong>
              <p>서로 다른 계산 기준은 같은 평균으로 합치지 않습니다.</p>
            </div>
          ) : (
            <>
              <div className="sim-feedback-selected-head">
                <div>
                  <span>{selected.cohort_version}</span>
                  <h5>{selected.name}</h5>
                </div>
                <strong>{selected.source_verification?.status ?? selected.status}</strong>
              </div>

              <dl className="sim-feedback-facts">
                <div><dt>원본</dt><dd>{count(selected.sources.length)}개</dd></div>
                <div><dt>전체 근거 행</dt><dd>{count(selected.members.length)}건</dd></div>
                <div><dt>포함</dt><dd>{count(selected.members.filter((item) => item.inclusion_status === "INCLUDED").length)}건</dd></div>
                <div><dt>제외</dt><dd>{count(selected.members.filter((item) => item.inclusion_status !== "INCLUDED").length)}건</dd></div>
                <div><dt>원본 상태</dt><dd>{selected.source_verification?.status ?? "-"}</dd></div>
              </dl>

              {selected.sources.some((source) => source.status === "ERROR") && (
                <div className="sim-feedback-errors">
                  <strong>읽지 못한 원본</strong>
                  {selected.sources.filter((source) => source.status === "ERROR").map((source) => (
                    <p key={`${source.source_type}:${source.source_id}`}>
                      {sourceLabel(source.source_type)} · {source.source_id} · {source.error_message ?? source.error_code}
                    </p>
                  ))}
                </div>
              )}

              <div className="sim-feedback-report-action">
                <div>
                  <strong>비교 보고서</strong>
                  <small>현재 cohort snapshot으로 새 report version을 만듭니다. 기존 report는 덮어쓰지 않습니다.</small>
                </div>
                <button className="sim-primary" disabled={busy} onClick={() => void makeReport()}>
                  {busy ? "계산 중…" : "새 보고서 계산"}
                </button>
              </div>

              {reportError && <div className="sim-feedback-message" role="alert">보고서 조회 실패 · {reportError} <button type="button" className="sim-secondary" disabled={busy} onClick={() => void chooseCohort(selected.id)}>저장 보고서 다시 조회</button></div>}
              {report && report.cohort_id === selected.id && report.summary.cohort_id === selected.id && (
                <div className="sim-feedback-report" aria-label="선택한 비교 묶음 보고서">
                  <div className="sim-feedback-report-summary">
                    <div>
                      <span>근거 상태</span>
                      <strong>{evidenceStateLabel(report.summary.evidence_state)}</strong>
                    </div>
                    <div>
                      <span>비교 그룹</span>
                      <strong>{count(report.summary.counts.comparison_group_count)}</strong>
                    </div>
                    <div>
                      <span>지표 집계 표본 수</span>
                      <strong>{count(report.summary.counts.metric_sample_count)}</strong>
                    </div>
                    <div>
                      <span>원본 검증</span>
                      <strong>{report.effective_status ?? report.status}</strong>
                    </div>
                  </div>

                  <p className="sim-feedback-guardrail">
                    최소 표본 기준은 아직 정해지지 않았으므로 이 화면은 전략 우수·승격 결론을 내리지 않습니다.
                    미종료·미실행 가상 평가는 실현수익 0%가 아닙니다. 지표별 집계 수는 독립 거래 횟수나 실제 보유 손익이 아닙니다.
                  </p>

                  {(report.summary.prospective_references?.length??0)>0&&<section aria-label="전향 평가 고정 근거">
                    <h4>실제 탐색 평가 근거 {report.summary.prospective_reference_count}개</h4>
                    <p>평가 run은 독립 표본이나 거래 한 건이 아닙니다. 다른 평가·백테스트·Tracking 성과와 합산하지 않습니다.</p>
                    {report.effective_status==="SOURCE_INVALID"&&<p role="alert">원본 확인 불가 · 저장 당시 참고만 표시합니다.</p>}
                    {report.summary.prospective_references?.map(r=><details key={r.run_id}>
                      <summary>{r.run_id} · 고정 평가 보고서</summary>
                      <FrozenEvaluationReference data={r.frozen_reference}/>
                    </details>)}
                  </section>}
                  <p className="sim-feedback-note">포함 근거 {count(report.summary.counts.included_count)} / 전체 {count(report.summary.counts.member_count)}건 · 제외 {count(report.summary.counts.excluded_count)}건</p>
                  {report.summary.comparison.groups.length === 0 && <p role="status">비교 가능한 성과 그룹이 없습니다.</p>}
                  <div className="sim-breakdown-scroll" role="region" aria-label="그룹별 성과 비교 표" tabIndex={0}>
                    <table className="sim-breakdown-table sim-feedback-comparison-table" role="table">
                      <thead role="rowgroup">
                        <tr role="row">
                          <th scope="col" role="columnheader">근거 종류</th>
                          <th scope="col" role="columnheader">시장</th>
                          <th scope="col" role="columnheader">전략</th>
                          <th scope="col" role="columnheader">Horizon</th>
                          <th scope="col" role="columnheader">정책</th>
                          <th scope="col" role="columnheader">행</th>
                          <th scope="col" role="columnheader">20거래일 가격 관찰</th>
                          <th scope="col" role="columnheader">가상 실행 종료 수익</th>
                          <th scope="col" role="columnheader">미종료 가상 평가</th>
                        </tr>
                      </thead>
                      <tbody role="rowgroup">
                        {report.summary.comparison.groups.map((group) => {
                          const d = group.comparison_dimensions;
                          return (
                            <tr role="row" key={group.comparison_key}>
                              <td role="cell" data-label="근거 종류">
                                {d.origin_kind === "VIRTUAL_EXECUTION" ? "VAL.2 가상 실행" : dimensionText(d.origin_kind)}
                                {d.origin_kind === "VIRTUAL_EXECUTION" && <div className="sim-feedback-execution-counts" aria-label="가상 실행 상태별 건수">
                                  <small>종료 {count(group.maturity ? group.maturity.MATURE_REALIZED ?? 0 : null)} / {count(group.member_count)}건</small>
                                  <small>미종료 {count(group.maturity ? group.maturity.CENSORED ?? 0 : null)}건</small>
                                  <small>미실행 등 {count(group.maturity ? group.maturity.NON_EXECUTED ?? 0 : null)}건</small>
                                  <small>진행 중 {count(group.maturity ? group.maturity.IMMATURE ?? 0 : null)}건</small>
                                  {(group.maturity?.UNKNOWN ?? 0) > 0 && <small>상태 미확인 {count(group.maturity.UNKNOWN)}건</small>}
                                </div>}
                              </td>
                              <td role="cell" data-label="시장">{dimensionText(d.market)}</td>
                              <td role="cell" data-label="전략">
                                {dimensionText(d.strategy)}
                                <details className="sim-feedback-group-details">
                                  <summary>관측 기간·상태 상세</summary>
                                  <dl>
                                    <div><dt>5거래일 가격 관찰</dt><dd><FeedbackMetricValue metric={group.metrics.return_5d} total={group.member_count}/></dd></div>
                                    <div><dt>10거래일 가격 관찰</dt><dd><FeedbackMetricValue metric={group.metrics.return_10d} total={group.member_count}/></dd></div>
                                    <div><dt>미종료 평가 관측 수익</dt><dd><FeedbackMetricValue metric={group.metrics.censored_mark_return} total={group.member_count}/></dd></div>
                                  </dl>
                                  {d.origin_kind === "VIRTUAL_EXECUTION" && <small>미실행 등: 진입 자료 부족·위험 계획 차단·미실행을 포함합니다.</small>}
                                  <small>원본 상태별 건수 · {Object.entries(group.maturity ?? {}).map(([key,value])=>`${key} ${count(value)}건`).join(" · ") || "미확인"}</small>
                                </details>
                              </td>
                              <td role="cell" data-label="투자 기간 의도">{dimensionText(d.horizon_intent)}</td>
                              <td role="cell" data-label="정책">{dimensionText(d.exit_policy_token ?? d.execution_policy_version)}</td>
                              <td role="cell" data-label="근거 행">{count(group.member_count)}</td>
                              <td role="cell" data-label="20거래일 가격 관찰"><FeedbackMetricValue metric={group.metrics.return_20d} total={group.member_count}/></td>
                              <td role="cell" data-label="가상 실행 종료 수익"><FeedbackMetricValue metric={group.metrics.realized_net_return} total={group.member_count}/></td>
                              <td role="cell" data-label="미종료 가상 평가">{count(group.maturity ? group.maturity.CENSORED ?? 0 : null)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {Object.keys(report.summary.exclusion_reasons).length > 0 && (
                    <p className="sim-feedback-note">
                      제외: {Object.entries(report.summary.exclusion_reasons).map(([key, value]) => `${key} ${count(value)}건`).join(" · ")}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <details className="sim-feedback-builder-disclosure">
        <summary>+ 새 비교 묶음 만들기</summary>
        <p className="sim-feedback-note">Tracking·VAL.1 가격 관찰, VAL.2 가상 실행, Backtest 및 실제 탐색 고정 평가를 원본별로 선택합니다.</p>
      <div className="sim-feedback-builder">
        <div className="sim-feedback-quick">
          {selectedValidationId && (
            <button
              className="sim-secondary"
              disabled={selectorKeySet.has(`VALIDATION:${selectedValidationId}`)}
              onClick={() => addSelector({ source_type: "VALIDATION", source_id: selectedValidationId })}
            >
              현재 VAL.1 추가
            </button>
          )}
          <button
            className="sim-secondary"
            disabled={selectorKeySet.has("TRACKING:ALL")}
            onClick={() => addSelector({ source_type: "TRACKING", source_id: "ALL" })}
          >
            Scanner Tracking 전체 추가
          </button>
        </div>

        <div className="sim-feedback-source-form">
          <select aria-label="평가 근거 종류" value={sourceType} onChange={(event) => {setSourceType(event.target.value as FeedbackSourceType);setSourceId("");}}>
            <option value="VALIDATION">VAL.1</option>
            <option value="EXECUTION">VAL.2</option>
            <option value="TRACKING">Tracking</option>
            <option value="BACKTEST">Backtest</option>
            <option value="PROSPECTIVE">실제 탐색 고정 평가</option>
          </select>
          {sourceType==="PROSPECTIVE" ? <select aria-label="완료된 평가 run" value={sourceId} onChange={e=>setSourceId(e.currentTarget.value)}>
            <option value="">완료된 평가 선택</option>
            {prospectiveRuns.map(r=><option key={r.id} value={r.id}>{r.completed_at??r.created_at} · {r.source_sample_count}건 · {r.id.slice(0,8)}</option>)}
          </select> : <input
            aria-label="평가 원본 ID"
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
            placeholder={sourceType === "TRACKING" ? "ALL 또는 Tracking ID" : "원본 ID"}
          />}
          {sourceType==="PROSPECTIVE"&&prospectiveError&&<small role="alert">{prospectiveError}</small>}
          <button className="sim-secondary" disabled={!sourceId.trim() || (sourceType==="PROSPECTIVE" && !prospectiveRuns.some(r=>r.id===sourceId))} onClick={() => addSelector({ source_type: sourceType, source_id: sourceId })}>
            원본 추가
          </button>
        </div>

        {selectors.length > 0 && (
          <div className="sim-feedback-source-list">
            {selectors.map((item, index) => (
              <div key={`${item.source_type}:${item.source_id}`}>
                <span>{sourceLabel(item.source_type)}</span>
                <strong>{item.source_id}</strong>
                <button
                  className="sim-text-button"
                  onClick={() => setSelectors((rows) => rows.filter((_, rowIndex) => rowIndex !== index))}
                >
                  제거
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="sim-feedback-create">
          <input aria-label="비교 묶음 이름" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} />
          <button className="sim-primary" disabled={busy || selectors.length === 0} onClick={() => void makeCohort()}>
            {busy ? "처리 중…" : "Cohort 만들기"}
          </button>
        </div>
      </div>
      </details>
    </section>
  );
}
