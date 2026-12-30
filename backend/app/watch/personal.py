"""Opt-in price reminders. Read applied plans, never write to the holdings ledger."""

from __future__ import annotations

import itertools
import json
import sqlite3
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import uuid4

from app.holdings.read_only_catalog import ReadOnlyHoldingsCatalog
from app.market.kst import SEOUL_TZ


def amount(value):
    try:
        n = Decimal(str(value))
        if n.is_finite() and n > 0:
            return n
    except InvalidOperation:
        pass
    return None


@dataclass(frozen=True)
class Rule:
    setting: str
    stock_id: str
    market: str
    ticker: str
    name: str
    mode: str
    revision: str
    position_id: str | None = None
    account: str | None = None
    quantity: str | None = None
    average: str | None = None
    stop: str | None = None
    target1: str | None = None
    target2: str | None = None
    low: int | None = None
    high: int | None = None
    decision: str | None = None
    analysis_day: str | None = None

    @property
    def identity(self):
        return json.dumps([self.setting, self.position_id, self.revision])

    def zone(self, price: Decimal) -> str:
        if self.stop and price <= Decimal(self.stop):
            return "STOP" if self.mode == "held" else "INVALIDATED"
        if self.mode == "held":
            if self.target2 and price >= Decimal(self.target2):
                return "TARGET2"
            if self.target1 and price >= Decimal(self.target1):
                return "TARGET1"
            return "BETWEEN"
        if price > self.high:
            return "ABOVE"
        if price < self.low:
            return "BELOW"
        if self.target1 and price >= Decimal(self.target1):
            return "OVER_TARGET"
        return "REVIEW" if self.decision == "READY" else "HOLD"


def _analysis(conn, stock_id):
    row = conn.execute(
        """
        SELECT r.id,r.action_state,r.risk_state,r.stop_price,r.target1_price,r.snapshot_json,d.market_date
        FROM stock_analysis_day d JOIN stock_analysis_revision r ON r.id=d.current_revision_id
        WHERE d.monitored_stock_id=? AND r.analysis_day_id=d.id
        ORDER BY d.market_date DESC LIMIT 1
    """,
        (stock_id,),
    ).fetchone()
    if not row:
        return {"revision": "none", "decision": "UNKNOWN"}
    try:
        snapshot = json.loads(row["snapshot_json"])
        state = (
            (snapshot.get("readiness_state") or {}).get("status")
            or snapshot.get("candidate_state")
            or row["action_state"]
        )
        if (
            row["risk_state"] != "READY"
            or (snapshot.get("risk") or {}).get("warning")
            or (snapshot.get("readiness_state") or {}).get("warnings")
        ):
            state = "BLOCKED"
    except (ValueError, AttributeError, TypeError):
        state = "UNKNOWN"
    return {
        "revision": row["id"],
        "decision": state or "UNKNOWN",
        "analysis_day": row["market_date"],
        "stop": row["stop_price"] if amount(row["stop_price"]) else None,
        "target1": row["target1_price"] if amount(row["target1_price"]) else None,
    }


def _current_analysis(path, stock, revision):
    from app.data_contract.builder import build_stock_data_contract
    from app.data_contract.reader import ReadOnlyDataStateReader

    state = ReadOnlyDataStateReader(holdings_db=path).read_stock_state(
        stock["market"], stock["ticker"]
    )
    contract = build_stock_data_contract(
        state, chart_range=None
    ).resources.analysis_result
    return contract.current_use_allowed and contract.revision_id == revision


def _rules(conn, config, path):
    row = conn.execute(
        """
        SELECT id AS stock_id,market,ticker,name,watch_enabled FROM monitored_stock
        WHERE id=? AND archived_at IS NULL
    """,
        (config["stock_id"],),
    ).fetchone()
    if not row:
        return []
    base = dict(row)
    watched = base.pop("watch_enabled")
    base.update(setting=config["id"], mode=config["mode"])
    if config["mode"] == "watch":
        if not watched:
            return []
        analysis = _analysis(conn, row["stock_id"])
        if analysis["decision"] == "READY" and not _current_analysis(
            path, row, analysis["revision"]
        ):
            analysis["decision"] = "STALE"
        return [
            Rule(
                **base,
                low=config["low"],
                high=config["high"],
                **analysis,
            )
        ]
    positions = conn.execute(
        """
        SELECT p.id AS position_id,p.current_quantity,p.current_average_price,a.display_name AS account,m.id,m.plan_version,
               m.stop_price,m.target1_price,m.target2_price
        FROM holding_position p JOIN position_account a ON p.position_account_id=a.id
        LEFT JOIN holding_management_plan m ON m.position_id=p.id AND m.status='ACTIVE'
        WHERE p.monitored_stock_id=? AND p.status='OPEN' AND a.status='ACTIVE'
        ORDER BY p.id
    """,
        (row["stock_id"],),
    ).fetchall()
    return [
        Rule(
            **base,
            position_id=p["position_id"],
            account=p["account"],
            quantity=p["current_quantity"], average=p["current_average_price"],
            revision=f"{p['id']}:{p['plan_version']}",
            stop=p["stop_price"],
            target1=p["target1_price"],
            target2=p["target2_price"],
        )
        for p in positions
    ]


def usable(rule):
    if rule.mode == "watch":
        return True
    values = [
        amount(v) for v in (rule.stop, rule.target1, rule.target2) if v is not None
    ]
    return bool(
        rule.stop and all(values) and all(a < b for a, b in itertools.pairwise(values))
    )


class AlertStore:
    def __init__(self, path: Path):
        self.catalog = ReadOnlyHoldingsCatalog(path)
        self.path = path.with_name(path.name + ".price-alerts.sqlite3")

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.path, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            yield db

    def configure(self, stock_id, mode, enabled, low=None, high=None):
        config = {
            "id": uuid4().hex,
            "stock_id": stock_id,
            "mode": mode,
            "low": low,
            "high": high,
        }
        if enabled:
            with self.catalog.connection() as conn:
                rules = _rules(conn, config, self.catalog.db_path)
                if not rules:
                    raise ValueError("현재 보유 또는 관심 목록을 다시 확인하세요.")
                if not any(map(usable, rules)):
                    raise ValueError(
                        "먼저 보유 관리에서 손절가가 있는 계획을 적용하세요."
                    )
        elif not self.path.exists():
            return
        with self.connection() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS settings (
                id TEXT UNIQUE, stock_id TEXT, mode TEXT, low INTEGER, high INTEGER,
                PRIMARY KEY(stock_id, mode))""")
            db.execute("""CREATE TABLE IF NOT EXISTS states (
                identity TEXT PRIMARY KEY, zone TEXT, observed TEXT)""")
            db.execute("""CREATE TABLE IF NOT EXISTS events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, seen INTEGER DEFAULT 0)""")
            db.execute("CREATE INDEX IF NOT EXISTS unread ON events(seen) WHERE seen=0")
            if enabled:
                db.execute(
                    """INSERT INTO settings VALUES (:id,:stock_id,:mode,:low,:high)
                    ON CONFLICT(stock_id,mode) DO UPDATE SET id=excluded.id,low=excluded.low,high=excluded.high
                    WHERE settings.low IS NOT excluded.low OR settings.high IS NOT excluded.high""",
                    config,
                )
            else:
                db.execute(
                    "DELETE FROM settings WHERE stock_id=? AND mode=?", (stock_id, mode)
                )

    def load(self):
        if not self.path.is_file():
            return [], {}
        with self.connection() as db:
            settings = db.execute(
                "SELECT * FROM settings ORDER BY mode, rowid"
            ).fetchall()
            rules = []
            if settings:
                with self.catalog.connection() as conn:
                    for config in settings:
                        current = _rules(conn, config, self.catalog.db_path)
                        if current:
                            rules.extend(current)
                        else:
                            db.execute(
                                "DELETE FROM settings WHERE id=?", (config["id"],)
                            )
            active = {r.identity for r in rules}
            states = {}
            for s in db.execute("SELECT * FROM states").fetchall():
                if s["identity"] in active:
                    states[s["identity"]] = (s["zone"], s["observed"])
                else:
                    db.execute("DELETE FROM states WHERE identity=?", (s["identity"],))
            return rules, states

    @staticmethod
    def _milestone_key(rule, event):
        level = rule.target1 if event == "TARGET1" else rule.target2
        return json.dumps([rule.position_id,event,str(amount(level).normalize())])

    def _first_goal(self, db, rule, event, observed):
        # The applied plan may be re-saved, or quantity may change. The episode
        # and actual target price define the milestone, not alert settings.
        db.execute("CREATE TABLE IF NOT EXISTS milestones (identity TEXT PRIMARY KEY, observed TEXT)")
        identity = self._milestone_key(rule,event)
        # Migrate lazily from immutable prior events, without inventing old observations.
        if db.execute("SELECT 1 FROM milestones WHERE identity=?", (identity,)).fetchone():
            return False
        history = db.execute("""SELECT body FROM events
            WHERE json_extract(body,'$.position_id')=? AND
              (json_extract(body,'$.zone')=? OR (?='TARGET1' AND json_extract(body,'$.zone')='TARGET2'))
            ORDER BY seq""", (rule.position_id,event,event))
        field = "target1" if event=="TARGET1" else "target2"
        old = next((v for v in map(lambda r:json.loads(r[0]),history)
                    if amount(v.get(field))==amount(getattr(rule,field))),None)
        db.execute("INSERT INTO milestones VALUES (?,?)", (identity,old["observed"] if old else observed))
        return old is None

    def contact(self, rule):
        if not self.path.exists() or rule.mode!="held":
            return None
        with self.connection() as db:
            rows = db.execute("""SELECT body FROM events WHERE json_extract(body,'$.position_id')=?
                AND json_extract(body,'$.zone') IN ('TARGET1','TARGET2','STOP') ORDER BY seq""",
                (rule.position_id,)).fetchall()
        result = None
        for row in rows:
            e=json.loads(row[0])
            if e["zone"]=="STOP":
                result=None
            elif e["zone"]=="TARGET1" and amount(e.get("target1"))==amount(rule.target1) and result is None:
                result=(e["zone"],datetime.fromisoformat(e["observed"]))
            elif e["zone"]=="TARGET2":
                if amount(e.get("target2"))==amount(rule.target2) and (not result or result[0]!="TARGET2"):
                    result=(e["zone"],datetime.fromisoformat(e["observed"]))
                elif amount(e.get("target1"))==amount(rule.target1) and result is None:
                    result=("TARGET1",datetime.fromisoformat(e["observed"]))
        return result

    def transition(self, rule, snapshot, zone, phase=None):
        # Re-read the source before firing, including between two subscription refreshes.
        with self.connection() as db:
            config = db.execute(
                "SELECT * FROM settings WHERE id=?", (rule.setting,)
            ).fetchone()
            if not config:
                return None
            with self.catalog.connection() as conn:
                if rule not in _rules(conn, config, self.catalog.db_path):
                    return None
            before = db.execute(
                "SELECT zone, observed FROM states WHERE identity=?", (rule.identity,)
            ).fetchone()
            observed = snapshot.received_at.astimezone(UTC).isoformat()
            if before and before["observed"] >= observed:
                return None
            prior = before["zone"] if before else None
            db.execute(
                "INSERT OR REPLACE INTO states VALUES (?,?,?)",
                (rule.identity, zone, observed),
            )
            # Persist the real zone for deduplication. A downward crossing is
            # distinct from a fresh target hit, and never outranks a stop.
            event = zone
            if prior == zone or (prior is None and zone in {"ABOVE", "BELOW"}):
                return False
            if zone == "BETWEEN" or (prior == "TARGET2" and zone == "TARGET1"):
                if prior not in {"TARGET1", "TARGET2"}:
                    return False
                previous_day = datetime.fromisoformat(before["observed"]).astimezone(SEOUL_TZ).date()
                if previous_day != snapshot.received_at.astimezone(SEOUL_TZ).date():
                    return False
                event = "LOST_TARGET1" if zone == "BETWEEN" else "LOST_TARGET2"
            body = dict(
                **asdict(rule),
                zone=event,
                previous=prior,
                phase=phase,
                price=str(snapshot.current_price),
                trade_at=snapshot.provider_timestamp,
                transport=snapshot.transport,
                observed=observed,
                environment=snapshot.environment,
            )
            notify = True
            if rule.mode=="held":
                if event in {"TARGET1","TARGET2"}:
                    notify=self._first_goal(db,rule,event,observed)
                    if event=="TARGET2":
                        self._first_goal(db,rule,"TARGET1",observed)
                elif event.startswith("LOST_TARGET"):
                    notify=False
                elif event=="STOP":
                    db.execute("""CREATE TABLE IF NOT EXISTS followup_state (
                        identity TEXT PRIMARY KEY, action TEXT NOT NULL, observed TEXT NOT NULL)""")
                    db.execute("INSERT OR REPLACE INTO followup_state VALUES (?,?,?)",
                               (rule.identity,"STOP",observed))
            body["notification"] = notify
            db.execute("INSERT INTO events(body,seen) VALUES (?,?)", (json.dumps(body,ensure_ascii=False),int(not notify)))
            return notify

    def advisory(self, rule, snapshot, phase, data, advice):
        """Persist semantic changes, not each variation of the explanation."""
        structured = isinstance(advice, dict)
        action = advice.get("action") if structured else advice
        text = advice.get("text") if structured else advice
        if not action or not text:
            return False
        with self.connection() as db:
            config = db.execute("SELECT * FROM settings WHERE id=?", (rule.setting,)).fetchone()
            if not config:
                return False
            with self.catalog.connection() as conn:
                if rule not in _rules(conn, config, self.catalog.db_path):
                    return False
            latest = db.execute("""SELECT body FROM events WHERE json_extract(body,'$.position_id')=?
                AND json_extract(body,'$.revision')=? AND json_extract(body,'$.zone') IN ('ADVICE','STOP') ORDER BY seq DESC LIMIT 1""",
                (rule.position_id,rule.revision)).fetchone()
            when = snapshot.received_at.astimezone(UTC).isoformat()
            if latest:
                old = json.loads(latest[0])
                if old["observed"]>when:
                    return False
                if old["zone"]=="STOP" and snapshot.current_price<=Decimal(rule.stop):
                    return False
            if structured:
                db.execute("""CREATE TABLE IF NOT EXISTS followup_state (
                    identity TEXT PRIMARY KEY, action TEXT NOT NULL, observed TEXT NOT NULL)""")
                state = db.execute("SELECT action,observed FROM followup_state WHERE identity=?",
                                   (rule.identity,)).fetchone()
                if state and state["observed"] >= when:
                    return False
                before = state["action"] if state else None
                # Transient missing data is not a real action change; keep
                # the previous state through a WAIT and don't re-alert on recovery.
                if action=="WAIT":
                    return False
                db.execute("INSERT OR REPLACE INTO followup_state VALUES (?,?,?)",
                           (rule.identity,action,when))
                if action=="IDLE" or action==before:
                    return False
            elif latest and old.get("advice")==text:
                return False
            body = dict(**asdict(rule), zone="ADVICE", advice=text, action=action, phase=phase,
                        price=str(snapshot.current_price), trade_at=snapshot.provider_timestamp,
                        observed=when, environment=snapshot.environment, transport=snapshot.transport,
                        bar_end=data["end"])
            db.execute("INSERT INTO events(body) VALUES (?)", (json.dumps(body,ensure_ascii=False),))
            return True

    def inbox(self):
        if not self.path.exists():
            return [], 0
        with closing(
            sqlite3.connect(self.path.resolve().as_uri() + "?mode=ro", uri=True)
        ) as db:
            items = [
                dict(seq=seq, seen=bool(seen), **json.loads(body))
                for seq, seen, body in db.execute(
                    "SELECT seq,seen,body FROM events ORDER BY seq DESC LIMIT 100"
                )
            ]
            return items, db.execute(
                "SELECT count(*) FROM events WHERE seen=0"
            ).fetchone()[0]

    def mark(self, seq, through):
        if self.path.is_file():
            with self.connection() as db:
                db.execute(
                    "UPDATE events SET seen=1 WHERE seq<=?"
                    if through
                    else "UPDATE events SET seen=1 WHERE seq=?",
                    (seq,),
                )
