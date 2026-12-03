"""Optional Master P4 research extension for the canonical runtime backup.

Research files are explicitly selected, never discovered by walking a user
directory. Original stores are read-only; hashes are integrity, not approval.
"""
import json
from pathlib import Path

from app.prospective.models import digest_json
from app.simulation.research_manifest import ResearchManifestStore, ResearchError, TABLE as MANIFEST_TABLE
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
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                            (MANIFEST_TABLE,)).fetchone():
            return {}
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
