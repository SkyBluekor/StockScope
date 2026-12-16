from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.strategy.production_selection_policy import (
    DEFAULT_RUNTIME_DIR as DEFAULT_STRATEGY_SELECTION_RUNTIME_DIR,
    SELECTION_POLICY_CONTRACT_VERSION,
)
from tools.data.event_evidence_runtime import (
    inspect_event_evidence_store,
    validate_event_evidence_state,
)
from tools.data.restore_recovery import begin_restore_intent, finish_restore_intent, require_no_pending
from tools.data.research_runtime import validate_research_extension, restore_research_extension
from tools.data.paper_history_backup import verify as verify_paper_history
from app.prospective.paper_history import history_path
from tools.data.macro_runtime import (
    inspect_macro_store,
    validate_macro_db,
    validate_macro_state,
)
from tools.data.strategy_selection_runtime import (
    copy_strategy_selection_runtime,
    replace_strategy_selection_state,
    state_file_paths as strategy_selection_state_file_paths,
    validate_strategy_selection_runtime,
)

from tools.data.common import (
    BACKUP_FORMAT_VERSION,
    DataToolError,
    assert_replaceable,
    holdings_db_path,
    market_db_path,
    macro_db_path,
    simulation_db_path,
    tracking_db_path,
    secret_like_paths,
    sqlite_snapshot,
    utc_stamp,
    validate_holdings_db,
    validate_manifest_hash,
    validate_market_db,
    validate_simulation_db,
    validate_tracking_db,
)


def _load_manifest(backup_dir: Path) -> dict:
    manifest_path = backup_dir / "backup_manifest.json"
    if not manifest_path.is_file():
        raise DataToolError("backup_manifest.json이 없습니다.")
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise DataToolError("backup_manifest.json을 읽을 수 없습니다.") from exc
    if int(payload.get("format_version") or 0) != BACKUP_FORMAT_VERSION:
        raise DataToolError(
            f"지원하지 않는 backup format입니다: {payload.get('format_version')}"
        )
    return payload


def _prepare_restore_copy(
    source: Path,
    target: Path,
    *,
    validator,
) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f".{target.name}.restore.{uuid4().hex}.tmp")
    sqlite_snapshot(source, temp)
    validator(temp)
    return temp


def _force_typesafe_jev_network_off(path: Path) -> bool:
    if not path.is_file():
        return False
    with closing(sqlite3.connect(path)) as conn, conn:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='jev_typesafe_activation'"
        ).fetchone()
        if exists is None:
            return False
        conn.execute(
            "UPDATE jev_typesafe_activation SET enabled=0, allow_network=0"
        )
        return True


def restore_backup(
    backup_dir: Path,
    *,
    restore_market: bool = False,
    restore_simulation: bool = False,
    restore_tracking: bool = False,
    restore_macro: bool = False,
    restore_paper_history: bool = False,
    target_holdings: Path | None = None,
    target_market: Path | None = None,
    target_simulation: Path | None = None,
    target_tracking: Path | None = None,
    target_macro: Path | None = None,
    target_strategy_selection_runtime: Path | None = None,
    research_destination: Path | None = None,
) -> dict[str, object]:
    backup_dir = Path(backup_dir)
    if not backup_dir.is_dir():
        raise DataToolError(f"백업 디렉터리를 찾을 수 없습니다: {backup_dir}")

    blocked = secret_like_paths(backup_dir)
    if blocked:
        raise DataToolError(
            "백업 폴더에 민감 파일이 포함되어 복원을 차단했습니다: "
            + ", ".join(blocked)
        )

    manifest = _load_manifest(backup_dir)
    contents = dict(manifest.get("contents") or {})
    files = dict(manifest.get("files") or {})
    extensions = dict(manifest.get("extensions") or {})
    research_extension = extensions.get("master_p4_research_v1")
    paper_manifest=extensions.get("paper_history_v1")
    source_paper=None
    if restore_paper_history:
        if not (restore_simulation and restore_market):
            raise DataToolError("가상 성과 이력 복원은 --restore-simulation 및 --restore-market과 함께 지정하세요.")
        if not isinstance(paper_manifest,dict) or paper_manifest.get("present") is not True or paper_manifest.get("file")!="paper_history.sqlite3":
            raise DataToolError("백업에 가상 성과 이력이 없습니다.")
        source_paper=backup_dir/"paper_history.sqlite3"
        try:
            validate_manifest_hash(source_paper,dict(files.get("paper_history.sqlite3") or {}),"paper_history.sqlite3")
            if verify_paper_history(source_paper)!=paper_manifest.get("record_count"):
                raise ValueError("record count mismatch")
        except (OSError,ValueError,sqlite3.Error) as exc:
            raise DataToolError("가상 성과 이력 무결성 확인 실패: "+str(exc)) from exc
    if research_destination is not None and not restore_simulation:
        raise DataToolError("연구 복원은 --restore-simulation과 함께 지정하세요.")
    strategy_selection_manifest = dict(
        extensions.get("strategy_selection_v1") or {}
    )
    event_evidence_manifest = dict(
        extensions.get("event_evidence_v1") or {}
    )
    event_evidence_manifest_present = bool(event_evidence_manifest)
    macro_manifest = dict(extensions.get("macro_store_v1") or {})
    macro_manifest_present = bool(macro_manifest)

    if not contents.get("holdings_db"):
        raise DataToolError("백업에 holdings.db가 없습니다.")

    source_holdings = backup_dir / "holdings.db"
    if not source_holdings.is_file():
        raise DataToolError("백업 holdings.db 파일이 없습니다.")
    validate_manifest_hash(
        source_holdings,
        dict(files.get("holdings.db") or {}),
        "holdings.db",
    )
    validate_holdings_db(source_holdings)

    source_market: Path | None = None
    if restore_market:
        if not contents.get("market_history_db"):
            raise DataToolError(
                "이 백업에는 Market Store가 없습니다. --restore-market을 제거하세요."
            )
        source_market = backup_dir / "market_history.db"
        if not source_market.is_file():
            raise DataToolError("백업 market_history.db 파일이 없습니다.")
        validate_manifest_hash(
            source_market,
            dict(files.get("market_history.db") or {}),
            "market_history.db",
        )
        validate_market_db(source_market)

    source_simulation: Path | None = None
    source_event_evidence_state = inspect_event_evidence_store(None)
    if restore_simulation:
        if not contents.get("simulation_db"):
            raise DataToolError(
                "이 백업에는 Simulation DB가 없습니다. --restore-simulation을 제거하세요."
            )
        source_simulation = backup_dir / "simulation.db"
        if not source_simulation.is_file():
            raise DataToolError("백업 simulation.db 파일이 없습니다.")
        validate_manifest_hash(
            source_simulation,
            dict(files.get("simulation.db") or {}),
            "simulation.db",
        )
        validate_simulation_db(source_simulation)
        validate_research_extension(backup_dir, source_simulation, research_extension, files)
        if research_destination is not None and not (research_extension and research_extension["shadow_journal_included"]):
            raise DataToolError("복원할 별도 연구 journal이 백업에 없습니다.")
        source_event_evidence_state = inspect_event_evidence_store(
            source_simulation
        )
        if event_evidence_manifest_present:
            validate_event_evidence_state(
                event_evidence_manifest,
                source_event_evidence_state,
                label="backup manifest",
            )

        if strategy_selection_manifest:
            if (
                strategy_selection_manifest.get("contract_version")
                != SELECTION_POLICY_CONTRACT_VERSION
            ):
                raise DataToolError(
                    "지원하지 않는 Strategy Selection backup contract입니다."
                )
            if not strategy_selection_manifest.get(
                "paired_with_simulation_db", False
            ):
                raise DataToolError(
                    "Strategy Selection backup이 Simulation DB와 묶여 있지 않습니다."
                )

            runtime_present = bool(
                strategy_selection_manifest.get("runtime_present")
            )
            content_present = bool(
                contents.get("strategy_selection_runtime")
            )
            if runtime_present != content_present:
                raise DataToolError(
                    "Strategy Selection manifest와 contents 상태가 일치하지 않습니다."
                )

            source_selection = backup_dir / "strategy_selection"
            if runtime_present:
                if not source_selection.is_dir():
                    raise DataToolError(
                        "백업 Strategy Selection runtime 디렉터리가 없습니다."
                    )
                declared_files = {
                    str(item)
                    for item in (
                        strategy_selection_manifest.get("state_files") or []
                    )
                }
                actual_files = {
                    path.relative_to(source_selection).as_posix()
                    for path in strategy_selection_state_file_paths(
                        source_selection
                    )
                }
                if actual_files != declared_files:
                    raise DataToolError(
                        "Strategy Selection state file 집합이 manifest와 다릅니다."
                    )
                for relative in sorted(declared_files):
                    relative_path = Path(relative)
                    if (
                        relative_path.is_absolute()
                        or ".." in relative_path.parts
                    ):
                        raise DataToolError(
                            "Strategy Selection manifest에 안전하지 않은 경로가 있습니다."
                        )
                    source_path = source_selection / relative_path
                    validate_manifest_hash(
                        source_path,
                        dict(
                            files.get(
                                "strategy_selection/"
                                + relative_path.as_posix()
                            )
                            or {}
                        ),
                        "strategy_selection/" + relative_path.as_posix(),
                    )
                source_state = validate_strategy_selection_runtime(
                    source_selection,
                    simulation_db=source_simulation,
                )
                for key in (
                    "active_reference_present",
                    "policy_snapshot_count",
                    "resolved_policy_source",
                    "resolved_policy_id",
                ):
                    if source_state[key] != strategy_selection_manifest.get(
                        key
                    ):
                        raise DataToolError(
                            "Strategy Selection backup metadata가 실제 상태와 다릅니다: "
                            + key
                        )
            else:
                if strategy_selection_state_file_paths(source_selection):
                    raise DataToolError(
                        "Legacy fallback backup에 Strategy Selection state file이 존재합니다."
                    )

    source_tracking: Path | None = None
    if restore_tracking:
        if not contents.get("tracking_db"):
            raise DataToolError(
                "이 백업에는 Tracking DB가 없습니다. --restore-tracking을 제거하세요."
            )
        source_tracking = backup_dir / "recommendation_tracking.db"
        if not source_tracking.is_file():
            raise DataToolError("백업 recommendation_tracking.db 파일이 없습니다.")
        validate_manifest_hash(
            source_tracking,
            dict(files.get("recommendation_tracking.db") or {}),
            "recommendation_tracking.db",
        )
        validate_tracking_db(source_tracking)

    source_macro: Path | None = None
    source_macro_state = inspect_macro_store(None)
    if restore_macro:
        if not contents.get("macro_db"):
            raise DataToolError(
                "이 백업에는 Macro Store가 없습니다. --restore-macro를 제거하세요."
            )
        source_macro = backup_dir / "macro.db"
        if not source_macro.is_file():
            raise DataToolError("백업 macro.db 파일이 없습니다.")
        validate_manifest_hash(
            source_macro,
            dict(files.get("macro.db") or {}),
            "macro.db",
        )
        source_macro_state = validate_macro_db(source_macro)
        if macro_manifest_present:
            validate_macro_state(
                macro_manifest,
                source_macro_state,
                label="backup manifest",
            )

    holdings_target = Path(target_holdings or holdings_db_path())
    market_target = Path(target_market or market_db_path())
    simulation_target = Path(target_simulation or simulation_db_path())
    tracking_target = Path(target_tracking or tracking_db_path())
    macro_target = Path(target_macro or macro_db_path())
    strategy_selection_target = Path(
        target_strategy_selection_runtime
        or (
            DEFAULT_STRATEGY_SELECTION_RUNTIME_DIR
            if target_simulation is None
            else simulation_target.parent / "strategy_selection"
        )
    )
    restore_strategy_selection = bool(
        restore_simulation and strategy_selection_manifest
    )
    source_strategy_selection = (
        backup_dir / "strategy_selection"
        if restore_strategy_selection
        and strategy_selection_manifest.get("runtime_present")
        else None
    )

    targets: list[tuple[str, Path, Path, object]] = [
        ("holdings", source_holdings, holdings_target, validate_holdings_db)
    ]
    if restore_market and source_market is not None:
        targets.append(
            ("market", source_market, market_target, validate_market_db)
        )
    if restore_simulation and source_simulation is not None:
        targets.append(
            ("simulation", source_simulation, simulation_target, validate_simulation_db)
        )
    if restore_tracking and source_tracking is not None:
        targets.append(
            ("tracking", source_tracking, tracking_target, validate_tracking_db)
        )
    if restore_macro and source_macro is not None:
        targets.append(
            ("macro", source_macro, macro_target, validate_macro_db)
        )

    paper_target=None
    if source_paper is not None:
        paper_target=history_path(simulation_target,market_target)
        if paper_target.exists() or paper_target.is_symlink():
            raise DataToolError("기존 가상 성과 이력은 덮어쓰지 않습니다. 새 복원 환경을 선택하세요.")
        targets.append(("paper_history",source_paper,paper_target,verify_paper_history))

    destinations = [target.resolve() for _, _, target, _ in targets]
    if len(set(destinations)) != len(destinations):
        raise DataToolError("복원할 DB마다 별도 대상 파일이 필요합니다.")
    backup_root = backup_dir.resolve()
    if any(target == backup_root or target.is_relative_to(backup_root) for target in destinations):
        raise DataToolError("백업 폴더 안에는 운영 DB를 복원할 수 없습니다.")

    if research_destination is not None:
        research_destination = Path(research_destination)
        dest = research_destination.resolve()
        protected = [backup_dir.resolve(), strategy_selection_target.resolve(),
                     *(p.resolve() for p in (holdings_target, market_target, simulation_target, tracking_target, macro_target))]
        if (research_destination.exists() or research_destination.is_symlink()
                or any(dest == p or dest in p.parents or p in dest.parents for p in protected)):
            raise DataToolError("기존 경로와 겹치지 않는 새 연구 복원 폴더가 필요합니다.")

    require_no_pending(*(target for _, _, target, _ in targets))
    for _, _, target, _ in targets:
        assert_replaceable(target)

    stamp = utc_stamp()
    pre_restore: dict[str, Path | None] = {}
    existed_before: dict[str, bool] = {}
    temps: dict[str, Path] = {}

    strategy_selection_touched = False
    strategy_selection_result: dict[str, object] | None = None
    restored_event_evidence_state = inspect_event_evidence_store(None)
    restored_macro_state = inspect_macro_store(None)
    typesafe_network_forced_off = False
    research_result = {
        "status": "NOT_SELECTED" if research_extension and research_extension.get("shadow_journal_included")
                  else "NOT_INCLUDED" if research_extension is not None else "LEGACY_UNDECLARED",
        "destination": None, "record_count": None, "report_count": None,
        "production_change_allowed": False,
    }

    try:
        for label, _, target, validator in targets:
            existed = target.exists()
            existed_before[label] = existed
            if existed:
                backup_path = target.with_name(
                    f"{target.name}.pre_restore_{stamp}.bak"
                )
                if backup_path.exists():
                    raise DataToolError(
                        f"복원 전 안전 백업 경로가 이미 존재합니다: {backup_path}"
                    )
                sqlite_snapshot(target, backup_path)
                validator(backup_path)
                pre_restore[label] = backup_path
            else:
                pre_restore[label] = None

        if restore_strategy_selection:
            current_state = validate_strategy_selection_runtime(
                strategy_selection_target,
                simulation_db=(
                    simulation_target if simulation_target.is_file() else None
                ),
            )
            if current_state["runtime_present"]:
                backup_path = strategy_selection_target.with_name(
                    f"{strategy_selection_target.name}.pre_restore_{stamp}"
                )
                if backup_path.exists():
                    raise DataToolError(
                        "복원 전 Strategy Selection 안전 백업 경로가 이미 존재합니다: "
                        + str(backup_path)
                    )
                copy_strategy_selection_runtime(
                    strategy_selection_target,
                    backup_path,
                    simulation_db=(
                        simulation_target
                        if simulation_target.is_file()
                        else None
                    ),
                )
                pre_restore["strategy_selection"] = backup_path
            else:
                pre_restore["strategy_selection"] = None
            existed_before["strategy_selection"] = bool(
                current_state["runtime_present"]
            )

        for label, source, target, validator in targets:
            temps[label] = _prepare_restore_copy(
                source,
                target,
                validator=validator,
            )

        intent = begin_restore_intent(
            targets, pre_restore, temps,
            policy_target=strategy_selection_target if restore_strategy_selection else None,
            research_target=research_destination,
        )
        replaced: list[str] = []
        try:
            for label, _, target, validator in targets:
                os.replace(temps[label], target)
                replaced.append(label)
                validator(target)

            if restore_strategy_selection:
                strategy_selection_touched = True
                strategy_selection_result = replace_strategy_selection_state(
                    source_strategy_selection,
                    strategy_selection_target,
                    simulation_db=simulation_target,
                )

            if restore_simulation:
                typesafe_network_forced_off = _force_typesafe_jev_network_off(
                    simulation_target
                )
                restored_event_evidence_state = inspect_event_evidence_store(
                    simulation_target
                )
                validate_event_evidence_state(
                    source_event_evidence_state,
                    restored_event_evidence_state,
                    label="restore",
                )
            if restore_macro:
                restored_macro_state = validate_macro_db(macro_target)
                validate_macro_state(
                    source_macro_state,
                    restored_macro_state,
                    label="restore",
                )
            if restore_simulation:
                validate_research_extension(backup_dir, simulation_target, research_extension, files)
                if research_destination is not None:
                    research_result = restore_research_extension(
                        backup_dir, simulation_target, research_extension, files, research_destination,
                    )
        except Exception as restore_error:
            selection_rollback_error: Exception | None = None
            if restore_strategy_selection and strategy_selection_touched:
                safe_selection = pre_restore.get("strategy_selection")
                try:
                    replace_strategy_selection_state(
                        safe_selection,
                        strategy_selection_target,
                        simulation_db=(
                            simulation_target
                            if simulation_target.is_file()
                            else None
                        ),
                    )
                except Exception as exc:
                    selection_rollback_error = exc

            for label, _, target, validator in reversed(targets):
                if label not in replaced:
                    continue
                safe = pre_restore.get(label)
                if safe is not None and safe.exists():
                    rollback_temp = _prepare_restore_copy(
                        safe,
                        target,
                        validator=validator,
                    )
                    os.replace(rollback_temp, target)
                    validator(target)
                elif not existed_before.get(label, False) and target.exists():
                    target.unlink()

            if selection_rollback_error is not None:
                raise DataToolError(
                    "Strategy Selection 복원 실패 후 기존 상태 원복에도 실패했습니다: "
                    + str(selection_rollback_error)
                ) from restore_error
            finish_restore_intent(intent)
            raise

        finish_restore_intent(intent)
        identity_manifest = dict(extensions.get("input_identity_v1") or {})
        horizon_manifest = dict(extensions.get("horizon_context_v1") or {})
        feedback_manifest = dict(extensions.get("feedback_v1") or {})
        prospective_manifest = dict(
            extensions.get("prospective_evaluation_v1") or {}
        )
        jev_shadow_manifest = dict(
            extensions.get("jev_shadow_v1") or {}
        )
        jev_evaluation_manifest = dict(
            extensions.get("jev_evaluation_v1") or {}
        )
        jev_typesafe_manifest = dict(
            extensions.get("jev_typesafe_v2") or {}
        )
        jev_typesafe_evaluation_manifest = dict(
            extensions.get("jev_typesafe_evaluation_v2") or {}
        )
        holding_decision_manifest = dict(
            extensions.get("holding_decision_v1") or {}
        )
        holding_recovery_manifest = dict(
            extensions.get("holding_recovery_v1") or {}
        )
        holding_watch_manifest = dict(
            extensions.get("holding_watch_v1") or {}
        )
        event_evidence_result_source = (
            source_event_evidence_state
            if restore_simulation
            else event_evidence_manifest
        )
        macro_result_source = (
            source_macro_state
            if restore_macro
            else macro_manifest
        )
        revision_identity_restored = bool(
            identity_manifest.get("revision_identity_metadata")
        )
        explicit_proof_restored = bool(
            identity_manifest.get("explicit_proof_store")
        )
        generation_restored = bool(
            restore_market and identity_manifest.get("market_generation_store")
        )
        validation_proof_restored = bool(
            restore_simulation
            and identity_manifest.get("validation_input_proof_store")
        )

        return {
            "holdings_db": str(holdings_target),
            "market_history_db": (
                str(market_target) if restore_market else None
            ),
            "simulation_db": (
                str(simulation_target) if restore_simulation else None
            ),
            "tracking_db": (
                str(tracking_target) if restore_tracking else None
            ),
            "macro_db": (
                str(macro_target) if restore_macro else None
            ),
            "strategy_selection_runtime": (
                str(strategy_selection_target)
                if restore_strategy_selection
                else None
            ),
            "research": research_result,
            "paper_history": {"status":"RESTORED" if paper_target is not None else "NOT_SELECTED",
                              "path":str(paper_target) if paper_target is not None else None,
                              "record_count":paper_manifest.get("record_count") if paper_target is not None else None},
            "pre_restore_backups": {
                key: (str(value) if value else None)
                for key, value in pre_restore.items()
            },
            "input_identity": {
                "revision_identity_metadata_restored": revision_identity_restored,
                "explicit_proof_store_restored": explicit_proof_restored,
                "market_generation_store_restored": generation_restored,
                "validation_input_proof_store_restored": validation_proof_restored,
                "current_identity_verification_capability_restored": (
                    revision_identity_restored and generation_restored
                ),
            },
            "horizon_context": {
                "analysis_context_store_restored": bool(
                    horizon_manifest.get("analysis_context_store")
                ),
                "management_plan_context_store_restored": bool(
                    horizon_manifest.get("management_plan_context_store")
                ),
                "validation_context_store_restored": bool(
                    restore_simulation
                    and horizon_manifest.get("validation_context_store")
                ),
                "execution_context_store_restored": bool(
                    restore_simulation
                    and horizon_manifest.get("execution_context_store")
                ),
                "numeric_policy_approved": bool(
                    horizon_manifest.get("numeric_policy_approved")
                ),
            },
            "feedback": {
                "schema_version": feedback_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    feedback_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and feedback_manifest.get("restorable")
                ),
                "tables": list(feedback_manifest.get("tables") or []),
            },
            "prospective_evaluation": {
                "schema_version": prospective_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    prospective_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and prospective_manifest.get("restorable")
                ),
                "tables": list(prospective_manifest.get("tables") or []),
            },
            "jev_shadow": {
                "schema_version": jev_shadow_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    jev_shadow_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and jev_shadow_manifest.get("restorable")
                ),
                "tables": list(jev_shadow_manifest.get("tables") or []),
                "secret_values_restored": False,
            },
            "jev_evaluation": {
                "schema_version": jev_evaluation_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    jev_evaluation_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and jev_evaluation_manifest.get("restorable")
                ),
                "tables": list(
                    jev_evaluation_manifest.get("tables") or []
                ),
                "secret_values_restored": False,
            },
            "jev_typesafe": {
                "schema_version": jev_typesafe_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    jev_typesafe_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and jev_typesafe_manifest.get("restorable")
                ),
                "tables": list(jev_typesafe_manifest.get("tables") or []),
                "secret_values_restored": False,
                "network_forced_off": bool(
                    restore_simulation and typesafe_network_forced_off
                ),
            },
            "jev_typesafe_evaluation": {
                "schema_version": jev_typesafe_evaluation_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    jev_typesafe_evaluation_manifest.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and jev_typesafe_evaluation_manifest.get("restorable")
                ),
                "tables": list(
                    jev_typesafe_evaluation_manifest.get("tables") or []
                ),
                "secret_values_restored": False,
            },
            "holding_decision": {
                "schema_version": holding_decision_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    holding_decision_manifest.get("present")
                ),
                "store_restored": bool(
                    holding_decision_manifest.get("restorable")
                ),
                "tables": list(holding_decision_manifest.get("tables") or []),
            },
            "holding_recovery": {
                "schema_version": holding_recovery_manifest.get("schema_version"),
                "store_present_in_backup": bool(
                    holding_recovery_manifest.get("present")
                ),
                "store_restored": bool(
                    holding_recovery_manifest.get("restorable")
                ),
                "tables": list(holding_recovery_manifest.get("tables") or []),
            },
            "strategy_selection": {
                "contract_version": strategy_selection_manifest.get(
                    "contract_version"
                ),
                "store_present_in_backup": bool(
                    strategy_selection_manifest.get("runtime_present")
                ),
                "store_restored": bool(restore_strategy_selection),
                "active_reference_present": (
                    bool(
                        strategy_selection_result.get(
                            "active_reference_present"
                        )
                    )
                    if strategy_selection_result is not None
                    else False
                ),
                "policy_snapshot_count": (
                    int(
                        strategy_selection_result.get(
                            "policy_snapshot_count", 0
                        )
                    )
                    if strategy_selection_result is not None
                    else 0
                ),
                "resolved_policy_source": (
                    strategy_selection_result.get(
                        "resolved_policy_source"
                    )
                    if strategy_selection_result is not None
                    else None
                ),
                "resolved_policy_id": (
                    strategy_selection_result.get("resolved_policy_id")
                    if strategy_selection_result is not None
                    else None
                ),
            },
            "holding_watch": {
                "schema_version": holding_watch_manifest.get("schema_version"),
                "policy_contract_version": holding_watch_manifest.get(
                    "policy_contract_version"
                ),
                "store_present_in_backup": bool(
                    holding_watch_manifest.get("present")
                ),
                "store_restored": bool(
                    holding_watch_manifest.get("restorable")
                ),
                "tables": list(holding_watch_manifest.get("tables") or []),
                "live_quote_replay_performed": False,
            },
            "event_evidence": {
                "manifest_present": event_evidence_manifest_present,
                "schema_version": event_evidence_result_source.get(
                    "schema_version"
                ),
                "store_present_in_backup": bool(
                    event_evidence_result_source.get("present")
                ),
                "store_restored": bool(
                    restore_simulation
                    and restored_event_evidence_state.get("restorable")
                ),
                "tables": list(
                    event_evidence_result_source.get("tables") or []
                ),
                "counts": dict(
                    event_evidence_result_source.get("counts") or {}
                ),
                "prediction_enabled": bool(
                    event_evidence_result_source.get(
                        "prediction_enabled", False
                    )
                ),
            },
            "macro_store": {
                "manifest_present": macro_manifest_present,
                "schema_version": macro_result_source.get("schema_version"),
                "store_present_in_backup": bool(
                    macro_result_source.get("present")
                ),
                "store_restored": bool(
                    restore_macro
                    and restored_macro_state.get("restorable")
                ),
                "tables": list(macro_result_source.get("tables") or []),
                "counts": dict(macro_result_source.get("counts") or {}),
            },
        }
    finally:
        for temp in temps.values():
            if temp.exists():
                try:
                    temp.unlink()
                except OSError:
                    pass


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="StockScope 백업을 검증한 뒤 안전하게 복원합니다."
    )
    parser.add_argument("backup_dir", type=Path)
    parser.add_argument(
        "--restore-market",
        action="store_true",
        help="백업에 포함된 market_history.db도 복원합니다.",
    )
    parser.add_argument(
        "--restore-simulation",
        action="store_true",
        help="백업에 포함된 simulation.db도 복원합니다.",
    )
    parser.add_argument(
        "--restore-tracking",
        action="store_true",
        help="백업에 포함된 recommendation_tracking.db도 복원합니다.",
    )
    parser.add_argument(
        "--restore-macro",
        action="store_true",
        help="백업에 포함된 macro.db도 복원합니다.",
    )
    parser.add_argument("--restore-paper-history",action="store_true",
                        help="가상 성과 이력 복원 (시장·시뮬레이션 복원 동시 지정, 기존 이력 덮어쓰기 금지)")
    parser.add_argument("--research-destination", type=Path,
                        help="새 격리 연구 복원 폴더 (--restore-simulation 필요, 기존 경로 덮어쓰기 금지)")
    return parser


def main() -> int:
    args = build_parser().parse_args()
    try:
        result = restore_backup(
            args.backup_dir,
            restore_market=args.restore_market,
            restore_simulation=args.restore_simulation,
            restore_tracking=args.restore_tracking,
            restore_macro=args.restore_macro,
            restore_paper_history=args.restore_paper_history,
            research_destination=args.research_destination,
        )
        print("=" * 78)
        print("STOCKSCOPE RESTORE")
        print("=" * 78)
        print("Manifest          PASS")
        print("Backup Hash       PASS")
        print("Integrity         PASS")
        print("Foreign Keys      PASS")
        print("Domain Check      PASS")
        print("Holdings Restore  PASS")
        print("Market Restore    " + ("PASS" if args.restore_market else "SKIPPED"))
        print("Simulation Restore " + ("PASS" if args.restore_simulation else "SKIPPED"))
        print("Tracking Restore   " + ("PASS" if args.restore_tracking else "SKIPPED"))
        print("Macro Restore      " + ("PASS" if args.restore_macro else "SKIPPED"))
        print("P4 Research       " + result["research"]["status"])
        print("Paper History     " + result["paper_history"]["status"])
        print("")
        for label, path in result["pre_restore_backups"].items():
            if path:
                print(f"Pre-restore {label} backup:", path)
        return 0
    except DataToolError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
