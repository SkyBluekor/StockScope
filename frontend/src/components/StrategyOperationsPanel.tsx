import type { StrategyGovernanceOverview } from "../services/strategyGovernanceApi";
import StrategyResearchPanel from "./StrategyResearchPanel";
import SavedStrategyComparison from "./SavedStrategyComparison";

function productionSourceLabel(source: string) {
  if (source === "ACTIVE_SELECTION_POLICY") return "승인된 운영 정책";
  if (source === "ROLLBACK_FALLBACK") return "롤백 정책";
  if (source === "LEGACY_CURRENT_10_FALLBACK") return "기본 10 전략";
  return "운영 정책 유형 미확인";
}

function evidenceLabel(overview: StrategyGovernanceOverview) {
  if (overview.evidence.verification_error) return "근거 검증 실패";
  if (overview.evidence.stale_or_missing_count > 0) {
    return String(overview.evidence.stale_or_missing_count) + "개 확인 필요";
  }
  if (overview.evidence.artifact_count === 0) return "근거 없음";
  return String(overview.evidence.current_count) + "개 최신";
}

function proposalLabel(overview: StrategyGovernanceOverview) {
  if (!overview.proposal.latest_id) return "변경안 없음";
  if (overview.proposal.verification_status === "CURRENT") return "검토 가능한 변경안";
  return "변경안 재확인 필요";
}

export default function StrategyOperationsPanel({
  overview,
  loading,
  error,
  onRetry,
}: {
  overview: StrategyGovernanceOverview | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const blocked = overview?.approval.production_approval_available === false
    || Boolean(overview?.approval.blocked_reason);
  const q7Blocked = overview?.approval.blocked_reason === "Q7_APPROVAL_PROTOCOL_UNAPPROVED";
  const knownPolicy = Boolean(overview && ["LEGACY_CURRENT_10_FALLBACK","ACTIVE_SELECTION_POLICY","ROLLBACK_FALLBACK"].includes(overview.production_policy.policy_source));

  return (
    <section className="sim-strategy-ops" aria-label="전략 운영">
      <div className="sim-strategy-ops-head">
        <div>
          <span className="sim-section-kicker">Strategy Operations</span>
          <h2>전략 운영</h2>
          <p>
            검증 결과는 운영 정책에 자동 반영되지 않습니다.
          </p>
        </div>
        <strong className={blocked ? "locked" : undefined}>
          {loading
            ? "상태 확인 중"
            : blocked
              ? "운영 변경 잠금"
              : overview
                ? overview.approval.production_approval_available === true ? "승인 절차 확인 · 적용 여부 별도" : "승인 상태 미확인"
                : "확인 필요"}
        </strong>
      </div>

      {loading ? <p role="status" className="sim-strategy-ops-loading">전략 운영 상태를 불러오는 중입니다.</p> : error ? (
        <div className="sim-strategy-ops-warning" role="alert">
          <strong>전략 운영 상태 조회 실패</strong><p>{error}</p>
          <button type="button" className="sim-secondary" onClick={onRetry}>운영 상태 다시 조회</button>
        </div>
      ) : overview ? (
        <>
          {blocked && (
            <p className="sim-strategy-ops-lock">
              {q7Blocked ? "승격·강등 수치 기준(Q7)이 아직 사전 승인되지 않아 운영 전략 변경은 잠겨 있습니다." : "운영 변경 승인 조건을 충족하지 않았습니다."}
              검증과 근거 축적은 계속할 수 있습니다.
            </p>
          )}
          <div className="sim-strategy-ops-strip">
            <div>
              <span>Scanner 사용 정책</span>
              <strong>
                {productionSourceLabel(overview.production_policy.policy_source)}
              </strong>
              <small>
                실제 사용 정책 전략 {overview.production_policy.operating_strategies.length}개 · {overview.production_policy.rollback_available
                  ? "롤백 가능"
                  : "롤백 대기 없음"}
              </small>
            </div>
            <div>
              <span>등록부 운영 상태</span>
              <strong>{overview.registry.operating_count}개</strong>
              <small>
                후보 {overview.registry.candidate_count} · 보류 {overview.registry.on_hold_count} · 강등 {overview.registry.demoted_count}
              </small>
            </div>
            <div>
              <span>검증 근거</span>
              <strong>{evidenceLabel(overview)}</strong>
              <small>저장된 근거 {overview.evidence.artifact_count}개</small>
            </div>
            <div>
              <span>변경안</span>
              <strong>{proposalLabel(overview)}</strong>
              <small>{overview.proposal.gate_state ?? "현재 제안 없음"}</small>
            </div>
          </div>

          {overview.production_policy.policy_source === "LEGACY_CURRENT_10_FALLBACK" && (
            <p className="sim-strategy-ops-warning" role="status">
              기본 정책 사용 중 · 신규 후보의 엄격 검증 근거가 제한될 수 있습니다.
            </p>
          )}
          {(overview.production_policy.policy_source === "ACTIVE_SELECTION_POLICY" ||
            overview.production_policy.policy_source === "ROLLBACK_FALLBACK") && (
            <p className="sim-strategy-ops-loading">
              정책 식별 확인과 신규 후보의 실제 엔진 통과 검증은 별개입니다.
            </p>
          )}

          <details className="sim-saved-strategy-comparison"><summary><strong>저장 추천 기반 전략 개선 후보 비교</strong></summary><SavedStrategyComparison/></details>
          <div className="sim-strategy-ops-next"><strong>연구 진행 순서</strong><p>연구 조건 고정 → 거래일·검증 구간 확인 → 별도 격리 평가 → 성과 근거 검토 → 별도 운영 승인. 구간 확인이나 연구 등록만으로 전략이 변경되지는 않습니다.</p></div>
          {!knownPolicy ? <p role="status" className="sim-strategy-ops-warning">정책 유형을 확인할 수 없어 신규 연구 등록을 제공하지 않습니다.</p> : <StrategyResearchPanel key={overview.production_policy.policy_hash} policy={overview.production_policy}/>}
          <details className="sim-strategy-ops-details">
            <summary>기술 정보 보기</summary>
            <p>{overview.production_policy.policy_source === "LEGACY_CURRENT_10_FALLBACK" ? "Legacy Fallback에는 원본 전략 버전과 정의 해시가 없어 S7에서 LEGACY_LIMITED로 분류될 수 있습니다. 정책을 임의 활성화하거나 과거 캡처를 수정하지 않습니다." : "LOCAL_VALIDATED는 실제 엔진 통과 근거 및 S7 엄격 검증이 별도로 필요합니다."}</p>
            <dl>
              <div>
                <dt>Scanner</dt>
                <dd>{overview.scanner_baseline.scanner_version}</dd>
              </div>
              <div>
                <dt>Baseline</dt>
                <dd>{overview.scanner_baseline.baseline_id}</dd>
              </div>
              <div>
                <dt>Selection Policy</dt>
                <dd>{overview.production_policy.policy_id}</dd>
              </div>
              <div>
                <dt>Policy source</dt>
                <dd>{overview.production_policy.policy_source}</dd>
              </div>
              <div>
                <dt>Fallback</dt>
                <dd>
                  {overview.production_policy.fallback_used
                    ? overview.production_policy.fallback_reason ?? "사용 중"
                    : "사용 안 함"}
                </dd>
              </div>
              <div>
                <dt>Generation</dt>
                <dd>{overview.production_policy.generation ?? "-"}</dd>
              </div>
            </dl>
          </details>
        </>
      ) : (
        <p className="sim-strategy-ops-loading">
          전략 운영 상태 미확인. <button type="button" className="sim-secondary" onClick={onRetry}>운영 상태 다시 조회</button>
        </p>
      )}
    </section>
  );
}
