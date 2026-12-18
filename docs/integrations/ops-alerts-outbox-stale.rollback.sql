-- 되돌리기: ops-alerts-outbox-stale.sql (ops_alerts 종류에서 'outbox_stale' 제거)
-- 데이터 보존: outbox_stale 행이 하나라도 있으면 멈춤(행을 지우거나 바꾸지 않음). 기존 종류(error·store·lead_fail) 행은 그대로
-- 먼저 보드 chat_outbox_stale_claim 호출을 끊고(챗봇 HOME_QUOTE_OUTBOX=off 또는 C8 되돌림) 실행
do $$
begin
  if exists (select 1 from public.ops_alerts where kind = 'outbox_stale') then
    raise exception 'outbox_stale 행이 있어 되돌리지 않음 — 보존·이관을 먼저 정할 것';
  end if;
end $$;
alter table public.ops_alerts drop constraint if exists ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('error','store','lead_fail'));
