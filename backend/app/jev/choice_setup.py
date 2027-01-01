"""Local opt-in for first-party Jev notes, independent of market-data review."""
from __future__ import annotations

from contextlib import closing
import os
from pathlib import Path
import sqlite3
from threading import Lock
from uuid import uuid4

from dotenv import dotenv_values

from app.core.config import PROJECT_ROOT
from .stock_choice_authored_b4 import TABLE, MODEL_REGISTRY, migrate_authored_b4
from .stock_choice_catalog import (
    StockChoiceCatalog, StockChoiceStorageError, _connect, migrate_stock_choice, daily_limit, today_start, daily_token_limit, daily_token_reservation,
)
from .typesafe_provider import load_typesafe_jev_api_key

FLAG = "STOCKSCOPE_JEV_B4_LOCAL_AUTHORED"
_setup_lock = Lock()


def _override() -> bool | None:
    raw = os.getenv(FLAG)
    if raw is None:
        raw = dotenv_values(PROJECT_ROOT / ".env", encoding="utf-8-sig").get(FLAG)
    if raw is None or not raw.strip():
        return None
    return raw.strip() == "1"


def _storage(path: Path) -> tuple[str, bool]:
    try:
        with closing(_connect(path, readonly=True)) as db:
            tables = {row["name"] for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"prospective_capture_run", "prospective_recommendation_sample"} <= tables:
                return "CHOICE_PROSPECTIVE_SCHEMA_REQUIRED", False
            StockChoiceCatalog._ready(db)
            if TABLE not in tables:
                return "CHOICE_B4_MIGRATION_REQUIRED", False
            active = db.execute("SELECT value FROM jev_stock_choice_schema_meta "
                                "WHERE key='local_authored_enabled'").fetchone()
            return "READY", bool(active and active["value"] == "1")
    except StockChoiceStorageError as exc:
        return exc.code, False
    except sqlite3.Error:
        return "CHOICE_DB_UNAVAILABLE", False


def enabled(path: Path) -> bool:
    override = _override()
    return override if override is not None else _storage(path)[1]


def review_activity(path: Path) -> dict | None:
    # A reservation does not prove provider execution or billing. Never expose notes or keys.
    try:
        with closing(_connect(path, readonly=True)) as db:
            row = db.execute("""
                SELECT COUNT(*) AS requests, COUNT(CASE WHEN status='VALID' THEN 1 END) AS successes,
                       MAX(CASE WHEN status='VALID' THEN completed_at END) AS last_success,
                       MAX(requested_at) AS last_request,
                       COUNT(CASE WHEN requested_at >= ? THEN 1 END) AS today,
                       SUM(CASE WHEN status='VALID' AND json_valid(usage_json) THEN
                           json_extract(usage_json, '$.input_tokens') + json_extract(usage_json, '$.output_tokens') END) AS tokens,
                       (SELECT error_code FROM jev_stock_choice_review ORDER BY requested_at DESC,rowid DESC LIMIT 1) AS last_error,
                       (SELECT status FROM jev_stock_choice_review ORDER BY requested_at DESC,rowid DESC LIMIT 1) AS last_status
                FROM jev_stock_choice_review
            """, (today_start(),)).fetchone()
            return dict(row, daily_limit=daily_limit(), token_limit=daily_token_limit(), token_reserved=daily_token_reservation(db))
    except (sqlite3.Error, StockChoiceStorageError):
        return None


def setup_status(path: Path) -> dict[str, object]:
    storage, opted_in = _storage(path)
    override = _override()
    configured = bool(load_typesafe_jev_api_key())
    on = override if override is not None else opted_in
    model, deadline = (MODEL_REGISTRY.verification() if configured and on and storage == "READY"
                       else (None, None))
    return {"key_configured": configured, "storage": storage, "enabled": on,
            "managed": override is not None, "model": model, "model_expires_at": deadline,
            "activity": review_activity(path) if storage == "READY" else None,
            "paid_model_calls": 0}


def _backup(path: Path) -> None:
    # Single consistent SQLite snapshot, including committed WAL contents.
    backup = path.with_name(f"{path.stem}.pre-jev-{uuid4().hex}.sqlite3")
    with closing(_connect(path, readonly=True)) as source:
        backup.touch(mode=0o600, exist_ok=False)
        try:
            with closing(sqlite3.connect(backup)) as target:
                source.backup(target)
                if target.execute("PRAGMA quick_check").fetchone() != ("ok",):
                    raise StockChoiceStorageError("CHOICE_BACKUP_FAILED")
        except Exception:
            backup.unlink(missing_ok=True)
            raise


def configure(path: Path, turn_on: bool) -> dict[str, object]:
    """Called only by the explicit local settings action. No provider calls."""
    with _setup_lock:
        status = setup_status(path)
        if status["managed"] and turn_on != status["enabled"]:
            raise StockChoiceStorageError("B4_MANAGED_SETTING")
        if turn_on and not status["key_configured"]:
            raise StockChoiceStorageError("JEV_API_KEY_MISSING")
        try:
            if turn_on and status["storage"] in {"CHOICE_MIGRATION_REQUIRED", "CHOICE_B4_MIGRATION_REQUIRED"}:
                _backup(path)
                migrate_stock_choice(path)
                migrate_authored_b4(path)
                status = setup_status(path)
            if status["storage"] != "READY":
                raise StockChoiceStorageError(str(status["storage"]))
            if not status["managed"]:
                with closing(_connect(path)) as db, db:
                    db.execute("INSERT OR REPLACE INTO jev_stock_choice_schema_meta(key,value) "
                               "VALUES('local_authored_enabled',?)", ("1" if turn_on else "0",))
            if not turn_on:
                MODEL_REGISTRY.invalidate()
        except (sqlite3.Error, OSError) as exc:
            raise StockChoiceStorageError("CHOICE_SETUP_FAILED") from exc
        return setup_status(path)
