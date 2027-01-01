"""P4 L1 paired decision replay. Not execution-performance validation."""
from __future__ import annotations

from app.prospective.models import digest_json
from .research_manifest import require
from .selection_policy_pin import restore_selection_policy_pin

VERSION = "MASTER_P4_PAIRED_DECISION_REPLAY_V2"


def research_pins(manifest, baseline, definitions):
    require(all(baseline.get(k)==manifest["baseline"].get(k) for k in
                ("policy_id","policy_hash","operating_strategies","scanner_baseline"))
            and baseline.get("policy_hash_valid") is True,
            "RESEARCH_BASELINE_CHANGED","운영 기준선 변경")
    keys=manifest["baseline_strategy_keys"]
    candidate=manifest["candidate_keys"]
    require(len(keys)==len(set(keys)) and len(candidate)==len(set(candidate))
            and candidate and set(candidate)<set(keys) and "no_trade" not in keys,
            "RESEARCH_SCOPE_INVALID","전략 집합 비교 범위 오류")
    registered={r["strategy_key"]:r["definition_hash"] for r in manifest["research_strategy_definitions"]}
    require(set(registered)==set(keys) and all(definitions.get(k)==registered[k] for k in keys),
            "RESEARCH_STRATEGY_CHANGED","전략 정의 불일치")
    rows=baseline["operating_strategies"]
    require(sorted(r["strategy_key"] for r in rows)==sorted(keys),
            "RESEARCH_SCOPE_INVALID","기준 전략 식별 오류")
    for r in rows:
        require(not r.get("definition_hash") or r["definition_hash"]==registered[r["strategy_key"]],
                "RESEARCH_STRATEGY_CHANGED","기준 전략 정의 불일치")
    scanner=baseline["scanner_baseline"]
    payload={**baseline,"scanner_baseline_id":scanner["baseline_id"],
             "production_fingerprint":scanner["production_fingerprint"],
             "production_policy_fingerprint":scanner["production_policy_fingerprint"]}
    base=restore_selection_policy_pin(payload)
    # Keep ordering and identity of retained strategies exactly as on the
    # baseline pin, including unverified legacy identity. Never mint an
    # approval artifact or make the legacy identities look verified.
    retained=[r for r in rows if r["strategy_key"] in candidate]
    identity=digest_json({"version":VERSION,"manifest_hash":manifest["manifest_hash"],
                          "baseline_policy_hash":base.policy_hash,"operating_strategies":retained})
    research=restore_selection_policy_pin({**payload,"policy_id":"RESEARCH_ONLY_"+identity,
        "policy_hash":identity,"policy_source":"ISOLATED_RESEARCH_ONLY",
        "operating_strategies":retained})
    return base,research


def choose_development_signal(plan,day):
    require(plan["development_status"]=="CALENDAR_SPLIT_READY",
            "RESEARCH_SPLIT_NOT_READY","개발 검증 구간 확인 필요")
    matches=[(f["fold"],s) for f in plan["folds"] if f["status"]=="CALENDAR_SPLIT_READY"
             for s in f["test"]["signals"] if s["signal_date"]==day]
    require(len(matches)==1,"RESEARCH_SIGNAL_OUTSIDE_DEVELOPMENT","개발 검증 신호일만 실행 가능")
    return {"fold":matches[0][0],**matches[0][1]}


def project_result(result,pin,day):
    require(result.get("requested_as_of")==day and
            result.get("data_dates")=={"KOSPI":day,"KOSDAQ":day} and
            result.get("market_scope")=="ALL" and result.get("partial_data") is False
            and result.get("scanner_cache_hit") is False,
            "RESEARCH_REPLAY_INCOMPLETE","확정 일봉·시장 범위·실행 상태 불일치")
    require(result.get("strategy_selection_policy")==pin.metadata(),
            "RESEARCH_PIN_MISMATCH","실행 전략 pin 불일치")
    fingerprint=result.get("input_fingerprint") or {}
    require(bool(fingerprint.get("id")) and set(fingerprint.get("markets",{}))=={"KOSPI","KOSDAQ"}
            and all(r.get("date")==day and r.get("stock_rows",0)>0 and r.get("stock_hash") and r.get("index_hash")
                    for r in fingerprint["markets"].values()),
            "RESEARCH_INPUT_UNVERIFIED","당일 입력 지문 확인 불가")
    require(result.get("diagnostics",{}).get("network_requests")==0,
            "RESEARCH_NETWORK_BLOCKED","외부 조회 검증 실패")
    projected=[]
    seen=set()
    for group,rows in (("TOP",result["candidates"]),("MORE",result["more_candidates"])):
        for r in rows:
            identity=(r["market"],r["code"])
            require(identity not in seen and identity[0] in {"KOSPI","KOSDAQ"}
                    and r.get("data_date")==day and r.get("strategy") in pin.operating_strategy_keys,
                    "RESEARCH_RESULT_IDENTITY_INVALID","후보 식별 또는 전략 범위 오류")
            seen.add(identity)
            projected.append({"market":identity[0],"ticker":identity[1],"group":group,
                "rank":(r.get("priority") or {}).get("rank"),"strategy":r["strategy"],
                "action":r.get("action"),"candidate_state":r.get("candidate_state"),
                "risk":(r.get("risk") or {}).get("status"),"strategy_version_id":r.get("strategy_version_id"),
                "definition_hash":r.get("strategy_definition_hash"),
                "current_price":r.get("current_price"),
                "entry_risk_guide":r.get("entry_risk_guide"),
                "risk_warning":(r.get("risk") or {}).get("warning")})
    summary=result["summary"]
    require(type(summary.get("universe_total")) is int and summary["universe_total"]>0,
            "RESEARCH_UNIVERSE_INVALID","모집단 확인 불가")
    return {"input_fingerprint":fingerprint,"policy":pin.metadata(),"candidates":projected,
            "summary":{k:summary.get(k) for k in ("universe_total","quick_analyzed","deep_analyzed",
                                                 "candidate_count","shown_count","data_insufficient")}}


def compare_pair(manifest,signal,base,candidate,*,input_hash,plan_hash):
    require(base["input_fingerprint"]==candidate["input_fingerprint"] and
            base["summary"]["universe_total"]==candidate["summary"]["universe_total"],
            "RESEARCH_INPUT_MISMATCH","두 실행의 당일 입력 또는 모집단 불일치")
    require(base.get("exit_mapping_hash")==candidate.get("exit_mapping_hash"),
            "RESEARCH_EXIT_MAPPING_CHANGED","두 실행의 종료 정책 판본 불일치")
    def indexed(arm):
        return {(r["market"],r["ticker"]):r for r in arm["candidates"]}
    a,b=indexed(base),indexed(candidate)
    rows=[]
    for key in sorted(a.keys()|b.keys()):
        old,new=a.get(key),b.get(key)
        state="BOTH_UNCHANGED" if old==new else "BOTH_CHANGED" if old and new else "BASELINE_ONLY" if old else "CANDIDATE_ONLY"
        rows.append({"market":key[0],"ticker":key[1],"status":state,"baseline":old,"candidate":new})
    body={"version":VERSION,"manifest_id":manifest["id"],"manifest_hash":manifest["manifest_hash"],
          "plan_hash":plan_hash,"signal":signal,"source_snapshot_hash":input_hash,
          "status":"PAIRED_DECISION_REPLAY_REFERENCE","baseline":base,"candidate":candidate,
          "comparison":rows,"returned_only":True,"performance":None,
          "holdout_accessed":False,"point_in_time_verified":False,"costs_verified":False,
          "independent_shadow_verified":False,"learning_eligible":False,"production_change_allowed":False,
          "limitations":["CURRENT_LOCAL_VINTAGE","RETURNED_CANDIDATES_ONLY",
                         "NO_FILL_COST_OR_RETURN_VALIDATION","DEVELOPMENT_ONLY","Q7_UNAPPROVED"]}
    return {**body,"report_hash":digest_json(body)}
