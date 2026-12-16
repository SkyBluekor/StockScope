import sqlite3
from contextlib import closing

import pytest

from app.prospective.capture_market_batch import CaptureMarketBatch
from app.prospective.evaluation import ReadOnlyMarketEvidence


def test_shared_market_queries_are_equal_and_not_mutable(tmp_path):
    path=tmp_path/"market.db"
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
          CREATE TABLE day_status(market TEXT,bas_dd TEXT,kind TEXT,status TEXT);
          CREATE TABLE stock_daily(market TEXT,bas_dd TEXT);
          CREATE TABLE main_index_daily(market TEXT,bas_dd TEXT,row_json TEXT);
          INSERT INTO day_status VALUES ('KOSPI','20260914','stock','data'),('KOSPI','20260914','index','data');
          INSERT INTO stock_daily VALUES ('KOSPI','20260914');
          INSERT INTO main_index_daily VALUES ('KOSPI','20260914','{"close":3000}');
        """)
        db.commit()
    source=ReadOnlyMarketEvidence(path)
    with closing(source.connect()) as db:
        db.execute("BEGIN")
        trace=[]
        db.set_trace_callback(trace.append)
        batch=CaptureMarketBatch(path,db)
        q=dict(market="KOSPI",after_date="2026-09-11",limit=20,through_date="2026-09-14",complete_only=True)
        iq=dict(market="KOSPI",start_dd="20260911",end_dd="20260914")
        expected_days=source.market_days(db,**q)
        expected_index=source.index_rows(db,**iq)
        trace.clear()
        with batch.connect() as current:
            days=batch.market_days(current,**q)
            indices=batch.index_rows(current,**iq)
            assert days==expected_days and indices==expected_index
            days.clear()
            indices[0]["close"]=0
        with batch.connect() as current:
            assert batch.market_days(current,**q)==expected_days
            assert batch.index_rows(current,**iq)==expected_index
        assert sum("FROM day_status" in s for s in trace)==1
        assert sum("FROM main_index_daily" in s and "SELECT bas_dd,row_json" in s for s in trace)==1
        assert db.in_transaction
        assert batch.market_days(db,**{**q,"limit":1})==expected_days
        assert sum("FROM day_status" in s for s in trace)==2
    with closing(source.connect()) as db:
        with pytest.raises(ValueError):
            CaptureMarketBatch(path,db)
        db.execute("BEGIN")
        batch=CaptureMarketBatch(path,db)
        assert batch.market_days(db,**q)==expected_days
        assert batch._days.cache_info().misses==1


def test_automatic_archive_requires_expected_confirmed_date(tmp_path,monkeypatch):
    from app.api import prospective as api
    from app.prospective.paper_history import PaperHistory
    from datetime import date
    store=PaperHistory(tmp_path/"history.sqlite3")
    monkeypatch.setattr(api,"_paper_history",lambda:(store,tmp_path/"sim.db",tmp_path/"market.db"))
    monkeypatch.setattr(api,"review_saved_portfolio",lambda *a,**k:{"status":"READY","assumptions":{"cutoff":"2026-09-14"}})
    request=api.PaperHistoryRequest(expected_cutoff=date(2026,9,15))
    response=api.calculate_and_archive_paper_portfolio(request)
    assert response["archive"]=={"status":"NOT_SAVED","reason":"CONFIRMED_DATE_CHANGED"}
    assert not store.path.exists()
