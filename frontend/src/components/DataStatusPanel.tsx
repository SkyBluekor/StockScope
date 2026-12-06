import { useEffect, useRef } from "react";
import type { MarketDashboard, ProviderStatus } from "../services/api";
import type { DataTaskSnapshot } from "../services/dataTask";
import { dataTaskIsRunning } from "../services/dataTask";

type Props = {
  open: boolean;
  apiStatus: string;
  providers: ProviderStatus | null;
  task: DataTaskSnapshot | null;
  refreshing: boolean;
  providerStatusFailed?: boolean;
  checkedAt?: string | null;
  dashboard?: MarketDashboard | null;
  dashboardError?: string | null;
  onOpenMarket?: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onOpenTask: () => void;
};

type StatusTone = "ok" | "warn" | "idle";

type CapabilityState = {
  label: string;
  tone: StatusTone;
  description: string;
};

function configuredState(
  configured: boolean | null,
  description: string,
  missingLabel = "설정 필요",
): CapabilityState {
  if (configured == null) {
    return { label: "확인되지 않음", tone: "idle", description };
  }
  if (configured) {
    return { label: "설정됨 · 연결 확인 전", tone: "idle", description };
  }
  return { label: missingLabel, tone: "warn", description };
}

function taskLabel(task: DataTaskSnapshot) {
  if (task.status === "completed") return "작업 완료";
  if (task.status === "failed") return "작업 실패";
  if (task.status === "cancelled") return "작업 취소됨";
  if (task.status === "unknown") return "상태 확인 필요";
  return task.allowLargeSync ? "시장 데이터 준비 중" : "종목 후보 찾기 진행 중";
}

export function dataStatusSummary(apiStatus: string, providers: ProviderStatus | null, refreshing = false, providerStatusFailed = false) {
  if (refreshing || apiStatus === "확인 중") return { label: "데이터 상태 확인 중", tone: "idle" as const };
  if (apiStatus !== "정상") return { label: "백엔드 상태 확인 필요", tone: "warn" as const };
  if (providerStatusFailed) return { label: "데이터 설정 조회 실패", tone: "warn" as const };
  if (!providers) return { label: "데이터 설정 미확인", tone: "idle" as const };
  if (!providers.krx.configured) return { label: "시장 데이터 설정 필요", tone: "warn" as const };
  if (!providers.dart.configured || !providers.naver_news.configured) {
    return { label: "일부 기능 설정 필요", tone: "warn" as const };
  }
  return { label: "기본 데이터 설정됨", tone: "idle" as const };
}

export default function DataStatusPanel({
  open,
  apiStatus,
  providers,
  task,
  refreshing,
  providerStatusFailed = false,
  checkedAt,
  dashboard,
  dashboardError,
  onOpenMarket,
  onClose,
  onRefresh,
  onOpenTask,
}: Props) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [open]);
  if (!open) return null;

  const summary = dataStatusSummary(apiStatus, providers, refreshing, providerStatusFailed);
  const krx = configuredState(
    providers ? providers.krx.configured : null,
    "시장 가격과 지수의 신규 수집에 사용합니다. KRX 키가 없어도 저장된 확정 일봉이 있으면 해당 자료를 조회할 수 있습니다.",
  );
  const dart = configuredState(
    providers ? providers.dart.configured : null,
    providers == null
      ? "기업·공시 정보의 설정을 확인하지 못했습니다."
      : providers.dart.configured
      ? "기업 기본정보와 공시·재무 정보에 사용합니다."
      : "기업·공시 정보만 제한됩니다. 가격과 전략 분석은 계속 사용할 수 있습니다.",
    "사용 제한",
  );
  const news = configuredState(
    providers ? providers.naver_news.configured : null,
    providers == null
      ? "최근 뉴스 설정을 확인하지 못했습니다."
      : providers.naver_news.configured
      ? "종목별 최근 뉴스 검색 결과에 사용합니다."
      : "최근 뉴스만 제한됩니다. 종목 분석과 전략 계산에는 영향을 주지 않습니다.",
    "사용 제한",
  );
  const kis: CapabilityState = providers == null
    ? { label: "확인되지 않음", tone: "idle", description: "선택적 증권사 연동 상태를 확인합니다." }
    : providers.kis.enabled
      ? {
          label: "설정됨 · 연결 확인 전",
          tone: "idle",
          description: "실계좌 잔고·현재가·실시간 시세를 사용하는 선택 기능입니다.",
        }
      : {
          label: "사용 안 함",
          tone: "idle",
          description: "선택 기능입니다. 직접 등록한 관심·보유 종목은 계속 사용할 수 있습니다.",
        };
  const running = dataTaskIsRunning(task);
  const freshness = dashboard?.data_freshness;
  const mismatchedDates = Boolean(freshness?.kospi_data_date && freshness?.kosdaq_data_date && freshness.kospi_data_date !== freshness.kosdaq_data_date);
  const nextAction = refreshing ? "설정과 백엔드 조회 중" : apiStatus !== "정상" ? "서버 실행 상태를 확인한 뒤 다시 조회하세요." : providerStatusFailed || !providers ? "제공처 설정 상태를 다시 확인하세요." : !providers.krx.configured ? "신규 수집에는 KRX 설정이 필요합니다. 저장 자료는 별도 조회할 수 있습니다." : dashboardError ? "시장 현황에서 최근 조회 실패 원인과 기준일을 확인하세요." : mismatchedDates || freshness?.aggregate_available === false ? "시장별 기준일이 일치하는지 시장 현황에서 확인하세요." : !providers.dart.configured || !providers.naver_news.configured ? "필요한 기업·공시 또는 뉴스 설정을 확인하세요." : "필요한 기능의 설정과 시장 자료 기준일을 확인하세요.";

  return (
    <div className="data-status-backdrop" role="presentation" onMouseDown={onClose}>
      <aside
        className="data-status-panel"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="데이터 상태"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
          if (event.key !== "Tab") return;
          const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), summary, a[href]') ?? []).filter(el => el.getClientRects().length > 0);
          const first = items[0], last = items[items.length - 1];
          if (!first || !last) return;
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}
      >
        <header className="data-status-head">
          <div>
            <h2>데이터 상태</h2>
            <p>현재 기능에 영향을 주는 설정과 데이터 작업 상태를 확인합니다.</p>
          </div>
          <button type="button" ref={closeRef} onClick={onClose} aria-label="데이터 상태 닫기">×</button>
        </header>

        <section className={`data-status-summary tone-${summary.tone}`} aria-label="백엔드 및 설정 조회" aria-live="polite">
          <span>백엔드 및 설정 조회</span>
          <strong>{summary.label}</strong>
          <small>백엔드 API: {refreshing ? "확인 중" : apiStatus} · {checkedAt ? "마지막 조회 시도 " + new Date(checkedAt).toLocaleString("ko-KR") : "확인 시각 미기록"}</small>
          <small>
            {apiStatus === "정상"
              ? "현재 API가 확인하는 것은 설정 여부입니다. 실제 제공처 연결 성공과 데이터 최신성은 이 상태만으로 판단하지 않습니다."
              : "백엔드 API 상태부터 확인해야 데이터 설정 정보를 읽을 수 있습니다."}
          </small>
          <div className="data-status-next"><strong>다음 조치</strong><p>{nextAction}</p><button type="button" onClick={onRefresh} disabled={refreshing}>{refreshing ? "설정 확인 중..." : "설정 상태 다시 확인"}</button></div>
        </section>

        {providerStatusFailed && !refreshing && <p className="data-status-error" role="alert">제공처 설정 정보를 읽지 못했습니다. 미설정이나 실제 연결 실패로 단정하지 않습니다. 위에서 설정 상태를 다시 확인하세요.</p>}

        <section className="data-status-market" aria-label="마지막 조회 시장 자료">
          <h3>마지막 조회 시장 자료</h3>
          {dashboard?.data_freshness ? <><dl><div><dt>KOSPI 기준일</dt><dd>{dashboard.data_freshness.kospi_data_date || "미확인"}</dd></div><div><dt>KOSDAQ 기준일</dt><dd>{dashboard.data_freshness.kosdaq_data_date || "미확인"}</dd></div></dl><p>{dashboard.data_freshness.status === "FALLBACK" ? "이전 확정 거래일 자료" : dashboard.data_freshness.status === "CONFIRMED" ? "조회 당시 확정 자료" : "확정 상태 미확인"}{dashboard.data_freshness.aggregate_available === false ? " · 통합 시장 판단 보류" : ""}</p></> : <p>이 화면에서 확인할 시장 조회 기록이 없습니다. 데이터 부재로 판단하지 않습니다.</p>}
          {mismatchedDates && <p className="data-status-date-warning" role="status">시장 기준일 불일치 · 동일 날짜의 자료로 간주하지 않습니다.</p>}
          {dashboardError && <p role="status">최근 시장 조회 실패 · 이전 조회가 있다면 참고용입니다.</p>}
          <small>설정 조회만으로 현재 시장의 최신성 또는 실제 제공처 연결을 검증하지 않습니다.</small>
          {onOpenMarket && <button type="button" className="data-status-link" onClick={onOpenMarket}>시장 현황에서 기준일 확인</button>}
        </section>

        {task && (
          <section className={`data-status-task ${running ? "running" : task.status}`} aria-label="저장된 데이터 작업" aria-live="polite">
            <div>
              <span>{taskLabel(task)}</span>
              <strong>{task.message}</strong>
              <small>
                {task.status === "unknown" && task.current != null ? "마지막 확인 수치 · " : ""}
                {task.current != null && task.total != null && task.total > 0
                  ? `${task.current.toLocaleString()} / ${task.total.toLocaleString()}`
                  : task.current != null
                    ? `${task.current.toLocaleString()}건 처리`
                    : task.status === "unknown" ? "진행 정보 미확인" : running ? "진행 정보 확인 중" : "처리 수치 미기록"}
              </small>
              {task.status === "unknown" && <small>작업이 종료됐다고 판단하지 않습니다. 기존 작업 상태를 먼저 확인하세요.</small>}
            </div>
            <button type="button" onClick={onOpenTask}>
              {running ? "진행 보기" : task.status === "unknown" ? "상태 확인" : "결과 보기"}
            </button>
          </section>
        )}

        <section className="data-status-capabilities" aria-label="기능별 데이터 설정">
          <h3>기능별 설정 상태</h3>
          {refreshing && providers && <p className="data-status-previous" role="status">이전 설정 조회 결과 · 재확인 중</p>}
          <div className="data-status-capability-row">
            <div>
              <span>시장 가격·지수</span>
              <small>{krx.description}</small>
            </div>
            <strong className={`tone-${krx.tone}`}>{krx.label}</strong>
          </div>
          <div className="data-status-capability-row">
            <div>
              <span>기업·공시 정보</span>
              <small>{dart.description}</small>
            </div>
            <strong className={`tone-${dart.tone}`}>{dart.label}</strong>
          </div>
          <div className="data-status-capability-row">
            <div>
              <span>최근 뉴스</span>
              <small>{news.description}</small>
            </div>
            <strong className={`tone-${news.tone}`}>{news.label}</strong>
          </div>
          <div className="data-status-capability-row">
            <div>
              <span>증권사 연동</span>
              <small>{kis.description}</small>
            </div>
            <strong className={`tone-${kis.tone}`}>{kis.label}</strong>
          </div>
        </section>

        <details className="data-status-providers">
          <summary>기술 정보 보기</summary>
          <dl>
            <div>
              <dt>KRX</dt>
              <dd>
                <strong className={`tone-${krx.tone}`}>{providers == null ? "확인되지 않음" : providers.krx.configured ? "설정됨" : "설정 필요"}</strong>
                <span>{providers?.krx.role ?? "시장/일별 시세/지수"}</span>
              </dd>
            </div>
            <div>
              <dt>DART</dt>
              <dd>
                <strong className={`tone-${dart.tone}`}>{providers == null ? "확인되지 않음" : providers.dart.configured ? "설정됨" : "설정 필요"}</strong>
                <span>{providers?.dart.role ?? "기업/공시/재무"}</span>
              </dd>
            </div>
            <div>
              <dt>NAVER NEWS</dt>
              <dd>
                <strong className={`tone-${news.tone}`}>{providers == null ? "확인되지 않음" : providers.naver_news.configured ? "설정됨" : "설정 필요"}</strong>
                <span>{providers?.naver_news.role ?? "종목 최근 뉴스"}</span>
              </dd>
            </div>
            <div>
              <dt>KIS</dt>
              <dd>
                <strong className={`tone-${kis.tone}`}>{providers == null ? "확인되지 않음" : providers.kis.enabled ? "설정됨" : "사용 안 함"}</strong>
                <span>{providers?.kis.role ?? "선택적 증권사 연동"}</span>
              </dd>
            </div>
          </dl>
        </details>

        <details className="data-status-recovery">
          <summary>연결 오류 및 DB 복구 안내</summary>
          <p><strong>백엔드 연결 실패:</strong> 실행 터미널의 오류와 서버 실행 상태를 먼저 확인하세요. 연결이 안 된다는 이유만으로 DB를 복원하지 않습니다.</p>
          <p><strong>제공처 설정:</strong> 프로젝트의 로컬 .env 설정을 확인하세요. 키를 이 화면이나 채팅에 붙여넣지 않습니다. 키 없는 저장 시세 조회와 신규 데이터 수집은 별개입니다.</p>
          <p><strong>복원 중단 기록 발견:</strong> 서버·예약 작업을 중지한 상태로 기존 DB와 안전본을 보존하세요. 운영 DB에 자동 덮어쓰거나 중단 표시를 임의로 삭제하지 않습니다.</p>
          <p>프로젝트 루트에서 상태 확인만 실행:</p>
          <code>.\.venv\Scripts\python.exe tools/data/restore_recovery.py --check</code>
          <p>이 명령은 복원이나 전원 차단 테스트를 실행하지 않습니다. 중단 기록이 있으면 마스터 기술서의 격리 복구 및 명시적 해제 절차를 따르세요.</p>
        </details>

        <footer className="data-status-actions">
          <button type="button" className="secondary" onClick={onClose}>닫기</button>
        </footer>
      </aside>
    </div>
  );
}
