"""P1: observation-only Scanner population ledger and pre-outcome sample.

No strategy evaluation, reranking, network, historical reconstruction or
automatic migration. Population is supplied by the actual Scanner run.
"""
from __future__ import annotations

from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
from typing import Any

from app.prospective.models import PROSPECTIVE_SCHEMA_VERSION, canonical_json, digest_json

VERSION = "SCANNER_COMPARISON_SAMPLE_V1"
SCHEMA_VERSION = "SCANNER_COMPARISON_STORAGE_V1"
META = "scanner_comparison_schema_meta"
TABLES = {META, "scanner_comparison_set", "scanner_comparison_member"}
BASE_TABLES = {"prospective_schema_meta", "prospective_capture_run", "prospective_recommendation_sample"}
ROLES = {
    "POLICY_EXCLUDED", "QUICK_LIMIT_UNEVALUATED", "QUICK_NO_RESULT",
    "DEEP_LIMIT_UNEVALUATED", "DEEP_NO_RESULT", "DEEP_EXCLUDED",
    "RANKED_UNSHOWN", "RETURNED_TOP", "RETURNED_MORE",
}
PER_STRATUM = 5
MAX_POPULATION = 20000


def _key(row: dict) -> tuple[str, str]:
    market = str(row.get("market") or "")
    ticker = str(row.get("code") or "")
    if market not in {"KOSPI", "KOSDAQ"} or not ticker:
        raise ValueError("INVALID_INSTRUMENT_IDENTITY")
    return market, ticker


def _index(rows: list[dict]) -> dict[tuple[str, str], dict]:
    indexed = {}
    for row in rows:
        key = _key(row)
        if key in indexed:
            raise ValueError("DUPLICATE_INSTRUMENT")
        indexed[key] = row
    return indexed


def _projection(row: dict | None, fields: tuple[str, ...]) -> dict | None:
    if row is None:
        return None
    return {field: row[field] for field in fields if field in row}


def build_decision_ledger(
    *, population: list[tuple[str, dict, str | None]], quick_inputs: list,
    quick_candidates: list[dict], deep_inputs: list[dict], deep_results: list[dict],
    ranked: list[dict], top: list[dict], more: list[dict], result: dict,
) -> dict:
    """Partition actual pipeline membership; unevaluated never means rejected.

    Input objects are not mutated. Only preselected detail is copied. A returned
    member links to the canonical Prospective sample rather than duplicating it.
    """
    scope = result["market_scope"]
    signal_date = result["requested_as_of"]
    markets = {"KOSPI", "KOSDAQ"} if scope == "ALL" else {scope}
    if not markets <= {"KOSPI", "KOSDAQ"} or result.get("partial_data"):
        raise ValueError("INCOMPLETE_SCAN")
    if result.get("data_dates") != {m: signal_date for m in markets}:
        raise ValueError("UNALIGNED_MARKET_DATES")
    if len(population) > MAX_POPULATION:
        raise ValueError("POPULATION_LIMIT")
    universe = {}
    for market, row, exclusion in population:
        key = _key({"market": market, "code": row.get("code")})
        if market not in markets or key in universe:
            raise ValueError("INVALID_POPULATION")
        universe[key] = (row, exclusion)
    quick = _index(quick_candidates)
    quick_keys = [_key({"market": m, "code": row.get("code")}) for m, row in quick_inputs]
    if len(set(quick_keys)) != len(quick_keys):
        raise ValueError("DUPLICATE_QUICK_INPUT")
    deep_in = _index(deep_inputs)
    deep = _index(deep_results)
    ranks = _index(ranked)
    returned = _index([*top, *more])
    quick_set = set(quick_keys)
    if not (set(returned) <= set(ranks) <= set(deep) <= set(deep_in)
            <= set(quick) <= quick_set <= set(universe)):
        raise ValueError("PIPELINE_MEMBERSHIP_MISMATCH")
    if any(universe[key][1] is not None for key in quick_set):
        raise ValueError("EXCLUDED_QUICK_INPUT")
    if list(returned) != list(ranks)[:len(returned)]:
        raise ValueError("RETURN_ORDER_MISMATCH")
    if any(row.get("priority", {}).get("rank") != i
           for i, row in enumerate(ranked, 1)):
        raise ValueError("RANK_NOT_ATTESTED")
    summary = result.get("summary") or {}
    expected = {
        "universe_total": len(universe), "quick_analyzed": len(quick_keys),
        "data_insufficient": len(quick_keys)-len(quick),
        "deep_analyzed": len(deep), "candidate_count": len(ranks),
        "shown_count": len(top), "excluded_after_analysis": len(deep)-len(ranks),
    }
    if any(summary.get(k) != v for k, v in expected.items()):
        raise ValueError("PIPELINE_COUNTS_MISMATCH")

    population_hash = digest_json([list(k) for k in sorted(universe)])
    seed = digest_json([VERSION, signal_date, scope, population_hash])
    top_keys = {_key(x) for x in top}
    returned_indices = {k: i for i, k in enumerate(returned)}
    rows = []
    strata = defaultdict(list)
    for key in sorted(universe):
        source, exclusion = universe[key]
        q, d, r = quick.get(key), deep.get(key), ranks.get(key)
        if exclusion is not None:
            role, reason = "POLICY_EXCLUDED", exclusion
        elif key not in quick_set:
            role, reason = "QUICK_LIMIT_UNEVALUATED", "QUICK_POOL_LIMIT"
        elif q is None:
            role, reason = "QUICK_NO_RESULT", "QUICK_EVALUATION_RETURNED_NONE"
        elif key not in deep_in:
            role, reason = "DEEP_LIMIT_UNEVALUATED", "DEEP_POOL_LIMIT"
        elif d is None:
            role, reason = "DEEP_NO_RESULT", "DEEP_EVALUATION_RETURNED_NONE"
        elif r is None:
            role = "DEEP_EXCLUDED"
            reason = "DEEP_STATE_" + str(d.get("candidate_state") or "UNKNOWN")
        elif key in top_keys:
            role, reason = "RETURNED_TOP", "TOP_RESULT"
        elif key in returned:
            role, reason = "RETURNED_MORE", "ADDITIONAL_RESULT"
        else:
            role, reason = "RANKED_UNSHOWN", "RETURN_LIMIT"
        rank = (r.get("priority") or {}).get("rank") if r is not None else None
        row = {
            "market": key[0], "ticker": key[1], "name": source.get("name"), "signal_date": signal_date,
            "role": role, "reason": reason, "rank": rank,
            "sample_index": returned_indices.get(key),
            "action": d.get("action") if d is not None else None,
            "candidate_state": d.get("candidate_state") if d is not None else None,
            "strategy": d.get("strategy") if d is not None else (
                q.get("quick_strategy") if q is not None else None),
        }
        rows.append(row)
        strata[(key[0], role, reason)].append(row)

    # All returned records and first beyond the displayed/returned boundary.
    # Fixed boundary samples are included with probability 1, not counted in
    # the residual uniform draw. Seed uses no future outcomes.
    fixed = set(returned)
    for index in (len(top), len(returned)):
        if 0 <= index < len(ranked):
            fixed.add(_key(ranked[index]))
    stratum_summary = []
    for (market, role, reason), members in sorted(strata.items()):
        certain = [x for x in members if (x["market"], x["ticker"]) in fixed]
        residual = [x for x in members if (x["market"], x["ticker"]) not in fixed]
        n = min(PER_STRATUM, len(residual))
        ordered = sorted(residual, key=lambda x: (
            hashlib.sha256(canonical_json([seed, market, role, reason, x["ticker"]]).encode("utf-8")).hexdigest(),
            x["ticker"],
        ))
        picked = {x["ticker"] for x in ordered[:n]}
        for row in certain:
            row.update(sampled=True, inclusion_num=1, inclusion_den=1)
        for row in residual:
            row.update(sampled=row["ticker"] in picked, inclusion_num=n,
                       inclusion_den=len(residual))
        stratum_summary.append({
            "market": market, "role": role, "reason": reason,
            "N": len(members), "b": len(certain), "n": n,
        })
    counts = defaultdict(int)
    for row in rows:
        counts[row["role"]] += 1
        if row["sampled"] and row["sample_index"] is None:
            key = (row["market"], row["ticker"])
            source = universe[key][0]
            row["detail"] = {
                "eod": _projection(source, ("date", "close", "volume", "trade_value", "market_cap", "section")),
                "quick": _projection(quick.get(key), (
                    "quick_strategy", "quick_strategy_version_id", "quick_strategy_definition_hash",
                    "quick_score", "quick_current", "quick_condition_state", "quick_entry_risk_guide",
                    "_strategy_trace", "_sector_input_audit", "history_points",
                )),
                "deep": _projection(deep.get(key), (
                    "strategy", "strategy_version_id", "strategy_definition_hash", "action",
                    "candidate_state", "conditions", "risk", "reason", "entry_risk_guide", "priority",
                )),
            }
    # Freeze copies before returning. No references to live candidate objects.
    body = {
        "version": VERSION, "market_scope": scope, "signal_date": signal_date,
        "scanner_version": result["version"], "input_fingerprint": result["input_fingerprint"],
        "population_hash": population_hash, "seed": seed,
        "population_count": len(rows), "sampled_count": sum(x["sampled"] for x in rows),
        "returned_count": len(returned), "role_counts": dict(sorted(counts.items())),
        "strata": stratum_summary, "members": rows,
    }
    return json.loads(canonical_json(body))


def _connect(path: Path, *, readonly: bool = False) -> sqlite3.Connection:
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError("SIMULATION_DB_MISSING")
    conn = sqlite3.connect(path.resolve().as_uri() + ("?mode=ro" if readonly else "?mode=rw"),
                           uri=True, timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    if readonly:
        conn.execute("PRAGMA query_only=ON")
    return conn


def _tables(conn: sqlite3.Connection) -> set[str]:
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _ready(conn: sqlite3.Connection) -> bool:
    if not TABLES <= _tables(conn):
        return False
    row = conn.execute("SELECT value FROM scanner_comparison_schema_meta WHERE key='schema_version'").fetchone()
    return bool(row and row[0] == SCHEMA_VERSION)


def migrate_decision_ledger(path: Path) -> dict:
    """Explicit, additive migration; does not backfill or rewrite captures."""
    with closing(_connect(path)) as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if not BASE_TABLES <= _tables(conn):
                raise ValueError("PROSPECTIVE_MIGRATION_REQUIRED")
            version = conn.execute("SELECT value FROM prospective_schema_meta WHERE key='schema_version'").fetchone()
            if not version or version[0] != PROSPECTIVE_SCHEMA_VERSION:
                raise ValueError("PROSPECTIVE_SCHEMA_UNSUPPORTED")
            conn.execute("CREATE TABLE IF NOT EXISTS scanner_comparison_schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
            row = conn.execute("SELECT value FROM scanner_comparison_schema_meta WHERE key='schema_version'").fetchone()
            if row and row[0] != SCHEMA_VERSION:
                raise ValueError("COMPARISON_SCHEMA_UNSUPPORTED")
            conn.execute("INSERT OR IGNORE INTO scanner_comparison_schema_meta VALUES('schema_version',?)", (SCHEMA_VERSION,))
            conn.execute("""
                CREATE TABLE IF NOT EXISTS scanner_comparison_set(
                    capture_run_id TEXT NOT NULL, version TEXT NOT NULL,
                    source_job_id TEXT NOT NULL, signal_date TEXT NOT NULL,
                    market_scope TEXT NOT NULL, ledger_hash TEXT NOT NULL,
                    summary_json TEXT NOT NULL, summary_hash TEXT NOT NULL, created_at TEXT NOT NULL,
                    PRIMARY KEY(capture_run_id,version),
                    FOREIGN KEY(capture_run_id) REFERENCES prospective_capture_run(id) ON DELETE RESTRICT)
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS scanner_comparison_member(
                    capture_run_id TEXT NOT NULL, version TEXT NOT NULL, market TEXT NOT NULL,
                    ticker TEXT NOT NULL, signal_date TEXT NOT NULL, role TEXT NOT NULL,
                    sampled INTEGER NOT NULL CHECK(sampled IN (0,1)), sample_index INTEGER,
                    member_json TEXT NOT NULL, member_hash TEXT NOT NULL,
                    PRIMARY KEY(capture_run_id,version,market,ticker),
                    FOREIGN KEY(capture_run_id,version) REFERENCES scanner_comparison_set(capture_run_id,version) ON DELETE RESTRICT,
                    FOREIGN KEY(capture_run_id,sample_index) REFERENCES prospective_recommendation_sample(capture_run_id,sample_index) ON DELETE RESTRICT)
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_comparison_role ON scanner_comparison_member(capture_run_id,version,role)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_comparison_stock ON scanner_comparison_member(market,ticker,signal_date)")
            for table in ("scanner_comparison_set", "scanner_comparison_member"):
                for op in ("UPDATE", "DELETE"):
                    conn.execute(f"CREATE TRIGGER IF NOT EXISTS trg_{table}_no_{op.lower()} BEFORE {op} ON {table} BEGIN SELECT RAISE(ABORT,'immutable comparison evidence'); END")
            if conn.execute("PRAGMA foreign_key_check(scanner_comparison_member)").fetchall():
                raise ValueError("COMPARISON_FOREIGN_KEY_FAILURE")
    return {"status": "READY", "schema_version": SCHEMA_VERSION, "historical_backfill": False}


def _status(status: str, **extra: Any) -> dict:
    return {"status": status, **extra}


def persist_decision_ledger(*, db_path: Path, capture: dict, source_job_id: str,
                            ledger: Any, result: dict) -> dict:
    """Persist only a fresh COMPLETE canonical capture. Never backfill duplicates."""
    status = capture.get("status")
    if status == "DUPLICATE":
        existing = read_decision_ledger(db_path=db_path, capture_id=str(capture.get("canonical_capture_id") or ""), limit=1)
        return _status("DUPLICATE_USE_CANONICAL" if existing["status"] == "AVAILABLE" else "DUPLICATE_COMPARISON_NOT_RECORDED")
    if status != "COMPLETE":
        return _status("CAPTURE_NOT_COMPLETE")
    if not isinstance(ledger, dict) or ledger.get("version") != VERSION:
        return _status("NOT_RECORDED_FRESH_EVIDENCE_REQUIRED")
    if result.get("scanner_cache_hit") or result.get("partial_data"):
        return _status("NOT_RECORDED_FRESH_EVIDENCE_REQUIRED")
    try:
        cap_id = str(capture["capture_id"])
        if any(ledger.get(k) != v for k, v in {
            "signal_date": result.get("requested_as_of"), "market_scope": result.get("market_scope"),
            "scanner_version": result.get("version"), "input_fingerprint": result.get("input_fingerprint"),
        }.items()):
            return _status("EVIDENCE_IDENTITY_MISMATCH")
        with closing(_connect(db_path)) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                if not _ready(conn):
                    return _status("COMPARISON_MIGRATION_REQUIRED")
                frozen = conn.execute(
                    "SELECT status,source_job_id,actual_data_date,market_scope,scanner_version,input_fingerprint "
                    "FROM prospective_capture_run WHERE id=?", (cap_id,)).fetchone()
                if not frozen or tuple(frozen) != ("COMPLETE", source_job_id, ledger["signal_date"],
                        ledger["market_scope"], ledger["scanner_version"], str(result["input_fingerprint"])):
                    return _status("CAPTURE_IDENTITY_MISMATCH")
                samples = conn.execute(
                    "SELECT sample_index,market,ticker,action FROM prospective_recommendation_sample "
                    "WHERE capture_run_id=? ORDER BY sample_index", (cap_id,)).fetchall()
                members = ledger["members"]
                if len(members) != ledger["population_count"] or len(samples) != ledger["returned_count"]:
                    return _status("EVIDENCE_COUNT_MISMATCH")
                links = sorted((x["sample_index"], x["market"], x["ticker"], x["action"])
                               for x in members if x["sample_index"] is not None)
                if links != [tuple(x) for x in samples]:
                    return _status("RETURNED_SAMPLE_MISMATCH")
                ledger_hash = digest_json(ledger)
                summary = {k: v for k, v in ledger.items() if k != "members"}
                saved = conn.execute("SELECT ledger_hash FROM scanner_comparison_set WHERE capture_run_id=? AND version=?",
                                     (cap_id, VERSION)).fetchone()
                if saved:
                    return _status("REUSED" if saved[0] == ledger_hash else "EVIDENCE_CONFLICT",
                                   population_count=ledger["population_count"] if saved[0] == ledger_hash else None)
                conn.execute("INSERT INTO scanner_comparison_set VALUES(?,?,?,?,?,?,?,?,?)", (
                    cap_id, VERSION, source_job_id, ledger["signal_date"], ledger["market_scope"],
                    ledger_hash, canonical_json(summary), digest_json(summary), datetime.now(timezone.utc).isoformat(),
                ))
                conn.executemany("INSERT INTO scanner_comparison_member VALUES(?,?,?,?,?,?,?,?,?,?)", [
                    (cap_id, VERSION, x["market"], x["ticker"], x["signal_date"], x["role"],
                     int(x["sampled"]), x["sample_index"], canonical_json(x), digest_json(x))
                    for x in members
                ])
                return _status("STORED", population_count=ledger["population_count"],
                               sampled_count=ledger["sampled_count"], role_counts=ledger["role_counts"])
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError):
        return _status("COMPARISON_STORE_UNAVAILABLE")


def read_decision_ledger(*, db_path: Path, capture_id: str, limit: int = 100,
                         offset: int = 0, role: str | None = None, sampled_only: bool = False) -> dict:
    """Saved-only paginated lookup; never opens a provider or creates a DB."""
    if not 1 <= limit <= 500 or offset < 0 or (role is not None and role not in ROLES):
        return _status("INVALID_FILTER")
    try:
        with closing(_connect(db_path, readonly=True)) as conn:
            cap = conn.execute("SELECT status,canonical_capture_id FROM prospective_capture_run WHERE id=?", (capture_id,)).fetchone()
            if cap is None:
                return _status("CAPTURE_NOT_FOUND")
            canonical = cap["canonical_capture_id"] if cap["status"] == "DUPLICATE" else capture_id
            if not canonical or cap["status"] not in {"COMPLETE", "DUPLICATE"}:
                return _status("CAPTURE_NOT_COMPLETE")
            if not _ready(conn):
                return _status("COMPARISON_MIGRATION_REQUIRED")
            group = conn.execute("SELECT * FROM scanner_comparison_set WHERE capture_run_id=? AND version=?",
                                 (canonical, VERSION)).fetchone()
            if group is None:
                return _status("NOT_RECORDED")
            summary = json.loads(group["summary_json"])
            if digest_json(summary) != group["summary_hash"]:
                return _status("EVIDENCE_HASH_MISMATCH")
            total = conn.execute("SELECT COUNT(*) FROM scanner_comparison_member WHERE capture_run_id=? AND version=?",
                                 (canonical, VERSION)).fetchone()[0]
            if total != summary["population_count"]:
                return _status("EVIDENCE_COUNT_MISMATCH")
            where = "capture_run_id=? AND version=?"
            args = [canonical, VERSION]
            if role is not None:
                where += " AND role=?"
                args.append(role)
            if sampled_only:
                where += " AND sampled=1"
            count = conn.execute("SELECT COUNT(*) FROM scanner_comparison_member WHERE " + where, args).fetchone()[0]
            page = conn.execute("SELECT member_json,member_hash FROM scanner_comparison_member WHERE " + where +
                                " ORDER BY market,ticker LIMIT ? OFFSET ?", [*args, limit, offset]).fetchall()
            members = [json.loads(row["member_json"]) for row in page]
            if any(digest_json(member) != row["member_hash"] for member, row in zip(members, page)):
                return _status("EVIDENCE_HASH_MISMATCH")
            return _status("AVAILABLE", capture_id=canonical, summary=summary, ledger_hash=group["ledger_hash"],
                           total=count, offset=offset, limit=limit, members=members)
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError):
        return _status("COMPARISON_STORE_UNAVAILABLE")
