"""Optional Master P4 research extension for the canonical runtime backup.

Research files are explicitly selected, never discovered by walking a user
directory. Original stores are read-only; hashes are integrity, not approval.
"""
import json
import re
import shutil
import sqlite3
from pathlib import Path

from app.prospective.models import digest_json
from app.simulation.research_manifest import (
    ResearchManifestStore, ResearchError, TABLE as MANIFEST_TABLE, META, BASE_TABLES, _ready,
)
from app.simulation.research_shadow import ShadowJournal, TABLE as SHADOW_TABLE, VERSION as SHADOW_VERSION
from tools.data.common import DataToolError, manifest_file_entry, sqlite_readonly, sqlite_snapshot

VERSION = "MASTER_P5_RESEARCH_BACKUP_V1"
REPORT_VERSIONS = {
    "MASTER_P4_FORWARD_SHADOW_REPORT_V1",
    "MASTER_P4_FORWARD_SHADOW_PORTFOLIO_V1",
    "MASTER_P4_RESEARCH_READINESS_V1",
}


def inspect_research_manifests(simulation_db):
    if simulation_db is None:
        return {}
    with sqlite_readonly(simulation_db) as conn:
        names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not ({MANIFEST_TABLE, META} & names):
            return {}
        _ready(conn)
        ids = [r[0] for r in conn.execute(f"SELECT id FROM {MANIFEST_TABLE} ORDER BY id")]
    store = ResearchManifestStore(simulation_db)
    return {ident: store.get(ident)["manifest_hash"] for ident in ids}


def inspect_shadow_journal(path, manifests):
    journal = ShadowJournal(path)
    with sqlite_readonly(path) as conn:
        conn.execute("BEGIN")
        journal._ready(conn)
        if [r[0] for r in conn.execute("PRAGMA integrity_check")] != ["ok"]:
            raise DataToolError("Shadow journal integrity_check 실패")
        if conn.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise DataToolError("Shadow journal foreign_key_check 실패")
        records = [journal._decode(r) for r in conn.execute(
            f"SELECT * FROM {SHADOW_TABLE} ORDER BY manifest_id,signal_date")]
    for r in records:
        if (r.get("version") != SHADOW_VERSION
                or r.get("status") != "FORWARD_DECISIONS_RECORDED"
                or r.get("manifest_id") not in manifests
                or r.get("manifest_hash") != manifests[r["manifest_id"]]
                or r.get("production_change_allowed") is not False
                or r.get("learning_eligible") is not False):
            raise DataToolError("Shadow journal과 백업된 연구 manifest 연결 오류")
    return {"record_count": len(records), "record_set_hash": digest_json(records)}


def _read_report(path, manifests):
    if path.suffix.lower() != ".json" or not path.is_file() or path.is_symlink():
        raise DataToolError("명시적 연구 JSON 파일만 지원합니다.")
    raw = path.read_bytes()
    try:
        report = json.loads(raw.decode("utf-8"))
        if (not isinstance(report, dict) or report.get("version") not in REPORT_VERSIONS
                or report.get("manifest_id") not in manifests
                or report.get("manifest_hash") != manifests[report["manifest_id"]]
                or report.get("report_hash") != digest_json(
                    {k: v for k, v in report.items() if k != "report_hash"})
                or report.get("production_change_allowed") is not False
                or report.get("learning_eligible") is not False):
            raise DataToolError("연구 보고서 지문 또는 manifest 연결 오류")
    except (UnicodeError, ValueError, TypeError) as exc:
        raise DataToolError("연구 JSON 형식 오류") from exc
    return raw, report


def copy_research_extension(backup_root, simulation_copy, *, shadow_journal=None, reports=()):
    try:
        manifests = inspect_research_manifests(simulation_copy)
        reports = tuple(Path(p) for p in reports)
        if (shadow_journal is not None or reports) and simulation_copy is None:
            raise DataToolError("P4 파일 백업에는 Simulation DB가 필요합니다.")
        if shadow_journal is None and any(p for p in reports):
            # Explicitly preserve the source decisions, not only derived JSON.
            raise DataToolError("연구 보고서 백업에는 별도 Shadow journal을 함께 지정하세요.")
        result = {"version": VERSION, "manifest_count": len(manifests),
                  "manifest_set_hash": digest_json(manifests),
                  "shadow_journal_included": False, "shadow": None, "reports": [],
                  "production_change_allowed": False}
        files = {}
        if shadow_journal is not None:
            source = Path(shadow_journal)
            if not source.is_file() or source.is_symlink():
                raise DataToolError("기존 별도 Shadow journal 파일 필요")
            destination = backup_root / "research" / "shadow.db"
            sqlite_snapshot(source, destination)
            state = inspect_shadow_journal(destination, manifests)
            files["research/shadow.db"] = manifest_file_entry(destination)
            result.update(shadow_journal_included=True, shadow=state)
        seen = set()
        for path in reports:
            raw, report = _read_report(path, manifests)
            key = report["report_hash"]
            if key in seen:
                raise DataToolError("동일 연구 보고서 중복 지정")
            seen.add(key)
            relative = "research/report-" + key + ".json"
            target = backup_root / relative
            with target.open("xb") as f:
                f.write(raw)
            files[relative] = manifest_file_entry(target)
            result["reports"].append({"path": relative, "report_hash": key,
                                      "version": report["version"], "manifest_id": report["manifest_id"]})
        result["reports"].sort(key=lambda x: x["path"])
        return result, files
    except (ResearchError, OSError, ValueError, KeyError, TypeError) as exc:
        raise DataToolError("P4 연구 백업 검증 실패: " + type(exc).__name__) from exc


def validate_research_extension(backup_root, simulation_db, extension, files):
    """Validate a sealed backup before any runtime target is touched.

    Older backups have no extension. Do not invent research file coverage.
    """
    try:
        manifests = inspect_research_manifests(simulation_db)
        root = Path(backup_root) / "research"
        declared = {k for k in files if k.startswith("research/")}
        if extension is None:
            if declared or root.exists() or root.is_symlink():
                raise DataToolError("연구 파일이 있으나 백업 확장 계약이 없습니다.")
            return None
        if (not isinstance(extension, dict) or extension.get("version") != VERSION
                or extension.get("production_change_allowed") is not False
                or extension.get("manifest_count") != len(manifests)
                or extension.get("manifest_set_hash") != digest_json(manifests)
                or type(extension.get("shadow_journal_included")) is not bool
                or not isinstance(extension.get("reports"), list)):
            raise DataToolError("연구 백업 버전 또는 등록 manifest 집합 불일치")
        included = extension["shadow_journal_included"]
        entries = extension["reports"]
        expected = {"research/shadow.db"} if included else set()
        if not included and (entries or extension.get("shadow") is not None):
            raise DataToolError("연구 백업 journal 누락")
        for entry in entries:
            key = entry.get("report_hash")
            if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key):
                raise DataToolError("연구 보고서 지문 형식 오류")
            relative = "research/report-" + key + ".json"
            if entry.get("path") != relative or relative in expected:
                raise DataToolError("연구 보고서 경로 또는 중복 오류")
            expected.add(relative)
        if root.is_symlink() or (root.exists() and not root.is_dir()):
            raise DataToolError("연구 백업 폴더 경로 오류")
        actual = set()
        if root.exists():
            for p in root.iterdir():
                if p.is_symlink() or not p.is_file():
                    raise DataToolError("연구 백업에 지원하지 않는 파일이 있습니다.")
                actual.add("research/" + p.name)
        if actual != expected or declared != expected:
            raise DataToolError("연구 백업 파일 집합 불일치")
        for relative in sorted(expected):
            if manifest_file_entry(Path(backup_root) / relative) != files[relative]:
                raise DataToolError("연구 백업 파일 SHA-256 또는 크기 불일치")
        if included and inspect_shadow_journal(root / "shadow.db", manifests) != extension["shadow"]:
            raise DataToolError("연구 판단 기록 집합 불일치")
        for entry in entries:
            _, report = _read_report(Path(backup_root) / entry["path"], manifests)
            if any(report[k] != entry[k] for k in ("report_hash", "version", "manifest_id")):
                raise DataToolError("연구 보고서 metadata 불일치")
        return extension
    except (ResearchError, OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise DataToolError("P4 연구 복원 검증 실패: " + type(exc).__name__) from exc


def restore_research_extension(backup_root, simulation_db, extension, files, destination):
    """Publish to an exclusively created new directory; never replace a journal."""
    state = validate_research_extension(backup_root, simulation_db, extension, files)
    if state is None or not state["shadow_journal_included"]:
        raise DataToolError("복원할 별도 Shadow journal이 백업에 없습니다.")
    target = Path(destination)
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        target.mkdir(exist_ok=False)
    except OSError as exc:
        raise DataToolError("새 연구 복원 폴더가 필요합니다.") from exc
    try:
        manifests = inspect_research_manifests(simulation_db)
        source = Path(backup_root) / "research"
        sqlite_snapshot(source / "shadow.db", target / "shadow.db")
        if inspect_shadow_journal(target / "shadow.db", manifests) != state["shadow"]:
            raise DataToolError("복원된 Shadow 판단 기록 집합 불일치")
        for entry in state["reports"]:
            name = Path(entry["path"]).name
            raw, report = _read_report(source / name, manifests)
            restored = target / name
            with restored.open("xb") as f:
                f.write(raw)
            if manifest_file_entry(restored) != files[entry["path"]]:
                raise DataToolError("복원된 연구 보고서 지문 불일치")
        # Recheck the sealed backup after copying. Never claim completeness if
        # it changed between validation and restore.
        validate_research_extension(backup_root, simulation_db, extension, files)
        return {"status": "RESTORED_ISOLATED", "record_count": state["shadow"]["record_count"],
                "report_count": len(state["reports"]), "destination": str(target),
                "production_change_allowed": False}
    except Exception:
        shutil.rmtree(target)
        raise


def inspect_research_readiness(simulation_db, shadow_journal=None):
    """Optional local readiness only; no migration, creation, or network calls."""
    simulation_db = Path(simulation_db)
    result = {"manifest_status": "SIMULATION_MISSING", "manifest_count": None,
              "journal_status": "NOT_SELECTED", "journal_record_count": None,
              "research_backup_scope": "MANIFEST_ONLY",
              "production_change_allowed": False, "network_requests": 0, "actions": []}
    manifests = None
    try:
        if simulation_db.is_file():
            with sqlite_readonly(simulation_db) as conn:
                names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if {MANIFEST_TABLE, META} & names:
                    _ready(conn)
                    if not BASE_TABLES <= names:
                        raise DataToolError("연구 선행 schema 누락")
                    result["manifest_status"] = "CURRENT"
                elif BASE_TABLES <= names:
                    result["manifest_status"] = "MIGRATION_REQUIRED"
                else:
                    result["manifest_status"] = "PREREQUISITES_MISSING"
            if result["manifest_status"] == "CURRENT":
                manifests = inspect_research_manifests(simulation_db)
                result["manifest_count"] = len(manifests)
    except (ResearchError, DataToolError, sqlite3.Error, OSError, ValueError, KeyError, TypeError):
        result["manifest_status"] = "INVALID"
    actions = {
        "SIMULATION_MISSING": "RESTORE_OR_BOOTSTRAP_EXISTING_SIMULATION",
        "PREREQUISITES_MISSING": "CHECK_EXISTING_SCHEMA_SYNC_PLAN",
        "MIGRATION_REQUIRED": "BACKUP_AND_APPROVE_EXPLICIT_SCHEMA_MIGRATION",
        "INVALID": "STOP_RESEARCH_AND_CHECK_ISOLATED_BACKUP",
    }
    if result["manifest_status"] in actions:
        result["actions"].append(actions[result["manifest_status"]])
    elif result["manifest_count"] == 0:
        result["actions"].append("NO_REGISTERED_RESEARCH")
    if shadow_journal is not None:
        path = Path(shadow_journal)
        if path.resolve() == simulation_db.resolve() or path.is_symlink():
            result["journal_status"] = "INVALID"
        elif not path.exists():
            result["journal_status"] = "NOT_INITIALIZED"
        elif manifests is None:
            result["journal_status"] = "MANIFEST_UNAVAILABLE"
        else:
            try:
                state = inspect_shadow_journal(path, manifests)
                result.update(journal_status="CURRENT", journal_record_count=state["record_count"],
                              research_backup_scope="EXPLICIT_JOURNAL_AND_REPORT_SELECTION_REQUIRED")
            except (ResearchError, DataToolError, sqlite3.Error, OSError, ValueError, KeyError, TypeError):
                result["journal_status"] = "INVALID"
    journal_actions = {"NOT_SELECTED": "SELECT_JOURNAL_EXPLICITLY_IF_USED",
                       "NOT_INITIALIZED": "INITIALIZE_ONLY_A_NEW_JOURNAL_AFTER_APPROVAL",
                       "MANIFEST_UNAVAILABLE": "CHECK_MANIFEST_BEFORE_JOURNAL",
                       "INVALID": "STOP_RESEARCH_AND_CHECK_ISOLATED_BACKUP",
                       "CURRENT": "INCLUDE_JOURNAL_AND_REPORTS_EXPLICITLY_IN_BACKUP"}
    result["actions"].append(journal_actions[result["journal_status"]])
    return result
