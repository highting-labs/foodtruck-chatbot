-- 개발자용 장애 알림 기록(ops_alerts) — 챗봇 #287. 손님 접수 알림(staff_notices)과 따로 둠
-- 적용 대상: 보드 Supabase(chat_logs·staff_notices와 같은 DB). 적용은 보드 담당이 시험 DB → 검수 → 운영 순서로(사용자 승인 뒤). 아직 어디에도 적용 안 함
-- 쓰기: 챗봇 서버만(상담 기록과 같은 키 chat_log_secret을 확인하는 SECURITY DEFINER 함수). 읽기: public.can_view_chat()(staff_notices와 같음)
-- 들어가지 않는 것: 전화번호, 손님 이름·연락처·대화 원문, 오류 원문, 인증 정보. 경로(place)는 챗봇 코드의 고정 라벨만
-- 하는 일
--   1) 같은 장애(종류·경로·10분 구간 = alert_key)는 서버 인스턴스가 여러 개여도 한 번만 보냄 — 두 번째부터는 hit_count만 늘림
--   2) 전체 상한: 보낸(보내려 한) 장애 문자가 최근 1시간 6건·24시간 20건이면 더 보내지 않고 suppressed로 기록(장애 폭주·비용 방지)
--   3) 직원 접수 문자 실패·불명 건수 집계(정기 점검이 요약 1통)
--   4) 발송 결과 기록 — 실패·불명은 다시 보내지 않음(재시도 없음)

create table if not exists public.ops_alerts (
  id              bigint generated always as identity primary key,
  alert_key       text not null unique,                     -- 종류:경로 지문:10분 구간(요약은 종류:1시간 구간)
  kind            text not null check (kind in ('error','store','lead_fail')),   -- 손님에게 오류 답 / 상담 저장 실패 / 직원 접수 문자 실패·불명 요약
  place           text check (char_length(place) <= 40),    -- 경로 라벨(코드 고정값, 예: 'AI 호출')
  first_at        timestamptz not null default now(),
  last_at         timestamptz not null default now(),
  hit_count       integer not null default 1,               -- 같은 구간에 같은 장애가 난 횟수
  lead_fail_count integer,                                  -- lead_fail 요약의 실패·불명 건수
  -- sending(선점 후 보내는 중) / accepted(문자 사업자 접수) / failed(거절) / unknown(불명) / suppressed(상한 초과로 안 보냄) / recorded(보내기 꺼짐 — 기록만)
  send_state      text not null check (send_state in ('sending','accepted','failed','unknown','suppressed','recorded')),
  note            text check (char_length(note) <= 60),     -- suppressed·recorded 이유(hour_cap / day_cap / ops_off / relay_not_ready)
  message_id      text,
  status_code     text,
  fail_reason     text check (char_length(fail_reason) <= 200),
  updated_at      timestamptz not null default now()
);
create index if not exists ops_alerts_recent_idx on public.ops_alerts (first_at desc);
create index if not exists ops_alerts_kind_idx on public.ops_alerts (kind, first_at desc);

alter table public.ops_alerts enable row level security;
drop policy if exists chat_reader_read on public.ops_alerts;
create policy chat_reader_read on public.ops_alerts for select to authenticated using (public.can_view_chat());
revoke insert, update, delete, truncate, references, trigger on public.ops_alerts from anon, authenticated;

-- 챗봇: 장애 알림 선점. 돌려주는 값: claimed(이번에 처음 생긴 장애 — 이 서버가 보낼 차례인지), send_state(sending이면 보냄)
--   p_send=false면 기록만(recorded, note=p_note). 새 장애가 상한에 걸리면 suppressed
create or replace function public.ops_alert_claim(p_key text, p_alert_key text, p_kind text, p_place text, p_send boolean default true, p_note text default null, p_lead_fail_count int default null)
returns table (alert_key text, claimed boolean, send_state text)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
declare n int; st text := 'sending'; nt text := null;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if coalesce(p_alert_key, '') = '' or p_kind not in ('error','store','lead_fail') then raise exception 'bad alert'; end if;
  perform pg_advisory_xact_lock(hashtext('ops_alerts_cap'));   -- 상한 계산과 선점을 한 번에(동시에 들어온 인스턴스끼리 겹치지 않게)
  update ops_alerts o set hit_count = o.hit_count + 1, last_at = now(), updated_at = now() where o.alert_key = left(p_alert_key, 120);
  get diagnostics n = row_count;
  if n > 0 then
    return query select o.alert_key, false, o.send_state from ops_alerts o where o.alert_key = left(p_alert_key, 120);
    return;
  end if;
  if not coalesce(p_send, true) then st := 'recorded'; nt := coalesce(left(p_note, 60), 'ops_off');
  elsif (select count(*) from ops_alerts o where o.send_state in ('sending','accepted','failed','unknown') and o.first_at > now() - interval '1 hour') >= 6 then st := 'suppressed'; nt := 'hour_cap';
  elsif (select count(*) from ops_alerts o where o.send_state in ('sending','accepted','failed','unknown') and o.first_at > now() - interval '24 hours') >= 20 then st := 'suppressed'; nt := 'day_cap';
  end if;
  insert into ops_alerts (alert_key, kind, place, send_state, note, lead_fail_count)
  values (left(p_alert_key, 120), p_kind, left(p_place, 40), st, nt, p_lead_fail_count);
  return query select o.alert_key, true, o.send_state from ops_alerts o where o.alert_key = left(p_alert_key, 120);
end $$;

-- 챗봇: 발송 결과 기록(선점한 sending 행만)
create or replace function public.ops_alert_settle(p_key text, p_alert_key text, p_state text, p_message_id text default null, p_status_code text default null, p_fail_reason text default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if p_state not in ('accepted','failed','unknown') then raise exception 'bad state'; end if;
  update ops_alerts o set send_state = p_state, message_id = left(p_message_id, 64), status_code = left(p_status_code, 16), fail_reason = left(p_fail_reason, 200), updated_at = now()
    where o.alert_key = left(p_alert_key, 120) and o.send_state = 'sending';
  get diagnostics n = row_count;
  return n;
end $$;

-- 챗봇(정기 점검): 보내다 멈춘 장애 기록(sending 10분)을 unknown으로 닫고,
--   마지막 요약 뒤(없으면 24시간 안)에 실패·불명이 된 직원 접수 문자 건수를 돌려줌
create or replace function public.ops_lead_fail_count(p_key text)
returns table (fail_count int, since timestamptz)
language plpgsql security definer set search_path to 'public' as $$
declare s timestamptz;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  update ops_alerts o set send_state = 'unknown', fail_reason = 'send_interrupted', updated_at = now()
    where o.send_state = 'sending' and o.updated_at < now() - interval '10 minutes';
  s := coalesce((select max(o.first_at) from ops_alerts o where o.kind = 'lead_fail'), now() - interval '24 hours');
  return query select count(*)::int, s from staff_notices n
    where (n.accept_state in ('failed','unknown') or n.final_state in ('failed','unknown')) and n.updated_at > s;
end $$;

revoke all on function public.ops_alert_claim(text, text, text, text, boolean, text, int), public.ops_alert_settle(text, text, text, text, text, text), public.ops_lead_fail_count(text) from public;
grant execute on function public.ops_alert_claim(text, text, text, text, boolean, text, int), public.ops_alert_settle(text, text, text, text, text, text), public.ops_lead_fail_count(text) to anon;
