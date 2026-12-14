// test/policy-1202.test.js — 12-02 실무 확정 정책: 우유 음료 변경 가격, 트럭 여러 대 요청, 실내부스 1건당 1회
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
  state = require('./server-ledger.js').withServerLedger(messages, 'site-test-0001', state);   // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속)
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'site-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const sys = calls.model.map((b) => (b.system || []).map((s) => s.text).join('\n')).join('\n');
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, sys, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-5555-0199';
const CALC = (name, extra = {}) => tool('calculate_quote', Object.assign({ items: [{ name, servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }, extra));
const calcOf = (r) => r.meta.tools.find((t) => t.name === 'calculate_quote');
const LEAD = tool('submit_lead', { contactName: '미기재', phone: PHONE });

// ── 우유 음료 변경(12-02): 기본 구성에 없는 우유 음료면 실속→간편, 간편→베이직 1잔 가격, 베이직·클래식은 운영 매니저 확인 ──
test('실속세트에서 기본 구성에 없는 우유 음료로 바꾸면 간편세트 1잔 가격으로 계산하고 알림에 표시', async () => {
  const r = await run({ messages: [U(`실속세트 200잔 12월 24일 강남구 14시 전기 돼요. 아메리카노 대신 카페라떼로 바꿔 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('실속세트(커피음료 2종)'), LEAD, text('**합계 760,000원** (확정 전 예상 금액)')] });
  const c = calcOf(r);
  assert.deepEqual(c.input.milkDrinks, ['카페라떼']);
  assert.equal(c.subtotal, 3300 * 200 + 100000);   // 간편 3,300원 × 200 + 출장비
  assert.equal(c.items[0].name, '실속세트(커피음료 2종)');   // 세트 이름·가짓수는 그대로, 가격만 위 세트
  assert.match(r.sys + JSON.stringify(r.calls.model.map((b) => b.messages)), /간편세트\(커피음료 4종\) 1잔 가격/);
  assert.match(r.calls.sms[0], /⚠ 우유 음료 변경\(카페라떼\) — 실속세트\(커피음료 2종\)를 간편세트\(커피음료 4종\) 1잔 가격으로 계산/);
});

test('간편세트에서 기본 구성에 없는 우유 음료를 넣으면 베이직세트 1잔 가격', async () => {
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼도 넣어 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), LEAD, text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(r).subtotal, 3500 * 200 + 100000);
  assert.match(r.calls.sms[0], /베이직세트\(커피음료 7종\) 1잔 가격으로 계산/);
});

test('베이직세트에서 기본 구성에 없는 우유 음료면 가격은 그대로 두고 운영 매니저 확인, 기본 구성에 있는 라떼면 표시 없음', async () => {
  const r = await run({ messages: [U(`베이직세트 200잔 12월 24일 강남구 14시 전기 돼요. 유자차 대신 바닐라라떼로 해 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('베이직세트(커피음료 7종)'), LEAD, text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(r).subtotal, 3500 * 200 + 100000);
  assert.match(JSON.stringify(r.calls.model.map((b) => b.messages)), /변경 시 가격은 운영 매니저가 확인해서 안내드려요/);
  assert.match(r.calls.sms[0], /⚠ 우유 음료 변경 요청\(바닐라라떼\) — 베이직세트\(커피음료 7종\) 변경 가격은 운영 매니저 확인/);
  const same = await run({ messages: [U(`베이직세트 200잔 12월 24일 강남구 14시 전기 돼요. 카페라떼 넣어 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('베이직세트(커피음료 7종)'), LEAD, text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(same.calls.sms[0], /우유 음료/);   // 카페라떼는 베이직 기본 구성(여름·겨울 모두)
});

test('우유 음료를 묻기만 하거나 다시 뺐으면 가격을 올리지 않음', async () => {
  const ask = await run({ messages: [U('간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 라떼도 되나요?')], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(ask).input.milkDrinks, undefined);
  assert.equal(calcOf(ask).subtotal, 3300 * 200 + 100000);
  const back = await run({ messages: [U('간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼 넣어 주세요'), A('네'), U('바닐라라떼는 빼 주세요')], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(back).subtotal, 3300 * 200 + 100000);
});

// ── 트럭 여러 대(12-02): 견적은 1대 기준, 대수는 운영 매니저가 확인 ──
test('트럭 여러 대를 원하면 1대 기준 견적 + 모델에게 매니저 확인 안내, 알림에 표시', async () => {
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 트럭 3대로 와 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), LEAD, text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(r).subtotal, 3300 * 200 + 100000);
  assert.match(r.sys, /손님이 트럭 3대를 원해요/);
  assert.match(r.sys, /운영 매니저가 확인해서 안내드려요/);
  assert.match(r.calls.sms[0], /⚠ 트럭 3대 요청\(손님 말\) — 견적은 1대 기준, 대수·금액은 운영 매니저 확인 후 안내/);
  const one = await run({ messages: [U('간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 트럭 몇 대 오나요?')], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), text('**합계 760,000원**')] });
  assert.doesNotMatch(one.sys, /트럭 .*를 원해요/);
});

test('트럭 3대 요청 뒤 "1대로 할게요"처럼 트럭이라는 말 없이 줄이면 대수 요청을 지움 — 안내·알림 모두(리뷰 #156)', async () => {
  const { trucksAsked } = require('../src/chat/site-checks.js');
  assert.equal(trucksAsked('트럭 3대요. 한 대만 할게요'), null);
  assert.equal(trucksAsked('트럭 3대요. 발전기 1대 필요해요'), 3);   // 다른 장비 대수는 상관없음
  assert.equal(trucksAsked('발전기 1대요'), null);
  assert.equal(trucksAsked('트럭 3대요. 1대로 하다가 다시 트럭 2대로요'), 2);
  const msgs = [U('간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 트럭 3대로 와 주세요.'), A('**합계 760,000원** (확정 전 예상 금액)'), U(`아 그냥 1대로 할게요 ${PHONE}`)];
  const r = await run({ messages: msgs, state: { type: 'catering' }, script: [CALC('간편세트(커피음료 4종)'), LEAD, text('**합계 760,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.sys, /트럭 3대를 원해요/);
  assert.doesNotMatch(r.calls.sms[0], /⚠ 트럭 .*요청/);
});

test('트럭 배치 안내: 윙(옆면)을 열면 높이가 약 5m(리뷰 #156)', () => {
  const { TRUCK_SPEC } = require('../src/chat/site-checks.js');
  assert.match(TRUCK_SPEC, /윙\(옆면\)을 열면 높이 약 5m/);
  assert.match(require('fs').readFileSync(require.resolve('../src/knowledge/knowledge.js'), 'utf8'), /윙\(옆면\)을 열면 높이 약 5m/);
});

// ── 실내부스(12-02): 행사 1건당 1회 — 빠른 견적과 같은 계산 규칙에서도 ──
test('계산 규칙: 실내부스는 수량을 넣어도 1회 금액', () => {
  const { calc } = require('../src/quote/quote-calc.js');
  const items = [{ name: '간편세트', price: 3300, qty: 200 }];
  assert.equal(calc({ items, boothQty: 3 }, { booth: 150000 }).booth, 150000);
  assert.equal(calc({ items, boothQty: 0 }, { booth: 150000 }).booth, 0);
});

// ── #156 후속(Codex 리뷰·테스터 G24) ──
test('우유 음료: 기본 구성으로 되돌림·"대신 ○○도 되나요?" 질문은 가격을 올리지 않고, 빼기와 넣기가 한 말에 있으면 넣은 것만', () => {
  const { milkWish } = require('../src/chat/request-parsers.js');
  assert.deepEqual(milkWish(['바닐라라떼 넣어 주세요', '기본 구성으로 해 주세요']), []);
  assert.deepEqual(milkWish(['아메리카노 대신 카페라떼도 되나요?']), []);
  assert.deepEqual(milkWish(['카페라떼는 빼고 바닐라라떼 넣어 주세요']), ['바닐라라떼']);
  assert.deepEqual(milkWish(['아메리카노 대신 카페라떼로 바꿔 주세요']), ['카페라떼']);
});

test('G24-1 #2: 보드 기타 메뉴의 "아메리카노"처럼 세트 음료와 이름이 같은 추가 메뉴는 추가 요청 메뉴로 잡지 않음', () => {
  const { extrasSaid } = require('../src/chat/request-parsers.js');
  const extras = [{ name: '아메리카노', cat: '기타 메뉴' }, { name: '랍스터롤', cat: '기타 메뉴' }];
  assert.deepEqual(extrasSaid(extras, ['실속세트 200잔, 아메리카노 대신 카페라떼로 바꿔 주세요']), []);
  assert.deepEqual(extrasSaid(extras, ['랍스터롤도 되나요?']), ['랍스터롤']);
});

test('G24-1 #2: 모델이 quote에 "최소 금액 미달 아님"이라고 써도 상태 줄에 최소 금액 미달을 붙이지 않음', async () => {
  const r = await run({ messages: [U(`실속세트 200잔 12월 24일 강남구 14시 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('실속세트(커피음료 2종)'), tool('submit_lead', { contactName: '미기재', phone: PHONE, quote: '700,000원 (최소 금액 미달 아님)' }), text('**합계 700,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.calls.sms[0].split('\n')[1], /최소 금액 미달/);
});

test('G25: 우유 음료 변경 견적은 답의 구성 줄 아래에 바꿀 음료 한 줄, 알림의 음료 구성 줄도 "기존 세트 기준"이라 쓰지 않음', async () => {
  const reply = '- 간편세트(커피음료 4종) 3,500원 × 200잔 — 700,000원\n└ 기본 구성: 아메리카노·애플캐모마일·유자차·핫초코\n- 출장비(강남구) — 100,000원\n**합계 800,000원** (확정 전 예상 금액)';
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼도 넣어 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), tool('submit_lead', { contactName: '미기재', phone: PHONE, drinkChoice: '변경 문의: 바닐라라떼 추가 · 담당자 확인' }), text(reply)] });
  const ls = r.reply.split('\n'), at = ls.findIndex((l) => /^└ 기본 구성/.test(l));
  assert.equal(ls[at + 1], '└ 바꿀 음료: 바닐라라떼 (담당자 확인 후 확정)');
  assert.equal(r.meta.milkWishLineGuard, true);
  assert.match(r.calls.sms[0], /손님이 음료 변경을 문의함\(아래 음료 구성 칸\) · 견적은 우유 음료 변경으로 위 세트 가격 적용/);
  assert.doesNotMatch(r.calls.sms[0], /견적은 기존 세트 기준/);
  // 모델이 이미 그 음료를 적었으면 다시 넣지 않음
  const has = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼도 넣어 주세요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), text(reply.replace('핫초코', '핫초코\n└ 바꿀 음료: 바닐라라떼 (담당자 확인 후 확정)'))] });
  assert.equal((has.reply.match(/바닐라라떼/g) || []).length, 1);
});

// ── 우유 음료 질문(12-02 사용자 결정): 질문 턴은 알림 없이 위 세트 가격 안내, 다음 말에서 별말 없으면 문의로 한 번 전달 ──
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';
const FIRST = [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. ${PHONE}`), A('**합계 760,000원** (확정 전 예상 금액)\n\n' + MARK)];
test('우유 음료 질문 턴: 모델이 변경 접수를 불러도 보내지 않고, 답에 위 세트 가격 줄', async () => {
  const r = await run({ messages: [...FIRST, U('라떼도 되나요?')], state: { type: 'catering' },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '라떼 문의' }), text('라떼도 가능해요.')] });
  assert.equal(r.calls.sms.length, 0);
  assert.equal(r.meta.milkQuestionGuard, true);
  assert.match(r.reply, /실속세트 → 간편세트 가격\(1잔 3,300원\), 간편세트 → 베이직세트 가격\(1잔 3,500원\)\. 베이직·클래식 세트는 운영 매니저가 확인/);
  assert.match(r.sys + JSON.stringify(r.calls.model.map((b) => b.messages)), /우유 들어간 음료를 묻기만 했어요/);
});

test('우유 음료 질문 다음 말에서 별말 없으면 담당자에게 문의로 한 번 전달, 바꾸거나 기본으로 정하면 전달 안 함', async () => {
  const asked = [...FIRST, U('라떼도 되나요?'), A('바꾸시면 베이직세트 가격이 적용돼요.')];
  const quiet = await run({ messages: [...asked, U('주차는 어디에 하면 되나요?')], state: { type: 'catering' }, script: [text('주차는 행사장 측과 협의해 주세요.')] });
  assert.equal(quiet.calls.sms.length, 1);
  assert.match(quiet.calls.sms[0], /⚠ 우유 음료 문의\(라떼\) — 손님이 묻기만 하고 바꿀지는 말하지 않음/);
  assert.equal(quiet.meta.milkAskLead, true);
  const later = await run({ messages: [...asked, U('주차는 어디에 하면 되나요?'), A('협의해 주세요.'), U('감사합니다')], state: { type: 'catering' }, script: [text('감사합니다.')] });
  assert.equal(later.calls.sms.length, 0);   // 한 번만
  const keep = await run({ messages: [...asked, U('아 그럼 라떼는 괜찮아요, 기본 구성으로 해 주세요')], state: { type: 'catering' }, script: [text('기본 구성 그대로 진행할게요.')] });
  assert.equal(keep.calls.sms.length, 0);
});

test('우유 음료 질문 턴: 모델이 손님 세트 가격만 말해도 세트별 안내 줄은 붙음(테스터 G27-1)', async () => {
  const r = await run({ messages: [...FIRST, U('라떼도 되나요?')], state: { type: 'catering' }, script: [text('네, 바꾸시면 베이직세트 1잔 가격(3,500원)이 적용돼요.')] });
  assert.match(r.reply, /실속세트 → 간편세트 가격\(1잔 3,300원\)/);
  assert.equal((r.reply.match(/실속세트 → 간편세트 가격/g) || []).length, 1);
});

test('우유 음료로 바꿀 때 모델이 세트를 한 단계 위로 바꿔 넣으면 직전 세트로 되돌리고 위 세트 가격 적용(테스터 G27-2-add)', async () => {
  const cond = { items: [{ name: '간편세트(커피음료 4종)', unitPrice: 3300, servings: 200, amount: 660000 }], costs: { 출장비: 100000 }, sub: 760000 };
  const r = await run({ messages: [...FIRST, U('아메리카노 대신 카페라떼도 되나요?'), A('바꾸시면 베이직세트 가격이 적용돼요.'), U('그럼 카페라떼로 넣어 주세요')], state: { type: 'catering', quote: 'ok', cond },
    script: [CALC('베이직세트(커피음료 7종)'), text('카페라떼로 다시 계산했어요.')] });
  const c = calcOf(r);
  assert.equal(c.items[0].name, '간편세트(커피음료 4종)');
  assert.equal(c.items[0].unitPrice, 3500);
  assert.deepEqual(c.input.milkDrinks, ['카페라떼']);
  assert.deepEqual(r.meta.milkSetRevert, { from: '베이직세트(커피음료 7종)', to: '간편세트(커피음료 4종)' });
});

// ── 리뷰 #160·161 경계 조건 ──
test('우유 음료 판정은 문장·마디별: 빼 달라는 말 뒤 다른 질문이 있어도 빼기 반영, 마디 안의 질문은 넣지 않음, 질문·확정 기준이 같음', () => {
  const { milkWish, milkQuestion } = require('../src/chat/request-parsers.js');
  assert.deepEqual(milkWish(['바닐라라떼 넣어 주세요', '바닐라라떼는 빼 주세요. 전기는 필요한가요?']), []);
  assert.deepEqual(milkWish(['카페라떼는 빼고 바닐라라떼도 되나요?']), []);
  assert.deepEqual(milkWish(['바닐라라떼 넣어 주세요. 주차는 어디에 하나요?']), ['바닐라라떼']);
  assert.equal(milkQuestion('바닐라라떼는 빼 주세요. 전기는 필요한가요?'), null);
  assert.equal(milkQuestion('카페라떼로 넣어 주세요'), null);
  assert.equal(milkQuestion('라떼 200잔도 되나요?'), '라떼');
});

test('숫자가 들어간 우유 음료 질문도 변경 접수를 막고, 같은 말에 다른 변경(날짜)이 있으면 막지 않음(리뷰 #161)', async () => {
  const num = await run({ messages: [...FIRST, U('라떼 200잔도 되나요?')], state: { type: 'catering' },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '라떼 문의' }), text('라떼도 가능해요.')] });
  assert.equal(num.calls.sms.length, 0);
  assert.equal(num.meta.milkQuestionGuard, true);
  const date = await run({ messages: [...FIRST, U('날짜를 12월 20일로 바꿔 주세요. 라떼도 되나요?')], state: { type: 'catering' },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '날짜 12월 20일' }), text('날짜 바꿔 전달했어요.')] });
  assert.equal(date.calls.sms.length, 1);
  assert.equal(date.meta.milkQuestionGuard, undefined);
});

test('알림의 "앞서 보여 준 견적에 반영됨"은 가장 최근 견적 답의 바꿀 음료 줄이 지금 원하는 음료를 담을 때만(리뷰 #161)', async () => {
  const q = (d) => `- 간편세트(커피음료 4종) 3,500원 × 200잔 — 700,000원\n└ 기본 구성: 아메리카노·애플캐모마일·유자차·핫초코\n└ 바꿀 음료: ${d} (담당자 확인 후 확정)\n**합계 800,000원** (확정 전 예상 금액)`;
  const base = [U('간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼 넣어 주세요')];
  // 최근 견적에 바닐라라떼가 반영됨 → 반영됨
  const same = await run({ messages: [...base, A(q('바닐라라떼')), U(PHONE)], state: { type: 'catering' }, script: [tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('접수했어요.')] });
  assert.match(same.calls.sms[0], /⚠ 우유 음료 변경\(바닐라라떼\) — 앞서 보여 준 견적에 반영됨/);
  // 그 뒤 카페라떼로 바꿨는데 최근 견적이 아직 바닐라라떼 → 반영 안 됨
  const diff = await run({ messages: [...base, A(q('바닐라라떼')), U(`바닐라라떼 대신 카페라떼로 바꿔 주세요 ${PHONE}`)], state: { type: 'catering' }, script: [tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('접수했어요.')] });
  assert.match(diff.calls.sms[0], /⚠ 우유 음료 변경 요청\(카페라떼\) — 이번 접수 견적에 반영 안 됨/);
});

// ── 릴리스 #168 통합 확인 사소 건(테스터 G31-2 실제 답으로 재현) ──
test('우유 음료 질문 턴: 15종·간식 메뉴판을 붙이지 않고, 다른 세트로 바꾸라는 문장은 빼되 가격 적용 문장은 남김', async () => {
  const model = '네, 라떼류도 가능해요. 다만 간편세트 기본 구성에는 우유가 들어간 음료가 없어서, 라떼로 바꾸시면 베이직세트(커피음료 7종) 1잔 가격이 적용돼요. 라떼류로 바꾸시려면 베이직세트(7종)로 바꾸시는 방법도 있어요.\n\n그대로 간편세트로 진행하실지 알려 주세요.';
  const r = await run({ messages: [...FIRST, U('라떼도 되나요?')], state: { type: 'catering' }, script: [text(model)] });
  assert.doesNotMatch(r.reply, /menu-coffee-classic-chat|menu-snack-chat|간식도 같이/);
  assert.match(r.reply, /베이직세트\(커피음료 7종\) 1잔 가격이 적용돼요/);
  assert.doesNotMatch(r.reply, /베이직세트\(7종\)로 바꾸시는 방법/);
  assert.equal(r.meta.milkSetSwitchGuard, true);
  assert.match(r.reply, /실속세트 → 간편세트 가격\(1잔 3,300원\)/);
  assert.match(r.sys + JSON.stringify(r.calls.model.map((b) => b.messages)), /다른 세트로 바꾸라고 권하지도 마세요/);
});

test('바꿀 음료 줄을 모델이 제목 아래에 써도 품목 줄 아래 한 번만 남김(테스터 #168: 두 번 나옴)', async () => {
  const model = '**12월 24일 강남구 · 간편세트 200잔**\n└ 바꿀 음료: 바닐라라떼 (담당자 확인 후 확정)\n\n간편세트(커피음료 4종) — 3,500원 × 200잔 — 700,000원\n└ 아메리카노·애플캐모마일·유자차·핫초코\n출장비(강남구) — 100,000원\n**합계 800,000원** (확정 전 예상 금액)';
  const r = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼 넣어 주세요 ${PHONE}`)], state: { type: 'catering' }, script: [CALC('간편세트(커피음료 4종)'), LEAD, text(model)] });
  const ls = r.reply.split('\n');
  assert.equal(ls.filter((l) => /바꿀 음료:/.test(l)).length, 1);
  assert.match(ls[ls.findIndex((l) => /^└ 아메리카노/.test(l)) + 1], /^└ 바꿀 음료: 바닐라라떼/);
  // 제자리와 다른 자리에 둘 다 있으면 제자리 것만 남김
  const both = await run({ messages: [U(`간편세트 200잔 12월 24일 강남구 14시 전기 돼요. 바닐라라떼 넣어 주세요 ${PHONE}`)], state: { type: 'catering' },
    script: [CALC('간편세트(커피음료 4종)'), LEAD, text(model.replace('핫초코', '핫초코\n└ 바꿀 음료: 바닐라라떼 (담당자 확인 후 확정)'))] });
  assert.equal(both.reply.split('\n').filter((l) => /바꿀 음료:/.test(l)).length, 1);
  assert.match(both.reply, /핫초코\n└ 바꿀 음료: 바닐라라떼/);
});
