# CLAUDE.md — 푸드트럭하우스 대화형 견적 챗봇

**작업 전에 `AGENTS.md`를 읽는다.** 규칙·브랜치·PR·파일 배치·완료 기준은 모두 거기 있다. 이 파일에는 Claude Code에 필요한 것만 적는다.

## 이 저장소
- 빠른 견적 폼(`index.html`)과 대화 상담 챗봇(`api/chat.js` + `src/`)을 Vercel(프로젝트 `foodtruck-quote`)로 운영한다.
- 흐름: 손님 말 → `index.html` 대화창 → `api/chat.js`(키 숨김) → Claude API(지식 + 도구) → `calculate_quote`(`src/quote/quote-engine.js`) / `submit_lead`(접수 알림).
- 구조 개선 진행 중: `docs/architecture/restructure-plan.md`의 현재 단계를 확인하고, 그 단계가 정한 위치에 파일을 둔다.

## 절대 규칙(요약 — 원문은 AGENTS.md §2)
- AI는 금액을 만들지 않는다. 금액은 `calculate_quote`로만.
- 가격은 보드 견적 메뉴판이 원본. 저장소에 적지 않는다(`docs/policies/README.md`). 예외는 기업 렌탈 비용 `WRAP_RENTAL` 한 곳.
- 실무 정책 상태는 `docs/policies/status.md`: 확정은 실무자에게 다시 묻지 않고, 확인 대기·자료 대기는 값·사진을 만들지 않는다.
- 확인되지 않은 운영 정책·사진·수치를 만들지 않는다.
- 키는 Vercel 환경변수로만. 실제 운영 알림을 시험에서 보내지 않는다.
- 메뉴 문구·말투는 브랜드 톤: 신뢰감 있고 담백하게, 과장·소비자 우위 표현 금지.

## 검증 습관
- JS 수정 후 `node --check <파일>`, 그리고 `node --test test/`.
- 실제 모델 대화 확인은 시험장 `foodtruck-chatbot-test`(테스터 세션)에 요청 — 새 세션을 띄우지 않고 떠 있는 세션에 메시지로.
- 엔진 규칙을 바꾸면 대표 케이스 3개(최소 미달 / 확정가 / 큰 행사 범위) 재계산.
