# UX-R07 — 최종 Windows 인수 체크리스트

**2026-12-07 KST 상태: R01~R06 개발 게이트 통과, R07 개발 측 통합 검증 완료, 사용자 Windows 일괄 인수 대기.** 사용자 실제 운영 자료·브라우저 확대·판단 시간은 미검증이며 R07 전체 PASS는 아직 아니다.

## 개발 측 검증 완료 및 후보 고정

인수 코드 후보: [`00671fd25ba579760e26c8adef823faa3b6fb5c9`](https://github.com/SkyBluekor/StockScope/commit/00671fd25ba579760e26c8adef823faa3b6fb5c9) (PR #170 Draft, main 병합 없음). 아래 결과는 이 SHA의 [CI 47650492351](https://github.com/SkyBluekor/StockScope/actions/runs/47650492351)에 한한다. 후속 인수 기록 문서 커밋은 코드 후보를 바꾸지 않는다.

| 검사 | 결과 |
|---|---|
| Backend Python 3.11 | 3,017 passed, 2 skipped, 1 warning |
| Backend Python 3.14 | 3,017 passed, 2 skipped, 1 warning |
| Frontend Node 22 | 단위/계약 128/128 (15 suites), build 성공 |
| P003 실제 앱 격리 Chromium | 30/30 |
| P004 격리 Chromium | 9/9 |
| Fresh Clone / Windows | 성공(자동화된 별도 Windows runner, 사용자 PC 아님) |
| CI 전체 | 4/4 PASS |

### 최종 캡처 대조

- [P003 artifact 15988226598](https://github.com/SkyBluekor/StockScope/actions/runs/47650492351/artifacts/15988226598): PNG 149장. [P004 artifact 15987599850](https://github.com/SkyBluekor/StockScope/actions/runs/47650492351/artifacts/15987599850): PNG 14장. 총 163장.
- R06 38장 전부 직접 검토(운영/구간/상태 각 12장 접촉 시트 및 달력 충돌·작업 미확인 모바일 원본 2장). 구간 768/390px의 2열 3행, 운영 잠금/정책 우선 표시, 시장일 불일치, 마지막 확인 수치 60/100 및 기존 작업 확인 경로 정상. 초기 25/100으로 되돌아가는 현상 없음.
- 이전 단계/공통 PNG 125장 중 118장은 기존 보관 artifact의 같은 이름 PNG와 SHA-256 일치: R02 시장 12, R03 Scanner 12/과거 근거 8, R04 분석/과거 성과/보조 27, R05 추적 12/보유 25/Feedback 12/전향 1/VAL.2 1, UX07 공통 8. 기존 단계별 시각 검토 기록을 재사용하며 현재 시장/Scanner 접촉 시트도 추가 직접 확인. 기준 보관 artifact: 15940362820, 15960262604, 15978874518, 15979547269, 15978757581.
- 달라진 7장(UX07 설정 창 6장 및 저장 추적 목록 1장)은 모두 직접 재검토. 신규 가로 잘림/겹침 또는 상태 의미 훼손을 발견하지 않음. 화면 캡처는 합성 자료의 대표 스크롤 위치, 정적 증거이며 모든 실제 데이터/확대/대비/반응 속도 검증으로 확대하지 않음.
- 결과: 개발 측 코드/CI/캡처 게이트 충족. 새로운 기능 범위 확장이나 미관만을 위한 반복 수정은 하지 않는다. 최종 인수는 아래 실제 PC U1~U8과 확대/시간 측정으로 판단한다.

### N01 이후 인수 후보 갱신 (2026-12-07)

최신 검증 후보는 [`fa6a428efd988a99d05003480d0600b585e80e8c`](https://github.com/SkyBluekor/StockScope/commit/fa6a428efd988a99d05003480d0600b585e80e8c) / [CI 47749614625](https://github.com/SkyBluekor/StockScope/actions/runs/47749614625) 4/4 PASS이다. N01은 기존 전략 원본 안내와 AI 제한 문구·상태 구분을 수정했으며 직전 UI 캡처 7장 확인(af43b093), 후속 테스트/문서 변경 이후 Python 각각 3,017, frontend 129, P003 31, P004 9, Windows 통과. U2/U7에서는 간결한 경고와 상세 접근, AI 검증 대기/조회 실패/꺼짐 차이도 확인한다. 이전 R07 CI·캡처는 역사적 증거로 유지한다. 사용자 실제 인수는 미완료.

### A·B·C 통합 검증 후보 갱신 (2026-12-07)

최신 검증 코드 [`36c28b3d9cdd1c4d2aad3c425855b3ee9394f1e9`](https://github.com/SkyBluekor/StockScope/commit/36c28b3d9cdd1c4d2aad3c425855b3ee9394f1e9) / [push CI 47758254680](https://github.com/SkyBluekor/StockScope/actions/runs/47758254680): 4/4 PASS. Python 두 환경 각각 3,028 passed / 2 skipped / 1 warning, frontend 129/129 및 build, P003 31/31, P004 9/9, Windows Fresh Clone PASS. B4의 저장과 Choice 조회 실패 분리, 이전 승인 해제, 재확인 회복 테스트 포함. 이 SHA에 대해 모든 PNG를 새로 직접 검토한 것으로 주장하지 않는다. 이후 문서 전용 커밋은 코드 후보를 바꾸지 않는다. 실제 Windows 종합 인수는 아래 기존 U1~U8 및 §5를 한 번에 확인한다.

## 1. 인수 후보 확정 및 안전 경계

- PR #170의 통합 브랜치에 대해 최신 후보 SHA와 GitHub Actions 4개 job 성공, P003/P004 결과 및 R01~R06 캡처 검토 기록을 확인한다. 변경이 생기면 후보 SHA를 다시 고정한다.
- 기존 작업 폴더의 미커밋 변경은 보존한다. `git status --short`, `git rev-parse HEAD`, `git fetch origin codex/p0-01-mvp-c1-c2-integration-20261022`로 확인만 한다. 사용자 승인 없이 main을 전환/병합하거나 reset하지 않는다.
- 실행 중인 서버와 예약 수집·Watch·복원 작업을 확인한다. 운영 DB는 덮어쓰지 않는다. 필요한 데이터 사본은 기존 일관된 SQLite backup 경로로 생성한다(열린 WAL의 본체 파일만 복사하지 않음). 기존 정책·설정 및 .env는 보존하고 비밀값을 외부로 보내지 않는다.
- 복원 중단 상태가 의심되면 원래 프로젝트 루트에서 ` .\.venv\Scripts\python.exe tools/data/restore_recovery.py --check`로 읽기 전용 확인한다. 중단 표시가 있으면 인수 HOLD, 기존 DB/안전본 보존 및 문서화된 격리 복구 절차를 따른다. 자동 복원·중단 표시 해제 금지.
- 기존 [Windows Scanner 격리 UAT](STOCKSCOPE_P0_03_WINDOWS_BROWSER_REAL_API.md)와 `tools/data/p0_04_windows_readonly_browser_uat.py --holdings-db <실제 로컬 경로> --market-db <실제 로컬 경로>`는 해당 지원 환경 및 검증된 사본 경로를 사용할 때만 별도 실행한다. 이 도구들의 제한된 성공 결과를 전체 UI 인수로 확대하지 않는다. HOLD는 PASS가 아니다.
- 사용자 PC에서 실제 화면 확인은 사용자가 선택한 기존 런타임의 안전한 조회 범위 또는 별도 검증 환경에서만 수행한다. 읽기 전용 격리 도구와 일반 `run-dev.ps1`은 같지 않다. 일반 서버 기동에 수집/Watch/쓰기 가능성이 있으므로 실제 동작과 설정을 확인하기 전에 무조건 실행하지 않는다. 계좌 적용·신규 연구 등록·가상 실행·재탐색 등 쓰기 동작은 격리 데이터에서만 명시 실행한다.

## 2. 한 번에 보는 사용자 점검 동선

| ID | 화면 | 확인할 질문과 기대 결과 | 기록 |
|---|---|---|---|
| U1 | 시장 현황 | 어느 시장을 볼까? 시장별 확정일/등락/방향이 먼저 보이고, 날짜 불일치는 보류로 표시. 실제 자료를 휴장/최신으로 추측하지 않음. | 미수행 |
| U2 | 종목 후보 찾기 | 어떤 후보를 왜 검토할까? 추천·조건 대기·위험, 후보 당시 기준일, 선택 상세가 일관됨. 후보 상세의 핵심 판단과 가격을 찾고 기존 목록으로 돌아감. | 미수행 |
| U3 | 종목 분석 | 당시 판단과 현재 조건은 무엇이 다른가? 확정 종가/실시간/수동 시나리오 구분, 현재 입력 변경 시 이전 결과 표시, 출처 복귀. 가상 값은 실제 원장에 저장하지 않음. | 미수행 |
| U4 | 종목 과거 성과 | 검증 완료와 성과 양호를 혼동하지 않는가? 거래 표본·승률·평균 순수익·낙폭 및 비용/기간 확인. 과거 승자 없음과 현재 전략 구분. | 미수행 |
| U5 | 종목 성과 추적 | 추천 기준과 최근 관측 수익의 의미는? 5·10·20거래일 표본 분모, 아직 미성숙·미확인, VAL.2 미실행/종료/미종료와 실제 보유 손익 구분. | 미수행 |
| U6 | 내 종목 관리 | 실제 기록 수량/단가/평가손익/평가일과 적용 계획이 보이는가? 관심·보유, 실제 원장/제안, 수동·증권사 중복 가능성 구분. 실제 계좌 기록·계획을 임의 변경하지 않음. | 미수행 |
| U7 | 전략 연구·운영 | 운영 중 정책, 근거 및 승인 잠금이 먼저 보이는가? 저장 연구 → 구간 계획 확인 → 성과 근거 별도. 등록/달력 분할은 검증 완료나 자동 운영 적용이 아님. | 미수행 |
| U8 | 데이터 상태·복구 | 설정 조회·백엔드·시장 날짜·진행 상태와 다음 조치가 구분되는가? 미확인 작업을 완료로 표시하지 않고 마지막 확인 수치 보존. 복원/삭제 자동 실행 없음. | 미수행 |

## 3. 공통 시각·조작 검증

- 실제 Windows 브라우저에서 주 사용 해상도(예: 1920×1080) 기준 모든 U1~U8을 라이트 및 다크로 확인한다. 1440/1280/1024/768/390px의 자동 캡처/경계 검사는 별도 CI 근거로 참조한다. 좁은 상세의 280/360/450/600px 및 실제 125%·150% 브라우저 확대에서 핵심 정보와 버튼을 확인한다. 브라우저 확대와 단순 viewport 축소는 동일하다고 주장하지 않는다.
- 우선 판단·경고·주 행동이 가려지거나 한 글자씩 줄바꿈되거나 겹치지 않아야 한다. 표는 필요시 명시된 내부 영역만 스크롤 가능하며 상세/계좌/관리 버튼에 접근 가능해야 한다. 키보드 Tab/Enter, ESC 닫기, 이전 화면으로 돌아가기와 선택 유지 확인.
- 3초 결론 / 10초 핵심 근거 / 30초 행동은 측정 목표다. 각 U1~U8 첫 표시 후 핵심 판단을 찾기까지, 근거를 찾기까지, 다음 행동을 식별하기까지 시간을 실제 측정한다. 사용자가 재설명 없이 뜻을 이해하는지 기록한다. 이해되지 않는 상태를 단순 속도 PASS로 처리하지 않는다.
- 실제 데이터가 없는 상태는 N/A 또는 HOLD로 기록한다. 보유/실시간/검증 결과를 만들기 위해 운영 DB를 임의 편집하지 않는다. 임의로 실패를 유발하기 위해 실사용 서버/네트워크를 중지하지 않는다. 오류 재현은 격리 환경에서 수행한다.

## 4. 결과 기록 (실제 점검 후 작성)

| 항목 | 실제 확인값 |
|---|---|
| 후보 commit SHA / CI run | `bc00f3de8d202d4db0dc9822d331df703f9b02da` / [48254508694](https://github.com/SkyBluekor/StockScope/actions/runs/48254508694) 및 [48254516874](https://github.com/SkyBluekor/StockScope/actions/runs/48254516874), 4/4 PASS |
| Windows / 브라우저 / 해상도 / 배율 / 테마 | 미확인 |
| 원본 보존·격리 여부 / 복구 점검 | 미확인 |
| U1~U8 통과·실패·HOLD | 미수행 |
| 125% / 150% 실제 확대 | 미수행 |
| 결론/근거/행동 시간, 클릭 수, 혼동 내용 | 미측정 |

문제 재현 시: 화면 ID / 모드·해상도·배율 / 동작 / 기대 / 실제 / 개인 정보 제거 캡처 / 후보 SHA. 실거래·외부 호출·키·개인 원장 내용은 공유하지 않는다. 치명적 상태 오인·실제 자료 훼손·의도치 않은 쓰기·핵심 잘림은 실패이며 재작업한다. 단순 미관은 실제 이해·동선에 영향을 주는 경우만 수정한다. 원격 개발 CI 완료와 사용자 인수 완료를 별도 상태로 유지한다.

## 5. A·B·C 일괄 인수 실행 (2026-12-07)

기존 도구를 재사용한다. 아래는 현재 프로젝트의 기존 데이터에 대한 **읽기 전용** 검증이고 연구 결과 파일만 새로운 로컬 폴더에 저장한다. 데이터 경로는 기존 환경 설정을 따른다. 실제 작업 폴더에서 서버·예약 수집·동기화·복원·정책 writer가 중지되었는지 먼저 확인한다. 중지되지 않았거나 복원 경고가 있으면 운영 점검을 보류한다. 원본 DB를 덮어쓰거나 신규 다운로드·유료 호출·정책 활성화하지 않는다.

**후보 확인 및 업데이트:** 기존 작업 브랜치가 `codex/p0-01-mvp-c1-c2-integration-20261022`이고 작업 트리가 깨끗할 때만 `git fetch origin codex/p0-01-mvp-c1-c2-integration-20261022` 후 변경 내역을 확인하여 fast-forward 업데이트한다. 다른 브랜치나 미커밋 변경이면 중단하며 reset/stash/강제 전환하지 않는다. `git rev-parse HEAD`와 `git diff --name-only 36c28b3d9cdd1c4d2aad3c425855b3ee9394f1e9 HEAD`로 후보 코드와 동일한지 확인한다. 이후 문서 전용 변경만 있으면 동일 코드 후보로 기록한다. 다른 코드라면 해당 SHA의 CI를 먼저 확인한다.

### 기존 CLI 한 번의 실행 묶음

프로젝트 루트에서 기존 .venv를 사용한다. `2026-12-04`, 120/120일, 시장별 5종목, 5/10/20거래일, 왕복 비용 0.3%는 기존 B 묶음의 **기술적 연구 가정**이며 현재 최종 확정 일봉이나 승인된 비용·Horizon 정책이 아니다. 이 소표본으로 정식 추천 성능·승격 가능성을 단정하지 않는다.

```powershell
$py = ".\.venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $py)) { throw "기존 Python 환경 확인 필요" }
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$reportDir = Join-Path $env:LOCALAPPDATA ("StockScope-Acceptance-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $reportDir -ErrorAction Stop | Out-Null

& $py tools/data/restore_recovery.py --check
if ($LASTEXITCODE -ne 0) { throw "복원 상태 확인 필요. 나머지 실행 중단." }

& $py tools/data/doctor.py
if ($LASTEXITCODE -ne 0) { throw "환경/원본 데이터 상태 확인 필요. 연구 중단." }

$report = Join-Path $reportDir "strategy10-periods.json"
& $py tools/data/analyze_strategy01_existing10.py --end 2026-12-04 --days 120 --warmup 120 --per-market 5 --holding-periods 5 10 20 --cost-pct 0.3 --include-prospective |
    Set-Content -LiteralPath $report -Encoding UTF8
$researchExit = $LASTEXITCODE
$result = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
$result | Select-Object status,reason,as_of,network_requests,db_writes
if ($result.calendar) {
    $result.calendar | Select-Object status,markets_aligned,common_session_count
}
Write-Host "Research exit: $researchExit"
Write-Host "Full local report: $report"
```

- A: 기존 U1~U8/두 테마/확대 및 3·10·30초 확인을 같은 인수 세션에서 수행한다. 기존 안전한 실제 화면 또는 승인된 격리 환경만 사용하며 이 명령이 서버를 시작하지 않는다. 의도하지 않은 외부 호출·원장 쓰기가 필요한 항목은 HOLD/N/A.
- B: `GROUPED_DESCRIPTIVE_ONLY`는 같은 표본 기술 비교가 실행되었다는 의미다. `CALENDAR_UNRESOLVED`, `DATA_INSUFFICIENT`, `UNAVAILABLE` 등은 차단 사유이며 실패한 결과를 승인 가능한 성능으로 바꾸지 않는다. `--allow-unresolved-calendar`는 기본 인수에 사용하지 않는다. Prospective inventory는 별도 읽기이며 공통 원자 스냅샷이 아니다. 원본 JSON에는 종목 식별자·로컬 자료가 포함될 수 있으므로 전체를 외부에 업로드하지 않는다. 달력 미확인 날짜와 aggregate 수치 등 필요한 부분만 공유한다.
- C: 기존 U7에서 실제 운영 policy source/fallback, 등록 연구와 승인 차단 상태를 확인한다. doctor의 P4 manifest 상태는 준비도일 뿐 성과/승격이 아니다. 실제 저장된 연구 manifest, Shadow 관측 및 독립 holdout은 기존 도구의 명시 입력과 적격 증거가 있을 때만 다음 연구에 사용한다. U2 AI 탭에서 미제공/조회 오류/준비 상태를 확인한다. B4 실제 메모 저장·모델 확인·전송 preview는 별도 선택과 허용된 로컬 입력/격리 환경이 있을 때만 확인하며, AI 호출/정책 적용/운영 migration은 이 묶음으로 승인되지 않는다.

**한 번에 전달할 결과:** 후보 SHA, restore guard와 doctor의 요약(개인 종목/키 제외), B status/reason/calendar 및 집계 결과, U1~U8 중 실제 문제만 화면 ID/배율/기대·실제와 함께 기록. 확인하지 못한 항목은 미수행/HOLD로 명시한다. 다음 작업은 이 실제 증거에서 발생한 문제 또는 자료 부족을 해결하는 것이며 반복적인 합성 CI나 신규 하위 명세로 대체하지 않는다.


## 6. 개인판 고정·개발 환경 분리 준비 (2026-12-09)

- A 인수 전에는 승인된 개인판이 존재한다고 가정하지 않는다. 최신 통합 후보에서 기존 §5의 restore guard/doctor, 일관된 backup, U1~U8을 일괄 확인한다. 사용자 인수 통과 후 실제 검증 SHA를 기록하고 개인판 checkout을 유지한다. 실사용 환경에서 개발 branch pull/reset/실험 migration을 수행하지 않는다.
- 개발용으로 개인판 밖의 **새 sibling worktree**를 만들고 별도 개발 branch를 사용한다. 기존 worktree가 있는 경로에는 생성하지 않는다. clean shell에서 STOCKSCOPE_* / PYTHONPATH / PYTHONHOME / VIRTUAL_ENV의 상속이 없음을 확인하고 새 작업 폴더의 .env를 복사하지 않는다. 기존 setup.ps1로 별도 .venv/node_modules 및 새 runtime을 준비한다. 원본 DB/WAL, 설정, 비밀키, 승인 정책, Drive transport를 그대로 공유하지 않는다. 필요 시 기존 SQLite backup/격리 복원 절차로 승인된 데이터 사본만 가져온다.
- 기존 run-dev.ps1의 기본 포트 8000/5173을 유지한다. 새 개발 checkout에서 포트 8001/5174를 지정할 수 있고 Vite의 상대 /api proxy는 해당 backend 포트만 가리킨다. strictPort로 임의 frontend 포트 변경을 막는다. -CheckOnly는 restore guard 및 포트 점검 후 서버를 시작하지 않는다. -IsolatedFrom에 개인판 절대경로를 지정하면 겹친 checkout, 기본 포트, 상속 StockScope/Python 설정, 런타임/환경파일 경로 리디렉션 및 하드링크를 차단한다. 이는 파일 경로 검사이며 네트워크 차단·전역 writer lock·모든 실행 경로의 강제 격리를 보증하지 않는다. setup 이전에는 새 폴더/clean shell 조건을 먼저 지킨다.
- 실제 개인판 사용 시작 및 rollback 검증, 양 checkout 동시 브라우저 연결의 정확한 데이터 소유자 확인은 사용자 PC 인수에서 기록한다. 운영 policy 승인/실거래/유료 호출은 이 작업의 범위 밖이다.

예시: 새 개발 checkout에서만 아래 명령을 실행한다. 개인판 경로는 실제 확인된 위치를 입력한다.

~~~powershell
.\run-dev.ps1 -BackendPort 8001 -FrontendPort 5174 -IsolatedFrom <개인판 절대경로> -CheckOnly
# preflight 통과 후 명시 실행
.\run-dev.ps1 -BackendPort 8001 -FrontendPort 5174 -IsolatedFrom <개인판 절대경로>
~~~

B 손실 진단은 통합 기술서 §11.5.2의 동일 20종목 명령을 그대로 쓴다. 새 market_close_context는 종료 거래의 진입일/청산일 양 종목·지수 종가끼리 비교하는 설명용 관측이다. 당일 거래 및 누락/이상 종가는 분모에서 별도 제외하며 END_OF_DATA는 종료 거래가 아니다. 실제 체결 상대성과·고정 관측 기간·독립 표본·자본곡선 기반 NO_TRADE 평가와는 다르다. flat_cash_trade_context는 거래 단위 순수익과 0의 차이만 제공한다.


### 일괄 읽기 전용 수집 명령 (12/09)

기존 §5/§6의 개별 CLI를 아래 명령 하나로 묶는다. 최신 코드의 CI 성공·동일 SHA 확인 후, 모든 writer를 중지한 실제 작업 폴더에서 기존 Python으로 실행한다. 자동 fetch/pull, 백업, 복원, 설치, 서버 기동, 정책 활성화는 하지 않는다. 추적 파일 변경 상태면 HOLD. 수집 완료는 사용자 UI 인수나 운영 승인과 다르다.

~~~powershell
.\.venv\Scripts\python.exe -m tools.data.personal_acceptance --writers-stopped
~~~

LOCALAPPDATA의 신규 StockScope-Acceptance 폴더에 guard/doctor/research 로그와 고정 20종목 상세 JSON을 저장한다. 대화에 전달할 파일은 share-summary.json만 사용한다. 원본 상세 보고서 및 로그는 로컬 보존한다. report의 상태·미확인 항목은 결과대로 유지하고 실제 U1~U8 및 백업/복구는 기존 체크리스트로 확인한다. PowerShell 5.1의 UTF-8 BOM 삽입으로 경로검사 stdin 구문 오류가 확인되어 Python 검사 파일을 직접 실행하도록 수정했다. 이 수정의 push 및 PR CI 4/4 PASS를 확인했다.


### 고정 인수 후보 적용 (2026-12-09)

이 절이 §5의 이전 후보 및 연구 명령보다 우선한다. 실제 프로젝트 폴더에서 서버·예약 수집·동기화·복원·정책 writer를 정상 중지한 뒤 실행한다. 작업 브랜치가 다르거나 추적/비무시 파일 변경이 있거나 로컬 이력이 후보와 달라지면 중단한다. 자동 브랜치 변경·reset·stash·DB 복원은 하지 않는다. 최신 원격 tip을 무조건 pull하지 않고 통과한 후보 SHA만 fast-forward 대상으로 사용한다.

~~~powershell
$branch = "codex/p0-01-mvp-c1-c2-integration-20261022"
$candidate = "bc00f3de8d202d4db0dc9822d331df703f9b02da"
$currentBranch = git branch --show-current
if ($LASTEXITCODE -ne 0 -or $currentBranch -ne $branch) { throw "Check branch" }
$dirty = @(git status --porcelain)
if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) { throw "Check local changes" }
git fetch origin $branch
if ($LASTEXITCODE -ne 0) { throw "Fetch failed" }
git merge-base --is-ancestor HEAD $candidate
if ($LASTEXITCODE -ne 0) { throw "Candidate is not a fast-forward from this checkout" }
git merge --ff-only $candidate
if ($LASTEXITCODE -ne 0) { throw "Fast-forward failed" }
$actual = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -ne $candidate) { throw "Unexpected candidate SHA" }
.\.venv\Scripts\python.exe -m tools.data.personal_acceptance --writers-stopped
~~~

명령이 반환한 share-summary.json을 로컬 확인 후 전달한다. 전체 로그·상세 거래 보고서·.env·DB 파일은 전송하지 않는다. READONLY_EVIDENCE_COLLECTED는 수집 성공이며 개인판 승인과 다르다. 복구/실제 U1~U8/독립 실행 여부는 기존 인수 항목에 기록한다. 원격 개발은 다음 실자료에 근거해 필요한 변경만 수행한다.


## 2026-12-16 — 투자 관리 통합 인수 추가 점검 (STEP 1~6)

코드 후보: [79e4319](https://github.com/SkyBluekor/StockScope/commit/79e4319cf582e48dc08313e30a898dbfb0dfddc9), [CI 49590710862](https://github.com/SkyBluekor/StockScope/actions/runs/49590710862) 4/4 PASS. Python 3.11 3,100 passed / 2 skipped / 1 warning; Python 3.14, frontend Node 22, fresh clone Windows 성공. 이 기록은 개발 측 자동 검증이며 실제 사용자 Windows, 실제 자료 수치, 성능 개선 폭, 독립 전략 성과를 확인한 것이 아니다. 이후 문서 전용 커밋은 코드 후보를 바꾸지 않는다. PR #170 Draft 및 기존 승인 게이트 유지.

### 업데이트 및 실행 전 확인

실행 중인 StockScope 서버와 작업을 종료한 다음 기존 프로젝트 루트에서 실행한다. 미커밋 변경이 있거나 브랜치가 다른 경우 중단하고 보존한다. 아래는 해당 개발 브랜치에 이미 있는 작업 폴더만을 위한 명령이다. main을 전환하거나 reset하지 않는다.

```powershell
git status --short
git branch --show-current
git fetch origin codex/p0-01-mvp-c1-c2-integration-20261022
# 작업 트리가 깨끗하고 현재 브랜치가 위 이름과 일치할 때만:
git pull --ff-only origin codex/p0-01-mvp-c1-c2-integration-20261022
git rev-parse HEAD
````

기존 Python 환경이 정상이라면, 데이터 보존을 위한 통합 백업은 명시적으로 선택한다. 별도 사용자 승인 없이 복원하거나 기존 데이터베이스를 덮어쓰지 않는다. 시장 DB가 크면 백업에 시간/공간이 필요하다. 아래 명령은 실제 로컬에서 사용자가 선택해 실행하며 이 문서 작성 시 실행하지 않았다.

```powershell
.\.venv\Scripts\python.exe tools/data/restore_recovery.py --check
# 충분한 디스크 공간이 있을 때 시세와 성과 이력까지 포함하는 백업
.\.venv\Scripts\python.exe tools/data/backup_runtime.py --include-market
````

이상이 없고 기존 수집/Watch/쓰기 설정이 의도한 상태인지 확인한 다음 ` .\run-dev.ps1`로 실행한다(기본 frontend http://127.0.0.1:5173, backend 8000). 의존성 누락 또는 기존 스키마 준비가 필요하다는 진단이 있을 때에만 ` .\setup.ps1`를 사용한다. 일반 기동과 격리 읽기 전용 UAT는 다르다. 쓰기·복원 테스트는 안전한 별도 사본에서만 실행한다.

### 실제 Windows 사용자 점검 동선

| ID | 동선 | PASS 기준 | 실제 PC 상태 |
|---|---|---|---|
| I1 | 시장 현황 → 오늘의 투자 현황 | 보유/추천 기준일, 실제 보유와 가상 성과 분리, 각 바로가기, 자료 부족 표시 | 미수행 |
| I2 | 내 종목 관리 → 손익·대응 우선순위 → 종목 상세 | 실제 계좌 수량/평단/평가액/손절·목표·판단 사유 및 이전 판단/실제 매매 구별, 복수계좌 합산 불가 사유 | 미수행 |
| I3 | 추천 성과 검증 → 지속 추적 | 이전 추천일의 종목, 진입/미진입/청산/보유/보류 분리, 기준일·비용 및 개별 원화 손익 | 미수행 |
| I4 | 가상 포트폴리오 → 7일 또는 30일 계산 | 정수 수량, 중복 보유 차단, 비용, T+2, 일별 총자산=가용현금+결제대기+보유평가액, 시장 비교 및 MDD, 결측 시 보류 | 미수행 |
| I5 | 고정 시작일 누적 → 서버 저장 → 서버 이력 조회 → 이전 결과 열기 | 동일 시작/조건 유지, 동일 결과 중복 없음, 이전 결과 표시, 과거 확정 거래 변경 시 저장 차단. 별도 사본에서 앱 재기동 후 복원 확인 | 미수행 |
| I6 | 자동 평가 / 서버 자동 저장 | 기본 OFF, 명시 선택 시 앱 열린 동안 확정일당 한 번, 실패 시 자동 재시도 없음. 실제 운영 시세의 자동 수집과 혼동하지 않음 | 미수행 |
| I7 | 실패 분석 → 손실 사례 / 재추천 대기 비교 | 청산 근거와 당시 추천, 회피 손실과 놓친 이익, 인과 미확인 및 운영 미적용 표시 | 미수행 |
| I8 | 전략 개선 → 제외 비교 → 등록 연구 / 미래 성과 검증 근거 | 동일 조건 비교, 미래 관측·독립 검증 부족 명시, 운영 승격/학습 금지 상태 유지 | 미수행 |
| I9 | 백업 및 복원 | manifest의 paper_history_v1, SHA-256/건수, 별도 새 환경에서 시장·시뮬레이션과 함께 명시 복원 및 기존 파일 덮어쓰기 차단 | 미수행 |

- I4/I5의 성과는 같은 평가일의 한 건을 수량×가격차−비용으로 직접 비교하고 최종 자산의 합계를 대조한다. 분할 청산 모델은 최종 청산에 전체 원금과 수익을 처리하는 근사이므로 실제 체결로 해석하지 않는다.
- 30일 평가 첫 실행/동일 조건 재실행, 고정 시작 평가(자료가 있는 범위)의 후보/회차/거래일 수와 실제 경과 시간을 기록한다. 속도 비교는 같은 데이터·환경에서만 한다. 캐시는 프로세스 내부 CLOSED 실행 계산 재사용이며 프로세스 재시작 또는 정정 후 이전 성과를 무조건 재사용하지 않는다.
- 실제 사용자 데이터가 없는 항목, 확정 시세 부족, 등록 연구의 미래 기간 미성숙은 HOLD. 정상 수익이나 독립 검증 PASS로 대체하지 않는다. 고정 시작 평가 제한: 최대 365일, 120회차, 3,000후보. 일반 기간별 재생은 7/30/90일, 30회차, 1,000후보. 서버 이력은 1,000건/100MB/단일 결과 2MB 제한. 무기한 영속 증분 계좌는 구현 완료로 표시하지 않는다.
- 종료 조건: 실제 Windows I1~I9 및 기존 U1~U8의 해당 항목에서 오류·수치·UI를 확인한다. 추가 작업은 발견된 결함과 필수 미충족 요구사항에 집중한다. 독립 미래 표본 확보·운영 승인은 별도 게이트로 유지한다.
