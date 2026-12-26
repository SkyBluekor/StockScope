import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { searchStocks, type StockSearchItem } from "../services/api";
import { useScannerSession } from "./scannerSession";
import EmbeddedScanner from "./EmbeddedScanner";
import {
  addManualTrackedItem,
  addScannerTrackedItem,
  closeTrackedRecommendation,
  deleteTrackedRecommendation,
  listTrackedRecommendations,
  previewManualTrackedItem,
  refreshActiveTrackedRecommendations,
  refreshTrackedRecommendation,
  TrackingApiError,
  type ManualTrackPreview,
  type RecommendationPerformance,
  type TrackedRecommendation,
} from "../services/trackingApi";
import "../tracking.css";

type UnknownRecord = Record<string, unknown>;
type SourceFilter = "ALL" | "SCANNER" | "MANUAL";
type StatusFilter = "ALL" | "ACTIVE" | "CLOSED";

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {};
}
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function numberValue(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function priceValue(value: unknown): string | number | null {
  return typeof value === "string" || typeof value === "number" ? value : null;
}
function krw(value: string | number | null | undefined) {
  if (value == null || value === "") return "-";
  const n = Number(value);
  return Number.isFinite(n) ? `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(n)}원` : "-";
}
function dateText(value: string | null | undefined) { return value ? value.replace(/-/g, ".") : "-"; }
function pct(value: string | null | undefined) {
  if (value == null || value === "") return "-";
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}
function pctTone(value: string | null | undefined) {
  const n = Number(value);
  return !Number.isFinite(n) || n === 0 ? "neutral" : n > 0 ? "positive" : "negative";
}
function touchLabel(enabled: boolean, day: string | null) {
  return enabled ? `도달${day ? ` · ${dateText(day)}` : ""}` : "미도달";
}
function hasScannerSource(row: TrackedRecommendation) { return row.has_scanner_source || row.source === "SCANNER"; }
function hasManualSource(row: TrackedRecommendation) { return row.has_manual_source || row.source === "MANUAL"; }
function sourceLabel(row: TrackedRecommendation) {
  if (hasScannerSource(row) && hasManualSource(row)) return "추천 · 직접";
  return hasManualSource(row) ? "직접" : "추천";
}
function sourceDetailLabel(row: TrackedRecommendation) {
  if (hasScannerSource(row) && hasManualSource(row)) return "Scanner 추천 · 직접 추가";
  return hasManualSource(row) ? "직접 추가" : "Scanner 추천";
}
function upsertTrackedRow(current: TrackedRecommendation[], row: TrackedRecommendation) {
  const rest = current.filter((item) => item.id !== row.id);
  return [row, ...rest];
}
function trackingStateLabel(status: string) {
  return status === "ACTIVE" ? "추적 중" : "종료";
}
function entryRuleAvailable(row: TrackedRecommendation) {
  const sourceSnapshot = Object.keys(row.scanner_snapshot ?? {}).length ? row.scanner_snapshot : row.snapshot;
  const candidate = asRecord(sourceSnapshot.candidate);
  const guide = asRecord(candidate.entry_risk_guide);
  const rule = asRecord(guide.price_rule);
  return ["RANGE", "ABOVE", "AT_OR_BELOW"].includes(String(rule.kind ?? "").toUpperCase());
}
function entryLabel(row: TrackedRecommendation) {
  if (!hasScannerSource(row) || !row.entry_price) return "-";
  if (!entryRuleAvailable(row)) return "판정 불가";
  if (!row.performance?.latest_close) return "관측 미확인";
  return touchLabel(Boolean(row.performance.entry_touched), row.performance.entry_touch_date ?? null);
}
function candidatePricePlan(candidate: UnknownRecord) {
  const guide = asRecord(candidate.entry_risk_guide);
  const rule = asRecord(guide.price_rule);
  const risk = asRecord(guide.risk);
  const entry = priceValue(rule.display_trigger_price) ?? priceValue(rule.trigger_price) ?? priceValue(rule.display_reference_price)
    ?? priceValue(rule.reference_price) ?? priceValue(candidate.entry) ?? priceValue(candidate.entry_price);
  const stop = priceValue(risk.display_stop_zone_high) ?? priceValue(risk.stop_zone_high) ?? priceValue(risk.stop_price)
    ?? priceValue(candidate.stop) ?? priceValue(candidate.stop_price);
  const target1 = priceValue(risk.display_target1_price) ?? priceValue(risk.target1_price)
    ?? priceValue(candidate.target1) ?? priceValue(candidate.target1_price);
  const target2 = priceValue(risk.display_target2_price) ?? priceValue(risk.target2_price)
    ?? priceValue(candidate.target2) ?? priceValue(candidate.target2_price);
  return { entry, stop, target1, target2 };
}

function PerformanceCells({ performance }: { performance: RecommendationPerformance | null }) {
  if (!performance || !performance.latest_close) {
    return <><td>-</td><td className="tracking-muted">{performance?.price_status === "WAITING" ? "가격 대기" : "성과 미확인"}</td><td>-</td><td>-</td><td>{performance?.trading_days == null ? "-" : `${performance.trading_days}D`}</td></>;
  }
  return <>
    <td>{krw(performance.latest_close)}<small className="tracking-price-date">{dateText(performance.latest_date)}{performance.price_status === "STALE" ? " · 지연" : ""}</small></td>
    <td className={`tracking-return ${pctTone(performance.current_return_pct)}`}>{pct(performance.current_return_pct)}</td>
    <td className={`tracking-return ${pctTone(performance.mfe_pct)}`}>{pct(performance.mfe_pct)}</td>
    <td className={`tracking-return ${pctTone(performance.mae_pct)}`}>{pct(performance.mae_pct)}</td>
    <td>{performance.trading_days}D</td>
  </>;
}

export default function RecommendationTracking({target}: {
  target?: {market:string; code:string; date:string} | null;
}) {
  const [adding, setAdding] = useState(false);
  const scannerSession = useScannerSession();
  const result = asRecord(scannerSession?.result);
  const scannerDate = text(result.requested_as_of);
  const candidates = [
    ...(Array.isArray(result.candidates) ? result.candidates : []),
    ...(Array.isArray(result.more_candidates) ? result.more_candidates : []),
  ].map(asRecord);

  const matches = target ? candidates.filter(c => c.market === target.market && c.code === target.code && c.data_date === target.date) : [];
  const focused = matches.length === 1 ? matches[0] : null;
  const [rows, setRows] = useState<TrackedRecommendation[]>([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const listRequestRef = useRef(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lastMarketDate, setLastMarketDate] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [manualQuery, setManualQuery] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [manualRows, setManualRows] = useState<StockSearchItem[]>([]);
  const [manualSelected, setManualSelected] = useState<StockSearchItem | null>(null);
  const [manualPreview, setManualPreview] = useState<ManualTrackPreview | null>(null);

  async function loadRows() {
    const request = ++listRequestRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const next = await listTrackedRecommendations();
      if (!Array.isArray(next)) throw new Error("추적 목록 응답 형식이 올바르지 않습니다. 다시 조회하세요.");
      if (request !== listRequestRef.current) return;
      setRows(next);
      setListLoaded(true);
      const dates = next.map((row) => row.performance?.market_date).filter((value): value is string => Boolean(value));
      dates.sort();
      setLastMarketDate(dates[dates.length - 1] ?? null);
    } catch (error) {
      if (request === listRequestRef.current) setListError(error instanceof Error ? error.message : "종목 성과 추적 목록을 불러오지 못했습니다.");
    } finally {
      if (request === listRequestRef.current) setListLoading(false);
    }
  }

  useEffect(() => { void loadRows(); return () => { listRequestRef.current += 1; }; }, []);

  const scannerTrackingStatus = useMemo(
    () => new Map(rows.filter(hasScannerSource).map((row) => [`${row.market}:${row.ticker}:${row.recommendation_date}`, row.status])),
    [rows],
  );
  const manualActiveKeys = useMemo(
    () => new Set(rows.filter((row) => hasManualSource(row) && row.status === "ACTIVE").map((row) => `${row.market}:${row.ticker}`)),
    [rows],
  );
  const selectedManualKey = manualSelected ? `${manualSelected.market}:${manualSelected.code}` : null;
  const selectedManualActive = selectedManualKey ? manualActiveKeys.has(selectedManualKey) : false;
  const selectedManualSameDayClosed = Boolean(
    manualSelected && manualPreview && rows.some((row) =>
      hasManualSource(row)
      && row.status === "CLOSED"
      && row.market === manualSelected.market
      && row.ticker === manualSelected.code
      && row.recommendation_date === manualPreview.reference_date,
    ),
  );
  const activeCount = rows.filter((row) => row.status === "ACTIVE").length;
  const sourceCounts = {
    ALL: rows.length,
    SCANNER: rows.filter(hasScannerSource).length,
    MANUAL: rows.filter(hasManualSource).length,
  };
  const statusCounts = {
    ALL: rows.length,
    ACTIVE: activeCount,
    CLOSED: rows.filter((row) => row.status === "CLOSED").length,
  };
  const sortedRows = [...rows].sort((a, b) => {
    if (a.status !== b.status) return a.status === "ACTIVE" ? -1 : 1;
    const dateOrder = b.recommendation_date.localeCompare(a.recommendation_date);
    return dateOrder || a.ticker.localeCompare(b.ticker);
  });
  const visibleRows = sortedRows.filter((row) =>
    (sourceFilter === "ALL" || (sourceFilter === "SCANNER" ? hasScannerSource(row) : hasManualSource(row)))
    && (statusFilter === "ALL" || row.status === statusFilter),
  );

  async function addScanner(candidate: UnknownRecord) {
    const ticker = text(candidate.code);
    const name = text(candidate.name);
    const market = text(candidate.market);
    const recommendationDate = text(candidate.data_date) ?? scannerDate;
    if (!ticker || !name || !market || !recommendationDate) {
      setMessage("이 추천은 기준일 또는 종목 정보가 부족해 추적할 수 없습니다.");
      return;
    }
    const key = `${market}:${ticker}:${recommendationDate}`;
    const plan = candidatePricePlan(candidate);
    setBusyKey(key); setMessage(null);
    try {
      const response = await addScannerTrackedItem({
        ticker, name, market, recommendation_date: recommendationDate,
        scanner_version: text(result.scanner_version) ?? text(result.version),
        scanner_baseline: text(result.scanner_baseline) ?? text(result.baseline_id),
        strategy: text(candidate.strategy) ?? text(candidate.strategy_easy_name),
        decision_status: text(candidate.decision_status) ?? text(candidate.status) ?? text(candidate.action_label),
        rank: numberValue(candidate.rank),
        entry_price: plan.entry, stop_price: plan.stop, target1_price: plan.target1, target2_price: plan.target2,
        snapshot: { scanner_result_date: scannerDate, candidate },
      });
      setRows((current) => upsertTrackedRow(current, response.item));
      const merged = !response.created && response.item.has_manual_source && response.item.has_scanner_source;
      setMessage(response.created ? `${name} ${ticker} 추천을 추적하기 시작했습니다.` : merged ? `${name} ${ticker} 기존 추적에 Scanner 추천 정보를 합쳤습니다.` : `${name} ${ticker} 추천은 이미 저장되어 있습니다.`);
      void loadRows();
    } catch (error) {
      setMessage(error instanceof TrackingApiError ? error.message : error instanceof Error ? error.message : "추천 추적 추가에 실패했습니다.");
    } finally { setBusyKey(null); }
  }

  async function runManualSearch() {
    const query = manualQuery.trim();
    if (!query) return setMessage("종목명이나 종목코드를 입력해주세요.");
    setManualBusy(true); setMessage(null); setManualSelected(null); setManualPreview(null);
    try {
      const response = await searchStocks(query);
      setManualRows(response.rows);
      if (!response.rows.length) setMessage("검색 결과가 없습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "종목 검색에 실패했습니다.");
    } finally { setManualBusy(false); }
  }

  async function selectManual(item: StockSearchItem) {
    setManualSelected(item); setManualPreview(null); setManualBusy(true); setMessage(null);
    try {
      setManualPreview(await previewManualTrackedItem({ ticker: item.code, name: item.name, market: item.market }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "최신 확정 종가를 확인하지 못했습니다.");
    } finally { setManualBusy(false); }
  }

  async function addManual() {
    if (!manualSelected) return;
    setManualBusy(true); setMessage(null);
    try {
      const response = await addManualTrackedItem({ ticker: manualSelected.code, name: manualSelected.name, market: manualSelected.market });
      setRows((current) => upsertTrackedRow(current, response.item));
      const merged = !response.created && response.item.has_manual_source && response.item.has_scanner_source;
      setMessage(response.created ? `${manualSelected.name} ${manualSelected.code} 직접 추적을 시작했습니다.` : merged ? `${manualSelected.name} ${manualSelected.code} 기존 추천 추적에 직접 출처를 합쳤습니다.` : `${manualSelected.name} ${manualSelected.code}은 이미 직접 추적 중입니다.`);
      void loadRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "직접 추적 추가에 실패했습니다.");
    } finally { setManualBusy(false); }
  }

  async function close(id: string) {
    const row = rows.find((item) => item.id === id);
    if (!row) return;
    if (!window.confirm(`${row.name} ${row.ticker} 추적을 종료하시겠습니까?\n현재 확보된 거래일까지의 성과가 고정됩니다.`)) return;
    setBusyKey(id); setMessage(null);
    try {
      const updated = await closeTrackedRecommendation(id);
      setRows((current) => upsertTrackedRow(current, updated));
      setMessage(`${updated.name} ${updated.ticker} 추적을 종료했습니다.`);
      void loadRows();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "추적 종료에 실패했습니다.");
    } finally { setBusyKey(null); }
  }

  async function remove(row: TrackedRecommendation) {
    if (row.status !== "CLOSED") {
      setMessage("추적 중인 기록은 먼저 종료한 뒤 삭제할 수 있습니다.");
      return;
    }
    const scannerWarning = hasScannerSource(row)
      ? "\n이 기록은 Scanner 추천 성과 분석 자료에 사용될 수 있습니다."
      : "";
    if (!window.confirm(`${row.name} ${row.ticker} 추적 기록을 삭제하시겠습니까?${scannerWarning}\n추천 당시 정보와 누적 성과도 함께 삭제되며 되돌릴 수 없습니다.`)) return;
    setBusyKey(row.id); setMessage(null);
    try {
      await deleteTrackedRecommendation(row.id);
      setExpandedId((current) => current === row.id ? null : current);
      await loadRows();
      setMessage(`${row.name} ${row.ticker} 추적 기록을 삭제했습니다.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "추적 기록 삭제에 실패했습니다.");
    } finally { setBusyKey(null); }
  }

  async function refreshOne(id: string) {
    const before = rows.find((row) => row.id === id)?.performance ?? null;
    setBusyKey(id); setMessage(null);
    try {
      const updated = await refreshTrackedRecommendation(id);
      setRows((current) => current.map((row) => row.id === id ? updated : row));
      if (updated.performance?.market_date) setLastMarketDate(updated.performance.market_date);
      const after = updated.performance;
      const changed = Boolean(after) && (
        before?.market_date !== after?.market_date
        || before?.latest_date !== after?.latest_date
        || before?.latest_close !== after?.latest_close
        || before?.trading_days !== after?.trading_days
        || before?.current_return_pct !== after?.current_return_pct
      );
      setMessage(changed
        ? `${updated.name} ${updated.ticker} · ${dateText(after?.market_date)}까지 최신 데이터를 반영했습니다.`
        : "새로운 확정 거래일이 없습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "성과 갱신에 실패했습니다.");
    } finally { setBusyKey(null); }
  }

  async function refreshAll() {
    setBulkBusy(true); setMessage(null);
    try {
      const summary = await refreshActiveTrackedRecommendations();
      setLastMarketDate(summary.latest_market_date);
      await loadRows();
      const base = `성과 갱신 완료 · 변경 ${summary.updated} · 동일 ${summary.unchanged}`;
      if (summary.failed) setMessage(`${base} · 실패 ${summary.failed}`);
      else if (summary.updated === 0) setMessage("새로운 확정 거래일이 없습니다.");
      else setMessage(base);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "최신 데이터 반영에 실패했습니다.");
    } finally { setBulkBusy(false); }
  }

  function candidateAction(candidate: UnknownRecord, index: number) {
    const ticker = text(candidate.code) ?? "-";
    const name = text(candidate.name) ?? "종목";
    const market = text(candidate.market) ?? "KRX";
    const day = text(candidate.data_date) ?? scannerDate ?? "";
    const key = [market,ticker,day].join(":");
    const status = scannerTrackingStatus.get(key);
    const label = status === "ACTIVE" ? "추적 중" : status === "CLOSED" ? "추적 종료됨" : busyKey === key ? "추가 중…" : "추적 시작";
    return <div className="tracking-candidate" key={key+":"+index}>
      <div><strong>{name} <small>{market} · {ticker}</small></strong>
        <span>{dateText(day)} · {text(candidate.action_label) ?? text(candidate.strategy_easy_name) ?? "추천 후보"}</span>
      </div>
      <button disabled={!listLoaded || listLoading || !!listError || !!status || !!busyKey}
        onClick={() => void addScanner(candidate)}>{label}</button>
    </div>;
  }

  function renderRowActions(row: TrackedRecommendation) {
    return (row.status === "ACTIVE" ? <><button className="tracking-text-button" disabled={busyKey === row.id || listLoading || Boolean(listError)} onClick={() => void refreshOne(row.id)}>최신 반영</button><button className="tracking-text-button tracking-stop" disabled={busyKey === row.id || listLoading || Boolean(listError)} onClick={() => void close(row.id)}>추적 종료</button></> : <button className="tracking-text-button tracking-delete" disabled={busyKey === row.id || listLoading || Boolean(listError)} onClick={() => void remove(row)}>기록 삭제</button>);
  }

  return (
    <section className="tracking-workspace tracking-unified">
      <header className="tracking-head">
        <div><h1>직접 추적</h1><p>확정 종가 기준 관측 성과 · 실제 계좌 손익과 별개</p></div>
        <div className="tracking-summary"><div><strong>{listLoaded ? activeCount : "—"}</strong><span>{listError && listLoaded ? "추적 중 · 이전 조회" : "추적 중"}</span></div><button disabled={bulkBusy || listLoading || Boolean(listError) || activeCount === 0} onClick={() => void refreshAll()}>{bulkBusy ? "반영 중…" : "최신 데이터 반영"}</button></div>
      </header>

      {target && <section className="tracking-source flow-target" aria-label="선택한 후보 추적">
        {focused ? candidateAction(focused, -1) : <p role="alert">선택한 후보와 현재 결과가 다릅니다. 후보 목록에서 다시 선택하세요.</p>}
      </section>}
      <div className="tracking-meta-line"><span>최근 반영 {dateText(lastMarketDate)}{listLoading && listLoaded ? " · 재조회 중" : listError && listLoaded ? " · 이전 조회" : ""}</span><span>시작일 다음 거래일부터 성과 계산</span></div>
      {message && <div className="tracking-notice" role="status">{message}</div>}

      <section className="tracking-list tracking-list-always" aria-labelledby="tracking-list-heading">
        <div className="tracking-section-head"><div><h2 id="tracking-list-heading">추적 중인 종목</h2></div><button type="button" className="tracking-add-shortcut" aria-expanded={adding} aria-controls="tracking-add" onClick={() => {
          setAdding(true);
          requestAnimationFrame(()=>document.getElementById("tracking-add-heading")?.focus());
        }}>+ 추적 종목 추가</button></div>
        <div className="tracking-list-filters"><div className="tracking-filter-group"><span className="tracking-filter-label">출처</span>{(["ALL", "SCANNER", "MANUAL"] as SourceFilter[]).map((value) => <button key={value} title={value === "SCANNER" ? "Scanner가 찾은 종목" : value === "MANUAL" ? "직접 추가한 종목" : "모든 추적 종목"} className={sourceFilter === value ? "active" : ""} onClick={() => setSourceFilter(value)}>{value === "ALL" ? "전체" : value === "SCANNER" ? "추천" : "직접"} <small>{listLoaded ? sourceCounts[value] : "—"}</small></button>)}</div><div className="tracking-filter-group"><span className="tracking-filter-label">상태</span>{(["ALL", "ACTIVE", "CLOSED"] as StatusFilter[]).map((value) => <button key={value} className={statusFilter === value ? "active" : ""} onClick={() => setStatusFilter(value)}>{value === "ALL" ? "전체 상태" : value === "ACTIVE" ? "추적 중" : "종료"} <small>{listLoaded ? statusCounts[value] : "—"}</small></button>)}</div></div>
        {listError && <div className="tracking-list-error" role="alert"><div><strong>{listLoaded ? "목록 재조회 실패 · 이전 조회 결과" : "추적 목록 조회 실패"}</strong><p>{listError}</p></div><button type="button" disabled={listLoading} onClick={() => void loadRows()}>목록 다시 조회</button></div>}
        {listLoading && !listLoaded ? <p className="tracking-empty" role="status">추적 목록 조회 중</p> : !listLoaded ? <p className="tracking-empty">등록된 추적 종목 수를 확인할 수 없습니다.</p> : visibleRows.length === 0 ? <div className="tracking-empty tracking-empty-action"><strong>{rows.length === 0 ? "아직 추적 중인 종목이 없습니다." : "현재 필터에 맞는 추적 기록이 없습니다."}</strong><span>{rows.length === 0 ? "추적 종목 추가에서 후보를 선택하거나 검색하세요." : "다른 출처 또는 상태 필터를 선택해보세요."}</span></div> : (
          <div className="tracking-table-wrap" tabIndex={0} role="region" aria-label="추적 성과 표 · 가로 스크롤 가능"><table className="tracking-table" role="table"><thead role="rowgroup"><tr role="row"><th>종목</th><th>출처</th><th>시작일</th><th title="추적을 시작한 거래일의 확정 종가">기준가</th><th title="가장 최근 반영된 확정 종가">최근 종가</th><th scope="col" aria-label="현재 성과" title="기준가 대비 최신 성과">현재 성과</th><th title="추적 시작 이후 가장 많이 상승했던 폭">최대 상승</th><th title="추적 시작 이후 가장 많이 하락했던 폭">최대 하락</th><th>경과</th><th>상태</th><th>관리</th></tr></thead><tbody role="rowgroup">
            {visibleRows.map((row) => <Fragment key={row.id}>
              <tr role="row" className={expandedId === row.id ? "selected" : undefined}>
                <td><button className="tracking-row-button" aria-expanded={expandedId === row.id} onClick={() => setExpandedId((current) => current === row.id ? null : row.id)}><strong>{row.name} <small>{row.ticker}</small></strong><small className="tracking-compact-state">{trackingStateLabel(row.status)} · {sourceLabel(row)}</small></button></td>
                <td><span className="tracking-source-text">{sourceLabel(row)}</span></td><td>{dateText(row.recommendation_date)}</td><td>{krw(row.reference_price)}</td><PerformanceCells performance={row.performance} /><td>{trackingStateLabel(row.status)}{row.status === "CLOSED" && row.closed_market_date ? ` · ${dateText(row.closed_market_date)}` : ""}</td>
                <td>{renderRowActions(row)}</td>
              </tr>
              {expandedId === row.id && <tr role="row" className="tracking-detail-row"><td colSpan={11}><div className="tracking-detail"><div className="tracking-detail-title"><div><strong>{row.name} {row.ticker}</strong><span>{sourceDetailLabel(row)} · 기준 {dateText(row.recommendation_date)} {krw(row.reference_price)}</span></div><span>{hasScannerSource(row) ? `${row.decision_status ?? "추천"}${row.rank ? ` · Rank ${row.rank}` : ""}` : "확정 종가 기준 추적"}</span></div>{(!row.performance || !row.performance.latest_close) && <p className="tracking-waiting-note">{row.performance?.price_status === "WAITING" ? "확정 종가 관측 대기 중입니다." : "관측 자료를 확인하지 못했습니다."}</p>}<div className="tracking-detail-grid"><dl><dt>최근 확정 종가</dt><dd>{krw(row.performance?.latest_close)}</dd><dt>관측일</dt><dd>{dateText(row.performance?.latest_date)}</dd><dt>현재 성과</dt><dd className={`tracking-return ${pctTone(row.performance?.current_return_pct)}`}>{pct(row.performance?.current_return_pct)}</dd><dt>최대 상승</dt><dd>{pct(row.performance?.mfe_pct)}</dd><dt>최대 하락</dt><dd>{pct(row.performance?.mae_pct)}</dd><dt>관측 거래일</dt><dd>{row.performance?.trading_days == null ? "-" : `${row.performance.trading_days}일`}</dd><dt>추적 상태</dt><dd>{trackingStateLabel(row.status)}{row.closed_market_date ? ` · ${dateText(row.closed_market_date)}` : ""}</dd></dl><dl><dt>5D</dt><dd>{pct(row.performance?.return_5d)}</dd><dt>10D</dt><dd>{pct(row.performance?.return_10d)}</dd><dt>20D</dt><dd>{pct(row.performance?.return_20d)}</dd></dl>{hasScannerSource(row) ? <dl><dt>Scanner</dt><dd>{row.scanner_version ?? "-"}</dd><dt>전략</dt><dd>{row.strategy ?? "-"}</dd><dt>진입 참고</dt><dd>{entryLabel(row)}</dd><dt>손절 참고</dt><dd>{row.stop_price ? row.performance?.latest_close ? touchLabel(Boolean(row.performance.stop_touched), row.performance.stop_touch_date ?? null) : "관측 미확인" : "-"}</dd><dt>1차 목표</dt><dd>{row.target1_price ? row.performance?.latest_close ? touchLabel(Boolean(row.performance.target1_touched), row.performance.target1_touch_date ?? null) : "관측 미확인" : "-"}</dd><dt>2차 목표</dt><dd>{row.target2_price ? row.performance?.latest_close ? touchLabel(Boolean(row.performance.target2_touched), row.performance.target2_touch_date ?? null) : "관측 미확인" : "-"}</dd></dl> : <dl><dt>추적 출처</dt><dd>직접 추가</dd><dt>기준</dt><dd>확정 종가</dd><dt>추적 상태</dt><dd>{trackingStateLabel(row.status)}</dd></dl>}</div><div className="tracking-compact-actions">{renderRowActions(row)}</div></div></td></tr>}
            </Fragment>)}
          </tbody></table></div>
        )}
      </section>

      <section hidden={!adding} id="tracking-add" className="tracking-add-workflow" aria-labelledby="tracking-add-heading">
        <div className="tracking-flow-head">
          <h2 id="tracking-add-heading" tabIndex={-1}>후보를 찾거나 직접 검색</h2>
          <button className="tracking-text-button" onClick={()=>setAdding(false)}>접기</button>
        </div>

        <EmbeddedScanner />

      <section className="tracking-source tracking-scanner-source">
        <div className="tracking-section-head"><div><span>Scanner 결과 · 최근 추천 후보</span><h2>찾은 후보</h2></div><small>{scannerSession ? `기준일 ${dateText(scannerDate)} · ${candidates.length}종목` : "최근 Scanner 결과 없음"}</small></div>
        {!scannerSession ? <p className="tracking-empty tracking-empty-compact">후보 찾기를 실행하면 결과가 여기에 표시됩니다.</p> : candidates.length === 0 ? <p className="tracking-empty">이번 Scanner 실행에는 추천 후보가 없습니다.</p> : (
          <div className="tracking-candidates tracking-candidates-all">
            {candidates.map(candidateAction)}
          </div>
        )}
      </section>

      <section className="tracking-source tracking-search-primary">
        <div className="tracking-section-head"><div><span>직접 검색</span><h2>원하는 종목 직접 찾기</h2></div><small>종목명 또는 코드 입력 · 기준일과 기준가는 자동</small></div>
        <div className="tracking-manual-search"><input value={manualQuery} onChange={(e) => setManualQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void runManualSearch(); }} placeholder="예: 삼성전자 또는 005930" /><button disabled={manualBusy} onClick={() => void runManualSearch()}>{manualBusy ? "검색 중…" : "검색"}</button></div>
        {manualRows.length > 0 && <div className="tracking-search-results">{manualRows.map((item) => {
          const key = `${item.market}:${item.code}`;
          const tracked = manualActiveKeys.has(key);
          return <button key={key} disabled={tracked} className={manualSelected?.code === item.code && manualSelected.market === item.market ? "selected" : ""} onClick={() => void selectManual(item)}><strong>{item.name} <small>{item.code}</small></strong><span>{tracked ? "추적 중" : item.market}</span></button>;
        })}</div>}
        {manualSelected && <div className="tracking-manual-preview-wrap"><div className="tracking-manual-preview"><div><span>선택 종목</span><strong>{manualSelected.name} <small>{manualSelected.code}</small></strong></div><div><span>추적 기준</span><strong>{manualPreview ? `${dateText(manualPreview.reference_date)} 확정 종가 · ${krw(manualPreview.reference_price)}` : "확정 종가 확인 중"}</strong></div><button disabled={!listLoaded || listLoading || Boolean(listError) || !manualPreview || manualBusy || selectedManualActive || selectedManualSameDayClosed} onClick={() => void addManual()}>{manualBusy ? "처리 중…" : selectedManualActive ? "추적 중" : selectedManualSameDayClosed ? "다음 거래일부터 가능" : "추적 시작"}</button></div>{selectedManualSameDayClosed && <p className="tracking-manual-policy-note">이 종목은 같은 확정 거래일에 직접 추적을 종료했습니다. 새로운 확정 거래일이 생긴 뒤 다시 추적할 수 있습니다.</p>}</div>}
      </section>
      </section>

    </section>
  );
}
