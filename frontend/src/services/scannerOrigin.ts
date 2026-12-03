import type { ScannerCandidate, ScannerResponse } from "./api";

export type ScannerOriginEvidence = {
  market: "KOSPI" | "KOSDAQ";
  code: string;
  basisDate: string;
  generatedAt: string | null;
  captureId: string | null;
  captureStatus: string | null;
  rank: number | null;
  action: string;
  strategy: string;
  reason: string;
  passed: number | null;
  total: number | null;
  riskStatus: string | null;
  warnings: string[];
  missing: string[];
  invalidation: number | null;
  next: string | null;
  horizon: string | null;
  horizonStatus: string | null;
};

const string = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : null;
const numeric = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const strings = (v: unknown) => Array.isArray(v) ? v.map(string).filter((s): s is string => s !== null) : [];
const date = (v: unknown) => {
  const raw = string(v);
  if (!raw) return null;
  const compact = raw.replace(/-/g, "");
  return /^\d{8}$/.test(compact) ? compact.slice(0,4)+"-"+compact.slice(4,6)+"-"+compact.slice(6) : null;
};

export function scannerOriginEvidence(candidate: ScannerCandidate, result: ScannerResponse): ScannerOriginEvidence | null {
  const matches = [...result.candidates, ...result.more_candidates].filter(
    c => c.market === candidate.market && c.code === candidate.code && date(c.data_date) === date(candidate.data_date));
  if (matches.length !== 1 || !date(candidate.data_date)) return null;
  // Use the original member of the source response, not a UI projection.
  candidate = matches[0];
  return normalizeScannerOrigin({
    market: candidate.market, code: candidate.code, basisDate: candidate.data_date,
    generatedAt: result.generated_at,
    captureId: result.prospective_capture?.canonical_capture_id || result.prospective_capture?.capture_id,
    captureStatus: result.prospective_capture?.status,
    rank: candidate.priority?.rank, action: candidate.action_label || candidate.action,
    strategy: candidate.strategy_easy_name || candidate.strategy_name || candidate.strategy,
    reason: candidate.reason,
    passed: candidate.conditions.passed, total: candidate.conditions.total,
    riskStatus: candidate.risk.status, warnings: candidate.risk.warnings,
    missing: (candidate.conditions.top_missing ?? []).map(item => item.label || item.raw),
    invalidation: candidate.entry_risk_guide?.risk?.invalidation_price,
    next: candidate.user_action?.detail,
    horizon: result.horizon_context?.intent,
    horizonStatus: result.horizon_context?.support_status,
  }, candidate.market, candidate.code);
}

/** Session references are display-only, never authenticated DB evidence. */
export function normalizeScannerOrigin(value: unknown, market: string, code: string): ScannerOriginEvidence | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string,unknown>;
  const basisDate=date(v.basisDate);
  const action=string(v.action), strategy=string(v.strategy), reason=string(v.reason);
  if ((market !== "KOSPI" && market !== "KOSDAQ") || v.market !== market
      || v.code !== code || !code || !basisDate || !action || !strategy) return null;
  return {
    market, code, basisDate, action, strategy, reason: reason ?? "당시 상세 사유 미기록",
    generatedAt: string(v.generatedAt), captureId: string(v.captureId), captureStatus: string(v.captureStatus),
    rank: numeric(v.rank), passed: numeric(v.passed), total: numeric(v.total),
    riskStatus: string(v.riskStatus), warnings: strings(v.warnings), missing: strings(v.missing),
    invalidation: numeric(v.invalidation), next: string(v.next),
    horizon: string(v.horizon), horizonStatus: string(v.horizonStatus),
  };
}
