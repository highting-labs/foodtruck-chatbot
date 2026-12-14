// src/chat/log-recovery.js — 접수 턴의 상담 기록(보드 chat_logs) 저장 실패 복구(#292)
// 운영에는 시트 기록이 없어 상담 기록이 담당자가 연락처를 볼 유일한 곳. 직원 문자는 이미 갔을 수 있으므로 문자는 다시 보내지 않고 기록만 다시 넣는다.
//  - 실패한 기록 행(손님 말 + 답·접수 meta)을 서버 열쇠로 암호화(AES-256-GCM, 상담 번호에 묶음)해 손님 화면 상태(state.rec)에 맡김
//    → 화면은 내용을 읽거나 바꿀 수 없음(바꾸면 열리지 않음: 가짜 접수 행을 보드에 넣을 수 없음). 원문은 이미 그 브라우저 대화 보관에 있는 것과 같음
//  - 다음 요청(손님 말) 또는 화면의 조용한 복구 요청(recover)에서 열어 다시 저장, 성공하면 rec·장부 nb(보드 미저장) 표시를 지움
//  - 다시 넣는 행에는 meta.recovered(처음 저장하려던 시각)와 같은 rk를 붙임 — 처음 저장이 사실 들어갔던 경우(시간 초과)에도 보드가 같은 기록으로 알아봄
// 열쇠는 전달 영수증과 같은 서버 비밀값에서 용도별로 파생(값은 내보내지 않음). 열쇠가 없으면 맡기지 않음(예전과 같음)
const crypto = require('node:crypto');
const { addRows } = require('../integrations/chat-log.js');

const TTL_MS = 3 * 24 * 60 * 60 * 1000;   // 3일: 손님이 그 안에 다시 오거나 화면이 열려 있으면 복구
const MAX_REC = 160000;                    // 맡기는 글 크기 상한(암호문 길이, 손님 말·답 각 6,000자 + meta 두 묶음 정도)

function key() {
  const s = process.env.RECEIPT_SECRET || process.env.ANTHROPIC_API_KEY || process.env.CHAT_LOG_KEY;
  return s ? crypto.createHash('sha256').update('foodtruck-chatlog-recovery-v1|' + s).digest() : null;
}

/** 실패한 기록 행 → 화면에 맡길 암호문(문자열). 열쇠·행이 없거나 너무 크면 null */
function sealRec(rows, sessionId, at, now = Date.now()) {
  const k = key(), sid = String(sessionId || '');
  if (!k || !sid || !Array.isArray(rows) || !rows.length) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  c.setAAD(Buffer.from('rec|' + sid));
  const body = Buffer.concat([c.update(JSON.stringify({ v: 1, t: now, at: at || new Date(now).toISOString(), rows })), c.final()]);
  const out = Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
  return out.length <= MAX_REC ? out : null;
}

/** 맡긴 암호문 열기 → { at, rows } 또는 null(변조·다른 상담·만료·형식 틀림) */
function openRec(rec, sessionId, now = Date.now()) {
  const k = key(), sid = String(sessionId || '');
  if (!k || !sid || typeof rec !== 'string' || rec.length > MAX_REC) return null;
  try {
    const b = Buffer.from(rec, 'base64url');
    if (b.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12));
    d.setAAD(Buffer.from('rec|' + sid));
    d.setAuthTag(b.subarray(12, 28));
    const p = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
    if (!p || p.v !== 1 || !Number.isInteger(p.t) || now - p.t > TTL_MS || p.t - now > 60000 || !Array.isArray(p.rows) || !p.rows.length) return null;
    if (!p.rows.every((r) => r && r.session_id === sid && ['user', 'assistant'].includes(r.role))) return null;
    return { at: String(p.at || ''), rows: p.rows };
  } catch (e) { return null; }
}

/** 맡긴 기록 다시 저장 → { status: 'saved' | 'failed' | 'invalid'(열 수 없음 — 버림) | 'none', rest(실패 때 아직 못 넣은 행) }. 직원 문자는 보내지 않음 */
async function recoverRec(rec, sessionId) {
  if (!rec) return { status: 'none' };
  const key = process.env.CHAT_LOG_KEY;
  const p = openRec(rec, sessionId);
  if (!p) return { status: 'invalid' };
  if (!key) return { status: 'failed' };
  // 손님 말 행에는 바로 뒤 답 행의 rk를 같이 붙여 한 묶음으로 알아보게. 처음 저장하려던 시각은 행마다(_at, 넣을 때는 뺌)
  const rows = p.rows.map((r, i) => {
    const { _at, ...row } = r, next = p.rows[i + 1];
    const rk = r.role === 'user' ? (next && next.role === 'assistant' && next.meta && next.meta.rk) || null : (r.meta && r.meta.rk) || null;
    return { ...row, meta: { ...(r.meta || {}), ...(rk ? { rk } : {}), recovered: { at: String(_at || p.at || '') } } };
  });
  for (let i = 0; i < rows.length; i += 4) {   // chat_log_add는 한 번에 4행까지
    const r = await addRows(key, rows.slice(i, i + 4));
    if (!r.ok) return { status: 'failed', ...(i ? { rest: p.rows.slice(i) } : {}) };   // 이미 넣은 묶음은 빼고 남은 행만 다시 맡김
  }
  return { status: 'saved' };
}

module.exports = { sealRec, openRec, recoverRec };
