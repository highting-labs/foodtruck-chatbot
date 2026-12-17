-- 개발자용 장애 알림 기록(ops_alerts) — 챗봇 #287. 손님 접수 알림(staff_notices)과 따로 둠
-- 적용 대상: 보드 Supabase(chat_logs·staff_notices와 같은 DB). 적용은 보드 담당이 시험 DB → 검수 → 운영 순서로(사용자 승인 뒤). 아직 어디에도 적용 안 함
-- 쓰기: 챗봇 서버만(상담 기록과 같은 키 chat_log_secret을 확인하는 SECURITY DEFINER 함수). 읽기: public.is_admin()(승인된 관리자만 — 상담 열람 역할과 분리, 보드 검수 P1. 범위 넓히기는 사용자 결정)
-- 들어가지 않는 것: 전화번호, 손님 이름·연락처·대화 원문, 오류 원문, 인증 정보. 경로(place)·사유(fail_reason)는 아래 정해진 코드만
-- 하는 일
--   1) 같은 장애(종류+경로)는 최근 10분 안에 이미 있으면 새로 보내지 않고 hit_count만 늘림(고정 구간이 아니라 "직전 10분" — 9:59·10:00 연달아 2통 안 나감)
--   2) 전체 상한: 최근 1시간 6건·24시간 20건(보냄·보내는 중·불명·거절 포함)이면 suppressed로 기록만
--   3) 직원 접수 문자 실패·불명 요약: 집계와 선점을 한 번에(같은 잠금 안). 시각 기준이 아니라 "어느 요약에 들어갔나"(ops_lead_fail_items)로 셈
--      → 접수(accepted)·불명(unknown)·보내는 중 요약에 들어간 건은 다시 세지 않음(재확인으로 updated_at이 바뀌어도 같음 — 보드 검수 P2)
--      → 상한(suppressed)·기록만(recorded)·거절(failed) 요약에 들어간 건은 다음 요약에 다시 포함(유실 없음). 늦게 커밋된 변경도 다음 요약에 잡힘(시각 경계 없음)
--   4) 발송 결과 기록 — 실패·불명은 다시 보내지 않음(재시도 없음)
-- 상태 뜻(보드 표시용): sending 보내는 중 / accepted 문자 사업자 접수(수신 완료 아님) / failed 거절 / unknown 접수 여부 불명 / suppressed 상한으로 안 보냄 / recorded 장애 문자 꺼짐 — 기록만

create table if not exists public.ops_alerts (
  id              bigint generated always as identity primary key,
  group_key       text not null check (char_length(group_key) <= 60),   -- 종류:경로 코드(같은 장애 묶음)
  kind            text not null check (kind in ('error','store','lead_fail','outbox_stale')),   -- outbox_stale: 처리 안 된 접수 알림 경보(ops-alerts-outbox-stale.sql) / 손님에게 오류 답 / 상담 저장 실패 / 직원 접수 문자 실패·불명 요약
  place           text not null check (place in ('ai_call','ai_classify','server_exception','tool_loop_end','chat_lead_failed','multi_site_lead_failed','quick_store_failed','cron','other')),
  first_at        timestamptz not null default now(),
  last_at         timestamptz not null default now(),
  hit_count       integer not null default 1,               -- 직전 10분 안에 같은 장애가 난 횟수
  lead_fail_count integer,                                  -- lead_fail 요약의 실패·불명 건수
  send_state      text not null check (send_state in ('sending','accepted','failed','unknown','suppressed','recorded')),
  note            text check (note in ('hour_cap','day_cap','ops_off')),
  message_id      text check (char_length(message_id) <= 64),
  fail_reason     text check (fail_reason in ('relay_not_ready','balance_low','rejected','http_4xx','http_5xx','timeout','no_response','unparsed_response','send_interrupted','other')),
  updated_at      timestamptz not null default now()
);
create index if not exists ops_alerts_group_idx on public.ops_alerts (group_key, first_at desc);
create index if not exists ops_alerts_recent_idx on public.ops_alerts (first_at desc);

alter table public.ops_alerts enable row level security;
drop policy if exists chat_reader_read on public.ops_alerts;
drop policy if exists ops_admin_read on public.ops_alerts;
create policy ops_admin_read on public.ops_alerts for select to authenticated using (public.is_admin());
revoke insert, update, delete, truncate, references, trigger on public.ops_alerts from anon, authenticated;
revoke all on sequence public.ops_alerts_id_seq from anon, authenticated;   -- 기본 권한으로 nextval이 열려 있음(보드 검수 P2)

-- 접수 문자 실패·불명 요약에 들어간 건(어느 요약에 셌는지). 같은 접수 문자가 다시 선점되면(created_at이 바뀜) 새 건으로 봄
create table if not exists public.ops_lead_fail_items (
  alert_id          bigint not null references public.ops_alerts(id) on delete cascade,
  notice_key        text not null,
  notice_created_at timestamptz not null,
  primary key (alert_id, notice_key, notice_created_at)
);
create index if not exists ops_lead_fail_items_notice_idx on public.ops_lead_fail_items (notice_key, notice_created_at);
alter table public.ops_lead_fail_items enable row level security;   -- 정책 없음: 함수로만 씀·읽음
revoke all on public.ops_lead_fail_items from anon, authenticated;

-- 상한 판단(잠금 안에서만 부름)
create or replace function public.ops_alert_cap_note() returns text language sql stable set search_path to 'public' as $$
  select case
    when (select count(*) from ops_alerts o where o.send_state in ('sending','accepted','failed','unknown') and o.first_at > now() - interval '1 hour') >= 6 then 'hour_cap'
    when (select count(*) from ops_alerts o where o.send_state in ('sending','accepted','failed','unknown') and o.first_at > now() - interval '24 hours') >= 20 then 'day_cap'
  end $$;

-- 챗봇: 장애 선점. 돌려주는 값: id, claimed(이번에 새로 생긴 장애인지), send_state(sending이면 이 서버가 보냄)
--   p_send=false면 기록만(recorded). 같은 종류·경로가 직전 10분 안에 있으면 그 행의 hit_count만 늘리고 claimed=false
create or replace function public.ops_alert_claim(p_key text, p_kind text, p_place text, p_send boolean default true)
returns table (id bigint, claimed boolean, send_state text)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
declare g text := p_kind || ':' || p_place; hit bigint; st text := 'sending'; nt text;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if p_kind not in ('error','store') then raise exception 'bad kind'; end if;   -- lead_fail은 ops_lead_fail_claim으로만
  perform pg_advisory_xact_lock(hashtext('ops_alerts'));   -- 동시에 들어온 인스턴스끼리 겹치지 않게(상한·중복 판단을 한 번에)
  select o.id into hit from ops_alerts o where o.group_key = g and o.first_at > now() - interval '10 minutes' order by o.first_at desc limit 1;
  if hit is not null then
    update ops_alerts o set hit_count = o.hit_count + 1, last_at = now(), updated_at = now() where o.id = hit;
    return query select o.id, false, o.send_state from ops_alerts o where o.id = hit;
    return;
  end if;
  if not coalesce(p_send, true) then st := 'recorded'; nt := 'ops_off';
  else nt := ops_alert_cap_note(); if nt is not null then st := 'suppressed'; end if;
  end if;
  return query insert into ops_alerts as o (group_key, kind, place, send_state, note) values (g, p_kind, p_place, st, nt)
    returning o.id, true, o.send_state;
end $$;

-- 챗봇(정기 점검): 직원 접수 문자 실패·불명 집계 + 요약 선점을 한 번에
--   셀 대상 = 최근 7일 안에 바뀐 실패·불명 접수 문자 중, 보내는 중·접수·불명인 요약에 아직 안 들어간 건(3일 미확인으로 unknown이 된 건 포함)
--   직전 1시간 안에 요약 행(보내는 중·접수·불명·기록만·상한)이 있거나, 직전 30분 안에 거절(failed)된 요약이 있으면 새로 만들지 않음(claimed=false)
--     — 동시 Cron·1시간 1통, 중계가 계속 거절할 때 점검마다 상한을 먹지 않게(보드 검수 P3),
--       장애 문자 꺼짐(기록만)·상한일 때 5분 점검마다 행이 쌓이지 않게(GPT 검수 22dd949). 기록만·상한 요약에 든 건은 다음 요약(1시간 뒤)에 다시 셈
--   7일 범위: 7일 넘게 어느 요약에도 보고되지 않은 실패·불명은 요약에서 빠짐(보드 staff_notices 목록에는 남음). 상한·꺼짐이 7일 내내 이어지는 경우만 해당
--   0건이면 행을 만들지 않음(claimed=false, fail_count=0). 보내다 멈춘 장애 기록(sending 10분)은 unknown으로 닫음
create or replace function public.ops_lead_fail_claim(p_key text, p_send boolean default true)
returns table (id bigint, claimed boolean, send_state text, fail_count int)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
declare n int; st text := 'sending'; nt text; aid bigint; ks text[]; cs timestamptz[];
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  perform pg_advisory_xact_lock(hashtext('ops_alerts'));
  update ops_alerts o set send_state = 'unknown', fail_reason = 'send_interrupted', updated_at = now()
    where o.send_state = 'sending' and o.updated_at < now() - interval '10 minutes';
  if exists (select 1 from ops_alerts o where o.kind = 'lead_fail' and (
       (o.send_state in ('sending','accepted','unknown','recorded','suppressed') and o.first_at > now() - interval '1 hour')
       or (o.send_state = 'failed' and o.first_at > now() - interval '30 minutes'))) then
    return query select null::bigint, false, null::text, 0; return;
  end if;
  select count(*)::int, array_agg(s.notice_key), array_agg(s.created_at) into n, ks, cs from staff_notices s
    where (s.accept_state in ('failed','unknown') or s.final_state in ('failed','unknown')) and s.updated_at > now() - interval '7 days'
      and not exists (select 1 from ops_lead_fail_items i join ops_alerts o on o.id = i.alert_id
                      where i.notice_key = s.notice_key and i.notice_created_at = s.created_at and o.send_state in ('sending','accepted','unknown'));
  if n = 0 then return query select null::bigint, false, null::text, 0; return; end if;
  if not coalesce(p_send, true) then st := 'recorded'; nt := 'ops_off';
  else nt := ops_alert_cap_note(); if nt is not null then st := 'suppressed'; end if;
  end if;
  insert into ops_alerts as o (group_key, kind, place, send_state, note, lead_fail_count)
    values ('lead_fail:cron', 'lead_fail', 'cron', st, nt, n) returning o.id into aid;
  insert into ops_lead_fail_items (alert_id, notice_key, notice_created_at) select aid, u.k, u.c from unnest(ks, cs) as u(k, c);
  return query select aid, true, st, n;
end $$;

-- 챗봇: 발송 결과 기록(선점한 sending 행 1개만). 돌려주는 값 = 바뀐 행 수(1이어야 기록 성공)
create or replace function public.ops_alert_settle(p_key text, p_id bigint, p_state text, p_message_id text default null, p_fail_reason text default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_key is null or not exists (select 1 from chat_log_secret where secret = p_key) then raise exception 'not allowed'; end if;
  if p_state not in ('accepted','failed','unknown') then raise exception 'bad state'; end if;
  update ops_alerts o set send_state = p_state, message_id = left(p_message_id, 64), fail_reason = p_fail_reason, updated_at = now()
    where o.id = p_id and o.send_state = 'sending';
  get diagnostics n = row_count;
  return n;
end $$;

drop function if exists public.ops_lead_fail_count(text);
revoke all on function public.ops_alert_cap_note() from public, anon, authenticated;
-- 이 DB는 기본 권한(default ACL)이 새 함수 실행을 authenticated에 직접 줌 → public만 회수하면 남음(보드 검수 P2). 실행은 anon(챗봇 서버, 키 확인)만
revoke all on function public.ops_alert_claim(text, text, text, boolean), public.ops_lead_fail_claim(text, boolean), public.ops_alert_settle(text, bigint, text, text, text) from public, authenticated;
grant execute on function public.ops_alert_claim(text, text, text, boolean), public.ops_lead_fail_claim(text, boolean), public.ops_alert_settle(text, bigint, text, text, text) to anon;
