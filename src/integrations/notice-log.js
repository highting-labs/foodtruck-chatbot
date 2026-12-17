// src/integrations/notice-log.js — 직원 알림 발송 기록(보드 DB staff_notices, #264)
// 서버 재시작·인스턴스가 바뀌어도 발송 결과를 이어서 확인하고, 같은 접수를 두 번 보내지 않으려고 DB에 남김. 상담 기록과 같은 키(CHAT_LOG_KEY)로 RPC만 부름.
// 테이블·함수: docs/integrations/staff-notices.sql. 예외를 던지지 않고 { ok, data } 를 돌려줌 — 실패를 성공으로 숨기지 않음(부르는 쪽이 ok로 판단)
async function rpc(name, args) {
  const url = process.env.SUPABASE_URL, anon = process.env.SUPABASE_ANON_KEY, key = process.env.CHAT_LOG_KEY;
  if (!url || !anon || !key) return { ok: false, skipped: true };
  try {
    const r = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: key, ...args }),
      signal: AbortSignal.timeout(3000),
    });
    const data = r.ok ? await r.json().catch(() => null) : null;
    return { ok: r.ok && data !== null, data, status: r.status };
  } catch (e) { return { ok: false, error: String((e && e.name) || 'error') }; }
}

/** 발송 전 선점(같은 notice_key가 이미 있으면 claimed:false와 기존 상태) → data: [{ notice_key, claimed, accept_state, message_id }] */
const claimNotices = (rows) => rpc('staff_notice_claim', { p_rows: rows });
/** 발송 결과 기록(선점한 'sending' 행만 갱신) */
const settleNotices = (rows) => rpc('staff_notice_settle', { p_rows: rows });
/** 최종 결과 확인이 필요한 기록(접수됐고 아직 대기). 오래 걸린 'sending'·3일 넘은 대기는 DB가 unknown으로 닫음 */
const dueNotices = (limit = 50) => rpc('staff_notice_due', { p_limit: limit });
/** 확인 결과 반영 */
const updateNotices = (rows) => rpc('staff_notice_update', { p_rows: rows });

// 개발자용 장애 알림 기록(ops_alerts, #287 — docs/integrations/ops-alerts.sql)
/** 장애 선점 → data: [{ id, claimed, send_state }] (claimed이고 sending이면 이 서버가 보냄) */
const opsClaim = (a) => rpc('ops_alert_claim', { p_kind: a.kind, p_place: a.place, p_send: a.send !== false });
/** 직원 접수 문자 실패·불명 집계 + 요약 선점 → data: [{ id, claimed, send_state, fail_count }] */
const opsLeadFailClaim = (a = {}) => rpc('ops_lead_fail_claim', { p_send: a.send !== false });
/** 처리 안 된 접수 알림(outbox) 집계 + 경보 선점(보드 chat_outbox_stale_claim, 1시간 1통·합 0이면 행 없음) → data: [{ claimed, send_state, id, pending_old, claimed_old, held }] */
const opsOutboxStaleClaim = (a = {}) => rpc('chat_outbox_stale_claim', { p_send: a.send !== false });
/** 장애 문자 발송 결과(선점한 sending 행 1개만) → data: 바뀐 행 수(1이어야 기록 성공) */
const opsSettle = (a) => rpc('ops_alert_settle', { p_id: a.id, p_state: a.state, p_message_id: a.messageId || null, p_fail_reason: a.reason || null });

module.exports = { claimNotices, settleNotices, dueNotices, updateNotices, opsClaim, opsLeadFailClaim, opsOutboxStaleClaim, opsSettle };
