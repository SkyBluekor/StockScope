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
