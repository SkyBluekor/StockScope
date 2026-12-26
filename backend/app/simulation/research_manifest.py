"""Master P4 L1 preregistration. Research only; no proposal/approval authority."""
from __future__ import annotations

from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
import json
import math
from pathlib import Path
import sqlite3

from app.prospective.models import canonical_json, digest_json

VERSION = "MASTER_P4_RESEARCH_MANIFEST_V1"
META = "strategy_research_schema_meta"
TABLE = "strategy_research_manifest"
TABLES = {META, TABLE}
BASE_TABLES = {"strategy_registry_version", "prospective_evaluation_run", "feedback_report"}
KST = timezone(timedelta(hours=9))
TRIGGERS = {"strategy_research_no_update", "strategy_research_no_delete"}


class ResearchError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


def require(ok, code, message):
    if not ok:
        raise ResearchError(code, message)


@contextmanager
def _connect(path, *, write=False):
    path = Path(path)
    require(path.is_file(), "RESEARCH_STORE_MISSING", "기존 Simulation DB가 필요합니다.")
    with closing(sqlite3.connect(path.resolve().as_uri()+("?mode=rw" if write else "?mode=ro"),
                                 uri=True,timeout=5)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        if not write:
            conn.execute("PRAGMA query_only=ON")
        yield conn


def _names(conn, kind):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type=?", (kind,))}


def _ready(conn):
    require(TABLES <= _names(conn,"table") and TRIGGERS <= _names(conn,"trigger"),
            "RESEARCH_MIGRATION_REQUIRED","P4 연구 저장소 준비가 필요합니다.")
    row=conn.execute(f"SELECT value FROM {META} WHERE key='schema_version'").fetchone()
    require(row is not None and row[0]==VERSION,"RESEARCH_SCHEMA_INVALID","P4 연구 저장소 버전 불일치")
    require({"id","request_id","manifest_json","manifest_hash","created_at"}==
            {r[1] for r in conn.execute(f"PRAGMA table_info({TABLE})")},
            "RESEARCH_SCHEMA_INVALID","P4 연구 저장소 열 불일치")


def migrate_research_store(path):
    with _connect(path,write=True) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        names=_names(conn,"table")
        require(BASE_TABLES <= names,"RESEARCH_PREREQUISITE_MISSING","기존 Governance·Feedback·Prospective 준비 필요")
        if TABLES & names:
            _ready(conn)
            return {"status":"CURRENT","schema_version":VERSION}
        conn.execute(f"CREATE TABLE {META}(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
        conn.execute(f"""CREATE TABLE {TABLE}(
             id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,manifest_json TEXT NOT NULL,
             manifest_hash TEXT NOT NULL,created_at TEXT NOT NULL)""")
        conn.execute(f"INSERT INTO {META} VALUES('schema_version',?)",(VERSION,))
        for event in ("UPDATE","DELETE"):
            conn.execute(f"""CREATE TRIGGER strategy_research_no_{event.lower()}
                BEFORE {event} ON {TABLE} BEGIN SELECT RAISE(ABORT,'immutable research manifest'); END""")
        _ready(conn)
        return {"status":"MIGRATED","schema_version":VERSION}


def _day(raw):
    try:
        require(isinstance(raw,str) and len(raw)==10,"RESEARCH_DATE_INVALID","날짜는 YYYY-MM-DD 형식입니다.")
        return date.fromisoformat(raw)
    except (TypeError,ValueError) as exc:
        raise ResearchError("RESEARCH_DATE_INVALID","날짜 형식이 올바르지 않습니다.") from exc


def _finite(v,lo,hi):
    return type(v) in (int,float) and math.isfinite(v) and lo <= v <= hi


def build_manifest(*, request, baseline, registry, source_reference, now):
    require(now.tzinfo is not None,"RESEARCH_CLOCK_INVALID","등록 시각 확인 불가")
    today=now.astimezone(KST).date()
    request_id=request["request_id"].strip()
    hypothesis=request["hypothesis"].strip()
    require(0<len(request_id)<=200 and 0<len(hypothesis)<=2000,"RESEARCH_INPUT_INVALID","연구 요청 ID와 가설을 입력하세요.")
    require(baseline.get("policy_hash") == request["expected_policy_hash"],
            "RESEARCH_BASELINE_CHANGED","운영 기준선이 변경되었습니다. 다시 확인하세요.")
    require(baseline.get("policy_hash_valid") is True and baseline.get("policy_id"),
            "RESEARCH_BASELINE_INVALID","운영 기준선 확인 불가")
    for k in ("baseline_id","production_fingerprint","production_policy_fingerprint"):
        require(bool(baseline.get("scanner_baseline",{}).get(k)),
                "RESEARCH_BASELINE_INVALID","Scanner fingerprint 확인 불가")
    current=sorted(row["strategy_key"] for row in baseline["operating_strategies"])
    requested=request["candidate_keys"]
    candidate=sorted(set(requested))
    require(candidate and len(candidate)==len(requested) and candidate!=current and
            set(candidate)<set(current) and "no_trade" not in candidate,
            "RESEARCH_SCOPE_INVALID","최초 L1 연구는 현재 운영 전략의 비어 있지 않은 진부분집합만 지원합니다.")
    by_key={}
    for row in registry:
        if row["strategy_key"] in current and not row.get("retired_at"):
            require(row["strategy_key"] not in by_key,"RESEARCH_STRATEGY_AMBIGUOUS","전략 버전 식별 모호")
            by_key[row["strategy_key"]]=row
    require(set(current)==set(by_key) and all(r.get("definition_hash") and r.get("strategy_version_id") for r in by_key.values()),
            "RESEARCH_STRATEGY_UNKNOWN","운영 전략과 연구용 전략 정의를 연결할 수 없습니다.")
    for row in baseline["operating_strategies"]:
        r=by_key[row["strategy_key"]]
        require((not row.get("definition_hash") or row["definition_hash"]==r["definition_hash"]) and
                (not row.get("strategy_version_id") or row["strategy_version_id"]==r["strategy_version_id"]),
                "RESEARCH_STRATEGY_CHANGED","운영 전략 정의가 변경되었습니다.")
    dev_start,dev_end,hold_start,hold_end=(_day(request[k]) for k in
        ("development_start","development_end","holdout_start","holdout_end"))
    require(dev_start<=dev_end<hold_start<=hold_end and dev_end<=today and hold_start>today,
            "RESEARCH_HOLDOUT_NOT_FUTURE","개발 기간은 등록일까지, 최종 검증은 등록일 이후의 미래 기간이어야 합니다.")
    delta,risk=request["minimum_delta_pp"],request["maximum_drawdown_pct"]
    require(_finite(delta,0.0001,100) and _finite(risk,0.0001,100),
            "RESEARCH_THRESHOLDS_INVALID","개선 최소 폭과 허용 최대 낙폭을 직접 지정하세요.")
    days,folds=request["minimum_signal_days"],request["walk_forward_folds"]
    require(type(days) is int and 2<=days<=1000 and type(folds) is int and 2<=folds<=20,
            "RESEARCH_SAMPLE_REQUIREMENT_INVALID","최소 신호일 2~1000, walk-forward 구간 2~20을 지정하세요.")
    # These are user research choices, not ratified production thresholds.
    body={"version":VERSION,"request_id":request_id,"hypothesis":hypothesis,
          "registered_at":now.isoformat(),"registered_kst_date":today.isoformat(),
          "scope":"L1_EXISTING_STRATEGY_SUBSET","baseline":baseline,
          "baseline_strategy_keys":current,"candidate_keys":candidate,
          "removed_keys":sorted(set(current)-set(candidate)),
          "research_strategy_definitions":[by_key[k] for k in current],
          "legacy_identity_unverified":any(not r.get("definition_hash") for r in baseline["operating_strategies"]),
          "source_reference":source_reference,
          "criteria":{"development_start":dev_start.isoformat(),"development_end":dev_end.isoformat(),
            "holdout_start":hold_start.isoformat(),"holdout_end":hold_end.isoformat(),
            "metric":"VERIFIED_COST_ADJUSTED_NET_RETURN_DELTA_PP","minimum_delta_pp":delta,
            "maximum_drawdown_pct":risk,"minimum_signal_days":days,"walk_forward_folds":folds,
            "purge_trading_days":20,"max_label_horizon_days":20,
            "require_independent_shadow":True,"require_same_inputs":True,"require_verified_costs":True,
            "require_immutable_point_in_time_inputs":True},
          "status":"PREREGISTERED_RESEARCH_ONLY","evaluation_status":"NOT_RUN",
          "q7_approved":False,"learning_eligible":False,"production_change_allowed":False,
          "risk_gate_change_allowed":False,"no_trade_change_allowed":False}
    return {**body,"manifest_hash":digest_json(body)}


def _row(row):
    body=json.loads(row["manifest_json"])
    require(body["manifest_hash"]==row["manifest_hash"]==digest_json({k:v for k,v in body.items() if k!="manifest_hash"}),
            "RESEARCH_MANIFEST_CORRUPT","연구 근거 지문 불일치")
    return {"id":row["id"],**body}


class ResearchManifestStore:
    def __init__(self,path):
        self.path=Path(path)

    def list(self):
        with _connect(self.path) as conn:
            _ready(conn)
            return [_row(r) for r in conn.execute(f"SELECT * FROM {TABLE} ORDER BY created_at DESC,id LIMIT 100")]

    def get(self,ident):
        with _connect(self.path) as conn:
            _ready(conn)
            row=conn.execute(f"SELECT * FROM {TABLE} WHERE id=?",(ident,)).fetchone()
            require(row is not None,"RESEARCH_NOT_FOUND","등록된 연구를 찾을 수 없습니다.")
            return _row(row)

    def create(self,request,*,baseline_reader,source_reader,now=None):
        from uuid import uuid4
        now=now or datetime.now(timezone.utc)
        with _connect(self.path,write=True) as conn, conn:
            _ready(conn)
            conn.execute("BEGIN IMMEDIATE")
            request_hash=digest_json(request)
            existing=conn.execute(f"SELECT * FROM {TABLE} WHERE request_id=?",(request["request_id"].strip(),)).fetchone()
            if existing:
                stored=_row(existing)
                require(stored.get("request_hash")==request_hash,"RESEARCH_REQUEST_CONFLICT","동일 요청 ID의 연구 조건을 변경할 수 없습니다.")
                return stored
            registry=[dict(r) for r in conn.execute("""SELECT strategy_key,strategy_version_id,definition_hash,
                operational_status,retired_at FROM strategy_registry_version ORDER BY strategy_key,strategy_version_id""")]
            baseline=baseline_reader()
            reference=source_reader(request.get("source_run_id"))
            manifest=build_manifest(request=request,baseline=baseline,registry=registry,source_reference=reference,now=now)
            # Recheck the runtime pin immediately before storing; it remains a
            # research snapshot, not an activation lock or production approval.
            require(baseline_reader()==baseline,"RESEARCH_BASELINE_CHANGED","등록 중 기준선이 변경되었습니다.")
            manifest["request_hash"]=request_hash
            manifest["manifest_hash"]=digest_json({k:v for k,v in manifest.items() if k!="manifest_hash"})
            ident=str(uuid4())
            conn.execute(f"INSERT INTO {TABLE} VALUES(?,?,?,?,?)",
                         (ident,manifest["request_id"],canonical_json(manifest),manifest["manifest_hash"],manifest["registered_at"]))
            return {"id":ident,**manifest}
