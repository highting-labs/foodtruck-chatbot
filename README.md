# 푸드트럭하우스 견적 · 상담 챗봇

푸드트럭하우스 홈페이지에서 손님이 행사 견적을 바로 받아 보고, 상담을 신청할 수 있는 사이트입니다.

## 주요 기능

- **간편 견적**: 메뉴 · 인분 · 지역을 고르면 바로 견적 계산
- **대화 상담**: AI 챗봇(Claude)에게 말로 물어보면 메뉴 안내와 견적 계산
- **상담 접수 알림**: 손님이 연락처를 남기면 담당자 Slack 발송(기본), 구글시트 · 행사 보드에 기록
- **메뉴판 연동**: 메뉴 · 단가는 행사 보드(foodtruck-board)의 공개 메뉴판에서 읽어 옴

## 기술 스택

- 화면: HTML · CSS · JavaScript (빌드 없음)
- 서버: Vercel Serverless Functions (Node.js, 외부 패키지 없음)
- AI: Claude API
- DB: Supabase (행사 보드 DB)
- 알림: Solapi (문자 · 카카오 알림톡), Google Sheets

## 폴더 구조

```
index.html        홈페이지 견적 화면 ([간편 견적] · [대화 상담] 탭)
images/           menus(메뉴판) · banners(현수막 예시·배치도) · events(행사 사진) — 옛 루트 주소는 vercel.json 리라이트
api/
  chat.js         대화 상담 (Claude 호출, 견적 계산 · 상담 접수 도구 실행)
  menu.js         간편 견적 화면용 메뉴판
  notify.js       간편 견적 상담 신청 알림
src/
  quote/          quote-calc.js(견적 계산 — 간편 견적 · 챗봇 공통, 브라우저도 읽음) · quote-engine.js(챗봇용 견적 도구)
  inquiry/        inquiry.js(문의 유형 · 상담 상태) · contact.js(연락처 판정)
  menu/           menu-source.js(메뉴판 읽기, 5분 캐시, 실패 시 menu-snapshot.json) · basic-menu.js(기본 메뉴 목록)
  knowledge/      knowledge.js(챗봇 응대 규칙 · 자주 묻는 질문 · 말투)
  notification/   lead-notify.js(상담 접수 알림) · slack-alert.js(장애 알림)
  integrations/   capacity.js(날짜별 차량 여유) · chat-log.js(대화 기록) · sheet-log.js(구글시트 기록)
  utils/          rate-limit.js(호출 횟수 제한) · urgent-event.js(급건 행사 날짜)
test/             Node 내장 테스트 러너로 실행하는 서비스 자동 회귀
docs/             architecture · policies · guides · research
```

## 시작하기

```bash
git clone https://github.com/highting-labs/foodtruck-chatbot.git
cd foodtruck-chatbot
npm i -g vercel        # Vercel CLI가 없을 때
vercel link            # Vercel 프로젝트 foodtruck-quote 선택
vercel env pull .env   # 환경변수 받기 (.env는 커밋하지 않음)
vercel dev             # http://localhost:3000
```

## 자동 회귀 테스트

지원 버전은 **Node.js 22.x, 24.x, 26.x**입니다. Node 내장 `node:test`를 사용하므로 패키지 설치나 운영 환경변수 설정 없이 저장소 루트에서 실행할 수 있습니다.

```sh
node --test --test-reporter=spec "test/**/*.test.js"
node --test --test-reporter=spec test/lead-flow.test.js
```

| 테스트 | 확인 범위 |
|---|---|
| `lead-flow`, `basic-menu`, `menu-off`, `min-block` | 견적 계산, 메뉴판과 사본, 최소 주문, 연락처 검증 및 접수 결과 |
| `inquiry`, `slack-only-notify` | 문의 유형과 상담 상태, 알림 경로와 실패 처리 |
| `banner-ex`, `drink-wish`, `indoor-site`, `travel-buffet-info`, `urgent-event` | 현수막, 음료, 실내 행사, 출장비·뷔페 안내, 급건·날짜 경계 |
| `qa3`, `qa4`, `qa5`, `policy-1202` | 과거 고객 흐름과 정책 변경의 회귀 |

테스트 파일은 가상의 대화·연락처, `.test` 주소와 메뉴판 사본 또는 가상 보드 응답을 사용합니다. HTTP 경로를 검증할 때는 `fetch`를 테스트 응답으로 대체합니다. 새 테스트용 환경변수도 운영 값과 분리하고, 테스트에 운영 키나 실제 고객 자료를 넣지 않습니다.

로컬에서 CI와 같은 네트워크 차단 조건을 재현하려면 Linux 컨테이너 모드의 Docker에서 다음 명령을 실행합니다. 예시는 Node.js 24이며, 이미지 태그를 `22-bookworm-slim` 또는 `26-bookworm-slim`으로 바꿔 다른 지원 버전을 확인할 수 있습니다.

```sh
docker run --rm --network none --user node --mount "type=bind,source=$PWD,target=/repo,readonly" --workdir /repo node:24-bookworm-slim node --test --test-reporter=spec "test/**/*.test.js"
```

GitHub Actions는 `dev` 또는 `main`을 대상으로 하는 PR의 병합 결과에서 세 버전을 각각 검사합니다. 운영 키를 컨테이너에 전달하지 않으며 테스트 실행 중 외부 네트워크를 차단합니다. 실패하면 PR의 **Checks**에서 해당 `Offline regressions (Node.js …)` 작업을 열어 실패한 테스트 이름, 기대값과 실제값, 스택을 확인할 수 있습니다.

## 환경변수

| 이름 | 용도 |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API 키 |
| `CHAT_MODEL` · `CHAT_THINKING` · `CHAT_EFFORT` | 모델 설정 (비워 두면 기본값) |
| `SUPABASE_URL` · `SUPABASE_ANON_KEY` | 행사 보드 DB |
| `CHAT_LOG_KEY` | 대화 기록 · 호출 횟수 저장용 키 |
| `SLACK_WEBHOOK_LEAD` | 담당자 전용 접수 채널(연락처 포함) |
| `SLACK_WEBHOOK_QUOTE` | 더 이상 쓰지 않음(#287 — 장애 알림은 Slack을 쓰지 않음). 운영 값 정리는 새 경로 검증 뒤 별도 승인 |
| `OPS_ALERT` | `sms`면 개발자 장애 문자 켬(중계 서버 `OPS_TO` 준비됐을 때만 보냄). 없으면 장애는 보드 `ops_alerts`에 기록만(#287, `ops/sms-relay/README.md`) |
| `OPS_ALERT_TO` | 중계 없이 직접 보낼 때만 개발자 번호(중계 모드에서는 중계 서버 `OPS_TO`) |
| `LEAD_SMS_ENABLED` | 기본 미설정 또는 `false`: Slack만 발송. `true`일 때만 기존 SOLAPI 경로 사용 |
| `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` · `SOLAPI_SENDER` · `ALERT_TO` | 문자 재활성화 시에만 필요 |
| `KAKAO_PFID` · `KAKAO_TEMPLATE_ID` | 카카오 알림톡 |
| `SHEET_WEBHOOK_URL` | 구글시트 기록 (`docs/guides/google-sheet-lead-setup.md` 참고) |
| `RL_*` · `CHAT_MAX_TURNS` | 호출 제한 기준 변경 (선택) |
| `COMPANY_MOBILE` | 모바일 대표번호(`010-0000-0000` 형식). 있으면 고객 안내가 "모바일 / 1877-6901" 순서, 없거나 형식이 틀리면 1877-6901만 (`src/config/company-contact.js`) |
| `POPUP_MANAGERS` | 기업 팝업·렌탈 담당 매니저(내부 배정용). `이름 직함\|010-0000-0000;이름 직함\|010-0000-0000` (최대 5명). 12-04부터 손님 답에는 보여 주지 않음(#246) |
| `POPUP_BROCHURE_URL` | 팝업 푸드트럭 소개서 링크(https만, 비우면 안내 안 함 — 자료 대기 중) |

키는 Vercel 환경변수에만 둡니다. 화면 코드나 저장소에 넣지 않습니다.

## 배포

`main` 브랜치에 머지되면 Vercel(프로젝트 `foodtruck-quote`)이 자동으로 운영 배포합니다. PR을 열면 미리보기 배포가 만들어집니다.

## 주의사항

- 가격은 AI가 만들지 않습니다. 모든 금액은 `src/quote/quote-calc.js`에서만 계산합니다.
- 가격은 이 저장소에 적지 않습니다. 행사 보드의 견적 메뉴판에서만 고칩니다.

## 관련 문서

- `AGENTS.md`: 에이전트·개발 공통 규칙(작업 전 필독), `CLAUDE.md`: Claude Code 메모
- `docs/architecture/restructure-plan.md`: 파일 역할·의존 관계·구조 개선 단계
- `docs/policies/README.md`: 가격·운영 정책 원본 위치
- `docs/research/chatbot-roadmap-memo.md`, `docs/research/chatbot-content-todo.md`: 진행 메모
- `docs/guides/google-sheet-lead-setup.md`: 구글시트 연결 방법
