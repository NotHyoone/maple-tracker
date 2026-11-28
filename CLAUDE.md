# 작업 규칙

## 구현은 Codex, 검증은 Claude Code
- 코드 구현과 수정은 모두 `codex` 서브에이전트(`.claude/agents/codex.md`)에 맡긴다. 파일을 바꾸는 작업은 `--write` 모드로 실행한다.
- Codex는 이 대화 맥락을 모른다. 프롬프트에 대상 파일 경로, 목표, 제약, 테스트 방법을 구체적으로 적는다.
- Claude Code의 역할: 작업 쪼개기, Codex 프롬프트 작성, 결과 검증.
  - `git diff` 검토: 요청 범위를 지켰는지, 버그나 불필요한 변경이 없는지
  - 테스트: `python -m unittest discover -s tests -p "test_*.py"`, `node --test tests/*.test.mjs`
  - 필요하면 `python -m collector.main --site-only`로 페이지 생성 확인 (API 키 불필요)
  - 문제가 있으면 수정 지시를 Codex에 다시 보낸다. Claude Code가 코드를 직접 고치지 않는다.
- Codex 사용 한도에 걸리거나 래퍼 오류가 나면, 직접 구현하지 말고 멈춘 뒤 사용자에게 보고한다.
- 예외: 문서(README 등), 이 규칙 파일, 플랜 파일은 Claude Code가 직접 수정해도 된다.

## 프로젝트 주의사항
- 저장소는 공개일 수 있다. `data/`에 ocid, 원본 사용 기록(아이템 이름·시각·기록 ID)을 저장하지 않는다.
- 넥슨 개발용 API 키는 하루 호출 수 제한(약 1,000건)이 있다. 호출을 늘리는 변경은 호출량을 함께 계산한다.
- 호출 한도 초과(`NexonQuotaError`) 때는 불완전한 데이터로 기존 데이터를 덮어쓰지 않는다.
