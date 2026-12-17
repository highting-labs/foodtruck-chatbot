# 견적 시스템 통합 개편 — M0 데이터 계약·설계 보완 (챗봇 주도분)

- 작성: 12-17. GPT 독립 검수(rhymix #162 코멘트, R1~R13)에 따른 보완
- 사용자 결정(12-17)
  - 전체 설계 방향은 승인함
  - M0가 끝날 때까지 전체 구현 착수는 보류함
  - 기존 UI 방향과 12-17 확정 요구사항은 유지함
- **문서 우선순위:** 이 문서(M0 계약) > `home-quote-integration-plan.md`(계획) > `home-quote-integration-requirements.md`(요구사항 원문 + 최신 결정 표시) > `home-quote-integration.md`(v0.2, 기록용)
- 담당
  - 이 문서: 챗봇 주도분(R1, R3, R4 공동, R8, R9, R12, R13)
  - 보드 주도분(R2, R5, R10, R12 보드 부분): 보드 세션 문서
  - 홈페이지 주도분(R6, R7, R9 화면, R11): 홈페이지 세션 문서
  - 7장에 묶고, M0가 끝날 때 하나의 통합 계약으로 확정함
- **통합 검수 기준(12-17 고정):** 챗봇 이 문서, 보드 PR #278 `0f2b11f`(GPT 요청본 `0626453`은 [시험] 이관 2줄만 추가), 홈페이지 PR #163 `69d83f0`(→ `9d70b42`는 06 M19 한 줄). Codex 통합 검수 결과 반영은 **10장**이며, 10장이 앞 장과 다르면 10장이 기준임
- 보드 M0 계약: `foodtruck-board` draft PR #278 `docs/chat-case-contract.md` v1.0 이후 판. 표·RPC 이름은 그 문서를 따름. 이 문서와 다르면 아래 "보드 계약과 맞춤" 항목대로 맞춘 것이 기준임
- **금지 유지:** 운영 코드 변경, main 병합, 운영 DB 변경, 실제 문자 발송, 공개 배포

## 목차
1. 고객 세션·재접속 자격 계약 (R1)
2. 홈페이지 → 챗봇 API 요청·응답 계약 (R1·R3·R8·R9)
3. 메뉴·옵션 입력 대응표 (R8·R9)
4. 견적 변경·접수·문자 처리 흐름 (R3·R4)
5. 실패 복구·멱등 처리 설계 (R4)
6. 데이터 이관·운영 호환 (R12)
7. 보드·홈페이지 세션과 협의할 항목
8. 마일스톤·회귀 시험 계획(M0 보강)
9. GPT 검수 R1~R13 대응표

---

## 1. 고객 세션·재접속 자격 계약 (R1)

### 1-1. 식별자와 자격을 나눔
| 값 | 용도 | 비밀 여부 | 노출 위치 |
|---|---|---|---|
| `case_id` (상담 ID) = 최초 접수 세션의 `session_id` | 상담 하나를 가리키는 이름. 보드 `chat_cases` 키. 상담에 연결된 다른 세션은 `chat_case_sessions` | **비밀 아님** | 직원 문자 링크, 매니저 화면, 로그 |
| `resume_token` (고객 재개 자격) | 고객이 자기 상담을 조회·변경할 권한 | **비밀** | 손님 브라우저 localStorage와 요청 헤더에만 있음 |
| `client_key` + `body_fp` | 같은 제출을 다시 보낸 것인지 판별(보드 이름) | 비밀 아님 | 요청 본문 |

- **`session_id`만으로는 조회·변경이 안 됨.** 상담을 조회·변경하는 API는 모두 `session_id`와 `resume_token`이 같이 맞아야 함
- CORS는 인증이 아님
  - 허용 출처(HTTPS만): `https://foodtruckhouse.com`(정규 주소)와 견적 앱 자체(`https://foodtruck-quote.vercel.app`). `http`·`www` 출처는 허용하지 않음(1-5)
  - 브라우저 밖 호출은 CORS와 무관하게 위 자격으로만 막음
- 자격이 틀리거나 만료되면 같은 응답(`403 resume_invalid`)을 돌려줌. 상담이 있는지 없는지 알려 주지 않음

### 1-2. 발급·저장·검증
- **발급은 접수와 분리함(GPT 선행 검수 P1-1 반영, 12-17)**
  - 손님이 처음 입력을 시작할 때(간편견적 첫 단계 진입, 대화창 첫 메시지 전송 전) 브라우저가 `POST /api/consult/start`를 부름
    - 서버가 `sid`와 `resume_token`을 만들어 한 번 돌려줌. 보드에는 `sha256(token)`과 `sid`를 **draft 상태**(상담 행 없음, 24시간 만료)로 둠
    - 브라우저는 이 값을 localStorage에 **먼저 저장한 뒤에만** 접수를 보냄
    - 이 응답이 사라지면 브라우저는 start를 다시 부름 → 다른 sid를 받음. 아직 상담이 없으므로 중복 상담이 생기지 않음
  - 첫 접수를 포함한 **모든 접수 요청은 sid+token이 필수**. sid 없는 접수는 400
  - 첫 접수(`chat_case_submit`)는 한 거래에서: 자격 확인(draft 허용) → 상담 행 생성(`on conflict do nothing`) + 잠금 → 멱등 기록 → revision → 자격을 active(30일)로 전환
  - `sid`는 늘 서버가 만듦. 브라우저가 만든 sid로는 상담을 만들 수 없음(옛 직접 챗봇의 브라우저 UUID는 대화 기록에만 쓰고, 접수 때는 start로 받은 sid를 씀)
  - start 호출 한도: IP 해시 기준 분 5·일 50. draft 자격은 24시간 안에 접수가 없으면 보드가 지움
  - `resume_token`은 32바이트 난수(base64url)
- 저장
  - 서버(보드)에는 `sha256(token)`만 둠. 표는 보드 `chat_case_resume`(token_hash, case_id, bound_session, state draft|active, issued_at, expires_at, revoked_at, last_used_at), RPC는 `chat_resume_issue` / `chat_resume_check` / `chat_resume_revoke`(챗봇 서버 키만)
  - 손님 브라우저 localStorage에는 `{sid, token, at}`
- 전달
  - 요청 헤더 `X-Consult-Token`으로만 보냄
  - 주소(URL)에 넣지 않음. 서버 로그·오류 기록에 남기지 않음
- 검증
  - `token_hash`가 같고 `revoked_at`이 없고 `expires_at`이 지나지 않았으면 통과
  - 통과할 때마다 `last_used_at`을 갱신하고, **active 자격만** `expires_at`을 30일 뒤로 늘림(draft는 발급 24시간 고정, 늘리지 않음 — 10장 C-2)
- 폐기
  - "새로 시작"을 누르면 `POST /api/consult/revoke`로 폐기하고 브라우저 값을 지움
  - 직원이 상담을 이관·삭제할 때도 폐기함
- 회전: 첫 버전에서는 하지 않음. 필요하면 M5 뒤에 검토
- **첫 접수 응답이 사라졌을 때**
  - 자격은 접수 전에 이미 브라우저에 있으므로 **토큰 재발급이 필요 없음**(10분 재발급 규칙은 없앰)
  - 브라우저는 제출 전에 `pending:{client_key, body, sentAt}`를 저장해 두고, 결과를 모르면 같은 sid·token·`client_key`·본문으로 다시 보냄 → 서버는 저장된 첫 결과를 그대로 돌려줌(상담·문자 중복 없음)
  - 같은 첫 요청이 동시에 두 번 와도 sid가 같으므로 상담 행 하나, `(case_id, client_key)` 멱등으로 접수 하나
  - `client_key`만 아는 제3자는 token이 없으므로 403. `client_key`는 자격이 아니며, 이것만으로 토큰 발급·snapshot 반환을 하지 않음
  - `pending`이 10분을 넘으면 자동으로 다시 보내지 않고 손님에게 "접수 결과 확인"을 보여 줌(홈페이지 02 §4-1). 손님이 확인하면 같은 키로 다시 보냄. 새 접수로 바꾸는 일은 손님이 명시적으로 고를 때만
  - 필드 이름: start 응답 `{sid, token}`, 요청 헤더 `X-Consult-Token`, 본문 `sid`·`client_key`·`expected_rev`

### 1-3. 상담 유형(kind)과 유입 경로(via)
- `kind`는 최초 접수 때 정하고 바꾸지 않음
  - `quick`(간편견적으로 시작) / `chat`(대화로 시작)
  - 이미 있는 상담 번호 규칙(`quick-<uuid>` / UUID)과 같음
- `via`는 revision마다 기록함
  - 상담 행에는 최초 `via`를 따로 둠
- 간편견적에서 대화로 넘어가면(보드 계약과 맞춤)
  - 대화는 자기 `session_id`(UUID)를 쓰고, 챗봇이 `resume_token`을 확인한 뒤에만 그 세션을 같은 상담에 연결함(`chat_case_sessions`, `link_reason=quick_to_chat`)
  - 상담 ID(`case_id`)·`kind`(`quick`)는 그대로. 이후 revision의 `via`는 `home_chat`
  - 목록 필터(kind 기준)에서는 간편견적으로 보임
- `via` 어휘는 보드 계약대로 `home_quick` / `home_chat` / `chatbot_direct` / `unknown`. 직접 챗봇의 간편견적·대화 구분은 `kind`로 함(처음 제안한 `chatbot_direct_quick/_chat` 분리는 철회)

### 1-4. 상황별 처리 기준
| 상황 | 처리 |
|---|---|
| (공통) | 첫 제출의 `expected_rev`는 0. sid·token은 접수 전에 start로 받아 둠(1-2) |
| 새로고침, 창 닫고 다시 열기, 브라우저 다시 시작 | localStorage의 `sid`·`token`으로 `GET /api/consult/current`를 불러 서버 최신 rev 기준으로 화면을 복원함 |
| 홈페이지 다른 메뉴를 보고 돌아오기 | 같은 출처 localStorage라 위와 같음 |
| 간편견적 ↔ 대화상담 이동 | 같은 sid·token. 대화창에는 간편견적 최신 snapshot을 문맥으로 보여 줌 |
| 여러 탭 | `storage` 이벤트로 다른 탭이 바꾼 값을 반영함. 제출할 때는 간편견적·대화 모두 `expected_rev`를 붙이고, 서버가 최종 판정함(어긋나면 409. 대화는 4-2) |
| 응답을 받기 전에 창을 닫음 | 브라우저에 `pending:{client_key, body}`를 남김. 다시 열면 같은 `client_key`로 재전송하고, 서버는 저장된 결과를 그대로 돌려줌(중복 접수 없음). 같은 키에 다른 본문이면 `idempotency_conflict` |
| 브라우저 보관 30일이 지남 | 마지막 저장 뒤 30일이 지나면 열 때 지움(대화·입력·자격). 서버 자격도 마지막 사용 뒤 30일이면 만료 → 새 상담 |
| 다른 기기·다른 브라우저 | 자격이 없으므로 새 상담 |
| 같은 전화번호의 다른 상담 | **자동으로 합치지 않음.** 매니저 상세에 "같은 번호의 다른 상담 n건" 표시만 함(번호 원문은 비교에만 쓰고 목록·통계에 노출하지 않음) |
| 자격 위조·추측 | 403(존재 여부 숨김). 같은 IP·sid에서 실패가 반복되면 호출 제한을 적용함 |
| "새로 시작" | 서버 자격 폐기 + 브라우저 값 삭제. 이전 상담은 보드에 그대로 남음 |

### 1-5. HTTPS 경계 (GPT 선행 검수 P1-3 반영, 12-17)
- 자격·연락처·`pending` 본문을 다루는 고객 경로는 **HTTPS 정규 주소에서만** 동작함
  - 정규 주소: `https://foodtruckhouse.com`. `http://` 또는 `www.`로 들어오면 홈페이지가 **입력 화면을 그리기 전에** 301로 정규 주소로 보냄(경로·쿼리 유지). 그 전에는 start를 부르지 않고 localStorage에 자격·입력을 쓰지 않음
  - localStorage는 출처별이라 http·www에 남은 값은 쓰지 않음(옮기지 않음)
  - HSTS 기간·시작 시점은 홈페이지 결정 H-D15를 따름(단계적으로 늘림)
  - 다만 **개인정보를 다루는 화면(간편견적·대화·연락처·이어서 하기·매니저 화면)은 처음부터 HTTPS 강제**(12-17 사용자 결정): http 요청은 서버에서 301, 화면 스크립트도 `location.protocol !== 'https:'`이면 입력 전에 이동, 챗봇 API는 http·www 출처를 403
  - `www`를 정규 주소로 바꾸는 결정(결정 14)이 나면 허용 출처를 그 하나로 바꾸고 다른 쪽은 301로 보냄. 두 주소를 동시에 정규로 두지 않음
- 챗봇 API는 HTTPS 정규 출처의 요청만 받음(CORS + 서버의 `Origin` 검사. `Origin`이 있는데 목록 밖이면 403 `origin_denied`). 견적 앱 자체는 Vercel이 HTTPS만 제공
- 응답 헤더: 자격·snapshot을 담는 응답은 `Cache-Control: no-store`
- 연락처 원문 노출 최소화(홈페이지 재검토 12-17)
  - `current`는 연락처를 가려서만 돌려줌(공용 기기·같은 출처 스크립트 대비). 원문은 손님이 다시 입력할 때만 다룸
  - 연락처 유지와 변경을 명시적으로 구분함(12-17 사용자 승인)
    - 요청 `contact_mode`: `keep`(기본, `contact` 칸 무시하고 직전 revision 값 유지, 변경 아님) / `replace`(손님이 [연락처 바꾸기]를 눌러 새로 입력한 값, 필수 칸 검사 후 비교)
    - 첫 접수는 `replace`만 허용. `keep`인데 `contact` 값이 오면 400(모호한 요청 거절)
  - 공용 PC 대비: [새로 시작](서버 자격 폐기+브라우저 값 삭제)과 [저장된 상담 지우기](이 기기에서 자격·입력·대화 삭제, 서버 기록은 보존)를 늘 보이는 곳에 둠

- 지금 대화의 7일 봉인(`state-trust`)은 새 계약에서 쓰지 않음
  - 서버가 보드의 최신 rev로 판정하므로 7일·30일이 어긋나던 문제가 사라짐
  - 직접 접속 챗봇도 C6 전환 때 함께 바꿈(6장)

## 2. 홈페이지 → 챗봇 API 요청·응답 계약 (R1·R3·R8·R9)

### 2-1. 공통
- 출처: CORS 허용 목록(1-1)
- 본문: JSON, 64KB 이하
- 응답: `{ok, code, ...}`
- 오류 코드
  | HTTP | code | 화면 처리 |
  |---|---|---|
  | 400 | `invalid` + `fields:[{field, reason}]` | 해당 칸 안내, 입력 유지 |
  | 403 | `resume_invalid` | "이전 상담을 이어갈 수 없어요 — 새로 시작" |
  | 409 | `stale_rev` + `latest:{rev, snapshot}` | 다른 탭·기기에서 바뀐 내용을 보여 주고 다시 확인을 받음(자동으로 덮지 않음) |
| 409 | `idempotency_conflict` | 같은 `client_key`에 다른 본문 — 화면이 새 `client_key`로 다시 제출 |
  | 400 | `consent_required` / `consent_version_invalid` | 동의 칸 표시. 버전은 서버의 허용 목록과 같아야 함 |
  | 403 | `origin_denied` | HTTPS 정규 주소로 이동 안내(1-5) |
  | 429 | `rate_limited` + `retry_after` | 대기 안내, 입력 유지 |
  | 503 | `store_unavailable` | "접수가 완료되지 않았어요" + 같은 `client_key`로 다시 시도 |
- 호출 한도: 기존 IP 해시 기준(분 10·일 150)을 유지하고, sid별 제출 한도(분 5)를 추가함

### 2-2. 엔드포인트
| 메서드·경로 | 자격 | 입력 | 출력 | 쓰기·문자 |
|---|---|---|---|---|
| `POST /api/consult/start` | 없음(HTTPS 정규 출처, 호출 한도) | — | `{sid, token}` | draft 자격 1행(상담 행 없음) |
| `GET /api/menus` | 없음 | — | `menus:[{id, name, cat, unit, group?, pick_count?}]`(같은 메뉴의 EA 변형은 `group`으로 묶어 보여 줌 — 보드에 묶음 칸이 없어 챗봇이 이름에서 "(Nea)"를 뺀 값으로 만들고 표시용으로만 씀. 가격·검증은 늘 개별 id. 세트는 `pick_count`(M1 확정, 15종+는 null)), `version` | 없음. 가격·최소 수량 숫자 없음 |
| `POST /api/quote-preview` | 없음 | `input`(2-3). 연락처·동의 칸은 받지 않음(오면 버림) | `lines:[{id, name, status, qty, unit, message}]`, `status: ok/review/consult`, `menu_version`. **금액은 돌려주지 않음** | 없음 |
| `POST /api/quick-submit` | 늘 sid+token(start로 받음) | `{sid, client_key, expected_rev, via, input, consent?}` | `{status: created/changed/proceeded/noop, sid, rev, snapshot, lines, notice_state}` | 상담·revision·알림 의도 기록 |
| `GET /api/consult/current` | sid+token | — | `{sid, kind, rev, snapshot, status_for_customer}`. **연락처는 가려서**(이름 첫 글자+`*`, 전화 뒤 4자리, 이메일 첫 글자+도메인) | 없음 |
| `POST /api/consult/revoke` | sid+token | — | `{ok}` | 자격 폐기 |
| `POST /api/chat` (기존) | 접수가 생길 수 있는 턴은 sid+token | 기존 본문 + `sid` + `expected_rev`(브라우저가 아는 rev, 첫 접수 전 0) | 기존 + 접수가 생기면 `rev`, stale이면 `stale_rev` 표시 | 대화 접수 때 같은 `chat_case_submit`(4-2) |

- `status_for_customer`: 고객에게는 "접수됨 / 확인 중" 정도만 보여 줌. 직원 처리 상태와 메모는 고객에게 주지 않음
- 금액
  - **연락처 전 금액 비공개 정책 유지(GPT 선행 검수 추가 지적)**: 홈페이지 경로에서는 접수 전 금액을 보여 주지 않음. 이를 화면 숨김이 아니라 **서버 응답 범위로** 지킴 — `quote-preview`는 금액을 돌려주지 않고, 금액은 접수(`quick-submit`) 응답 snapshot에만 있음
    - **기존 정책의 실제 동작**(직접 챗봇 대화, `src/chat/quote-tool.js` 연락처 관문): 연락처 전에는 서버가 모델에게 금액을 넘기지 않음(`contact_first`), 손님이 연락처 카드를 건너뛰면 만 원 단위 대략 금액만(`range_only`), 연락처를 받은 뒤에는 전체 금액. 최소 미달은 모자란 금액만(사용자 결정 11-26)
    - 새 계약은 이 관문을 **홈페이지 대화 탭에도 그대로** 적용함(서버가 모델 입력·답 글에서 금액을 뺌). `meta.card` `quote`·`compare`도 관문을 따름: 연락처 전에는 금액 칸 없이(`price`·`amount`·`subtotal`·`total` 생략, `gated:"ask"`), 건너뛴 경우 `approx`만
    - **H-D21 사용자 확정(12-17): 기존 챗봇 정책 유지.** 홈페이지 간편견적과 대화상담 모두 같은 관문을 적용하고, 서버 응답(`quote-preview`·`/api/chat` 답 글·`meta.card`)에서 제한함. 화면 숨김만으로 처리하지 않음
  - 응답의 금액은 늘 서버 계산값임. 홈페이지가 보낸 금액 칸은 받지 않음(`claimedSubtotal`도 새 API에서는 없앰)
  - 미리보기와 제출 사이에 가격이 바뀌면 제출 응답의 `price_changed:true`와 새 금액을 보여 줌

### 2-3. `input` (간편견적·메뉴 담기 공통 입력)
```json
{
  "items": [ { "id": 208, "name": "표시 이름(참고)", "qty": 300 },
             { "id": 12, "name": "세트 이름(참고)", "qty": 200, "choices": ["음료 정규명"] } ],
  "event": { "date": "2027-03-05 | undecided", "start": "11:00", "end": "14:00",
             "region": "출장비 지역 키", "loc": "확정|미정|허가필요", "address": "정확한 장소" },
  "power": { "elec": "yes|no|unknown", "gas": "yes|no|unknown" },
  "options": { "bannerLeft": false, "bannerRight": false, "xbanner": 0, "stickerBundles": 0, "sector": 0, "monitor": 0 },
  "contact": { "name": "상호·담당자", "phone": "010-0000-0000" },
  "request": { "inquiry": "요청사항", "offMenu": "메뉴판 밖 요청", "note": "더 전할 말" },
  "people": "손님이 고른 인원 칩 원문(계산에 안 씀)",
  "from": "basket|case|coffee|snack|set|direct"
}
```
- 시간은 분 단위(`HH:MM`)로 받음. 지금 간편견적은 시 단위라, 계산은 기존 규칙(시 단위)으로 하고 기록·비교는 분 단위로 함
- **행사 날짜·가스 사용 여부는 간편견적 입력 항목에 넣고, "미정"을 고를 수 있게 함(12-17 사용자 결정)**
  - 날짜: `YYYY-MM-DD` 또는 `undecided`. 칸이 빠지면 400(미정은 손님이 고른 값으로만 받음). 지난 날짜는 400. 미정이면 담당자 문자·상세에 "미정"
  - 가스: `yes` / `no` / `unknown`(화면 문구 "미정"). 계산에는 쓰지 않고 담당자 확인용
  - 지금 간편견적은 본 제출에 날짜가 없고 접수 뒤 "추가 정보(extra)"에서만 받음 → 새 계약에서 본 입력으로 옮김
  - 미정 → 날짜 확정으로 바뀌면 유효 변경(fp에 포함)

### 2-3-1. 홈페이지 M0(02 §7) 질문에 대한 답 (12-17)
| # | 질문 | 계약 |
|---|---|---|
| 1 | 더 전할 말 | `request.note`(1000자) 추가, 의미 지문에 포함 |
| 2 | 개인정보 동의 | `consent{version, at}`를 revision에 저장, 지문에는 넣지 않음. 홈페이지 새 화면은 필수 체크. **직접 접속 챗봇 화면에도 같은 필수 동의를 두는 것을 권장**(지금 간편견적에는 동의 칸이 없음 → 사용자 결정 C-D1, 12-17 결정: 적용 — §2-3-3) |
| 3 | `/api/menus` 내용 | `unit`(보드 `spec`), `group`(표시용 EA 묶음), `pick_count`(M1 보드 칸 전까지는 챗봇 기존 규칙: 실속 2·간편 4·베이직 7·클래식 15종+는 null). 가격·최소 수량 숫자 없음. 최소 수량은 미리보기 `below_min` 문구로만 |
| 4 | 출장 지역 목록 | `/api/menus` 응답에 `regions:[{key, label}]` 추가. 보드 `quote_menus`의 출장비 행 이름에서 만듦(금액 없음). `index.html`의 하드코딩 10개도 C6에서 이것으로 바꿈 |
| 5 | 스냅샷 옵션·요금 줄 | snapshot `lines`의 모든 줄(메뉴·출장비·기타비용·현수막 서비스 포함)에 `qid`와 `quote_menus` 정규명을 넣음. 지금 `menu-source` `build()`는 출장비·기타비용 행의 id를 버리므로 C3에서 보존함. 보드에 행이 없는 계산 줄이 남으면 `qid:null` + `type`(`service` 등)으로 표시하고 보드 import `_unknown` 0 기준은 보드와 맞춤 |
| 6 | 부가세 반올림 | snapshot `vat = Math.round(subtotal × 0.1)`(원 단위 반올림), `total = subtotal + vat`. 지금 `quote-calc.js`는 반올림 없이 곱하기만 함(메뉴 단가가 10원 단위라 실제 차이는 거의 없음) → C2에서 snapshot 쪽만 반올림 값을 씀. 엑셀 H29도 `ROUND(H28*0.1,0)` 권장 |
| 7 | 진행 재요청 status | `proceeded`. 나머지는 `created` / `changed` / `noop`(같은 내용·진행 재요청 무효) |

### 2-3-2. 보드 v1.0(690c9be) 출력 칸에 맞춰 챗봇이 보내는 것
- revision마다 `info`(보드 §5-1a)
  - contact: 이름·전화·이메일
  - event: 날짜·`date_tbd`(미정)·시작·종료·지역·`region_label`(접수 당시 `/api/menus` regions의 label)·주소. 전기·가스는 `power`(보드 §5-1a). 실내외는 구조화 값·지문에 넣지 않음(요청사항 글로만)
  - request: 요청사항(+ 전할 말)
  - 엑셀 오른쪽 칸과 상세 화면에 씀
- 대화 카드: `chat_logs.meta.card = {type, v, data}`(보드 §4-2a)
  - type: `photo` / `quote` / `compare` / `menu` / `banner`, `v`는 1부터
  - 옛 줄에는 카드 구조가 없어서 "원본 없음"으로 표시함. **과거 기록의 카드를 답 글에서 추정해 복원하지 않음**(12-17 사용자 지시)
  - `data` 구성 v1(지금은 카드가 답 글·이미지 표기로만 나가고 구조 기록이 없음 → M2에서 **도구 결과(계산값·사진 목록)로 만들고, 답 글을 파싱하지 않음**)
    | type | data |
    |---|---|
    | `photo` | `{images:[{src, alt}]}` — src는 견적 앱의 공개 이미지 경로 |
    | `menu` | `{board, src}` — 메뉴판 이미지 종류(커피세트·커피15종·간식·식사·겨울간식)와 경로 |
    | `quote` | `{lines:[{qid, name, qty, unit, price, amount}], subtotal, vat, total, verify, preview:true}` — snapshot `lines`와 같은 형식. `preview:true`면 접수 견적이 아님 |
    | `compare` | `{options:[{label, lines, subtotal}]}` — 비교 견적. 접수 snapshot을 바꾸지 않음 |
    | `banner` | `{examples:[{src}], picked?:{left, right}}` |
  - 화면은 `v`를 보고 그림. 모르는 `type`·`v`는 "표시할 수 없는 카드"로 둠(원문 글은 그대로 보임)
- 옵션·요금 줄 qid(보드 §5-1 표)
  - 출장비 198~207, 시간추가 180, 발전기 179, 스티커 182, 모니터 183, 섹터 184, 부스 185
  - 현수막 87(`choices` 좌/우). 86·85는 쓰지 않음
  - **X배너 → 181(출력물 추가)** — 12-17 사용자 승인, 운영 메뉴표 조회로 확인함
    - 181행: 기타비용 "출력물 추가", 단위 `장`, 20,000원, 비고 "차량부착용 현수막, X배너 등"
    - 계산: `menu-source.js` FEE_KEYS `print`(/출력물/)가 이 행 단가를 씀. 11:59 시험 접수의 "X배너 1개: 20,000원"과 같음
    - 유료 추가 현수막(좌·우를 서비스가 아닌 유료로 받는 경우)도 같은 181. 무상 현수막은 87(서비스, 0원)
    - 표시 단위: 메뉴표는 `장`, 지금 화면·문자는 X배너를 `개`로 씀 → snapshot에는 메뉴표 단위(`장`)를 두고 화면 문구만 "개"로 바꿔 보여 줌
  - qid 번호는 C3에서 이름 규칙이 아니라 보드 응답의 id로 채움. 위 번호는 대조 시험용

### 2-3-3. 개인정보 동의 (12-17 사용자 결정 C-D1: 직접 접속 챗봇도 홈페이지와 같은 정책)
- 첫 화면에서 상담을 막지 않음. 개인정보 없이 하는 일반 문의와 예상 견적은 동의 없이 이용 가능
- 첫 화면·대화창 아래에 "개인정보 수집·이용과 상담 기록 보관 안내"를 상시 표시(문구는 실제 개인정보 처리방침·보존 정책과 같게)
- **필수 동의를 받는 시점**: 연락처를 받을 때(대화의 연락처 카드, 간편견적 연락처 단계)와 정식 접수 직전
  - 동의 전에는 `chat_case_submit`을 부르지 않음(접수·문자 없음)
- **자유 입력창에 개인정보를 먼저 쓴 경우**(전화번호·이메일 형식 감지)
  - 동의 전이면 그 값을 접수에 쓰지 않음
  - **가림 범위(GPT 선행 검수 P1-3)**: 서버가 요청을 받자마자(다른 처리 전) 손님 글의 전화·이메일 형식을 `[연락처 가림]`으로 바꾸고, 이후 모든 경로는 가린 글만 씀
    - 대화 원문 저장(`chat_logs`), **AI 모델로 보내는 대화**, 서버 로그·오류 보고(운영 알림 포함), 재시도·회수 payload, 손님에게 돌려주는 응답(봇이 따라 말하지 않음)
    - 브라우저도 동의 전에는 그 글을 `pending`에 남기지 않고, 화면에서 바로 가림 표시
  - 봇은 동의 안내와 연락처 카드를 띄움. 동의한 뒤 카드에서 받은 값만 접수에 씀
  - 동의 기록: `at`은 **서버가 받은 시각**으로 기록(브라우저 시각은 참고로만). `version`은 서버의 허용 목록과 비교해 다르면 400 `consent_version_invalid`
- 기록: 서버에 동의 시각·동의 문구 버전·상담 ID를 남김(`consent{version, at}` → 보드 revision. 대화는 `chat_case_submit` 때 함께)
- 같은 상담에서 유효한 동의가 있으면(같은 문구 버전) 다시 묻지 않음. 문구 버전이 바뀌면 다음 접수 때 한 번 다시 받음
- 선택 마케팅 동의는 필수 상담 동의와 분리(지금은 받지 않음. 받게 되면 별도 체크·별도 기록)
- 동의 문구 버전 값: `consent.version = "privacy-2025-12-04/consent-v1"`(방침 개정일/동의 문구 판). 홈페이지와 챗봇이 같은 값을 씀. 방침을 고치면 날짜 부분만 바꿈
- 방침 대조 결과(12-17, 홈페이지 세션이 공개 방침 페이지 확인, 시행일 2025-12-04·개정 이력 없음) — **지금 방침과 새 접수 방식이 맞지 않음**
  - 위탁(4장)이 예시 문구 그대로임. 실제 수탁자(호스팅·DB·배포·문자 발송·AI 모델 제공자)와 국외 이전 조항이 없음
  - 보유기간(5장)에 상담·견적 기록 1년, 브라우저 30일이 없음
  - 수집 항목(1장)에 상담 내용(대화 원문·행사 정보·사진)이 없음
  - 지금 동의 화면에는 항목·목적·보유기간·거부 권리 고지가 없음
  - → 방침 개정과 동의 화면 고지 문구는 회사 결정(홈페이지 결정표 H-D16). **고객 공개(E5) 전까지 끝나야 함**. 개발(M1~M2)은 막지 않음. 문구 원안은 사용자 승인 뒤 홈페이지가 작성하고 챗봇은 같은 문구를 씀

### 2-4. 줄별 판정 `lines[].status`
| status | 뜻 | 계산 | 화면 |
|---|---|---|---|
| `ok` | id·이름이 활성 메뉴와 맞음 | 포함 | — |
| `renamed` | id는 활성인데 이름이 바뀜 | 포함 | "현재 이름: …" |
| `inactive` | id가 판매 종료 메뉴 | **제외하지 않고 전체를 `review`** | "판매가 끝났어요 — 빼거나 담당자 확인으로 접수" |
| `id_mismatch` | id가 없는 번호이거나 다른 분류 | **전체 `review`** | "메뉴를 다시 골라 주세요" |
| `legacy_matched` | id 없음(v1 이름 배열), 이름이 유일하게 정확히 맞음 | 포함 | — |
| `not_found` | id 없음, 이름도 없음·여러 개 | **전체 `review`** | "담당자 확인" |
| `below_min` | 최소 수량 미만 | **전체 `review`** | 서버 문구(숫자는 서버 값) |
| `bad_qty` | 정수 아님·0 이하·상한 초과 | 제출 거부(400) | 칸 안내 |

- **자동 대체 금지**
  - id가 있으면 이름으로 다시 찾지 않음
  - 이름으로 찾는 것은 id가 없는 옛 값에서 유일하게 정확히 맞을 때만 함
- **부분 합계 확정 금지**
  - 한 줄이라도 `inactive`·`id_mismatch`·`not_found`·`below_min`이면 상담 전체가 `review`가 됨
  - 이 경우 금액을 "예상(확정 아님)"으로만 보여 주고, 문자에도 "확인 필요"로 적음
- 손님은 해당 줄을 고치거나, 그대로 "담당자 확인" 접수를 고를 수 있음

## 3. 메뉴·옵션 입력 대응표 (R8·R9)

### 3-1. 지금 챗봇 간편견적 → 새 계약 (전수, 근거 `api/notify.js`·`src/quote/quick-verify.js` `readQuick`, `index.html:847`)
| 지금 칸 | 검사(지금) | 새 계약 | 변경 판정 포함 | 비고 |
|---|---|---|---|---|
| `items[].name` | 메뉴판 이름 정확 일치 | `items[].id` + `name`(참고) | 예 | 2-4 규칙 |
| `items[].qty` | 정수 1~100000, 분류 최소(기본 50) | `items[].qty` | 예 | 최소값은 서버 메뉴 데이터 기준. 시안의 50은 예시일 뿐 |
| (메뉴 이름 속 "(3ea)") | 이름의 일부 | `items[].id`가 EA까지 뜻함 | 예 | 보드 확인: EA마다 `quote_menus` 행이 따로 있음(예: 군고구마 1ea/2ea는 다른 id). EA를 바꾸면 id가 바뀜. 수량은 그 id의 단위(spec)로 셈. 별도 `ea` 칸 없음 |
| (세트 이름 속 "음료 2종") | 이름의 일부, 음료 선택은 안 보냄 | 세트 줄 `items[]{id, qty, choices[]}` | 예 | 세트도 id 하나. 고른 음료는 `choices`(정규명). 개수 규칙은 지금 챗봇 기존 규칙으로 검사하고, M1에서 보드 `quote_menus.pick_count`(15종+는 null)로 옮김. 보드 이름 글자 파싱은 하지 않음. 음료 이름은 가격에 영향 없음 |
| `region` | 출장비 표의 키 | `event.region` | 예 | |
| `loc` | 확정/미정/허가필요 | `event.loc` | 예 | |
| `address` | 200자 | `event.address` | 예 | |
| `startH`·`endH` | 0~24 정수 | `event.start`·`end`(HH:MM) | 예 | 종료 < 시작이면 다음 날로 봄(지금 규칙). 같으면 400 |
| (없음, extra 단계에만) `eventDate` | YYYY-MM-DD | `event.date` | 예 | 지난 날짜면 400 |
| `elecOk`(true/false/미입력) | 미입력이면 review | `power.elec` | 예 | |
| (없음) | — | `power.gas` | 예 | 새 칸(7장) |
| `sides.좌/우` | 불린 | `options.bannerLeft/Right` | 예 | 상단·중앙·우측 기본 현수막은 서비스(지금 규칙) |
| `xbannerQty` | 0~50 | `options.xbanner` | 예 | |
| `stickerBundles` | 0~50 | `options.stickerBundles` | 예 | |
| `sectorQty` | 0~20 | `options.sector` | 예 | |
| `monitorQty` | 0~20 | `options.monitor` | 예 | |
| (계산값) 자가발전기·추가시간 | 전기·시간에서 계산 | 그대로 서버 계산 | (원인 칸으로 판정) | |
| `offMenu` | 500자 | `request.offMenu` | **예** | 지금 시안은 빠져 있음(R9) |
| `inquiry` | 1000자 | `request.inquiry` | **예** | 지금 시안은 빠져 있음(R9) |
| `contact.name` | 필수 60자 | `contact.name` | **예** | 목록에는 가림 표시 |
| `contact.phone` | 형식·반복·연속 숫자 검사 | `contact.phone` | **예** | 목록·통계에 노출하지 않음 |
| `claimedSubtotal` | 화면 금액 비교 | **없앰** | — | 서버 재계산만 씀 |
| extra: `payMethod`·`email` | 20자·형식 | 결정 20 전까지 지금처럼 extra로 둠 | 예(받는 경우) | |
| `sid` (`quick-…`) | 형식 | `sid` + `X-Consult-Token` | — | 1장 |

### 3-2. 홈페이지 메뉴 담기(v2) → 새 계약
| 담기 저장값 | 새 계약 | 없을 때 |
|---|---|---|
| `basket[].qid` | `items[].id` | v1 이름 배열이면 `id:null` → `legacy_matched`/`not_found` |
| `basket[].qty` | `items[].qty` | **비워 둠**(추정 안 함). 손님이 입력해야 제출할 수 있음 |
| (EA 선택) | `items[].id` | 손님이 EA를 바꾸면 같은 `group`의 다른 id로 바꿈 |
| `drinkSet.qid`·`drinks` | 세트 줄 `items[]{id, choices}` | 세트를 고를 때 음료 선택을 받음 |
| `people` | `people` | 계산에 안 씀 |
| `from` | `from` | `direct` |

### 3-3. 입력 검사 시험(R9 추가분)
- 종료 시각이 시작 이하인 경우
- 수량이 소수·음수·0·상한 초과인 경우
- 옵션이 상한을 넘는 경우
- 10줄 초과
- 같은 메뉴 id 중복(합칠지 막을지 → 막음, 400)
- 세트 `choices` 개수가 규칙과 다름 → 400
- 서버 검증 실패 때 입력 유지
- 연락처만 바뀐 경우, 요청사항만 바뀐 경우 → 변경으로 접수

## 4. 견적 변경·접수·문자 처리 흐름 (R3·R4)

### 4-1. 비교 기준 snapshot
- 서버가 `input`을 정규화한 **접수 snapshot**을 만듦
  - 메뉴(id 정렬, 수량, ea, 세트·음료), 행사(날짜·시작·종료·지역·장소 상태·주소)
  - 전기·가스, 옵션, 연락처(이름 공백 정리, 번호 숫자만), 요청(공백 정리)
- 의미 지문 `fp = sha256(정규화 snapshot)`(보드 이름. 칸 목록은 보드 §3-1과 같음: 메뉴·세트·음료·인분·EA·수량, 옵션, 행사일·시간·주소·지역·전기·가스·실내외, 연락처(이름·전화·이메일), 요청·전할 말)
  - 서버 계산 금액·메뉴 판 버전·`via`·시각은 넣지 않음
  - 가격만 바뀐 것은 고객 변경이 아니므로 넣지 않음
- **비교 대상은 상담의 현재 최신 snapshot 하나**(`chat_cases.latest_fp`)
  - 과거 revision 지문과는 비교하지 않음 → A → B → A도 정상 변경으로 접수됨
  - `unique(case_id, payload_hash)`는 없앰(보드 계약에서 반영 완료)

### 4-2. 판정 순서 (`chat_case_submit` 안, 한 거래)
```
요청 도착(sid, token, client_key, expected_rev(필수), snapshot, hash)
 ├ 1. 자격 검사(1-2) ─ 실패 → 403
 ├ 2. 상담 행 생성(on conflict do nothing) 뒤 잠금(SELECT … FOR UPDATE). 동시 최초 접수도 상담 하나
 ├ 3. 같은 client_key 기록이 있음 → body_fp 같으면 저장된 결과 반환, 다르면 idempotency_conflict ── 끝
 ├ 4. expected_rev가 있고 현재 rev와 다름 → 409 stale_rev(최신 snapshot 동봉)   ── 끝
 ├ 5. fp == latest_fp → noop(rev 그대로, 문자 없음)                  ── 끝
 │    (단, 완료·진행 안 함 상태의 진행 재요청은 내용이 같아도 rev+1(직전 견적을 복사한 proceed 회차) + 재활성화 + outbox kind=proceed — 보드 v1.0 §2-4)
 │    (신규·변경 요청 상태의 진행 재요청과 is_test 상담의 재요청은 noop. 변경과 재요청이 함께 오면 change 하나)
 ├ 5-1. 메뉴·가격 버전이 지금과 다르면 reprice → 챗봇이 다시 계산해 같은 거래로 재제출
 ├ 6. 유효 변경
 │    ├ rev+1, revisions 추가(snapshot, diff[field,before,after], kind=new/change/proceed, via, client_key)
 │    ├ chat_cases 최신값·latest_fp·최근 변경 시각 갱신
 │    ├ 상태 전환(계획서 §6-3: 처리 완료·진행 안 함 → new + reopened_at, change_pending)
 │    ├ 접수 원문 줄(고객 메시지·접수 응답, rk 중복 방지)도 같은 거래에 기록(보드 권장 채택)
 │    └ chat_case_outbox 1행 추가(notice_key = case_id:rev:kind, state=pending). is_test 상담은 만들지 않음
 └ 7. 커밋 → 응답(created/changed, rev, snapshot)
커밋 뒤(같은 요청 안): outbox claim → 문자 중계 → 결과 기록(5장)
```
- 대화상담
  - 판정 3~7은 같음
  - **대화도 `expected_rev`를 씀(GPT 선행 검수 P1-2 반영)**. Vercel 요청은 병렬이고 모델 응답 순서가 바뀔 수 있어 서버 순서를 믿지 않음
    - 브라우저가 아는 rev를 `/api/chat` 본문 `expected_rev`로 보냄. 서버는 턴 시작 때 보드 최신 rev(`base_rev`)도 읽음. 둘 중 하나라도 접수 시점의 rev와 다르면 stale
    - 접수 RPC에 `p_expected_rev`로 넘김(보드 §3-1과 같음). 409면 이번 턴은 접수하지 않음 → 최신 snapshot으로 다시 계산해 손님에게 "다른 창에서 바뀐 내용"을 보여 주고 확인을 받음. 자동으로 덮지 않음
    - 직원 처리(완료 등)는 rev를 바꾸지 않으므로 stale이 아님. 직원 처리와의 순서는 아래 보드 R2 잠금으로 정함
  - 단순 질문, 가격 비교, 비교 견적, 영수증 질문은 지금 표시값(previewOnly·receiptQuestion·비교)으로 걸러 **`chat_case_submit`을 부르지 않음** → 접수 snapshot이 바뀌지 않음
- 진행 재요청(`proceed`)
  - 내용이 같아도 처리 완료·진행 안 함 상태면 유효함(재활성화, rev+1)
  - 신규·변경 요청 상태의 진행 요청과 시험 상담의 진행 요청은 `noop`
- 직원 처리와 고객 변경의 경쟁은 보드 R2 계약(상태 version CAS)과 같은 행 잠금으로 순서가 정해짐
  - 직원 처리가 먼저면 고객 변경이 재활성화함
  - 고객 변경이 먼저면 직원 처리가 409로 거절됨

### 4-3. 문자 흐름
```
[커밋된 outbox pending] → chat_outbox_claim(pending→claimed, lease 2분, attempts+1)
   → 같은 notice_key로 기존 staff_notice_claim → Lightsail 중계 POST(기존 구조 그대로) → SOLAPI → staff_notice_settle
   → 결과 정산(보드 RPC, claim 세대 확인 — 10장 C-6): accepted→done / 명확한 실패→상한 안에서 pending / 불명→held
   ├ 2xx + 메시지 id        → sent(provider_id 기록)
   ├ 명확한 실패(failed) → 상한 3회 안에서 재발송(보드 계약). 설정 오류(번호·키)는 운영 알림
   ├ 연결 전 실패(중계 접속 불가) → 보낸 적 없음이 확실 → 재시도(상한 3회에 포함)
   └ 타임아웃·5xx(보냈는지 모름) → unknown. **자동 재발송하지 않음**
        → 재조정: SOLAPI 발송 내역 조회(시각·수신번호·본문 지문)로 sent/failed 판정
        → 판정이 안 되면 운영 알림 + 매니저 화면에 "문자 확인 필요" 표시(직원이 재발송을 고름)
```
- 초기에는 유효 변경마다 문자 1회. 묶음 발송은 쓰지 않음(계획서 §6-3의 "5분 묶음 제안"은 철회)
- 링크
  - 홈페이지 매니저 상세(`?chat=<sid>`, 계획서 C8)로 연결함
  - **사용자 결정(12-17): 통합 개편 전까지 보드 링크 유지.** H-D19 승인과 C4 v2 상세 확인 뒤 한 번에 전환. 롤백 때는 보드 링크를 먼저 복구
- 기존 Lightsail 중계와 SOLAPI는 그대로 다시 씀. 중계 서버 코드·환경변수는 바꾸지 않음
- 외부 발송이 정확히 한 번(exactly-once)이라고 하지 않음
  - 보장하는 것: 같은 `notice_key`로 두 번 claim되지 않음, `unknown`은 자동으로 다시 보내지 않음
  - 남는 위험: `unknown` 재조정이 늦어지는 동안 문자가 빠졌는지 확인되지 않음 → 매니저 화면 표시로 보완

## 5. 실패 복구·멱등 처리 설계 (R4)

### 5-1. 장애 지점별
| 지점 | 결과 | 복구 |
|---|---|---|
| 보드 접속 실패(거래 전) | 접수 안 됨. 고객에게 "접수가 완료되지 않았어요" | 브라우저 `pending`으로 같은 `client_key` 재전송. 대화는 기존 "접수 실패 운영 알림" 유지 |
| 거래 중 실패 | 거래 전체가 되돌아감(상담·revision·outbox 모두 없음) | 위와 같음 |
| 커밋 뒤 응답 유실 | 서버에는 접수됨 | 재전송하면 3단계에서 같은 결과를 반환함 |
| 커밋 뒤 문자 단계 전에 함수 종료 | outbox `pending` 남음 | 회수: ① 다음 접수 요청이 오래된 pending(1분 이상)을 함께 claim, ② **예약 작업 5분마다(5-3)**, ③ 매니저 화면 "문자 확인 필요" |
| claim 뒤 종료(sending 고착) | lease 2분이 지나면 회수 대상이 됨. 단, 중계에 보냈는지 모르면 `unknown`으로 옮김 | 4-3의 재조정 |
| 원문 `chat_logs` 기록 실패 | 접수 원문 줄(`p_logs`, 거래 안)이 실패하면 거래 전체 롤백 → 접수 안 됨. 거래 밖 일반 대화 줄만 실패해도 접수 유효 | `p_logs`는 5-1 첫 줄과 같이 재전송. 일반 대화 줄은 기존 재시도·운영 알림 |

### 5-3. 밀린 문자 회수 예약 작업 (12-17 사용자 지시: 초기 5분, 비교 후 확정)
- 요구: 5분마다 오래된 `pending`·lease 만료 `claimed`를 회수함
  - 명확한 실패(failed)만 최대 3회 재시도함
  - 발송 여부를 모르는 건(unknown)은 자동으로 다시 보내지 않음
  - 같은 작업이 겹쳐 돌아도 안전해야 하고, 접근 인증이 있어야 함
- 프로젝트 요금제: `foodtruck-quote`가 속한 팀은 **Pro**(`vercel teams ls` 확인)

| 비교 | Cron Jobs | Schedules(새 기능) |
|---|---|---|
| 상태 | 정식. 다만 문서상 "legacy, 나중에 Schedules로 이전"(날짜 없음) | **Beta**(11월 공개). "한도는 정식 전에 바뀔 수 있음" |
| Pro 최소 주기 | 1분, 분 단위 정밀도 | 1분 + 지터 1~15분(기본 1분) |
| 비용 | 별도 요금 없음. 함수 호출 사용량만(5분이면 하루 288회, 월 약 8,600회) | 별도 요금 표기 없음. 대상(함수·큐)의 사용량. 큐 대상이면 Queues 요금 추가 |
| 시간대 | UTC만 | IANA 시간대 |
| 전달 보장 | best effort. 가끔 누락·중복 실행, 재시도 없음 | 정상 시 1회, 중복 가능(실행 ID로 판별), 함수·경로 대상은 재시도 없음(큐 대상만 재시도) |
| 겹침 | 길어지면 두 번째 실행이 동시에 돌 수 있음 | 실행은 서로 독립, 겹칠 수 있음 |
| 접근 인증 | `CRON_SECRET` → `Authorization: Bearer` 헤더 확인(경로가 공개라 필수) | 함수 대상은 공개 주소가 없어 비밀값 불필요. 경로 대상은 `CRON_SECRET` |
| 환경 | 운영 배포에서만 실행 | 운영 static 일정만 기본 활성, 미리보기는 비활성 |
| 주의 | 비밀값은 배포 때 고정(바꾸면 재배포 필요, 즉시 롤백 시 옛 비밀값) | 지금 저장소는 일반 Vercel 함수(`api/*.js`)라 "private function target" 적용 방법은 M2에서 확인해야 함 |

- **결정(12-17 사용자 확정, 보드 §6-2와 같음): Cron Jobs 5분.** 정상 접수는 바로 발송하고 cron은 복구용. 대기 건이 없으면 바로 끝냄
  - **이미 운영에 있는 것 재사용**: main `vercel.json`에 `*/5 * * * *` → `api/notice-status`(직원 알림 결과 확인, #264)가 돌고 있고 `CRON_SECRET` 검사도 이미 있음. outbox 회수는 이 cron 안의 한 단계로 넣음(별도 경로·예약 작업 없음, 사용자 승인). **새 환경변수는 필요 없음**. 회수 단계 추가는 코드 배포라 M2 배포 승인 때 함께 받음
  - 이유
    - 정식 기능이고 Pro에서 5분 주기를 별도 비용 없이 쓸 수 있음
    - Schedules는 Beta라 한도가 바뀔 수 있고, 함수 대상 방식이 지금 구조(`api/*.js`)에 맞는지 아직 확인하지 않음
  - (12-17 사용자 승인: 기존 `api/notice-status` 5분 작업에 회수 단계를 추가. 새 `CRON_SECRET`·별도 예약 작업은 만들지 않음)
  - 회수 처리는 어느 방식에서나 같은 함수가 하므로, Schedules가 정식이 되면 설정만 옮김(코드 변경은 대상 지정뿐)
- 중복 실행 방지(Redis 같은 별도 잠금은 두지 않음)
  - 회수는 보드 `chat_outbox_claim`(`for update skip locked` + lease 2분)으로만 가져감 → 두 실행이 겹쳐도 같은 행을 동시에 잡지 못함
  - 실제 발송은 같은 `notice_key`로 `staff_notice_claim`을 거침 → 이미 `sending`·`accepted`·`unknown`인 키는 다시 보내지 않음(unknown 자동 재발송 금지가 여기서 지켜짐)
  - 한 번에 최대 20건, 함수 `maxDuration` 30초. 남으면 다음 실행에서 처리
- 접근 인증
  - `Authorization: Bearer <CRON_SECRET>`를 상수 시간 비교로 확인함. 틀리면 401, 응답 본문 없음
  - 기존 `CRON_SECRET`(운영에 이미 있음)을 그대로 씀. 지금 `api/notice-status.js`의 `!==` 비교는 M2에서 상수 시간 비교로 바꿈
  - 호출 결과는 건수만 로그에 남김(번호·본문 없음)
- 실패 감시
  - 실행 누락은 문서상 가능함 → 다음 접수 요청 회수(①)와 보드 경보(10분 넘은 pending, pg_cron 쪽 D1)가 받쳐 줌
  - 연속 실패나 인증 실패 급증은 기존 운영 알림으로 알림

### 5-2. 멱등 키
| 키 | 범위 | 보관 |
|---|---|---|
| `client_key`+`body_fp` | 상담 안에서 유일(sid는 늘 start에서 미리 받으므로 첫 접수도 같은 상담 안에서 판정) | 보드 `chat_case_submits`(받아들인 제출은 noop까지 한 줄, 첫 응답 저장 → 재시도 때 그대로 반환). stale·reprice·idempotency_conflict·자격 거절은 기록 안 함 |
| `notice_key` = `case_id:rev:kind` | 문자 의도 하나. rev는 "받아들인 고객 제출 회차"라 회차와 1:1(보드 v1.0 §2-4) | outbox·staff_notices(1년 보존 정책을 따름) |
| 직원 처리 `request_id` | 보드 R2 계약(`state_ver` CAS) | `chat_case_actions` |

- `staff_notices`는 outbox로 승격하지 않고 그대로 "실제 발송 시도 기록"으로 둠(보드 권장 채택: accept_state 제약·보드 화면·`ops_lead_fail_claim` 경보가 이 표를 전제로 함). outbox는 "보내야 함" 의도만 담음
- 전환 기간에 같은 접수가 옛 키와 새 키로 두 번 나가지 않게 6장의 규칙을 따름

## 6. 데이터 이관·운영 호환 (R12)
- 직접 접속 챗봇(`foodtruck-quote.vercel.app`)도 같은 계약을 씀
  - `index.html`의 간편견적·대화가 새 API(`quick-submit`, `chat`+token)를 쓰도록 C6에서 바꿈
  - `via`는 `chatbot_direct`(간편견적·대화 구분은 `kind`)
- 전환 순서(모두 시험 DB에서 먼저 함, 운영은 단계마다 사용자 승인)
  1. 보드 B1: 표·RPC 생성(빈 표)
  2. 챗봇 배포 A(기능 스위치 끔): 새 코드가 들어가지만 지금 흐름 그대로
  3. **고정 이관 시점 T0** = 스위치를 켜 이중 기록을 시작한 시각(보드 §7-1과 같음). T0 뒤 접수는 `chat_case_submit`으로 기록(접수 원문 줄은 같은 거래, 일반 대화 줄은 `chat_logs` 따로)
  4. T0 이전 상담 이관
     - `session_id` 기준 upsert, 이미 있으면 건너뜀
     - 반복해서 돌려도 결과가 같음
     - T0 직전·직후의 늦은 줄은 증분으로 다시 돌림
     - 백필 revision의 `client_key`는 `mig:<log id>`라 다시 돌려도 중복 없음(보드 §7-1)
  5. 대조
     - 상담 수가 줄지 않음
     - 각 상담의 최신 견적 = 원문 재계산값
     - T0 전후 문자 수가 `staff_notices`+outbox와 맞음
     - 옛 quick 17세션은 자동으로 합치지 않음
- 문자 중복·누락 방지
  - 스위치를 켠 뒤 문자는 outbox → 같은 `notice_key`로 `staff_notices` 한 경로만 씀. 스위치를 끈 동안은 옛 경로(`staff_notices` event_key claim)만 씀. 한 접수가 두 경로를 함께 타지 않음
  - 이관 상담은 outbox를 만들지 않음(백필은 문자 없음). 이미 보낸 문자 기록은 `staff_notices`에 그대로 남음
- 롤백
  - 스위치를 끄면 옛 흐름으로 돌아감
  - 새 표는 지우지 않음(최신 기록 유지)
  - 롤백 동안 들어온 접수는 원문 `chat_logs`에 남음 → 다시 켤 때 증분 이관으로 case에 넣음
  - 직원 상태 역동기화는 보드 SQL로 함(`chat_status`)
  - 롤백 기간의 문자는 옛 경로(`staff_notices`)만 씀. 다시 켤 때 새 outbox를 만들지 않고, 증분 이관이 그 접수 줄을 기존 발송 기록과 연결함(10장 C-7. outbox `legacy` 상태는 두지 않음)
- 보존·삭제
  - 서버
    - 1년 보존(보드 v1.0, 사용자 D1 확정): 운영 pg_cron 매일 04:00 KST, 상담 단위로 `latest_at` 1년 기준 삭제(staff_notices 포함). 기존 `chat_logs_purge` 트리거는 살아 있는 상담의 세션을 건너뛰게 고친 뒤, cron 검증 후 없앰. 접수 없는 대화 원문은 지금처럼 `created_at` 1년
    - 새 표(cases·revisions·tokens·outbox·actions·reads)의 삭제 순서와 방식(트리거/운영 pg_cron)은 보드 결정 13
    - 토큰은 만료 뒤 30일에 삭제함
  - 브라우저: 마지막 저장 뒤 30일이 지나면 열 때 지움(1-4). 홈페이지·견적 앱 모두
- 기존 고객·행사 데이터(게시판 154·4326, `events`, `chat_logs`, `chat_status`)는 삭제하지 않음

## 7. 보드·홈페이지 세션과 협의할 항목
| # | 상대 | 항목 | 챗봇 제안 |
|---|---|---|---|
| 1 | 보드 | 재개 자격 표 `chat_case_resume`·RPC 3개 | 1-2 — **보드 v1.0 반영됨** |
| 2 | 보드 | `chat_case_submit` 판정 순서·`unique(case_id, client_key)`·`latest_fp`·payload_hash unique 철회 | 4-1·4-2 — **보드 v1.0 반영됨** |
| 3 | 보드 | `chat_case_outbox`·claim/done RPC, `staff_notices` 분리 유지 | 4-3·5 — **보드 v1.0 반영됨(보드 안 채택)** |
| 4 | 보드 | `via` 어휘 | 1-3 — **닫음(보드 어휘 채택)** |
| 5 | 보드 | EA·세트 메뉴 id | 3-1 — **닫음**: id가 EA까지 뜻함, 세트 음료는 `choices`, 개수 규칙은 M1에 `pick_count` 추가 |
| 6 | 보드 | R2 직원 처리 CAS와 고객 변경 행 잠금 순서 | 4-2 — **보드 v1.0 §3-2(state_ver CAS + 행 잠금)로 닫음** |
| 7 | 보드 | 오래된 pending 회수 | 5-1 — **닫음**: claim RPC가 pending·만료 claimed를 함께 회수. 다음 접수 때 + Vercel cron. pg_cron(D1)을 켜면 10분 넘은 건 경보만(DB에서 문자 안 보냄). **cron 주기는 사용자 결정** |
| 8 | 보드 | 이관 T0·증분·대조 SQL, 롤백 역동기화, 보존 삭제 연쇄 | 6 — 보드 v1.0 §7 반영. 보존 실행 방식은 보드 D1(사용자 결정) |
| 9 | 홈페이지 | localStorage `{sid, token, at, pending}` 저장·30일 정리·`storage` 이벤트 | 1-4 |
| 10 | 홈페이지 | 409 `stale_rev` 화면(바뀐 내용 보여 주고 다시 확인) | 2-1 |
| 11 | 홈페이지 | 날짜·가스 칸(미정 선택 포함)을 간편견적 본 입력에 넣는 화면 | 2-3 — **사용자 결정으로 닫음(넣음, 미정 가능)** |
| 12 | 홈페이지 | 연락처·요청사항 변경도 diff·접수에 포함(시안 수정) | 3-1·R9 |
| 13 | 홈페이지 | 줄별 판정 7종 화면, 부분 합계 확정 금지 표시 | 2-4 |
| 14 | 홈페이지 | 매니저 "문자 확인 필요"(unknown) 표시와 재발송 버튼 권한 | 4-3 |
| 15 | 홈페이지·보드 | R5·R6·R7·R10·R11 문서 | 각 세션 |

## 8. 마일스톤·회귀 시험 계획 (M0 보강)
| 단계 | 끝 기준 |
|---|---|
| **M0 계약 확정** | 이 문서 + 보드·홈페이지 M0 문서가 하나의 통합 계약으로 묶임. 7장 협의를 모두 닫음(또는 결정표로 넘김). R1~R13 대응표가 모두 "반영"이나 "결정 대기(결정권자·기한·막히는 단계)". 세 세션 공동 검수 → GPT 통합 검수 요청 |
| M1 보드(시험 DB) | 표·RPC·RLS, 이관 시험(T0·증분·대조), 되돌리기 SQL |
| M2 챗봇(미리보기 배포) | 새 API 5개, 기능 스위치, outbox 처리, `node --test` 전체 통과, 대표 3케이스 금액 불변 |
| M3~M4 홈페이지(시험 서버) | 계획서와 같음 + 7장 화면 항목 |
| M5 통합 시험 | 아래 시험 전부 통과 |
| M6 단계적 공개 | 단계마다 사용자 승인 |

통합 시험 추가분(GPT 검수 지정 포함, 시험 DB·모의 문자)
1. A → B → A: rev 3, 문자 3, 목록 최신 = A
2. 같은 `client_key` 재전송(응답 유실 흉내): 접수 1, 문자 1
3. 오래된 탭 제출(`expected_rev` 어긋남): 409, 최신 내용 안내, 접수 없음
4. 연락처만 바꿈 / 요청사항만 바꿈: 변경 접수, 문자 1
5. 단순 질문·비교 견적: snapshot·문자 변화 없음
6. 같은 sid + 올바른 token으로 재개 / 위조·만료·폐기 token: 403, 존재 여부 숨김
7. 간편견적 → 대화: 같은 상담, kind=quick, via=home_chat
8. 같은 전화번호의 다른 기기 접수: 새 상담, 합치지 않음, "같은 번호 n건" 표시만
9. 직원 2명이 같은 rev를 동시에 처리 / 변경과 완료 경쟁(보드 R2)
10. 문자 실패 종류별 처리: 접속 실패 → 재시도 1회 발송, 타임아웃 → unknown·재발송 없음, 명확한 거절 → failed·운영 알림
11. 함수가 outbox pending 상태에서 종료: 회수 뒤 1회 발송
12. 이관: unknown·direct 집계, 옛 quick 17세션 개별 유지, T0 전후 늦은 줄 증분 반영, 롤백 → 다시 켜기 뒤 누락·중복 없음
13. 메뉴: 비활성 id, 없는 id, 옛 이름 배열(유일·중복·없음), 최소 미만 → 자동 대체 없음, 부분 합계 확정 없음
14. 견적서: 13품목 이상·미검증·양식 오류(홈페이지 R6·R7)
15. 회귀: 기존 직접 챗봇 오프라인 시험 전체 + 대표 3케이스
16. (P1-1) 같은 첫 접수 동시 2회 / 첫 응답 유실 뒤 재전송 / `client_key`만 아는 제3자 / pending 10분 경계: 상담 1, outbox 1, 무단 조회·토큰 발급 0, 10분 뒤 자동 재전송 0
17. (P1-1) start 응답 유실 뒤 start 재호출: 상담 0개 상태에서 sid만 바뀜, draft 24시간 뒤 정리
18. (P1-2) 간편견적 탭과 대화 탭 동시 변경 / 느린 모델 응답이 나중 요청보다 늦게 끝남 / 직원 완료와 대화 변경 동시: 오래된 쪽 409, 자동 덮기 0, 최신 = 마지막으로 손님이 확인한 내용
19. (P1-3) http·www 출처로 start·submit 호출 → 403 `origin_denied`. 동의 전 전화·이메일이 들어간 대화: 저장·모델 입력·로그·오류 알림·응답 어디에도 원문 0(가짜 번호로만 시험)
20. (추가) `quote-preview` 응답에 금액 칸 0

## 9. GPT 검수 R1~R13 대응표
| ID | 담당 | 대응 | 위치 | 상태 |
|---|---|---|---|---|
| R1 | 챗봇(주)·보드·홈페이지 | sid와 고객 재개 자격 분리, 해시 저장·30일 연장·폐기, CORS는 인증 아님, 상황별 처리표, 전화 자동 병합 금지, kind 고정·via 분리 | 1장 | 반영(보드 표·홈페이지 저장은 협의 1·9) |
| R2 | 보드(주) | 직원 처리 CAS·request_id 멱등·409·최초 생성 unique·수동 신규 복귀·[시험] 별도 플래그 | 보드 #278 §3-2 | 보드 v1.0 반영(state_ver CAS·request_id·409·is_test). 챗봇은 4-2에서 행 잠금 순서를 맞춤 |
| R3 | 챗봇(주)·보드 | 최신 snapshot 해시와만 비교(A→B→A), client_key 재시도, expected_rev 409, 변경 칸에 날짜·시간·주소·전기·가스·옵션·연락처·요청 포함, 비교·질문은 snapshot 불변 | 4-1·4-2·3-1 | 반영(보드 협의 2) |
| R4 | 챗봇·보드 공동 | 한 거래에 snapshot·revision·outbox, claim·lease, sent/failed/unknown, unknown 무재발송·재조정, 변경마다 1회, 묶음 철회, exactly-once 표현 안 함, 완료 기준 = 커밋 | 4-3·5 | 반영(보드 협의 3·7) |
| R5 | 보드(주)·홈페이지 | 통계 유형은 kind, 유입은 via(unknown 포함), first_at KST·같은 제외 조건, 캐시 기준 시각, 상태 집계 상호 배타 | 보드 #278 §4-4 | 보드 v1.0 반영. via 어휘는 보드 안 채택 |
| R6 | 홈페이지(주)·보드 | 13줄 이상 다운로드 차단, 모든 유효 품목, 0원과 미확정 구별, 미검증 차단, rev 고정 | 홈페이지 문서(작성 중) | 홈페이지 초안 대기(보드 #278 §5 데이터 계약은 반영) |
| R7 | 홈페이지 | 양식 오류·외부 연결 정리는 양식 담당 승인 뒤, 승인 전 엑셀 공개 보류 | 홈페이지 문서·계획 §12-21 | 결정 대기(양식 담당) |
| R8 | 챗봇(주)·홈페이지·보드 | id 우선, 비활성·불일치는 이름 대체 금지, 부분 합계 확정 금지, legacy만 유일 이름 매핑, 전수 대응표, 최소 50은 예시 | 2-4·3장 | 반영(보드 협의 5) |
| R9 | 홈페이지(주)·챗봇 | 연락처·요청 변경 포함, 입력 검사 시험 추가, 목록·통계 PII 비노출 | 3-1·3-3 | 계약 반영, 화면은 홈페이지(협의 12) |
| R10 | 보드(주)·홈페이지 | 안정 커서, 필터 이탈·삭제, 전체 재동기화, 메모 편집 보호, 한도 부하 시험 | 보드 #278 §4-3 | 보드 v1.0 반영. 화면 쪽은 홈페이지 문서 대기 |
| R11 | 홈페이지(주)·보드 | 읽기·처리·엑셀 권한, 서버 재검사, CSRF, 계정 중지 즉시 차단, return URL 허용 목록, HTTPS·Referrer-Policy·no-store, 감사행 증가량·보존, 이스케이프 | 홈페이지 문서 | 홈페이지 초안 대기. 문자 링크 id는 권한 아님(4-3) |
| R12 | 챗봇·보드 | 직접 챗봇도 새 계약, T0·증분·대조, 옛·새 문자 경로 단일화, 롤백 시 최신 기록 유지, 보존·삭제 연쇄, 로컬 30일 정리 | 6장·보드 #278 §7 | 반영. 보존 실행 방식은 보드 D1(사용자 결정) |
| P1-1(선행) | 챗봇(주)·보드·홈페이지 | 접수 전 start로 sid+token 선발급, 모든 접수에 자격 필수, 10분 재발급 폐지, 동시·유실·제3자 시험 | 1-2·5-2·8장 16·17 | 반영(보드 draft 자격·홈페이지 start 호출 협의) |
| P1-2(선행) | 챗봇(주)·보드 | 대화도 expected_rev → p_expected_rev, stale 시 재확인 | 4-2·8장 18 | 반영 |
| P1-3(선행) | 챗봇·홈페이지(주) | HTTPS 정규 출처만, http·www 301 선행, Origin 검사, 가림 범위(저장·모델·로그·오류·재시도·응답), 동의 시각 서버 기록·버전 검증, 처방침 문구는 E5 관문 | 1-1·1-5·2-3-3·8장 19 | 반영(HSTS·301은 홈페이지) |
| R13 | 챗봇(주) | 문서 우선순위 지정, 요구사항에 최신 결정 표시, p_via 의미 고정(kind 기준 필터), 액션 의미·stats·엑셀 범위 | 머리말·요구사항 문서·계획 §5 | 반영 |

## 10. Codex 통합 독립 검수 반영 (12-17, 기준: 챗봇 1bb2b5e·보드 0f2b11f·홈페이지 69d83f0, 판정 NO-GO·P1 11건)
- 결과 원문: 챗봇 작업 기록(세션 보관). 아래는 계약으로 확정하는 내용이며 앞 장과 다르면 이 장이 기준임
- 담당: (챗) 챗봇, (보) 보드, (홈) 홈페이지. 보드·홈페이지 몫은 각 계약 문서에 같은 문장으로 반영 요청함

### C-1. 탭 간 첫 상담 경쟁 (Codex 1)
- (홈) 자격 선택과 첫 `pending` 예약은 **탭 간 잠금**(Web Locks API `navigator.locks.request('fth_consult_v1')`, 없으면 localStorage 소유 표식+재조회) 안에서 저장소를 다시 읽고 처리함
  - 잠금 안에서 이미 sid가 있으면 그 sid를 씀(start를 부르지 않음). 없을 때만 start → 저장 → 잠금 해제
  - 늦게 온 start 응답은 저장소에 sid가 이미 있으면 버림(덮어쓰지 않음)
- 전송·재시도는 예약한 자격과 요청 본문만 씀
- 편집의 기준 `rev`는 **화면에 실제로 표시한 snapshot의 rev에 고정**. 다른 탭이 rev를 올리면 화면 rev를 바꾸지 않고 "다른 창에서 바뀜 — 최신 불러오기" 안내만 띄움 → 제출하면 409 `stale_rev`로 막힘

### C-2. draft 경계와 거절된 첫 접수 (Codex 2)
- draft는 발급 24시간 뒤 만료, 연장 없음. 첫 접수가 **커밋될 때만** active(30일)
- `GET /api/consult/current?sid=…`(토큰은 헤더): 유효 draft면 `{rev:0, snapshot:null, status_for_customer:'draft'}`
- `POST /api/consult/revoke` 본문 `{sid}`(토큰은 헤더). draft·active 모두 폐기
- (보) **거절된 첫 접수는 상담·revision·outbox·submits를 남기지 않음**: `stale_rev`·`reprice`·`idempotency_conflict`·검사 실패는 예외(raise)로 거래를 되돌리거나, 상담 행 생성을 판정 뒤로 미룸. "상담 행만 커밋"되는 경로 없음

### C-3. 대화 턴의 멱등·회차 (Codex 3)
- 접수가 생길 수 있는 `/api/chat` 턴은 `sid`, `client_key`, `expected_rev`가 필수(누락 400 `invalid`)
- 처리 순서: 자격 확인 → **같은 `client_key`의 커밋 결과 먼저 확인**(있으면 `body_fp` 비교 후 그대로 반환. 응답 유실 뒤 재전송은 stale이 되지 않음) → 화면 `expected_rev`와 턴 시작 `base_rev`가 같은지 확인 → 보드 행 잠금 안에서 `p_expected_rev` 재비교 → 409 `stale_rev`
- 대화의 `body_fp` = 손님 원요청(메시지 글·sid·expected_rev·화면 상태)만. **모델 출력·서버 시각은 제외**
- (홈) 대화 탭도 간편견적과 같은 `pending{client_key, body, sentAt}` 재시도 규칙(같은 키·같은 본문만, 10분 넘으면 손님 확인)

### C-4. 요청 필드 계약 (Codex 4)
- `quick-submit`·접수 가능한 `/api/chat` 최상위: `sid`, `client_key`, `expected_rev`, `via`, `contact_mode`(`keep`|`replace`), `consent?:{version}`, `proceed?:true`, `input`
  - `consent`는 최상위에만(입력 예시의 `consent`는 없앰). `at`은 서버 시각
  - 첫 접수는 `replace` 필수. `keep`에 `input.contact`가 오면 400
- (보) 챗봇 → 보드 RPC 인자: `p_info`(§5-1a 형식), `p_consent{version, at(서버)}`, `p_proceed`, `p_expected_rev`, `p_logs`
- (보) 동의 버전만 새로 받은 `noop`도 `chat_case_submits`(감사 기록)에 동의를 남김. revision은 만들지 않음
- 전기·가스는 `power{elec, gas}`. 실내외는 구조화 값·지문 제외(2-3-2 수정)

### C-5. 고객용 응답 투영 (Codex 5)
- 모든 고객용 응답(성공·멱등 재응답·`stale_rev.latest`·`current`·오류)은 **공통 허용 필드 투영**으로 만듦: `sid, rev, status, quote_status, lines(qid·name·qty·unit·status·message[·price·amount]), subtotal?, vat?, total?, approx?, contact_masked, event, request, status_for_customer`
  - 연락처 원문, 내부 `info`, `diff`, 직원 상태·메모, `notice` 세부는 넣지 않음
- `quick-submit`은 접수 `status`와 별도로 `quote_status: ok|review|consult`. `consult`면 금액 칸 없음
- 금액 관문(H-D21): 관문이 전체 공개를 허용하기 전에는 답 글·응답 JSON·저장 카드의 중첩 줄(`price`·`amount`)·`subtotal`·`vat`·`total` 모두 뺌. 건너뜀이면 `approx`만
- 동의 전 가림은 대화 이력뿐 아니라 구조화 자유 입력(`request.inquiry`·`offMenu`·`note`)에도 적용
- 카드 `meta.card` v1 보강(Codex P2): `photo.images[].src`·`menu.src`·`banner.examples[].src`는 절대 HTTPS URL. `gated`·`approx`는 `data` 최상위

### C-6. 발송 정산 상태 전이 (Codex 6)
- (보) 정산은 **현재 claim 세대**(claim 때 받은 `claim_token`/attempts)만 할 수 있음. 늦게 온 만료 작업자의 정산은 무시
- 전이: `accepted` → `done` / 명확한 실패 → 상한 3회 안이면 `pending`(다음 회수 대상), 넘으면 `held`+운영 알림 / 발송 여부 불명 → `held`(자동 재발송 없음, SOLAPI 조회로 재조정)
- 발송 본문은 `notice_key`(`case_id:rev:kind`)의 해당 revision snapshot으로 만듦(최신이 아님)
- 회수는 기존 `/api/notice-status` 5분 작업에서 이 규칙으로
- 접수 원문 줄 `p_logs`는 거래 안 필수(실패 시 롤백, 5-1 수정)

### C-7. 롤백 뒤 복원 (Codex 7)
- (보) 증분 이관은 **기존 case에도** 미반영 접수 줄을 원문 고유 ID(`chat_logs.id`)로 대조해 한 번씩 반영함(이미 있는 case를 건너뛰지 않음)
- 옛 경로로 이미 보낸 문자는 기존 `staff_notices`와 연결하고 새 outbox를 만들지 않음
- 홈페이지 접수 경로만 롤백할 때: 커밋된 outbox는 계속 회수(발송기는 그대로)
- 발송기까지 롤백할 때: 진행 중 claim과 남은 pending을 대조한 뒤 한 발송기(옛 경로)에 넘김
- 직원 링크는 H-D19 승인 + C4 v2 상세 확인까지 보드 주소. 롤백 때 보드 주소 먼저 복구(4-3 수정)

### C-8. 메뉴 id 없는 줄 (Codex 8)
- 요청 줄에 `src: "v2"|"v1_legacy"`를 둠
  - `v2`인데 `id:null` → `not_found`(이름 매칭 후보로 보내지 않음, 손님이 메뉴 다시 선택)
  - `v1_legacy`인 `id:null` 줄만 정확히 하나 일치하는 이름을 `legacy_matched`로 허용
- id 있는 줄은 선택 당시 분류 `cat`을 함께 보냄 → `id_mismatch`(다른 분류) 판정에 씀

### C-9. 엑셀 회차 고정 (Codex 9)
- (보) 엑셀 RPC는 요청 회차와 최신 회차의 `quote`(금액 포함)·`info`를 대조함. 사이 회차가 모두 `proceed`이고 원본이 같을 때만 최신으로 응답, 그 밖은 409 `stale`. `fp`만으로 비교하지 않음
- (보·홈) 가져오기 대상 줄이 정규명으로 보드 품목에 유일하게 대응하지 않으면(`qid:null`·이름 겹침) 금액 파일 생성을 차단
- (챗) snapshot에 `menu_version`(가격 버전)을 남김

### C-10. 증분 조회 (Codex 10) — 보드·홈페이지
- 증분 응답에 삭제 표식(또는 캐시 무효화 신호), 늦은 커밋을 놓치지 않는 커서 범위(커밋 순서 기준), 범위를 벗어나거나 주기 재동기화 때 **열린 모든 목록 페이지** 재조회

### C-11. 직원 확인(ack) (Codex 11) — 보드·홈페이지
- `ack`는 직원이 본 `p_expected_rev`와 현재 `rev`가 잠금 안에서 같을 때만 `change_pending`을 끔. 다르면 409 `conflict`, 배지 유지

### C-12. P2 정리
- 통계 → 목록 이동 때 `p_include_migrated` 전달(보·홈)
- 엑셀 M19는 `info.event.region_label`+`address`(홈 `9d70b42`에서 반영)
- `price_changed`: 제출 요청에 미리보기 때 받은 `menu_version`을 넣음 → 서버가 현재 버전과 다르면 `price_changed:true`(미리보기는 금액이 없으므로 버전으로만 비교)
- 기준 해시 표기는 이 문서 머리말로 통일

### C-13. 시험 추가(8장에 더함)
21. 두 탭 동시 첫 입력: 상담 1, 늦은 start 응답 무시
22. 거절된 첫 접수(stale·reprice·검사 실패): 상담·revision·outbox 0
23. 대화 턴 응답 유실 뒤 같은 키 재전송: 첫 결과 그대로, stale 아님
24. 고객 응답 전수 검사: 연락처 원문·info·diff 0, 관문 전 금액 칸 0(중첩 줄·vat 포함)
25. 정산 세대: 만료 작업자의 늦은 정산 무시, 실패 → pending(3회 상한) → held
26. 롤백 중 기존 case 변경 → 다시 켤 때 1회 반영, 문자 중복 0
27. `v2` id:null → not_found, `v1_legacy`만 이름 매칭
28. 엑셀: A→B→A 사이 가격 변경 → 409, `qid:null` 줄 → 생성 차단
29. 증분: 삭제·늦은 커밋·뒤쪽 페이지 복구 / ack 경쟁 409
