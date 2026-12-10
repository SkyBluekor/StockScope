from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from pathlib import Path

import pytest

from app.market.session_calendar_s21 import closure_evidence
from tools.data.analyze_strategy01_existing10 import (
    ReadOnlyExitRegistry, _summary, _loss_diagnostics, _market_close_context, checked_rows, coverage_hash_candidates,
    open_readonly, study, study_bundle, summary_view, write_json_report,
)


def _db(tmp_path: Path, *, sessions: int = 140) -> tuple[Path, str, list[str]]:
    path = tmp_path / "market.db"
    dates = []
    cursor = date(2026, 1, 1)
    while len(dates) < sessions:
        if closure_evidence(cursor) is None:
            dates.append(cursor.strftime("%Y%m%d"))
        cursor += timedelta(days=1)
    with sqlite3.connect(path) as con:
        con.executescript("""
            CREATE TABLE day_status(
                market TEXT, bas_dd TEXT, kind TEXT, status TEXT,
                PRIMARY KEY (market,bas_dd,kind));
            CREATE TABLE main_index_daily(
                market TEXT,bas_dd TEXT,row_json TEXT,
                PRIMARY KEY(market,bas_dd));
            CREATE TABLE stock_daily(
                market TEXT,bas_dd TEXT,stock_code TEXT,row_json TEXT,
                PRIMARY KEY(market,bas_dd,stock_code));
        """)
        for index, day in enumerate(dates):
            for market, code in (("KOSPI", "005930"), ("KOSDAQ", "171090")):
                for kind in ("stock", "index"):
                    con.execute("INSERT INTO day_status VALUES (?,?,?,?)",
                                (market, day, kind, "data"))
                con.execute("INSERT INTO main_index_daily VALUES (?,?,?)",
                            (market, day, json.dumps({
                                "date": day,
                                "close": 2500 + index * .3,
                                "change_rate": .15,
                            })))
                close = 100 + index * .12
                con.execute("INSERT INTO stock_daily VALUES (?,?,?,?)",
                            (market, day, code, json.dumps({
                                "date": day, "code": code, "open": close - .1,
                                "high": close + 1.2, "low": close - 1.1,
                                "close": close, "trade_value": 2_000_000_000,
                                "volume": 200_000,
                            })))
    return path, dates[-1], dates


def test_strategy01_missing_database_is_never_created(tmp_path: Path):
    absent = tmp_path / "missing.db"
    with pytest.raises(FileNotFoundError):
        open_readonly(absent)
    assert not absent.exists()


def test_strategy01_insufficient_common_history_is_explicit_and_readonly(tmp_path: Path):
    path, end, _ = _db(tmp_path, sessions=125)
    previous = (path.stat().st_size, path.stat().st_mtime_ns)
    with open_readonly(path) as conn:
        report = study(conn, end=end, days=40, warmup=120, check_only=True)
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("DELETE FROM stock_daily")
    assert report["status"] == "DATA_INSUFFICIENT"
    assert report["reason"] == "INSUFFICIENT_COMMON_WARMUP_AND_EVALUATION_SESSIONS"
    assert report["required_common_sessions"] == 160
    assert report["production_decision_approved"] is False
    assert report["network_requests"] == report["db_writes"] == 0
    assert report["horizons"]["SHORT"]["support_status"] == "EVALUATION_PENDING"
    assert (path.stat().st_size, path.stat().st_mtime_ns) == previous


def test_strategy01_readonly_sample_selection_and_gap_detection(tmp_path: Path):
    path, end, days = _db(tmp_path, sessions=140)
    with open_readonly(path) as conn:
        result = study(conn, end=end, days=20, warmup=120,
                       per_market=1, check_only=True)
    assert result["status"] == "READY_TO_RESEARCH"
    assert result["sample"]["selected"] == [
        {"market": "KOSPI", "code": "005930"},
        {"market": "KOSDAQ", "code": "171090"},
    ]
    with sqlite3.connect(path) as conn:
        conn.execute(
            "DELETE FROM stock_daily WHERE market='KOSPI' AND stock_code='005930' AND bas_dd=?",
            (days[-1],),
        )
    with open_readonly(path) as conn:
        missing = study(conn, end=end, days=20, warmup=120,
                        per_market=1, check_only=True)
    assert missing["status"] == "READY_TO_RESEARCH"
    assert missing["sample"]["selected"] == [{"market": "KOSDAQ", "code": "171090"}]
    assert any(row.get("code") == "005930" and row["reason"] == "STOCK_INCOMPLETE"
               for row in missing["sample"]["exclusions"])


def test_strategy01_ignores_empty_holiday_markers_but_not_partial_data(tmp_path: Path):
    # An extra date in the cache is NOT necessarily a trading day.
    # Holiday/closure status='empty' must never block 160 complete KRX sessions.
    path, end, _ = _db(tmp_path, sessions=160)
    closed_day = "20260103"  # non-trading synthetic day inside the selected range
    before = (path.stat().st_size, path.stat().st_mtime_ns)
    with sqlite3.connect(path) as con:
        for market in ("KOSPI", "KOSDAQ"):
            for kind in ("stock", "index"):
                con.execute(
                    "INSERT INTO day_status VALUES (?,?,?,?)",
                    (market, closed_day, kind, "empty"),
                )
    stable = (path.stat().st_size, path.stat().st_mtime_ns)
    with open_readonly(path) as conn:
        valid = study(conn, end=end, days=40, warmup=120, per_market=1,
                      check_only=True)
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("UPDATE day_status SET status='data'")
    assert valid["status"] == "READY_TO_RESEARCH"
    assert valid["ignored_nontrading_marker_dates"]["count"] == 1
    assert valid["ignored_nontrading_marker_dates"]["sample"] == [closed_day]
    assert (path.stat().st_size, path.stat().st_mtime_ns) == stable

    # The same date has a KOSPI stock-data marker but lacks 3 other data
    # markers. That is an incomplete source session, not a holiday.
    with sqlite3.connect(path) as con:
        con.execute(
            "UPDATE day_status SET status='data' WHERE market='KOSPI'"
            " AND bas_dd=? AND kind='stock'",
            (closed_day,),
        )
    with open_readonly(path) as conn:
        partial = study(conn, end=end, days=40, warmup=120, per_market=1,
                        check_only=True)
    assert partial["status"] == "DATA_INSUFFICIENT"
    assert partial["reason"] == "PARTIAL_KRX_MARKET_DAYS"
    assert closed_day in partial["partial_dates_sample"]
    assert partial["ignored_nontrading_marker_dates"]["count"] == 0


def test_strategy01_does_not_bootstrap_production_exit_mapping(tmp_path: Path):
    runtime = tmp_path / "research"
    runtime.mkdir()
    (runtime / "exit_policy_validation_report.json").write_text(
        '{"status":"COMPLETED","strategies":[]}', encoding="utf-8",
    )
    registry = ReadOnlyExitRegistry(runtime_dir=runtime)
    baseline = registry.resolve("pullback")
    assert baseline.policy_id == "TARGET1_FULL_EXIT"
    assert baseline.fallback_used is True
    assert not (runtime / "exit_policy_production.json").exists()


def test_strategy01_empty_trade_metrics_are_missing_not_zero():
    values = _summary([])
    assert values["closed_trades"] == 0
    assert values["win_rate_pct"] is None
    assert values["expectancy_pct"] is None
    assert values["profit_factor"] is None


def test_strategy01_reuses_ten_strategy_engine_on_existing_data(tmp_path: Path):
    path, end, _ = _db(tmp_path, sessions=140)
    previous = (path.stat().st_size, path.stat().st_mtime_ns)
    with open_readonly(path) as conn:
        result = study(conn, end=end, days=20, warmup=120, per_market=1,
                       cost=.3, max_hold=20, check_only=False)
    assert result["status"] == "RESEARCH_DESCRIPTIVE_ONLY"
    assert len(result["strategy_results"]) == 10
    assert result["sample"]["evaluated"][0]["signal_snapshots"] >= 2
    assert result["horizon_policy_approved"] is False
    assert result["policy_activation"] is False
    assert result["assumptions"]["round_trip_cost_pct_assumed"] == .3
    assert result["strategy_results"][0]["temporal_split"]["status"] == "DESCRIPTIVE_NOT_OOS"
    assert (path.stat().st_size, path.stat().st_mtime_ns) == previous


def test_grouped_research_freezes_sample_and_compares_all_ten_without_writes(tmp_path):
    path, end, dates = _db(tmp_path, sessions=140)
    # Provide the actual index identity required by the stricter calendar
    # reader. Deliberately keep an unrecorded weekday in the local history.
    missing=dates[125]
    with sqlite3.connect(path) as conn:
        for market,name in (("KOSPI","코스피"),("KOSDAQ","코스닥")):
            for day,raw in conn.execute("SELECT bas_dd,row_json FROM main_index_daily WHERE market=?",(market,)).fetchall():
                row=json.loads(raw)
                row["name"]=name
                conn.execute("UPDATE main_index_daily SET row_json=? WHERE market=? AND bas_dd=?",
                             (json.dumps(row),market,day))
        for table in ("day_status","main_index_daily","stock_daily"):
            conn.execute(f"DELETE FROM {table} WHERE bas_dd=?",(missing,))
    # Retain sufficient common sessions after the gap.
    # 139 available; choose the existing minimum window with one added day.
    extra=(date.fromisoformat(f"{end[:4]}-{end[4:6]}-{end[6:]}")+timedelta(days=1))
    while closure_evidence(extra) is not None:
        extra+=timedelta(days=1)
    raw=extra.strftime("%Y%m%d")
    with sqlite3.connect(path) as conn:
        for market,name,code in (("KOSPI","코스피","005930"),("KOSDAQ","코스닥","171090")):
            for kind in ("stock","index"):
                conn.execute("INSERT INTO day_status VALUES(?,?,?,?)",(market,raw,kind,"data"))
            conn.execute("INSERT INTO main_index_daily VALUES(?,?,?)",(market,raw,json.dumps({"date":raw,"name":name,"close":2500,"change_rate":0.1})))
            conn.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,raw,code,json.dumps({"date":raw,"code":code,"open":115,"high":117,"low":114,"close":116,"trade_value":2000000000,"volume":200000})))
    runtime=tmp_path/"no_policy"
    before=path.read_bytes()
    with open_readonly(path) as conn:
        blocked=study_bundle(conn,end=extra.isoformat(),holding_periods=[20,5,10],cost=.3,
                             days=20,warmup=120,per_market=1,runtime_dir=runtime)
        assert blocked["reason"]=="CALENDAR_UNRESOLVED"
        assert blocked["scenario_reports"]==[]
        result=study_bundle(conn,end=extra.isoformat(),holding_periods=[20,5,10],cost=.3,
                            days=20,warmup=120,per_market=1,runtime_dir=runtime,
                            allow_unresolved_calendar=True)
        assert not conn.in_transaction
    assert result["status"]=="GROUPED_DESCRIPTIVE_ONLY"
    assert result["research_holding_limits"]==[5,10,20]
    assert len(result["comparisons"])==10
    assert all(len(r["scenarios"])==3 for r in result["comparisons"])
    assert result["calendar"]["status"]=="UNRESOLVED"
    assert f"{missing[:4]}-{missing[4:6]}-{missing[6:]}" in result["calendar"]["unresolved"]["KOSPI"]
    assert result["horizon_policy_approved"] is False
    assert result["production_decision_approved"] is False
    assert result["network_requests"]==result["db_writes"]==0
    assert not runtime.exists()
    assert path.read_bytes()==before


def test_grouped_check_only_preserves_insufficient_data_and_rejects_duplicate_limits(tmp_path):
    path,end,_=_db(tmp_path,sessions=125)
    iso=f"{end[:4]}-{end[4:6]}-{end[6:]}"
    with open_readonly(path) as conn:
        result=study_bundle(conn,end=iso,holding_periods=[5,20],cost=.3,days=20,
                            warmup=120,per_market=1,check_only=True)
        assert result["status"]=="DATA_INSUFFICIENT"
        assert result["scenario_reports"]==[]
        assert result["comparisons"]==[]
        with pytest.raises(ValueError):
            study_bundle(conn,end=iso,holding_periods=[5,5],cost=.3,check_only=True)


def test_grouped_research_rejects_wrong_stock_identity_and_one_market_sample(tmp_path):
    path,end,_=_db(tmp_path,sessions=140)
    with sqlite3.connect(path) as conn:
        day,raw=conn.execute("SELECT bas_dd,row_json FROM stock_daily WHERE market='KOSPI' ORDER BY bas_dd LIMIT 1").fetchone()
        row=json.loads(raw)
        row["code"]="999999"
        conn.execute("UPDATE stock_daily SET row_json=? WHERE market='KOSPI' AND bas_dd=?",
                     (json.dumps(row),day))
    iso=f"{end[:4]}-{end[4:6]}-{end[6:]}"
    before=path.read_bytes()
    with open_readonly(path) as conn:
        report=study_bundle(conn,end=iso,holding_periods=[5,20],cost=.3,
                            days=20,warmup=120,per_market=1,check_only=True,
                            allow_unresolved_calendar=True)
    assert report["reason"]=="BOTH_MARKETS_NOT_COVERED"
    assert report["scenario_reports"]==[]
    assert path.read_bytes()==before


def test_fixed_coverage_hash_cohort_is_disjoint_and_never_uses_returns(tmp_path):
    path,end,days=_db(tmp_path,sessions=140)
    with sqlite3.connect(path) as con:
        for market,name,original in (("KOSPI","코스피","005930"),("KOSDAQ","코스닥","171090")):
            for day,raw in con.execute("SELECT bas_dd,row_json FROM main_index_daily WHERE market=?",(market,)).fetchall():
                row=json.loads(raw)
                row["name"]=name
                con.execute("UPDATE main_index_daily SET row_json=? WHERE market=? AND bas_dd=?",
                            (json.dumps(row),market,day))
            rows=con.execute("SELECT bas_dd,row_json FROM stock_daily WHERE market=? AND stock_code=?",
                             (market,original)).fetchall()
            for code in ("000100","000101","000102","000103"):
                for day,raw in rows:
                    row=json.loads(raw)
                    row["code"]=code
                    con.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,day,code,json.dumps(row)))
            # An incomplete symbol cannot enter the complete-coverage pool.
            con.execute("INSERT INTO stock_daily VALUES(?,?,?,?)",(market,days[-1],"000001","{}"))
    before=path.read_bytes()
    iso=f"{end[:4]}-{end[4:6]}-{end[6:]}"
    with open_readonly(path) as conn:
        old=study(conn,end=end,days=20,warmup=120,per_market=2,check_only=True)
        old_keys={(r["market"],r["code"]) for r in old["sample"]["selected"]}
        pool=coverage_hash_candidates(conn,"KOSPI",days,20261207)
        assert len(pool)==5 and "000001" not in pool
        assert pool==coverage_hash_candidates(conn,"KOSPI",days,20261207)
        args=dict(end=iso,holding_periods=[5,10],cost=.3,days=20,warmup=120,
                  per_market=2,sample_seed=20261207,exclude_legacy_prefix=2)
        result=study_bundle(conn,**args,runtime_dir=tmp_path/"no-policy",diagnostics=True)
        assert result["status"]=="GROUPED_DESCRIPTIVE_ONLY"
        cohort=result["preflight"]["sample"]
        new_keys={(r["market"],r["code"]) for r in cohort["selected"]}
        assert len(new_keys)==4 and new_keys.isdisjoint(old_keys)
        assert cohort["sampling"]["markets"]["KOSPI"]["complete_coverage_pool_count"]==5
        assert cohort["sampling"]["independent_temporal_holdout"] is False
        assert all(arm["sample"]["selected"]==cohort["selected"] for arm in result["scenario_reports"])
        assert len(result["comparisons"])==10
        assert result["production_decision_approved"] is False
        for arm in result["scenario_reports"]:
            for row in arm["strategy_results"]:
                diag=row["loss_diagnostics"]
                assert all(diag["aggregate"][k]==v for k,v in row["closed_metrics"].items())
                assert sum(x["closed_trades"] for x in diag["by_symbol"])==row["closed_metrics"]["closed_trades"]
                assert sum(x["censored"] for x in diag["by_symbol"])==row["end_of_data_censored"]
                context=row["market_close_context"]
                assert context["closed_trade_count"]==row["closed_metrics"]["closed_trades"]
                assert context["aggregate"]["paired_count"]+context["missing_count"]==context["closed_trade_count"]
                assert sum(context["missing_reasons"].values())==context["missing_count"]
                assert sum(x["paired_count"] for x in context["by_market_regime"])==context["aggregate"]["paired_count"]
                assert row["flat_cash_trade_context"]["mean_trade_difference_pp"]==row["closed_metrics"]["expectancy_pct"]
        view=summary_view(result)
        assert view["comparisons"]==result["comparisons"]
        assert view["scenario_reports"][0]["partitions"][0]["by_market"]==result["scenario_reports"][0]["strategy_results"][0]["by_market"]
        assert "strategy_results" not in view["scenario_reports"][0]
        short=study_bundle(conn,**(args|{"per_market":4}),check_only=True)
        assert short["reason"]=="HASHED_COHORT_SHORTFALL"
        assert short["comparisons"]==[]
        with pytest.raises(ValueError):
            study(conn,end=end,days=20,warmup=120,exclude_legacy_prefix=2)
    assert path.read_bytes()==before
    assert not (tmp_path/"no-policy").exists()


def test_loss_diagnostics_reconcile_and_exclude_censored_trades():
    def trade(net, gross, reason, day):
        return {"net_return_pct": net, "gross_return_pct": gross, "exit_reason": reason,
                "holding_days": 2, "entry_date": day, "market_regime": "RANGE",
                "entry_timing_state": "READY"}
    rows = [("KOSPI", {"research_symbol": "005930", "risk_blocked_signals": 1,
                      "trade_history": [trade(2, 2.3, "TARGET_1", "20260601"),
                                        trade(-4, -3.7, "STOP_GAP", "20260603"),
                                        trade(-100, -99.7, "END_OF_DATA", "20260605")]}),
            ("KOSDAQ", {"research_symbol": "171090", "risk_blocked_signals": 0,
                       "trade_history": [trade(0, .3, "TIME_STOP", "20260601")]})]
    diag = _loss_diagnostics(rows)
    agg = diag["aggregate"]
    assert agg["closed_trades"] == 3
    assert agg["winning_trades"] == agg["losing_trades"] == agg["flat_trades"] == 1
    assert agg["mean_win_pct"] == 2 and agg["mean_loss_pct"] == -4
    assert agg["net_return_sum_pct"] == -2 and agg["mean_cost_drag_pct"] == .3
    assert {g["group"] for g in diag["groups"]["exit_reason"]} == {"TARGET_1", "STOP_GAP", "TIME_STOP"}
    for group in diag["groups"].values():
        assert sum(g["closed_trades"] for g in group) == 3
        assert sum(g["net_return_sum_pct"] for g in group) == -2
    assert diag["by_symbol"][0]["censored"] == 1
    assert len(diag["worst_losing_trades"]) == 1
    assert diag["worst_losing_trades"][0]["exit_reason"] == "STOP_GAP"


def test_research_report_output_utf8_no_overwrite(tmp_path):
    path = tmp_path / "report.json"
    payload = {"status": "검증", "db_writes": 0}
    write_json_report(path, payload)
    assert json.loads(path.read_text(encoding="utf-8")) == payload
    with pytest.raises(FileExistsError):
        write_json_report(path, {"status": "changed"})
    assert json.loads(path.read_text(encoding="utf-8")) == payload
    with pytest.raises(ValueError):
        write_json_report(tmp_path / "market.db", payload)
    assert not (tmp_path / "market.db").exists()


def test_market_close_context_pairs_same_sessions_and_keeps_missing_separate():
    def trade(entry, exit, reason="STOP", regime="TREND_DOWN", net=-2):
        return {"entry_date":entry, "exit_date":exit, "signal_date":"2026-06-01",
                "exit_reason":reason, "market_regime":regime, "net_return_pct":net}
    records=[("KOSPI", {"research_symbol":"005930", "trade_history":[
        trade("2026-06-02","2026-06-04"),
        trade("20260602","20260602"),
        trade("20260602","20260605"),
        trade("20260602","20260604",reason="END_OF_DATA",net=-100),
    ]}), ("KOSDAQ", {"research_symbol":"171090", "trade_history":[
        trade("20260602","20260604",regime="RANGE",net=1),
    ]})]
    prices={("KOSPI","005930"):{"20260602":(100,1000),"20260604":(98,950)},
            ("KOSDAQ","171090"):{"20260602":(100,1000),"20260604":(101,1020)}}
    report=_market_close_context(records,prices)
    assert report["status"]=="DESCRIPTIVE_ONLY"
    assert report["closed_trade_count"]==4
    assert report["aggregate"]["paired_count"]==2
    assert report["missing_count"]==2
    assert report["missing_reasons"]=={"MISSING_OR_INVALID_CLOSE":1,"SAME_SESSION_NO_CLOSE_INTERVAL":1}
    assert report["aggregate"]["mean_relative_close_return_pp"]==1
    assert report["aggregate"]["market_down_pairs"]==1
    assert report["aggregate"]["outperforming_pairs"]==1
    assert report["aggregate"]["distinct_signal_dates"]==1
    groups={g["market"]:g for g in report["by_market_regime"]}
    assert groups["KOSPI"]["mean_relative_close_return_pp"]==3
    assert groups["KOSDAQ"]["mean_relative_close_return_pp"]==-1
    assert "CLOSE_TO_CLOSE_NOT_ACTUAL_FILL_TIMES" in report["limitations"]
    empty=_market_close_context(records,{})
    assert empty["status"]=="NO_COMPARABLE_INTERVALS"
    assert empty["aggregate"]["mean_relative_close_return_pp"] is None
    assert empty["missing_count"]==4
