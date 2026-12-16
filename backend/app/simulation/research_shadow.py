"""Forward-only L1 shadow decision journal; no production authority.

The live canonical capture is authoritative. A replay is admitted only when
it matches that capture's returned decision projection and input fingerprint.
This is not proof of complete historical input vintages or executable returns.
"""
import ast
from contextlib import closing
from datetime import date, datetime, time, timedelta
import json
from pathlib import Path
import sqlite3

from app.market.session_calendar_s21 import closure_evidence
from app.prospective.decision_ledger import read_decision_ledger
from app.prospective.models import canonical_json, digest_json
from .research_manifest import KST, _connect, require
from .research_pair import compare_pair
from .research_walk_forward import _calendar

VERSION="MASTER_P4_FORWARD_SHADOW_V1"
TABLE="p4_shadow_decision"
TRIGGERS={"p4_shadow_no_update","p4_shadow_no_delete"}


def _clock(now):
    require(now.tzinfo is not None and now.utcoffset() is not None,
            "SHADOW_CLOCK_INVALID","시각 확인 불가")
    local=now.astimezone(KST)
    require(closure_evidence(local.date()) is None and time(5)<=local.time()<=time(8,45),
            "SHADOW_OUTSIDE_WINDOW","평일 한국시간 05:00~08:45에만 전향 기록 가능")
    return local


def _timestamp(raw):
    try:
        d=datetime.fromisoformat(raw)
        if d.tzinfo is not None and d.utcoffset() is not None:
            return d.astimezone(KST)
    except (ValueError,TypeError):
        pass
    require(False,"SHADOW_CAPTURE_TIME_INVALID","캡처 시각 확인 불가")


def validate_window(manifest,signal_day,now):
    local=_clock(now)
    require(date.fromisoformat(manifest["criteria"]["holdout_end"])<signal_day
            and date.fromisoformat(manifest["registered_kst_date"])<signal_day
            and 1<=(local.date()-signal_day).days<=4,
            "SHADOW_DATE_NOT_FORWARD","등록된 최종 검증 이후의 최신 확정일만 지원")
    return local


def validate_latest_calendar(conn,signal_day,now):
    local=_clock(now)
    require(1<=(local.date()-signal_day).days<=4,"SHADOW_STALE_EOD","최신 확정일 확인 필요")
    cal=_calendar(conn,signal_day,local.date()-timedelta(days=1))
    require(cal["status"]=="CONFIRMED" and cal["days"]==[signal_day],
            "SHADOW_STALE_EOD","공통 최신 확정 거래일 또는 휴장 근거 미확인")
    return cal["calendar_hash"]


def _stored_fingerprint(raw):
    # Older capture rows store Python's dict repr; P1 ledger uses canonical
    # JSON with sorted keys. Compare structured values, never key order.
    try:
        value=ast.literal_eval(raw)
    except (ValueError,SyntaxError,TypeError):
        return None
    return value if isinstance(value,dict) else None


def _projection(snapshot,sample,group):
    return {"market":sample["market"],"ticker":sample["ticker"],"group":group,
            "rank":(snapshot.get("priority") or {}).get("rank"),
            "strategy":snapshot.get("strategy"),"action":snapshot.get("action"),
            "candidate_state":snapshot.get("candidate_state"),"risk":(snapshot.get("risk") or {}).get("status"),
            "strategy_version_id":snapshot.get("strategy_version_id"),
            "definition_hash":snapshot.get("strategy_definition_hash"),
            "current_price":snapshot.get("current_price"),"entry_risk_guide":snapshot.get("entry_risk_guide"),
            "risk_warning":(snapshot.get("risk") or {}).get("warning")}


def load_live_reference(simulation_db,capture_id,manifest,pin,now):
    with _connect(simulation_db) as conn:
        conn.execute("BEGIN")
        r=conn.execute("SELECT * FROM prospective_capture_run WHERE id=?",(capture_id,)).fetchone()
        require(r is not None and r["status"]=="COMPLETE" and r["canonical_capture_id"] is None
                and r["market_scope"]=="ALL" and r["candidate_limit"]==5,
                "SHADOW_CAPTURE_INVALID","정상 ALL Scanner 원본 캡처 필요")
        signal=date.fromisoformat(r["actual_data_date"])
        local=validate_window(manifest,signal,now)
        created,started,completed=(_timestamp(r[k]) for k in ("created_at","started_at","completed_at"))
        require(created.date()==started.date()==completed.date()==local.date()
                and time(5)<=created.time() and created<=started<=completed<=local,
                "SHADOW_CAPTURE_TIME_INVALID","당일 장전 실제 캡처만 연결 가능")
        request=json.loads(r["request_json"])
        require(r["requested_as_of"]==signal.isoformat() and request.get("requested_as_of")==signal.isoformat()
                and request.get("market_scope")=="ALL" and request.get("candidate_limit")==5
                and request.get("horizon_purpose")=="PRODUCTION_POLICY"
                and request.get("selection_policy_id")==pin.policy_id
                and request.get("selection_policy_hash")==pin.policy_hash
                and r["scanner_baseline"]==pin.scanner_baseline_id
                and all(r[k] for k in ("source_execution_key","source_snapshot_hash","result_hash")),
                "SHADOW_CAPTURE_POLICY_MISMATCH","운영 기준선·캡처 근거 불일치")
        samples=conn.execute("SELECT * FROM prospective_recommendation_sample WHERE capture_run_id=? ORDER BY sample_index",(capture_id,)).fetchall()
        require(len(samples)==r["returned_candidate_count"] and 0<=len(samples)<=15,
                "SHADOW_CAPTURE_COUNT_INVALID","원본 후보 분모 불일치")
        roles={}
        ledger_hash=None;summary=None
        for role in ("RETURNED_TOP","RETURNED_MORE"):
            page=read_decision_ledger(db_path=Path(simulation_db),capture_id=capture_id,limit=50,role=role)
            require(page.get("status")=="AVAILABLE" and page["capture_id"]==capture_id
                    and page["total"]==len(page["members"]),
                    "SHADOW_LEDGER_UNAVAILABLE","원본 비교 원장 미확인")
            require(ledger_hash is None or (ledger_hash==page["ledger_hash"] and summary==page["summary"]),
                    "SHADOW_LEDGER_CHANGED","원장 판본 불일치")
            ledger_hash=page["ledger_hash"];summary=page["summary"]
            for m in page["members"]:
                idx=m["sample_index"]
                require(type(idx) is int and idx not in roles and m["role"]==role and m["signal_date"]==signal.isoformat(),
                        "SHADOW_LEDGER_INVALID","원장 후보 연결 오류")
                roles[idx]=m
        require(set(roles)==set(range(len(samples))) and summary["returned_count"]==len(samples)
                and summary["signal_date"]==signal.isoformat() and summary["market_scope"]=="ALL"
                and summary["scanner_version"]==r["scanner_version"]
                and summary["input_fingerprint"]==_stored_fingerprint(r["input_fingerprint"]),
                "SHADOW_LEDGER_INVALID","원본 입력 지문 또는 후보 분모 오류")
        projected=[];hashes=[]
        for i,s in enumerate(samples):
            item=json.loads(s["snapshot_json"])
            member=roles[i]
            require(s["sample_index"]==i and s["signal_date"]==signal.isoformat()
                    and s["snapshot_hash"]==digest_json(item)
                    and all(s[k]==member[k] for k in ("market","ticker","rank","strategy","action","candidate_state"))
                    and item.get("market")==s["market"] and item.get("code")==s["ticker"]
                    and item.get("data_date")==signal.isoformat() and item.get("strategy")==s["strategy"]
                    and item.get("action")==s["action"],
                    "SHADOW_CAPTURE_SNAPSHOT_INVALID","후보 원본 지문 또는 식별 오류")
            projected.append(_projection(item,s,"TOP" if member["role"]=="RETURNED_TOP" else "MORE"))
            hashes.append(s["snapshot_hash"])
        return {"capture_id":capture_id,"source_job_id":r["source_job_id"],"signal_date":signal.isoformat(),
                "completed_at":r["completed_at"],"source_execution_key":r["source_execution_key"],
                "source_snapshot_hash":r["source_snapshot_hash"],"result_hash":r["result_hash"],
                "ledger_hash":ledger_hash,"input_fingerprint":summary["input_fingerprint"],
                "population_count":summary["population_count"],"sample_hashes":hashes,"candidates":projected}


def build_shadow_record(manifest,live,baseline,candidate,*,input_hash,calendar_hash,started,finished):
    signal=date.fromisoformat(live["signal_date"])
    a,b=validate_window(manifest,signal,started),validate_window(manifest,signal,finished)
    require(a.date()==b.date() and _timestamp(live["completed_at"])<=a<=b,
            "SHADOW_CAPTURE_TIME_INVALID","캡처 이후 같은 장전 구간에서만 기록 가능")
    require(baseline["input_fingerprint"]==live["input_fingerprint"]
            and baseline["summary"]["universe_total"]==live["population_count"]
            and baseline["candidates"]==live["candidates"],
            "SHADOW_LIVE_PARITY_MISMATCH","실제 운영 캡처와 기준선 재실행 불일치")
    require(bool(baseline.get("exit_mapping_hash")),"SHADOW_EXIT_MAPPING_UNVERIFIED","종료 정책 판본 확인 불가")
    pair=compare_pair(manifest,{"signal_date":signal.isoformat()},baseline,candidate,
                      input_hash=input_hash,plan_hash=calendar_hash)
    # The pair helper was originally development-only; explicitly replace its
    # context rather than presenting a forward record as development evidence.
    body={"version":VERSION,"manifest_id":manifest["id"],"manifest_hash":manifest["manifest_hash"],
          "signal_date":signal.isoformat(),"recorded_kst_date":b.date().isoformat(),
          "started_at":a.isoformat(),"completed_at":b.isoformat(),
          "status":"FORWARD_DECISIONS_RECORDED","live_reference":live,"baseline":baseline,
          "candidate":candidate,"comparison":pair["comparison"],"input_hash":input_hash,
          "calendar_hash":calendar_hash,"observation_status":"AWAITING_FUTURE_SESSIONS",
          "performance":None,"independent_shadow_verified":False,"point_in_time_verified":False,
          "learning_eligible":False,"production_change_allowed":False,"provider_calls":0,
          "limitations":["RETURNED_CANDIDATES_ONLY","LIVE_PROJECTION_PARITY_NOT_FULL_INPUT_VINTAGE",
                         "HOLDOUT_RESULT_NOT_VERIFIED","OUTCOME_NOT_OBSERVED","Q7_UNAPPROVED"]}
    return {**body,"record_hash":digest_json(body)}


class ShadowJournal:
    """Dedicated local file. Explicit initialization, not a production DB migration."""
    def __init__(self,path):
        self.path=Path(path)

    def initialize(self):
        # Reserve a new file exclusively; never add tables to an unrelated DB.
        with self.path.open("xb"):
            pass
        with closing(sqlite3.connect(self.path)) as conn,conn:
            conn.execute(f"""CREATE TABLE {TABLE}(manifest_id TEXT NOT NULL,signal_date TEXT NOT NULL,
                record_hash TEXT NOT NULL UNIQUE,record_json TEXT NOT NULL,
                PRIMARY KEY(manifest_id,signal_date))""")
            for event in ("UPDATE","DELETE"):
                conn.execute(f"""CREATE TRIGGER p4_shadow_no_{event.lower()} BEFORE {event} ON {TABLE}
                    BEGIN SELECT RAISE(ABORT,'immutable shadow decision'); END""")

    def _ready(self,conn):
        names={r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        triggers={r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
        require(names=={TABLE} and TRIGGERS<=triggers,"SHADOW_STORE_INVALID","별도 Shadow 저장소 필요")

    def _decode(self,r):
        data=json.loads(r["record_json"])
        require(data["record_hash"]==r["record_hash"]==digest_json({k:v for k,v in data.items() if k!="record_hash"})
                and data["manifest_id"]==r["manifest_id"] and data["signal_date"]==r["signal_date"],
                "SHADOW_RECORD_INVALID","저장 지문 불일치")
        return data

    def get(self,manifest_id,signal_date):
        with _connect(self.path) as conn:
            self._ready(conn)
            r=conn.execute(f"SELECT * FROM {TABLE} WHERE manifest_id=? AND signal_date=?",(manifest_id,signal_date)).fetchone()
            return self._decode(r) if r else None

    def list(self,manifest_id):
        with _connect(self.path) as conn:
            self._ready(conn)
            return [self._decode(r) for r in conn.execute(f"SELECT * FROM {TABLE} WHERE manifest_id=? ORDER BY signal_date",(manifest_id,))]

    def append(self,record):
        # Wall-clock check at write, no caller-supplied clock in production.
        now=_clock(datetime.now(KST))
        require(record["version"]==VERSION and record["recorded_kst_date"]==now.date().isoformat()
                and _timestamp(record["completed_at"])<=now
                and record["record_hash"]==digest_json({k:v for k,v in record.items() if k!="record_hash"}),
                "SHADOW_RECORD_INVALID","장전 기록 또는 지문 불일치")
        with _connect(self.path,write=True) as conn,conn:
            self._ready(conn)
            conn.execute("BEGIN IMMEDIATE")
            old=conn.execute(f"SELECT * FROM {TABLE} WHERE manifest_id=? AND signal_date=?",
                             (record["manifest_id"],record["signal_date"])).fetchone()
            if old:
                previous=self._decode(old)
                require(previous==record,"SHADOW_ALREADY_FROZEN","이미 저장된 해당 날짜 판단을 변경할 수 없습니다.")
                return previous
            conn.execute(f"INSERT INTO {TABLE} VALUES(?,?,?,?)",
                         (record["manifest_id"],record["signal_date"],record["record_hash"],canonical_json(record)))
            return record
