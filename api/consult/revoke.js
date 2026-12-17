// api/consult/revoke.js — [새로 시작]: 서버 자격 폐기(M0 §1-2, 10장 C-2). 본문 {sid}, 토큰은 X-Consult-Token 헤더
// 자격이 틀려도 같은 응답(403 resume_invalid) — 상담이 있는지 알려 주지 않음. 서버 상담 기록은 지우지 않음
const { guard, send, fail, readCredential } = require('../../src/consult/http.js');
const { resumeCheck, resumeRevoke } = require('../../src/consult/board-rpc.js');

module.exports = async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const cred = readCredential(req, req.body && req.body.sid);
  if (!cred) return fail(res, 403, 'resume_invalid');
  // 확인은 읽기뿐이라 한 번 다시 물음 — 보드 DB는 200(0.6초)인데 챗봇이 실패로 본 일(홈페이지 E2E f0fe87cd, 08:56:19Z)
  let c = await resumeCheck(cred);
  if (!c.ok) c = await resumeCheck(cred);
  if (!c.ok) return fail(res, 503, 'store_unavailable');
  if (!c.valid) return fail(res, 403, 'resume_invalid');
  const r = await resumeRevoke(cred);
  if (!r.ok) return fail(res, 503, 'store_unavailable');
  // 확인과 폐기 사이에 다른 탭이 먼저 폐기했거나 만료됨 → 자격 없음과 같은 응답(다시 시도해도 같음)
  if (!r.revoked) return fail(res, 403, 'resume_invalid');
  return send(res, 200, { ok: true });
};
