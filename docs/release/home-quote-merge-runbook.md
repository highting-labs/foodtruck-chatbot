# 견적 통합 개편(M1) 병합 런북 — 챗봇 저장소

사용자가 "병합해"라고 지시하면 이 순서대로 실행한다. 이 문서를 쓰는 시점까지 병합·운영 DB 변경·운영 배포·실제 문자는 하지 않았다.
보드·홈페이지 쪽 항목은 각 담당 세션이 확정한 값으로 채운다(아래 "저장소 간 순서").

## 1. 병합 대상
| 항목 | 값 |
|---|---|
| 최종 통합 PR | `feat/home-quote-m1-integration` → `dev` |
| 고정 SHA | **미확정 — 독립 재검수 4차 대기.** 챗봇 코드 후보 `04be928`(N5·N6 `bc6c9a2` + R1·R2 `0f85cc0` + 교차 검수 `ea68f5f` + 5차 F1 `9837ebc` + 6차 G1 `0cf5a70` + Codex C1~C6). 다른 계열 교차 검수 여부 결정 전까지 후보. 이전 후보 `eba6ef5`는 3차 HOLD(N5[P1]·N6[P2])라 사용하지 않음 — 그 뒤 런북 갱신 커밋만 PR 머리(문서만). 머리가 PR 본문의 고정 SHA가 아니면 병합하지 않는다 |
| 세 저장소 후보(확정 아님) | 12-18 독립 재검수 4차 대기: 보드 #295 `a5d3222`(3차 N3 해소) · 챗봇 #347 `04be928`(후보, Codex 교차 검수 수정 — 재확인 대기) · 홈페이지 #173 `56f1aac`, **#176** `dc4efd9`(독립, #148 없음 — 옛 #174는 닫힘). 12-17 값(afa4345·538205b·2589ac8·66c418e)은 폐기 |
| 포함 PR(검수 이력) | #339 C1 · #340 C3 · #341 C6 · #342 C2 · #343 C7 · #344 C4 · #345 C8 · #346 C5 — 통합 PR이 병합되면 GitHub가 각 PR을 병합됨으로 표시한다(head 커밋이 dev에 포함됨) |
| 제외 | #278(GPT 담당, 수정 금지), #312(공통 메뉴 계약, 출시 뒤 결정) |
| 충돌 | 통합 브랜치는 `origin/dev`(= main 8031cc8 내용)를 포함한다. 충돌 없음 |

## 2. 기능 스위치와 운영 배포 통제
- `dev` 병합은 미리보기 배포만 만든다. **`main` 병합 = Vercel 운영 자동 배포**다(Git 연동 기본값).
- 운영에는 `HOME_QUOTE_V2`가 없다 → 새 API(`/api/consult/*`, `/api/menus`, `/api/quote-preview`, `/api/quick-submit`)는 404, `/api/chat`의 sid 계약도 꺼짐, outbox 회수도 꺼짐(`HOME_QUOTE_OUTBOX` 없음 → V2를 따름).
  - 스위치가 꺼진 상태에서는 새 보드 RPC를 부르지 않는다(메뉴 읽기 `site_menus_read` 포함 — 꺼짐이면 공개 뷰만, GPT 최종 P1-5 수정 c5d5d9e) → 보드 DB 마이그레이션 전에 챗봇이 운영에 올라가도 기존 동작 그대로.
  - 기존 회귀 시험(스위치 꺼짐) 전부 통과가 근거.
- 운영에서 새 기능을 여는 것은 **병합과 별도 승인**: 스위치 켜기 = 아래 환경변수 추가 + 재배포.
- **스위치를 켜기 전 조건**: 운영 보드 DB에 `site_menus_read` 함수(보드 id·서비스 2행)가 들어가 있어야 함. 챗봇은 함수가 없으면 공개 뷰로 읽어 옛 경로는 그대로지만, 새 API의 메뉴 id가 비게 됨(`/api/menus`·간편 접수 불가).
- 메뉴 읽기: `CHAT_LOG_KEY`로 `rpc/site_menus_read`를 먼저 부르고, 없으면 공개 `site_menus` 뷰로 읽음(공개 뷰는 #93 보안 상태 유지 — 8칸, invoker, id 없음).

### 2-1. 병합 승인과 운영 배포 승인 분리 — 저장소별 현황(12-17 사용자 지시: 자동 배포 설정은 지금 바꾸지 않음)
| 저장소 | main 병합 시 | 분리 방법(택1, 각각 사용자 승인) | 지금 판단 |
|---|---|---|---|
| 보드 `foodtruck-board` | Vercel Git 연동이 운영 자동 배포 | (가) `vercel.json`의 `git.deploymentEnabled.main=false`를 #295에 포함 → 병합 커밋부터 자동 배포 안 됨, 승인 뒤 수동 배포·Promote / (나) Vercel 설정 변경 | **분리 안 됨(현재)** — 새 화면은 `chatcase_v2` 꺼짐이라 병합=배포여도 직원 화면 그대로. 운영 DB를 먼저 적용해야 함 |
| 챗봇 `foodtruck-chatbot` | 같은 구조(Vercel Git 연동 운영 자동 배포, Actions에는 시험만) | 보드와 같은 (가)·(나). (가)는 앞으로의 모든 main push가 자동 배포되지 않게 바뀌므로 평소 운영 방식 변경 | **분리 안 됨(현재)** — `HOME_QUOTE_V2` 없음이라 병합=배포여도 기존 동작 그대로(회귀 시험 근거). 되돌리기는 `vercel promote` |
| 홈페이지 `foodtruckhouse-rhymix` | self-hosted 실행기가 SFTP로 운영 적용(`deploy.yml`) | 저장소 변수 `DEPLOY_ON_PUSH=false`(#173에 워크플로 변경 포함, 변수 설정은 승인 항목) → main push는 계획만, 적용은 수동 실행 | 변수 설정 승인 시 분리 가능 |
- 결론: 보드·챗봇은 **"병합 = 운영 배포"를 최종 승인 항목에 명시**하고, 기능 노출은 스위치(보드 `chatcase_v2`, 챗봇 `HOME_QUOTE_V2`, 홈페이지 `quote_mode`)로 따로 승인한다. 분리를 원하면 (가)를 각 통합 PR에 넣는 것을 사용자가 결정.

## 3. 환경변수
| 이름 | 운영 지금 | 켤 때 | 비고 |
|---|---|---|---|
| `HOME_QUOTE_V2` | 없음(꺼짐) | `1` | 입구 스위치. 끄면 바로 옛 경로 |
| `HOME_QUOTE_OUTBOX` | 없음 | 비워 둠(V2 따름) | 홈페이지만 되돌릴 때 `on`으로 두고 V2만 끔(밀린 문자 회수 유지) |
| `HOME_QUOTE_ORIGINS` | 없음 | 홈페이지 정규 출처(쉼표 구분) | 값은 홈페이지 세션 확정값 |
| `CRON_SECRET` | 있음 | 그대로 | `/api/notice-status` 회수·지연 경보 |
| `BOARD_URL` · `CHAT_LOG_KEY` · `SUPABASE_URL` · `SUPABASE_ANON_KEY` | 있음 | 그대로 | |
| `CARD_IMAGE_ORIGIN` | 없음 | 비워 둠(기본 운영 주소) | |
| `OPS_ALERT` · `SMS_RELAY_*` · `SOLAPI_*` | 있음 | **바꾸지 않음** | 문자 경로·Lightsail 중계 유지 |

## 4. 운영 DB(보드 Supabase) — 보드 세션 확정 순서(보드 통합 PR #295)
보드가 가장 먼저 적용한다. 되돌리기는 6장(최초 설치 실패와 운영 롤백 구분)과 보드 `docs/chat-case-m1-release.md` 2장·7장.
1. `chat_case_v1` → fix1 ~ fix8 (fix6: site_menus 뷰 원복 검사·`site_menus_read`·서비스 87·88 / fix7: 메뉴·가격 판 `site_menus_version()`·`site_menus_read` version 칸·접수 reprice·verify_state 응답, GPT 최종 P1-1·P1-3 / fix8: 가격 미정만 있는 견적은 unverified(금액 불일치로 판정하지 않음))
2. `outbox_v1` → fix1
3. **챗봇** `docs/integrations/ops-alerts-outbox-stale.sql` (되돌리기 `ops-alerts-outbox-stale.rollback.sql`, 해당 행이 있으면 멈춤)
4. `outbox_stale_v1`
5. `retention_v1` → fix1 (cron 파일은 별도 승인)
6. `act_v1` → fix1 → fix2
7. `hp_v1`
8. `hp_read_v1` → fix1
9. `migrate_v1` → fix1 ~ fix3 (이관 실행은 별도 승인)
- 챗봇 스위치(새 API)는 1번 fix6 적용 뒤에만 켠다.

## 4-1. 세 저장소 병합 순서(보드 #295 · 챗봇 #347 · 홈페이지 #173 공동)
1. 보드 운영 DB 마이그레이션(4장 1~9) — 보드 세션 `docs/chat-case-m1-release.md`
2. 보드 #295 병합(`feat/chat-case-m1-integration` → main) — 병합 즉시 보드 Vercel 운영 자동 배포. 새 화면은 `chatcase_v2` 스위치(기본 꺼짐) 뒤라 직원 화면 그대로. 되돌리기는 Vercel Instant Rollback
3. 챗봇 #347 → dev → main(운영 자동 배포, 스위치 꺼짐 — 기존 동작 유지)
4. 홈페이지 #173 → #176 → dev → main(카페24 자동 반영, `quote_mode` 기본 board라 화면 그대로). #176은 #148 없이 독립(옛 #174 대체·닫힘)
5. 운영 스위치 켜기(별도 승인): 챗봇 `HOME_QUOTE_V2=1`·`HOME_QUOTE_ORIGINS=https://foodtruckhouse.com` → 홈페이지 `quote_mode` 전환
- 되돌리기(서비스 전환 뒤 운영): 홈페이지 `quote_mode=board`(즉시) → 챗봇 `HOME_QUOTE_V2` 제거(밀린 문자 회수만 남길 때 `HOME_QUOTE_OUTBOX=on`) → 코드 롤백(6장) → DB는 **표를 지우지 않음**: 보드 `db/chat_case_rollback_v1.sql`(발송 멈춤 `chat_case_outbox_stop` → 역동기화). 운영 상담이 있으면 파괴적 `*_down.sql`은 첫 블록에서 멈춤(보드 P1-4)
- 운영에서 홈페이지는 브라우저가 챗봇을 직접 부름(CORS). 홈페이지 중계(fth-api.php)는 미리보기·E2E 전용이라 운영에서는 꺼 둠

## 5. 실행 명령(사용자 "병합해" 이후)
```sh
# 0) 고정 SHA 확인
gh pr view <통합PR> -R highting-labs/foodtruck-chatbot --json headRefOid,mergeable,statusCheckRollup
# 1) dev 병합(미리보기만)
gh pr merge <통합PR> -R highting-labs/foodtruck-chatbot --merge --match-head-commit <고정SHA>
# 2) dev 미리보기 확인: node --test test/ (CI), /api/chat 옛 경로 응답, /api/menus 404(스위치 꺼짐)
# 3) 운영 반영: dev → main PR 생성·병합 = 운영 자동 배포(스위치 꺼짐 상태)
gh pr create -R highting-labs/foodtruck-chatbot --base main --head dev --title "🚀 release: 견적 통합 개편 M1(스위치 꺼짐)"
gh pr merge <릴리스PR> -R highting-labs/foodtruck-chatbot --merge
# 4) 운영 확인: 대표 견적 3건 금액(최소 미달·확정가·큰 행사 범위), 접수 문자 1건은 실무자 확인 범위에서만
```

## 6. 백업·롤백
- 코드 롤백(운영): 병합 직전 운영 배포 `dpl_4JVS1ZT9YDafBMyxrb4zNrvZjken`(main `8031cc8`, 12-16 18:27, Ready 확인)
  `vercel promote dpl_4JVS1ZT9YDafBMyxrb4zNrvZjken --scope wjddn123kr-s-projects`
- 기능만 끄기: `HOME_QUOTE_V2` 제거 후 재배포(코드 롤백 없이 옛 경로). 회수만 남기기: `HOME_QUOTE_OUTBOX=on`.
- DB(GPT 최종 P1-4, 보드 릴리스 문서 2장·7장): 두 경우를 나눈다.
  - 최초 설치 실패(운영 상담 0건): 각 `*_down.sql` 역순. 표를 지우는 down 4개는 `is_test=false` 상담이 있으면 시작부터 멈춤
  - 서비스 전환 뒤 운영 롤백: 새 표·상담·회차·문자 키를 지우지 않음. 발송 멈춤(`chat_case_outbox_stop`, 발송 중이면 거절·남은 대기는 held) → 역동기화(`chat_status`) → 다시 켤 때 forward_sync로 같은 상담이 이어짐
  - 챗봇 항목은 4장의 rollback SQL(해당 행이 있으면 멈춤).
- git: `dev`·`main`은 머지 커밋으로만 들어가므로 `git revert -m 1 <머지커밋>` PR로 되돌릴 수 있다(force push 안 함).

## 7. 사용자 승인이 남은 항목(병합 지시와 별개)
- 홈페이지 #148 의존 해소: #176이 #148 없이 #174를 대체(CI 통과, #174 닫음). #148은 이번 병합 대상 아님
- **병합 = 운영 배포(분리 안 됨)**: 보드 #295 main 병합과 챗봇 dev→main 병합은 즉시 운영 자동 배포(2-1). 분리하려면 2-1의 (가)·(나) 중 선택 승인
- 홈페이지 저장소 변수 `DEPLOY_ON_PUSH=false` 설정(병합·배포 분리)
- 운영 스위치 켜기: `HOME_QUOTE_V2=1`·`HOME_QUOTE_ORIGINS` 운영 환경변수 추가와 재배포
- 운영 보드 DB 마이그레이션 실행(보드 세션 순서)
- 보드 `quote_menus.pick_count` 채우기
- 홈페이지 운영 설정 `quote_mode`·HSTS·엑셀 양식 등(홈페이지 세션 목록)

## 8. 검증 근거(최종 보고에 SHA와 함께 갱신)
- CI `regression.yml`(Node 22·24·26) 통과, Vercel 미리보기 빌드 통과
- 전체 회귀 시험 통과(모델 없이 모의 도구 호출 포함: 공통 접수, 재전송·stale·충돌, 동시 접수, 오류 응답, 동의, 문의·다회·최소미달 경로, 기록 중복·가림, meta.case)
- 통합 미리보기(시험 DB) 연결 시험: 메뉴·미리보기·간편 접수·재전송·충돌·stale·변경·자격 폐기, 대화상담 모델 전 경로, 지연 경보·중복 방지
- 실제 모델 R1~R10: 시험장 세션 결과(#346) + P1 재시험(538205b, 모델 1회, 보드 대조 통과)
- GPT 최종(12-18) P1-1~5와 재검수 P1-01~03: 재현 시험이 수정 전 코드(ff1d612·ca6a060)에서 실패, 수정 뒤 통과. 시험 DB 실경로 가격 변경 재접수 양방향(3500↔3501) 통과
- 홈페이지 → 챗봇 → 보드 E2E: M5 시나리오 1~10·12 통과, 11 일부(새로고침 복원·다른 탭·조용한 복구). 보드 대조(회차·client_key·outbox·meta.case·음료 7종) 일치
- 오프라인 회귀 948/948(04be928), CI Node 22·24·26 — 최종 SHA 확정 때 갱신
- 미리보기 보호 우회 값: 시험 뒤 revoke 완료(같은 값 302 확인), 노출 0건
- X3·X4·X5와 간편 저장 실패 (i)(ii): 홈페이지 격리 컨테이너(인터넷 없음, 모의 문자 수신기)에서 통과 — 문자 중복 0, 실제 발송 0. X4 단계는 6장 운영 롤백 절차와 대조(보드)
- 대화상담 저장 실패 (i)(ii): 홈페이지 QA(실제 모델, 문자 꺼짐) 통과 — 중복 접수 0, (ii) 재전송 답 행 1줄(c7e1fa9)
- 보드 down·up 전체 실행 시험(P1-04): 사용자가 시험 DB에서 실행, `FULL_OK head=a5d3222 guard=4/4 down 10→1 ok, up 1→10 ok, 객체 차이 0`(down 4종 begin…commit 감쌈, 독립 재검수 N3)
- 7-2 전체 되돌림: 보드·홈페이지 격리(챗봇 c7e1fa9) 실연 통과 — 멈춘 동안 회차 알림은 held로 안 나가고 재전환 뒤 회차만 발송
