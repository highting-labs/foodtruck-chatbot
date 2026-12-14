// 12-14 출시 전 시험 REQ-089 관찰: "가스 사용은 불가하고 전기는 있어요"의 '불가'를 전기 불가로 읽어 자가발전기 비용이 붙던 일
// 가스 조건(담당자 메모)은 그대로, 전기는 손님 말대로. 실제 발송 없음(fetch 모의, 가짜 번호)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
});
delete process.env.STAFF_NOTIFY;
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const PHONE = '010-0000-0199';
const BASIC = '베이직세트(커피음료 7종)';
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
// 좌·우 무료 기준(좌우 비용 뺀 공급가 100만 원) 아래: 베이직 180잔 + 부산 출장비 = 930,000원
const calculate = (input = {}) => tool('calculate_quote', { items: [{ name: BASIC, servings: 180 }], region: '부산 중구', startTime: '14:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });

async function run(messages, script, state, sessionId = 'test-gas-power') {
  const calls = { slack: [], sheet: [], board: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch, now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 3, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url === 'https://slack.test/lead') { calls.slack.push(body.text); return json({}); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0, '모델 응답 다 씀');
  const meta = calls.board.flatMap((b) => b.p_rows).find((row) => row.role === 'assistant')?.meta || {};
  const tools = meta.tools || [];
  return { ...res.body, calls, meta, quote: tools.filter((t) => t.name === 'calculate_quote').pop(), leadTool: tools.find((t) => t.name === 'submit_lead') };
}
const genCost = (q) => (q?.costs?.자가발전기 || 0);
const { withoutGasClauses } = require('../src/chat/gas-policy.js');
const { readMultiSite } = require('../src/chat/multi-site-flow.js');

test('가스 구절을 빼고 전기 조건을 읽음', () => {
  assert.equal(withoutGasClauses('가스 사용은 불가하고 전기는 있어요.'), '전기는 있어요.');
  assert.equal(withoutGasClauses('가스 불가, 전기 가능'), '전기 가능');
  assert.equal(withoutGasClauses('전기도 안 되고 가스도 불가해요'), '전기도 안 되고');
  assert.equal(withoutGasClauses('가스랑 전기 둘 다 안 돼요'), '가스랑 전기 둘 다 안 돼요');
  assert.equal(withoutGasClauses('전기 없어요'), '전기 없어요');
  // 서술어가 가스 쪽에만 붙으면 원문 그대로(전기 없음이 사라지지 않게, #302 독립 검수)
  for (const t of ['전기, 가스 다 안 돼요', '전기, 가스 모두 불가예요', '전기, 가스 둘 다 없어요', '가스는 불가하고 전기도 마찬가지예요', '가스도 안 되고 전기도요', 'power, gas not available', '전기 있냐고 물었더니, 가스 포함 다 없대요', '전기 있는지 봤는데 가스랑 다 안 돼요']) assert.equal(withoutGasClauses(t), t, t);
});

test('가스 불가 + 전기 있음: 발전기 비용 없음, 가스 메모는 유지(단일 행사)', async () => {
  const said = `강남 베이직세트 200잔, 12월 22일 12시, 가스 사용은 불가하고 전기는 있어요. ${PHONE}`;
  const r = await run([user(said)], [tool('calculate_quote', { items: [{ name: BASIC, servings: 200 }], region: '강남구', startTime: '12:00', eventDate: '2026-12-22', powerAvailable: true }), tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('예상 견적이에요.')]);
  assert.equal(genCost(r.quote), 0, '자가발전기 비용 없음');
  assert.equal(r.state.cond.power, 'yes');
  assert.match(r.leadTool.input?.note || JSON.stringify(r.leadTool), /가스 사용 불가/, '담당자 메모에 가스 불가');
  const no = await run([user(`강남 베이직세트 200잔, 12월 22일 12시, 전기도 안 되고 가스도 불가해요. ${PHONE}`)], [tool('calculate_quote', { items: [{ name: BASIC, servings: 200 }], region: '강남구', startTime: '12:00', eventDate: '2026-12-22', powerAvailable: true }), text('예상 견적이에요.')], undefined, 'test-gas-power-2');
  assert.ok(genCost(no.quote) > 0, '전기 없음이면 발전기 비용 유지');
  // 앞 턴 '전기 돼요' 뒤 정정 — 전기 없음으로 바뀌고 발전기 비용 유지
  for (const [i, fix] of ['다시 확인하니 전기, 가스 다 안 돼요.', '정정할게요, 가스는 불가하고 전기도 마찬가지예요.'].entries()) {
    const start = user(`강남 베이직세트 200잔, 12월 22일 12시, 전기 돼요. ${PHONE}`);
    const r2 = await run([start, bot('예상 견적이에요.'), user(fix)], [tool('calculate_quote', { items: [{ name: BASIC, servings: 200 }], region: '강남구', startTime: '12:00', eventDate: '2026-12-22', powerAvailable: false }), text('바꾼 견적이에요.')], undefined, 'test-gas-power-fix-' + i);
    assert.equal(r2.state.cond.power, 'no', fix);
    assert.ok(genCost(r2.quote) > 0, fix + ' → 발전기 비용');
  }
});

test('다회 행사: "모든 장소 가스 불가, 전기는 있어요"는 전기 가능', () => {
  const data = { travel: { '서울·경기남부': 100000 }, fees: { gen: 50000 }, menus: [{ name: '간편세트(커피음료 4종)', cat: '커피음료', price: 3300, min: 50 }] };
  const c = readMultiSite(['경기권 35곳 간편세트 각 장소 200잔', '모든 장소 가스 사용은 불가하고 전기는 있어요'], data);
  assert.equal(c.power, 'yes');
  const n = readMultiSite(['경기권 35곳 간편세트 각 장소 200잔', '모든 장소 전기 사용 불가입니다'], data);
  assert.equal(n.power, 'no');
  assert.equal(readMultiSite(['경기권 35곳 간편세트 각 장소 200잔', '모든 장소 전기, 가스 다 안 돼요'], data).power, 'no');
});
