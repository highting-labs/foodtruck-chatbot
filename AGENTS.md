# AGENTS.md — 푸드트럭하우스 견적 챗봇

AI 에이전트(Claude Code·Codex·ChatGPT 등)와 사람 모두 이 문서를 먼저 읽는다. Claude 전용 메모는 `CLAUDE.md`.

## 1. 작업 전에 읽을 것
1. 이 문서
2. `docs/architecture/restructure-plan.md` — 파일 역할·의존 관계·구조 개선 단계(지금 몇 단계인지)
3. `docs/policies/README.md` — 가격·운영 정책의 원본 위치(값을 어디서 고치는지), `docs/policies/status.md` — 실무 정책별 상태(확정은 다시 묻지 않고, 확인 대기·자료 대기는 만들지 않음)
4. 맡은 이슈 본문과, 같은 파일을 고치는 **열린 PR** (`gh pr list`) — 충돌 피하기
5. 대화 동작을 바꾸면 `src/knowledge/knowledge.js`의 같은 주제 규칙

## 2. 절대 규칙
- **금액은 AI가 만들지 않는다.** 모든 금액은 `calculate_quote`(= `src/quote/quote-engine.js` → `src/quote/quote-calc.js`)로만.
- **가격을 저장소에 적지 않는다.** 원본은 행사 보드 견적 메뉴판. 계산 기준은 `src/quote/quote-calc.js` `RULES`. 예외: 계산하지 않고 안내만 하는 기업 렌탈 비용은 `src/inquiry/inquiry.js` `WRAP_RENTAL` 한 곳(12-02 결정).
- **확인되지 않은 운영 정책·사진·수치를 만들지 않는다.** PR 본문 "확인되지 않은 운영 정책"에 적고 담당자 확인으로 둔다.
- 키·토큰은 Vercel 환경변수로만. 코드·문서·PR·로그에 값을 쓰지 않는다(변수 이름만).
- 실제 고객 정보·대화 원문을 시험·문서·커밋에 쓰지 않는다.
- 시험·검수에서 실제 운영 알림(Slack·문자·시트)을 보내지 않는다. 시험은 바깥 주소를 모두 가짜로.
- Vercel 주소를 바꾸지 않는다: `/api/chat`·`/api/menu`·`/api/notify`, `/src/quote/quote-calc.js`(브라우저가 직접 읽음 — 옛 주소 `/lib/quote-calc.js`도 `vercel.json` 리라이트로 유지), 이미지 주소 `/images/...`(옛 루트 주소 `/menu-*-chat.jpg` 등은 `vercel.json` 리라이트로 유지 — 지난 대화 기록·캐시된 화면이 씀).

## 3. 브랜치·PR
- 흐름: `종류/짧은-설명` 브랜치 → **dev 대상 PR** → 사용자가 dev 머지 → dev → main PR → 사용자가 main 머지 = 운영 배포.
- 종류: `feat`·`fix`·`refactor`·`chore`·`docs`. 작업 하나에 브랜치 하나, PR 하나에 목적 하나.
- PR 제목: `이모지 종류: 설명` (✨ feat · 🐛 fix · ♻️ refactor · 🔧 chore · 📝 docs).
- PR 본문: 무엇을·왜 / 어떻게 검증했는지와 결과 / 검증 못 한 것 / 확인되지 않은 운영 정책 / 관련 이슈.
- 머지·운영 배포는 사람만. 에이전트는 `gh pr merge`·PR 닫기·force push를 하지 않는다.
- 이미 머지된 PR 브랜치에 이어 push하지 않는다(`gh pr view N --json state`로 확인 → 머지됐으면 새 브랜치·새 PR).
- 리뷰 반영은 같은 브랜치에 새 커밋(amend·force push 없음).

## 4. 역할
| 역할 | 하는 일 |
|---|---|
| 기술 리드(검수·배정) | 이슈 작성·우선순위, PR 검수, 머지 판단 요청 |
| 리뷰어 | 코드 리뷰 코멘트 |
| 디벨로퍼 | 구현, 시험, 여러 변경 조율, PR 작성 |
| 테스터 | 시험장(`foodtruck-chatbot-test`)에서 실제 모델 대화 검수 — 요청받은 시나리오만 |
| 사용자(사람) | 운영 정책 결정, dev·main 머지, 배포 |

## 5. 새 파일 두는 곳
| 만들려는 것 | 위치 |
|---|---|
| Vercel 서버 함수(새 주소) | `api/<이름>.js` |
| 견적 계산·검증 | `src/quote/` |
| 문의 유형·상담 상태·연락처 | `src/inquiry/` |
| 메뉴 데이터 | `src/menu/` |
| 시스템 프롬프트·안내 규칙 | `src/knowledge/` |
| 알림(Slack 등) | `src/notification/` |
| 보드·시트 등 외부 연동 | `src/integrations/` |
| 공통 함수(날짜·호출 제한 등) | `src/utils/` |
| 대화 처리 로직 | `src/chat/` — 단계별 모듈(아래 흐름). `api/chat.js`는 요청 검사·모델 호출 루프·접수 대기열·응답만 두고 각 단계를 부름. 새 보정·판정은 맞는 단계 모듈에 넣는다 |
| 시험 | `test/<주제>.test.js` |
| 운영 점검 SQL·자동화 | `scripts/` |
| 문서 | `docs/{architecture,policies,guides,research,qa}/` |
| 로컬 LLM·RAG 실험 | `ai-research/` (배포 제외) |
| 이미지 | `images/{menus,banners,events,trucks}/` |
- 상담 한 턴의 흐름(`api/chat.js` → `src/chat/`):
  1. `conversation-state.js` `readConversation` — 손님 말·화면 상태 판정, 모델 안내문 재료
  2. `min-order-exit.js` `minOrderExit` — 최소 주문 안내 뒤 진행·포기 말이면 정해진 글로 끝냄
  3. `inquiry-flow.js` `runInquiry` — 케이터링이 아닌 문의면 이 흐름이 답하고 끝냄
  4. 모델 호출 루프(`api/chat.js`) — 도구: `quote-tool.js` `runCalculate`(계산 보정), `submit_lead`는 `api/chat.js`에서 접수 대기열에 모았다가 한 번 전달(`src/notification/lead.js` `handleLead`)
  5. `reply-guards.js` `polishReply` → `card-and-followups.js` `cardAndFollowups` → `reply-finish.js` `finishReply` — 답 조립·보정, 연락처 카드·자동 전달, 접수 표시
  6. `next-state.js` `buildNextState` — 화면에 돌려줄 상담 상태
  - 모델 설정·도구 정의: `model-config.js`·`tool-defs.js`. 보조: `contact-card.js`·`lead-marks.js`·`site-checks.js`·`request-parsers.js`·`text-fixes.js`·`banner-examples.js`
- `lib/` 폴더는 2단계에서 없앴다. 새 파일을 `lib/`에 만들지 않는다.
- `src/` 주소는 `vercel.json`이 막는다(브라우저용 `src/quote/quote-calc.js`만 예외). 브라우저에서 읽어야 하는 새 파일이 생기면 그 예외를 같이 고친다.
- 파일·폴더 이름은 영어 소문자 kebab-case. 문서도 같음.
- 루트에 새 파일(이미지·메모)을 두지 않는다. 이미지는 `images/{menus,banners,events,trucks}/`에 두고 코드·지식에서는 `/images/<영역>/<파일>` 주소로 쓴다(`public/` 폴더는 만들지 않음 — Vercel이 그 폴더를 사이트 루트로 볼 수 있음). 승인된 사진만 넣는다. 이름은 `<주제>-chat.jpg`(대화용) + `<주제>-zoom.jpg`(크게 보기).

## 6. 시험과 완료 기준
- 문법: 바꾼 JS마다 `node --check <파일>`
- 전체 시험: `node --test test/` — 전부 통과해야 PR. 시험은 바깥 서비스를 모두 가짜로 쓴다.
- 버그 수정: 재현 시험을 먼저 쓰고, **수정 전 코드에서 실패**하는 것을 확인.
- 대화 동작 변경: 관련 시험 추가 + 필요하면 테스터 통합 시나리오 1건. 이미 검증된 기능을 반복 수동 검수하지 않는다.
- 견적 규칙 변경: 대표 케이스 3개(최소 미달 / 확정가 / 큰 행사 범위) 재계산.
- 완료 = 시험 통과 + PR 본문 작성(검증·남은 일·확인 대기 정책) + 열린 PR과 충돌 없음.

## 7. 구조 한눈에
```
api/chat.js ── 대화 처리(모델 호출·도구 루프·답 보정·접수)
   ├ src/knowledge/knowledge.js        시스템 프롬프트
   ├ src/quote/quote-engine.js ─ src/quote/quote-calc.js(계산 규칙, 브라우저 공용) · src/menu/menu-source.js(보드 메뉴판)
   ├ src/inquiry/inquiry.js · src/inquiry/contact.js   문의 유형·상담 상태·연락처
   ├ src/notification/  lead-notify.js · slack-alert.js   접수·장애 알림
   ├ src/integrations/   sheet-log.js · chat-log.js · capacity.js   시트·보드
   └ src/utils/          rate-limit.js · urgent-event.js
index.html ── 빠른 견적 + 대화 상담 화면
```
자세한 표는 `docs/architecture/restructure-plan.md` §1.
