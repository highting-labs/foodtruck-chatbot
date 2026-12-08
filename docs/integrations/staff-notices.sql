-- 직원 알림 발송 기록(staff_notices) — 챗봇 #264, 보드 #133 연동 계약: docs/integrations/board-notice-contract.md
-- 적용 대상: 보드 Supabase(상담 기록 chat_logs와 같은 DB). 적용은 보드 담당이 시험 DB → 검수 → 운영 순서로(사용자 승인 뒤)
-- 쓰기: 챗봇 서버만(상담 기록과 같은 키 chat_log_secret을 확인하는 SECURITY DEFINER 함수). 읽기: 승인된 보드 계정만(is_approved()).
-- 들어가지 않는 것: 수신 전화번호, 솔라피 인증 정보, 알림 본문(손님 정보 없음 — 내용은 chat_logs에서)

create table if not exists public.staff_notices (
  id            bigint generated always as identity primary key,
  notice_key    text not null unique,                       -- 발송 시도 1건(수신자 1명) 고유 키(uuid)
  created_at    timestamptz not null default now(),         -- 발송 요청 시각
  updated_at    timestamptz not null default now(),         -- 마지막 변경 시각
  session_id    text,                                       -- 상담 id = chat_logs.session_id(간편 견적은 'quick-…')
  source        text not null default 'chat' check (source in ('chat','quick')),
  lead_kind     text not null check (lead_kind in ('new','change','proceed')),
  channel       text not null check (channel in ('alimtalk','sms','lms')),
  recipient_no  smallint not null default 1,                -- 수신자 순번(번호 자체는 저장 안 함). 0 = 보내기 전 설정 오류
  message_id    text,                                       -- 솔라피 메시지 id(접수된 경우만)
  accept_state  text not null check (accept_state in ('accepted','unknown','failed')),   -- 발송 요청 접수 여부
  final_state   text not null check (final_state in ('pending','delivered','failed','unknown')),   -- 최종 상태
  status_code   text,                                       -- 솔라피 상태 코드(2000·3000·4000·3104 …)
  fail_reason   text check (char_length(fail_reason) <= 200),
  balance_low   boolean not null default false,             -- 잔액 부족
  replaced      boolean,                                    -- 알림톡 실패로 문자 대체 발송됨(null = 아직 모름)
  replaced_type text,                                       -- 대체 문자 종류(SMS·LMS)
  check_count   integer not null default 0,                 -- 최종 결과 조회 횟수
  checked_at    timestamptz                                 -- 마지막 상태 확인 시각
);
create index if not exists staff_notices_session_idx on public.staff_notices (session_id, created_at desc);
create index if not exists staff_notices_due_idx on public.staff_notices (final_state, checked_at) where final_state = 'pending';

alter table public.staff_notices enable row level security;
drop policy if exists approved_read on public.staff_notices;
create policy approved_read on public.staff_notices for select to authenticated using (public.is_approved());
revoke insert, update, delete on public.staff_notices from anon, authenticated;

-- 챗봇: 발송 기록 추가(한 번에 최대 5행, 같은 notice_key는 무시)
create or replace function public.staff_notice_add(p_key text, p_rows jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5 then raise exception 'bad rows'; end if;
  insert into staff_notices (notice_key, session_id, source, lead_kind, channel, recipient_no, message_id, accept_state, final_state, status_code, fail_reason, balance_low)
  select left(r->>'notice_key', 64), left(r->>'session_id', 64), coalesce(r->>'source', 'chat'), r->>'lead_kind', r->>'channel',
         coalesce((r->>'recipient_no')::smallint, 1), left(r->>'message_id', 64), r->>'accept_state', r->>'final_state',
         left(r->>'status_code', 16), left(r->>'fail_reason', 200), coalesce((r->>'balance_low')::boolean, false)
  from jsonb_array_elements(p_rows) r
  where coalesce(r->>'notice_key', '') <> ''
  on conflict (notice_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- 챗봇(Cron): 최종 결과 확인이 필요한 기록(접수됐고 대기, 3일 이내)
create or replace function public.staff_notice_due(p_key text, p_limit int default 50)
returns table (notice_key text, message_id text, created_at timestamptz, check_count int)
language plpgsql security definer set search_path to 'public' as $$
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  return query
    select s.notice_key, s.message_id, s.created_at, s.check_count from staff_notices s
    where s.final_state = 'pending' and s.message_id is not null and s.created_at > now() - interval '3 days'
    order by s.checked_at nulls first, s.created_at
    limit least(greatest(coalesce(p_limit, 50), 1), 100);
end $$;

-- 챗봇(Cron): 확인 결과 반영(조회 횟수·확인 시각은 항상 갱신)
create or replace function public.staff_notice_update(p_key text, p_rows jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then raise exception 'bad rows'; end if;
  update staff_notices s set
    final_state   = coalesce(r->>'final_state', s.final_state),
    status_code   = coalesce(left(r->>'status_code', 16), s.status_code),
    fail_reason   = coalesce(left(r->>'fail_reason', 200), s.fail_reason),
    balance_low   = s.balance_low or coalesce((r->>'balance_low')::boolean, false),
    replaced      = coalesce((r->>'replaced')::boolean, s.replaced),
    replaced_type = coalesce(left(r->>'replaced_type', 8), s.replaced_type),
    check_count   = s.check_count + 1,
    checked_at    = now(),
    updated_at    = now()
  from jsonb_array_elements(p_rows) r
  where s.notice_key = r->>'notice_key' and s.final_state = 'pending'
    and coalesce(r->>'final_state', 'pending') in ('pending','delivered','failed','unknown');
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.staff_notice_add(text, jsonb), public.staff_notice_due(text, int), public.staff_notice_update(text, jsonb) from public;
grant execute on function public.staff_notice_add(text, jsonb), public.staff_notice_due(text, int), public.staff_notice_update(text, jsonb) to anon;
