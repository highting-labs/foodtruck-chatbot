# 견적 통합 개편 M1 작업 분할·의존 관계 (초안, 12-17)

- 기준 계약: 챗봇 M0 `docs/architecture/home-quote-m0-contracts.md`, 보드 #278 `docs/chat-case-contract.md`, 홈페이지 #162 M0 문서. 커밋 고정은 Codex 통합 검수 때 함
- 착수 조건: GPT 최종 GO. 그 전에는 격리 시험 준비만 함
- 공통 금지: 운영 DB 변경, main 병합, 운영 배포, 실제 문자. 시험 DB(`foodtruck-board-test`)·미리보기 배포·모의 문자만 씀
- 원칙: 세 세션이 서로 기다리지 않도록 **계약 고정 → 각자 모의(mock)로 개발 → 통합 시험** 순서로 함

## 1. 세션별 담당

| 세션 | 저장소·브랜치 | 작업 | 끝 기준 |
|---|---|---|---|
| 보드 | foodtruck-board, `feat/chat-case-*` → dev | B1 표·RPC·RLS(`chat_cases`·revisions·submits·outbox·resume(draft/active)·case_sessions), B2 `chat_case_submit`(한 거래: 자격·생성·멱등·rev·outbox), B3 `chat_outbox_claim`·결과 기록, B4 직원 처리 CAS·목록·통계(kind/via, is_test 제외), B5 이관 SQL(T0·증분·대조·되돌리기), B6 보존 cron(1년·draft 24시간) | 시험 DB에 적용, RPC 단위 시험(동시 2회·stale·멱등 충돌·draft→active), 이관 대조 0 차이 |
| 챗봇 | foodtruck-chatbot, `feat/home-quote-*` → dev | C1 `/api/consult/start`·current·revoke(자격·Origin·no-store), C2 snapshot 계산(qid·정규명·vat 반올림·info), C3 `/api/menus`(unit·group·pick_count·regions, 출장비·기타비용 id 보존), C4 `/api/quote-preview`(금액 없음)·`/api/quick-submit`, C5 `/api/chat` 접수를 `chat_case_submit`으로(expected_rev, 동의, 입구 가림), C6 outbox 처리 + `api/notice-status`에 회수 단계, C7 `meta.card` 저장, C8 기능 스위치(옛 경로 유지) | `node --check`·`node --test` 전체, 대표 3케이스 금액 불변, 계약 시험 8장 2·3·6·16~20을 모의 보드로 통과 |
| 홈페이지 | foodtruckhouse-rhymix, `feat/quote-*` → dev | H1 http·www 301 + HSTS, H2 간편견적 화면(start 선호출·`fth_consult_v1`·pending·stale 선택·날짜/가스 미정·동의), H3 메뉴 담기(menus·group·pick_count), H4 대화 연결(sid+token·expected_rev), H5 매니저 화면(5 탭·경로 필터·통계·상세 카드 v1·"문자 확인 필요"), H6 엑셀(R6, 양식 R7은 승인 뒤) | 시험 서버에서 모의 챗봇 API로 화면 시험, R11 권한·CSRF 시험 |

- 보드 세부안: 보드 PR #278 `docs/chat-case-m1-plan.md`(07e0cb9)는 B1~B11로 더 잘게 나눔. 세션 사이 소통은 이 문서 번호(B1~B6)를 씀
  - 대응(이 문서 → 보드 세부안): B1→B1, B2→B2+B5(재개 자격), B3→B4, B4→B3+B6+B7, B5→B9, B6→B8. 보드 세부안에만 있는 것: B10 보드 화면 전환, B11 부하·통합 시험

## 2. 의존 관계

```
계약 고정(Codex 검수 커밋)
 ├─ 보드 B1~B3 ──────────────┐
 ├─ 챗봇 C1~C8 (보드 모의) ──┼─→ 챗봇 ↔ 보드 연결 시험(시험 DB) ─┐
 └─ 홈페이지 H1~H6 (챗봇 모의) ─────────────────────────────────┴─→ M5 통합 시험 → 사용자 승인 → 단계적 공개
```

| 앞 작업 | 뒤 작업 | 기다리는 것 | 기다리지 않게 하는 방법 |
|---|---|---|---|
| 보드 B1~B2 | 챗봇 C4·C5 실제 연결 | RPC 이름·인자·오류 코드 | 보드 계약 §3을 그대로 옮긴 모의 RPC(챗봇 `test/`)로 먼저 개발 |
| 챗봇 C1·C3·C4 | 홈페이지 H2·H3 실제 연결 | API 응답 형식 | M0 §2 예시 응답으로 만든 모의 서버(홈페이지 시험용 JSON) |
| 보드 B4 | 홈페이지 H5 | 목록·통계 RPC | 보드 계약 §4 예시 데이터로 화면 먼저 |
| 챗봇 C2·C7 | 홈페이지 H5 상세·H6 엑셀 | snapshot·card 형식 | M0 §2-3-2 형식 고정, 시험 DB에 예시 행 |
| 보드 B5 | 공개 전 이관 | T0 결정 | 사용자 승인 때 정함 |

## 3. 순서·검토 지점
1. GPT 최종 GO → 세 세션에 이 표를 보냄(각 세션은 자기 줄만 착수)
2. 각자 dev 대상 draft PR. 계약 변경이 필요하면 코드 전에 해당 계약 문서 PR을 먼저 고치고 다른 두 세션에 알림(설계 반복은 실제 차단 결함일 때만)
3. 보드 B1~B3 + 챗봇 C1~C6 끝 → 시험 DB 연결 시험
4. 홈페이지 H1~H5 끝 → M5 통합 시험(M0 8장 1~20)
5. 통과 → 사용자에게 운영 DB 적용·배포 승인 요청(E5 전 개인정보 방침 개정 H-D16 필요)
