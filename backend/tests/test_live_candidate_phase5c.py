from types import SimpleNamespace
from datetime import date
import pytest
from app.market import live_candidate as module


def test_target_engine_keeps_original_risk_and_restores_history(monkeypatch):
    match = SimpleNamespace(eligible=True,score=70)
    other = SimpleNamespace(eligible=True,score=80)
    snapshot = {"evaluations":{"breakout":match,"pullback":other},"risk_gate_active":False}
    monkeypatch.setattr(module.BacktestEngine,"_signal_snapshot",lambda self,**kw:snapshot)
    engine = module.TargetedCurrentEngine()
    engine.target_strategy = "breakout"
    assert engine._signal_snapshot()["evaluations"] == {"breakout":match}
    snapshot["risk_gate_active"] = True
    assert not engine._signal_snapshot()["evaluations"]
    snapshot["risk_gate_active"] = False
    match.score=54
    assert not engine._signal_snapshot()["evaluations"]
    engine.target_strategy = None
    assert engine._signal_snapshot() is snapshot


@pytest.mark.asyncio
@pytest.mark.parametrize("case,expected",[
    ("valid","READY"),("unknown_policy","UNAVAILABLE"),("unapproved","UNAVAILABLE"),
    ("weak","UNAVAILABLE"),("insufficient","UNAVAILABLE"),("policy_drift","UNAVAILABLE"),
    ("incomplete","UNAVAILABLE"),("not_ready","UNAVAILABLE"),
])
async def test_independent_validation_uses_local_confirmed_history_and_same_policy(monkeypatch,tmp_path,case,expected):
    db=tmp_path/"local.sqlite"
    db.touch()
    pin=SimpleNamespace(policy_hash="a"*64,operating_strategy_keys=("breakout",))
    pins=[]
    def pin_active():
        pins.append(1)
        return SimpleNamespace(policy_hash="b"*64,operating_strategy_keys=("breakout",)) if case=="policy_drift" and len(pins)>1 else pin
    local=SimpleNamespace(
        stock_day_rows=lambda market,day:[{"code":"000001","trade_value":10**13}],
        day_complete=lambda *args:case!="incomplete",
        stock_series=lambda *args:SimpleNamespace(rows={"x":{"close":123}}),
        index_series=lambda *args:SimpleNamespace(rows={"x":{"close":456}}))
    calls=[]
    class Service:
        FAST_HISTORY_CALENDAR_DAYS=365
        def __init__(self,provider,market_store,engine,selection_registry):
            self.engine=engine;self.market_store=market_store;self.selection_registry=selection_registry
        def _special_reason(self,row):return None
        def _quick_current_candidate(self,**kwargs):
            assert kwargs["selection_policy_pin"] is pin
            assert self.engine.target_strategy=="breakout"
            assert kwargs["stock_rows"]==[{"close":123}]
            calls.append("quick")
            return {"strategy":"breakout","action":"ENTRY_CANDIDATE","candidate_state":"WAIT" if case=="not_ready" else "READY","code":"000001","data_date":"2026-10-20","_private":True}
        def _current_candidate(self,value):return value
        async def _attach_three_year_historical_evidence(self,*,candidates,**kwargs):
            assert self.engine.target_strategy is None
            calls.append("history")
            candidates[0]["historical_evidence"]={"verified":True,"sample_sufficient":case!="insufficient","status":"WEAK" if case=="weak" else "GOOD","expectancy_pct":1.0}
    monkeypatch.setattr(module,"StockScannerService",Service)
    monkeypatch.setattr(module,"HistoricalMarketStore",lambda path:local)
    monkeypatch.setattr(module,"KrxProvider",lambda *args:None)
    monkeypatch.setattr(module,"ProductionStrategySelectionRegistry",lambda **kwargs:SimpleNamespace(pin_active_selection_policy=pin_active))
    monkeypatch.setattr(module,"build_candidate_priority",lambda candidate:{"tier":"READY","_sort":1})
    result=await module.validate_candidate(db,"KOSPI","000001",date(2026,10,20),"pullback" if case=="unapproved" else "breakout","b"*64 if case=="unknown_policy" else pin.policy_hash)
    assert result["status"]==expected
    if case=="valid":
        assert calls==["quick","history"]
        assert result["requires_live_recheck"] is True
        assert result["policy_hash"]==pin.policy_hash and "_private" not in result["candidate"]
    if case in {"unknown_policy","unapproved","incomplete"}:
        assert not calls


def test_independent_market_store_reads_without_modifying_market_database(tmp_path):
    import sqlite3
    from app.backtest.market_store import HistoricalMarketStore
    path=tmp_path/"history.sqlite"
    store=HistoricalMarketStore(path)
    store.put_stock_day("KOSPI","20261020",[{"code":"000001","close":123}],stable=True)
    before=path.read_bytes()
    independent=module.HistoricalMarketStore(path)
    assert independent.day_complete("KOSPI","20261020","stock")
    assert independent.stock_day_rows("KOSPI","20261020")[0]["close"]==123
    with pytest.raises(sqlite3.OperationalError):
        independent.put_stock_day("KOSPI","20261020",[{"code":"000001","close":999}],stable=True)
    assert path.read_bytes()==before
