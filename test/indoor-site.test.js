// test/indoor-site.test.js — 실내 행사 상담(이슈 #134)·트럭 규격과 경사·배치 장소(이슈 #136)
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const handler = require('../api/chat.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'i' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const calls = { sms: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') return json(200, {});
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'site-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const sys = calls.model.map((b) => (b.system || []).map((s) => s.text).join('\n')).join('\n');
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, sys, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-5555-0199';
const SET4 = '간편세트(커피음료 4종)';
const CALC = (extra = {}) => tool('calculate_quote', Object.assign({ items: [{ name: SET4, servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }, extra));
const calcIn = (r) => r.meta.tools.find((t) => t.name === 'calculate_quote').input;

// ── #134 실내 행사 ──
test('#134: 실내(강당) 행사면 모델이 옵션을 빠뜨려도 실내부스 1회 150,000원을 계산에 넣고, 모델에게 체크리스트·확약 금지 안내', async () => {
  const r = await run({ messages: [U(`12월 24일 강남구 회사 강당에서 실내 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(calcIn(r).extras, [{ name: '실내부스', qty: 1 }]);
  assert.equal(r.meta.indoorBoothGuard, 1);
  assert.match(r.sys, /실내 진행이에요/);
  assert.match(r.sys, /엘리베이터·카트\(구르마\)/);
  assert.match(r.sys, /확약하지 말고/);
  assert.match(r.sys, /실내부스 사례 사진은 서버가 붙이니/);   // 12-08 사례 사진 받음(#134)
  const sms = r.calls.sms[0];
  assert.match(sms, /- 실내부스 1회: 150,000원/);
  assert.match(sms, /⚠ 실내 행사 — 진행 가능 여부 담당자 확인/);
  assert.match(sms, /세팅 비용은 행사 1건당 1회 반영\(부스 수·일수와 상관없음\)/);
});

test('#134: 실내부스는 행사 1건당 1회(12-02 실무 확정) — "부스 2개"·모델이 qty 2를 넣어도 1회, 손님이 부스 없이 트럭에서 배식한다고 하면 넣지 않음', async () => {
  const two = await run({ messages: [U('실내 행사인데 부스 2개로 하고 싶어요. 간편세트 200잔 12월 24일 강남구 14시 전기 돼요')], state: { type: 'catering' },
    script: [CALC({ extras: [{ name: '실내부스', qty: 2 }] }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(calcIn(two).extras, [{ name: '실내부스', qty: 1 }]);
  assert.match(two.sys, /부스 수·일수와 상관없이 행사 1건당 한 번이에요/);
  const no = await run({ messages: [U('실내 행사장 앞 주차장에서 트럭에서 바로 배식할게요. 간편세트 200잔 12월 24일 강남구 14시 전기 돼요')], state: { type: 'catering' },
    script: [CALC(), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.equal(calcIn(no).extras, undefined);
});

test('#134: 실내 이야기가 없는 행사는 실내부스를 넣지 않고 실내 안내도 없음', async () => {
  const r = await run({ messages: [U('간편세트 200잔 12월 24일 강남구 공원 광장 14시 전기 돼요')], state: { type: 'catering' }, script: [CALC(), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.equal(calcIn(r).extras, undefined);
  assert.doesNotMatch(r.sys, /실내 진행이에요/);
});

// ── #136 트럭 규격·경사·진입 높이 ──
test('#136: 첫 항목별 견적에 트럭 배치 조건 한 줄(규격 약 값·경사·진입 높이), 다음 견적에는 다시 붙이지 않음', async () => {
  const first = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 공원 14시 전기 돼요. ${PHONE}`)], state: { type: 'catering' }, script: [CALC(), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.match(first.reply, /🚚 트럭 배치: 1톤 트럭 기준 길이 약 5m·폭 약 2m·높이 약 3m, 행사 때 윙\(옆면\)을 열면 높이 약 5m/);
  assert.match(first.reply, /현장 확인 후 안내/);
  assert.match(first.reply, /경사가 심한 곳에서는 진행할 수 없어요/);   // 12-02 실무 확정: 심한 경사는 진행 불가
  const second = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 공원 14시 전기 돼요. ${PHONE}`), A(first.reply), U('300잔으로 바꾸면요?')], state: first.body.state,
    script: [CALC({ items: [{ name: SET4, servings: 300 }] }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(second.reply, /🚚 트럭 배치/);
});

test('#136: 영어 손님 답에는 한국어 배치 줄을 붙이지 않음', async () => {
  const r = await run({ messages: [U('We need 200 cups of the 4-drink coffee set on Dec 24 in Gangnam-gu at 2pm, power is available')], state: { type: 'catering' },
    script: [CALC(), text('**Total 760,000 KRW** (estimate)')] });
  assert.doesNotMatch(r.reply, /트럭 배치/);
});

test('#136: 경사·지하 주차장 이야기를 하면 모델에게 규격(약)·현장 확인·확약 금지 안내, 알림에 배치 조건 표시', async () => {
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구, 14시 전기 돼요. 행사장 가는 길이 경사가 좀 있고 지하 주차장으로 들어가야 해요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.match(r.sys, /경사·진입 높이·지하 이야기를 했어요/);
  assert.match(r.sys, /경사가 심한 곳에서는 진행할 수 없고/);
  assert.match(r.sys, /경사 각도·높이 기준이나 "가능해요" 같은 안전 확약은 만들지 마세요/);
  assert.match(r.calls.sms[0], /⚠ 배치 조건 언급\(경사·진입 높이·지하\) — 현장 확인 필요/);
  assert.match(r.calls.sms[0], /빈 칸:[^\n]*배치 공간\(경사·진입 높이\)/);
});

test('경사·진입 조건이 "없다"고 한 말은 배치 조건 언급으로 보지 않음 — 모델 안내·알림 모두, 모르겠다는 말은 그대로 경고(테스터 #168)', async () => {
  const { siteSaid, SLOPE_SAID, ENTRY_SAID } = require('../src/chat/site-checks.js');
  assert.equal(siteSaid(ENTRY_SAID, '진입 제한 없어요'), false);
  assert.equal(siteSaid(ENTRY_SAID, '지하 주차장 아니에요'), false);
  assert.equal(siteSaid(SLOPE_SAID, '경사는 없고 평지예요'), false);
  assert.equal(siteSaid(ENTRY_SAID, '높이 제한이 있는지 모르겠어요'), true);
  assert.equal(siteSaid(ENTRY_SAID, '경사 괜찮아요. 근데 지하 주차장이에요'), true);
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구, 14시 전기 돼요. 경사 없는 평지이고 진입 제한 없어요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.sys, /경사·진입 높이·지하 이야기를 했어요/);
  assert.doesNotMatch(r.calls.sms[0], /⚠ 배치 조건 언급/);
});

// ── 테스터 G20 재현 ──
test('G20 ②: 접수 뒤 "부스는 2개로" — 실내부스는 행사 1건당 1회라 그대로 1회(12-02 실무 확정)', async () => {
  const first = `12월 24일 강남구 회사 강당에서 실내 행사 해요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`;
  const state = { type: 'catering', cond: { power: 'yes', start: '14:00', extras: [{ name: '실내부스', qty: 1 }] } };
  const r = await run({ messages: [U(first), A('**합계 910,000원** (확정 전 예상 금액)'), U('부스는 2개로 해 주세요.')], state,
    script: [CALC({ extras: [{ name: '실내부스', qty: 2 }] }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.sys, /부스 수를 2개로 정했어요/);
  assert.deepEqual(calcIn(r).extras, [{ name: '실내부스', qty: 1 }]);
  assert.equal(r.meta.indoorBoothGuard, 1);
});

test('G20R 사소: 부스 2개라고 해도 알림의 실내 행사 줄·견적 명세는 1회', async () => {
  const r = await run({ messages: [U(`12월 24일 강남구 강당에서 실내 행사, 부스 2개로 해 주세요. 간편세트 200잔 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.match(r.calls.sms[0], /세팅 비용은 행사 1건당 1회 반영/);
  assert.match(r.calls.sms[0], /- 실내부스 1회: 150,000원/);
});

test('G20 ①⑦: 손님이 전기를 말하지 않았는데 모델이 전기 가능으로 넣으면 빼고, 카드 대신 전기부터 물음', async () => {
  const r = await run({ messages: [U('12월 24일 강남구 회사 강당에서 실내 행사 해요. 간편세트 200잔, 14시 시작이에요.')], state: { type: 'catering' },
    script: [CALC(), text('전기(220V) 연결이 가능한지 알려 주시겠어요?')] });
  assert.equal(r.meta.powerGuessGuard, true);
  assert.equal(calcIn(r).powerAvailable, undefined);
  assert.ok(r.meta.tools.find((t) => t.name === 'calculate_quote').waitConditions.includes('전기(220V) 연결 가능 여부'));
});
