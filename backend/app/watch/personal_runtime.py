"""One bounded, opt-in consumer for accepted KIS ticks, independent of browser tabs."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import asdict
from datetime import UTC, datetime
from uuid import uuid4

from app.core.config import get_settings
from app.integrations.kis.client import KisConfigurationError, validate_settings
from app.quotes.service import QuoteServiceError, quote_service
from app.quotes.websocket_manager import quote_websocket_manager

from .personal import AlertStore, usable
from .diagnostics import WatchDiagnostics

log = logging.getLogger(__name__)
PHASES = {"PRE_MARKET", "REGULAR", "AFTER_MARKET"}


class PersonalAlerts:
    def __init__(
        self,
        path,
        *,
        fallback=None,
        manager=quote_websocket_manager,
        resolver=quote_service.resolve_key,
        settings=get_settings,
        clock=lambda: datetime.now(UTC),
    ):
        self.store = AlertStore(path)
        self.manager, self.resolve, self.settings, self.clock = (
            manager,
            resolver,
            settings,
            clock,
        )
        self.rules = []
        self.zones = {}
        self.context_reader = None
        self.contacts = {}
        self.desktop_notice = None
        self.fallback = fallback
        self.keys = {}
        self.ticks = {}
        self.failures = {}
        self.pending = asyncio.Queue(maxsize=512)
        self.lock = asyncio.Lock()
        self.changed = asyncio.Event()
        self.version = uuid4().hex
        self.tasks = []
        self.error = False
        self.drops = 0
        self.diagnostics = WatchDiagnostics()

    def notify(self):
        self.version = uuid4().hex
        self.changed.set()
        self.changed = asyncio.Event()

    def offer(self, key, tick):
        if key not in self.keys:
            return
        self.diagnostics.count('offered')
        if self.pending.full():
            self.pending.get_nowait()
            self.drops += 1
            self.notify()
        self.pending.put_nowait((key, tick, self.keys[key]))

    async def start(self):
        await self._sync()
        self.manager.event_hub.add_price_listener(self.offer)
        self.tasks = [
            asyncio.create_task(self._refresh()),
            asyncio.create_task(self._consume()),
        ]

        if self.context_reader:
            self.tasks.append(asyncio.create_task(self._evaluate_holdings()))
        if self.fallback:
            self.tasks.append(asyncio.create_task(self._recover()))

    async def _evaluate_holdings(self):
        """Once per closed five-minute window and position. Tick delivery never waits."""
        from .holding_context import reassess
        seen = {}
        while True:
            await asyncio.sleep(2)
            active = {rule.identity for rule in self.rules}
            seen = {k:v for k,v in seen.items() if k in active or (isinstance(k, tuple) and k[0] in active)}
            self.contacts = {k:v for k,v in self.contacts.items() if k in active}
            for key, rules in list(self.keys.items()):
                tick = self.ticks.get(key)
                if key.environment != "real" or self.quality(key,tick) != "LIVE":
                    continue
                phase = self.manager.session_phase
                for rule in rules:
                    if rule.mode != "held" or rule not in self.keys.get(key, []):
                        continue
                    bucket = (phase, int(tick.received_at.timestamp()) // 300)
                    if seen.get(rule.identity) == bucket:
                        continue
                    # A gap at the start of the window can resolve later.
                    # Bound retries without suppressing the entire window.
                    if seen.get((rule.identity, "retry")) == int(tick.received_at.timestamp()) // 30:
                        continue
                    seen[(rule.identity, "retry")] = int(tick.received_at.timestamp()) // 30
                    try:
                        data = await asyncio.to_thread(self.context_reader, rule)
                        latest = self.ticks.get(key)
                        if (self.quality(key,latest)!="LIVE" or phase!=self.manager.session_phase
                                or rule not in self.keys.get(key, [])):
                            continue
                        if data.get("status") != "READY":
                            self.diagnostics.count("context_unavailable")
                            continue
                        seen[rule.identity] = bucket
                        self.diagnostics.count("context_ready")
                        touch = self.contacts.get(rule.identity)
                        if touch and (latest.received_at-touch[1]).total_seconds() > 12*3600:
                            touch = None
                        advice = reassess(rule, latest, phase, data, touch)
                        if advice and await asyncio.to_thread(self.store.advisory,rule,latest,phase,data,advice):
                            self.diagnostics.event((self.clock()-latest.received_at).total_seconds(), "review")
                            self.diagnostics.count("local_ai_review_context")
                            self.notify()
                            if self.desktop_notice:
                                self.diagnostics.count("desktop_dispatch")
                                try:
                                    self.desktop_notice()
                                except OSError:
                                    self.diagnostics.count("desktop_dispatch_error")
                    except Exception:
                        log.warning("Holding follow-up unavailable")

    async def _recover(self):
        # A single rotating worker for opted-in subscriptions. Keep REST out of the WS queue.
        turn = 0
        while True:
            await asyncio.sleep(5)
            if self.manager.session_phase not in PHASES or self.error:
                continue
            waiting = [(key, rules) for key, rules in self.keys.items()
                       if self.quality(key, self.ticks.get(key)) != "LIVE"]
            if not waiting:
                continue
            key, rules = waiting[turn % len(waiting)]
            turn += 1
            try:
                self.diagnostics.count("rest_attempts")
                response = await asyncio.to_thread(self.fallback, market=key.market, ticker=key.ticker)
                async with self.lock:
                    if self.keys.get(key) == rules and self.quality(key, self.ticks.get(key)) != "LIVE":
                        await self.ingest(key, response.snapshot)
            except Exception:
                # No manufactured ticks when a provider is down.
                self.diagnostics.count("rest_errors")
                continue

    async def stop(self):
        self.manager.event_hub.remove_price_listener(self.offer)
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)

    async def _sync(self):
        try:
            async with self.lock:
                await self.reconcile()
        except Exception:
            if not self.error:
                log.exception("Price alert sources unavailable")
                self.keys.clear()
                self.ticks.clear()
                self.error = True
                self.notify()

    async def _refresh(self):
        while True:
            await asyncio.sleep(
                min(4, max(0.5, self.settings().kis_ws_demand_ttl_seconds / 2))
            )
            await self._sync()

    async def configure(self, **options):
        async with self.lock:
            await asyncio.to_thread(self.store.configure, **options)
            await self.reconcile()
            self.notify()

    async def reconcile(self):
        if not self.rules and not self.store.path.is_file() and not self.error:
            return
        rules, states = await asyncio.to_thread(self.store.load)
        keys, failures = {}, {}
        for rule in rules:
            if not usable(rule):
                failures[rule.identity] = "NO_PLAN"
                continue
            if not self.settings().kis_ws_enabled:
                failures[rule.identity] = "DISABLED"
                continue
            try:
                validate_settings(self.settings())
                key = self.resolve(market=rule.market, ticker=rule.ticker)
            except (QuoteServiceError, KisConfigurationError):
                failures[rule.identity] = "NO_KEY"
                continue
            if key not in keys and not self.manager.touch_demand(key):
                failures[rule.identity] = "LIMIT"
                continue
            keys.setdefault(key, []).append(rule)
        if (
            self.error
            or keys != self.keys
            or rules != self.rules
            or failures != self.failures
        ):
            self.ticks = {
                k: t
                for k, t in self.ticks.items()
                if keys.get(k) == self.keys.get(k) and k in keys
            }
            self.notify()
        self.rules, self.keys, self.failures, self.error = rules, keys, failures, False
        self.zones = {k: v[0] for k, v in states.items()}

    def quality(self, key, tick):
        if self.manager.session_phase not in PHASES:
            return "SESSION"
        rest = bool(self.fallback and tick and tick.transport == "REST")
        if not rest and not self.manager.is_subscription_ready(key):
            return "DISCONNECTED"
        if tick is None:
            return "WAITING"
        if (
            (tick.transport != "WEBSOCKET" and not rest)
            or tick.current_price <= 0
            or (tick.market, tick.ticker, tick.venue, tick.environment)
            != (key.market, key.ticker, key.venue, key.environment)
        ):
            return "INVALID"
        try:
            # KIS REST has receipt time only. Never label it a streamed trade.
            trade = tick.received_at if rest and tick.provider_timestamp is None else datetime.fromisoformat(tick.provider_timestamp)
            now = self.clock()
            ttl = self.settings().kis_quote_freshness_seconds
            if not all(
                0 <= (now - t).total_seconds() <= ttl for t in (trade, tick.received_at)
            ):
                return "STALE"
        except (ValueError, TypeError):
            return "INVALID"
        return "SNAPSHOT" if rest else "LIVE"

    async def ingest(self, key, tick):
        if key not in self.keys:
            self.diagnostics.count("unsubscribed")
            return
        quality = self.quality(key, tick)
        if quality not in {"LIVE","SNAPSHOT"}:
            self.diagnostics.count("rejected_" + quality.lower())
            return
        phase = self.manager.session_phase
        prior = self.ticks.get(key)
        if prior and (
            tick.received_at <= prior.received_at
            or (tick.provider_timestamp and prior.provider_timestamp and tick.provider_timestamp < prior.provider_timestamp)
        ):
            self.diagnostics.count("duplicate_or_reordered")
            return
        self.ticks[key] = tick
        source = "ws" if quality == "LIVE" else "rest"
        self.diagnostics.count("accepted_" + source)
        if quality == "LIVE":
            self.diagnostics.measure("trade_to_receipt", (tick.received_at-datetime.fromisoformat(tick.provider_timestamp)).total_seconds())
        self.diagnostics.measure("receipt_to_evaluation", (self.clock()-tick.received_at).total_seconds())
        # Long poll delivers new prices even without a zone change.
        # Client already limits refresh to one request per 100ms.
        update = True
        for rule in self.keys[key]:
            zone = rule.zone(tick.current_price)
            # Recovery can confirm a REST indication without repeating its notification.
            if rule.mode == "held" and tick.transport == "WEBSOCKET":
                previous = self.contacts.get(rule.identity)
                if zone == "STOP":
                    self.contacts.pop(rule.identity, None)
                elif zone in {"TARGET1", "TARGET2"} and (
                    not previous or (zone == "TARGET2" and previous[0] != zone)
                    or (tick.received_at - previous[1]).total_seconds() > 43200
                ):
                    self.contacts[rule.identity] = (zone, tick.received_at)
            if zone == self.zones.get(rule.identity):
                continue
            applied = await asyncio.to_thread(self.store.transition, rule, tick, zone, phase)
            if applied is None:
                # An incoming price raced a plan edit, removal, or newer observation.
                await self.reconcile()
                return
            if applied:
                self.diagnostics.event((self.clock()-tick.received_at).total_seconds(), source)
                if rule.mode == "held" and zone in {"STOP", "TARGET1", "TARGET2"}:
                    self.diagnostics.count("local_ai_review_price")
            if applied and self.desktop_notice:
                self.diagnostics.count("desktop_dispatch")
                try:
                    self.desktop_notice()
                except OSError:
                    self.diagnostics.count("desktop_dispatch_error")
            self.zones[rule.identity] = zone
            update = True
        if update:
            self.notify()

    async def _consume(self):
        while True:
            key, tick, rules = await self.pending.get()
            async with self.lock:
                try:
                    if rules == self.keys.get(key):
                        await self.ingest(key, tick)
                except Exception:
                    log.exception("Price alert evaluation failed")
                    self.error = True
                    self.keys.clear()
                    self.ticks.clear()
                    self.notify()

    async def snapshot(self, after=""):
        if after == self.version:
            try:
                await asyncio.wait_for(self.changed.wait(), timeout=6)
            except TimeoutError:
                pass
        version = self.version
        rows = []
        lookup = {r.identity: k for k, rules in self.keys.items() for r in rules}
        for rule in self.rules:
            key = lookup.get(rule.identity)
            tick = self.ticks.get(key)
            quality = (
                self.quality(key, tick)
                if key
                else self.failures.get(rule.identity, "WAITING")
            )
            live = quality in {"LIVE", "SNAPSHOT"} and not self.error
            rows.append(
                dict(
                    **asdict(rule),
                    status=quality if not self.error else "ERROR",
                    environment=key.environment if key else None,
                    price=str(tick.current_price) if live else None,
                    zone=rule.zone(tick.current_price) if live else None,
                    trade_at=tick.provider_timestamp if tick else None,
                    transport=tick.transport if tick else None,
                    observed=tick.received_at.isoformat() if tick else None,
                )
            )
        items, unread = await asyncio.to_thread(self.store.inbox)
        return {
            "version": version,
            "rules": rows,
            "events": items,
            "unread": unread,
            "phase": self.manager.session_phase,
            "dropped": self.drops,
            "diagnostics": self.diagnostics.report(self.drops, [r["status"] for r in rows]),
            "error": self.error,
        }
