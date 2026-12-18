// api/consult/opening.js — AI 상담 첫 멘트·추천 버튼(간편견적 작성 정도별, 사용자 결정 12-18). 모델·보드 저장 없음
// POST { draft?, rev? } → { ok, stage, reply, chips:[{label}], draft }. rev ≥ 1이면 접수 뒤 이어서 상담용(draft 무시)
// 홈페이지는 돌려받은 draft를 접수 전 /api/chat 턴의 body.draft로 그대로 보냄(모델 메모용)
const { guard, send, fail } = require('../../src/consult/http.js');
const { getQuickMenuData } = require('../../src/consult/quick-input.js');
const { readDraft, opening } = require('../../src/consult/opening.js');

module.exports = async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (b.rev !== undefined && (!Number.isSafeInteger(b.rev) || b.rev < 0)) return fail(res, 400, 'invalid', { fields: [{ field: 'rev', reason: 'invalid' }] });
  if (b.rev >= 1) return send(res, 200, { ok: true, ...opening(null, true), draft: null });
  let data = {};
  if (b.draft !== undefined) data = await getQuickMenuData().catch(() => ({}));
  const r = b.draft === undefined ? { draft: {} } : readDraft(b.draft, data);
  if (r.fields) return fail(res, 400, 'invalid', { fields: r.fields });
  return send(res, 200, { ok: true, ...opening(r.draft), draft: r.draft });
};
