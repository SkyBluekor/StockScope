"""Read-only review of actual sale events and separately observed balance reductions."""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from sqlite3 import Connection


def _amount(value):
    try:
        number = Decimal(str(value))
        if number.is_finite() and number > 0:
            return number
    except InvalidOperation:
        pass
    return None


def exit_reviews(db: Connection, limit: int, offset: int) -> dict:
    db.execute("BEGIN")
    events = db.execute("""
        SELECT e.id, e.position_id, e.event_type, e.before_quantity, e.after_quantity,
               e.before_average_price, e.quantity_delta, e.unit_price,
               COALESCE(e.effective_at,e.observed_at) AS event_at,
               s.id AS stock_id,s.market,s.ticker,s.name
        FROM holding_position_event e JOIN holding_position p ON e.position_id=p.id
        JOIN position_account a ON a.id=p.position_account_id
        JOIN monitored_stock s ON s.id=p.monitored_stock_id
        WHERE (e.event_type='SELL' OR (e.event_type='RECONCILED' AND a.account_kind='BROKER'))
          AND a.account_kind IN ('MANUAL','BROKER') AND UPPER(COALESCE(a.broker_environment,''))!='VIRTUAL'
          AND CAST(e.quantity_delta AS REAL)<0
        ORDER BY julianday(event_at) DESC,e.id DESC LIMIT ? OFFSET ?
    """, (limit+1, offset)).fetchall()
    items = []
    for e in events[:limit]:
        # Bind to the original position and effective interval, never today's plan.
        plan = db.execute("""
            SELECT plan_version,stop_price,target1_price,target2_price
            FROM holding_management_plan
            WHERE position_id=? AND julianday(applied_at)<=julianday(?)
              AND (superseded_at IS NULL OR julianday(superseded_at)>julianday(?))
              AND (closed_at IS NULL OR julianday(closed_at)>=julianday(?))
            ORDER BY plan_version DESC LIMIT 1
        """, (e["position_id"], e["event_at"], e["event_at"], e["event_at"])).fetchone()
        qty = _amount(str(e["quantity_delta"])[1:])
        basis = _amount(e["before_average_price"])
        price = _amount(e["unit_price"]) if e["event_type"] == "SELL" else None
        pnl = (price - basis)*qty if price and basis and qty else None
        items.append({
            "stock_id": e["stock_id"], "position_id": e["position_id"],
            "id": e["id"], "at": e["event_at"], "kind": e["event_type"],
            "market": e["market"], "ticker": e["ticker"], "name": e["name"],
            "quantity": str(qty) if qty else None, "remaining": e["after_quantity"],
            "average": str(basis) if basis else None, "price": str(price) if price else None,
            "pnl": str(pnl) if pnl is not None else None, "plan": dict(plan) if plan else None,
        })
    return {"items":items, "more":len(events)>limit}
