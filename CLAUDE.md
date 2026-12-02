# 작업 규칙

## 언어
- 사용자에게 하는 설명·보고·질문은 모두 한국어로 쓴다. 코드, 명령, 파일 경로, 로그 원문은 그대로 둔다.
- 커밋 메시지, PR 제목·본문, 문서도 한국어로 쓴다.

## 구현과 검증
- 코드 구현, 수정, 검증은 모두 Claude Code가 직접 한다.
- 변경 후 `git diff`로 요청 범위를 지켰는지, 버그나 불필요한 변경이 없는지 확인한다.
- 테스트: `python -m unittest discover -s tests -p "test_*.py"`, `node --test tests/*.test.mjs`
- 필요하면 `python -m collector.main --site-only`로 페이지 생성 확인 (API 키 불필요)
  - OneDrive가 `site/` 삭제를 막아 WinError 5로 실패하면 `collector web data config.toml`을 `%TEMP%` 아래 새 폴더로 복사해 실행한다.
  - 실행 후 작업 폴더의 `data/guide.json`이 바뀌었으면 되돌린다.
- 수집 워크플로를 다시 돌릴 때는 Re-run 대신 Run workflow를 쓴다. Re-run은 오래된 커밋으로 돌아 데이터 커밋이 충돌한다.

## 프로젝트 주의사항
- 저장소는 공개일 수 있다. `data/`에 ocid, 원본 사용 기록(아이템 이름·시각·기록 ID)을 저장하지 않는다.
- 넥슨 개발용 API 키는 하루 호출 수 제한(약 1,000건)이 있다. 호출을 늘리는 변경은 호출량을 함께 계산한다.
- 호출 한도 초과(`NexonQuotaError`) 때는 불완전한 데이터로 기존 데이터를 덮어쓰지 않는다.
