"""Local crash marker and isolated recovery for canonical runtime restores.

No automatic rollback after a process interruption: the live stores may have
received newer writes. The pre-restore set is recoverable into a new folder;
the marker remains until an operator reconciles the original runtime.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT, ROOT / "backend"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from tools.data.common import (
    DataToolError, holdings_db_path, market_db_path, simulation_db_path,
    tracking_db_path, macro_db_path, manifest_file_entry,
    validate_holdings_db, validate_market_db, validate_simulation_db, validate_tracking_db,
)
from tools.data.macro_runtime import validate_macro_db
from tools.data.paper_history_backup import verify as verify_paper_history
from tools.data.strategy_selection_runtime import (
    copy_strategy_selection_runtime, state_file_paths, validate_strategy_selection_runtime,
)

VERSION = "MASTER_P5_RESTORE_INTENT_V1"
VALIDATORS = {
    "holdings": validate_holdings_db, "market": validate_market_db,
    "simulation": validate_simulation_db, "tracking": validate_tracking_db,
    "macro": validate_macro_db, "paper_history": verify_paper_history,
}


def marker_path(target):
    path = Path(target).resolve()
    return path.with_name("." + path.name + ".restore-pending.json")


def require_no_pending(*targets):
    for target in targets:
        marker = marker_path(target)
        if marker.exists() or marker.is_symlink():
            raise DataToolError("중단된 복원 또는 실행 중 복원이 있습니다. 앱/쓰기 작업을 중지하고 복구 상태를 확인하세요: " + str(marker))


def _digest(body):
    return hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


def _flush_file(path):
    # Windows FlushFileBuffers needs a writable handle. These are our
    # newly created safety copies, not the original runtime files.
    with Path(path).open("r+b") as f:
        os.fsync(f.fileno())


def _flush_directory(path):
    # Windows does not expose portable directory fsync in Python. This is
    # process-interruption protection, not a guarantee of power-loss durability.
    if os.name != "nt":
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _file_entry(path):
    path = Path(path)
    if not path.is_file() or path.is_symlink():
        raise DataToolError("복원 전 안전 백업 파일이 없습니다.")
    return manifest_file_entry(path)


def _policy_files(path):
    return {p.relative_to(path).as_posix(): _file_entry(p) for p in state_file_paths(path)}


def begin_restore_intent(targets, pre_restore, temps, *, policy_target=None, research_target=None):
    """All snapshots must be complete before markers are created or writes begin."""
    entries = {}
    for label, _, target, _ in targets:
        target = Path(target).resolve()
        prior = pre_restore[label]
        if prior is not None:
            _flush_file(prior)
            _flush_directory(Path(prior).parent)
        entries[label] = {"target": str(target), "prior": str(Path(prior).resolve()) if prior else None,
                          "prior_file": _file_entry(prior) if prior else None,
                          "staged": str(Path(temps[label]).resolve())}
    policy = None
    if policy_target is not None:
        prior = pre_restore.get("strategy_selection")
        files = _policy_files(Path(prior)) if prior else {}
        if prior:
            for relative in files:
                _flush_file(Path(prior) / relative)
            for folder in {Path(prior), *( (Path(prior) / r).parent for r in files)}:
                _flush_directory(folder)
            _flush_directory(Path(prior).parent)
        policy = {"target": str(Path(policy_target).resolve()),
                  "prior": str(Path(prior).resolve()) if prior else None, "files": files}
    body = {"version": VERSION, "restore_id": uuid4().hex,
            "targets": entries, "policy": policy,
            "research_target": str(Path(research_target).resolve()) if research_target else None}
    record = {**body, "intent_hash": _digest(body)}
    paths = [marker_path(entry["target"]) for entry in entries.values()]
    created = []
    try:
        for path in paths:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8") as f:
                created.append(path)
                json.dump(record, f, ensure_ascii=False, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
            _flush_directory(path.parent)
    except Exception:
        # No restore writes have started. Only remove markers we own.
        for path in created:
            path.unlink(missing_ok=True)
        raise
    return record


def finish_restore_intent(record):
    """Call only after a fully verified commit or a completed normal rollback."""
    for entry in record["targets"].values():
        path = marker_path(entry["target"])
        if read_intent(path) != record:
            raise DataToolError("복원 기록이 변경되었습니다. 중단 상태를 확인하세요.")
    for entry in record["targets"].values():
        path = marker_path(entry["target"])
        path.unlink()
        _flush_directory(path.parent)


def read_intent(path):
    path = Path(path)
    try:
        if path.is_symlink() or not path.is_file():
            raise ValueError("missing marker")
        record = json.loads(path.read_text(encoding="utf-8"))
        body = {k: v for k, v in record.items() if k != "intent_hash"}
        if (record.get("version") != VERSION or record.get("intent_hash") != _digest(body)
                or not re.fullmatch(r"[a-f0-9]{32}", record["restore_id"])
                or not isinstance(record["targets"], dict) or "holdings" not in record["targets"]
                or not set(record["targets"]) <= set(VALIDATORS)
                or path.resolve() not in {marker_path(x["target"]) for x in record["targets"].values()}):
            raise ValueError("invalid intent")
        return record
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise DataToolError("복원 중단 기록이 손상되었습니다. 원본을 수정하지 말고 안전 백업을 확인하세요.") from exc


def recover_isolated(marker, destination):
    """Reconstruct the complete PRE-restore set; never change live paths."""
    record = read_intent(marker)
    target = Path(destination).resolve()
    protected = []
    for entry in record["targets"].values():
        protected.extend(Path(entry[k]).resolve() for k in ("target", "prior", "staged") if entry.get(k))
    policy = record["policy"]
    if policy:
        protected.extend(Path(policy[k]).resolve() for k in ("target", "prior") if policy.get(k))
    if record.get("research_target"):
        protected.append(Path(record["research_target"]).resolve())
    if target.exists() or any(target == p or target in p.parents or p in target.parents for p in protected):
        raise DataToolError("기존 경로와 겹치지 않는 새 격리 복구 폴더가 필요합니다.")
    # Verify every prior artifact BEFORE writing an output.
    for label, entry in record["targets"].items():
        prior = entry["prior"]
        if prior:
            path = Path(prior)
            _assert_sealed_db(path)
            if _file_entry(path) != entry["prior_file"]:
                raise DataToolError("복원 전 DB 안전 백업 지문 불일치: " + label)
            VALIDATORS[label](path)
        elif entry["prior_file"] is not None:
            raise DataToolError("복원 전 DB 부재 상태 불일치")
    if policy and policy["prior"]:
        if _policy_files(Path(policy["prior"])) != policy["files"]:
            raise DataToolError("복원 전 정책 안전 백업 지문 불일치")
        sim = record["targets"].get("simulation", {}).get("prior")
        validate_strategy_selection_runtime(Path(policy["prior"]), simulation_db=Path(sim) if sim else None)
    elif policy and policy["files"]:
        raise DataToolError("복원 전 정책 부재 상태 불일치")

    target.parent.mkdir(parents=True, exist_ok=True)
    target.mkdir(exist_ok=False)
    try:
        recovered = {}
        for label, entry in record["targets"].items():
            if not entry["prior"]:
                recovered[label] = {"status": "ABSENT_BEFORE_RESTORE"}
                continue
            path = target / (label + ".db")
            # Prior is a closed SQLite backup, not an active runtime DB.
            # Preserve its exact bytes so the recovery artifact can also be
            # used for conservative reconciliation. Never copy live WAL files.
            source = Path(entry["prior"])
            _assert_sealed_db(source)
            shutil.copyfile(source, path)
            _flush_file(path)
            VALIDATORS[label](path)
            _assert_sealed_db(path)
            if _file_entry(path) != entry["prior_file"]:
                raise DataToolError("격리 복구 DB 지문 불일치: " + label)
            recovered[label] = {"status": "RECOVERED", "file": path.name, **_file_entry(path)}
        if policy:
            if policy["prior"]:
                sim = target / "simulation.db"
                copy_strategy_selection_runtime(Path(policy["prior"]), target / "strategy_selection",
                                                simulation_db=sim if sim.is_file() else None)
                if _policy_files(target / "strategy_selection") != policy["files"]:
                    raise DataToolError("복구 정책 지문 불일치")
                recovered["strategy_selection"] = {"status": "RECOVERED", "files": policy["files"]}
            else:
                recovered["strategy_selection"] = {"status": "ABSENT_BEFORE_RESTORE"}
        result = {"status": "PRE_RESTORE_SET_RECOVERED_ISOLATED", "restore_id": record["restore_id"],
                  "recovered": recovered, "live_runtime_modified": False,
                  "marker_retained": True, "production_change_allowed": False}
        with (target / "recovery_manifest.json").open("x", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
        return result
    except Exception:
        shutil.rmtree(target)
        raise



def _assert_sealed_db(path):
    # Refuse even empty sidecars: the operator must stop all writers and
    # reconcile any pending SQLite transactions before trusting raw bytes.
    path = Path(path)
    for suffix in ("-wal", "-shm", "-journal"):
        sidecar = Path(str(path) + suffix)
        if sidecar.exists() or sidecar.is_symlink():
            raise DataToolError("SQLite sidecar가 남아 있습니다. 원본을 변경하지 않습니다: " + str(path))


def verify_reconciled_prior(marker):
    """Read-only, conservative exact-byte comparison against the sealed prior set.

    A logically equivalent but byte-different SQLite file is deliberately
    rejected. This is not a tool for approving a newer or incoming data set.
    """
    record = read_intent(marker)
    states = {}
    for label, entry in record["targets"].items():
        target = Path(entry["target"])
        prior = entry["prior"]
        _assert_sealed_db(target)
        if prior:
            source = Path(prior)
            _assert_sealed_db(source)
            if _file_entry(source) != entry["prior_file"]:
                raise DataToolError("복원 전 DB 안전 백업 지문 불일치: " + label)
            VALIDATORS[label](source)
            states[label] = ("MATCH" if target.is_file() and not target.is_symlink()
                             and _file_entry(target) == entry["prior_file"] else "MISMATCH")
            if states[label] == "MATCH":
                VALIDATORS[label](target)
        else:
            if entry["prior_file"] is not None:
                raise DataToolError("복원 전 DB 부재 상태 불일치")
            states[label] = "MATCH" if not target.exists() and not target.is_symlink() else "MISMATCH"

    policy = record["policy"]
    if policy:
        target = Path(policy["target"])
        prior = policy["prior"]
        if prior:
            if _policy_files(Path(prior)) != policy["files"]:
                raise DataToolError("복원 전 정책 안전 백업 지문 불일치")
            sim = record["targets"].get("simulation", {}).get("prior")
            validate_strategy_selection_runtime(Path(prior), simulation_db=Path(sim) if sim else None)
        elif policy["files"]:
            raise DataToolError("복원 전 정책 부재 상태 불일치")
        states["strategy_selection"] = ("MATCH" if not target.is_symlink()
                                       and _policy_files(target) == policy["files"] else "MISMATCH")
        if states["strategy_selection"] == "MATCH" and states.get("simulation") == "MATCH":
            sim = Path(record["targets"]["simulation"]["target"])
            validate_strategy_selection_runtime(target, simulation_db=sim if sim.is_file() else None)
    if record.get("research_target"):
        # A partial/new research directory may contain newer data. Preserve it;
        # require the operator to reconcile it outside the original location.
        research = Path(record["research_target"])
        states["research"] = "MISMATCH" if research.exists() or research.is_symlink() else "MATCH"
    markers = {}
    for label, entry in record["targets"].items():
        path = marker_path(entry["target"])
        if path.exists() or path.is_symlink():
            if read_intent(path) != record:
                raise DataToolError("복원 기록이 서로 일치하지 않습니다.")
            markers[label] = "PRESENT"
        else:
            markers[label] = "ABSENT"
    return {"status": "PRIOR_SET_MATCH" if all(s == "MATCH" for s in states.values()) else "RECONCILIATION_REQUIRED",
            "restore_id": record["restore_id"], "intent_hash": record["intent_hash"],
            "domains": states, "markers": markers, "live_runtime_modified": False,
            "production_change_allowed": False}


def release_reconciled_prior(marker, *, expected_intent_hash, writers_stopped=False):
    """Explicitly unblock a reconciled prior set; never write or delete a DB."""
    if writers_stopped is not True:
        raise DataToolError("모든 서버, 예약 작업, 복원 프로세스 및 writer 중지 확인이 필요합니다.")
    record = read_intent(marker)
    if record["intent_hash"] != expected_intent_hash:
        raise DataToolError("복원 기록의 예상 지문이 다릅니다.")
    check = verify_reconciled_prior(marker)
    if check["status"] != "PRIOR_SET_MATCH":
        raise DataToolError("원본이 복원 전 안전본과 일치하지 않습니다. 중단 기록을 유지합니다.")
    # Keep an immutable local receipt before deleting any markers. The receipt
    # sits next to the holdings target, which is always in the intent.
    root = Path(record["targets"]["holdings"]["target"]).parent
    receipt = root / (".restore-resolved-" + record["restore_id"] + ".json")
    body = {"version": VERSION, "status": "PRIOR_SET_RECONCILED", "intent": record,
            "domains": check["domains"], "live_runtime_modified": False}
    if receipt.exists() or receipt.is_symlink():
        if receipt.is_symlink() or not receipt.is_file() or json.loads(receipt.read_text(encoding="utf-8")) != body:
            raise DataToolError("기존 복구 확인 기록이 다릅니다.")
    else:
        with receipt.open("x", encoding="utf-8") as f:
            json.dump(body, f, ensure_ascii=False, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        _flush_directory(root)
    # Recheck after receipt publication. An interruption during marker cleanup
    # can be retried from any surviving marker after the same exact checks.
    if verify_reconciled_prior(marker)["status"] != "PRIOR_SET_MATCH":
        raise DataToolError("복구 확인 중 원본이 변경되었습니다.")
    for entry in record["targets"].values():
        path = marker_path(entry["target"])
        if path.exists() or path.is_symlink():
            if read_intent(path) != record:
                raise DataToolError("복원 기록이 변경되었습니다.")
            path.unlink()
            _flush_directory(path.parent)
    return {"status": "PRIOR_SET_RELEASED", "restore_id": record["restore_id"],
            "receipt": str(receipt), "live_runtime_modified": False,
            "production_change_allowed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="read-only guard for configured runtime")
    parser.add_argument("--marker", type=Path, help="explicit interrupted restore marker")
    parser.add_argument("--recover-to", type=Path, help="new isolated recovery directory")
    parser.add_argument("--verify-prior", action="store_true", help="read-only exact prior-set comparison")
    parser.add_argument("--release-prior", action="store_true", help="release markers only after exact prior-set reconciliation")
    parser.add_argument("--expected-intent-hash", help="required explicit intent hash for release")
    parser.add_argument("--writers-stopped", action="store_true", help="confirm all servers, writers and restore processes are stopped")
    args = parser.parse_args()
    try:
        if sum(bool(x) for x in (args.check, args.recover_to, args.verify_prior, args.release_prior)) > 1:
            raise DataToolError("복구 작업은 한 가지씩 지정하세요.")
        if (args.expected_intent_hash or args.writers_stopped) and not args.release_prior:
            raise DataToolError("release 전용 옵션입니다.")
        if (args.verify_prior or args.release_prior or args.recover_to) and not args.marker:
            raise DataToolError("--marker is required")
        if args.check:
            if args.marker or args.recover_to:
                raise DataToolError("--check must be used alone")
            require_no_pending(holdings_db_path(), market_db_path(), simulation_db_path(),
                               tracking_db_path(), macro_db_path())
            print("Restore interruption guard: PASS")
        elif args.marker and args.verify_prior:
            result = verify_reconciled_prior(args.marker)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0 if result["status"] == "PRIOR_SET_MATCH" else 2
        elif args.marker and args.release_prior:
            print(json.dumps(release_reconciled_prior(args.marker,
                expected_intent_hash=args.expected_intent_hash,
                writers_stopped=args.writers_stopped), ensure_ascii=False, indent=2))
        elif args.marker and args.recover_to:
            print(json.dumps(recover_isolated(args.marker, args.recover_to), ensure_ascii=False, indent=2))
        elif args.marker:
            record = read_intent(args.marker)
            print(json.dumps({"status": "RESTORE_PENDING", "restore_id": record["restore_id"],
                              "domains": sorted(record["targets"]), "live_runtime_modified": False}, ensure_ascii=False))
        else:
            parser.error("--check or --marker required")
        return 0
    except (DataToolError, OSError) as exc:
        print("ERROR:", exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
