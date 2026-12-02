from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import sqlite3

import pytest

from app.prospective.decision_ledger import (
    VERSION, build_decision_ledger, migrate_decision_ledger,
    persist_decision_ledger, read_decision_ledger,
)
from app.prospective.models import PROSPECTIVE_SCHEMA_VERSION


def _fixture():
    pop = [("KOSPI", {"code": f"{i:06}", "close": 100}, "LIQUIDITY_THRESHOLD" if i < 10 else None)
           for i in range(20)]
    def row(i, **kw):
        return {"market": "KOSPI", "code": f"{i:06}", **kw}
    quick_inputs = [(m, x) for m, x, _ in pop[10:18]]
    quick = [row(i, quick_strategy="pullback") for i in range(11, 18)]
    deep_inputs = quick[:5]
    deep = [row(i, action="WAIT", candidate_state="EXCLUDED" if i == 11 else "WATCH")
            for i in range(11, 15)]
    ranked = deep[1:]
    for i, candidate in enumerate(ranked, 1):
        candidate["priority"] = {"rank": i}
    result = {
        "market_scope": "KOSPI", "requested_as_of": "2026-12-01",
        "data_dates": {"KOSPI": "2026-12-01"}, "version": "test",
        "input_fingerprint": {"id": "test"}, "partial_data": False,
        "summary": {"universe_total": 20, "quick_analyzed": 8, "data_insufficient": 1,
                    "deep_analyzed": 4, "candidate_count": 3, "shown_count": 1, "excluded_after_analysis": 1},
    }
    return dict(population=pop, quick_inputs=quick_inputs, quick_candidates=quick,
                deep_inputs=deep_inputs, deep_results=deep, ranked=ranked,
                top=ranked[:1], more=ranked[1:2], result=result)


def test_partition_probability_and_no_decision_mutation():
    args = _fixture()
    before = deepcopy(args)
    a = build_decision_ledger(**args)
    assert args == before
    assert a == build_decision_ledger(**args)
    assert a["population_count"] == sum(a["role_counts"].values()) == 20
    assert a["role_counts"] == {"POLICY_EXCLUDED": 10, "QUICK_LIMIT_UNEVALUATED": 2,
        "QUICK_NO_RESULT": 1, "DEEP_LIMIT_UNEVALUATED": 2, "DEEP_NO_RESULT": 1,
        "DEEP_EXCLUDED": 1, "RANKED_UNSHOWN": 1, "RETURNED_TOP": 1, "RETURNED_MORE": 1}
    excluded = [r for r in a["members"] if r["role"] == "POLICY_EXCLUDED"]
    assert sum(r["sampled"] for r in excluded) == 5
    assert all((r["inclusion_num"], r["inclusion_den"]) == (5, 10) for r in excluded)
    assert all(r["rank"] is None for r in a["members"] if r["role"].endswith("UNEVALUATED"))
    boundary = next(r for r in a["members"] if r["role"] == "RANKED_UNSHOWN")
    assert boundary["sampled"] and boundary["inclusion_num"] == boundary["inclusion_den"] == 1
    assert boundary["detail"]["deep"]["priority"]["rank"] == 3
    assert all("detail" not in r for r in a["members"] if r["sample_index"] is not None)


def test_unaligned_and_missing_members_fail_closed():
    args = _fixture()
    args["result"]["data_dates"] = {"KOSPI": "2026-11-30"}
    with pytest.raises(ValueError, match="UNALIGNED"):
        build_decision_ledger(**args)
    args = _fixture()
    args["population"].pop()
    with pytest.raises(ValueError, match="COUNTS_MISMATCH"):
        build_decision_ledger(**args)


def _db(path: Path):
    with sqlite3.connect(path) as c:
        c.executescript("""
            CREATE TABLE prospective_schema_meta(key TEXT PRIMARY KEY,value TEXT);
            CREATE TABLE prospective_capture_run(id TEXT PRIMARY KEY,status TEXT,source_job_id TEXT,
                actual_data_date TEXT,market_scope TEXT,scanner_version TEXT,input_fingerprint TEXT,canonical_capture_id TEXT);
            CREATE TABLE prospective_recommendation_sample(capture_run_id TEXT,sample_index INTEGER,
                market TEXT,ticker TEXT,action TEXT,PRIMARY KEY(capture_run_id,sample_index));
        """)
        c.execute("INSERT INTO prospective_schema_meta VALUES('schema_version',?)", (PROSPECTIVE_SCHEMA_VERSION,))
        c.execute("INSERT INTO prospective_capture_run VALUES(?,?,?,?,?,?,?,NULL)",
                  ("cap", "COMPLETE", "job", "2026-12-01", "KOSPI", "test", str({"id":"test"})))
        c.execute("INSERT INTO prospective_capture_run VALUES(?,?,?,?,?,?,?,?)",
                  ("dup", "DUPLICATE", "other", "2026-12-01", "KOSPI", "test", str({"id":"test"}), "cap"))
        c.executemany("INSERT INTO prospective_recommendation_sample VALUES(?,?,?,?,?)",
                      [("cap", i, "KOSPI", f"{12+i:06}", "WAIT") for i in range(2)])
    return path


def test_migration_store_pagination_idempotency_and_legacy(tmp_path):
    path = _db(tmp_path / "sim.db")
    args = _fixture()
    ledger = build_decision_ledger(**args)
    def save(value=ledger):
        return persist_decision_ledger(db_path=path, capture={"status":"COMPLETE","capture_id":"cap"},
            source_job_id="job", ledger=value, result=args["result"])
    assert save()["status"] == "COMPARISON_MIGRATION_REQUIRED"
    assert migrate_decision_ledger(path)["historical_backfill"] is False
    assert migrate_decision_ledger(path)["status"] == "READY"
    assert read_decision_ledger(db_path=path,capture_id="cap")["status"] == "NOT_RECORDED"
    assert save()["status"] == "STORED"
    assert save()["status"] == "REUSED"
    changed = deepcopy(ledger)
    changed["members"][0]["reason"] = "CHANGED"
    assert save(changed)["status"] == "EVIDENCE_CONFLICT"
    result = read_decision_ledger(db_path=path,capture_id="dup",role="POLICY_EXCLUDED",limit=2,offset=1)
    assert result["status"] == "AVAILABLE" and result["capture_id"] == "cap"
    assert result["total"] == 10 and len(result["members"]) == 2
    sampled = read_decision_ledger(db_path=path,capture_id="cap",sampled_only=True)
    assert sampled["total"] == ledger["sampled_count"]
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT COUNT(*) FROM scanner_comparison_set").fetchone()[0] == 1
        assert c.execute("SELECT COUNT(*) FROM scanner_comparison_member").fetchone()[0] == 20
        assert c.execute("SELECT COUNT(*) FROM prospective_recommendation_sample").fetchone()[0] == 2
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            c.execute("DELETE FROM scanner_comparison_member")


def test_no_writes_for_partial_cached_or_duplicate_legacy(tmp_path):
    path = _db(tmp_path / "sim.db")
    migrate_decision_ledger(path)
    args = _fixture()
    ledger = build_decision_ledger(**args)
    result = {**args["result"], "scanner_cache_hit": True}
    assert persist_decision_ledger(db_path=path,capture={"status":"COMPLETE","capture_id":"cap"},
        source_job_id="job",ledger=ledger,result=result)["status"] == "NOT_RECORDED_FRESH_EVIDENCE_REQUIRED"
    assert persist_decision_ledger(db_path=path,capture={"status":"DUPLICATE","canonical_capture_id":"cap"},
        source_job_id="other",ledger=ledger,result=args["result"])["status"] == "DUPLICATE_COMPARISON_NOT_RECORDED"
    assert persist_decision_ledger(db_path=path,capture={"status":"PARTIAL","capture_id":"cap"},
        source_job_id="job",ledger=ledger,result=args["result"])["status"] == "CAPTURE_NOT_COMPLETE"
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT COUNT(*) FROM scanner_comparison_set").fetchone()[0] == 0


def test_real_prospective_schema_and_capture_link(tmp_path):
    from app.prospective import ProspectiveCatalog
    from app.prospective.models import ProspectiveCaptureRequest
    from tools.data.migrate_prospective_vnp2s2 import migrate_prospective_store
    path=tmp_path/"actual_sim.db"
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE simulation_placeholder(id INTEGER PRIMARY KEY)")
    migrate_prospective_store(path)
    migrate_decision_ledger(path)
    args=_fixture()
    result={**args["result"],"candidates":args["top"],"more_candidates":args["more"]}
    request=ProspectiveCaptureRequest("KOSPI","2026-12-01",1,"LEGACY_UNSPECIFIED",None)
    catalog=ProspectiveCatalog(path)
    capture=catalog.finalize_capture(source_job_id="p1-integration",request=request,result=result,
                                     require_policy_provenance=False)
    assert capture["status"]=="COMPLETE"
    ledger=build_decision_ledger(**args)
    assert capture["id"]
    saved=persist_decision_ledger(db_path=path,capture={"status":"COMPLETE","capture_id":capture["id"]},
        source_job_id="p1-integration",ledger=ledger,result=args["result"])
    assert saved["status"]=="STORED"
    with sqlite3.connect(path) as conn:
        assert conn.execute("PRAGMA foreign_key_check").fetchall()==[]
        assert conn.execute("SELECT COUNT(*) FROM prospective_recommendation_sample").fetchone()[0]==2
        assert conn.execute("SELECT COUNT(*) FROM scanner_comparison_member").fetchone()[0]==20
