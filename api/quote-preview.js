// 접수 전 메뉴·입력 확인(M0 §2-2·§2-4). 응답은 금액 없는 줄만 허용한다.
const { guard, send, fail } = require('../src/consult/http.js');
const { checkRate, LIMITS } = require('../src/utils/rate-limit.js');
const { readBody, maskRequest, readQuickInput, calculateQuick, getQuickMenuData, menuVersion, setMenuSource } = require('../src/consult/quick-input.js');

LIMITS['quote-preview'] = LIMITS.chat;
const monetaryText = /[₩$]\s*\d[\d,.]*|\d[\d,.\s]*(?:억(?:\s*\d+)?|만(?:\s*\d+)?|천)?\s*(?:원(?![가-힣])|KRW\b|won\b)/gi;

async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const body = readBody(req.body);
  const input = maskRequest(body && (Object.hasOwn(body, 'input') ? body.input : body));
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(res, 400, 'invalid', { fields: [{ field: 'input', reason: 'required' }] });
  const rate = await checkRate('quote-preview', req);
  if (!rate.ok) return fail(res, 429, 'rate_limited', { retry_after: rate.why === 'min' ? 60 : 3600 });

  try {
    const data = await getQuickMenuData();
    const parsed = readQuickInput(input, data);
    if (parsed.fields.length) return fail(res, 400, 'invalid', { fields: parsed.fields });
    const { status } = calculateQuick(parsed, data);
    const lines = parsed.picks.map(({ line }) => ({ ...line, name: line.name.replace(monetaryText, '').trim(),
      unit: line.unit.replace(monetaryText, '').trim(), message: line.message.replace(monetaryText, '').trim() }));
    return send(res, 200, { ok: true, lines, status, menu_version: menuVersion(data) });
  } catch {
    return fail(res, 503, 'store_unavailable');
  }
}

handler.setMenuSource = setMenuSource;
module.exports = handler;
