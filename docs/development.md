# 개발 문서

사용자용 안내는 [README](../README.md)에 있습니다. 이 문서는 구조, 로컬 실행, API 호출 예산, 규칙 수정 방법을 다룹니다.

## 동작 방식

```
GitHub Actions (매일 07:41 / 12:41 / 17:41 / 22:41 KST)
  └ python -m collector.main
      ├ 이벤트 목록·상세 → data/events/
      ├ 캐릭터 정보 → data/characters/<이름>/latest.json, history.json (일별 기록)
      ├ 계정 공통 내실 → data/characters/account.json
      ├ 사용 기록 집계 → data/history/
      ├ 성장 가이드 → data/guide.json
      └ web/ + data/app.json → site/ → GitHub Pages 배포
```

- `collector/`: 수집·분석 (Python 3.11+, 표준 라이브러리만)
- `web/`: 화면. 브라우저가 `data/app.json`을 읽어 그립니다(빌드 도구 없는 바닐라 JS).
  - `js/app.js` 진입점, `js/render.js` 캐릭터·이벤트·계정 탭, `js/goals.js` 목표 탭, `js/historytab.js` 기록 탭
  - `js/format.js` 숫자·날짜 포맷, `js/store.js` 브라우저 저장소
  - `js/calc/` 계산 로직(레벨·HEXA·심볼·스타포스·잠재능력·운 비교·시세·추가옵션 환산)
  - `rules/` 게임 수치표 ([출처](rules-sources.md))
- `tests/`: Python 테스트(`test_*.py`)와 화면 로직 테스트(`*.test.mjs`)
- 코드가 푸시되면 워크플로가 `--site-only`로 돌아 API를 쓰지 않고 화면만 다시 배포합니다.

## 로컬 실행

```bash
export NEXON_API_KEY=발급받은키
python -m collector.main              # 수집 + 페이지 생성
python -m collector.main --full       # 하루 1회 캐시를 무시하고 모두 다시 조회
python -m collector.main --site-only  # 저장된 데이터로 페이지만 다시 생성 (API 키 불필요)
python -m collector.main --site-only --notify-test  # 디스코드 테스트 메시지만 보내기 (DISCORD_WEBHOOK_URL 필요)
python -m http.server -d site         # http://localhost:8000 에서 확인 (파일 직접 열기는 안 됨)
```

테스트:

```bash
python -m unittest discover -s tests -p "test_*.py"
node --test tests/*.test.mjs
```

잠재능력 확률표는 내 장비의 (부위, 레벨) 조합만 받아 둡니다. 장비를 바꿨다면 다시 받으세요(요청 사이 1초 대기).

```bash
python -m collector.fetch_potential
```

## API 호출 예산과 조회 주기

넥슨 개발용 API 키는 하루 호출 수 제한(약 1,000건)이 있어, 수집기가 하루 호출 수를 세고 나눠 씁니다.

- `config.toml`의 `[api]`: `daily_budget`(하루 예산), `reserve`(과거 기록 채우기를 멈추고 남겨 둘 몫)
- 오늘 쓴 호출 수는 `data/api_usage.json`(KST 날짜, 호출 수)에 저장하고, 날짜가 바뀌면 0부터 셉니다. 실행이 끝나면 로그에 `API 호출 N회 / 오늘 누적 / 예산`을 남깁니다.
- 그날 첫 실행은 하루 1회 항목까지 약 60회, 이후 정기 실행은 약 17회 호출합니다.
- 캐릭터 정보 조회 주기
  - **매 실행**: `basic`, `stat` (레벨·경험치·전투력 기록용)
  - **하루 1회, 캐릭터별**: 어빌리티, HEXA, 심볼, 장비, 세트 효과, 무릉, 하이퍼스탯, 링크 스킬, 성향, V매트릭스, 기타 스탯
  - **하루 1회, 계정 공통**: 유니온, 유니온 공격대, 아티팩트, 챔피언, 업적 (첫 번째 캐릭터로 한 번만 조회)
  - 하이퍼스탯은 호출 한도에 걸려도 다른 정보가 먼저 수집되도록 목록 마지막에 호출합니다. 장비·어빌리티 프리셋은 기존 응답에서 가져와 추가 호출이 없습니다.
  - 장비 추가옵션도 같은 장비 응답에서 가져와 `latest.json`의 장비마다 `add_option`에 저장합니다. 붙은 옵션만 숫자로 남기고(예: `{"int": 48, "all_stat": 6}`), 붙은 옵션이 없으면 `{}`, 응답에 정보가 없으면 `null`입니다.
- 이벤트 상세는 캐시해서 바뀐 것만 다시 받습니다.
- 사용 기록
  - 최근 3일은 늦게 반영되는 기록이 있어 하루 1회 다시 집계합니다(`data/history/state.json`의 `recent_refreshed`).
  - 과거 날짜는 `남은 예산 - reserve`가 바닥날 때까지 채웁니다(`config.toml`의 `[history]`). 다 채운 뒤에는 최근 3일만 다시 집계합니다.
  - 조회 시작일은 `max(2023-12-27, 오늘의 2년 전 날짜 + 1일)`입니다(`history.start_day`). 2년 제한은 공식 문서가 아니라 실행에서 관찰한 값입니다(2026-12-03 실행에서 2024-12-04는 성공, 2024-12-03은 HTTP 400 `OPENAPI00004`). 시작일까지 채우면 `complete`가 되고, 기간 밖으로 밀려난 저장 기록은 지우지 않습니다.
- 캐릭터 일별 기록의 빠진 날 채우기
  - GitHub 예약 실행이 빠지면 `history.json`에 빈 날이 생깁니다. 오늘 수집이 끝난 뒤 어제부터 과거 30일(`HISTORY_FILL_DAYS`) 중 없는 날만 최신부터 `character/basic`, `character/stat`을 날짜(`date`)로 조회해 채웁니다. 이미 있는 날은 덮어쓰지 않고, 유니온 레벨과 무릉은 조회하지 않아 비어 있습니다.
  - 빠진 하루당 호출은 캐릭터 3명 × 2회 = 6회이고, 실행당 캐릭터별 최대 10일(`HISTORY_FILL_PER_RUN`)이라 최대 3 × 10 × 2 = 60회입니다. 빠진 날이 없으면 호출하지 않습니다.
  - 저장 순서: 오늘 수집분(`latest.json`, `history.json`, 계정, 실측 경험치, 로스터)을 모두 먼저 저장한 뒤 채우고, 채운 캐릭터의 `history.json`만 그 캐릭터의 채우기가 끝나는 대로 다시 씁니다.
  - `남은 예산 - reserve`가 2 미만이면 멈춥니다. 호출 한도를 넘으면 채우기를 멈추되 오늘 수집한 데이터와 그때까지 채운 날은 저장합니다. 그 밖의 오류나 레벨·경험치·전투력이 없는 응답이면 그 날은 저장하지 않고 그 캐릭터의 채우기만 이번 실행에서 멈춥니다. 연결 끊김이나 빈 본문·HTML 응답 같은 해석 오류도 같은 오류로 처리합니다. 같은 날이 계속 실패하면 그보다 과거의 빈 날은 채워지지 않을 수 있습니다.
- `Run workflow`(수동 실행)는 `--full`로 돌아 하루 1회 캐시를 무시하고 모두 다시 조회합니다.
- 호출 한도를 넘으면(`NexonQuotaError`) 불완전한 데이터로 기존 데이터를 덮어쓰지 않습니다.

## 공개 저장소에 저장하지 않는 것

- ocid, account_id
- 원본 사용 기록(아이템 이름, 시각, 기록 ID). `data/history/YYYY-MM.json`에는 날짜별 집계 숫자만 저장합니다(예: 17성 시도 12회 → 성공 2, 파괴 1).
- 업적 이름·설명

## 기록 탭의 비교 방법

- 스타포스는 2025-04-01 이후, 이벤트·찬스타임·슈페리얼을 뺀 기록만 비교합니다.
- 잠재능력은 천장 확정·미라클 타임을 뺍니다.
- 시도마다 확률이 달라도 되도록 기대값·분산을 합친 정규근사로 "상위/하위 N%"를 계산합니다.

## 필요 경험치 실측 (`data/observed_exp.json`)

수집기가 캐릭터의 경험치와 경험치%로 그 레벨의 필요 경험치를 역산해 자동으로 쌓습니다(오차 0.01% 이하).
계정 부캐 중 아직 측정 안 된 레벨도 실행마다 몇 명씩 조회합니다.

## 성장 가이드 규칙 바꾸기

`collector/growth.py`

- `CATEGORIES`: 이벤트 분류 키워드. 새 이벤트 유형이 잘못 분류되면 키워드를 추가하세요.
- `reasons_for()`: 분류별로 캐릭터에게 얼마나 중요한지(점수 0~5)와 이유.
