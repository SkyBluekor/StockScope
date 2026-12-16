from copy import deepcopy
from datetime import datetime,timezone
import sqlite3

import pytest

from app.simulation.research_manifest import ResearchError,ResearchManifestStore,migrate_research_store
from app.prospective.models import digest_json

NOW=datetime(2026,12,3,3,0,tzinfo=timezone.utc)


def fixture(tmp_path):
    db=tmp_path/"sim.db"
    with sqlite3.connect(db) as c:
        c.executescript("""
          CREATE TABLE strategy_registry_version(strategy_key TEXT,strategy_version_id TEXT,
            definition_hash TEXT,operational_status TEXT,retired_at TEXT);
          CREATE TABLE prospective_evaluation_run(id TEXT PRIMARY KEY);
          CREATE TABLE feedback_report(id TEXT PRIMARY KEY);
          INSERT INTO strategy_registry_version VALUES('a','a1','def-a','OPERATING',NULL);
          INSERT INTO strategy_registry_version VALUES('b','b1','def-b','OPERATING',NULL);
        """)
    baseline={"policy_id":"base","policy_hash":"hash","policy_hash_valid":True,
              "scanner_baseline":{"baseline_id":"s","production_fingerprint":"p","production_policy_fingerprint":"f"},
              "operating_strategies":[{"strategy_key":"a","definition_hash":None},
                                      {"strategy_key":"b","definition_hash":None}]}
    request={"request_id":"req","hypothesis":"remove b","expected_policy_hash":"hash","candidate_keys":["a"],
             "source_run_id":None,"development_start":"2026-01-01","development_end":"2026-12-02",
             "holdout_start":"2026-12-04","holdout_end":"2027-03-01","minimum_delta_pp":0.5,
             "maximum_drawdown_pct":10,"minimum_signal_days":30,"walk_forward_folds":3}
    return db,baseline,request


def test_explicit_migration_and_immutable_manifest(tmp_path):
    db,baseline,request=fixture(tmp_path)
    store=ResearchManifestStore(db)
    before=db.read_bytes()
    with pytest.raises(ResearchError,match="저장소 준비"):
        store.list()
    assert db.read_bytes()==before
    assert migrate_research_store(db)["status"]=="MIGRATED"
    assert migrate_research_store(db)["status"]=="CURRENT"
    kw={"baseline_reader":lambda:deepcopy(baseline),"source_reader":lambda _:None,"now":NOW}
    result=store.create(request,**kw)
    assert result["removed_keys"]==["b"]
    assert result["criteria"]["purge_trading_days"]==20
    assert result["legacy_identity_unverified"] is True
    assert result["q7_approved"] is False and result["production_change_allowed"] is False
    assert result["manifest_hash"]==digest_json({k:v for k,v in result.items() if k not in {"id","manifest_hash"}})
    assert store.create(request,**kw)==result
    assert store.list()==[result]
    with pytest.raises(ResearchError,match="동일 요청"):
        store.create({**request,"minimum_delta_pp":2},**kw)
    with sqlite3.connect(db) as c:
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("UPDATE strategy_research_manifest SET manifest_hash='changed'")
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("DELETE FROM strategy_research_manifest")
        assert c.execute("SELECT operational_status FROM strategy_registry_version").fetchall()==[("OPERATING",),("OPERATING",)]


@pytest.mark.parametrize("patch,code",[
    ({"holdout_start":"2026-12-03"},"RESEARCH_HOLDOUT_NOT_FUTURE"),
    ({"expected_policy_hash":"stale"},"RESEARCH_BASELINE_CHANGED"),
    ({"candidate_keys":["a","b"]},"RESEARCH_SCOPE_INVALID"),
    ({"candidate_keys":["no_trade"]},"RESEARCH_SCOPE_INVALID"),
    ({"candidate_keys":["a","a"]},"RESEARCH_SCOPE_INVALID"),
    ({"minimum_delta_pp":0},"RESEARCH_THRESHOLDS_INVALID"),
    ({"maximum_drawdown_pct":float("inf")},"RESEARCH_THRESHOLDS_INVALID"),
    ({"minimum_signal_days":1},"RESEARCH_SAMPLE_REQUIREMENT_INVALID"),
])
def test_reject_retroactive_and_unbounded_research(tmp_path,patch,code):
    db,baseline,request=fixture(tmp_path)
    migrate_research_store(db)
    store=ResearchManifestStore(db)
    with pytest.raises(ResearchError) as exc:
        store.create({**request,**patch},baseline_reader=lambda:baseline,source_reader=lambda _:None,now=NOW)
    assert exc.value.code==code
    assert store.list()==[]


def test_runtime_change_during_registration_is_rejected(tmp_path):
    db,baseline,request=fixture(tmp_path)
    migrate_research_store(db)
    store=ResearchManifestStore(db)
    versions=iter([baseline,{**baseline,"policy_hash":"other"}])
    with pytest.raises(ResearchError) as exc:
        store.create(request,baseline_reader=lambda:next(versions),source_reader=lambda _:None,now=NOW)
    assert exc.value.code=="RESEARCH_BASELINE_CHANGED"
    assert store.list()==[]


def test_research_doctor_read_only_and_optional_journal(tmp_path, monkeypatch, capsys):
    import json
    import sys
    from tools.data.doctor import main
    from tools.data.research_runtime import inspect_research_readiness
    from app.simulation.research_shadow import ShadowJournal

    missing = tmp_path / "missing.db"
    assert inspect_research_readiness(missing)["manifest_status"] == "SIMULATION_MISSING"
    assert not missing.exists()
    db, baseline, request = fixture(tmp_path)
    journal = tmp_path / "shadow.db"
    before = db.read_bytes()
    result = inspect_research_readiness(db, journal)
    assert result["manifest_status"] == "MIGRATION_REQUIRED"
    assert result["journal_status"] == "NOT_INITIALIZED"
    assert db.read_bytes() == before and not journal.exists()
    migrate_research_store(db)
    result = inspect_research_readiness(db)
    assert result["manifest_status"] == "CURRENT" and result["manifest_count"] == 0
    assert result["journal_status"] == "NOT_SELECTED"
    manifest = ResearchManifestStore(db).create(request, baseline_reader=lambda: baseline,
        source_reader=lambda _: None, now=NOW)
    ShadowJournal(journal).initialize()
    before = (db.read_bytes(), journal.read_bytes())
    result = inspect_research_readiness(db, journal)
    assert result["manifest_count"] == 1
    assert result["journal_status"] == "CURRENT" and result["journal_record_count"] == 0
    assert result["production_change_allowed"] is False and result["network_requests"] == 0
    assert inspect_research_readiness(db, db)["journal_status"] == "INVALID"
    monkeypatch.setattr(sys, "argv", ["doctor.py", "--research-only", "--json",
        "--simulation-db", str(db), "--shadow-journal", str(journal)])
    assert main() == 0
    assert json.loads(capsys.readouterr().out) == result
    assert before == (db.read_bytes(), journal.read_bytes())


def test_research_sync_detects_damaged_empty_schema_and_corrupt_manifest(tmp_path):
    from tools.data.research_runtime import inspect_research_readiness
    from tools.dev.sync_local import RuntimePaths, MigrationState, _detect_master_p4_research

    db, baseline, request = fixture(tmp_path)
    paths = RuntimePaths(holdings=tmp_path / "holdings.db", market=tmp_path / "market.db", simulation=db)
    assert _detect_master_p4_research(paths).state is MigrationState.MISSING
    migrate_research_store(db)
    assert _detect_master_p4_research(paths).state is MigrationState.CURRENT
    with sqlite3.connect(db) as c:
        c.execute("DROP TRIGGER strategy_research_no_update")
    before = db.read_bytes()
    assert inspect_research_readiness(db)["manifest_status"] == "INVALID"
    assert _detect_master_p4_research(paths).state is MigrationState.INCOMPATIBLE
    assert db.read_bytes() == before
    with sqlite3.connect(db) as c:
        c.execute("""CREATE TRIGGER strategy_research_no_update BEFORE UPDATE ON strategy_research_manifest
            BEGIN SELECT RAISE(ABORT,'immutable research manifest'); END""")
    ResearchManifestStore(db).create(request, baseline_reader=lambda: baseline, source_reader=lambda _:None, now=NOW)
    with sqlite3.connect(db) as c:
        c.execute("DROP TRIGGER strategy_research_no_update")
        c.execute("UPDATE strategy_research_manifest SET manifest_hash='tampered'")
        c.execute("""CREATE TRIGGER strategy_research_no_update BEFORE UPDATE ON strategy_research_manifest
            BEGIN SELECT RAISE(ABORT,'immutable research manifest'); END""")
    before = db.read_bytes()
    assert inspect_research_readiness(db)["manifest_status"] == "INVALID"
    assert _detect_master_p4_research(paths).state is MigrationState.INCOMPATIBLE
    assert db.read_bytes() == before
