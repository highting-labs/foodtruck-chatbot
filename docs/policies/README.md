# 운영 정책·가격 기준 지도

이 문서는 **값을 적지 않는다.** 각 정책의 원본이 어디 있고 어떻게 고치는지만 적는다(값을 여기에 베끼면 원본과 어긋남).
확인되지 않은 정책은 코드·프롬프트에 새로 만들지 않고, PR 본문 "확인되지 않은 운영 정책" 칸과 이슈로 남긴다.

| 정책 | 원본(여기만 고침) | 읽는 곳 | 고치는 법 |
|---|---|---|---|
| 메뉴·단가·출장비·기타비용(발전기·X배너·실내부스 등) | 행사 보드 견적 메뉴판(Supabase `quote_menus`) | `src/menu/menu-source.js` → 챗봇·빠른 견적 | 보드 화면에서 수정(5분 안에 반영). 저장소에 금액을 적지 않음 |
| 보드 연결 실패 때 쓰는 사본 | `src/menu/menu-snapshot.json` | `src/menu/menu-source.js` | 보드 값으로 다시 받아 갱신(손으로 값 고치지 않음) |
| 챗봇이 소개·견적하는 기본 메뉴 목록 | `src/menu/basic-menu.js` `BASIC_MENU`(사무실 확정 엑셀) | 챗봇 | 엑셀이 바뀌면 같이 바꿈 |
| 보드 가격 임시 덮어쓰기 | `src/menu/basic-menu.js` `PRICE_OVERRIDE` | 챗봇 | 보드 가격을 고치면 지움 |
| 계산 기준(기본 시간·최소 주문·큰 행사·부가세·할인 검토) | `src/quote/quote-calc.js` `RULES` | 빠른 견적(브라우저)·챗봇 공용 | 대표 결정이 있을 때만, 결정일을 주석에 |
| 지역 → 출장비 권역, 행사장 → 도시 | `src/quote/quote-engine.js` `REGION_KEYWORDS`·`VENUE_CITY` | 챗봇 | 근거 자료(실제 행사장 주소)가 있을 때만 추가 |
| 문의 유형(케이터링·일반판매·렌탈·밥차 등)과 유형별 질문 | `src/inquiry/inquiry.js` | 챗봇 | 유형별 비용은 정해진 것이 없어 담당자 확인으로만 |
| 상담 말투·안내 규칙·FAQ(우천·현수막·장소 허가 등) | `src/knowledge/knowledge.js`(시스템 프롬프트) | 챗봇 | 규칙은 주제별 한 곳에. 금액은 적지 않고 메뉴판을 따르게 |
| 접수 알림 형식(Slack) | `api/chat.js` `handleLead`(4단계에서 `src/notification/`) | 담당자 | 형식 바꾸면 `test/lead-flow.test.js`·`qa*.test.js` 같이 |
| 장애 알림·문자 발송 여부 | 환경변수 `SLACK_WEBHOOK_*`, `LEAD_SMS_ENABLED` | `src/notification/slack-alert.js`, `src/notification/lead-notify.js` | Vercel 환경변수 |
| 호출 제한 | `src/utils/rate-limit.js`, 환경변수 `RL_*`·`CHAT_MAX_TURNS` | 챗봇·접수 | 환경변수 |

## 알려진 중복(정리 대상 — `docs/architecture/restructure-plan.md` §5)
- `src/knowledge/knowledge.js`·`api/chat.js` 안의 금액 직접 표기(안내 문구용). 보드 값과 어긋날 수 있어 줄마다 확인 필요.
- `seasonNote()`가 `src/quote/quote-engine.js`·`src/menu/menu-source.js` 두 곳.

## 확인 대기 운영 정책(값을 만들지 않은 것)
- 실내부스 적용 단위(부스 수·행사 일수), 실내 사례 사진, 차종별 규격, 경사·진입 높이 기준, 실내 발전기 가능 여부 — PR #138
