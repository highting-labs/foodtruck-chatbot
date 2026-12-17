// api/consult/current.js — 이어서 하기: 서버 최신 회차로 화면 복원(M0 §1-4·§2-2, 10장 C-2·C-5)
// GET ?sid=…, 토큰은 X-Consult-Token 헤더. draft면 {rev:0, snapshot:null, status_for_customer:'draft'}
// active면 고객용 투영만 돌려줌(연락처는 가림, info 원문·diff·직원 상태 없음). 투영은 C2 모듈(src/consult/snapshot.js publicView)
const { guard, send, fail, readCredential } = require('../../src/consult/http.js');
const { resumeCheck, caseCurrent } = require('../../src/consult/board-rpc.js');

let projector = null;
// 투영 모듈(C2)이 아직 없거나 투영이 실패하면 null — 500 대신 503으로 답하고 원본을 내보내지 않음(GPT C1 검수)
function project(row) {
  let fn = projector;
  if (!fn) { try { fn = require('../../src/consult/snapshot.js').publicView; } catch (e) { return null; } }
  try { return fn(row.quote, row.info, { gate: 'open' }) || null; } catch (e) { return null; }
}

async function handler(req, res) {
  if (!guard(req, res, ['GET'])) return;
  const cred = readCredential(req, req.query && req.query.sid);
  if (!cred) return fail(res, 403, 'resume_invalid');
  const c = await resumeCheck(cred);
  if (!c.ok) return fail(res, 503, 'store_unavailable');
  if (!c.valid) return fail(res, 403, 'resume_invalid');
  if (c.state === 'draft') return send(res, 200, { ok: true, sid: cred.sid, rev: 0, snapshot: null, status_for_customer: 'draft' });
  const cur = await caseCurrent({ caseId: c.caseId || cred.sid });
  if (!cur.ok || !cur.data) return fail(res, 503, 'store_unavailable');
  const snapshot = project(cur.data);
  if (!snapshot) return fail(res, 503, 'store_unavailable');
  return send(res, 200, { ok: true, sid: cred.sid, rev: cur.data.rev, snapshot, status_for_customer: cur.data.status_for_customer || 'received' });
}
handler.setProjector = (fn) => { projector = fn; };
module.exports = handler;
