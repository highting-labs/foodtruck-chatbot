# 운영 정책·가격 기준 지도

이 문서는 **값을 적지 않는다.** 각 정책의 원본이 어디 있고 어떻게 고치는지만 적는다(값을 여기에 베끼면 원본과 어긋남).
확인되지 않은 정책은 코드·프롬프트에 새로 만들지 않고, PR 본문 "확인되지 않은 운영 정책" 칸과 이슈로 남긴다.
실무 피드백으로 정한 정책별 상태(확정·확인 대기·자료 대기)는 [status.md](status.md).

| 정책 | 원본(여기만 고침) | 읽는 곳 | 고치는 법 |
|---|---|---|---|
| 메뉴·단가·출장비·기타비용(발전기·X배너·실내부스 등) | 행사 보드 견적 메뉴판(Supabase `quote_menus`) | `src/menu/menu-source.js` → 챗봇·빠른 견적 | 보드 화면에서 수정(5분 안에 반영). 저장소에 금액을 적지 않음 |
| 보드 연결 실패 때 쓰는 사본 | `src/menu/menu-snapshot.json` | `src/menu/menu-source.js` | 보드 값으로 다시 받아 갱신(손으로 값 고치지 않음) |
| 챗봇이 소개·견적하는 기본 메뉴 목록 | `src/menu/basic-menu.js` `BASIC_MENU`(사무실 확정 엑셀) | 챗봇 | 엑셀이 바뀌면 같이 바꿈 |
| 보드 가격 임시 덮어쓰기 | `src/menu/basic-menu.js` `PRICE_OVERRIDE` | 챗봇 | 보드 가격을 고치면 지움 |
| 계산 기준(기본 시간·최소 주문·큰 행사·부가세·할인 검토) | `src/quote/quote-calc.js` `RULES` | 빠른 견적(브라우저)·챗봇 공용 | 대표 결정이 있을 때만, 결정일을 주석에 |
| 지역 → 출장비 권역, 행사장 → 도시 | `src/quote/quote-engine.js` `REGION_KEYWORDS`·`VENUE_CITY` | 챗봇 | 근거 자료(실제 행사장 주소)가 있을 때만 추가 |
| 문의 유형(케이터링·일반판매·렌탈·밥차 등)과 유형별 질문 | `src/inquiry/inquiry.js` | 챗봇 | 일반판매·밥차 비용은 정해진 것이 없어 담당자 확인으로만 |
| 기업 렌탈 비용·랩핑 비용·문의 기한(12-02 실무 확정) | `src/inquiry/inquiry.js` `WRAP_RENTAL` — 계산하지 않고 안내만 해서 보드 메뉴판 밖, 여기 한 곳 | 챗봇(행사·기업 렌탈 상담) | 실무 결정이 바뀌면 이 값만 고침 |
| 트럭 규격·실내 확인 항목 | `src/chat/site-checks.js` `TRUCK_SPEC`·`INDOOR_CHECK` | 챗봇 답·모델 안내·접수 알림 | `src/knowledge/knowledge.js`의 같은 주제 규칙도 함께 |
| 급건(오늘·내일·모레) 안내 | `src/utils/urgent-event.js` | 챗봇 | 문구 바꾸면 `test/urgent-event.test.js` 같이 |
| 상담 말투·안내 규칙·FAQ(우천·현수막·장소 허가 등) | `src/knowledge/knowledge.js`(시스템 프롬프트) | 챗봇 | 규칙은 주제별 한 곳에. 금액은 적지 않고 메뉴판을 따르게 |
| 접수 알림 형식(Slack) | `api/chat.js` `handleLead`(4단계에서 `src/notification/`) | 담당자 | 형식 바꾸면 `test/lead-flow.test.js`·`qa*.test.js` 같이 |
| 장애 알림·문자 발송 여부 | 환경변수 `SLACK_WEBHOOK_*`, `LEAD_SMS_ENABLED` | `src/notification/slack-alert.js`, `src/notification/lead-notify.js` | Vercel 환경변수 |
| 호출 제한 | `src/utils/rate-limit.js`, 환경변수 `RL_*`·`CHAT_MAX_TURNS` | 챗봇·접수 | 환경변수 |

## 알려진 중복(정리 대상 — `docs/architecture/restructure-plan.md` §5)
- 금액 직접 표기: 12-02 정리. 최소 주문·할인 기준은 `RULES`에서, 출력물 1장 가격은 보드 메뉴판에서 받아 `knowledgeText()`가 채움. 남은 숫자는 답 모양을 보여 주는 예시("츄러스 3,000원 × 50인분" 등)와 손님 말 예시뿐이고, 기업 렌탈 비용은 `WRAP_RENTAL` 한 곳(위 표).
- `seasonNote()`(계절 구성 고르기): 서버는 `src/menu/menu-source.js` 한 곳(12-02 정리). 브라우저 빠른 견적은 `index.html`에 같은 규칙의 사본이 있음(브라우저는 서버 모듈을 못 읽음) — 하절기 기간을 바꾸면 두 곳 같이.

## 확인 대기 운영 정책(값을 만들지 않은 것)
- 목록은 [status.md](status.md) "확인 대기"·"자료 대기". 그 밖에 차종별 규격, 경사 각도·진입 높이 기준 — PR #138
