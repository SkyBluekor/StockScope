import asyncio
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import pytest
from app.quotes.event_hub import QuoteEventHub
from app.quotes.models import QuoteCacheKey
from app.watch.personal_runtime import PersonalAlerts
from fastapi.testclient import TestClient

from tests import test_watch_api_vnp4s1 as watch_fixtures
from tests.test_watch_api_vnp4s1 import BASE_TIME, _snapshot

api_env = watch_fixtures.api_env

KEY = QuoteCacheKey("virtual", "test", "KOSPI", "005930", "INTEGRATED")
URL = "/api/watch/price-alerts"


@pytest.fixture
def runtime(api_env):
    api_env["catalog"].set_watch_enabled(api_env["opened"].stock_id, True)
    manager = SimpleNamespace(
        event_hub=QuoteEventHub(),
        session_phase="REGULAR",
        is_subscription_ready=lambda k: True,
        touch_demand=lambda k: True,
    )
    return PersonalAlerts(
        api_env["holdings_db"],
        manager=manager,
        resolver=lambda **kwargs: KEY,
        settings=lambda: SimpleNamespace(
            kis_ws_enabled=True,
            kis_app_key="fixture",
            kis_app_secret="fixture",
            kis_env="virtual",
            kis_quote_freshness_seconds=15,
            kis_ws_demand_ttl_seconds=45,
        ),
        clock=lambda: BASE_TIME + timedelta(seconds=14),
    )


def promote(api_env, risk):
    catalog = api_env["catalog"]
    opened = api_env["opened"]
    day = catalog.get_or_create_analysis_day(
        monitored_stock_id=opened.stock_id,
        market_date="2026-09-28",
    )
    revision = catalog.append_analysis_revision(
        analysis_day_id=day.id,
        input_fingerprint="watch-api-" + risk,
        strategy_key="trend_following",
        action_state="WATCH",
        risk_state=risk,
        reference_price="100",
        stop_price="90",
        target1_price="120",
        target2_price="130",
        scanner_version="test",
        analysis_engine_version="test",
        policy_version="test",
        source_versions={"fixture": "watch-api"},
        snapshot={"readiness_state": {"status": "READY"}},
        computed_at="2026-09-28T09:10:00+09:00",
    )
    catalog.promote_current_revision(
        analysis_day_id=day.id,
        revision_id=revision.id,
    )


def setup_rule(api_env, mode="held"):
    return dict(
        stock_id=api_env["opened"].stock_id,
        mode=mode,
        enabled=True,
        **({"low": 98, "high": 104} if mode == "watch" else {}),
    )


@pytest.mark.asyncio
async def test_held_targets_on_crossings_only_with_read_and_restart(api_env, runtime):
    await runtime.configure(**setup_rule(api_env))
    for i, p in enumerate([100, 120, 121, 130, 125, 105, 130, 90, 89]):
        await runtime.ingest(KEY, _snapshot(i, str(p)))
    entries, count = runtime.store.inbox()
    assert [item["zone"] for item in entries[::-1]] == [
        "TARGET1",
        "TARGET2",
        "LOST_TARGET2",
        "LOST_TARGET1",
        "TARGET2",
        "STOP",
    ]
    assert count == 3
    assert [e["zone"] for e in entries if not e["seen"]] == ["STOP","TARGET2","TARGET1"]
    assert all(item['phase'] == 'REGULAR' for item in entries)
    runtime.store.mark(entries[0]["seq"], False)
    runtime.ticks.clear()
    runtime.zones.clear()
    await runtime.reconcile()
    await runtime.ingest(KEY, _snapshot(10, "90"))
    assert runtime.store.inbox()[1] == 2
    await runtime.ingest(KEY, _snapshot(11, "101"))
    await runtime.ingest(KEY, _snapshot(12, "88"))
    assert runtime.store.inbox()[1] == 3
    runtime.store.mark(entries[0]["seq"], True)
    assert runtime.store.inbox()[1] == 1


@pytest.mark.asyncio
async def test_interest_risk_and_range(api_env, runtime, monkeypatch):
    await runtime.configure(**setup_rule(api_env, "watch"))
    for i, p in enumerate([110, 104, 103, 105, 97, 90, 98]):
        await runtime.ingest(KEY, _snapshot(i, str(p)))
    entries, count = runtime.store.inbox()
    assert [item["zone"] for item in entries[::-1]] == [
        "HOLD",
        "ABOVE",
        "BELOW",
        "INVALIDATED",
        "HOLD",
    ]
    monkeypatch.setenv(
        "STOCKSCOPE_MARKET_STORE_DB", str(api_env["holdings_db"].with_name("absent.db"))
    )
    promote(api_env, "READY")
    await runtime.reconcile()
    assert runtime.rules[0].decision == "STALE"
    monkeypatch.setattr("app.watch.personal._current_analysis", lambda *args: True)
    await runtime.reconcile()
    await runtime.ingest(KEY, _snapshot(7, "99"))
    assert runtime.store.inbox()[0][0]["zone"] == "REVIEW"
    promote(api_env, "CAUTION")
    await runtime.reconcile()
    await runtime.ingest(KEY, _snapshot(8, "100"))
    assert runtime.store.inbox()[0][0]["zone"] == "HOLD"
    api_env["catalog"].set_watch_enabled(api_env["opened"].stock_id, False)
    await runtime.ingest(KEY, _snapshot(9, "106"))
    assert runtime.store.inbox()[1] == count + 2
    await runtime.reconcile()
    assert runtime.rules == []


@pytest.mark.asyncio
async def test_stale_wrong_disconnected_or_replaced_plan_cannot_fire(api_env, runtime):
    await runtime.configure(**setup_rule(api_env))
    tick = _snapshot(3, "87")
    for invalid in [
        replace(tick, provider_timestamp=None),
        replace(tick, transport="REST"),
        replace(tick, environment="real"),
        _snapshot(-3, "88"),
        replace(tick, provider_timestamp="2026-09-27T09:00:00+09:00"),
    ]:
        await runtime.ingest(KEY, invalid)
    runtime.manager.session_phase = "UNKNOWN"
    await runtime.ingest(KEY, tick)
    runtime.manager.session_phase = "REGULAR"
    runtime.manager.is_subscription_ready = lambda k: False
    await runtime.ingest(KEY, tick)
    runtime.manager.is_subscription_ready = lambda k: True
    await runtime.ingest(KEY, _snapshot(5, "102"))
    await runtime.ingest(KEY, tick)
    with api_env["catalog"].connection() as db:
        db.execute("UPDATE holding_management_plan SET stop_price='80'")
    await runtime.ingest(KEY, _snapshot(6, "86"))
    assert runtime.store.inbox() == ([], 0)
    await runtime.reconcile()
    await runtime.ingest(KEY, _snapshot(8, "80"))
    assert runtime.store.inbox()[1] == 1


@pytest.mark.asyncio
async def test_hub_and_long_poll(api_env, runtime):
    await runtime.start()
    try:
        await runtime.configure(**setup_rule(api_env))
        await runtime.configure(**setup_rule(api_env, "watch"))
        assert len(runtime.keys) == 1
        wait = asyncio.create_task(runtime.snapshot(runtime.version))
        await runtime.manager.event_hub.publish(KEY, _snapshot(1, "90"))
        data = await asyncio.wait_for(wait, 2)
        assert {e["zone"] for e in data["events"]} == {"STOP", "INVALIDATED"}
    finally:
        await runtime.stop()


def test_local_alert_api_explicit_enable_only(api_env, runtime):
    app = api_env["client"].app
    app.state.price_alerts = runtime
    with TestClient(
        app, base_url="http://127.0.0.1", client=("127.0.0.1", 1234)
    ) as client:
        assert client.get(URL).json()["rules"] == []
        assert not runtime.store.path.exists()
        payload = setup_rule(api_env, "watch")
        assert (
            client.put(
                URL, json=payload, headers={"origin": "https://outside.test"}
            ).status_code
            == 403
        )
        assert client.put(URL, json={**payload, "high": 97}).status_code == 422
        assert client.put(URL, json=payload).json()["rules"][0]["status"] == "WAITING"
        assert (
            client.put(
                URL,
                json={
                    "stock_id": payload["stock_id"],
                    "mode": "watch",
                    "enabled": False,
                },
            ).json()["rules"]
            == []
        )


@pytest.mark.asyncio
async def test_in_band_but_target_already_reached_is_not_an_entry(
    api_env, runtime, monkeypatch
):
    promote(api_env, "READY")
    monkeypatch.setattr("app.watch.personal._current_analysis", lambda *args: True)
    await runtime.configure(**{**setup_rule(api_env, "watch"), "high": 125})
    for i, p in enumerate([119, 120, 123, 119]):
        await runtime.ingest(KEY, _snapshot(i, str(p)))
    assert [e["zone"] for e in runtime.store.inbox()[0]] == [
        "REVIEW",
        "OVER_TARGET",
        "REVIEW",
    ]


@pytest.mark.asyncio
async def test_inactive_sources_and_missing_plan_are_not_live(api_env, runtime):
    settings = runtime.settings()
    runtime.settings = lambda: settings
    settings.kis_app_key = None
    await runtime.configure(**setup_rule(api_env))
    assert (await runtime.snapshot())["rules"][0]["status"] == "NO_KEY"
    settings.kis_app_key = "fixture"
    runtime.manager.touch_demand = lambda k: False
    await runtime.reconcile()
    assert (await runtime.snapshot())["rules"][0]["status"] == "LIMIT"
    with api_env["catalog"].connection() as db:
        db.execute("UPDATE holding_management_plan SET status='SUPERSEDED'")
    await runtime.reconcile()
    assert (await runtime.snapshot())["rules"][0]["status"] == "NO_PLAN"
    assert not runtime.keys
    with pytest.raises(ValueError):
        await runtime.configure(**setup_rule(api_env))


@pytest.mark.asyncio
async def test_rest_recovery_labels_receipts_and_deduplicates(api_env, runtime):
    await runtime.configure(**setup_rule(api_env))
    runtime.manager.is_subscription_ready = lambda key: False
    runtime.fallback = lambda: None
    notices = []
    runtime.desktop_notice = lambda: notices.append(True)
    tick = replace(_snapshot(5, "89"), transport="REST", provider_timestamp=None)
    await runtime.ingest(KEY, replace(tick, received_at=BASE_TIME-timedelta(seconds=100)))
    assert runtime.store.inbox()[1] == 0
    await runtime.ingest(KEY, tick)
    row = (await runtime.snapshot())["rules"][0]
    assert row["status"] == "SNAPSHOT" and row["observed"] and row["trade_at"] is None
    runtime.manager.is_subscription_ready = lambda key: True
    await runtime.ingest(KEY, _snapshot(6, "88"))
    assert runtime.store.inbox()[1] == 1
    assert notices == [True]
    await runtime.ingest(KEY, replace(_snapshot(7, "125"), transport="REST", provider_timestamp=None))
    assert runtime.store.contact(runtime.rules[0]) == ("TARGET1", _snapshot(7, "125").received_at)
    await runtime.ingest(KEY, _snapshot(8, "126"))
    await runtime.ingest(KEY, _snapshot(9, "127"))
    assert runtime.store.contact(runtime.rules[0]) == ("TARGET1", _snapshot(7, "125").received_at)
    assert notices == [True, True]


@pytest.mark.asyncio
async def test_background_after_touch_requires_closed_bar_and_deduplicates(api_env,runtime):
    from app.watch.holding_context import reassess
    await runtime.configure(**setup_rule(api_env))
    rule = runtime.rules[0]
    sample = _snapshot(10, "119")
    end = sample.received_at.replace(second=0,microsecond=0)
    flow = dict(status="READY", stock_id=rule.stock_id,market=rule.market,ticker=rule.ticker,phase="REGULAR",
                end=end.isoformat(),bars=[dict(size=5,status="CLOSED",change=-1,volume=100,open=120,high=121,low=118,close=119),
                                          dict(size=15,status="PENDING"),dict(size=60,status="PENDING")])
    one = replace(rule, quantity="1",average="100")
    assert reassess(one,sample,"REGULAR",flow,("TARGET1",end)) is None
    verdict = reassess(one,sample,"REGULAR",flow,("TARGET1",end-timedelta(seconds=1)))
    assert verdict == "목표가 재이탈 · 1주 매도 검토"
    assert runtime.store.advisory(rule,sample,"REGULAR",flow,verdict)
    assert not runtime.store.advisory(rule,sample,"REGULAR",flow,verdict)
    assert runtime.store.inbox()[0][0]["zone"] == "ADVICE"


@pytest.mark.asyncio
async def test_diagnostic_counts_and_same_zone_price_update(api_env,runtime):
    await runtime.configure(**setup_rule(api_env))
    first, second = _snapshot(5,"101"),_snapshot(6,"102")
    await runtime.ingest(KEY, first)
    version = runtime.version
    await runtime.ingest(KEY, second)
    assert runtime.version != version
    await runtime.ingest(KEY, first)
    late = replace(_snapshot(7,"89"), received_at=BASE_TIME-timedelta(seconds=100))
    await runtime.ingest(KEY, late)
    await runtime.ingest(KEY, _snapshot(8,"89"))
    report=(await runtime.snapshot())["diagnostics"]
    assert report["counts"]["accepted_ws"]==3
    assert report["counts"]["duplicate_or_reordered"]==1
    assert report["counts"]["rejected_stale"]==1
    assert report["latency"]["receipt_to_evaluation"]["n"]==3
    assert report["counts"]["events_saved"]>=1
    assert report["upstream_missing"] is None
    assert "005930" not in str(report)
    for _ in range(515):
        runtime.offer(KEY,second)
    assert runtime.drops==3
    assert runtime.diagnostics.report(runtime.drops,[])["queue_drop_pct"]==pytest.approx(300/515)


def test_diagnostic_interval_and_visible_dedup():
    from app.watch.diagnostics import WatchDiagnostics
    d=WatchDiagnostics()
    for i in range(1,101):
        d.measure("delay",i/1000)
    d.acknowledge([(1,BASE_TIME)],BASE_TIME+timedelta(seconds=1))
    d.acknowledge([(1,BASE_TIME)],BASE_TIME+timedelta(seconds=2))
    r=d.report(0,[])
    assert r["latency"]["delay"]=={"n":100,"mean_ms":50.5,"p95_ms":95.0}
    assert r["counts"]["visible_acks"]==1


@pytest.mark.asyncio
async def test_semantic_advisory_survives_restart_and_wait_does_not_rearm(api_env,runtime):
    from app.watch.personal import AlertStore
    await runtime.configure(**setup_rule(api_env))
    rule=runtime.rules[0]
    data={"end":BASE_TIME.isoformat()}
    first={"kind":"FIRST","action":"REDUCE_REVIEW","text":"1차 목표 도달"}
    assert runtime.store.advisory(rule,_snapshot(1,"125"),"REGULAR",data,first)
    restarted=AlertStore(api_env["holdings_db"])
    assert not restarted.advisory(rule,_snapshot(2,"126"),"REGULAR",data,
                                  {"kind":"WAIT","action":"WAIT","text":"자료 대기"})
    assert not restarted.advisory(rule,_snapshot(3,"119"),"REGULAR",data,
                                  {"kind":"FADE","action":"REDUCE_REVIEW","text":"목표가 재이탈"})
    assert restarted.advisory(rule,_snapshot(4,"127"),"REGULAR",data,
                              {"kind":"RUN","action":"HOLD_REVIEW","text":"보유 유지 검토"})
    assert restarted.advisory(rule,_snapshot(5,"119"),"REGULAR",data,
                              {"kind":"FADE","action":"REDUCE_REVIEW","text":"목표가 재이탈"})
    assert restarted.inbox()[1]==3
