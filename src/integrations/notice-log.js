// src/integrations/notice-log.js — 직원 알림 발송 기록(보드 DB staff_notices, #264)
// 서버 재시작·인스턴스가 바뀌어도 발송 결과를 이어서 확인하려고 DB에 남김. 상담 기록과 같은 키(CHAT_LOG_KEY)로 RPC만 부름.
// 테이블·함수: docs/integrations/staff-notices.sql. 설정이 없거나 실패해도 예외를 던지지 않음(알림·접수를 막지 않음)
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
    return { ok: r.ok, data };
  } catch (e) { return { ok: false, error: String((e && e.name) || 'error') }; }
}

/** 발송 시도 기록(수신자별 1행) */
const addNotices = (rows) => (rows && rows.length ? rpc('staff_notice_add', { p_rows: rows }) : Promise.resolve({ ok: true }));
/** 최종 결과 확인이 필요한 기록(접수됐고 아직 대기) */
const dueNotices = async (limit = 50) => { const r = await rpc('staff_notice_due', { p_limit: limit }); return r.ok && Array.isArray(r.data) ? r.data : []; };
/** 확인 결과 반영 */
const updateNotices = (rows) => (rows && rows.length ? rpc('staff_notice_update', { p_rows: rows }) : Promise.resolve({ ok: true }));

module.exports = { addNotices, dueNotices, updateNotices };
