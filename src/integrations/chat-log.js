// src/integrations/chat-log.js
// 대화 상담 기록을 보드 DB(chat_logs)에 한 줄씩 넣는다 — 직원이 보드에서 다시 보고 연락하기 위함.
// ★ 넣기는 열쇠(CHAT_LOG_KEY, Vercel 환경변수)가 있어야만 됨 — 보드 DB의 chat_log_add 함수가 확인.
//   열쇠가 없으면 기록하지 않고 넘어감. 실패해도 손님 대화에는 영향 없음. 읽기는 보드에 로그인한 직원만.
const SB_URL = process.env.SUPABASE_URL || 'https://vopoinbleggjqdbrxwpc.supabase.co';
const SB_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_HDlbxhnF0l4okkeZXmg7wg_m_Krjqds';

const { randomBytes } = require('node:crypto');
const { turnStore, caseMoneyReply } = require('../consult/chat-context.js');
const { maskFreeText } = require('../consult/snapshot.js');
function cut(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) : s; }

// 상담 기록에 남길 수 있는 상담 번호인지(화면은 UUID를 씀). 직원 문자도 이 기준으로 보드 바로가기를 만들 수 있을 때만 보냄(#290)
const sessionOk = (sessionId) => { const n = String(sessionId || '').length; return n >= 8 && n <= 64; };

// 기록 행 넣기 한 번. 3초 안에 답이 없으면 끊음(이때는 보드에 들어갔는지 알 수 없음 → timeout 표시)
async function addRows(key, rows) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/chat_log_add`, {
      method: 'POST', signal: ctl.signal,
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_key: key, p_rows: rows }),
    });
    return { ok: r.ok, status: r.status };
  } catch (e) { return { ok: false, error: String(e), ...(ctl.signal.aborted ? { timeout: true } : {}) }; }
  finally { clearTimeout(tm); }
}

// 상담 기록 저장. 실패하면 한 번만 다시 넣어 봄(시간 초과는 이미 들어갔을 수 있어 다시 넣지 않음 — 손님 대기도 늘지 않게)
// 손님 답 행에는 이 기록 묶음 지문(meta.rk)을 붙임 — 저장 실패 뒤 복구로 같은 묶음이 다시 들어가도 보드가 같은 기록으로 알아보게(#292)
// 실패하면 넣으려던 행을 같이 돌려줌 → 접수 턴은 암호화해 손님 화면에 맡겼다가 다시 저장(src/chat/log-recovery.js)
async function logChat({ sessionId, page, userText, reply, meta, rk: fixedRk }) {
  const key = process.env.CHAT_LOG_KEY;
  if (!key) return { ok: false, skipped: 'no key' };
  const sid = String(sessionId || '');
  if (!sessionOk(sid)) return { ok: false, skipped: 'no session' };
  // 새 계약 턴(홈페이지 대화): 연락처는 보드 상담 정보에만 — 대화 기록에는 전화·이메일 형식을 가려서 남김(GPT #346)
  const st = turnStore();
  if (st) {
    const swapped = reply && caseMoneyReply(!/[가-힣]/.test(String(reply)), st);   // 독립 재검수 N2: 어느 경로의 기록이든 손님이 본 서버 문장과 같게
    if (swapped) reply = swapped;
    if (st.out && st.out.error && reply) reply = '(이번 요청은 접수되지 않았어요 — 손님 화면에는 오류 안내가 나갔어요)';
    if (st.out && st.out.error && meta) { const { tools, card, cards, quote, ...rest } = meta; meta = { ...rest, case_error: st.out.error.code || 'error' }; }   // 미확정 금액(도구 결과·카드)은 남기지 않음(Codex C6)   // 손님이 보지 못한 답·금액을 기록에 남기지 않음(교차 검수 P2-3)
    userText = userText && maskFreeText(String(userText)); reply = reply && maskFreeText(String(reply));
    if (st.out && st.out.ok && !st.out.replay) userText = '';   // 이번 턴 손님 글은 보드 접수(p_logs)가 이미 넣음 — 두 번 남기지 않음
    // 이번 턴에 보드 접수가 확정됐으면 어느 경로(일반·문의·다회·최소미달·대체 답)의 기록이든 답 행에 접수 키·회차 → 보드 이관 대조(B9)가 revision.client_key로 짝 지음
    if (st.out && st.out.ok && st.turn) meta = { ...(meta || {}), case: { client_key: st.turn.clientKey, rev: st.out.rev, ...(st.out.replay ? { replay: true } : {}) } };
  }
  const rows = [], rk = fixedRk || randomBytes(8).toString('hex');   // 고정 rk(재전송 답 행): 보드가 같은 상담·역할·rk를 한 번만 넣음   // 손님 말·답 두 행에 같은 지문(시간 초과로 처음 기록이 들어갔어도 복구 행과 짝 지음)
  if (userText) rows.push({ session_id: sid, role: 'user', content: cut(userText, 6000), meta: { rk }, page: cut(page, 30) || null });
  if (reply) rows.push({ session_id: sid, role: 'assistant', content: cut(reply, 6000), meta: { ...(meta || {}), rk }, page: cut(page, 30) || null });
  if (!rows.length) return { ok: false };
  let r = await addRows(key, rows);
  if (!r.ok && !r.timeout) { await new Promise((ok) => setTimeout(ok, 300)); r = await addRows(key, rows); }
  return r.ok ? r : { ...r, rows, at: new Date().toISOString() };
}

module.exports = { logChat, sessionOk, addRows };
