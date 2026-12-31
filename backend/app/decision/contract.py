"""Validate the new local projection before it becomes an immutable diagnostic.
The client computes hypothetical budget decisions; this service never trusts a
client record as authority to trade or to activate an investment policy.
"""
POLICY = "PHASE5A_ENTRY_CONTRACT_V1"
PRICE_OBSERVATION = {"decision_scope": "PRICE_OBSERVATION", "entry_approval": "UNVERIFIED"}


def validate_snapshot(payload: dict) -> None:
    if payload["policy_version"] != POLICY:
        return
    seen = set()
    required = {"EXCLUDED", "HELD", "RISK", "ENTRY", "STRATEGY", "SIZE",
                "H5_EXPECTED", "H5_WITHOUT_BEST", "H10_EXPECTED",
                "H10_WITHOUT_BEST", "RATIO", "PLAN_BAND", "STORED_EVIDENCE", "UNIQUE"}
    for row in payload["rows"]:
        key = row["market"], row["code"]
        if key in seen:
            raise ValueError("duplicate decision instrument")
        seen.add(key)
        if row["action"] == "매수 검토" or row["shares"]:
            if row["action"] != "매수 검토" or not row["shares"]:
                raise ValueError("allocation and eligibility mismatch")
            if not (row["entry_min"] and row["entry_max"] and row["price"]
                    and 0 < row["entry_min"] <= row["price"] <= row["entry_max"]):
                raise ValueError("invalid conditional price band")
            gates = {g["code"]: g["state"] for g in row["gates"]}
            if not all(gates.get(k) == "PASS" for k in required):
                raise ValueError("incomplete eligibility evidence")
            if gates.get("LOSS") not in {"PASS", "NOT_RUN"}:
                raise ValueError("loss limit not evaluated")
