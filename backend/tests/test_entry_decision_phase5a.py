from copy import deepcopy
import pytest
from app.decision.contract import POLICY, validate_snapshot
from app.holdings.watch_entry import assess_close


def test_watch_close_is_observation_not_entry_approval():
    plan = dict(date="2026-12-30", revision="r", status="READY", kind="RANGE",
                low=9500, high=11000, stop=9000, target=13000, eligible=True, entry="WAIT")
    r = assess_close(plan, 10000)
    assert r["decision_scope"] == "PRICE_OBSERVATION"
    assert r["entry_approval"] == "UNVERIFIED"


def test_new_decision_contract_rejects_invalid_allocation():
    codes = ["EXCLUDED", "HELD", "RISK", "ENTRY", "STRATEGY", "SIZE", "H5_EXPECTED",
             "H5_WITHOUT_BEST", "H10_EXPECTED", "H10_WITHOUT_BEST", "RATIO", "PLAN_BAND", "STORED_EVIDENCE", "UNIQUE"]
    row = dict(market="KOSDAQ", code="411080", action="매수 검토", shares=1,
               entry_min=9500, entry_max=11000, price=10000,
               gates=[dict(code=k, state="PASS") for k in codes]+[dict(code="LOSS", state="NOT_RUN")])
    body = dict(policy_version=POLICY, rows=[row])
    validate_snapshot(body)
    for patch in [dict(entry_min=None), dict(action="매수 제외"), dict(gates=[]), dict(price=12000), dict(shares=0)]:
        bad = deepcopy(body)
        bad["rows"][0].update(patch)
        with pytest.raises(ValueError):
            validate_snapshot(bad)
    body["rows"].append(deepcopy(row))
    with pytest.raises(ValueError,match="duplicate"):
        validate_snapshot(body)
