import json
import sqlite3
from copy import deepcopy

import pytest

from app.feedback import EvidenceSelector, FeedbackAdapterError, FeedbackEvidenceAdapter
from app.feedback.models import digest_json
from app.prospective.diagnosis import build_diagnosis


def seed(path):
    spec={"name":"P3","market_scope":"ALL","development_start":"2026-09-01","holdout_end":"2026-12-01"}
    comparisons={"status":"CAPTURE_REFERENCES_FROZEN","capture_count":1,
                 "reports":[{"capture_id":"cap","report":{"status":"NOT_RECORDED"}}]}
    units=[]
    frozen={"version":"P3_FROZEN_EVALUATION_REFERENCE_V1","run_id":"r","protocol_spec_hash":digest_json(spec),
            "observation_cutoff":"2026-12-02","unit_count":0,"units":units,
            "comparisons":comparisons,"verified_executable_count":0,
            "learning_eligible":False,"policy_change_allowed":False}
    frozen["diagnosis"]=build_diagnosis(run_id="r",comparisons=comparisons,units=units)
    frozen["manifest_hash"]=digest_json(frozen)
    summary={"p3_frozen_reference":frozen}
    with sqlite3.connect(path) as c:
        c.executescript("""
            CREATE TABLE prospective_evaluation_run(id TEXT PRIMARY KEY,protocol_id TEXT,status TEXT,
                completed_at TEXT,source_sample_count INTEGER);
            CREATE TABLE prospective_evaluation_protocol(id TEXT PRIMARY KEY,name TEXT,spec_json TEXT,spec_hash TEXT);
            CREATE TABLE prospective_evaluation_report(id TEXT PRIMARY KEY,evaluation_run_id TEXT,
                report_version TEXT,source_set_hash TEXT,summary_json TEXT);
        """)
        c.execute("INSERT INTO prospective_evaluation_run VALUES('r','p','COMPLETED','2026-12-03T00:00:00Z',0)")
        c.execute("INSERT INTO prospective_evaluation_protocol VALUES('p','P3',?,?)",(json.dumps(spec),digest_json(spec)))
        c.execute("INSERT INTO prospective_evaluation_report VALUES('report','r','v1','source',?)",(json.dumps(summary),))
    return summary


def test_read_only_reference_preserves_hash_and_rejects_mutation(tmp_path):
    path=tmp_path/"sim.db"
    summary=seed(path)
    adapter=FeedbackEvidenceAdapter(simulation_db=path,tracking_db=tmp_path/"no-tracking.db")
    selector=EvidenceSelector(source_type="PROSPECTIVE",source_id="r")
    before=path.read_bytes()
    row=adapter.resolve(selector)[0]
    assert path.read_bytes()==before
    assert row.source_item_id=="report"
    assert row.metadata["frozen_reference"]==summary["p3_frozen_reference"]
    assert row.metrics=={} and row.maturity_status=="REFERENCE_ONLY"
    assert adapter.resolve_exact(source_type="PROSPECTIVE",source_id="r",source_item_id="report").source_hash==row.source_hash
    # A changed source report can be detected even if its embedded manifest
    # still matches; a changed manifest itself is rejected.
    with sqlite3.connect(path) as c:
        c.execute("UPDATE prospective_evaluation_report SET summary_json=?",
                  (json.dumps({**summary,"changed":True}),))
    assert adapter.resolve(selector)[0].source_hash!=row.source_hash
    changed=deepcopy(summary)
    changed["p3_frozen_reference"]["observation_cutoff"]="2026-12-03"
    with sqlite3.connect(path) as c:
        c.execute("UPDATE prospective_evaluation_report SET summary_json=?",(json.dumps(changed),))
    with pytest.raises(FeedbackAdapterError) as exc:
        adapter.resolve(selector)
    assert exc.value.code=="FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID"
    assert adapter.resolve_exact(source_type="PROSPECTIVE",source_id="r",source_item_id="report") is None


@pytest.mark.parametrize("kind,code",[
    ("legacy","FEEDBACK_PROSPECTIVE_REFERENCE_NOT_RECORDED"),
    ("draft","FEEDBACK_PROSPECTIVE_NOT_COMPLETED"),
    ("missing","FEEDBACK_PROSPECTIVE_NOT_FOUND"),
    ("duplicate","FEEDBACK_PROSPECTIVE_EVIDENCE_INVALID"),
])
def test_reject_unusable_runs(tmp_path,kind,code):
    path=tmp_path/"sim.db"
    seed(path)
    with sqlite3.connect(path) as c:
        if kind=="legacy":c.execute("UPDATE prospective_evaluation_report SET summary_json='{}'")
        if kind=="draft":c.execute("UPDATE prospective_evaluation_run SET status='DRAFT'")
        if kind=="missing":c.execute("DELETE FROM prospective_evaluation_run")
        if kind=="duplicate":c.execute("INSERT INTO prospective_evaluation_report SELECT 'duplicate',evaluation_run_id,report_version,source_set_hash,summary_json FROM prospective_evaluation_report")
    adapter=FeedbackEvidenceAdapter(simulation_db=path,tracking_db=tmp_path/"no-tracking.db")
    with pytest.raises(FeedbackAdapterError) as exc:
        adapter.resolve(EvidenceSelector(source_type="PROSPECTIVE",source_id="r"))
    assert exc.value.code==code
