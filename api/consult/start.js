// api/consult/start.js — 접수 전 재접속 자격 선발급(M0 §1-2, 10장 C-1·C-2, GPT 선행 P1-1)
// 손님이 입력을 시작할 때 브라우저가 한 번 부름 → { sid, token }. 보드에는 sha256(token)만 draft(24시간, 상담 행 없음)로 저장
// 응답이 사라지면 브라우저가 다시 부름 → 다른 sid(아직 상담이 없으므로 중복 없음). sid는 늘 서버가 만듦
const { guard, send, fail, newSid, newToken, hashToken } = require('../../src/consult/http.js');
const { resumeIssue } = require('../../src/consult/board-rpc.js');
const { checkRate } = require('../../src/utils/rate-limit.js');

module.exports = async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const rate = await checkRate('start', req);
  if (!rate.ok) return fail(res, 429, 'rate_limited', { retry_after: rate.why === 'min' ? 60 : 3600 });
  const sid = newSid(), token = newToken();
  const r = await resumeIssue({ sid, tokenHash: hashToken(token) });
  if (!r.ok) return fail(res, 503, 'store_unavailable');
  return send(res, 200, { ok: true, sid, token });
};
