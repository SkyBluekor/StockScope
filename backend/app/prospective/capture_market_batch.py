"""One read-only market snapshot per saved capture; shared query memoization.

The caller owns and closes the connection. This adapter is never reused
across captures or requests, and does not cache stock execution results.
"""
from contextlib import nullcontext
from copy import deepcopy
from functools import lru_cache

from app.prospective.evaluation import ReadOnlyMarketEvidence


class CaptureMarketBatch(ReadOnlyMarketEvidence):
    def __init__(self, db_path, conn):
        super().__init__(db_path)
        self._conn = conn
        if not conn.in_transaction or conn.execute("PRAGMA query_only").fetchone()[0] != 1:
            raise ValueError("read-only snapshot transaction required")
        self._days = lru_cache(maxsize=32)(self._read_days)
        self._indices = lru_cache(maxsize=32)(self._read_indices)

    def connect(self):
        # Evaluator's with-block must not commit or close the shared read snapshot.
        return nullcontext(self._conn)

    def _check(self, conn):
        if conn is not self._conn or not conn.in_transaction:
            raise ValueError("market snapshot connection mismatch")

    def _read_days(self, market, after_date, limit, through_date, complete_only):
        return tuple(super().market_days(self._conn, market=market, after_date=after_date,
                   limit=limit, through_date=through_date, complete_only=complete_only))

    def market_days(self, conn, *, market, after_date, limit, through_date=None, complete_only=False):
        self._check(conn)
        return list(self._days(market, after_date, limit, through_date, complete_only))

    def _read_indices(self, market, start_dd, end_dd):
        return super().index_rows(self._conn, market=market, start_dd=start_dd, end_dd=end_dd)

    def index_rows(self, conn, *, market, start_dd, end_dd):
        self._check(conn)
        return deepcopy(self._indices(market, start_dd, end_dd))
