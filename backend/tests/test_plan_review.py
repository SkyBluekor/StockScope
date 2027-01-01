from decimal import Decimal as D
import pytest
from app.holdings.plan_review import review, history, tick
from app.holdings.kis_sync import KisAccountSyncService
from .test_holdings_decision_support_vnp3s1 import _env, _rev, _apply, HoldingDecisionSupportService


def setup_review(tmp_path):
    cat, _, opened, market = _env(tmp_path)
    pid = opened.position.id
    r = _rev(cat, opened.stock_id, 'a', '90')
    _apply(cat, market, pid, r.id)
    def call(price=100, **kwargs):
        engine = HoldingDecisionSupportService(cat, market_store_db=market)
        return review(engine, KisAccountSyncService(cat), pid,
                      observer=lambda *_: (D(price), {'status': 'CLOSE'}), **kwargs)
    return cat, opened, call


def test_raise_and_undo(tmp_path):
    cat, opened, call = setup_review(tmp_path)
    _rev(cat, opened.stock_id, 'b', '95')
    record = call()
    assert record['applied'] and record['version'] == 2, record['reason']
    assert not call()['applied']
    pending = call(restore=record['undo'])
    assert pending['approval'] and not pending['applied']
    approved = call(restore=record['undo'], approval=pending['approval'])
    assert approved['applied'] and approved['version'] == 3
    with pytest.raises(ValueError):
        call(restore=record['undo'], approval=pending['approval'])
    with cat.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM holding_management_plan WHERE status='ACTIVE'").fetchone()[0] == 1
    assert history(cat, opened.position.id)[0]['plan_id'] == approved['plan_id']


def test_breach_blocks_relaxation(tmp_path):
    cat, opened, call = setup_review(tmp_path)
    _rev(cat, opened.stock_id, 'b', '85')
    pending = call()
    assert pending['approval'], pending['reason']
    with pytest.raises(ValueError):
        call(89, approval=pending['approval'])
    assert not call(89)['approval']
    assert tick(D("21600.7")) == 21650


def test_recovery_does_not_erase_stop_and_mismatch_preserves_plan(tmp_path):
    cat, opened, call = setup_review(tmp_path)
    _rev(cat, opened.stock_id, "b", "85")
    assert call(89)["breached"]
    later = call()
    assert not later["approval"] and "이탈 기록" in later["reason"]
    class Changed:
        def matches_position(self, *_):
            return False
    srv = HoldingDecisionSupportService(cat, market_store_db=cat.db_path.with_name("market.db"))
    result = review(srv, Changed(), opened.position.id)
    assert not result["applied"] and result["version"] == 1 and "잔고 불일치" in result["reason"]


def test_costs_and_missing_live_history(tmp_path):
    cat, opened, call = setup_review(tmp_path)
    _rev(cat, opened.stock_id, "b", "95")
    srv = HoldingDecisionSupportService(cat, market_store_db=cat.db_path.with_name("market.db"))
    result = review(srv, KisAccountSyncService(cat), opened.position.id, fee=D("0.3"),
                    observer=lambda *_: (D(100), {"transport":"REST", "signal":None}))
    assert not result["applied"] and D(result["before"]["at_stop"]) == D("-103")


def test_plan_comparison_requires_completed_sessions_and_next_open(tmp_path):
    from tests.test_screen_study import history as fixture_history
    from app.holdings.plan_review import compare_plans
    path = tmp_path / "m.db"
    dates = fixture_history(path)
    record = {"time":"2026-11-02T11:19:00+09:00","quantity":"2","average":"100","fee":"0.3",
              "applied":True,"before":{"levels":["80","120"]},"candidate":{"levels":["95","110"]}}
    assert not compare_plans(path,"KOSPI","000000",record,dates[5],10)
    result = compare_plans(path,"KOSPI","000000",record,dates[6],10)
    assert len(result)==1 and D(result[0]["new"]["pnl"]) == D("-0.8")
    assert result[0]["old"] == result[0]["new"] == result[0]["hold"]


def test_stop_breach_persists_after_plan_version_change(tmp_path):
    cat, opened, call = setup_review(tmp_path)
    assert call(89)["breached"]
    _rev(cat, opened.stock_id, "b", "95")
    raised = call()
    assert raised["applied"] and raised["version"] == 2, raised["reason"]
    _rev(cat, opened.stock_id, "c", "85")
    later = call()
    assert not later["applied"] and not later["approval"] and "이탈 기록" in later["reason"]
