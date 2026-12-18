-- ops_alerts 종류에 'outbox_stale' 추가 (견적 통합 개편 M1 C8)
-- 보드 chat_outbox_stale_claim(보드 db/chat_case_outbox_stale_v1.sql)이 처리 안 된 접수 알림(outbox) 경보를 이 표에 기록함
-- 적용: 시험 DB 12-17(사용자 승인). 운영 DB는 M1 운영 반영 승인 때 함께 적용
alter table public.ops_alerts drop constraint if exists ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('error','store','lead_fail','outbox_stale'));
