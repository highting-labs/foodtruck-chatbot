# 프로젝트 구조 개선 계획

작성: 2026-12-02 · 기준: dev `34a80ac`(main `2a3b369`과 같은 코드) · 열린 PR #138·#139

## 0. 요약
> **진행 상태(2026-12-02)**: 1단계 완료(PR #140). 2단계 `lib/` → `src/` 이동 완료(PR #141). 3단계 이미지 → `images/` 완료(이 문서를 고친 PR). 아래 §1 표의 `lib/` 경로는 이동 전 기록 — 지금 위치는 '2단계 위치' 칸과 `AGENTS.md` §5. 4단계 진행 중: 4-1 보조 함수 분리(PR #143 — `api/chat.js` 2,056 → 1,692줄), 4-2 접수 처리 `handleLead` → `src/notification/lead.js`(1,692 → 1,354줄, PR #144). 4-3 요청 처리 `handler` 단계별 분리 진행 중: 4-3a 대화 상태 판정 → `src/chat/conversation-state.js`(1,354 → 1,220줄, PR #145), 4-3b 최종 답 조립·보정 → `src/chat/reply-guards.js`·`src/chat/reply-finish.js`(1,220 → 896줄, PR #146), 4-3c 문의 유형 흐름·계산 도구·연락처 카드/자동 전달·최소 주문 조기 종료·다음 상태·모델 설정·도구 정의 → `src/chat/`(896 → 321줄, 이 문서를 고친 PR). 4단계 코드 분리 끝 — 흐름은 `AGENTS.md` §5.

- 지금 구조는 `api/`(Vercel 함수 3개) + `lib/`(모듈 14개) + 루트 정적 파일(HTML 2개·이미지 23개)로 단순함. 문제는 **`api/chat.js` 하나에 2,007줄·228KB가 몰린 것**과 **루트에 이미지·메모가 흩어진 것**.
- 한 번에 옮기지 않음. 단계마다 PR 하나, 앞 단계가 dev에 들어간 뒤 다음 단계.
  1. **1단계(이 PR)**: 계획 문서, 문서 정리(`docs/`), `AGENTS.md`·`CLAUDE.md`, 정책 기준 지도. **코드 경로 변경 없음.**
  2. **2단계**: `lib/` → `src/<영역>/` 이동만(코드 내용 그대로, require 경로만). #138·#139 머지 뒤 바로(2026-12-02 결정).
  3. **3단계**: 이미지 → 정적 폴더. **Vercel 출력 폴더 문제(§4 위험 1) 확인 뒤**, 미리보기 배포로 URL 확인.
  4. **4단계**: `api/chat.js` 기능별 분리. 한 번에 한 덩어리씩, 회귀 테스트 통과 유지.
- 기술 스택·라이브러리 변경 없음(빌드 도구·package.json 없이 Node 내장 `node:test` 그대로).

## 1. 현재 구조와 역할

### 1.1 배포·외부 연동
- **Vercel**: 프레임워크 없음. 루트가 정적 사이트, `api/*.js`가 서버 함수.
  - `vercel.json`: `/lib/*` 주소는 `/`로 돌려보냄. **`/lib/quote-calc.js`만 예외** — 빠른 견적(`index.html`)이 브라우저에서 직접 불러옴.
  - `.vercelignore`: `*.md`, `ai-research/` 배포 제외.
- **외부 서비스**(환경변수 이름만 기재)

  | 서비스 | 쓰는 곳 | 환경변수 |
  |---|---|---|
  | Anthropic | `api/chat.js` | `ANTHROPIC_API_KEY`, `CHAT_MODEL` |
  | Supabase(보드 DB: 메뉴판·대화 기록·차량 여유) | `lib/menu-source.js`, `lib/chat-log.js`, `lib/capacity.js`, `lib/rate-limit.js` | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CHAT_LOG_KEY` |
  | Slack | `lib/slack-alert.js`, `lib/lead-notify.js` | `SLACK_WEBHOOK_QUOTE`, `SLACK_WEBHOOK_LEAD` |
  | Google Sheets(Apps Script) | `lib/sheet-log.js` | `SHEET_WEBHOOK_URL` |
  | 솔라피 문자 | `api/notify.js`, `lib/lead-notify.js` | `SOLAPI_*`, `ALERT_TO`, `LEAD_SMS_ENABLED` |

### 1.2 파일 역할과 의존 관계
```
index.html ─(브라우저)→ /lib/quote-calc.js, /api/menu, /api/notify, /api/chat
chatbot.html ─→ /api/chat                                   (구 화면 — 12-02 지움, §5)

api/chat.js ─→ basic-menu, capacity, chat-log, contact, inquiry, knowledge,
               lead-notify, menu-source, quote-calc, quote-engine, rate-limit, sheet-log, slack-alert
api/menu.js ─→ menu-source
api/notify.js ─→ chat-log, rate-limit, sheet-log, slack-alert

quote-engine ─→ capacity, knowledge, menu-source, quote-calc
menu-source ─→ basic-menu, menu-snapshot.json
lead-notify ─→ slack-alert
```

| 파일 | 크기 | 역할 | 2단계 위치 |
|---|---|---|---|
| `api/chat.js` | 228KB | 대화 처리 전체(§3) | 진입점만 남기고 4단계에서 `src/chat/` 등으로 |
| `api/menu.js`, `api/notify.js` | 1KB, 8KB | 메뉴 조회, 빠른 견적 접수 | 그대로(Vercel 경로 유지) |
| `lib/quote-calc.js` | 10KB | 계산 규칙 원본(브라우저·서버 공용) | `src/quote/` + 브라우저 주소 유지(§4 위험 2) |
| `lib/quote-engine.js` | 24KB | `calculate_quote` 도구 | `src/quote/` |
| `lib/capacity.js` | 2KB | 차량 여유 조회(보드) | `src/integrations/` |
| `lib/menu-source.js`, `menu-snapshot.json`, `basic-menu.js` | 13KB, 19KB, 4KB | 메뉴판 원본·사본·기본 메뉴 | `src/menu/` |
| `lib/inquiry.js` | 27KB | 문의 유형·상담 상태 | `src/inquiry/` |
| `lib/contact.js` | 8KB | 연락처 판정 | `src/inquiry/` |
| `lib/knowledge.js` | 65KB | 시스템 프롬프트 | `src/knowledge/` |
| `lib/lead-notify.js`, `slack-alert.js` | 3KB, 3KB | 접수·장애 알림 | `src/notification/` |
| `lib/sheet-log.js`, `chat-log.js` | 1KB, 2KB | 시트·보드 기록 | `src/integrations/` |
| `lib/rate-limit.js` | 4KB | 호출 제한 | `src/utils/` |
| 루트 이미지 23개 | 약 7MB | 메뉴판·현수막·우천 사진 | 3단계 |
| `docs/`, 루트 메모 3개 | — | 연구·운영 문서 | 1단계 |
| `ai-research/` | — | 로컬 LLM·RAG 실험(배포 제외) | 그대로 |
| `scripts/*.sql` | — | 운영 점검 조회(읽기 전용) | 그대로 |
| `test/*.test.js` | 13개 | `node --test test/` | 2단계에서 require 경로만 |

## 2. 목표 구조(최종)
```
api/                  Vercel 진입점(chat.js · menu.js · notify.js) — 주소 그대로
src/
  chat/               대화 처리(4단계에서 api/chat.js를 나눠 옮김)
  quote/              quote-calc.js(브라우저 공용) · quote-engine.js
  inquiry/            inquiry.js · contact.js
  menu/               menu-source.js · menu-snapshot.json · basic-menu.js
  knowledge/          knowledge.js(시스템 프롬프트)
  notification/       lead-notify.js · slack-alert.js
  integrations/       capacity.js(보드) · chat-log.js(보드) · sheet-log.js(시트)
  utils/              rate-limit.js · 공통 함수(4단계)
images/               menus · banners · events · trucks (옛 루트 주소는 vercel.json 리라이트로 유지, public/ 없음)
config/               (필요해질 때만 — 지금 설정은 환경변수와 보드 DB라 만들지 않음)
test/                 그대로(단위·흐름·검수 회귀)
scripts/              운영 점검 SQL
docs/
  architecture/       이 문서, 구조 설명
  policies/           운영 정책·가격 기준이 어디에 있는지(값 자체는 보드 DB·코드가 원본)
  guides/             운영·설정 가이드
  research/           연구 자료(ai-research 문서, 진행 메모)
  qa/                 검수 기록(필요해질 때)
ai-research/          그대로
```
- 이름 규칙: 폴더·파일은 영어 소문자 kebab-case. 시험은 `<주제>.test.js`.
- 빈 폴더는 만들지 않음(`config/`, `docs/qa/`, `images/trucks`·`images/events`는 내용이 생길 때).

## 3. `api/chat.js` 분리 계획(4단계)
지금 구성(dev 기준 줄 번호):

4-1에서 옮긴 결과(완료): `src/chat/contact-card.js`·`lead-marks.js`·`site-checks.js`·`request-parsers.js`·`text-fixes.js`·`banner-examples.js`, `src/notification/quote-spec.js`, `src/knowledge/runtime-notes.js`. 아래 표의 줄 번호는 분리 전(dev `34a80ac`) 기준.

| 줄 | 내용 | 옮길 곳 |
|---|---|---|
| 19–100 | 모델·가격 상수, 도구 정의(`tools`) | `src/chat/tools.js` |
| 102–170 | 연락처 카드 문구, 접수 표시(`LEAD_MARK`…), 변경 판정 | `src/chat/lead-marks.js` |
| 171–252 | 음료 요청 파서(`drinkRequest`), 추가 메뉴(`extrasSaid`) | `src/chat/parsers.js` |
| 253–330 | 접수 값 정리, 날짜·요일 바로잡기(`fixPastDate`, `fixWeekdays`), 금액 표기 | `src/utils/` + `src/chat/reply-guards.js` |
| 282–297 | 현수막 예시 사진 블록 | `src/chat/banner-examples.js` |
| 332–429 | 견적 줄·명세·비교(`quoteLine`, `quoteSpec`, `quoteDiff`) | `src/notification/quote-spec.js` |
| 430–761 | 접수 처리 `handleLead`(알림 문구 조립·발송) | `src/notification/lead.js` |
| 762–794 | 오늘 날짜·연락 시간 문구 | `src/knowledge/runtime-notes.js` |
| 795–2004 | 요청 처리 `handler` — 상태 읽기 → 조건 판정 → 모델 안내문 → 도구 루프(계산 보정·접수) → 답 보정 → 상태·기록 | 단계별 함수로 나눠 `src/chat/` |

- 순서: 의존이 적은 순수 함수(파서·표기·요일)부터 → 알림 조립 → 마지막에 `handler` 내부.
- 각 조각은 "옮기고 require만 바꿈" 커밋과 "정리" 커밋을 나눔. 매 커밋 `node --test test/` 통과.
- 시험이 쓰는 `module.exports.drinkRequest` 등은 새 위치에서 다시 내보내 기존 시험을 바꾸지 않음.
- 4-3(`handler` 안쪽) 방식: 코드 묶음을 내용 그대로 함수로 감싸 새 모듈에 두고, 결과를 같은 이름으로 받음(`const { english, gate, … } = await readConversation({ req, messages, meta })`). `handler`가 다시 바꾸는 이름(`leadSent`)은 `let`으로 받고, 받아서 고친 뒤 돌려주는 값(`reply`)은 인자로 넘기고 결과를 같은 변수에 다시 넣음. 옮긴 코드가 받은 이름에 다시 대입하면 분리 스크립트가 멈춤(값이 `handler`로 안 돌아가는 실수 방지).
- 4-3 검증(조각마다 전부):
  - `node --test test/` 통과
  - 결과 기록 비교: 시험이 돌리는 대화 턴마다 입력·모델에 보낸 요청 전체·알림/시트/상담 기록에 보낸 내용·응답을 기록해, 옮기기 전과 한 글자도 다르지 않을 것
  - 정의 안 된 이름 검사(TypeScript 검사기를 JS에 돌려 이름 없음·선언 전 사용·const 재대입만 봄) 0건 — 시험이 지나가지 않는 줄(약 3%)의 실행 오류 대비
  - 옮긴 본문이 원래 줄과 같은지(앞 공백 제외) 자동 비교

## 4. 위험 요소
1. **정적 폴더 이름 `public/`**: Vercel은 프레임워크가 없을 때 `public/` 폴더가 있으면 그 폴더를 사이트 루트로 씀 → 루트의 `index.html`·`chatbot.html`이 안 열릴 수 있음. 
   - 해결안 A: 이미지만 `images/…`로 옮기고 `vercel.json` 리다이렉트/리라이트로 옛 주소(`/menu-meal-chat.jpg` 등) 유지. 
   - 해결안 B: HTML까지 `public/`으로 옮기고 출력 폴더를 명시. 
   - **결정(2026-12-02): 해결안 A** — 이미지는 `images/` 아래로, 옛 주소는 `vercel.json` 리라이트로 유지. `public/` 폴더는 만들지 않음.
   - **미리보기 배포에서 옛 이미지 주소·`/api/*`·`/lib/quote-calc.js`를 직접 열어 확인**한 뒤 머지.
2. **브라우저가 불러오는 `/lib/quote-calc.js`**: 옮기면 빠른 견적이 깨짐. 옮길 때 `vercel.json`에 옛 주소 리라이트를 넣고 `/src/*` 공개 차단(지금 `/lib/*` 차단과 같은 방식)을 함께 넣어야 함. 캐시된 옛 HTML 대비 옛 주소는 계속 유지.
3. **이미지 주소가 코드 문자열 안에 있음**: `api/chat.js`(현수막 예시·메뉴 사진), `lib/knowledge.js`(사진 마크다운), `index.html`(`-chat.jpg`→`-zoom.jpg` 바꿔 끼우기). 주소를 바꾸지 않는 해결안 A면 코드 수정 없음.
4. **열린 PR 충돌**: #138·#139 모두 `api/chat.js`·`lib/knowledge.js`를 고치고, #139는 `lib/urgent-event.js`를 새로 만듦. 2단계(이동)를 먼저 넣으면 두 PR 모두 경로 충돌 → **#138·#139 머지 뒤 2단계**. 4단계(분리)는 그 기간 새 기능 PR을 받지 않거나 분리 조각을 작게 유지.
5. **`require` 상대 경로**: 2단계에서 `api/*`, `lib` 내부, `test/*` 전부 바뀜. 검사: `node --check` 전 파일 + `node --test test/` + `grep -rn "\.\./lib/\|\./lib/"` 0건.
6. **환경변수·외부 연동**: 경로만 바뀌고 이름·값은 그대로. 미리보기 배포에서 `/api/menu`(Supabase 메뉴판) 응답 확인. Slack·시트·문자는 시험에서 가짜 주소로만 확인(실제 발송 금지).

## 5. 중복·미사용 후보(삭제 전 확인 필요 — 이 PR에서는 지우지 않음)
| 항목 | 내용 | 확인할 것 |
|---|---|---|
| ~~`chatbot.html`~~ | **지움(2026-12-02).** 저장소·보드·홈페이지 코드와 공개 홈페이지 첫 화면에 거는 곳 없음, 7-06 뒤 수정 없음. 세션 번호를 안 보내 상담 기록에 남지 않고 연락처 카드도 못 띄우던 옛 화면 | 옛 주소는 `vercel.json`에서 `/`로 이동(308) |
| ~~`seasonNote()`~~ | **정리함(2026-12-02).** `src/quote/quote-engine.js` 사본을 지우고 `src/menu/menu-source.js` 것을 불러 씀(결과 기록 269건 같음). `index.html` 사본은 브라우저용이라 남김 | 하절기 기간을 바꾸면 `index.html`도 같이 |
| ~~금액 직접 표기~~ | **정리함(2026-12-02).** 최소 주문(6곳)·할인 기준 → `RULES`, 출력물 1장 가격(4곳) → 보드 메뉴판(`knowledgeText()`), 영어 최소 주문 안내 → `RULES`. 결과 기록 269건 같음 | 답 모양 예시 숫자는 예시로 남김 |
| `banner-guide.jpg.png` | 3.4MB, 확장자 이중 | `index.html`이 씀 — 이름 정리는 3단계에서 주소 유지와 함께 |
| 루트 메모 3개 | `리드저장_구글시트_설정.md` 등 | 1단계에서 `docs/`로 옮김 |
| `CLAUDE.md` | 초기 MVP 체크리스트 그대로 | 1단계에서 최신화 |

## 6. 단계별 완료 기준
| 단계 | 완료 기준 |
|---|---|
| 1 | 문서만 이동·추가, 깨진 문서 링크 0, `node --test test/` 통과 |
| 2 | `lib/` 없음(또는 브라우저용 주소만), 옛 상대 경로 grep 0건, 전 파일 `node --check`, 시험 전체 통과, 미리보기 배포에서 `/`·`/api/menu`·`/lib/quote-calc.js` 정상 |
| 3 | 옛 이미지 주소 23개 미리보기에서 200, 챗봇 답의 사진 표시 정상 |
| 4 | `api/chat.js` 300줄 이하, 시험 전체 통과, 테스터 통합 시나리오 1건(이미 검증된 기능 반복 수동 테스트는 하지 않음) |
