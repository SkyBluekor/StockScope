from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from tools.dev.check_isolated_checkout import check_isolated_checkout, IsolationError
from tools.data.personal_acceptance import collect, research_summary, FIXED_STUDY_ARGS


def roots(tmp_path):
    dev = tmp_path / "dev"
    personal = tmp_path / "personal"
    (dev / "backend" / "runtime").mkdir(parents=True)
    (personal / "backend" / "runtime").mkdir(parents=True)
    return dev, personal


def test_isolation_accepts_separate_and_rejects_overlapping(tmp_path):
    dev, personal = roots(tmp_path)
    (dev / "backend" / "runtime" / "separate.db").write_bytes(b"dev")
    check_isolated_checkout(dev, personal)
    with pytest.raises(IsolationError, match="separate directories"):
        check_isolated_checkout(dev, dev)
    nested = dev / "nested"
    (nested / "backend").mkdir(parents=True)
    with pytest.raises(IsolationError, match="separate directories"):
        check_isolated_checkout(dev, nested)


def test_isolation_rejects_shared_hardlink(tmp_path):
    dev, personal = roots(tmp_path)
    original = personal / "backend" / "runtime" / "original.db"
    original.write_bytes(b"untouched")
    try:
        os.link(original, dev / "backend" / "runtime" / "shared.db")
    except OSError:
        pytest.skip("filesystem does not support hard links")
    with pytest.raises(IsolationError, match="hard-linked"):
        check_isolated_checkout(dev, personal)
    assert original.read_bytes() == b"untouched"


def test_isolation_rejects_redirected_runtime(tmp_path):
    dev, personal = roots(tmp_path)
    target = dev / "backend" / "runtime"
    target.rmdir()
    try:
        target.symlink_to(personal / "backend" / "runtime", target_is_directory=True)
    except OSError:
        pytest.skip("directory symlink unavailable")
    with pytest.raises(IsolationError, match="redirected"):
        check_isolated_checkout(dev, personal)


def test_research_projection_excludes_raw_symbol_and_worst_trade_details():
    row={"strategy":"trend_following","loss_diagnostics":{
        "aggregate":{"closed_trades":1},
        "groups":{"exit_reason":[{"group":"STOP","closed_trades":1}]},
        "by_symbol":[{"code":"PRIVATE_SYMBOL"}],
        "worst_losing_trades":[{"code":"PRIVATE_SYMBOL"}]},
        "market_close_context":{"aggregate":{"paired_count":1}}}
    summary=research_summary({"status":"GROUPED_DESCRIPTIVE_ONLY","preflight":{
        "sample":{"selected":[{"code":"PRIVATE_SYMBOL"}]}},
        "scenario_reports":[{"strategy_results":[row]}]})
    assert summary["sample_count"] == 1
    assert "PRIVATE_SYMBOL" not in json.dumps(summary)
    assert summary["scenarios"][0]["strategy_results"][0]["market_close_context"]["aggregate"]["paired_count"]==1


def test_acceptance_stops_after_restore_guard_failure(tmp_path):
    calls=[]
    def run(command):
        calls.append(command)
        if command[:2]==["git","rev-parse"]:
            return subprocess.CompletedProcess(command,0,"sha","")
        if command[:2]==["git","status"]:
            return subprocess.CompletedProcess(command,0,"","")
        return subprocess.CompletedProcess(command,1,"","pending")
    result=collect(tmp_path,run=run)
    assert result["status"]=="HOLD"
    assert result["reason"]=="RESTORE_GUARD_FAILED"
    assert len(calls)==3
    assert not (tmp_path/"strategy-diagnostics.json").exists()


def test_acceptance_collects_fixed_research_without_approving_ui(tmp_path):
    calls=[]
    def run(command):
        calls.append(command)
        if command[:2]==["git","rev-parse"]:
            return subprocess.CompletedProcess(command,0,"sha","")
        if command[:2]==["git","status"]:
            return subprocess.CompletedProcess(command,0,"","")
        if "tools.data.doctor" in command:
            return subprocess.CompletedProcess(command,0,json.dumps({
                "summary":{"result":"READY"}, "read_only_preserved":True,
                "holdings":{"status":"PASS"}, "market_store":{"status":"PASS"}}),"")
        if "tools.data.analyze_strategy01_existing10" in command:
            assert tuple(command[3:-2])==FIXED_STUDY_ARGS
            Path(command[-1]).write_text(json.dumps({"status":"GROUPED_DESCRIPTIVE_ONLY",
                "db_writes":0,"network_requests":0,"production_decision_approved":False,
                "policy_activation":False}),encoding="utf-8")
        return subprocess.CompletedProcess(command,0,"","")
    result=collect(tmp_path,run=run)
    assert result["status"]=="READONLY_EVIDENCE_COLLECTED"
    assert result["ui_acceptance"]=="NOT_PERFORMED"
    assert not result["production_activation"]
    assert len(calls)==5
