import { useEffect, useMemo, useState } from "react";
import FrozenEvaluationReference from "./FrozenEvaluationReference";
import {
  createProspectiveProtocol,
  createProspectiveRun,
  executeProspectiveRun,
  getProspectiveRun,
  getProspectiveStatus,
  listProspectiveCaptures,
  listProspectiveProtocols,
  listProspectiveRuns,
  type ProspectiveCapture,
  type ProspectiveEvaluationDetail,
  type ProspectiveProtocol,
  type ProspectiveRun,
  type ProspectiveStatus,
} from "../services/prospectiveApi";
import { SimulationApiError } from "../services/simulationApi";
import {
  createStrategyEvidenceArtifact,
  getStrategyEvidenceEligibility,
  StrategyGovernanceApiError,
  type StrategyEvidenceEligibility,
  type StrategyEvidenceEligibilityRow,
} from "../services/strategyGovernanceApi";

function count(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("ko-KR");
}

function pct(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "-";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function dateText(value: string | null | undefined) {
  return value ? value.replace(/-/g, ".") : "-";
}

function errorText(error: unknown) {
  if (error instanceof SimulationApiError) return error.message;
  if (error instanceof StrategyGovernanceApiError) return error.message;
  return error instanceof Error ? error.message : "추천 평가 정보를 불러오지 못했습니다.";
}

function evidenceLabel(value: string | null | undefined) {
  if (value === "SAMPLE_SIZE_POLICY_UNDEFINED") return "데이터는 있으나 표본 기준 미정";
  if (value === "INSUFFICIENT_EVIDENCE") return "아직 판단할 근거 부족";
  return value || "아직 평가 결과 없음";
}

function strategyIdentityLabel(value: string | null | undefined) {
  if (value === "EXACT") return "버전 확인됨";
  if (value === "STRATEGY_IDENTITY_UNPROVEN") return "버전 근거 없음";
  if (value === "MIXED_STRATEGY_VERSION") return "여러 버전 혼합";
  if (value === "STRATEGY_DEFINITION_MISMATCH") return "정의 불일치";
  if (value === "STRATEGY_VERSION_NOT_FOUND") return "등록 버전 없음";
  if (value === "SOURCE_SAMPLE_MISMATCH") return "원본 표본 불일치";
  if (value === "NO_TRADE_NOT_STRATEGY") return "전략 대상 아님";
  return value || "확인 불가";
}

function accumulationLabel(value: string | null | undefined) {
  if (value === "EVALUATION_AVAILABLE") return "평가 결과 있음";
  if (value === "EVIDENCE_ACCUMULATING") return "실제 표본 축적 중";
  if (value === "NEEDS_ATTENTION") return "정책 판정 보류";
  if (value === "NO_VALID_CAPTURE") return "실제 표본 대기";
  return "수집 상태 확인 중";
}

function captureReasonText(code: string | null | undefined, message: string | null | undefined) {
  if (code === "SCANNER_PARTIAL_DATA") {
    return message || "Scanner가 일부 데이터만 준비된 상태로 종료되었습니다.";
  }
  return message || code || "상세 원인을 확인할 수 없습니다.";
}
export default function ProspectiveEvaluationPanel() {
  const [status, setStatus] = useState<ProspectiveStatus | null>(null);
  const [loadState, setLoadState] = useState<"loading"|"ready"|"error">("loading");
  const [loadError, setLoadError] = useState<string|null>(null);
  const [captures, setCaptures] = useState<ProspectiveCapture[]>([]);
  const [protocols, setProtocols] = useState<ProspectiveProtocol[]>([]);
  const [runs, setRuns] = useState<ProspectiveRun[]>([]);
  const [latestDetail, setLatestDetail] = useState<ProspectiveEvaluationDetail | null>(null);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [evidenceEligibility, setEvidenceEligibility] = useState<StrategyEvidenceEligibility | null>(null);
  const [evidenceBusy, setEvidenceBusy] = useState<string | null>(null);
  const [evidenceMessage, setEvidenceMessage] = useState<string | null>(null);

  const [name, setName] = useState("실제 추천 시간 분리 평가");
  const [marketScope, setMarketScope] = useState<"ALL" | "KOSPI" | "KOSDAQ">("ALL");
  const [developmentStart, setDevelopmentStart] = useState("");
  const [developmentEnd, setDevelopmentEnd] = useState("");
  const [holdoutStart, setHoldoutStart] = useState("");
  const [holdoutEnd, setHoldoutEnd] = useState("");
  const [executionMode, setExecutionMode] = useState<"PRODUCTION_POLICY" | "OBSERVATION_ONLY">("PRODUCTION_POLICY");
  const [selectedProtocolId, setSelectedProtocolId] = useState("");

  async function loadEvidenceEligibility(reportId: string) {
    try {
      const next = await getStrategyEvidenceEligibility(reportId);
      setEvidenceEligibility(next);
      setEvidenceMessage(null);
    } catch (error) {
      setEvidenceEligibility(null);
      setEvidenceMessage(errorText(error));
    }
  }

  async function load() {
    setLoadState("loading");
    setLoadError(null);
    try {
      const [nextStatus, nextCaptures, nextProtocols, nextRuns] = await Promise.all([
        getProspectiveStatus(),
        listProspectiveCaptures(),
        listProspectiveProtocols(),
        listProspectiveRuns(),
      ]);
      if (!Array.isArray(nextCaptures) || !Array.isArray(nextProtocols) || !Array.isArray(nextRuns) || !nextStatus?.capture_counts) throw new Error("평가 목록 응답 형식이 올바르지 않습니다.");
      setStatus(nextStatus);
      setCaptures(nextCaptures);
      setProtocols(nextProtocols);
      setRuns(nextRuns);
      setMigrationRequired(false);
      setSelectedProtocolId((current) => current || nextProtocols[0]?.id || "");

      const completed = nextRuns.find((row) => row.status === "COMPLETED");
      if (completed) {
        const detail = await getProspectiveRun(completed.id);
        if (detail.run.id !== completed.id) throw new Error("평가 기록 ID가 일치하지 않습니다.");
        setLatestDetail(detail);
        if (detail.report?.id) {
          await loadEvidenceEligibility(detail.report.id);
        } else {
          setEvidenceEligibility(null);
          setEvidenceMessage(null);
        }
      } else {
        setLatestDetail(null);
        setEvidenceEligibility(null);
        setEvidenceMessage(null);
      }
      setLoadState("ready");
    } catch (error) {
      setLoadState("error");
      if (
        error instanceof SimulationApiError
        && error.code === "PROSPECTIVE_MIGRATION_REQUIRED"
      ) {
        setMigrationRequired(true);
        setStatus(null);
        setCaptures([]);
        setProtocols([]);
        setRuns([]);
        setLatestDetail(null);
        return;
      }
      setLoadError(errorText(error));
      setEvidenceEligibility(null);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const captureFailures = useMemo(() => {
    if (!status) return null;
    const counts = status.capture_counts;
    return Number(counts.FAILED ?? 0)
      + Number(counts.CANCELLED ?? 0)
      + Number(counts.INTERRUPTED ?? 0)
      + Number(counts.PARTIAL ?? 0);
  }, [status]);

  const latestReport = latestDetail?.report?.summary ?? null;
  const latestRun = latestDetail?.run ?? null;

  async function saveProtocol() {
    if (!developmentStart || !developmentEnd || !holdoutStart || !holdoutEnd) {
      setMessage("Development와 Holdout의 시작일·종료일을 모두 입력하세요.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const created = await createProspectiveProtocol({
        client_request_id: crypto.randomUUID(),
        name: name.trim() || "실제 추천 시간 분리 평가",
        market_scope: marketScope,
        development_start: developmentStart,
        development_end: developmentEnd,
        holdout_start: holdoutStart,
        holdout_end: holdoutEnd,
        execution_mode: executionMode,
        purge_trading_days: 20,
        max_holding_days: 20,
        round_trip_cost_pct: 0,
        fee_pct: 0,
        tax_pct: 0,
        slippage_pct: 0,
      });
      setSelectedProtocolId(created.id);
      setMessage("평가 기준을 고정했습니다. 결과를 본 뒤 조건을 바꾸면 새 기준으로 저장됩니다.");
      await load();
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function registerP5Evidence(row: StrategyEvidenceEligibilityRow) {
    if (busy || loadState !== "ready" || evidenceBusy != null || !latestDetail?.report?.id || !row.strategy_version_id || !row.creation_allowed) return;
    setEvidenceBusy(row.strategy_key);
    setEvidenceMessage(null);
    try {
      await createStrategyEvidenceArtifact({
        source_kind: "PROSPECTIVE_REPORT",
        source_report_id: latestDetail.report.id,
        strategy_version_id: row.strategy_version_id,
      });
      await loadEvidenceEligibility(latestDetail.report.id);
      setEvidenceMessage("평가 결과를 P5 검토 근거로 보존했습니다. 전략 상태나 운영 정책은 자동 변경되지 않습니다.");
    } catch (error) {
      setEvidenceMessage(errorText(error));
    } finally {
      setEvidenceBusy(null);
    }
  }

  async function runEvaluation() {
    if (!selectedProtocolId) {
      setMessage("먼저 평가 기준을 저장하세요.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const created = await createProspectiveRun(selectedProtocolId);
      const result = await executeProspectiveRun(created.id);
      setLatestDetail(result);
      setMessage(
        result.run.status === "COMPLETED"
          ? "저장된 실제 추천 표본으로 평가를 완료했습니다."
          : `평가 상태: ${result.run.status}`,
      );
      await load();
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  if (migrationRequired) {
    return (
      <section className="sim-prospective">
        <header className="sim-prospective-head">
          <div>
            <span className="sim-section-kicker">실제 추천 기록</span>
            <h3>다음 Scanner 실행부터 추천을 자동 보존할 준비가 필요합니다.</h3>
            <p>기존 Tracking 기록은 바꾸지 않습니다. 이 기능은 사용자가 고르기 전 Scanner 추천 전체를 평가용으로 별도 보존합니다.</p>
          </div>
        </header>
        <div className="sim-prospective-migration">
          <strong>로컬 DB 준비 1회 필요</strong>
          <code>python tools/data/migrate_prospective_vnp2s2.py</code>
        </div>
      </section>
    );
  }

  return (
    <section className="sim-prospective">
      <header className="sim-prospective-head">
        <div>
          <span className="sim-section-kicker">실제 추천 기록</span>
          <h3>Scanner가 실제로 보여준 후보를 자동으로 쌓습니다.</h3>
          <p>Tracking에 넣은 종목만 골라 평가하지 않습니다. Scanner 완료 시점의 추천 집합을 그대로 보존해 사후 선택 편향을 줄입니다.</p>
        </div>
        <button className="sim-secondary" disabled={busy || loadState === "loading" || evidenceBusy != null} onClick={() => void load()}>
          새로고침
        </button>
      </header>

      {loadState === "loading" && <p role="status">저장된 추천·평가 자료를 조회하는 중입니다…</p>}
      {loadState === "error" && <p className="sim-prospective-message" role="alert">평가 자료 조회 실패 · {loadError}{status || latestDetail ? " · 마지막 조회 결과 참고" : ""}</p>}
      <div className="sim-prospective-status">
        <div>
          <span>기록된 추천</span>
          <strong>{count(status?.sample_count)}건</strong>
          <small>
            {status?.first_signal_date
              ? `${dateText(status.first_signal_date)}부터`
              : status ? "다음 Scanner 완료부터 자동 기록" : "기록 상태 미확인"}
          </small>
        </div>
        <div>
          <span>정상 수집</span>
          <strong>{count(status ? status.capture_counts.COMPLETE ?? 0 : null)}회</strong>
          <small>같은 실행 재노출은 중복 집계하지 않음</small>
        </div>
        <div>
          <span>확인 필요한 수집</span>
          <strong>{count(captureFailures)}회</strong>
          <small>부분·실패·중지·재시작 포함</small>
        </div>
        <div>
          <span>전략 자동 변경</span>
          <strong>사용 안 함</strong>
          <small>평가 결과가 운영 정책을 자동 변경하지 않음</small>
        </div>
      </div>

      {status?.evidence_accumulation && (
        <section className="sim-prospective-readiness" aria-label="근거 축적 상태">
          <div className="sim-prospective-readiness-head">
            <div>
              <span>근거 축적 상태</span>
              <strong>{accumulationLabel(status.evidence_accumulation.state)}</strong>
            </div>
            <p>
              최소 표본·승격/강등 기준은 아직 정의되지 않았습니다.
              현재 단계는 정책을 정하는 것이 아니라 실제 표본을 안전하게 축적하는 단계입니다.
            </p>
          </div>
          <dl className="sim-prospective-readiness-facts">
            <div>
              <dt>정상 완료</dt>
              <dd>{count(status.evidence_accumulation.complete_capture_count)}회</dd>
            </div>
            <div>
              <dt>확인 필요</dt>
              <dd>{count(status.evidence_accumulation.attention_capture_count)}회</dd>
            </div>
            <div>
              <dt>평가 Report</dt>
              <dd>{count(status.evidence_accumulation.report_count)}개</dd>
            </div>
            <div>
              <dt>최근 정상 기준일</dt>
              <dd>{dateText(status.evidence_accumulation.latest_complete_date)}</dd>
            </div>
          </dl>
          {status.evidence_accumulation.complete_capture_count === 0 && (
            <p className="sim-prospective-readiness-note">
              정상 완료된 실제 추천 수집이 아직 없습니다.
              PARTIAL·실패·중지 기록은 보존하지만 평가 표본으로 사용하지 않습니다.
            </p>
          )}
          {status.evidence_accumulation.recent_attention.length > 0 && (
            <div className="sim-prospective-attention">
              <span>최근 확인 필요</span>
              {status.evidence_accumulation.recent_attention.map((item) => (
                <div key={`${item.source_job_id}:${item.completed_at ?? item.status}`}>
                  <strong>{dateText(item.actual_data_date)} · {item.status}</strong>
                  <p>{captureReasonText(item.error_code, item.error_message)}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {message && <p className="sim-prospective-message">{message}</p>}

      {runs.some(r=>r.status==="COMPLETED")&&<label>저장 평가 다시 열기
        <select value={latestRun?.id??""} disabled={busy || loadState !== "ready" || evidenceBusy != null} onChange={async e=>{
          const id=e.currentTarget.value;
          if(!id)return;
          setBusy(true);setMessage(null);setEvidenceEligibility(null);
          try{const detail=await getProspectiveRun(id);setLatestDetail(detail);
            if(detail.report?.id)await loadEvidenceEligibility(detail.report.id);
          }catch(error){setMessage(errorText(error));}finally{setBusy(false);}
        }}>
          <option value="">평가 선택</option>
          {runs.filter(r=>r.status==="COMPLETED").map(r=><option key={r.id} value={r.id}>{r.completed_at??r.created_at} · {r.source_sample_count}건</option>)}
        </select>
      </label>}
      <section className="sim-prospective-result">
        <div className="sim-prospective-result-head">
          <div>
            <span>{latestRun ? "저장된 평가 결과" : "현재 평가 상태"}</span>
            <h4>{latestReport ? evidenceLabel(latestReport.evidence_state) : loadState === "ready" ? evidenceLabel(null) : "평가 결과 미확인"}</h4>
            {latestRun && <small>완료일 {dateText(latestRun.completed_at)}{loadState !== "ready" ? " · 이전 조회" : ""}</small>}
          </div>
          <p>
            최소 표본·승격/강등 기준은 아직 정해지지 않았습니다.
            이 화면은 전략 우수 판정이나 자동 교체를 하지 않습니다.
          </p>
        </div>

        {latestReport && latestRun ? (
          <>
            <dl className="sim-prospective-facts">
              <div><dt>평가 표본</dt><dd>{count(latestRun.source_sample_count)}건</dd></div>
              <div><dt>관측 성숙</dt><dd>{count(latestRun.mature_count)} / {count(latestRun.source_sample_count)}건</dd></div>
              <div><dt>관찰 중</dt><dd>{count(latestRun.immature_count)}건</dd></div>
              <div><dt>기간 경계 제외 / 기타 제외</dt><dd>{count(latestRun.purged_count)} / {count(latestRun.excluded_count)}건</dd></div>
            </dl>
            <div className="sim-prospective-metrics">
              {[5, 10, 20].map((day) => {
                const metric = latestReport.candidate_observation[`${day}d`];
                return (
                  <div key={day}>
                    <span>{day}거래일 가격 관찰</span>
                    <strong>{metric?.sample_count === 0 ? "—" : pct(metric?.average_pct)}</strong>
                    <small>집계 {count(metric?.sample_count)} / 전체 {count(latestRun.source_sample_count)}건</small>
                    <small>{!metric ? "자료 미확인" : metric.sample_count === 0 ? "집계 표본 없음" : "가격 변화 · 체결 수익 아님"}</small>
                  </div>
                );
              })}
              <div>
                <span>가상 실행 종료 수익</span>
                <strong>{latestReport.virtual_execution.realized_net_return.sample_count === 0 ? "—" : pct(latestReport.virtual_execution.realized_net_return.average_pct)}</strong>
                <small>집계 {count(latestReport.virtual_execution.realized_net_return.sample_count)} / 전체 {count(latestRun.source_sample_count)}건</small>
                <small>{latestReport.virtual_execution.realized_net_return.sample_count === 0 ? "집계 표본 없음" : "가상 종료 · 실제 손익 아님"}</small>
              </div>
            </div>
            <p className="sim-prospective-note">
              미종료 가상 평가(CENSORED) 집계 {count(latestReport.virtual_execution.censored_mark_return.sample_count)}건 · 실현수익에 포함하지 않음. 관측 성숙은 가상 체결을 의미하지 않습니다.
            </p>
            <details className="sim-prospective-execution-evidence">
              <summary>전략별 실행 상태·미종료 관측 상세</summary>
              <p className="sim-prospective-note">원본 상태별 건수입니다. 미실행·자료 부족을 수익률 0%나 체결 성공으로 간주하지 않습니다.</p>
              {(latestReport.strategy_breakdown ?? []).length === 0 ? <p>전략별 실행 상태 자료 없음</p> : latestReport.strategy_breakdown.map((row,index)=><div className="sim-prospective-execution-row" key={`${row.strategy}:${index}`}><strong>{row.strategy}</strong><small>관측 성숙 {count(row.mature_count)} / {count(row.sample_count)}건</small><small>{Object.entries(row.execution_status ?? {}).map(([key,value])=>`${key} ${count(value)}건`).join(" · ") || "실행 상태 미확인"}</small></div>)}
              <p className="sim-prospective-note">미종료 관측 수익 참고 {latestReport.virtual_execution.censored_mark_return.sample_count === 0 ? "—" : pct(latestReport.virtual_execution.censored_mark_return.average_pct)} · 집계 {count(latestReport.virtual_execution.censored_mark_return.sample_count)}건</p>
            </details>
          </>
        ) : (
          <div className="sim-prospective-empty">
            <strong>{loadState === "ready" ? "아직 시간 분리 평가 결과가 없습니다." : "저장 평가 결과를 확인하지 못했습니다."}</strong>
            <p>추천은 먼저 쌓아둘 수 있습니다. 실제 미래 데이터가 충분해진 뒤 고정된 평가 기준으로 결과를 확인합니다.</p>
          </div>
        )}
      </section>

      {latestReport && <details className="sim-prospective-frozen-details"><summary>저장 당시 평가 근거 및 원인 조사</summary><FrozenEvaluationReference data={latestReport.p3_frozen_reference}/></details>}
      <section className="sim-prospective-p5">
          <div className="sim-prospective-p5-head">
            <div>
              <span>P5 평가 근거</span>
              <strong>완료된 Prospective Report를 전략별 검토 근거로 보존합니다.</strong>
            </div>
            <p>근거 등록은 승격·강등·Proposal·Production Policy를 자동 실행하지 않습니다.</p>
          </div>

          {latestDetail?.report && evidenceMessage && <p className="sim-prospective-message">{evidenceMessage}</p>}

          {latestDetail?.report && evidenceEligibility ? (
            <div className="sim-prospective-p5-table-wrap">
              <table className="sim-prospective-p5-table">
                <thead>
                  <tr>
                    <th>전략</th>
                    <th>표본</th>
                    <th>성숙</th>
                    <th>Strategy identity</th>
                    <th>P5 상태</th>
                    <th>작업</th>
                  </tr>
                </thead>
                <tbody>
                  {evidenceEligibility.strategies.map((row) => (
                    <tr key={`${row.strategy_key}:${row.strategy_version_id ?? row.identity_status}`}>
                      <td><strong>{row.strategy_key}</strong></td>
                      <td>{count(row.sample_count)}건</td>
                      <td>{count(row.mature_count)}건</td>
                      <td>{strategyIdentityLabel(row.identity_status)}</td>
                      <td>
                        {row.existing_artifact_id
                          ? "근거 등록됨"
                          : row.creation_allowed
                            ? evidenceLabel(row.evidence_state)
                            : "등록 차단"}
                      </td>
                      <td>
                        {row.existing_artifact_id ? (
                          <span className="sim-prospective-p5-done">보존됨</span>
                        ) : row.creation_allowed && row.strategy_version_id ? (
                          <button
                            className="sim-secondary"
                            disabled={busy || loadState !== "ready" || evidenceBusy != null}
                            onClick={() => void registerP5Evidence(row)}
                          >
                            {evidenceBusy === row.strategy_key ? "등록 중…" : "P5 근거로 등록"}
                          </button>
                        ) : (
                          <span className="sim-prospective-p5-blocked">
                            {row.block_reason ? strategyIdentityLabel(row.block_reason) : "등록 불가"}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            latestDetail?.report && !evidenceMessage
              ? <p className="sim-prospective-note">P5 근거 등록 가능 여부를 확인하고 있습니다.</p>
              : null
          )}
          {latestDetail?.report && (
            <p className="sim-prospective-note">
              최소 표본 기준은 아직 정의되지 않았습니다. Artifact는 평가 근거를 보존할 뿐 전략 우수성을 확정하지 않습니다.
            </p>
          )}
        {!latestDetail?.report && (
          <div className="sim-prospective-empty">
            <strong>{loadState === "ready" ? "아직 등록할 평가 근거가 없습니다." : "등록 가능 근거 미확인"}</strong>
            <p>
              현재 상태 · {loadState === "ready" ? "평가 Report 없음" : "평가 Report 미확인"} · 추천 기록 {count(status?.sample_count)}건 · 정상 수집 {count(status ? status.capture_counts.COMPLETE ?? 0 : null)}회 · 확인 필요 {count(captureFailures)}회
            </p>
            <p>
              Prospective 평가가 완료되면 Strategy Version을 확인한 뒤 P5 검토 근거로 등록할 수 있습니다.
            </p>
          </div>
        )}
      </section>

      <details className="sim-prospective-protocol">
        <summary>평가 기준 설정 · 상세</summary>
        <p>
          결과를 보기 전에 Development와 Holdout 기간을 고정합니다.
          결과를 본 뒤 조건을 바꾸면 기존 기준을 수정하지 않고 새 기준을 만듭니다.
        </p>
        <div className="sim-prospective-form">
          <label>
            <span>평가 이름</span>
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            <span>시장</span>
            <select value={marketScope} onChange={(event) => setMarketScope(event.target.value as "ALL" | "KOSPI" | "KOSDAQ")}>
              <option value="ALL">KOSPI + KOSDAQ</option>
              <option value="KOSPI">KOSPI</option>
              <option value="KOSDAQ">KOSDAQ</option>
            </select>
          </label>
          <label>
            <span>Development 시작</span>
            <input type="date" value={developmentStart} onChange={(event) => setDevelopmentStart(event.target.value)} />
          </label>
          <label>
            <span>Development 종료</span>
            <input type="date" value={developmentEnd} onChange={(event) => setDevelopmentEnd(event.target.value)} />
          </label>
          <label>
            <span>Holdout 시작</span>
            <input type="date" value={holdoutStart} onChange={(event) => setHoldoutStart(event.target.value)} />
          </label>
          <label>
            <span>Holdout 종료</span>
            <input type="date" value={holdoutEnd} onChange={(event) => setHoldoutEnd(event.target.value)} />
          </label>
          <label>
            <span>실행 비교</span>
            <select value={executionMode} onChange={(event) => setExecutionMode(event.target.value as "PRODUCTION_POLICY" | "OBSERVATION_ONLY")}>
              <option value="PRODUCTION_POLICY">현재 Production 가상 실행 정책</option>
              <option value="OBSERVATION_ONLY">가격 관찰만</option>
            </select>
          </label>
        </div>
        <div className="sim-prospective-actions">
          <button className="sim-secondary" disabled={busy || loadState !== "ready"} onClick={() => void saveProtocol()}>
            평가 기준 저장
          </button>
          <select
            aria-label="저장된 평가 기준"
            value={selectedProtocolId}
            onChange={(event) => setSelectedProtocolId(event.target.value)}
          >
            <option value="">저장된 기준 선택</option>
            {protocols.map((row) => (
              <option key={row.id} value={row.id}>{row.name} · {row.spec.market_scope}</option>
            ))}
          </select>
          <button className="sim-primary" disabled={busy || loadState !== "ready" || !selectedProtocolId} onClick={() => void runEvaluation()}>
            {busy ? "처리 중…" : "성과 평가 실행"}
          </button>
        </div>
      </details>

      <details className="sim-prospective-history">
        <summary>수집 상태 상세</summary>
        {captures.length === 0 ? (
          <p>{loadState === "ready" ? "아직 Scanner prospective 기록이 없습니다." : "수집 기록 미확인"}</p>
        ) : (
          <div className="sim-prospective-capture-list">
            {captures.slice(0, 10).map((row) => (
              <div key={row.id}>
                <span>{dateText(row.actual_data_date)}</span>
                <strong>{row.status}</strong>
                <span>{count(row.returned_candidate_count)}건</span>
                {row.error_message && <small>{row.error_message}</small>}
              </div>
            ))}
          </div>
        )}
      </details>
    </section>
  );
}
