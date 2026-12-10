# 챗봇 → 보드 연동 계약: 상담 기록·직원 알림 상태 (#264, 보드 #133·#137)

- 상태: **보드 확정(12-09, 보드 PR #151·#152 — 판정표 2-1장·홈페이지 sms 값)**. 챗봇 PR #264 기준, 12-09 문자 전용·GPT 재검수 7543250368 반영). 보드 #130·홈페이지 #145가 **같은 판정 규칙(2-1장)** 을 쓴다. 보드는 이 문서에 적힌 칸만 읽는다 — 적히지 않은 칸을 추정해 쓰지 않는다
- 바뀌면 이 문서를 먼저 고치고 보드 담당에 알린다. 칸은 **추가만** 하고 기존 칸 이름·뜻은 바꾸지 않는다
- 저장 위치는 둘: ① `chat_logs`(이미 운영 중, 상담 내용) ② `staff_notices`(새 테이블, 직원 알림 발송 기록 — `docs/integrations/staff-notices.sql`, 미적용)
- 읽기 권한: 보드 #137에서 확정하는 **상담 열람 권한(office)** 과 같은 조건. `staff_notices`도 `chat_logs`와 같은 함수로 읽기를 막는다(`public.can_view_chat()`, 보드 #137 확정 12-09 — RLS로 숨은 행은 "행 없음"과 구분되지 않으므로 반드시 chat_logs와 같은 함수). 승인 계정 전체(`is_approved()`)로 열지 않는다. 쓰기는 챗봇 서버만(키 확인 함수)
- 12-09 결정: 직원 상담 알림은 **SOLAPI 문자(SMS/LMS) 전용**, 수신자 **1명**. 카카오 알림톡은 보류(코드는 꺼진 채 보존)

## 1. 칸 정의

| 항목 | 저장 위치 · 필드 | 타입 | 값 / 설명 |
|---|---|---|---|
| 상담 ID | `chat_logs.session_id`, `staff_notices.session_id` | text(8~64) | **개인정보 없는 불투명 소문자 UUID, 챗봇 서버가 발급**(계약 v2, `src/chat/session-id.js`, 보드 #152·#279): 대화형 `^[0-9a-f]{8}-…-[0-9a-f]{12}$`, 간편 견적 `quick-`+UUID(형식은 v1과 같음 — 보드 변경 없음). 새 id는 서버가 무작위로 만들고, 화면은 서버 서명 표만 들고 다님. 서명 없는 값(전화번호 모양·UUID 모양 포함)은 서버 비밀값 UUID로 바꿔 저장(원래 글자 저장 안 함). 예외: 배포 전 서버가 봉인·영수증을 내준 UUID(배포 전 상담)는 그대로 이어 씀. 서버 비밀값이 없으면 상담 id 없이 저장·문자 선점 안 함(간편 견적은 503). **보장 구분(#279 재검수)**: v2 배포 뒤 처음 기록된 상담 id = 서버 생성(무작위 또는 비밀값 UUID) → 개인정보 없음 보장. v2 배포 전에 처음 기록된 상담 id = 배포 전 서버가 받은 값을 이어 쓴 것(존재 증명일 뿐, 개인정보 없음 보장 아님). **출처 표시**: v2 서버는 그 상담의 모든 기록 줄(손님 말·답·견적·접수·중복 접수) `chat_logs.meta.sidSource`에 `'server'`(v2 서버가 무작위·비밀값으로 만든 id) 또는 `'carried'`(배포 전 id를 이어받음)를 남김. 표시 없는 줄 = 배포 전 기록. 출처는 표·상태 봉인에 id와 함께 서명돼 바꿔 끼울 수 없음. 'carried' 상담은 같은 화면에서 계속·재접수해도 'carried'. 새 대화·'새 견적으로 다시 신청'은 새 'server' id. 홈페이지 공개 조회(보드 #152, 사용자 결정 12-10)는 그 상담의 가장 이른 기록 줄이 'server'인 상담만. 문자 속 바로가기 `?chat=<상담 ID>`와 같음(없으면 `all`). 12-10 이전 기록에는 UUID가 아닌 시험 id가 남아 있을 수 있음 |
| 접수 종류 | `chat_logs.meta.tools[name='submit_lead'].delivery.kind` | text | `new`(신규) · `change`(변경 요청) · `update`(추가 정보) |
| 직원 알림 종류 | 같은 곳 `.delivery.notice`, `staff_notices.lead_kind` | text | `new` · `change` · `proceed`(진행 요청) |
| 변경 요청 식별자 | `chat_logs.meta.leadSnap.requestKey` | text(32, hex) | 변경 요청 문장 지문. 같은 값이면 같은 요청(중복) |
| 견적 식별자 | `chat_logs.meta.leadSnap.quoteKey` | text(32, hex) | 전달된 견적 지문. 바뀌면 견적이 바뀐 것 |
| 간편 견적 신청 키 | `chat_logs.meta.requestKey` (`meta.source='quick'`) | text | 같은 신청 재시도 묶음 |
| 상담 저장 상태 | `chat_logs` 행 존재 + `meta.leadState` | text | 행이 있으면 저장됨. `leadState`는 **챗봇 내부 재발송 판단용**(`delivered`=알림 발송 요청이 접수됐거나 불명이라 다시 안 보냄) — 담당자가 받았다는 뜻이 아님. 수신 여부는 `staff_notices.final_state`로만 |
| 문자 이벤트 키(대화형) | `delivery.noticeKey` | text(40, hex) | `staff_notices.event_key`와 같은 값 — 같은 신규·변경·진행 이벤트를 두 테이블에서 잇는 키(12-09 추가) |
| 문자 상태(대화형) | `delivery.noticeState` | text | 접수 당시 결과(참고용): `accepted` · `unknown` · `failed` · `held`(선점 확인 못 해 **보내지 않음** — 보통 `staff_notices` 행 없음. 선점 응답만 유실됐으면 `sending` 행이 남아 10분 뒤 `unknown`으로 닫힘) · `already`(재시도라 다시 안 보냄 — 상태는 `noticeKey`로 `staff_notices`에서). 표시는 2-1장 판정을 따름 |
| 문자 이벤트 키(간편 견적) | `chat_logs.meta.noticeKey` (`meta.source='quick'`) | text(40, hex) | 직원 문자 모드에서 **문자 보내기 전에** 상담 기록과 함께 저장(12-09 추가). `staff_notices.event_key`와 같은 값. 이 칸이 없는 간편 견적 = 예전(Slack 시절) 기록 |
| 직원 알림 채널 | `delivery.channel`, `staff_notices.channel` | text | `sms` · `lms`(90바이트 기준 자동). 보존값 `alimtalk`, 예전 값 `slack`·`already` |
| 알림 이벤트 | `staff_notices.event_key` | text(40, hex) | 같은 접수 이벤트(상담 ID·종류·알림 내용 지문, 간편 견적은 신청 키). 같은 값이면 같은 알림 |
| 발송 요청 접수 여부 | `delivery.alert`, `staff_notices.accept_state` | text | delivery: `ok` · `unknown` · `fail` / staff_notices: `sending`(보내는 중) · `accepted`(솔라피 접수 — **수신 아님**) · `unknown`(불명, 다시 안 보냄) · `failed`(거절) |
| 최종 발송 상태 | `staff_notices.final_state` | text | `pending`(결과 대기) · `delivered`(4000 수신 완료) · `failed` · `unknown`(결과 불명 — 담당자 확인) |
| 상태 코드 | `staff_notices.status_code` | text | 솔라피 코드(2000 접수 · 3000 통신사 접수 · 4000 수신 완료 · 그 밖 실패) |
| 실패 사유 | `staff_notices.fail_reason` | text(≤200) | 예: `balance_low`, `env_missing`, `status_timeout`(4시간 결과 없음), `send_interrupted`(보내다 멈춤), `status_stale_3d`(3일 방치), `unparsed_response` |
| 잔액 부족 | `staff_notices.balance_low` | boolean | true면 충전 필요 |
| 문자 대체 발송 | `staff_notices.replaced`, `replaced_type` | boolean, text | 알림톡 보존용. 문자 전용에선 비어 있음 |
| 수신자 | `staff_notices.recipient_no` | smallint | 지금은 항상 `1`(1명). `0` = 보내기 전 설정 오류 |
| 마지막 상태 확인 | `staff_notices.checked_at`, `updated_at`, `check_count` | timestamptz, int | 5분마다 자동 확인(최대 48회 ≈ 4시간 뒤 `unknown`). 3일 넘은 `pending`도 `unknown`으로 닫음 |
| 담당자 확인 필요 | `submit_lead.fields.needsCheck` | text[] | 손님이 안 말한 것·확인할 것. `fields.assumed`(챗봇이 기본으로 둔 값), `fields.multiSite`(다회 행사) |
| 실제 접수 견적 | `submit_lead.fields.computed` | object | 담당자에게 접수된 서버 계산 견적(`subtotal`·`items`·`costs` …). `fromPreviousQuote: true`면 직전 견적 기준 |
| 비교 견적 | 같은 행 `meta.tools`에 `calculate_quote`만 있고 `submit_lead`가 없음 | — | 손님이 "견적도 보여주세요"로 본 참고 견적. **접수 안 됨** — 접수 견적으로 표시하지 않음 |
| 간편 견적 견적 | `meta.source='quick'`의 `tools[name='calculate_quote']` | object | 견적 줄(`calculate_quote`가 있는 줄)의 `meta.verify='verified'`일 때만 서버 검증 견적. `mismatch`는 서버가 다시 계산했지만 화면 금액과 달라 "확인 필요", `review`·`unverifiable`·`consult`는 "서버 미검증". `extra`는 추가 정보(날짜·주소·결제) 줄 표시라 금액 검증과 무관 — 검증 판정은 마지막 줄이 아니라 마지막 견적 줄로 함 |

## 2. 최신 상태 읽는 법
- 한 상담의 직원 알림: `staff_notices`에서 `session_id = ?`의 행을 `event_key`별로 묶어 각 이벤트(신규·변경·진행)의 상태를 봄. **최신 한 행만 보면 앞선 이벤트의 실패를 놓침** — 상담 목록에는 이벤트 중 하나라도 `failed`·`unknown`이면 그 표시를 우선
- 수신자는 1명이라 이벤트당 행 1개(설정 오류 기록 `recipient_no=0` 제외). 수신자를 늘리려면 이 문서부터 고치고 이벤트별 집계(전부 수신·일부 실패)를 정한 뒤에
- 상담 목록 표시(제안): `failed`·`unknown`·`balance_low`는 눈에 띄게(“알림 실패 — 직접 확인”), `sending`·`pending`은 “발송 중”, `delivered`는 “문자 수신 확인”
- `staff_notices` 행이 없는 접수는 2-1장 판정표로 표시(문자 키가 있으면 "문자 미확인 — 직접 확인", 없으면 예전 기록)
- 간편 견적은 상담 기록을 문자보다 먼저 저장하므로 문자 결과가 `chat_logs`에 없음 → `meta.noticeKey`로 `staff_notices.event_key`를 잇는다

## 2-1. 접수 판정과 문자 상태 판정(보드 #130·홈페이지 #145 공통, 12-09)

### 접수 판정 — 무엇이 "접수된 상담"인가
- `chat_logs` 행이 있다고 접수가 아님(접수 전 대화·비교 견적·연락처 거절도 행이 남음)
- **대화형**: `meta.tools`에 `name='submit_lead'` 이고 `status`가 `submitted` 또는 `received`인 항목이 있는 상담. `received`는 "접수됐지만 담당자 알림 실패"
  - 그 밖의 `status`(`not_sent`, `need_recalc`, `skipped_milk_question`, 연락처 거절 사유 등)는 **미접수**
  - `duplicate: true`는 같은 접수의 재기록 — 새 접수로 세지 않음
- **간편 견적**: `meta.source='quick'` 행의 `tools`에 `submit_lead`(`status='submitted'`)가 있는 상담
- 접수된 상담은 문자 결과와 상관없이 **반드시 목록에 표시**(문자 상태로 거르지 않음)

### 문자 상태 판정 — 접수 이벤트마다
| 문자 키(대화형 `delivery.noticeKey` / 간편 `meta.noticeKey`) | `staff_notices`(`event_key` = 키) | 표시 |
|---|---|---|
| 없음 | — | 예전 기록: `delivery.alert`·`channel`(예: `slack`)대로 "이전 방식 알림" |
| 있음 | 행 있음 | 2장 규칙(`failed`·`unknown`·`balance_low` → "알림 실패 — 직접 확인", `sending`·`pending` → "발송 중", `delivered` → "문자 수신 확인") |
| 있음 | 행 없음 | **"문자 미확인 — 직접 확인"** (보류 `held`, DB 기록 실패, DB 미적용 등) |
- 대화형 `delivery.noticeState`는 접수 당시 참고값. 표시는 위 표가 우선(`held`여도 행이 생겼을 수 있음)
- 읽기 권한이 없어 `staff_notices`를 못 읽으면 "행 없음"으로 보지 말고 "문자 상태 확인 불가"로 표시

### 데이터 보존·식별자
- 챗봇은 `chat_logs`의 기존 칸 이름·뜻을 바꾸거나 지우지 않고 칸을 **추가만** 한다. 예전 접수(Slack 시절)도 같은 목록에 그대로 나와야 함
- 상담 = `session_id` / 같은 상담 안의 접수 이벤트(신규·변경·진행) = `staff_notices.event_key`(= 문자 키) / 변경 요청 중복 = `leadSnap.requestKey` / 간편 견적 재시도 묶음 = `meta.requestKey`

## 3. 상태별 예시
```jsonc
// 정상: 문자 접수 → 5분 뒤 수신 완료
{ "session_id": "6f1c…", "event_key": "3a9e…", "lead_kind": "new", "channel": "lms", "recipient_no": 1, "accept_state": "accepted", "final_state": "delivered", "status_code": "4000", "check_count": 1 }
// 접수됐지만 3일 동안 결과가 없음
{ "lead_kind": "change", "channel": "lms", "accept_state": "accepted", "final_state": "unknown", "status_code": "3000", "fail_reason": "status_stale_3d" }
// 잔액 부족(발송 거절)
{ "lead_kind": "proceed", "channel": "lms", "accept_state": "failed", "final_state": "failed", "fail_reason": "balance_low", "balance_low": true }
// 응답 시간 초과(실제로 갔을 수 있음 — 다시 보내지 않음, 담당자 확인)
{ "lead_kind": "new", "channel": "lms", "accept_state": "unknown", "final_state": "unknown", "fail_reason": "TimeoutError" }
// 설정 오류(보내기 전)
{ "lead_kind": "new", "channel": "lms", "recipient_no": 0, "accept_state": "failed", "final_state": "failed", "fail_reason": "env_missing" }
```
```jsonc
// chat_logs.meta(assistant 행) 중 접수 부분
{ "leadState": "delivered", "leadSnap": { "quoteKey": "7ac6…", "requestKey": "…" },
  "tools": [ { "name": "calculate_quote", "status": "ok", "subtotal": 1090000, "items": [ … ] },
             { "name": "submit_lead", "status": "submitted",
               "delivery": { "alert": "ok", "channel": "lms", "sheet": "ok", "kind": "change", "notice": "proceed", "messageIds": ["…"] },
               "fields": { "computed": { "subtotal": 1090000, "items": [ … ] }, "needsCheck": ["주소", "결제방식"], "assumed": ["배식 3시간"] } } ] }
```

## 4. 손님에게 보이는 것
- 직원 문자 모드에서 손님 표시는 "접수 완료 — 담당자가 확인 후 연락드려요"(대화형), "견적 요청이 접수됐어요"(간편 견적). "담당자에게 전달됐어요"는 쓰지 않음(문자 접수 ≠ 수신)
- 보드 저장이 실패하면 문자가 접수됐어도 손님에겐 실패 안내(간편 견적 502 `board_failed`). 다시 보내면 문자는 다시 가지 않고 보드만 다시 저장
- API 응답에는 메시지 id·직원 수신 번호·솔라피 인증 정보·상태 코드를 넣지 않음. 간편 견적 응답은 `channel: "staff"`와 `notice`(`accepted`·`unknown`·`failed`·`held`)만

## 5. 노출하지 않는 것
- `staff_notices`에는 전화번호·알림 본문을 저장하지 않음. 메시지 id는 보드 내부 확인용
- 보드 → 챗봇 쓰기 없음(보드는 읽기만)

## 6. 보드 쪽에서 할 일(#133·#137)
1. `?chat=<상담 ID>`(없으면 `all`)로 상담 상세 열기, 로그인 뒤 같은 상담으로 복귀, 휴대폰 문자 앱 링크로 열기 확인
2. 상담 목록·상세에 직원 알림 상태 표시(2장 기준, 이벤트별)
3. 권한 함수 `public.can_view_chat()`(확정, SQL 반영) → 시험 DB 적용·경합 시험 → 운영(사용자 승인)
