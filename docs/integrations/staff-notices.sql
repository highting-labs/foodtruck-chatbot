-- 직원 알림 발송 기록(staff_notices) — 챗봇 #264, 보드 #133 연동 계약: docs/integrations/board-notice-contract.md
-- 적용 대상: 보드 Supabase(상담 기록 chat_logs와 같은 DB). 적용은 보드 담당이 시험 DB → 검수 → 운영 순서로(사용자 승인 뒤). 운영 DB 적용 12-10(65bde3a본) + 표 권한 회수 12-10 01:42Z(#274)
-- 쓰기: 챗봇 서버만(상담 기록과 같은 키 chat_log_secret을 확인하는 SECURITY DEFINER 함수).
-- 읽기: chat_logs와 같은 상담 열람 권한 함수 public.can_view_chat()만(보드 #137 확정, 12-09). 이 함수가 없는 DB에는 적용 금지(보드가 먼저 만듦)
-- 들어가지 않는 것: 수신 전화번호, 솔라피 인증 정보, 알림 본문(손님 정보 없음 — 내용은 chat_logs에서)
-- 12-09: 직원 알림은 문자(SMS/LMS) 전용, 수신자 1명. 알림톡 칸(replaced 등)은 보존용
-- 주의: 예전 초안(staff_notice_add, event_key 없음, accept_state에 sending 없음)을 시험 DB에 적용한 적이 있으면 create table if not exists가 칸·check를 바꾸지 않음
--   → 시험 DB에서 drop table public.staff_notices cascade 후 이 파일 전체를 다시 적용(운영 DB는 최신본으로 처음 적용돼 해당 없음)

create table if not exists public.staff_notices (
  id            bigint generated always as identity primary key,
  notice_key    text not null unique,                       -- 같은 접수 이벤트 + 수신자 순번(챗봇이 만드는 안정 키) — 두 번 보내지 않게 하는 선점 키
  event_key     text,                                       -- 같은 접수 이벤트(상담 id·종류·알림 내용 지문, 간편 견적은 신청 키에서 만든 해시)
  created_at    timestamptz not null default now(),         -- 선점(발송 직전) 시각
  updated_at    timestamptz not null default now(),         -- 마지막 변경 시각
  session_id    text,                                       -- 상담 id = chat_logs.session_id(간편 견적은 'quick-…')
  source        text not null default 'chat' check (source in ('chat','quick')),
  lead_kind     text not null check (lead_kind in ('new','change','proceed')),
  channel       text not null check (channel in ('alimtalk','sms','lms')),
  recipient_no  smallint not null default 1,                -- 수신자 순번(번호 자체는 저장 안 함, 지금은 1명). 0 = 보내기 전 설정 오류
  message_id    text,                                       -- 솔라피 메시지 id(접수된 경우만)
  -- 발송 요청: sending(선점 후 보내는 중) / accepted(솔라피 접수 2000·3000·4000 — 수신 완료 아님) / unknown(접수 여부 불명, 다시 안 보냄) / failed(거절, 다시 보내도 됨)
  accept_state  text not null check (accept_state in ('sending','accepted','unknown','failed')),
  -- 최종: pending(결과 대기) / delivered(4000 수신 완료) / failed / unknown(4시간 조회해도 결과 없음·보내다 멈춤·3일 방치 — 담당자 확인)
  final_state   text not null check (final_state in ('pending','delivered','failed','unknown')),
  status_code   text,                                       -- 솔라피 상태 코드(2000·3000·4000·3104 …)
  fail_reason   text check (char_length(fail_reason) <= 200),
  balance_low   boolean not null default false,             -- 잔액 부족
  replaced      boolean,                                    -- (보존용) 알림톡 실패로 문자 대체 발송됨
  replaced_type text,
  check_count   integer not null default 0,                 -- 최종 결과 조회 횟수
  checked_at    timestamptz                                 -- 마지막 상태 확인 시각
);
create index if not exists staff_notices_session_idx on public.staff_notices (session_id, created_at desc);
create index if not exists staff_notices_event_idx on public.staff_notices (event_key);
create index if not exists staff_notices_due_idx on public.staff_notices (final_state, checked_at) where final_state = 'pending';

alter table public.staff_notices enable row level security;
drop policy if exists approved_read on public.staff_notices;
drop policy if exists chat_reader_read on public.staff_notices;
create policy chat_reader_read on public.staff_notices for select to authenticated using (public.can_view_chat());
revoke insert, update, delete on public.staff_notices from anon, authenticated;
-- Supabase 기본 권한으로 새 표에 붙는 TRUNCATE·REFERENCES·TRIGGER도 회수(운영 DB는 12-10 회수 완료, #274). 쓰기는 위 security definer 함수로만
revoke truncate, references, trigger on public.staff_notices from anon, authenticated;

-- 챗봇: 발송 직전 선점(같은 notice_key는 하나만). 돌려주는 값: 행마다 claimed(이번에 선점했는지)와 기존 상태
--   retry_failed=true 이고 기존 기록이 failed면 그 행을 sending으로 되돌려 다시 선점(거절된 알림만 다시 보냄)
create or replace function public.staff_notice_claim(p_key text, p_rows jsonb)
returns table (notice_key text, claimed boolean, accept_state text, message_id text)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
declare r jsonb; k text; n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5 then raise exception 'bad rows'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    k := left(r->>'notice_key', 120);
    continue when coalesce(k, '') = '';
    insert into staff_notices (notice_key, event_key, session_id, source, lead_kind, channel, recipient_no, accept_state, final_state, fail_reason)
    values (k, left(r->>'event_key', 64), left(r->>'session_id', 64), coalesce(r->>'source', 'chat'), r->>'lead_kind', r->>'channel',
            coalesce((r->>'recipient_no')::smallint, 1), coalesce(r->>'accept_state', 'sending'), coalesce(r->>'final_state', 'pending'), left(r->>'fail_reason', 200))
    on conflict on constraint staff_notices_notice_key_key do nothing;
    get diagnostics n = row_count;
    if n = 0 and coalesce((r->>'retry_failed')::boolean, false) then
      update staff_notices s set accept_state = 'sending', final_state = 'pending', message_id = null, status_code = null, fail_reason = null, balance_low = false, created_at = now(), updated_at = now()
      where s.notice_key = k and s.accept_state = 'failed';
      get diagnostics n = row_count;
    end if;
    return query select s.notice_key, n > 0, s.accept_state, s.message_id from staff_notices s where s.notice_key = k;
  end loop;
end $$;

-- 챗봇: 발송 결과 기록(선점한 sending 행만)
create or replace function public.staff_notice_settle(p_key text, p_rows jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5 then raise exception 'bad rows'; end if;
  update staff_notices s set
    accept_state = r->>'accept_state',
    final_state  = r->>'final_state',
    message_id   = left(r->>'message_id', 64),
    status_code  = left(r->>'status_code', 16),
    fail_reason  = left(r->>'fail_reason', 200),
    balance_low  = coalesce((r->>'balance_low')::boolean, false),
    updated_at   = now()
  from jsonb_array_elements(p_rows) r
  where s.notice_key = r->>'notice_key' and s.accept_state = 'sending'
    and r->>'accept_state' in ('accepted','unknown','failed') and r->>'final_state' in ('pending','delivered','failed','unknown');
  get diagnostics n = row_count;
  return n;
end $$;

-- 챗봇(Cron): 먼저 방치된 기록을 닫고(보내다 멈춘 sending 10분·결과 대기 3일 → unknown), 최종 결과 확인이 필요한 기록을 돌려줌
create or replace function public.staff_notice_due(p_key text, p_limit int default 50)
returns table (notice_key text, message_id text, created_at timestamptz, check_count int)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  update staff_notices s set accept_state = 'unknown', final_state = 'unknown', fail_reason = 'send_interrupted', updated_at = now()
    where s.accept_state = 'sending' and s.updated_at < now() - interval '10 minutes';
  update staff_notices s set final_state = 'unknown', fail_reason = 'status_stale_3d', updated_at = now()
    where s.final_state = 'pending' and s.accept_state <> 'sending' and s.created_at <= now() - interval '3 days';
  return query
    select s.notice_key, s.message_id, s.created_at, s.check_count from staff_notices s
    where s.final_state = 'pending' and s.accept_state = 'accepted' and s.message_id is not null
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

drop function if exists public.staff_notice_add(text, jsonb);
revoke all on function public.staff_notice_claim(text, jsonb), public.staff_notice_settle(text, jsonb), public.staff_notice_due(text, int), public.staff_notice_update(text, jsonb) from public;
grant execute on function public.staff_notice_claim(text, jsonb), public.staff_notice_settle(text, jsonb), public.staff_notice_due(text, int), public.staff_notice_update(text, jsonb) to anon;
