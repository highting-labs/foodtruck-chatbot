const test = require('node:test');
const assert = require('node:assert/strict');
const { urgentEventDays, withUrgentEventGuidance } = require('../src/utils/urgent-event.js');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead',
  SHEET_WEBHOOK_URL: 'https://sheet.test/lead', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
const handler = require('../api/chat.js');

const BEFORE_MIDNIGHT = Date.parse('2026-12-31T14:59:59.999Z');
const AFTER_MIDNIGHT = Date.parse('2026-12-31T15:00:00.000Z');

test('한국 자정과 연도 경계에서 오늘·내일·모레만 급건', () => {
  const cases = [
    ['오늘 행사 가능할까요?', 0], ['내일 커피차 가능한가요?', 1], ['모레로 해 주세요', 2],
    ['글피에 행사예요', null], ['12월 31일 행사', 0], ['1월 1일 행사', 1], ['1월 2일 행사', 2], ['1/2 행사', 2], ['2027/1/2 행사', 2],
    ['2027-01-03 행사', null], ['2026년 1월 1일 행사', null], ['2월 30일 행사', null],
    ['내일 말고 글피 행사로 바꿔 주세요', null], ['내일 연락 주세요. 1월 3일 행사예요.', null],
    ['견적서 내일까지 보내 주세요', null], ['내일 견적서를 받고 싶어요', null], ['Can I get the quote tomorrow?', null],
    ['12월 31일 행사예요. 견적서는 내일까지 부탁해요', 0], ['The day after tomorrow, can we book?', 2],
  ];
  for (const [text, expected] of cases) assert.equal(urgentEventDays(text, BEFORE_MIDNIGHT), expected, text);
  assert.equal(urgentEventDays('2026-12-31 행사', AFTER_MIDNIGHT), null);
  assert.equal(urgentEventDays('2027-01-01 행사', AFTER_MIDNIGHT), 0);
  assert.equal(urgentEventDays('2027-01-03 행사', AFTER_MIDNIGHT), 2);
  assert.equal(urgentEventDays('2월 29일 행사', Date.parse('2028-02-27T01:00:00Z')), 2);
});

const modelText = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
const modelTool = (id, name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });

async function run(t, input, script) {
  t.mock.method(Date, 'now', () => AFTER_MIDNIGHT);
  const calls = { model: [], lead: [], sheet: [], log: [] };
  const fakeResponse = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : null;
    if (url === 'https://api.anthropic.com/v1/messages') {
      calls.model.push(body);
      assert.ok(script.length, '예상한 모델 호출만 허용');
      return fakeResponse(script.shift());
    }
    if (url === 'https://slack.test/lead') { calls.lead.push(body); return fakeResponse({}); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return fakeResponse({}); }
    if (url === 'https://sb.test/rest/v1/rpc/chat_log_add') { calls.log.push(body); return fakeResponse({}); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus?') || url === 'https://sb.test/rest/v1/rpc/capacity_check') return fakeResponse({}, 500);
    throw new Error(`예상하지 않은 요청: ${url}`);
  });
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ method: 'POST', headers: {}, body: { messages: [{ role: 'user', content: input }], sessionId: 'urgent-test-001', page: 'test' } }, res);
  assert.equal(res.code, 200);
  assert.equal(script.length, 0);
  return { ...res.body, calls };
}

test('날짜만 물어도 급건 안내가 나오고 연락 예정일·글피 문의는 기존 흐름을 유지', async (t) => {
  for (const [message, urgent] of [['모레 행사 가능한가요?', true], ['글피 행사 가능한가요?', false], ['견적서 내일까지 받을 수 있나요?', false]]) {
    await t.test(message, async (st) => {
      const r = await run(st, message, [modelText(urgent ? '네, 가능합니다. 행사 지역과 인분을 알려 주세요.' : '행사 지역과 인분을 알려 주세요.')]);
      assert.match(r.reply, /행사 지역과 인분/);
      assert.doesNotMatch(r.reply, /네, 가능합니다/);
      assert.equal(r.reply.includes('1877-6901'), urgent);
      assert.equal(r.reply.includes('맞춤 출력물은 제작이 어려울 수 있어요'), urgent);
      assert.equal(r.calls.model[0].system.some((block) => block.text.includes('일정 가능·불가')), urgent);
      assert.equal(r.calls.lead.length, 0);
    });
  }
});

test('급건 안내는 계산 합계와 한 건의 정상 접수를 보존하고 일정·출력물 확약을 제거', async (t) => {
  const phone = '010-0000-0199';
  const r = await run(t, `내일 강남구 행사, 베이직세트 200잔, 14시 시작, 전기 있어요. ${phone}`, [
    modelTool('q1', 'calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2027-01-02', startTime: '14:00', powerAvailable: true }),
    modelTool('q2', 'submit_lead', { contactName: '미기재', phone, eventDate: '2027-01-02', menu: '베이직세트 200잔' }),
    modelText('내일 행사는 가능합니다. 현수막 제작 가능합니다. 행사 당일에도 카드 결제가 가능해요. **합계 800,000원** (부가세 별도)'),
  ]);
  assert.match(r.reply, /합계 800,000원/);
  assert.doesNotMatch(r.reply, /행사는 가능합니다|현수막 제작 가능합니다/);
  assert.match(r.reply, /카드 결제가 가능해요/);
  assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);
  assert.match(r.reply, /맞춤 출력물은 제작이 어려울 수 있어요/);
  assert.match(r.reply.trim().split('\n').pop(), /상담 접수 완료/);
  assert.equal(r.calls.lead.length, 1);
  assert.match(r.calls.lead[0].text, /800,000원/);
  assert.equal(r.calls.sheet.length, 1);
  assert.equal(r.calls.log.length, 1);
});

test('급건 안내: "대부분 진행 가능해요"·"문제없이 진행하실 수 있어요"도 확약으로 지우고 다른 문장은 보존(전수 검수 REQ-092)', () => {
  const out = withUrgentEventGuidance('내일 행사는 대부분 진행 가능해요. 내일도 문제없이 진행하실 수 있어요. 행사 당일에도 카드 결제가 가능해요. 메뉴를 알려 주세요.', false);
  assert.doesNotMatch(out, /대부분 진행 가능|문제없이 진행하실/);
  assert.match(out, /카드 결제가 가능해요/);
  assert.match(out, /메뉴를 알려 주세요/);
  assert.match(out, /1877-6901/);
});
