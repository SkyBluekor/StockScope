# StockScope 개발 실행 안내

> 2026-12-02 · [마스터 개발 기술서 v2.1](docs/STOCKSCOPE_MASTER_TECHNICAL_SPEC_v2.1.md)이 P0~P6의 현재 단일 제품 개발 기준이다. 현재 P0 전이 게이트를 먼저 완료하고 P1로 이동한다. 기존 JEV 우선순위/경로/상태는 아래 역사 기록이며 현재 작업 순서를 지시하지 않는다.

- 개발 브랜치: `codex/p0-01-mvp-c1-c2-integration-20261022`, Draft PR #170. 기존 다른 브랜치 및 main 보존, 전체 병합 금지.
- 기존 모듈 재사용, 실제 기능 구현·회귀 검증 및 실환경 인수 구분. 운영 DB/유료 API/외부 전송/정책 활성화는 별도 승인; 키·계좌·원본 데이터 비공개. 기술서 §11에 상태와 필요한 변경만 기록한다.
- 사용자의 실제 PC 경로 및 실행 설정을 우선하고 격리 복사본으로 안전성을 확인한다. 실제 운영 정책을 변경하지 않는다.

---

## 역사 기록 — 2026-10-29 JEV 중심 개발 안내 (현재 우선순위 아님)

# StockScope agent/developer continuation guide

> Updated 2026-10-29. **Read before starting further StockScope development.** This is a routing note for Codex/other ChatGPT sessions, not a license to ignore product safety or the user's instructions.

## Current user priority

**Implement real TypeSafe JEV (System One) integration for Scanner Decision Reviewer**, not additional G2 candidate-history UI. G2-05 is paused. G2-01 through G2-04 are existing working features.

Read:
1. [Next-chat handoff](docs/JEV_NEXT_CHAT_HANDOFF.md).
2. [JEV live integration master plan](docs/JEV_LIVE_INTEGRATION_MASTER_PLAN.md) — authoritative **step/status checklist for this implementation**.
3. [Existing JEV v2 design](docs/설계/StockScope_JEV_통합설계_v2_2026-10-06.md).
4. [S7.4 source/rights/time boundary](docs/설계/JEV-ACT2-S7.4_데이터_출처_권한_및_시점_분류_기준.md).

**LIVE-01 real authored-synthetic provider PASS; LIVE-02 real Scanner local-readiness UI PASS; LIVE-03 actual-market HOLD diagnostic UI PASS; LIVE-04 authored-synthetic Mock manual request + catalog display USER WINDOWS UI PASS. REAL-MARKET TypeSafe REVIEW REMAINS BLOCKED.** The user supplied a real Windows screenshot showing isolated virtual ticker `999991` with `VALID` saved result, Mock disposition `REVIEW_REQUIRED`, returned model `jev-mock-returned` identity `MATCHED`, one mock call, zero actual provider calls and saved review ID. This is not an AI verdict on selected real ticker 셀트리온 (068270), where the UI still states `AI 검토 미제공`. The screenshot does not independently establish user refresh/double-click behavior, although the existing CI/API tests verify the underlying contract. Preserve KRX raw/derived rights HOLD and default real review OFF. LIVE-04 real-market E2E is NOT DONE. Continue existing V4 Provider and catalog; G2-01~04 preserved, G2-05 paused; PR #170 remains Draft.

## Non-negotiable development behavior

- Do **real code implementation**, not another audit/handoff/spec loop. Reuse `backend/app/jev/typesafe_provider.py`, `review_service.py`, `typesafe_service.py`, `backend/app/api/jev.py`, existing Scanner UI and JEV identity/policy/tests.
- Existing default `GET /api/simulation/jev/review-feature` is **disabled**, despite real TypeSafe transport already existing. Do not report JEV as product-ready merely because synthetic canary/API usage exists.
- Existing S7.4/S8 documents mark **real market-derived data outbound to TypeSafe NO-GO / PROVIDER_HOLD** until verified permission, source rights, proper as-of data and target-bound execution approval are established. Do not bypass this with text paraphrase, hashing, aliases, user key possession, or "synthetic" labeling of market-derived data. **Real JEV calls with genuinely synthetic original test data may proceed under separate explicit billable approval**, so engineering is not stalled.
- JEV is advisory only. Preserve Scanner ranking/decisions/Risk, Prospectve frozen captures, holdings and no-real-orders boundary. Provider error/timeout/schema drift must leave baseline unchanged.
- Never commit or print `.env`, `JEV_API_KEY`, provider/brokerage credentials, raw user-market datasets or sensitive provider payloads.
- No paid live provider requests in CI, no implicit auto-trigger upon UI visits; explicit opt-in with meaningful cap for pilot usage.
- Use the existing development branch `codex/p0-01-mvp-c1-c2-integration-20261022` and Draft PR #170 unless the user requests otherwise. Never silently merge to `main`.
- User's currently verified Windows development folder is `C:\Projects\StockScope`, and the ordinary startup command is `.\run-dev.ps1`. Do not assume `C:\Projects\StockScope-G2` exists on this PC. Other PCs may use different paths. Use copy-isolated preview for existing local DBs.
- Every completed stage: update the master plan status table and handoff with commit SHA, CI and real Windows UI state. Do not claim CI equals actual live JEV review.

## Reference

GitHub repo: https://github.com/SkyBluekor/StockScope · PR: https://github.com/SkyBluekor/StockScope/pull/170 .


## Latest LIVE-04R execution (2026-10-29)

CODE + CI 4/4 PASS ([Actions #40823176776](https://github.com/SkyBluekor/StockScope/actions/runs/40823176776), code HEAD `9dac50d`); **user Windows browser UAT not yet done, real-market TypeSafe outbound HOLD**. Read-only `/local-readiness` returns actual captured Horizon/policy, source event timestamps (missing stays null), and original-versus-legacy-derived strategy identity without modifying frozen capture. Actual Scanner AI tab now prioritizes selected real stock readiness/rights HOLD and folds verbose diagnostics and synthetic demo. Previous numeric Horizon policy remains `EVALUATION_PENDING`; no historical backfill and no newly approved data source or real-market V4 model call. Next: `C:\Projects\StockScope` pull + `.\run-dev.ps1` Windows browser UAT; validate that legacy candidates remain blocked. Preserve LIVE-04R partial state, G2-05 paused, Draft PR #170, no paid calls.


## LIVE-04R Windows acceptance update (2026-10-29)

User actual PowerShell confirmed the 2026-10-28 COMPLETE 셀트리온 068270 candidate sample_index=0 and **both read-only localhost API requests HTTP 200**: `local-readiness` → `NEEDS_EVIDENCE`, `outbound-preflight` → `HOLD`. The next actual Windows browser screenshot confirms the concise selected-stock/Horizon/strategy/rights summary renders **without previous API retrieval errors** and real JEV button remains disabled. **LIVE-04R existing-candidate API+UI substage Windows UAT PASS**. Earlier HTTP 422 was resolved after launcher/port handling, but exact previous process/database mapping was not proved. **Do not claim full LIVE-04R readiness**: no verified fresh actual capture reaches `LOCAL_V4_PROJECTABLE`, policy Horizon is still `EVALUATION_PENDING`, original source rights/strategy/time evidence missing. Real TypeSafe calls remain BLOCKED. Keep G2-01~04, G2-05 paused, PR #170 Draft, dev launch `.\run-dev.ps1`.
