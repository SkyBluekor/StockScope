# StockScope 5차 통합 사전 연구
## 데이터·판단 통합, 탐색 품질, 사용성 및 적응형 운영

- 연구 기준: v0.8.3 (2026-12-31 KST). 로컬 `phase2`의 현재 작업 트리; GitHub 개발 브랜치 `codex/p0-01-mvp-c1-c2-integration-20261022` 릴리스 커밋 `782e43fe28fa45eb2925b83ada923367d91efe1f`의 주요 7개 파일(main.tsx, LiveScanner.tsx, ScannerPanel.tsx, candidateScreen.ts, scanner.py, watch_entry.py, 통합 명세)의 blob 일치 확인. 로컬 HEAD 자체는 이전 기준이므로 HEAD만으로 버전을 판정하지 않음. 전체 트리 및 사용자 Windows 설치본은 미확인.
- 범위: 기존 명세 §0·§11, v0.6.1/0.6.2 독립 연구, [3차 연구](StockScope-Phase3-Quant-Research.ko.md), 1~4차 구현과 테스트 재사용. 운영 소스·설정·DB·배포 변경 없음. 실험은 별도 복사본에서만 실행.
- 표기: **[코드]** 실제 코드 및 흐름 확인, **[재현]** 격리 실행, **[과거]** 기존 연구 데이터, **[제안]** 향후 설계 및 채택 조건, **[미확인]** 실제 데이터/환경 필요. 파일 경로는 프로젝트 루트 기준이며 행 번호는 조사 스냅샷 기준이다.

## 1. 결론 및 우선순위

StockScope는 현재 보수적인 가격·위험·성과 조건을 갖추고 있지만 **같은 투자 판단을 여러 곳에서 서로 다른 범위로 계산하고, 유효한 진입 계획이 만들어지는지와 배분 여부를 따로 심사하는 구조**다. 따라서 투자할 종목이 없는 이유가 사용자에게 정확히 전달되지 않으며, 동일한 종목의 '가격 충족'이 다른 화면에서는 '매수 제외'로 표시되는 현상이 발생한다.

1. **최우선은 구매 추천 수량 증가가 아니라 판단 계약 통일이다.** 단일 공통 판정 객체(SSOT)를 생성하고 가격 관찰, 최종 진입 적격, 배분, 보유 대응, 분석 진행을 명시적으로 구별한다. 모든 화면이 동일 키의 판정 결과를 읽도록 한다. DB 전체 교체는 불필요하다.
2. **확정 일봉의 배분과 조건부 진입계획은 한 거래 계약으로 결합한다.** 현행 합성 실험에서 진입 계획 0인데 매수 검토 1, 또는 유효 계획 1인데 기준 가격은 장 마감 매수 제외가 재현됐다. 조건부 대기 자체는 합법적인 상태지만 한 카드가 그 구분을 감추면 안 된다.
3. **탐색 결과는 행동 중심으로 재편한다.** 데이터 확보 실패 종목과 매수 제외는 기본 목록에 노출하지 않고 내부 진단/검증에서는 보존한다. 유효 계획 없이 단순 가격 충족한 관심 후보도 기본 목록에 올리지 않는다. 직접 등록한 관심/보유는 그대로 유지한다. 적격 0이면 하나의 결론과 사유, 탐색 범위, 다음 일정/자동화 여부만 표시한다.
4. **현행 추천 정책의 실제 수익성을 입증할 증거는 모자란다.** 5·10일 고정 보유의 동시 강제, 최고값 제거, 전략 검증, 위험 필터가 직렬 적용된다. 추천 감소의 구조는 확인했지만 사용자 500만 원 결과에서 어떤 필터가 부당한 탈락을 만든 것인지는 원본 데이터 없이는 단정할 수 없다. 개별 필터를 임의 완화하지 않는다.
5. **3·4차에서 만든 연구 경로를 활용해 실제 진입/청산 규칙의 비용 후 성과를 검증하고, 승인된 정책만 운영에 승격한다.** 학습 모델·대체 전략·목표 상향·추가 매수는 연구 단계에서 성과와 체결 가능성을 증명해야 한다.
6. **4차 C의 공용 회차·캐시·자동 감시·알림 중복 방지는 유지한다.** 실험에서 기존 테스트가 모두 통과했으므로 무조건 새로 구현하지 않는다. 화면과 독립된 판정 작업, 안정적 식별자, 실패 복구를 추가해 기존 문제를 해결한다.

## 2. 기존 구현 감사: 데이터와 판단의 계약이 다른 이유

### 2.1 현재 실제 실행 경로

| 단계 | 실제 위치/역할 | 현재 계약과 한계 |
|---|---|---|
| 종목·일봉 | `backend/app/api/backtest.py:801–842,975` data-plan/freshness/jobs; `backend/app/api/data_sources.py:237,258` chart / prepare-stream; HistoricalMarketStore | KRX 등 승인 저장 자료의 확정 일봉; 물리적 DB를 합치기보다 저장소별 버전/출처를 연결해야 함 |
| 시세·세션 | `backend/app/api/quotes.py:90,115`; `market_session/service.py`; quote_service.store | KIS real/INTEGRATED 시세, 수신시각과 거래 기준시각 구별. KRX 종가와 통합 현재가는 종가 자체가 다를 가능성; 수신 시간만으로 확정 종가 판정 금지 |
| 빠른 탐색 | `backtest/scanner.py:56–58,1639,2433–2550` 및 `backtest/engine.py:36` | 거래대금 등 기본 조건, 시장별 거래대금 상위 160 한도. 전략 전체 평가 전에 탐색 범위 제한 가능 |
| 정밀 분석·전략 | `scanner.py:1827,2062–2180,2572–2628`; `strategy/engine.py:evaluate_all`; `backtest/historical_evidence.py` | 신호, 가격/위험, 3년 성과; 주된 전략과 현재 조건 기반 순위 후 제한 결과. 3년 증거와 최종 배분 정책이 동일 계약 아님 |
| 확장 탐색 | `prospective/scanner_observer.py:42–89,101–137,139–193` | 빠른 후보 투영, 다음 pool, READY/ENTRY 등 제한된 후보만 과거 검증. 전체 예산 대상과 정밀 완료 수가 다름 |
| 5·10·20일 수익성 | `frontend/src/components/useCandidateScreen.ts`; `services/profitOutlook.ts:105–136` | 차트 GET 3년을 프런트에서 요청하고 정합성 검사 후 추정. 화면/객체 수명에 캐시 결합 |
| 최종 배분 | `services/candidateScreen.ts:13–100`; `seedPlan.ts:39–80`; `entryPlan.ts:18–40` | 일봉 배분 평가와 장중 필요 진입 가격 밴드 별도 산출; 이름이 같아도 최종 승인 범위가 다름 |
| 장중 | `components/LiveScanner.tsx:220–237`; `liveScreen.ts:compareNow,diagnose,closedVerdict`; `market/live_review.py:facts,evaluate,review,discover` | 최근 시세/저장 전략 검사 후 planGate. 시세 기한, 종목·거래소·전략 일치, 시장/업종·위험 조건. 대안 전략 연구용 |
| 관심 | `holdings/workspace_query.py:126–149` current revision; `holdings/watch_entry.py:16–122`; `HoldingSnapshot.tsx:112–113`; `HoldingsWorkspace.tsx:883` | 저장 revision의 전략 가격 관찰. scanner와 동일한 3년/일반 기대수익/자금 배분을 심사하지 않음 |
| 개별 분석·보유 | `backend/app/api/holdings.py:737–760,779–859,944` workspace-context / decision-support / evaluate / apply-plan; holding analysis_history, management, recovery 서비스 | 신규 진입과 실제 포지션 대응 별도. 보유 기록·실제 체결·계획 이력은 독립적으로 유지 |
| 후행 검증 | `api/prospective.py:125–166,296–364`; `prospective/evaluation.py`; `frontend/src/services/{decisionJournal,outlookLedger}.ts` | 원래 추천 및 관찰/가상 실행 기록. 로컬 비교 기록과 백엔드 capture를 버전으로 연결할 필요 |
| 자동 감시 | `App.tsx:1051` EntryMonitorPump; `components/entryMonitor.ts`; `liveScanRound.ts` | 4C 공용 의사결정 호출 및 알림 원장. 별도 일봉 판정 생성기는 아님 |

저장 계층은 HistoricalMarketStore(확정 시세), quote store(수신 틱), HoldingsCatalog(관심/보유 및 분석 revision), prospective capture/evaluator(원래 기록) 등 목적별로 이미 나뉜다. `holdings/catalog.py:86–91`의 SQLite와 `holdings/workspace_query.py:50–72`의 읽기 경로, `prospective/evaluation.py:294`의 읽기 전용 market store를 확인했다. 시세·기준일·수정주가·거래소·전략·비용 정책의 동일성을 **내용 버전**으로 증명해야지 한 DB로 복사하는 것으로 해결되지 않는다. 코드상 기본 DB 경로는 `backend/runtime/market_history/market_history.db` 및 `backend/runtime/holdings/holdings.db`(`holdings/analysis_history.py:23`, `holdings/catalog.py:33`). 사용자 설치본의 실제 경로·크기·데이터 버전·API 호출 로그는 확보하지 못했다.

### 2.2 사용자 사례의 원인과 재현

| 증상 | 확인된 원인 | 판정 |
|---|---|---|
| 샌즈랩: 8,440원, 탐색 ‘전략 근거 약함’ vs 관심 ‘가격 조건 충족’ | scanner의 `screenAllocation`은 검증된 WEAK를 배제. `watch_entry.describe/assess_close`는 저장 rule/stop/target/action을 쓰며 WEAK나 총 표본을 검사하지 않음 | **[코드·재현]** 서로 다른 판단 범위. 관심 화면이 매수 적격을 승인하는 것은 아니나 주제/표시 위계가 오해 유발. 실제 샌즈랩 revision과 capture는 미확보 |
| 벡트로보틱스: 2,745원, 관망 vs 가격 충족 | `assess_close`에서 저장 entry 값이 WAIT여도 range CHECK 가능. 장중 `observe`는 entry를 추가 검사하고, 통과하더라도 과거 성과/가용 자금 검증 필요로 WATCH 반환 | **[코드·재현]** 가격 충족 ≠ 전략 전체 충족. 신규 진입 판정으로 동일화하고 가격 관찰은 보조 필드로 표시 |
| 16 전체 / 18 비교 | `ScannerPanel.tsx:1832–1845` 전체는 분석 미완료/분석 중 제외, 다른 bucket은 전체 comparisonPool 기준. 0+1+7+2+8=18, 18−2=16 | **[코드]** 실제 목록/분모 계약 불일치. 숫자 자체가 산술 오류라기보다 '전체' 라벨이 잘못된 집합 |
| 매수 검토 0, 과도한 제외 | 약한 전략·일반 기대수익·risk·진입·배분의 교집합과 제한 탐색. 사용자 별도 17개 목록 중 11 제외(10 약한 전략, 1 잔여 손익), 6 관망이라는 제공 화면 | **[관찰]** 현재 범위에서 0은 가능하다. 실제 종목별 모든 gate, 자금정책, 분석 완료율 없이는 정상/과도 여부 불명 |
| 매수 검토 ≠ 조건부 계획 | `seedPlan.allocate`는 stop<price<target와 수량 등 평가, `entryPlan.makeEntryPlan`이 비용 후 손익비/유효 가격밴드를 별도 판단하고 planGate가 다시 검사 | **[재현]** 매수 검토 1, 진입계획 0 및 장 마감 제외 사례 확인. 통합 필수 |
| 분석 미완료 반복 | `reviewAction`이 조회 실패·가격 정합성 부족·작은 표본·기대수익 근거 부족을 묶음. `useCandidateScreen`의 missing/failed도 캐시하며 manual reload 전 재시도 없음 | **[코드·재현]** 성과 증거 부족과 처리 실패 혼동; 정책상 합리적인 자동 준비/재시도와 구분 |
| 시세 재평가 후 종가 요약 고정 | `HoldingSnapshot`이 closed 상태에서는 동일 revision의 확정 종가 평가를 유지. KIS 시세는 별도 표시 | **[코드]** 다른 거래소/세션 자료일 수 있음. 가격과 판단을 억지로 동일 수치로 덮지 말고 기준/출처를 함께 표시 |

**합성 재현:** 같은 10,000원, 손절 9,000원, 정상 가격 규칙·500만 원 예산(1슬롯, 0.3% 비용, reserve 0) 조건으로 `screenAllocation/closedVerdict/makeEntryPlan` 및 Python `watch_entry.assess_close` 호출. 탐색 기본 목표 13,000원, 관심 평가 기본 목표 11,500원이며, 각각 동일 목표인 weak/positive 변형을 비교했다. 약한 근거/표본 부족/WAIT를 바꾼 관심 평가의 결과는 모두 `CHECK, 가격 조건 충족`이다. saved_action=NO_TRADE일 때는 EXCLUDE. 목표 10,100이면 `CHECK` 내부 action인 채 title이 '목표 여력 부족'으로 바뀐다. 가격 관찰 결과를 최종 판정으로 쓰면 안 되는 또 다른 사례다.

| 합성 입력만 변경 | 일봉 탐색 | 장 마감 live | 가상 배분/plan |
|---|---|---|---|
| 정상 증거 | 매수 검토 | 다음 거래 우선 검토 | 1/1 |
| historical WEAK | 매수 제외 | 매수 제외 | 0/0 |
| 표본 부족 | 분석 미완료 | 관망 | 0/0 |
| 5일 기대 음수 | 매수 제외 | 관망 | 0/0 |
| 5일 최고값 제거 후 부족 | 매수 제외 | 관망 | 0/0 |
| chart missing/failed | 분석 미완료 | 관망 | 0/0 |
| pending finding | 분석 중 | 관망 | 0/0 |
| 이전 진입 action 대기 | 관심 | 관망 | 0/0 |
| 목표 10,100, 돌파 10,000 이상 | 매수 검토 | 매수 제외(손익비) | 1/0 |
| 목표 10,500, 허용 가격 9,500~9,720 | 매수 검토 | 매수 제외(현재가 손익비) | 1/1 |

마지막 사례는 가격 9,720 이하에서만 조건부 대기할 수 있으므로 **계획 유효성**과 **현재가 적격성**이 다른 정상적 상황이다. 문제는 최종 배분 경로가 현시점 검토와 조건부 예약을 구별하지 않는 것이다. 또 `entryPlan.planGate`가 row 객체 동일성(`entry.position.row!==row`)을 검사해 동일 내용을 복사한 row에서 '기존 계획과 전략 식별 불일치'를 반환한다. 불일치 차단 안전성은 유지하되 참조 동일성을 입력 내용·revision 해시로 바꾼다. 재현은 실제 종목의 입력 복사본이 아닌 독립 fixture이며 사용자 화면 결함의 충분한 구조적 근거이지 특정 종목의 실제 발생 경로 확정은 아니다.

## 3. 통합 데이터 및 투자 판단 명세 [제안]

### 3.1 경계 선택

| 대안 | 효과 | 비용/위험 | 결론 |
|---|---|---|---|
| 문구/프런트 공통 함수만 | 일부 라벨 정렬, 저비용 | watch 백엔드와 보유/스냅샷 분산 심사 존속 | 임시 브리지에만 |
| 공통 결정 계약 + 백엔드 판정 서비스 + 기존 저장소 유지 | 비교 가능한 판단·테스트·증분 캐시; API와 UI 책임 분리 | 중간~높음, 기존 TS 수치 이식 정합성 위험 | **채택**. 단계적 shadow/fixture 동등성 검증 |
| 모든 DB·시세·관심 테이블 재설계 | 장기 일관성 가능 | 대규모 migration 및 사용자 기록 손실 위험 | 기각. 필요한 정규화 테이블/인덱스만 추가 |

**정규화란 UI의 같은 라벨만 맞추는 작업이 아니다.** 원천 관측, 전략 증거, 최종 판정, 계좌별 배분과 사용자의 관심 여부를 분리하고 같은 키로 조회한다. 권위 있는 입력은 변경 불가 관측 ID로 연결하고, 동일 키의 최종 포맷은 서비스에서 한 번 생성한다. 데이터/정책이 다르면 같은 종목이라도 결과가 다른 것이 정상이다.

### 3.2 결과 계약 v1 및 상태 머신

백엔드 `app/decision/` 신규 모듈(이름은 제안), 기존 시장·전략·보유 리포지터리를 읽는 작은 순수 함수/서비스로 구현. 다음 shape는 API·DB 계약 초안이며 미검증 수치의 기본값을 채우지 않는다.

~~~text
InstrumentKey { market, ticker, exchange_session_scope }
MarketBasis {
  mode: CONFIRMED_EOD | LIVE,
  trading_date_kst, observed_at, received_at, provider, venue,
  price, currency: KRW, adjustment_basis, session_id,
  prior_close_id, bar_revision, quote_id, data_rights_scope
}
StrategyEvidence {
  strategy_id, strategy_version, feature_version, entry_rules_version,
  exit_policy_version, data_window, n_trades, n_independent_blocks,
  cost_policy_id, net_expectancy_pct?, confidence_interval?,
  pf?, mdd_pct?, status: VERIFIED | INSUFFICIENT | NOT_EVALUATED | ERROR
}
DecisionContext {
  purpose: NEW_ENTRY | HOLD_MANAGE,
  risk_policy_id, fee_policy_id, horizon_policy_id, budget_revision,
  available_cash, positions_revision, exclusions_revision,
  universe_revision, eligibility_policy_id, evidence_version
}
DecisionSnapshot {
  schema_version, decision_id, evaluation_key, inputs_hash, generated_at,
  instrument, basis, context, selected_strategy, evidence_ids,
  eval_state: QUEUED | RUNNING | RETRYING | COMPLETE |
              UNAVAILABLE | FAILED | CANCELLED | EXPIRED,
  outcome: ELIGIBLE_NOW | CONDITIONAL_WAIT | WATCH_CONDITION |
           NOT_ELIGIBLE | INSUFFICIENT_EVIDENCE | UNKNOWN,
  price_state: INSIDE | BELOW | ABOVE | UNKNOWN,
  gates: [{id, state: PASS | FAIL | INSUFFICIENT | UNKNOWN | NOT_RUN,
           observed?, threshold?, unit?, reason_code, evidence_id?}],
  primary_reason_code, plan?: {id, entry_min, entry_max,
    trigger_conditions[], stop, target1, expires_at, recheck_events[],
    assumptions, next_check_at?},
  allocation?: {status: RESERVED | ELIGIBLE_NOT_ALLOCATED | NONE,
    shares, cash_required, estimated_loss, estimated_gain, risk_budget_id},
  monitoring: {enabled, status, next_check_at?, last_checked_at?},
  expires_at?, supersedes?, provenance
}
~~~

- `eval_state`는 작업 상태이며 outcome과 별개. **COMPLETE + INSUFFICIENT_EVIDENCE**는 자료 수집이 완료되었으나 통계적 증거가 부족한 유효 판단이다. `UNAVAILABLE/FAILED/EXPIRED`는 자격 판단을 승인하지 않는다. 위험/제외 등 확정 차단은 후속 자료 없이 COMPLETE+NOT_ELIGIBLE로 종료 가능하되 필수 차단값이 없으면 UNKNOWN.
- `WATCH_CONDITION`은 가격 외 조건이 무엇인지, 재검사 이벤트와 구체적 만료가 있으면 사용할 수 있다. 검증된 계획이 없는 단순 WATCH는 기본 결과 하단에도 계속 남기지 않는다.
- EOD는 절대 `ELIGIBLE_NOW`로 거래 가능성을 표현하지 않는다. 리스크·전략 근거·비용 후 손익·자금·실행 가격 밴드가 함께 맞으면 다음 거래 조건부 준비. 장중 신선한 시세로 동일 정책이 모두 충족될 때만 `ELIGIBLE_NOW`. EOD 결과와 live 결과는 한 화면에 있어도 basis가 다르면 같은 판정 ID를 쓰지 않는다.
- `NEW_ENTRY` 비교에서 watch_enabled(등록 여부)는 SSOT outcome을 바꾸지 않는 UI metadata. 실보유 여부는 신규진입 제한에 대한 명시적 context. HOLD_MANAGE는 실제 포지션/체결·보호 정책 전용 계약; 신규 진입 제외=즉시 매도 아님.
- 평가 키: 정규화된 instrument + mode + market session + data revision + feature/strategy/exit/policy versions + purpose + 비용/위험 + 포트폴리오/가용 현금/exclusions revision의 canonical serialization SHA-256. 시세 수신시간만 달라진 동일 내용도 실제 aging/receipt 계약이 필요한 live에는 별도 검증. ticker leading zero 유지. 관심/탐색은 같은 신규 진입 목적·context에서 동일 decision_id. snapshot 생성시간은 키에 포함하지 않는다.
- 동일 입력으로 재계산하면 정렬된 gate·reason·수량이 일치(돈/호가 정수 또는 정해진 decimal, 화면 반올림은 렌더만). 근거 record는 raw와 버전을 보존한다. `planGate`의 정확 종목/전략/가격/date/receipt/risk 비교를 유지하며 row 참조 비교만 계약 키로 대체.
- 손익비 평가: 진입 p에서 round-trip 비용을 반영한 순목표 이익과 순손실(양수), 목표/손절/진입 가격을 유효 호가로 보수적 반올림. gap/invalidation은 실제 체결 가격으로 손실이 더 클 수 있다. 현행 최소 1 및 기존 risk policy를 적용, 변경은 연구 승격 이후. 유효 밴드와 안 맞는 현재 가격은 CONDITIONAL_WAIT 또는 NOT_ELIGIBLE; 가상 자금은 해당 밴드의 보수적 가격·수량 기준. 단일 종목 할당과 portfolio allocation을 구별.
- 전역 작업은 동일 키 single-flight; 변경 이벤트의 rev가 이전 실행 완료 시각보다 우선. immutable snapshot 완성 후 transaction 내 pointer update; generation/compare-and-swap로 오래된 결과의 overwrite 차단. 이전 정상 결과를 유지하되 색/기준/시점에 '이전 결과, 새 판단 중' 표시 및 실행 적격/알림 금지. 기준일만 같고 revision이 달라졌을 때도 무효화.
- 캐시 계층: raw chart=(source,market,ticker,adjustment,date_range,revision), technical feature=(bar hash,feature version), strategy evidence=(feature/strategy+exit/cost/horizon version), decision=(전술한 키), allocation=(portfolio rev+complete candidate set/risk/fee/budget). 데이터 최신성에 의존하는 live TTL과 완료된 일봉 불변 데이터를 혼용하지 않는다. 정량 실패 negative cache는 짧은 TTL/재시도 정책으로, 구조적 부족은 새 데이터/정책 버전 도착 전까지 유효.

### 3.3 API/이행 명세

기존 job/data-plan/freshness/chart와 holdings endpoints를 재사용해 준비 권한을 보존. 제안 `GET /api/decisions/snapshots/{id}`, `POST /api/decisions/jobs`, `GET /api/decisions/jobs/{id}`는 내부 read/compute 전용이며 주문·외부 전송이 아니다. 기존 scanner job 결과에는 `decision_ids`, `scan_summary`, `policy_version`, `basis`, `is_partial` 추가; holdings workspace-context에서 동일 목적의 `entry_decision_id`와 별도 `holding_decision_id` 제공. 라이브 조회는 batch(기존 18 제한)로 같은 계약 반환. API 버전 추가만 먼저 하고 이전 필드/캡처는 읽을 수 있게 유지. 누락된 과거 버전은 LEGACY/UNKNOWN 표식으로 로딩, 신규 승인에 사용하지 않는다.

정책을 그대로 옮기는 shadow evaluator → 동일 입력에 대해 TS/서버 결과 비교(반올림, missing, 0, 음수, 상태 포함) → 정당한 계약 위반(밴드/표시)만 식별된 변경 → 제품 프런트의 결정 생성 제거 → 구버전 fallback 제거 순서. 불일치 건을 전체 허용으로 해석 금지. 사용자 설정, watch/hold/actual trade, 원래 추천 snapshot에 대한 destructive migration 금지. 캐시 새 namespace, backfill 필요 시 닫힌 스냅샷 별도 계산; migration과 설치 rollback 테스트. 배분은 전체 대상의 결정 완료/종료 후 deterministic sort, 최대 한도 및 전체 현금에 대해 한 번 실행(후보 데이터 도착 순서로 배분하지 않음).

## 4. 탐색 및 필터 감사

### 4.1 후보 수의 의미

`scanner.py`는 시장별 빠른 탐색 160, 정밀 상한 18, 추가 표시 상한 10을 정의한다. 거래대금 기준·전략 점수·우선순위에 따라 현재 후보를 준비하는 것이지 모든 시장 종목에 3년 검증을 실행한 것이 아니다. `scanner_observer._exploration_rows`는 quick 입력의 전략 조건과 가격을 사용하여 투영하고 READY/ENTRY 등의 제한 경로에서 historical evidence를 붙인다. `_next_pool`은 다음 시장별 pool 또는 제한된 reserve를 구하며 `_expand`는 확장 행, 추가 탐색 시도, 확인된 행, 증거 통과 등을 서로 다르게 집계한다.

`ScannerPanel.tsx:1766–1817,1871–1872` 비교 pool은 기본 후보/예산 안 검증 후보 및 fallback, extras는 exploration_rows에서 affordability를 기준으로 투영한다. 사용자 화면의 예산 기본 15/15, 다른 종목 506, 추가 114는 다른 집합이다. **506 전체를 정밀 분석했다는 의미가 아니다.** 114는 추가 탐색 시도, '506 추가 검토'는 투영/비교 가능 pool의 수, '예산에 맞는 다른 종목'은 예산 조건의 추가 행 수. 화면 수치가 우연히 같을 수 있다. 현행 fallback은 초기 review 완료 및 배분 없는 경우에 연결되지만 유효 plan 0인 배분이 존재할 때 대체 탐색이 막힐 수 있다. reserve가 미리 준비되는 연산비 역시 실측 필요.

새 scan_summary는 unique instrument(중복 제거 후) 단위로 유지:
- total_universe, excluded_by_market/rights/security_type, screened, quick_pass, deep_requested, deep_terminal, deep_complete, deep_unavailable, final_eligible, plan_ready, conditional_wait, watch_concrete, rejected, already_held, user_excluded, not_evaluated_budget_time. 
- 서로 배타적인 마지막 상태 합계 = 전체 대상(아직 계산하지 않은 수도 보존). 전략 조합 시도는 별도 strategy_attempts; 하나의 종목을 두 전략이 만족해도 두 후보로 세지 않는다.
- 조건별 독립 통과율(pass / known evaluated), 미확인 수, first-fail 분포, marginal pass delta를 따로 기록. 각각 분모 표시. 기준 종류에 따라 적격(quality)과 배분(portfolio) 수 구별. 숫자 집계는 API summary에서만 계산.

### 4.2 기존 필터의 영향·적합성

| 심사 | 코드·실제 조건 | 위험과 개선 |
|---|---|---|
| 종목·거래대금/범위 | `scanner.py:2433–2443`, `engine.py:36` 기본 10억; 상위 거래대금 및 후보 cap | 유동성 필요, 특정 대형·고회전주 집중 가능. 탈락 sample이 없어 누락 이익 미확인 |
| 가격·entry | `isEntryCandidate`, candidateScreen entries | 조건 수 충족은 자격과 다름. 다른 전략 선택 전 탈락 가능; 전략 전체 평가 trace 남김 |
| 3년 전략 검증 | `historical_evidence.py:177–216,315–416`, `scanner.py:2062–2180` | 최대 20일, 0/1~9/≥10 구분. GOOD: 기대>0, PF≥1.2 또는 결측, MDD>−20 또는 결측; FAIR: 기대>0, MDD>−25 또는 결측; 나머지 WEAK 등. 0 비용 호출 경로 확인. 최소 표본 10은 신뢰성이 보장되지 않으며 결측 통과 검토. 기준 유지 상태로 비용 정책 정합화 연구 |
| 5·10일 일반 보유 수익 | `profitOutlook.ts:28–93,96–136`, `candidateScreen.ts:13–34` | 현재 전략 진입/손절/목표 무시한 fixed holding. 두 기간 기대·최고값 제거 각각 >=0.005 **퍼센트 포인트(0.005%)**, 0.5% 아님. 비용 기본 0.30%p. ≥20 non-overlap block(5일 121bar, 10일 221bar + 정합성), 추세 모델 prequential Brier 비교 및 축소. 전승/전패 등 반대 측 평균 없는 경우 expected 없음. 비용후 수익 증거로 쓸 수 있으나 실제 전략 적격성에 강제할 근거 부족 |
| 위험·배분 | `candidateScreen.screenAllocation`; `seedPlan.allocate`; `entryPlan.makeEntryPlan` | 리스크/수량/현금 보호 유지. 기존 EOD RATIO는 진단 값, live/plan에서는 실제 gate. 통합 계약 필요. 시드 증가가 기대수익/전략 근거를 바꾸지 않음 |
| 시장/업종과 실시간 | `live_review.facts/evaluate`, `liveScreen.diagnose` | 합성 일봉과 저장 close 연계, REGULAR 신호 및 시장 국면 검사. UN 누적 거래량과 KRX 일봉이 동일 세션이 아니므로 volume 점수를 인정하지 않음. 빈도 확대보다 의미/출처 검증 우선 |

현재 3년 전략 근거 약한 행이 많아 보이지만, 이를 곧바로 기준 완화 근거로 삼으면 안 된다. 필터마다 수익·위험 증가/감소를 측정할 필요. 단계별 실제 pass율은 해당 실행의 capture/원시 증거와 제외 행 전체가 없어서 미측정. `candidateScreen.audits` 및 `decisionEvidence`의 STRATEGY·HORIZON·SIZE·RATIO 기록을 우선 재사용한다. 현행 shadow 대안은 고정 보유 gate만 연구용 교체, 위험·예산 유지. 4A 대체 전략 `exit_policy_research`/shadow의 2년/후속 1년, 최소 10/5건·0.6% 비용·최고 사례 제외 조건은 **현재 자격으로 고른 전략**이라는 표본 한계가 있어 독립 OOS 증거로 사용할 수 없다.

### 4.3 자본 변화 격리 시험 [재현]

§2.2 fixture를 10만·100만·500만·1,000만 원으로 바꾸고 `screenAllocation / makeEntryPlan`을 실행했다. 단일 가상 종목 10,000원, 손절 9,000원, 1슬롯, 현금 reserve 0, 비용 0.3%. 표의 수량은 가상 정수 수량이며 실제 매매 권고가 아니다.

| 예산 | 기본 정상 후보 수량 | 예산의 1% 손실 한도 지정 시 수량 | WEAK / 5일 음수 | 유효 밴드 없는 후보(기본 배분/plan) |
|---|---:|---:|---|---|
| 10만원 | 9 | 0 | 0 / 0 | 1 / 0 |
| 100만원 | 99 | 9 | 0 / 0 | 1 / 0 |
| 500만원 | 498 | 48 | 0 / 0 | 1 / 0 |
| 1,000만원 | 997 | 97 | 0 / 0 | 1 / 0 |

10만 원에 1% [합성] 손실 한도는 한 주의 비용 포함 손실폭보다 작아 정상 후보도 배분하지 못했다. 500만 원에서는 가격/자금 적격성이 해결되어도 WEAK/5일 음수는 불변이다. 현행 gate 우선순위상 10만 원·1%에서 5일 음수 후보의 대표 이유가 '손실 한도 초과'로 바뀌어도 독립 gate는 계속 실패한다. 그러므로 사용자가 시드를 증가시켜도 추천 0이 나타날 수 있으며, 500만 원 사례의 실제 시장 기회 부족 여부나 전략 결함의 수익 영향은 별도 데이터 없이는 확정하지 못한다. 재현: 기존 `p5-probe`의 budget.amount와 riskLimit(없음/amount×.01)만 교체해 4개 사례 positive/weak/5d-negative/no-valid-band를 비교한 `p5-budget.mjs`.

## 5. 실증 검증 및 반증

### 5.1 범위 및 테스트

운영 DB, 사용자 12/30 capture, 당시 KIS 시세/분봉, 권리 허용된 전체 시점별 종목군은 이 환경에 없다. 요청된 실제 v0.8.3 전수 수익률·비용·MDD·후보 통과율·실체결·윈도우 자원 측정은 **불가능**. 기존 archive의 결과와 격리 fixture로만 제한한다. 제품 빌드는 실행하지 않았다.

| 검증 | 실행 결과 |
|---|---|
| Node 기존 후보/가격/수익/배분/계획/판정 원장 테스트 | 61/61, 277.65ms 테스트 러너 실행 시간 |
| Python screen study/watch/역사 검증/3차/4A | 41/41, 0.85s, 외부 라이브러리 deprecation warning 1건 |
| 브라우저 모의 API E2E 6개 | 6/6, 13.1s 전체 러너 시간. 시세·일봉 실제 공급자 미호출 |
| 독립 신규 fixture | §2.2의 11 경로(정상 포함), Python 6 변형; 차등 판정·plan 불일치 재현 |

모의 E2E에는 차트 1회 조회 후 동일 horizon 재사용, reserve 중복 제거·중단 후 재시도, watch revision/closed quote 처리, 4B 조건형 계획·알림 중복 없음, 4C 비탐색 탭 감시·보유 변경 중지, 장 종료 시 시세 polling 없음·완료 일봉 증거 재사용 포함. 통과한 기능을 보존하고 새 테스트로 계약 불일치를 방지한다. 테스트 시간은 앱 성능 수치가 아니다.

### 5.2 기존 archive 재사용 및 신규 순위 실험

[과거] `backend/tools/audit_inputs/b26_candidate_quality_baseline_75d.json`: 926 READY행, 406 종목, 73 분석일. 실제 전체 시장·비적격 행이나 v0.8.3 스냅샷이 아님. A 날짜 동일가중 0.3%p 비용 후 5/10/20일 평균 +0.127% / −0.636% / −0.657%; Rank IC −0.002(95% [−0.071,+0.068]). 3차 보고서의 B(705행, 첫 53일 중복)는 독립 데이터가 아니다. 과거 700 matched 사례 단순 보유→첫 접촉 5일 −0.184→−0.610%, 10일 +0.029→−0.540%, 20일 +0.355→−0.536%, 날짜 차이 CI가 0을 포함. 실제 주문 체결·gap은 결측. 이미 알려진 자료 *재사용*이며 신규 독립 성과가 아니다.

[신규 실험/동일 옛 archive] 선택 단계에서 수익 결과를 보지 않고 고정 학습과 후기 평가로 단순 대안을 비교. 처음 53일 중 첫 평가일 30 calendar day 이전(52일, 690행; 2023-01-26~2025-07-25)을 학습, 후반 20일(2025-08-29~2026-08-18)을 평가. 매일 상위 3슬롯 동일 가중(비어 있으면 현금 0), 5일 return_5d−비용, 실제 portfolio compounding 아님. 새 순위는 전략별 학습 평균을 전체 평균으로 축소: (sum +20×global_mean)/(n+20), 그 뒤 원래 rank·code. 대조 rank, 시장 상대강도 내림차순, 작은 risk_pct 오름차순. 선택 목록 59건씩, 5일 성과 결측 0. 20개 평가일의 동일 날짜 차이를 10,000회 날짜 단위 재표집(seed=20261231); 시계열 의존성/시장 중복이 남는 단순 CI, 독립 최종검증 아님. 과거 날짜 선택 자체가 조사 설계의 한계다.

| 후기 20일, 3슬롯 | 0.3% 비용 순평균 5일 % | 양수/59 | 0.6% 순평균 % | rank 대비 차이 %p (날짜 bootstrap 95%) |
|---|---:|---:|---:|---|
| 기존 표시 rank | 1.6643 | 30 | 1.3693 | 기준 |
| 상대강도 | 1.5761 | 26 | 1.2811 | −0.0881 [−3.5821,3.6023] |
| 작은 위험 | 1.6273 | 26 | 1.3323 | −0.0370 [−3.8316,3.4121] |
| 전략평균 축소 추정 | 1.0853 | 24 | 0.7903 | −0.5790 [−4.7882,3.2465] |

평균 모두 양수인 후기와 전체 기간 약한 성과가 함께 존재한다. 후기 전략 평균/상대강도 대안은 기존 rank를 이겼다는 증거가 없으며 큰 불확실성을 보인다. 시장 지수/장중 매매·모든 제외 후보 정보 부재로 초과수익, Sharpe/MDD, 실제 자본 활용률 추정 금지. 특정 행의 실제 위험을 낮춘 포트폴리오 효과도 이 자료로 단정하지 못한다. 추천 빈도가 아니라 진입 계약의 비용 후 기대값 검증을 다음 단계의 주 목표로 한다.

### 5.3 고정 기간 필터 16개 조합 민감도 [합성, 투자 성능 아님]

`profitOutlook` 실제 함수를 800개의 독립 합성 가격 경로(무작위 drift 0 / +0.001씩 400, 일별 표준편차 0.018 log-price, seed 20261231 LCG/Box-Muller, 511bars, 처음 501bar까지만 평가, 다음 5/10bar outcome; 단순 일간 행이며 실제 거래일 아님)에서 실행. 비용 0.30%p, open=직전 close, 정상 volume, gap 없음; 다른 모든 전략/위험/자금 gate 통과를 가정. 800건 모두 expected/withoutBest 유효. 4 gate 비트 A=5일 expected, B=5일 withoutBest, C=10일 expected, D=10일 withoutBest; 16개 subset 모두 실행. full 조건이 `reviewProfit`과 일치함을 assert. 미래 가격은 필터에 제공하지 않음. 아래 각 drift의 (통과/400, 통과 행 평균 미래 5일 순수익 %) 표. 현실 추세 예측 또는 실제 후보 성과에 일반화 불가.

| 적용 gate | drift 0 | drift +0.001 |
|---|---:|---:|
| 없음 | 400, −0.080 | 400, +0.360 |
| A | 122, −0.523 | 296, +0.344 |
| B | 87, −0.936 | 261, +0.367 |
| AB | 83, −0.984 | 250, +0.427 |
| C | 190, −0.398 | 336, +0.287 |
| AC | 119, −0.602 | 290, +0.359 |
| BC | 87, −0.936 | 254, +0.389 |
| ABC | 83, −0.984 | 246, +0.473 |
| D | 123, −0.443 | 304, +0.321 |
| AD | 116, −0.546 | 290, +0.354 |
| BD | 87, −0.936 | 261, +0.367 |
| ABD | 83, −0.984 | 250, +0.427 |
| CD | 122, −0.504 | 296, +0.338 |
| ACD | 115, −0.611 | 285, +0.393 |
| BCD | 87, −0.936 | 254, +0.389 |
| ABCD (현행) | 83, −0.984 | 246, +0.473 |

full 통과율 20.75% / 61.5%. 10일 미래 수익 평균 −1.648% / +0.989%; 현금 미선정을 0으로 처리한 전체 슬롯 평균 5일 −0.204% / +0.291%, 10일 −0.342% / +0.608%. no gate의 10일 −0.001% / +0.919%. 이 합성 표본에서 B와 D는 중복되는 효과가 크고, 기대값 여부도 통과율에 영향을 준다. 시뮬레이션 설정의 독립성상 방향성 검증의 한계가 명확하다. **숫자를 현실 수익 향상이나 위험 절감으로 표시하거나 이를 근거로 gate를 제거하지 않는다.** 실제 전략 검증/표본/진입/size/ratio 조합의 독립 수익률은 확보 자료에서 측정 불가; §2.2는 해당 gate의 상태 전이 실험이다.

### 5.4 다음 OOS 검증 프로토콜 [제안, 활성화 전 필수]

1. 원래 scan/capture ID, 시간·시장·universe point-in-time(상장폐지/신규/정지 포함), 거래정지/기업행동 정정, 라이선스 있는 원본 OHLCV·분봉/호가/세금·수수료를 읽기 전용으로 확보. 당시 이용 가능 시각 증명. 2026-12-30 **전체 pool뿐 아니라 미분석·탈락 stage**를 포함한 입력 저장. 사용자 계좌 정보는 외부 전송 금지.
2. 동일 기간·종목군·자본·최대 위험/현금 제약에서 현행 v0.8.3 정확 정책을 재연; index buy&hold, 단순 추세/모멘텀, 현행 정책 snapshot, 개별/조합 제거, 전략 실제 exit, 비용 후 risk-normalized ranking, 검증된 대안. 거래수익은 체결 직후부터 계산. 비교 이전 freeze 정책·cost·대상·분할·채택 조건과 다중 비교 수를 기록. 전략별 보유기간을 훈련에서만 선택. 확정된 final OOS는 한 번; 실패 시 새 샘플을 확보하여 다음 실험. 과거 본 archive를 holdout으로 재사용 금지.
3. 시간순 nested walk-forward, 최대 label horizon+진입 지연 embargo/purge, 종목/업종/동일일 수익 상관 block bootstrap, 충분한 independent events. 데이터 확보 시 시장 국면별 및 기간별 비용 스트레스, 상위 사례 제거, 표본 결측률. 과최적화·다중 검사 보정(Holm 등 사전 지정) 및 모형 간 중복 기회. [Harvey, Liu, Zhu, NBER Working Paper 20592](https://www.nber.org/papers/w20592)는 다중 비교에 따른 발견의 과대평가 위험에 대한 참고 근거.
4. 진입: 일봉 신호 당일 종가 진입 금지(정보 시각 이후 가능한 가격), 다음 거래 호가 가격과 수량·유동성 한도. 갭 손절은 stop보다 불리할 수 있음. 한 bar에 목표와 손절 양쪽 도달하면 보수적 stop-first와 ambiguity 별도 보고, 권한 있는 분봉 있으면 해결. 가격제한폭·정지·미체결·취소·거래 비용/세금(관측기간별 시장/상품 실제 정책) 반영, 가정의 경우 가정 표기. 동시 포지션과 비용 포함 cash ledger 재연.
5. 채택 기준 초안(수치 확정은 데이터 보기 전 사용자 승인/기존 governance 정책 우선): OOS에서 동일 위험·비용·자본의 현행 대비 순성과가 양의 비교 효과와 신뢰구간으로 지지되고 위험 한도 위반 없음, MDD 및 tail 손실이 승인 범위 내, adverse cost/gap 시나리오에서도 실용성이 있으며 충분 표본·시장 국면 커버를 갖출 것. turnover·fill·coverage 악화도 함께 판단. 개선 통계가 불충분하면 shadow 유지(승격 금지). 기존 위험 기준을 shortcut으로 해제하지 않음.
6. 결과: 누적 실제 현금 ledger / benchmark 초과수익, 연환산 수익/변동성/Sharpe(일간 excess)/Sortino(downside)/MDD, PF=총 양익÷총 손실 절대값, 승률·평균 순손익·MAE/MFE, precision@K(정의된 비용 후 양의 actionable outcome), IC/Rank IC(동일일 score vs future result, rank 방향 일치), 추천 빈도·공백 거래일, missed trades(동일 실행 가능한 전략 counterfactual, 단순 상승률 아님), 미체결률/자본 활용률/현금 비중, N/독립 블록/CI. 실사용자 수익과 모의 성과는 분리. 위험 확대 때문에 좋아진 수익은 별도 분석.

## 6. 추천 알고리즘 및 전략 선택

### 6.1 현행 전략군 평가

3차 A의 행별 간이 5/10/20일 수치(날짜 동일가중과 다르고 실제 전략 net 아님)를 그대로 참고하며 수정을 확정하지 않는다. 전략 점수는 `strategy/engine.py:217–374` 가중 조건 점수이고 승률이 아니다.

| 전략 ID | 과거 A 건수 | 참고 5/10/20일 % | 연구 분류/검증 과제 |
|---|---:|---|---|
| ma20_rebound | 301 | +0.22/+0.79/+1.41 | 유지·통합 후보. 눌림목과 중복 신호·고유 이익 |
| pullback | 265 | +0.34/+0.26/+0.47 | 유지·개선. 지지 이탈/회복 확인, 가격 밴드 |
| trend_recovery | 155 | −0.68/−2.15/−2.41 | 개선 우선. 약세 반등과 회복의 국면 차이 |
| support_bounce | 63 | +0.44/+2.21/+1.85 | 유지/검증. 지지 확정 시각과 평균회귀 손실 |
| trend_following | 62 | +3.54/+0.49/+0.11 | 유지. 날짜/업종 집중, 체결 갭, 지속성 |
| range_trading | 44 | −0.53/+0.55/+1.52 | 개선. 국면 전환과 박스 이탈 중단 |
| volatility_squeeze | 23 | −0.05/−0.50/+1.06 | 돌파 관찰군과 통합 실험, 압축→확장 |
| momentum_continuation | 7 | −0.63/+0.63/−2.04 | 추가 연구. 추격/지속 분리, 소표본 |
| oversold_bounce | 6 | −3.13/−5.48/−7.18 | 폐기 후보로만 표시. 소표본으로 정식 폐기/정책 변경 보류 |
| breakout | 0 | 측정 불가 | 초기 필터/선점/표본 누락 조사. 신호 부재 단정 금지 |
| NO_TRADE | — | — | 안전 상태. 전략이 아니라 제외/보호용 유지 |

앞 두 전략이 566/926(61.1%)로 최종 선택에 집중돼 있다. 기록에 하나의 selected strategy만 있으므로 실제 전략 간 교집합·대체 우위는 미확인. 자격 비트·1/2순위·gate reasons·전략별 realized net를 남기고 중복 특징 계산을 합쳐도 전략 exit policy는 보존한다.

### 6.2 권장 탐색 모델

**정확한 staged retrieval + 전략군 경쟁 + 사전 검증된 risk-adjusted expected utility**가 1순위. 신규 ML을 첫 단계로 도입하지 않는다. 다음은 성능 가설이며 검증 전에는 current 결과만 운영.

- 권리/시장/유동성/거래 가능/필수 필드/사용자 제외를 먼저 검사. 예산은 단순 가격 필터(한 주도 불가)와 실제 손실 한도·수량·현금의 두 단계로 나눈다. 가격만 싸다고 유망주가 되는 것은 아님.
- 공통 feature는 확정 일봉을 종목당 1회 계산. 상대강도(시장·업종), momentum·volatility, turnover 등을 point-in-time으로 정규화; 큰 거래대금 한 종류 cap 대신 유동성 충족 후 전략군별/시장별 층화 pilot shortlist, 최종 score와 원래 순위 재현; 한 전략군에 쏠린 자원을 fall-through 탐색으로 재분배. 실제 탐색 비용은 budget/deadline으로 통제. 기존 상한과 비교하여 missed executable winners/false positives 및 recall@K 변화 측정. 넓은 후보군을 다 정밀 분석하지 않는다.
- `evaluate_all`의 조건·대안 전략을 연결하고 여러 유효 전략이 있으면 사전에 정한 evidence/expected utility 비교로 선택. 무제한 후보 전략 최적화 금지. 전략 선택 자체를 OOS 검증 대상에 포함. 기준 근거 약함인 경우 다른 **이미 승인된** 전략만 시도. 연구 전용 대안은 별도 shadow이며 사용자의 자동 매수 신호와 독립.
- 실제 진입/청산 정책의 net P/L 기대값, n·tail·불확실성을 공통 단위로 저장. 전략군/국면별 partially pooled estimate와 uncertainty penalty 또는 보수적 하한을 미리 고정해 비교. 일반 5/10일 고정 보유·최고값 제외는 설명/민감도 후보로 유지 후 성과 검증에 근거해 강제 gate 여부 결정. 기초 실행가능성(호가, 손절/목표, 잔여 손익, 위험/자금)을 충족해야 score 순위 대상. score는 확률/확정 수익이 아니다.
- 최종 적격 목록은 quality 순위, 배분은 별도 위험·상관·현금 제약. 실행 가능성이 없으면 적격 0으로 끝나도 정상. 추가 탐색(한도/예산/다음 전략)·복구 필요 데이터 여부·전체 범위 미완료 이유를 명시. 탐색 종료 정책은 '추천 N개 채우기'가 아니라 candidate budget/coverage/고정 기준; 기준을 자동으로 낮추지 않음.
- 수급·기관/외국인·재무·공시: 이벤트 시간/수정 전 데이터/사용 권한 확보 후 점진 검증. 장중 통합 시세 vs KRX 거래량 기준 맞추기 전 수급 feature 점수 금지. 현재 운영에서 미검증이므로 공통 입력의 optional evidence로.
- ML(regularized linear / gradient boosted ranking 등): 단순 전략 및 shrinkage 대비 충분한 독립 데이터와 실행 가능 OOS가 있을 때만 검토. 926 READY행 선택 편향과 73일로는 전체 후보 모델·심층망 학습 근거 부족. 비용·지연·설명·calibration/Brier/IC 및 drift test. 외부 유료 호출 없이 shadow. 연구 제안이지 기존 정책 대체 아님.

## 7. 자동 복구 및 분석 완결성

| 원인 코드 | 작업/판정 | 제한된 자동 처리 |
|---|---|---|
| TRANSIENT_READ/429/timeout | RETRYING | provider retry-after·공용 quota 존중, local read 1회 재시도(기존 6초×2+0.3초 보존), external은 승인된 준비 job만 병합 |
| STALE_QUOTE | EXPIRED / UNKNOWN | 신선한 세션/receipt 재요청, 장 마감에는 quote 반복하지 않고 확정 일봉 계약 판정 |
| EOD_MISSING / DATE_MISMATCH | QUEUED/RETRYING | canonical calendar, provider/venue/close/revision 확인 후 기존 data-plan/prepare 경로. 허용된 다운로드/권한이 없으면 UNAVAILABLE |
| GAP / CORPORATE_ACTION | UNAVAILABLE 또는 신규 데이터 revision 필요 | 복구된 자료 정합성 재검증, 조정주가·기준 mismatch를 새 시세로 억지 메우지 않음 |
| SAMPLE_INSUFFICIENT | COMPLETE + INSUFFICIENT_EVIDENCE | 표본 n, 필요 n, 구간 기록. 구조적 부족이면 동일 조회 중단; 새로운 데이터/검증된 다른 전략만 재검토 |
| STRATEGY_WEAK / RISK_BLOCK | COMPLETE + NOT_ELIGIBLE | 재시도 대상 아님. price observation 별도 |
| COMPUTE_ERROR | FAILED | 재현 가능한 오류 코드/로그, 한 번 안전 재시도 후 실패 처리. 임의 기본값으로 승인 금지 |
| USER_CANCEL / DEADLINE | CANCELLED 또는 부분 결과 | 이전 명확한 유효 결과는 그 시점 기준 유지, 새 snapshot의 승인으로 사용 금지 |

설계: 백엔드 job scheduler가 데이터 준비와 판단을 화면과 분리. 조회 권한에 맞는 available data로 진행; 신규 외부 비용/개인정보 전송 금지, 준비 동의 경계를 우회하지 않는다. 재시도 예산과 time budget을 설정(제안: 로컬 한 번, 일시 오류 1~2회; 지수 backoff+jitter; 외부 기존 quota 상한; 전체 scan 제한시간은 실측 p95 및 API 한도로 확정). 무한 루프 금지. deadline 도달 시 각 종목 terminal 상태로 정리, 전체 평가 범위 중 완료한 집합으로 partial snapshot 확정; 미완료 후보가 비교 전체를 무한히 지연하지 않는다. 부분 결과는 전체 후보 순위 확정이 아니라 '완료 범위'임을 표시, 신규 배분 승인/자동 감시는 비교 집합 정책에 따라 fail-closed. 이행 첫 단계는 현행 pending deferral 보존; 추후 일부 결과의 안전 사용을 별도 계약으로 검증.

관심/보유는 실패해도 존속하며 마지막 유효 판정/실제 보유와 별도 '자료 확인 중' 작은 상태. 기본 탐색 목록은 새 분석 완료된 actionable 행만 표시. 진단에는 실패 건수·원인·다음 백오프/권한 필요 시 사용자 행동만 표시; 최종 목록 행에 '분석 미완료'를 노출하지 않는다. 데이터 불확실성을 숨기지 않고 전체 coverage 공개. state transition log에서 무한 재시도와 과거 전략 표본 부족을 구분.

## 8. 장 전/장중 적응형 판단

### 8.1 거래 세션별 책임

- 장 마감(거래소 세션·거래일 및 데이터 확정 이벤트로 결정; 단순 20시 기준 금지): 승인된 일봉으로 종목군/근거 평가, 다음 거래 계획 밴드·진입 확인 조건·손절·목표·예산 예상 수량·만료 확정. 매수 추천 수량을 보장하지 않지만 유효한 후보는 **구체적인 계획**으로 끝나야 한다.
- 장 시작 직전: 현재 거래일·예정 세션·자료 revision 및 갭/공시 위험 확인. 프리마켓에서 얻은 호가를 KRX 확정 종가와 혼동하지 않는다. 허용 시세 사용하되 조건 확인은 실제 지원 거래 세션 내. 시장/업종이 불명확하면 승격 금지.
- 장중: quote event 또는 계획 조건 근접 시 `live_review`를 기존 공유 회차에서 실행. 4C `nextRoundAt`(liveScannerState:20–23), planOnly 및 TTL, `entryMonitor.tickEntryMonitor`·LiveScanner 직접 사용을 통합 SSOT에 연결. 가능한 경우 기존 subscription 공유(실제 거래소/환경 확인), 현재 지원되지 않는 분봉/거래량은 없다고 표기. 5/15/60분봉은 별도 feature/과거 검증 확보 후 게이트로 승인. 단일 틱 초과만으로 돌파 성공 판정 금지.
- 진입 가격 상단 이탈: 기존 계획은 추격 금지. 대체 전략을 새 계약으로 평가할 수 있으나 승인된 정책과 충분한 근거·잔여 손익·위험을 재검사. 진입 기준/목표 상향을 단순 현재 상승에 따라 허용하지 않는다. gap-down은 stop 또는 invalidate 이하에서 제외; gap-up은 실제 실행가격의 net R 및 손실 한도 다시 산정. 지지, 거래량, relative strength, 돌파 후 되밀림은 자료 기준과 승인 rule이 맞을 때만.
- 장중 신규 종목: `market/live_review.py:288` discover와 기존 watch/daily pool 재사용, 전략별 candidate cap과 분석 depth를 새 snapshot으로 기록. 기존 연구 전용 discovery가 자동 적격이 되지 않음. 동일 감시 budget과 freshness.
- 알림: market session active + plan id/rev 유효 + price band+실시간 strategy/risk+계좌 가용자금 통과 + fresh quote + 낡지 않은 정책, 동시에 통과할 때 한 번. 계획 바뀔 때 승인된 감시 중지/재설정, 현재의 opt-in/종료·보유 변경 보호 유지. 장중 재평가 시점은 '다음: 조건 도달 또는 예약 회차(예 60초)'처럼 실제 설정과 상태를 표시; 자동 감시 꺼짐이면 '자동 확인 안 함' 명시. 실제 주문 없음. 앱 닫힘/네이티브 브리지 연결 실패·OS 휴면은 감시 중이 아닌 상태로 알림.
- 확정 종가 평가와 장중 틱 이후의 실시간 결과는 snapshot ID 별도 보존. 다음 거래일 전 만료 및 새 계획 수립. 비아트론의 과거 추천 실패는 시점별 시세/당시 전략과 권한 있는 분봉을 확보한 뒤 동일 규칙으로 상승/하락 양쪽 counterfactual 비교; 가격 상승했다는 사실만으로 당시 제외를 오류라 하지 않는다.

### 8.2 구체적인 표시 계약

'장중 재평가' 대신 '다음 거래 계획: 9,500~9,720원 도달 + 승인 전략의 [조건] 충족 시 자동 확인. 9,720원 초과 추격 제외. 감시 꺼짐/켜짐, 다음 확인 KST/이벤트. 유효 기한 [거래일·세션]'. 숫자는 §2 합성 예시. 실제 전략이 구체 조건을 산출하지 못하면 유효 계획으로 승인하지 않는다. '가격 대기'는 해당 밴드로 되돌아올 때까지 기다리는 뜻이지 개장 즉시 매수 아님. 가격 밖, 가격 충족+추가 조건, 유효 계획 없음, 현재 적격, 자료 확인을 분리한다.

## 9. UI/UX 정보 구조 및 배치

현재 ScannerPanel 하단(2475–2515)에는 ConditionalPlans, SeedPortfolio, 확장 수, 후보 검색, CandidateOutlook/진단/과거 검증이 누적되어 같은 0개를 여러 번 표시한다. 가상 배분(0/1), 조건부 계획(0), 비교 18, 기본 15/15가 사용자 행동에 연결되지 않는다. 어휘 교체보다 **화면이 답해야 할 질문**으로 재구성한다. 4C에서 만든 다양한 상세 근거는 삭제하지 않고 이동/통합한다.

### 9.1 기본 탐색 (넓은 창)

~~~text
[탐색]     [확정 일봉 · 다음 거래 계획] [장중 시세 · 현재 판단]
           기준 2026-12-30 확정 / KRX        [다시 탐색]
           가용 예산 5,000,000원 [설정]
┌ 다음 거래 준비 2 | 가격 조건 대기 1 ─── 감시 꺼짐 [감시 설정] ┐
│ 탐색 대상 N · 상세 검증 M · 자료 미확인 Q [탐색 범위·진단]     │
└───────────────────────────────────────────────────────────────┘
[우선 검토 2] [조건 대기 1] [구체 재평가 0]    [종목 검색]
 종목        판단/핵심 근거     진입 밴드·조건    다음 확인
 [종목 A]    다음 거래 준비     가격/조건        개장/조건 도달
 [종목 B]    가격 대기          하한/상한        밴드 진입
                        ───────────────────
                        선택 종목 | 기준/판정
                        다음 행동·조건·자동 감시 상태
                        진입 밴드 | 손절 | 목표
                        비용 후 손익 예상(범위), 리스크, 가상 수량
                        [관심 등록] [감시] [상세 근거]
~~~

와이어프레임의 2/1 및 예시는 실제 추천이 아니다. 한 화면에 거래 기준/유효성/조건/다음 행동을 함께 표시. 현재가와 확정값을 나란히 비교 필요 시 label+source+timestamp를 붙이고 어느 값으로 판정했는지 명시. 후보의 목록 label과 detail badge는 동일 decision.state를 렌더한다. 시장 소스/수신시각이 바뀌어도 판정 기준이 다르면 명확히 남김. 적격과 자금 배분은 개념 분리(적격이나 수량 제한인 경우 '조건 충족 · 미배분'과 사유, 가상 수량을 실제 보유로 표시하지 않음). 주문 버튼 없음.

### 9.2 상태별 화면

| 상황 | 기본 화면 | 상세 |
|---|---|---|
| 장중 | '현재 판단 · KIS 통합 · HH:mm:ss 기준' 강조, 검증된 현재 적격/조건 대기, 감시 실제 상태 | 세션·시세 지연·전략 전환 이유 |
| 적격 후보 없음 | **현재 유효한 진입 계획 없음** 한 줄, 분석 범위 및 주된 사유 분포(예: 과거 근거 부족 X), 다음 자동 탐색 조건/자료 회복 여부, [탐색 범위 확인] | 제외/실패 내부 목록·단계 분포·추가 권한 요청(필요 시). 무한 탐색 버튼 반복 금지 |
| 분석 중 | 진행 N/M 및 bounded deadline/취소, 이전 유효 결과 날짜 표시, 미완료 종목 개별 행 숨김 | 작업 원인·오류·재시도 |
| 관심/내 종목 | 등록 목록 항상 표시. 신규 진입 SSOT '매수 제외/조건 대기/계획 없음' 그대로. 가격 관찰은 보조 스몰 라벨. 실제 평가 기준일·현재가·진입 조건 | 과거 분석·기록·차트·관심 해제. 등록 상태가 추천 결과와 혼합되지 않음 |
| 보유 종목 | 별도의 '보유 대응' 시각 위계: 현재 관리 방향, 기존 손절/목표·수량·실제 손익·다음 평가/알림 | 목표 변경 검토, 청산/회복 이력, 실제 거래와 모의 분리 |
| 결과 검증 | 기간/정책 버전/실제와 모의 전환, 결과 순손익/손실·실행가능 기회 기반 | 놓친 투자 기회와 원인, 전체 제외 기록, 전략별 근거·검증 |
| 상세/연구 | 접기 가능한 계층: 선정·제외 이유/실측값과 기준(예 5일 추정 X%, 기준 0.005%), 신뢰도/표본, 비용 | 고급 통계, gate 로그, 전체 후보·AI 기록. 연구 대안은 '검증 중 · 운영 미반영' |

**기본 표시 규칙:** `eligible_now`, EOD의 유효 조건계획, 가격 대기·구체 재평가만 노출. 매수 제외, 표본 부족, 처리 실패는 기본에서 숨기지만 진단/연구의 분모에 포함. 직접 등록한 관심/보유는 절대 자동 삭제/숨김 금지. 검색은 기본 actionable에서 검색, 제외 포함 검색은 진단에서 명시적으로 전환한다. 기본 목록 명칭은 '검토 대상', 모든 분모에 집합 의미 표시(예 '18개 비교 · 유효 검토 3개 · 자료 미확인 2개 · 그 외 13개'); 상태별 개수는 동일 집합/상호 배타. 화면 상 배정한 후보 0과 계획 0을 다른 카드에서 반복하지 않음. 
- 세션 mode switch는 상단 고정 가능한 충분한 크기, 모드마다 헤더/필터/상태 색 단독 사용 금지. 작은 창에서는 선택 상세 아래/드로어(명확한 돌아가기), 필수 정보 우선; 800/1024/1440/1920 창 너비에서 텍스트 깨짐·스크롤·포커스 검증. 탭 전환은 기존 정렬/검색 및 선택 상태를 유지하고 판정 재계산 트리거가 아님.
- 표준화된 reason → 한국어 행동 문장을 공통 formatter에서 생성. 전문 조건 수 '6/6'이나 rank tie가 최종 적격보다 강조되지 않게. 실제 정보 부족은 숨기지 않고 유효 계획이 아님을 설명. 예측은 확률/구간/과거 근거이며 보장 표현 금지.
- 접근성: 키보드 전환/포커스/활성 상태, 도형/문자 동시 사용, 동적 상태 변경을 적절한 live region으로 전달(잦은 quote announce 금지). [W3C WCAG 2.1 Status Messages](https://www.w3.org/WAI/WCAG21/Understanding/status-messages.html) 참조.
- 수용 테스트: 사용자에게 '오늘/다음 거래 준비 종목', '가격 도달 후 어떤 조건', '자동감시 여부', '없으면 이유', '같은 종목의 watch 판단'을 각 1~2 조작 이내 확인할 수 있는가. 눈가림된 구버전/신버전 task로 정답률/작업시간/오조작 수를 측정(실제 사용자 평가 미수행). 기본 목록 0일 때 공란 화면 대신 한 결론과 다음 행동.

## 10. 성능 및 자원 효율

### 10.1 기존 보존 기능 및 병목

| 위치 | 확인 사항 | 최적화 / 검증 |
|---|---|---|
| useCandidateScreen:13–60 | source 객체+row 객체에 WeakMap, local confirmed chart 3년 GET, 2 workers, 180ms debounce, 실패 6s timeout×2+300ms | 동일 의미지만 새 객체일 때 재조회 위험. hard reject row까지 큐에 포함. 불필요한 일봉 비교는 저비용 gates 뒤로; 진단에 필요한 전체 표본은 별도 비동기 연구 job. semantic key cache+single-flight |
| useCandidateScreen:62–93 | row/fee별 계산 캐시; 각 5/10/20일, manual reload는 source cache 전체 삭제 | fee 변경 chart 재요청 없이 가공, 데이터 revision 바뀐 row만 무효화. limited negative cache, 새 데이터/종료 상태에 의존 |
| scanner_observer._expand/_next_pool | reserve 사전 탐색 및 제한된 READY 검증 | 실제 후보 수/성공률/시간 분리. 계획 0 기준 fallback 검토, 정밀 단계 전 계산자원 낭비 계측; deadline/coverage 정책 |
| candidateScreen.screenAllocation | row별 allocate 여러 번(심사 및 audit), 최종 allocate 반복 | 동일 입력의 risk/size 계산 결과 재사용. 진단 정보 삭제하지 않고 결과를 함께 반환 |
| liveScanRound.ts:116–121 및 liveScannerState | shared running/cachedRound, 세션 키, 4C round 지연·재사용 | **유지**. stable basis/decision id 연결, 같은 quote receipt 계산 중복 제거, 실시간 TTL 유효·폐기 테스트 |
| entryMonitor/EntryMonitorPump | 4C app-level tap/hidden host pulse, 20초 plan round/30초 retry, 알림 ledger, 보유 identity 변경 중지 | 유지. 실제 현금/plan/strategy revision 변화 및 OS resume/숨김에서 fail-closed. 앱 종료 시 자동감시를 보장하지 않음 |
| JevCheck:33–52; ScannerPanel:943 | 조건부 저장 preview GET; deps에 source/check.price가 포함돼 시세·객체 변화에 따라 재조회 가능. capture reviews GET 별도 | 실제 유료 생성은 preview와 분리(`jev.py:758–801`, `jevApi.ts:244–253`), capture/sample/model/version 키로 조회 병합·필요 시만. 외부 호출과 저장 조회 구분, 동시 생성 idempotency/승인/비용 확인. 자동 재평가·AI 호출 기본 금지; Jev 정량 gate 직접 override 불가 |

2 workers로 18개 모두 local GET timeout 2회라면 큐 처리는 약 9×(12+0.3)+0.18=110.88초의 설정상 상한 근사(응답 처리·브라우저 정지·추가 pool 제외). 실측 latency가 아니다. 실패를 완료로 저장하는 현재 cache는 재시도를 막을 수 있고, 같은 의미의 source 재생성에서는 cache miss가 가능하다. 4C에서 이미 정상 회차 공유/closed polling 제거를 브라우저 모의 테스트로 확인. 이를 전체 앱의 실측 API 절감율로 제시하지 않는다.

### 10.2 계측 규격 및 회귀 gate

`trace_id`, capture/job/decision key; stage_ms p50/p95/p99, unique requested/processed, provider_calls(local GET vs KIS vs KRX vs AI), cache_hit / valid_lookups, coalesced waiters, duplicate_compute(equal key), chart read bytes, job retry/terminal counts, first result vs final snapshot, UI interaction to decision update, quote receipt→decision_ms, memory/CPU peak, poll after close, alerts delivered/duplicates/missed. credential, 계좌번호, 외부 전송 금지. 사용자 PC의 적법한 익명화 로그만 받아 비교.

v0.8.3과 개선판을 동일 데이터 fixture/예산/대상 크기(소·중·최대), cold/warm, 두 개 화면 동시, 장 전/장중/장 마감, provider 실패, 숨김/OS resume에서 반복. 실제 사용자 Windows 테스트의 응답/리소스 수치는 미확인. acceptance: 동일 완료 입력의 중복 local fetch/compute=0(동시 single-flight, cache revision 유효한 경우), 탭만 변경 시 새로운 provider call=0, 확정 장 마감 무의미한 quote poll=0, 실패 시 bounded 종료/기존 유효 결과 유지, 결정 내용 및 coverage 회귀 없음. p95 성능 개선 여부는 실측 후 확정하고 회귀가 있으면 release block 또는 명시적 승인. 결과 정확성·위험 정책 희생 금지.

## 11. 보유 대응·추천 성과·AI

- 기존 `prospective` 캡처/virtual execution, observation journal, comparison ledger + `holdings` actual trade book/exit reviews/decision lifecycle 및 `decisionJournal` 재사용. 신규 decision id와 계획/실제 실행 mapping을 optional join으로 추가, 원래 분석 당시의 실제 input and policy 값을 보존. 기존 ledger 수정 금지; 이후 평가를 append. 모든 제외·실패의 종목/시각·stage·reason·근거는 내부 보고에 보관하되 미검증 신호 수익을 실제 추천 성과로 합산하지 않음.
- 실패 분류: 선정/진입 전 조건 오인, 시장·업종, 추격/갭/거짓 돌파, stale/자료 오류, 손절/익절 시간, 제약에 의한 정상 거래 미실행, 검증된 전략의 정상 손실. 동일 사례의 거짓 양성·거짓 음성 및 반증 대조군을 함께 기록. 사용자의 실제 매도/매수와 추천 추정 delta 분리.
- 보유 대응은 별도 HOLD_MANAGE의 position entry, 실제 shares, 평균가, 실현/미실현 gain/loss, 현재 보호 기준, 계획 변경 근거. 기존 목표/손절을 재평가로 자동 덮지 않음. `backtest/exit_policy_research.py`, exit_policy_catalog/simulator 및 기존 governance 실험 재사용: 상대 비교 단위는 동일 entry·cost·risk. trailing/목표 상향은 수익 보호 조건과 갭 손실; 분할익절은 비용 증가와 추세 포기; 추가 매수·하락 평균단가는 concentration/tail 리스크와 최대 위험·현금 증분 고려. 사용자 승인 없는 물타기/리스크 증가·정식 활성화 금지.
- Jev는 선택적 공시/뉴스 해석·충돌/실패 진단 등 정량 엔진의 미설명 영역 보조 검토. 현재 호출은 저장 opinion preview/read 및 동의된 실행 경로. shadow에서 동일 snapshot AI O/X의 검토 품질, 근거 오류율, latency/cost, 실제 추가 예측 성능 비교; 연구용 출력과 운영 gate 분리. 이번 연구 유료 호출 0, 효과 정량 미측정. 기존 원문/권리/개인정보 전송 경계 유지.

## 12. 대안·비용 및 기존 기능 분류

| 기능/정책 | 결정 | 예상 구현 비용/부작용 |
|---|---|---|
| 시세/session, provider rights, raw chart 및 scan data-plan | 유지 | 낮음; 버전 식별 추가. 공급자 차이를 삭제하지 않음 |
| 판정 계약·price/entry/plan/배분 | 통합/교체 | 높음; TS/Python 동등성, 구버전 compatibility, 비용·호가 정합성 필요 |
| historical evidence·고정 5/10일 | 연구 후 개선/일부 대체 후보 | 높음; 검증 전 위험 완화 금지, false positive/negative 동시 관찰 |
| 일정한 거래대금/상한·reserve | 개선 | 중간; coverage 늘리면 시간/연산 증가, 정밀 대상 적응형 선택 |
| 조건부 계획·4C 감시/ledger | 유지·판정 연동 | 중간; plan hash, context 변경·freshness 및 알림 중복 회귀 |
| 화면 상태 카드 반복·기술 숫자·기본 제외/미완료 | 통합/기본 목록에서 폐기 | 중간; 진단과 등록 항목은 유지, 사용자 숨김 상태 명확 |
| 저장 분석·기존 보유/실거래 기록 | 유지·revision link 개선 | 중간; 기존 수정 금지, 마이그레이션 및 rollback |
| 기존 연구 전용 대체 전략·AI | 유지/추가 검증 | 높음; 비용·데이터 권한·미검증 전략 운영 노출 금지 |
| ML 모델 | 후순위 연구 | 높은 데이터/학습·운영 비용, 과적합·설명·지연 위험 |
| 전체 DB 교체/새 대형 frontend 프레임워크 | 보류/기각 | 비용 매우 높고 현재 원인 해결에 불필요 |

비용은 상대적 엔지니어링 규모이며 기간·수익 개선 추정치가 아니다.

## 13. 순차 개발 로드맵 (승인 후, 각 단계 배포 가능)

현재 v0.8.3에 대한 제안 번호는 v0.8.4~v0.8.7. 실제 릴리스 최신 버전과 충돌하면 순번만 조정한다. 단계 자체는 지나치게 쪼개지 않되 앞 단계 통과 전 후속 착수 금지. 사용자는 각각 완료 후 GitHub Releases 정식 설치 파일로 즉시 업데이트할 수 있어야 한다. 이번 연구에서는 어느 단계도 구현/배포하지 않았다.

| 차수 | 목적·범위 | 선행/완료 gate | 모델/추론 (권장) |
|---|---|---|---|
| **5A v0.8.4** | 판단 SSOT·동일 스냅샷. 신규 진입 공통 계약, 안정적 키, 배분/밴드/가격/종목 목적 구분, count 계약, version & adapters, 안전한 cache | v0.8.3 기준 snapshot 고정 및 동등성 test. §2 재현 사례에서 같은 목적/키 동일 결과, plan 0이면 무근거 매수검토 0, EOD/live/holding 차이 명시, 기존 ledger·등록·설정 보호 | GPT-6.2 Sol **High** (계약/수치 이식). 구현과 regression 반복은 Medium |
| **5B v0.8.5** | 기본 UI 재구성 + 자동 분석 복구·terminal state, 모드/계획/감시·예산/결과 흐름, 숨김 진단, 상태 계측 및 중복 조회 최적화 | 5A contract. §9의 0/진행/유효/관심/보유/장중·EOD 모든 wireframe, 제한 재시도·권리 gate/부분 실패, 목록 분모 정합, 온전한 UI E2E. 실제 업데이트 테스트 | Sol **Medium** (표시·검증), 오류/권한 상태 머신 난점만 High |
| **5C v0.8.6** | 추천 탐색 성능: coverage/순위·전략별 비용 후 실제 매매 검증, filter ablation, shadow/증거 기반 승격 | 5A/5B 계측과 point-in-time 데이터·freeze OOS. 현행 대비 승인 조건 §5.4 통과 시에만 정식 전략 변경. 미달 시 개선된 연구/탐색 관측 도구만 배포, 현행 정책 유지 및 조사 결과 표시. 위험 기준 보호 | Sol **High** (연구·검증), 반복 job/실험 코드 Medium. Astra는 동일 데이터의 중요 모형 선택이 반증 불명확하고 Sol로 해결 못한 경우 범위 제한 |
| **5D v0.8.7** | 장중 적응형·보유 대응·성과 feedback 통합: 조건별 감시, 실행 가능한 대체 전략, 실제/가상 분리 및 failure attribution, 위험 보호/exit 연구 | 5A 공통 판정·5C 검증/정책. 신규 전략 미승격 시 안전한 기존 경로만. freshness/session/gap, 알림 idempotency, 보유/예산 변경·앱 숨김/휴면, 실제·모의 원장 회귀. 보호·매도 변경은 검증/승인 후만 | Sol **High** (세션/위험/동시성), UI·정리·배포 Medium, release notes Instant |

A/B는 v0.8.3 투자 기준을 악화시키지 않고 사용 가능한 결과의 정합성과 상태 제어를 먼저 고친다. 일봉 배분에 없던 plan validity를 명시적으로 도입하면 보이는 검토 후보 수가 줄 수 있으므로 단순 후보 수 증가를 성공으로 잡지 않는다. 5C는 실증 데이터 확보가 가장 중요한 선행 조건이다. 사용자 한도 절약: 각 턴은 해당 차수의 계약/수용 테스트만 로딩, 본 문서와 관련 기존 코드/fixture를 재사용. 병렬 에이전트를 기본 사용하지 않고 장시간 대용량 로그는 파일·요약 통계로 처리. 정확성을 위해 High가 필요한 핵심 단계만 사용; 모델별 사용량이나 소진 시간을 수치로 보장하지 않는다.

### 13.1 구체 변경 대상 및 테스트

| 단계 | 파일/함수·데이터 계약 | 추가 회귀/수용 기준 |
|---|---|---|
| A | 신규 `backend/app/decision/`(models, evaluate, repository, allocation, keys; 이름 제안); `api/backtest.py`, `api/data_sources.py`, `api/holdings.py`, `holdings/watch_entry.py:describe,assess_close,observe`, `workspace_query.py`; `candidateScreen.screenAllocation/reviewProfit`, `seedPlan.allocate`, `entryPlan.makeEntryPlan/planGate`, `liveScreen.closedVerdict/diagnose`; TS API types + shared selector/formatter | normal/weak/small/missing/failed/pending/WAIT/risk-reward/band fixtures §2; 0/1/share/fee rounding, capped cash, stop<entry<target, stale rev, copy same semantic row, different hash, concurrent completion, restart, explicit no_trade, historical vs live, watch registered/unregistered, held purpose. 61+41+6 prior checks preserved. Diff actual dec ids, payload shape backward reader |
| B | `ScannerPanel.tsx`, `LiveScanner.tsx`, `ProfitOutlook.tsx:CandidateOutlook`, `ConditionalPlans.tsx`, `HoldingsWorkspace.tsx`, `HoldingSnapshot.tsx`, CSS; `useCandidateScreen` cache/work job adapter; existing data-plan/prepare-stream and job API + new summary | all buckets mutually exclusive, counts reconcile, 0 view shows single explanation, rejected/incomplete only diagnostics, watch/hold retained, desktop/narrow keyboard/return, poll cancellation, timeout→retry→terminal, duplicate key coalesce, failure no overwrite, permission no external auto-call, source correction invalidates; no new GET on tab |
| C | `backtest/scanner.py:_quick_current_candidate,_current_candidate,_attach_three_year_historical_evidence` and historical attach path, `prospective/scanner_observer.py:_exploration_rows,_next_pool,_expand`, `strategy/engine.py:evaluate_all`, `historical_evidence.py`, `profitOutlook.ts` port/reference, `decisionEvidence/Journal`, `exit_policy_research`; offline dataset manifest and metrics | golden old policy, universe count, overlap, missing data, ordered deterministic allocation, strategy switch shadow, fixture lookahead/leakage, OOS same cohort/time/fees/capital/turnover/tail, half-day/illiquidity/ambiguous stop-first, slippage/gap, rejection outcomes. Evidence report+governance approval before promotion |
| D | `market/live_review.py:facts,evaluate,review,discover`, `liveScanRound.ts`, `liveScannerState.ts`, `entryMonitor.ts`, `EntryMonitorPump.tsx`, `App.tsx`, Native launcher/WebView bridge existing; `holdings` decision/management/recovery, `prospective/evaluation.py`, `api/prospective.py`, `jevApi.ts`, AI preview memo | previous session/quote expire race, exact source/revision mismatch, gaps above/below, fake breakout, insufficient minute data, unapproved alternative blocked, no quote poll closed, opt-in alert exact once, plan/budget/account changes stop, OS sleep hidden wake, live scanner/watch same outcome, holding decline not auto-buy, actual trade ledger independent, no unapproved paid AI calls |

### 13.2 매 차수 배포 게이트 (공통)

1. 개발 전 실제 설치 버전과 code/release commit/tag를 확인하고 사용자 변경 사항 보호. 해당 단계 변경 내용·검증과 남은 범위를 보고 후 승인된 작업만 실행.
2. unit/integration/E2E 및 사용자 데이터 복사본 migration 검증. 이전 단계 regression, 원장/설정/관심/보유/실제 보유수량/과거 알림 보존. 새 DB schema additive, downgrade compatibility 또는 안전 backup/restore.
3. 버전 string·installer metadata·update feed·release note 일치, 빌드 산출물 해시 기록. CI run에서 공식 GitHub Releases installer artifact **실제 다운로드** 및 해시/파일 검사, tag와 버전 일치. source ZIP/개발 서버 결과로 installer 성공을 대신하지 않는다.
4. Windows clean install + 기존 버전 upgrade(사용자 데이터 테스트 복사본), 트레이 업데이트 확인, 다운로드/설치 실행, 실패/끊김 또는 롤백 복구, 앱 실행 및 프로그램의 실제 frontend JS & API version 확인. 신규 데이터 손실이나 오래된 asset 캐시 문제 없음을 테스트. 운영 사용자 PC 접근/자동 설치 권한 없으면 검증되지 않은 항목은 '사용자 확인 필요'로 남기고 업데이트를 적용했다고 하지 않음.
5. 배포 후 각 차수에서 사용자가 바로 설치/업데이트 가능하도록 공식 설치 파일 링크 및 테스트 항목 제공. 실패하면 해당 단계 수정/재검증 후 다음 차수로 넘어간다. 릴리스 전 strategy governance 및 권리·위험·개인 정보 조건 재확인. 실제 주문 없음.

## 14. 재현 명세 및 아직 필요한 데이터

실험 작업 위치: 프로젝트 옆 `phase5audit/`의 소스 복사본(제품 파일은 수정하지 않음). 임시 파일은 보관 보장하지 않으므로 주요 재현 정보는 본 문서에 기록한다.

- 기존 Node: 복사한 frontend에서 `node --experimental-strip-types --test tests/{candidateScreen,priceOutlook,liveScreen,seedPlan,scannerDecisionPresentation,outlookLedger,entryPlanPhase4b,quantPhase3}.test.mjs`
- Python: 복사한 backend에서 `PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 python -m pytest -p no:cacheprovider -q tests/{test_screen_study,test_watch_entry,test_historical_evidence_v0212,test_quant_phase3,test_exit_policy_research_v0214a}.py`.
- Browser: 격리 frontend의 Playwright `e2e/p003-scanner-recheck.spec.mjs`에서 테스트 케이스 이름 'seed screening reads', 'Budget fallback compares', 'Watch threshold stays', 'phase 4B', 'phase 4C'(2개) 선택. Vite 개발 서버와 mock routes, 실제 공급자 호출 및 제품 빌드 없음. `browser.log` 6 pass. `p5-probe.mjs` / `probe-results.jsonl`: 실제 함수 fixture, 기본은 유효 strategy, 5·10일 positive evidence, 단독 gate 변형. Python watch assess_close에 status READY, RANGE 9500~11000, stop 9000, target 11500, eligible True, saved_action WATCH, entry ENTRY_CANDIDATE, price 10000, 날짜/revision fixture를 전달하고 entry WAIT 및 historical_evidence WEAK/insufficient 등 추가. 위 §2 수치와 예상 상태 확인.
- `archive_eval.py` / `archive-results.txt`: JSON candidates를 analysis_date로 groupby(73). train 날짜=첫 53 중 최초 test date−30일 이하. test=sorted_dates[53:]. 선택 순서 key: rank/code; −relative_strength_market_pct/rank/code; risk_pct/rank/code; −strategy shrink mean/rank/code. 결측 강도·위험 최하위. top3의 sum(net)/3, 양수 거래수 및 paired per-date difference bootstrap(랜덤 seed 20261231, 10000, 2.5/97.5 percentile index 250/9749). 선택 결과에 성과 결측이 있으면 그 날짜 평가 누락(0으로 처리 금지); 이번에는 없음. 비용 .3/.6 각각 독립 계산. 기존 data를 탐색 목적으로 이미 본 상태로 fresh OOS 아님.
- `p5-ablations.mjs` / `ablation-results.txt`: 32비트 LCG state=(1664525×state+1013904223) mod 2^32, 초기 20261231, U=(state+0.5)/2^32, normal=sqrt(−2log(U1))cos(2πU2). 초기 price=10000; open=previous, close=round(previous×exp(drift+.018×normal)), high=max, low=min, volume=1e6; 511개 날짜 2023-01-01+i calendar day, chart source MARKET_STORE_CONFIRMED_EOD, session_breaks=[]; cutoff i=500. `profitOutlook` 각각 days 5,10 fee=.3, gate bit A B C D threshold .005, valid expected/best 및 win>0 전제. `realizedNet` slice(500,506)/(500,511); 0~15 bitmask의 pass, 평균, 전체 슬롯 평균. 400씩 drift 0 다음 +.001, PRNG 연속. `reviewProfit` full 일치 확인.

**미검증 및 데이터 요청(필요 시, 비밀 정보 제외):**
- 사용자 v0.8.3 2026-12-30 scan input/원래 capture, comparison journal의 전체 gate, reserve/exploration summary, holdings revision IDs와 두 종목 watch context의 *읽기 전용 익명화* 결과. 화면 수치의 실제 원인·추천 기회 부재 수치 분해.
- 당시 사용 가능했던 시장/업종/전체 상장 universe, 원본 일봉/분봉/통합 시세 provider timestamp/venue/adjustment/권리, 상폐·정지·기업 행동, gap/호가·거래대금, 당시 적용 fee/tax. 부족하면 모의 수익이 아니라 불가 사유를 기록. 기존 926 READY archive로 전체 기회 손실 및 실제 5/10일 gate의 수익 영향 계산 불가.
- 클라이언트 호출 trace, API 합산/중복·cache metrics, Windows CPU/RAM/hidden pump/user update 설치 실측. 현행 release CI 성공 기록과 mock 테스트는 사용자 환경 보장이 아님.
- 실증 표본 검정 및 새로운 final OOS, cost/benchmark, 전략 간 신호 중복, 시장·업종 국면별 성과, 실제 사용자 workflow UI test, Jev incremental benefit. 자료 확보 및 사전 검증 조건이 만족되기 전까지 전략 승격/수익 개선 주장 금지.

**연구 종료.** 제품 변경은 사용자 승인 이후 5A부터. 본 문서의 신규 스키마, UI, 버전, 모델, 알고리즘 및 성능 목표는 구현/검증 전의 권고이며 실측 결과가 아니다.
