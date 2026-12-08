# 챗봇 → 보드 연동 계약: 상담 기록·직원 알림 상태 (#264, 보드 #133)

- 상태: 초안(챗봇 PR #264 기준). 보드는 이 문서에 적힌 칸만 읽는다 — 적히지 않은 칸을 추정해 쓰지 않는다
- 바뀌면 이 문서를 먼저 고치고 보드 담당에 알린다. 칸은 **추가만** 하고 기존 칸 이름·뜻은 바꾸지 않는다
- 저장 위치는 둘: ① `chat_logs`(이미 운영 중, 상담 내용) ② `staff_notices`(새 테이블, 직원 알림 발송 기록 — `docs/integrations/staff-notices.sql`, 미적용)
- 읽기 권한: 둘 다 승인된 보드 계정(`is_approved()`)만. 쓰기는 챗봇 서버만(키 확인 함수)

## 1. 칸 정의

| 항목 | 저장 위치 · 필드 | 타입 | 값 / 설명 |
|---|---|---|---|
| 상담 ID | `chat_logs.session_id`, `staff_notices.session_id` | text(8~64) | 대화형: 손님 브라우저 UUID. 간편 견적: `quick-…`. 알림톡 버튼 `?chat=<상담 ID>`와 같음(없으면 `all`) |
| 접수 종류 | `chat_logs.meta.tools[name='submit_lead'].delivery.kind` | text | `new`(신규) · `change`(변경 요청) · `update`(추가 정보) |
| 직원 알림 종류 | 같은 곳 `.delivery.notice`, `staff_notices.lead_kind` | text | `new` · `change` · `proceed`(진행 요청) |
| 변경 요청 식별자 | `chat_logs.meta.leadSnap.requestKey` | text(32, hex) | 변경 요청 문장 지문. 같은 값이면 같은 요청(중복) |
| 견적 식별자 | `chat_logs.meta.leadSnap.quoteKey` | text(32, hex) | 전달된 견적 지문. 바뀌면 견적이 바뀐 것 |
| 간편 견적 신청 키 | `chat_logs.meta.requestKey` (`meta.source='quick'`) | text | 같은 신청 재시도 묶음 |
| 상담 저장 상태 | `chat_logs` 행 존재 + `meta.leadState` | text | 행이 있으면 저장됨. `leadState`: `delivered`(알림 감) · `stored`(알림 실패, 시트에는 남음) · `pending`(알림·시트 실패 — 손님에겐 실패 안내) |
| 직원 알림 채널 | `delivery.channel`, `staff_notices.channel` | text | `alimtalk` · `lms` · `sms` (예전 값 `slack`·`already`도 남아 있을 수 있음) |
| 발송 요청 접수 여부 | `delivery.alert`, `staff_notices.accept_state` | text | delivery: `ok` · `unknown` · `fail` / staff_notices: `accepted` · `unknown` · `failed` |
| 최종 발송 상태 | `staff_notices.final_state` | text | `pending`(접수, 결과 대기) · `delivered`(수신 완료) · `failed` · `unknown`(결과 불명 — 담당자 확인) |
| 상태 코드 | `staff_notices.status_code` | text | 솔라피 코드(2000 접수 · 3000 통신사 접수 · 4000 수신 완료 · 그 밖 실패) |
| 실패 사유 | `staff_notices.fail_reason` | text(≤200) | 예: `balance_low`, `env_missing`, `board_link_missing`, `status_timeout`, `3104 카카오톡 미사용자` |
| 잔액 부족 | `staff_notices.balance_low` | boolean | true면 충전 필요(문자 대체도 실패함) |
| 문자 대체 발송 | `staff_notices.replaced`, `replaced_type` | boolean(null=모름), text | 알림톡 실패로 솔라피가 문자로 대신 보냄. 종류 `SMS`·`LMS` |
| 수신자 | `staff_notices.recipient_no` | smallint | 순번만(번호는 저장 안 함). `0` = 보내기 전 설정 오류 |
| 마지막 상태 확인 | `staff_notices.checked_at`, `updated_at`, `check_count` | timestamptz, int | 5분마다 자동 확인(최대 48회 ≈ 4시간 뒤 `unknown`으로 닫음) |
| 담당자 확인 필요 | `submit_lead.fields.needsCheck` | text[] | 손님이 안 말한 것·확인할 것. `fields.assumed`(챗봇이 기본으로 둔 값), `fields.multiSite`(다회 행사) |
| 실제 접수 견적 | `submit_lead.fields.computed` | object | 담당자에게 전달된 서버 계산 견적(`subtotal`·`items`·`costs` …). `fromPreviousQuote: true`면 이번 턴이 아니라 직전 견적 기준 |
| 비교 견적 | 같은 행 `meta.tools`에 `calculate_quote`만 있고 `submit_lead`가 없음 | — | 손님이 "견적도 보여주세요"로 본 참고 견적. **전달 안 됨** — 접수 견적으로 표시하지 않음 |
| 간편 견적 견적 | `meta.source='quick'`의 `tools[name='calculate_quote']` | object | `meta.verify='ok'`일 때만 서버 검증 견적. 그 밖은 "서버 미검증" |

## 2. 최신 상태 읽는 법
- 한 상담의 직원 알림 상태: `staff_notices`에서 `session_id = ?`를 `created_at desc`로 — 가장 최근 행이 최신 알림. 같은 알림의 결과가 바뀌면 같은 행이 갱신됨(`updated_at`)
- 상담 목록 표시(제안): 최근 알림 행 기준 `failed`·`unknown`·`balance_low`는 눈에 띄게(“알림 실패 — 직접 확인”), `pending`은 “발송 중”, `delivered`는 표시 없음
- `staff_notices` 행이 없는 접수: 예전(Slack 시절) 접수이거나 직원 알림 모드가 꺼진 상태 — `delivery.alert`로만 판단

## 3. 상태별 예시
```jsonc
// 정상: 알림톡 접수 → 5분 뒤 수신 완료
{ "session_id": "6f1c…", "lead_kind": "new", "channel": "alimtalk", "recipient_no": 1, "accept_state": "accepted", "final_state": "delivered", "status_code": "4000", "replaced": false, "check_count": 1 }
// 알림톡 실패 → 솔라피가 LMS로 대체 발송, 수신 완료
{ "lead_kind": "change", "channel": "alimtalk", "accept_state": "accepted", "final_state": "delivered", "status_code": "4000", "replaced": true, "replaced_type": "LMS" }
// 잔액 부족(발송 거절)
{ "lead_kind": "proceed", "channel": "lms", "accept_state": "failed", "final_state": "failed", "fail_reason": "balance_low", "balance_low": true }
// 응답 시간 초과(실제로 갔을 수 있음 — 다시 보내지 않음, 담당자 확인)
{ "lead_kind": "new", "channel": "alimtalk", "accept_state": "unknown", "final_state": "unknown", "fail_reason": "TimeoutError" }
// 설정 오류(보내기 전)
{ "lead_kind": "new", "channel": "alimtalk", "recipient_no": 0, "accept_state": "failed", "final_state": "failed", "fail_reason": "env_missing" }
```
```jsonc
// chat_logs.meta(assistant 행) 중 접수 부분
{ "leadState": "delivered", "leadSnap": { "quoteKey": "7ac6…", "requestKey": "…" },
  "tools": [ { "name": "calculate_quote", "status": "ok", "subtotal": 1090000, "items": [ … ] },
             { "name": "submit_lead", "status": "submitted",
               "delivery": { "alert": "ok", "channel": "alimtalk", "sheet": "ok", "kind": "change", "notice": "proceed", "messageIds": ["…"] },
               "fields": { "computed": { "subtotal": 1090000, "items": [ … ] }, "needsCheck": ["주소", "결제방식"], "assumed": ["배식 3시간"] } } ] }
```

## 4. 노출하지 않는 것
- 손님 화면(API 응답)에는 메시지 id·직원 수신 번호·솔라피 인증 정보·상태 코드를 넣지 않음. 간편 견적 응답은 `notice`(`accepted`·`unknown`·`failed`)만
- `staff_notices`에는 전화번호·알림 본문을 저장하지 않음. 메시지 id(`delivery.messageIds`, `staff_notices.message_id`)는 보드 내부 확인용 — 화면에 그대로 보여 줄 필요 없음
- 보드 → 챗봇 쓰기 없음(보드는 읽기만)

## 5. 보드 쪽에서 할 일(#133)
1. `?chat=<상담 ID>`(없으면 `all`)로 상담 상세 열기, 로그인 뒤 같은 상담으로 복귀, 카카오톡 인앱 브라우저 확인
2. 상담 목록·상세에 직원 알림 상태 표시(2장 기준)
3. `staff_notices` 테이블·함수 적용: 시험 DB → 검수 → 운영(사용자 승인)
