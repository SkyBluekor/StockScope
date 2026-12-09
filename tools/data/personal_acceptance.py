"""One local acceptance session using existing read-only tools.

Only local report files are created; no update, backup, migration, server start,
or policy activation. Operator confirmation is not a process-wide writer lock.
The shareable summary is a strict field projection, not the raw report.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = "STOCKSCOPE_PERSONAL_ACCEPTANCE_V1"
FIXED_STUDY_ARGS = (
    "--end", "2026-12-04", "--days", "120", "--warmup", "120",
    "--per-market", "10", "--holding-periods", "5", "10", "20",
    "--cost-pct", "0.3", "--sample-seed", "20261207",
    "--exclude-legacy-prefix", "5", "--include-prospective", "--diagnostics",
)


def _run(command):
    return subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                          encoding="utf-8", errors="replace",
                          env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
                          check=False)


def _write(path, value):
    with path.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")


def _pick(data, keys):
    return {key: data[key] for key in keys if key in data}


def research_summary(report):
    result = _pick(report, ("status", "reason", "as_of", "network_requests",
                            "db_writes", "production_decision_approved", "policy_activation"))
    calendar = report.get("calendar") or {}
    result["calendar"] = _pick(calendar, ("status", "markets_aligned", "common_session_count"))
    result["calendar"]["unresolved"] = {
        k: len(v) for k, v in (calendar.get("unresolved") or {}).items()
    }
    result["calendar"]["conflict_count"] = len(calendar.get("conflicts") or [])
    preflight = report.get("preflight") or {}
    result["sample_count"] = len((preflight.get("sample") or {}).get("selected") or [])
    result["scenarios"] = []
    for arm in report.get("scenario_reports") or []:
        rows = []
        for row in arm.get("strategy_results") or []:
            diag = row.get("loss_diagnostics") or {}
            context = row.get("market_close_context") or {}
            rows.append({
                **_pick(row, ("strategy", "status", "signals", "risk_blocked_signals",
                              "simulated_trades", "end_of_data_censored", "closed_metrics",
                              "worst_single_stock_engine_mtm_mdd_pct")),
                "loss_aggregate": diag.get("aggregate"),
                "loss_by_exit_regime_timing": diag.get("groups"),
                "market_close_context": _pick(context, ("status", "closed_trade_count",
                    "missing_count", "missing_reasons", "aggregate", "by_market_regime", "limitations")),
                "flat_cash_trade_context": row.get("flat_cash_trade_context"),
            })
        result["scenarios"].append({
            "configured_holding_days": (arm.get("assumptions") or {}).get("max_holding_days_research_only"),
            "strategy_results": rows,
        })
    result["limitations"] = report.get("limitations", [])
    return result


def collect(output: Path, *, run=_run) -> dict:
    summary = {"contract": CONTRACT, "status": "HOLD", "ui_acceptance": "NOT_PERFORMED",
               "writers_stopped": "OPERATOR_ATTESTED_NOT_LOCKED", "research": None,
               "production_activation": False}
    sha = run(["git", "rev-parse", "HEAD"])
    dirty = run(["git", "status", "--porcelain", "--untracked-files=no"])
    if sha.returncode or dirty.returncode or dirty.stdout.strip():
        summary["reason"] = "CHECKOUT_UNVERIFIED_OR_TRACKED_CHANGES"
        return summary
    summary["commit"] = sha.stdout.strip()
    for name, command in (
        ("restore_guard", [sys.executable, "-m", "tools.data.restore_recovery", "--check"]),
        ("doctor", [sys.executable, "-m", "tools.data.doctor", "--json"]),
    ):
        outcome = run(command)
        (output / (name + ".log")).write_text(outcome.stdout + "\n" + outcome.stderr, encoding="utf-8")
        summary[name] = {"exit_code": outcome.returncode}
        if outcome.returncode:
            summary["reason"] = name.upper() + "_FAILED"
            return summary
        if name == "doctor":
            try:
                data = json.loads(outcome.stdout)
                state = data["summary"]["result"]
                summary[name].update({"result": state,
                    "read_only_preserved": data.get("read_only_preserved"),
                    "market_latest_confirmed": _pick(data.get("market_latest_confirmed") or {}, ("KOSPI", "KOSDAQ")),
                    "holdings": (data.get("holdings") or {}).get("status"),
                    "market_store": (data.get("market_store") or {}).get("status"),
                })
                if (state not in {"READY", "READY_WITH_DATA_GAPS", "READY_WITH_PARTIAL_CHARTS"}
                        or data.get("read_only_preserved") is not True
                        or summary[name]["holdings"] != "PASS"
                        or summary[name]["market_store"] != "PASS"):
                    summary["reason"] = "DOCTOR_NOT_READY"
                    return summary
            except (ValueError, KeyError, TypeError):
                summary["reason"] = "DOCTOR_INVALID_REPORT"
                return summary
    report_path = output / "strategy-diagnostics.json"
    outcome = run([sys.executable, "-m", "tools.data.analyze_strategy01_existing10",
                   *FIXED_STUDY_ARGS, "--output", str(report_path)])
    (output / "research.log").write_text(outcome.stdout + "\n" + outcome.stderr, encoding="utf-8")
    summary["research_exit_code"] = outcome.returncode
    if not report_path.is_file():
        summary["reason"] = "RESEARCH_REPORT_NOT_CREATED"
        return summary
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
        summary["research"] = research_summary(report)
    except (ValueError, OSError, KeyError, TypeError):
        summary["reason"] = "INVALID_RESEARCH_REPORT"
        return summary
    if (outcome.returncode == 0 and report.get("status") == "GROUPED_DESCRIPTIVE_ONLY"
            and report.get("db_writes") == 0 and report.get("network_requests") == 0
            and report.get("production_decision_approved") is False
            and report.get("policy_activation") is False):
        summary["status"] = "READONLY_EVIDENCE_COLLECTED"
        summary["reason"] = "USER_UI_AND_POLICY_ACCEPTANCE_PENDING"
    else:
        summary["reason"] = "RESEARCH_HOLD"
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--writers-stopped", action="store_true",
                        help="Confirm server, scheduled collection, restore and sync writers stopped")
    args = parser.parse_args()
    if not args.writers_stopped:
        parser.error("Stop all writers first, then explicitly pass --writers-stopped")
    base = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    output = Path(tempfile.mkdtemp(prefix="StockScope-Acceptance-", dir=base)).resolve()
    summary = collect(output)
    _write(output / "share-summary.json", summary)
    print(json.dumps({"status": summary["status"], "reason": summary["reason"],
                      "share_summary": str(output / "share-summary.json")}, ensure_ascii=False))
    return 0 if summary["status"] == "READONLY_EVIDENCE_COLLECTED" else 2


if __name__ == "__main__":
    raise SystemExit(main())
