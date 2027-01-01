import { SimulationApiError } from "./simulationApi";

type ApiErrorPayload = {
  detail?: string | { code?: string; message?: string };
};

async function jevJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(input, init);
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const body = (
      payload && typeof payload === "object" ? payload : {}
    ) as ApiErrorPayload;
    const detail = body.detail;
    const message = typeof detail === "string"
      ? detail
      : detail?.message ?? "TypeSafe Jev API 오류 (" + response.status + ")";
    const code = typeof detail === "object" && detail
      ? detail.code ?? null
      : null;
    throw new SimulationApiError(message, response.status, code);
  }
  return payload as T;
}

export type JevStatus = {
  available: boolean;
  engine: "TYPESAFE_V2" | string;
  core_status: string;
  trial_status: string;
  enabled: boolean;
  network_enabled: boolean;
  protocol_id: string | null;
  protocol_status: string | null;
  recruitment: {
    total: number;
    callable: number;
    skipped: number;
  };
  review_status: {
    pending: number;
    valid: number;
    error: number;
    late: number;
    interrupted: number;
  };
  disposition: {
    pass_through: number;
    review_required: number;
    abstain: number;
  };
  cost: {
    known_cost_usd: number;
    unknown_cost_count: number;
    reserved_exposure_usd: number;
  };
  code?: string;
};

export type JevMonitorItem = {
  capture_id: string;
  sample_index: number;
  market: string;
  ticker: string;
  name: string;
  recruitment_id: string;
  review_id: string | null;
  callable: boolean;
  skip_reason: string | null;
  operational_status:
    | "PENDING"
    | "VALID"
    | "ERROR"
    | "LATE"
    | "SKIPPED"
    | "INTERRUPTED"
    | string;
  disposition:
    | "PASS_THROUGH"
    | "REVIEW_REQUIRED"
    | "ABSTAIN"
    | null
    | string;
  uncertainty_reason: string | null;
  failure_code: string | null;
  integrity_status: string;
  model_identity_status: string | null;
  completed_at: string | null;
  latency_ms: number | null;
  reason_codes: string[];
};

export type JevReviewSummary = {
  total: number;
  pending: number;
  complete: number;
  review_required: number;
  abstain: number;
  error: number;
  late: number;
  skipped: number;
  interrupted: number;
};

export type JevReviewResponse = {
  available: boolean;
  engine: "TYPESAFE_V2" | string;
  capture_id: string;
  summary: JevReviewSummary;
  items: JevMonitorItem[];
  code?: string;
};

export function getJevStatus() {
  return jevJson<JevStatus>("/api/simulation/jev/status");
}

export function getJevReviews(captureId: string) {
  const params = new URLSearchParams({ capture_id: captureId });
  return jevJson<JevReviewResponse>(
    "/api/simulation/jev/reviews?" + params.toString(),
  );
}


export type JevReviewFeature = {
  execution_mode: "BASELINE_WITH_JEV" | string;
  feature_status: "DISABLED_VALIDATION_PENDING" | "ACTIVE" | string;
  available: boolean;
  reason: string;
};

/** Explicit, read-only JEV-B question-fit check for one frozen candidate. */
export type JevCandidateReviewFit = {
  capture_id: string;
  sample_index: number;
  market: string;
  ticker: string;
  snapshot_hash: string;
  question_scope: "V4_STRATEGY_RELATION_CONFLICT_ONLY";
  status: "LOCAL_ALREADY_RESOLVED" | "SOURCE_RIGHTS_HOLD" | "INPUT_CONTRACT_MISMATCH" | "NOT_ENTRY_CANDIDATE";
  reason_code: string;
  provider_eligible: false;
  external_model_calls: 0;
  db_writes: 0;
  historical_pit_verified: false;
  source_rights_approved: false;
  requires_new_question_contract: boolean;
};

export type JevCandidateFeature = JevReviewFeature & {
  candidate_review: JevCandidateReviewFit;
};

export function getJevCandidateReviewFit(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevCandidateFeature>(
    "/api/simulation/jev/review-feature?" + params.toString(),
  );
}

/** JEV-B3: one real frozen stock, Choice result (independent of V4 Noul). */
export type JevStockChoiceSaved = {
  id: string;
  review_identity: string;
  canonical_capture_id: string;
  sample_index: number;
  market: string;
  ticker: string;
  snapshot_hash: string;
  status: "RESERVED" | "VALID" | "UNKNOWN_BILLING";
  priority_choice: "CHECK_MISSING_EVIDENCE" | "CHECK_CONFLICTING_SIGNALS" |
    "CHECK_RISK_CONTEXT" | "NO_DISTINCT_REVIEW_PRIORITY" | null;
  model_requested: string;
  model_returned: string | null;
  approved_at: string;
  requested_at: string;
  completed_at: string | null;
  cost_usd: number | null;
  cost_unknown: boolean;
  cost_basis_ref?: string | null;
  error_code: string | null;
  usage: {input_tokens: number; output_tokens: number} | null;
};
export type JevStockChoicePreview = {
  version: "JEV_STOCK_REVIEW_ROUTING_V1";
  status: "NOT_READY" | "PREVIEW_READY";
  reason_code: string;
  approved_for_paid_call: false;
  approved_for_market_decision: false;
  model_requested: string;
  real_model_calls: 0;
  candidate: {
    capture_id: string; sample_index: number; market: string;
    ticker: string; snapshot_hash: string; horizon_intent: string;
  };
  latest_review: JevStockChoiceSaved | null;
  preview: null | {
    questions?: Record<string,unknown>;
    state: {
      review_scope: string; strategy_intent: string;
      review_notes: string; horizon_intent: string;
      internal_risk_rule_description: string;
    };
    request_body_sha256: string;
    review_identity: string;
    question_hash: string;
    model: string;
    cost_status: "UNKNOWN" | "ESTIMATED";
    cost_policy?: {
      price_ref: string;
      price_verified_date: string;
      usd_per_million_input_tokens: number;
      estimated_token_allowance: number;
      estimated_cost_ceiling_usd: number;
      user_single_call_limit_usd: number;
      wire_bytes: number;
      provider_hard_billing_limit: false;
      rate_is_estimate: true;
    } | null;
    expires_at_utc: string;
  };
  approval_token: string | null;
};

export function getJevStockChoicePreview(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevStockChoicePreview>(
    "/api/simulation/jev/stock-choice/preview?" + params.toString(),
  );
}

export function executeJevStockChoice(payload: {
  capture_id: string; sample_index: number; approval_token: string;
  request_body_sha256: string; explicit_approval: true;
}) {
  return jevJson<{status: string; reused: boolean; review: JevStockChoiceSaved}>(
    "/api/simulation/jev/stock-choice/reviews", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
    },
  );
}

/** B4 local first-party authored note; never a third-party market-data license. */
export type JevStockChoiceAuthored = {
  available: boolean;
  status: "STORED" | "NOT_REGISTERED" | "B4_LOCAL_AUTHORING_DISABLED";
  candidate?: {
    capture_id: string; sample_index: number; market: string;
    ticker: string; snapshot_hash: string; horizon_intent: string;
  };
  note_version?: number | null;
  note?: string | null;
  authored_at_utc?: string | null;
  original_authorship_self_attested?: boolean;
  third_party_transfer_approved?: false;
  provider_calls?: 0;
};

export function getJevStockChoiceAuthored(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevStockChoiceAuthored>(
    "/api/simulation/jev/stock-choice/authored?" + params.toString(),
  );
}

export function saveJevStockChoiceAuthored(payload: {
  capture_id: string; sample_index: number; note: string;
  original_authorship_attested: true;
  no_third_party_material_attested: true;
  external_ai_transfer_attested: true;
}) {
  return jevJson<{status: string; note_version: number}>(
    "/api/simulation/jev/stock-choice/authored", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
    },
  );
}

export function verifyJevStockChoiceModels() {
  return jevJson<{
    status: "VERIFIED"; model: string; expires_in_seconds: number;
    model_count: number; paid_model_calls: 0;
  }>("/api/simulation/jev/stock-choice/models/verify", {method: "POST"});
}

export type JevManualReviewRequest = {
  capture_id: string;
  sample_index: number;
  review_epoch?: number;
};

export type JevManualReviewResult = {
  status:
    | "NOT_REQUESTED"
    | "UNAVAILABLE"
    | "NOT_READY"
    | "QUEUED"
    | "RUNNING"
    | "PASS_THROUGH"
    | "REVIEW_REQUIRED"
    | "ABSTAIN"
    | "SKIPPED"
    | "ERROR"
    | string;
  reason: string;
  reused: boolean;
  baseline_reference: {
    requested_capture_id: string;
    capture_id: string | null;
    sample_index: number;
    snapshot_hash: string | null;
  };
  review_id: string | null;
  review_identity: string | null;
  execution_mode: "BASELINE_WITH_JEV" | string;
  feature_status: string;
  reason_codes: string[];
};

export function getJevReviewFeature() {
  return jevJson<JevReviewFeature>("/api/simulation/jev/review-feature");
}

export function requestJevReview(payload: JevManualReviewRequest) {
  return jevJson<JevManualReviewResult>("/api/simulation/jev/reviews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      capture_id: payload.capture_id,
      sample_index: payload.sample_index,
      review_epoch: payload.review_epoch ?? 0,
    }),
  });
}


/** LIVE-02: read-only local Scanner candidate diagnosis, never a model request. */
export type JevLocalReadiness = {
  version: string;
  capture_id: string;
  sample_index: number;
  identity: {
    snapshot_hash: string;
    signal_date: string | null;
    market: string;
    ticker: string;
    rank: number | null;
    strategy: string;
    action: string;
  };
  status: "LOCAL_READY" | "LOCAL_ONLY" | "NEEDS_EVIDENCE" | "SOURCE_RIGHTS_HOLD" | "NOT_ENTRY_CANDIDATE";
  local_readiness: string;
  local_v4_status: string;
  v4_semantic_status: string | null;
  input_contract: {
    horizon_intent: string | null;
    horizon_policy_version: string | null;
    horizon_support_status: string;
    horizon_reason_code: string | null;
    strategy_identity_status: string;
    original_strategy_identity: "CAPTURED_ORIGINAL" | "LEGACY_DERIVED_NOT_ORIGINAL" | "NOT_VERIFIED";
    capture_created_at: string | null;
    capture_started_at: string | null;
    capture_completed_at: string | null;
    source_first_published_at: null;
    source_publication_evidence: "UNVERIFIED";
  };
  integrity_reason_codes: string[];
  baseline_checks: Record<"rank" | "strategy" | "policy" | "engine" | "risk" | "dates", {
    status: string;
    code: string | null;
  }>;
  lineage_analysis_status: string;
  v4_outbound_lineage_status: string;
  source_origin_status: string;
  source_revision_status: string;
  publication_time_status: string;
  rights_status: string;
  transmission_decision: "NO_GO" | "NOT_REQUIRED" | "NOT_APPLICABLE";
  reason_codes: string[];
  model_review_executed: false;
  provider_eligible: false;
  actual_provider_calls: 0;
  db_writes: 0;
};

/** P5 local-only summary: these are NOT TypeSafe model results or permission. */
export type JevEntryRouting = {
  version: string;
  read_only: true;
  capture_id: string;
  canonical_capture_id: string | null;
  status: "COMPLETE" | "NO_ENTRY_CANDIDATE";
  entry_count: number;
  counts: Record<
    "LOCAL_MATCH" | "LOCAL_CONFLICT" | "LOCAL_INCOMPLETE" |
    "LOCAL_AMBIGUOUS" | "RESIDUAL_READY" | "RESIDUAL_BLOCKED" |
    "BLOCKED_EVIDENCE", number
  >;
  rows: Array<{
    sample_index: number;
    market: string;
    ticker: string;
    rank: number | null;
    snapshot_hash: string;
    routing: string;
    semantic_status: string | null;
    local_v4_status: string;
    v4_state_hash: string | null;
    strategy_identity: string;
    source_v2_valid: boolean;
    provider_decision: "HOLD";
    reason_codes: string[];
  }>;
  review_eligible_count: number;
  external_model_call_allowed: false;
  actual_provider_calls: 0;
  db_writes: 0;
};

/** P6-A local EventEvidence reference. Not a model response or event verdict. */
export type JevIndependentEventReference = {
  version: string;
  read_only: true;
  capture_id: string;
  sample_index: number;
  snapshot_hash: string;
  market: string;
  ticker: string;
  status: "NO_INDEPENDENT_EVIDENCE" | "EVIDENCE_UNCERTAIN" | "EVIDENCE_NOT_USABLE";
  reason_codes: string[];
  decision_cutoff: string | null;
  cutoff_source: string;
  event_reference_status: string;
  projection_hash: string | null;
  reference_count: number;
  source_kinds: string[];
  ai_input_rights: "NOT_APPROVED";
  independent_conflict_proven: false;
  review_needed: false;
  model_review_executed: false;
  external_model_call_allowed: false;
  actual_provider_calls: 0;
  db_writes: 0;
};

export function getJevIndependentEventReference(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevIndependentEventReference>(
    "/api/simulation/jev/independent-event-reference?" + params.toString(),
  );
}


/** P6-B is an operator-local event-assertion assessment, NOT a JEV result. */
export type JevIndependentEventAssessment = {
  version: string;
  read_only: true;
  capture_id: string;
  sample_index: number;
  snapshot_hash: string;
  market: string;
  ticker: string;
  status: "NO_INDEPENDENT_EVIDENCE" | "EVIDENCE_CONFLICT" |
    "EVIDENCE_COMPATIBLE" | "EVIDENCE_UNCERTAIN" | "EVIDENCE_NOT_USABLE";
  reason_codes: string[];
  decision_cutoff: string | null;
  reference_count: number;
  assertion_status: string;
  approved_assertion_count: number;
  reviewed_event_count: number;
  reviewed_assertion_refs: Array<{event_id: string; event_version: number; quality_hash: string; source_ref_id: string; source_ref_hash: string; assertion_hash: string; claim_id: string; relation: string; approved_at: string}>;
  retrospective_assertion_count: number;
  local_review_required: boolean;
  independent_review_candidate: boolean;
  assessment_origin: "OPERATOR_AUTHORED_LOCAL_ONLY";
  ai_input_rights: "NOT_APPROVED";
  independent_conflict_proven: false;
  model_review_executed: false;
  external_model_call_allowed: false;
  actual_provider_calls: 0;
  db_writes: 0;
};

export function getJevIndependentEventAssessment(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevIndependentEventAssessment>(
    "/api/simulation/jev/independent-event-assessment?" + params.toString(),
  );
}


/** P6-C real-data routing is always read-only and never permits transport. */
export type JevEventV5Routing = {
  version: "JEV_EVENT_REVIEW_STATE_V5";
  capture_id: string;
  sample_index: number;
  snapshot_hash: string;
  market: string;
  ticker: string;
  event_reference_hash: string | null;
  assertion_identity_hash: string;
  event_assessment_status: string;
  routing: "SKIPPED_NO_EVIDENCE" | "SKIPPED_LOCALLY_RESOLVED" |
    "LOCAL_REVIEW_REQUIRED" | "BLOCKED_EVIDENCE" |
    "REVIEW_CANDIDATE_PROVIDER_HOLD" | "BLOCKED_NOT_REVIEW_CANDIDATE";
  semantic_review_candidate: boolean;
  external_model_call_allowed: false;
  transmission_status: "PROVIDER_HOLD";
  model_review_executed: false;
  model_result: null;
  reason_codes: string[];
  actual_provider_calls: 0;
  db_writes: 0;
};

/** P6-D actual DB inventory. Stored row counts are NOT retrospective proof. */
export type JevRealEventAudit = {
  version: "JEV_P6D_REAL_EVENT_INVENTORY_V1";
  read_only: true;
  capture_id: string;
  canonical_capture_id: string | null;
  entry_count: number;
  store: {
    status: "READY" | "SCHEMA_MISSING" | "SCHEMA_INCOMPLETE";
    schema_ready: boolean;
    stored_counts_not_asof: {
      source_refs: number | null;
      event_revisions: number | null;
      entities: number | null;
      entity_relevances: number | null;
      quality_assessments: number | null;
    };
  };
  registry_status: string;
  cause_counts: Record<string, number>;
  rows: Array<{
    sample_index: number;
    ticker: string;
    market: string;
    snapshot_hash: string;
    reference_status: string;
    assertion_status: string;
    v5_route: string;
    cause: string;
    reference_count: number | null;
    approved_assertions: number | null;
  }>;
  ready_for_live_jev: false;
  real_market_model_calls: 0;
  mock_model_calls: 0;
  db_writes: 0;
};

export function getJevRealEventAudit(captureId: string) {
  const params = new URLSearchParams({ capture_id: captureId });
  return jevJson<JevRealEventAudit>(
    "/api/simulation/jev/event-data-audit?" + params.toString(),
  );
}


/** Live OpenDART display only; source receipt date is NOT a publication timestamp. */
export type JevDartDisclosure = {
  receipt_no: string;
  corp_name: string | null;
  report_name: string | null;
  filer_name: string | null;
  receipt_date: string;
  remark: string | null;
  corp_code: string;
  stock_code: string | null;
  viewer_url: string;
  source_time_quality: "DATE_ONLY";
  source_published_at: null;
};
export type JevDartLiveResponse = {
  provider: "OpenDART";
  stock_code: string;
  corp_code: string;
  begin_date: string;
  end_date: string;
  count: number;
  rows: JevDartDisclosure[];
  total_count: number;
  total_page: number;
  pages_fetched: number;
  truncated: boolean;
  duplicate_receipt_count: number;
  fetched_at: string;
  source_publication_time_verified: false;
  time_quality: "DATE_ONLY";
  event_evidence_storage: "NOT_PERSISTED_RIGHTS_UNVERIFIED";
  external_ai_transfer: "BLOCKED";
  db_writes: 0;
  model_calls: 0;
  p6f_ingest_preview: null | {
    contract_version: "JEV_P6F_DISCLOSURE_INGEST_CONTRACT_V1";
    validated_metadata_count: number;
    invalid_metadata_count: number;
    reason_counts: Record<string, number>;
    stock_code: string;
    market: "KOSPI" | "KOSDAQ";
    market_verified_by_source: false;
    storage_allowed: false;
    event_evidence_writes: 0;
    ai_transmission_allowed: false;
    status: "PREVIEW_ONLY_NOT_PERSISTED";
  };
};

export function fetchJevLiveDartDisclosures(code: string, market: string, signal?: AbortSignal) {
  const params = new URLSearchParams({
    max_pages: "2", page_count: "20", market,
  });
  return jevJson<JevDartLiveResponse>(
    "/api/dart/stocks/" + encodeURIComponent(code) + "/disclosures?" + params.toString(),
    { signal, cache: "no-store" },
  );
}


export function getJevEventV5Routing(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId, sample_index: String(sampleIndex),
  });
  return jevJson<JevEventV5Routing>(
    "/api/simulation/jev/event-v5-routing?" + params.toString(),
  );
}

/** V5 one-shot local synthetic demo, never uses selected Scanner candidate. */
export type JevEventV5Demo = {
  enabled: boolean;
  synthetic_only: true;
  status: "DISABLED" | "NOT_REQUESTED" | "QUEUED" | "RUNNING" |
    "VALID" | "ERROR" | "INTERRUPTED";
  fixture_id?: string;
  reused?: boolean;
  mock_provider_calls?: number;
  actual_provider_calls: 0;
  result?: null | {
    status?: string;
    disposition?: "REVIEW_REQUIRED" | "PASS_THROUGH" | "ABSTAIN";
    review_id?: string;
    model_returned?: string;
    failure_code?: string;
    cost_usd?: number | null;
    cost_unknown?: boolean;
    reason_codes?: string[];
  };
};

export function getJevEventV5DemoStatus() {
  return jevJson<JevEventV5Demo>("/api/simulation/jev/event-v5-demo/status");
}

export function startJevEventV5Demo() {
  return jevJson<JevEventV5Demo>("/api/simulation/jev/event-v5-demo/start", {
    method: "POST",
    headers: { "X-StockScope-V5-Synthetic": "confirmed" },
  });
}


export function getJevEntryRouting(captureId: string) {
  const params = new URLSearchParams({ capture_id: captureId });
  return jevJson<JevEntryRouting>(
    "/api/simulation/jev/entry-routing?" + params.toString(),
  );
}


export function getJevLocalReadiness(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId,
    // ProspectiveCatalog persists sample_index as zero-based; UI rank is one-based.
    sample_index: String(sampleIndex),
  });
  return jevJson<JevLocalReadiness>(
    "/api/simulation/jev/local-readiness?" + params.toString(),
  );
}


/** LIVE-03 audit metadata only: NEVER a transport grant or real model result. */
export type JevOutboundPreflight = {
  version: string;
  capture_id: string;
  sample_index: number;
  snapshot_hash: string;
  market: string;
  ticker: string;
  decision: "HOLD" | "DENY" | "NOT_APPLICABLE" | string;
  data_eligibility: string;
  execution_status: "NOT_AUTHORIZED";
  evaluation_mode: string;
  v4_local_status: string;
  recipient: string;
  purpose: string;
  requested_model: string;
  wire_ready: boolean;
  wire_audit: null | {
    model_id: string;
    field_count: number;
    http_body_sha256: string;
    http_body_bytes: number;
    outbound_projection_hash: string;
    all_actual_parent_revisions_verified: false;
    body_was_transmitted: false;
    field_verdicts: Array<{path: string; expected_parents: string[]; origin_verified: false;
      rights_status: string; time_status: string;}>;
  };
  trusted_rights_resolver: string;
  time_authenticity: string;
  reason_codes: string[];
  provider_eligible: false;
  actual_provider_calls: 0;
  db_writes: 0;
};

export function getJevOutboundPreflight(captureId: string, sampleIndex: number) {
  const params = new URLSearchParams({
    capture_id: captureId,
    sample_index: String(sampleIndex),
  });
  return jevJson<JevOutboundPreflight>(
    "/api/simulation/jev/outbound-preflight?" + params.toString(),
  );
}


/** Localhost-only LIVE-04 demonstration. Fixed fake stock; never selected ticker. */
export type JevSyntheticDemoStatus = {
  enabled: boolean;
  synthetic_only: true;
  status: "DISABLED" | "NOT_REQUESTED" | "QUEUED" | "RUNNING" | "VALID" | "ERROR" | "INTERRUPTED";
  fixture?: string;
  job_id?: string;
  reused?: boolean;
  capture_id?: string;
  sample_index?: number;
  mock_provider_requests?: number;
  actual_provider_calls: 0;
  result?: {
    review_id?: string | null;
    disposition?: "PASS_THROUGH" | "REVIEW_REQUIRED" | "ABSTAIN" | null;
    model_returned?: string | null;
    model_identity_status?: string;
    cost_usd?: number | null;
    cost_unknown?: boolean;
    failure_code?: string | null;
    reason_codes?: string[];
    usage?: { input_tokens: number; output_tokens: number } | null;
  };
};

export function getJevSyntheticDemoStatus() {
  return jevJson<JevSyntheticDemoStatus>("/api/simulation/jev/synthetic-demo/status");
}

export function startJevSyntheticDemo() {
  return jevJson<JevSyntheticDemoStatus>(
    "/api/simulation/jev/synthetic-demo/start",
    {
      method: "POST",
      headers: { "X-StockScope-Synthetic-Demo": "confirmed" },
    },
  );
}

export type JevSetup = {
  local_triage?: {price_events:number;context_events:number;automatic_calls:number;reason:string};
  activity?: {requests:number; successes:number; last_success:string|null; last_request:string|null;
    today?:number; daily_limit?:number; tokens?:number|null; token_limit?:number;token_reserved?:number; last_error?:string|null;
    last_status:"VALID"|"UNKNOWN_BILLING"|"RESERVED"|null} | null;
  key_configured: boolean;
  storage: string;
  enabled: boolean;
  managed: boolean;
  model_expires_at?: string | null;
  model: string | null;
  paid_model_calls: 0;
};

export async function jevSetup(enabled?: boolean) {
  const state = await jevJson<JevSetup>("/api/simulation/jev/stock-choice/setup",
    enabled === undefined ? {cache:"no-store"} : {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({enabled, confirm_local_setup:true}),
    });
  if (!state || typeof state.enabled !== "boolean" || typeof state.managed !== "boolean"
    || typeof state.key_configured !== "boolean" || typeof state.storage !== "string"
    || (state.model !== null && typeof state.model !== "string") || state.paid_model_calls !== 0)
    throw new Error("JEV_SETUP_UNAVAILABLE");
  return state;
}

export function jevProblem(error: unknown) {
  const code = error instanceof SimulationApiError ? error.code : typeof error === "string" ? error : "";
  const messages: Record<string,string> = {
    JEV_API_KEY_MISSING:"프로젝트 루트 .env에서 JEV_API_KEY를 확인해 주세요.",
    TYPESAFE_PROVIDER_AUTH_ERROR:"TypeSafe가 인증을 거부했어요. API 키와 계정 권한을 확인해 주세요.",
    TYPESAFE_PROVIDER_INSUFFICIENT_CREDITS:"TypeSafe 잔액이 부족해요. 계정의 결제 내역을 확인해 주세요.",
    TYPESAFE_PROVIDER_RATE_LIMIT:"요청 한도에 도달했어요. 잠시 후 다시 확인하세요.",
    TYPESAFE_MODELS_NETWORK_ERROR:"TypeSafe에 연결할 수 없어요. 네트워크를 확인하세요.",
    TYPESAFE_MODELS_TIMEOUT:"TypeSafe 연결 시간이 초과됐어요.",
    B4_MODELS_EMPTY:"이 계정에 사용 가능한 Jev 버전이 없어요.",
    B4_MANAGED_SETTING:"서버의 Jev 설정이 고정되어 있어요.",
    CHOICE_TOKEN_LIMIT:"오늘 AI 토큰 예약 한도에 도달했어요. 미확정 과금도 한도에 포함돼요.",
    CHOICE_DAILY_LIMIT:"오늘 의견 검토 한도에 도달했어요. 한국 시간 자정 이후 다시 확인하세요.",
    CHOICE_SETUP_FAILED:"백업과 저장소 준비에 실패했어요. 디스크 공간과 파일 권한을 확인하세요.",
    CHOICE_BACKUP_FAILED:"백업을 확인하지 못해 저장소 변경을 중단했어요.",
    CHOICE_APPROVAL_INVALID_OR_EXPIRED:"승인 시간이 지났어요. 전송 내용을 다시 확인하세요.",
    CHOICE_HORIZON_INVALID:"AI 검토 기간을 정한 뒤 후보를 다시 찾아 주세요.",
    B4_NOTE_INVALID_OR_EXTERNAL_MATERIAL:"직접 쓴 한 줄 의견만 입력하세요. 시세, 기사, 링크, 계좌 정보는 제외하세요.",
  };
  return messages[code ?? ""] ?? "서버 연결과 Jev 설정을 다시 확인하세요.";
}
