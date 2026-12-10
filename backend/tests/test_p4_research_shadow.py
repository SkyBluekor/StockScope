from datetime import date,datetime,timedelta
from copy import deepcopy
import json
import sqlite3
from types import SimpleNamespace

import pytest

from app.prospective.models import digest_json
from app.simulation import research_shadow as shadow
from app.simulation.research_manifest import KST,ResearchError


NOW=datetime(2027,4,6,7,0,tzinfo=KST)
DAY="2027-04-05"


def manifest():
    return {"id":"m","manifest_hash":"mh","registered_kst_date":"2026-12-03",
            "criteria":{"holdout_end":"2027-03-31"}}


def pin():
    return SimpleNamespace(policy_id="base",policy_hash="bh",scanner_baseline_id="s")


def fixture(tmp_path,monkeypatch):
    db=tmp_path/"simulation.db"
    item={"market":"KOSPI","code":"005930","data_date":DAY,"strategy":"pullback","action":"WAIT",
          "candidate_state":"WATCH","priority":{"rank":1},"risk":{"status":"CAUTION","warning":True}}
    member={"market":"KOSPI","ticker":"005930","signal_date":DAY,"role":"RETURNED_TOP",
            "sample_index":0,"strategy":"pullback","action":"WAIT","candidate_state":"WATCH","rank":1}
    fp={"id":"f","markets":{},"scanner_version":"v"}
    summary={"returned_count":1,"signal_date":DAY,"market_scope":"ALL","scanner_version":"v",
             "input_fingerprint":fp,"population_count":100}
    request={"requested_as_of":DAY,"market_scope":"ALL","candidate_limit":5,"horizon_purpose":"PRODUCTION_POLICY",
             "selection_policy_id":"base","selection_policy_hash":"bh"}
    with sqlite3.connect(db) as conn:
        conn.executescript("""
        CREATE TABLE prospective_capture_run(id TEXT,status TEXT,canonical_capture_id TEXT,market_scope TEXT,
          candidate_limit INTEGER,actual_data_date TEXT,requested_as_of TEXT,created_at TEXT,started_at TEXT,
          completed_at TEXT,request_json TEXT,scanner_baseline TEXT,source_execution_key TEXT,source_snapshot_hash TEXT,
          result_hash TEXT,returned_candidate_count INTEGER,scanner_version TEXT,input_fingerprint TEXT,source_job_id TEXT);
        CREATE TABLE prospective_recommendation_sample(capture_run_id TEXT,sample_index INTEGER,signal_date TEXT,
          snapshot_json TEXT,snapshot_hash TEXT,market TEXT,ticker TEXT,rank INTEGER,strategy TEXT,action TEXT,candidate_state TEXT);
        """)
        conn.execute("INSERT INTO prospective_capture_run VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          ("cap","COMPLETE",None,"ALL",5,DAY,DAY,"2027-04-06T06:00:00+09:00","2027-04-06T06:01:00+09:00",
           "2027-04-06T06:05:00+09:00",json.dumps(request),"s","execution","snapshot","result",1,"v",str({"scanner_version":"v","id":"f","markets":{}}),"job"))
        conn.execute("INSERT INTO prospective_recommendation_sample VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          ("cap",0,DAY,json.dumps(item),digest_json(item),"KOSPI","005930",1,"pullback","WAIT","WATCH"))
    def ledger(**kw):
        members=[member] if kw["role"]=="RETURNED_TOP" else []
        return {"status":"AVAILABLE","capture_id":"cap","summary":summary,"ledger_hash":"ledger",
                "total":len(members),"members":members}
    monkeypatch.setattr(shadow,"read_decision_ledger",ledger)
    return db


def test_forward_window_and_no_late_backfill():
    m=manifest()
    assert shadow.validate_window(m,date.fromisoformat(DAY),NOW)==NOW
    for d,now in [(date(2027,3,31),NOW),(date(2027,4,1),NOW),
                  (date.fromisoformat(DAY),NOW.replace(hour=9)),
                  (date.fromisoformat(DAY),NOW+timedelta(days=7))]:
        with pytest.raises(ResearchError):
            shadow.validate_window(m,d,now)


def test_live_capture_readonly_and_exact_parity(tmp_path,monkeypatch):
    db=fixture(tmp_path,monkeypatch)
    before=db.read_bytes()
    live=shadow.load_live_reference(db,"cap",manifest(),pin(),NOW)
    assert live["population_count"]==100 and live["candidates"][0]["ticker"]=="005930"
    assert db.read_bytes()==before
    base={"input_fingerprint":live["input_fingerprint"],"summary":{"universe_total":100},
          "candidates":live["candidates"],"exit_mapping_hash":"exit"}
    new=deepcopy(base)
    new["candidates"]=[]
    record=shadow.build_shadow_record(manifest(),live,base,new,input_hash="source",calendar_hash="calendar",
                                      started=NOW,finished=NOW+timedelta(minutes=1))
    assert record["comparison"][0]["status"]=="BASELINE_ONLY"
    assert record["observation_status"]=="AWAITING_FUTURE_SESSIONS"
    assert record["performance"] is None and record["independent_shadow_verified"] is False
    assert record["record_hash"]==digest_json({k:v for k,v in record.items() if k!="record_hash"})
    changed=deepcopy(base)
    changed["candidates"][0]["action"]="ENTRY_CANDIDATE"
    with pytest.raises(ResearchError,match="기준선 재실행 불일치"):
        shadow.build_shadow_record(manifest(),live,changed,new,input_hash="source",calendar_hash="calendar",
                                   started=NOW,finished=NOW)
    with pytest.raises(ResearchError):
        shadow.build_shadow_record(manifest(),live,base,new,input_hash="source",calendar_hash="calendar",
                                   started=NOW,finished=NOW.replace(hour=9))
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE prospective_recommendation_sample SET snapshot_hash='bad'")
    with pytest.raises(ResearchError,match="원본 지문"):
        shadow.load_live_reference(db,"cap",manifest(),pin(),NOW)


def test_canonical_capture_time_and_policy_guards(tmp_path,monkeypatch):
    db=fixture(tmp_path,monkeypatch)
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE prospective_capture_run SET completed_at='2027-04-05T06:00:00+09:00'")
    with pytest.raises(ResearchError,match="당일 장전"):
        shadow.load_live_reference(db,"cap",manifest(),pin(),NOW)
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE prospective_capture_run SET completed_at='2027-04-06T06:05:00+09:00'")
    wrong=pin()
    wrong.policy_hash="other"
    with pytest.raises(ResearchError,match="기준선"):
        shadow.load_live_reference(db,"cap",manifest(),wrong,NOW)


def test_journal_immutable_and_does_not_initialize_original(tmp_path,monkeypatch):
    db=fixture(tmp_path,monkeypatch)
    original=db.read_bytes()
    with pytest.raises(FileExistsError):
        shadow.ShadowJournal(db).initialize()
    assert db.read_bytes()==original
    live=shadow.load_live_reference(db,"cap",manifest(),pin(),NOW)
    a={"input_fingerprint":live["input_fingerprint"],"summary":{"universe_total":100},
       "candidates":live["candidates"],"exit_mapping_hash":"exit"}
    record=shadow.build_shadow_record(manifest(),live,a,a,input_hash="source",calendar_hash="calendar",
                                      started=NOW,finished=NOW)
    journal=shadow.ShadowJournal(tmp_path/"shadow.db")
    journal.initialize()
    class Clock(datetime):
        @classmethod
        def now(cls,tz=None):
            return NOW.astimezone(tz) if tz else NOW
    monkeypatch.setattr(shadow,"datetime",Clock)
    assert journal.append(record)==record
    assert journal.append(record)==record
    assert journal.get("m",DAY)==record
    assert journal.list("m")==[record]
    changed={**record,"input_hash":"other"}
    changed["record_hash"]=digest_json({k:v for k,v in changed.items() if k!="record_hash"})
    with pytest.raises(ResearchError,match="이미 저장"):
        journal.append(changed)
    with sqlite3.connect(journal.path) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("UPDATE p4_shadow_decision SET record_hash='bad'")
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("DELETE FROM p4_shadow_decision")
