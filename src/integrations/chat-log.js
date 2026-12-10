// src/integrations/chat-log.js
// 대화 상담 기록을 보드 DB(chat_logs)에 한 줄씩 넣는다 — 직원이 보드에서 다시 보고 연락하기 위함.
// ★ 넣기는 열쇠(CHAT_LOG_KEY, Vercel 환경변수)가 있어야만 됨 — 보드 DB의 chat_log_add 함수가 확인.
//   열쇠가 없으면 기록하지 않고 넘어감. 실패해도 손님 대화에는 영향 없음. 읽기는 보드에 로그인한 직원만.
const SB_URL = process.env.SUPABASE_URL || 'https://vopoinbleggjqdbrxwpc.supabase.co';
const SB_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_HDlbxhnF0l4okkeZXmg7wg_m_Krjqds';

const { isSafeSid } = require('../chat/session-id.js');
const { AsyncLocalStorage } = require('node:async_hooks');

// 상담 id 출처(#279, 보드 #152): 요청 처리 동안 { sid, src }를 두고, 같은 상담 id 기록이면 모든 줄(손님·답) meta.sidSource에 남김.
// 'server' = v2 서버가 만든 id, 'carried' = 배포 전 id를 이어 씀. 표시 없는 기록 = 배포 전 기록(보드가 홈페이지 공개에서 뺌)
const sidCtx = new AsyncLocalStorage();
const withSidSource = (sid, src, fn) => (sid && src ? sidCtx.run({ sid, src }, fn) : fn());

function cut(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) : s; }

async function logChat({ sessionId, page, userText, reply, meta }) {
  const key = process.env.CHAT_LOG_KEY;
  if (!key) return { ok: false, skipped: 'no key' };
  const sid = String(sessionId || '');
  if (!isSafeSid(sid)) return { ok: false, skipped: 'no session' };   // 상담 id 계약: 불투명 UUID(또는 quick-UUID)만 저장(보드 #152)
  const rows = [];
  const ctx = sidCtx.getStore();
  const src = ctx && ctx.sid === sid ? { sidSource: ctx.src } : null;
  if (userText) rows.push({ session_id: sid, role: 'user', content: cut(userText, 6000), meta: src, page: cut(page, 30) || null });
  if (reply) rows.push({ session_id: sid, role: 'assistant', content: cut(reply, 6000), meta: meta || src ? { ...(meta || {}), ...(src || {}) } : null, page: cut(page, 30) || null });
  if (!rows.length) return { ok: false };
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/chat_log_add`, {
      method: 'POST', signal: ctl.signal,
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_key: key, p_rows: rows }),
    });
    return { ok: r.ok, status: r.status };
  } catch (e) { return { ok: false, error: String(e) }; }
  finally { clearTimeout(tm); }
}

module.exports = { logChat, withSidSource };
