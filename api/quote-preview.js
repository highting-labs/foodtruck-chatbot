// 접수 전 메뉴·입력 확인(M0 §2-2·§2-4). 응답은 금액 없는 줄만 허용한다.
const { guard, send, fail } = require('../src/consult/http.js');
const { checkRate, LIMITS } = require('../src/utils/rate-limit.js');
const { readBody, maskRequest, readQuickInput, calculateQuick, getQuickMenuData, menuVersion, setMenuSource } = require('../src/consult/quick-input.js');

LIMITS['quote-preview'] = LIMITS.chat;
const EVENT_FILL = { date: 'undecided', start: '10:00', end: '12:00', loc: '미정' };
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
    if (typeof data.version !== 'string' || !data.version) return fail(res, 503, 'menu_unavailable');   // 판 없는 대체 메뉴로는 미리보기도 하지 않음(메뉴 목록·접수와 같게)
    // 메뉴 단계 미리보기(M0 흐름 3): 행사 칸이 비어 있으면 검사하지 않고 자리값으로 채운다. 채운 칸은 그대로 검사.
    const event = input.event && typeof input.event === 'object' && !Array.isArray(input.event) ? input.event : {};
    const blank = Object.keys(EVENT_FILL).filter((k) => event[k] == null || event[k] === '');
    const filled = { ...input, event: { ...event, ...Object.fromEntries(blank.map((k) => [k, EVENT_FILL[k]])) } };
    const parsed = readQuickInput(filled, data);
    if (parsed.fields.length) return fail(res, 400, 'invalid', { fields: parsed.fields });
    const calc = calculateQuick(parsed, data);
    const status = blank.length && calc.status === 'ok' ? 'review' : calc.status;   // 행사 정보 전에는 확정 판정을 내지 않음
    const lines = parsed.picks.map(({ line }) => ({ ...line, name: line.name.replace(monetaryText, '').trim(),
      unit: line.unit.replace(monetaryText, '').trim(), message: line.message.replace(monetaryText, '').trim() }));
    return send(res, 200, { ok: true, lines, status, menu_version: menuVersion(data) });
  } catch {
    return fail(res, 503, 'store_unavailable');
  }
}

handler.setMenuSource = setMenuSource;
module.exports = handler;
