// test/min-block.test.js — 최소 주문 미달이 풀리기 전에는 연락처 카드·대략 금액 버튼·연락처 유도·자동 접수를 하지 않음(이슈 #85 2차 실무 검수)
// 바깥 서비스는 전부 가짜. 실제 문자·시트·보드 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  LEAD_SMS_ENABLED: 'true', // 알림 내용 검사는 문자 경로로(#108 뒤 기본은 Slack 전용)
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const handler = require('../api/chat.js');
const { calculateQuote } = require('../src/quote/quote-engine.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'm' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const calls = { sms: [], model: 0 };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model++; if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook' || u === 'https://slack.test/quote' || u.includes('/rpc/chat_log_add')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'min-block-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const SMALL = { items: [{ name: '간편세트(커피음료 4종)', servings: 50 }, { name: '츄러스(30cm)', servings: 50 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true };
const BIG = { items: [{ name: '간편세트(커피음료 4종)', servings: 100 }, { name: '츄러스(30cm)', servings: 100 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true };
const CARD = '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
const MIN_ASK = '최소 주문은 음식값 600,000원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 285,000원이 모자라요. ① 모자란 285,000원을 \'최소 주문 금액 맞춤\'으로 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?';
const MIN_REPLY = text(MIN_ASK + '\n견적서를 받으실 연락처를 남겨 주시면 담당자가 확인해 드려요.');
const noNudge = (r) => { assert.equal(r.body.card, undefined); assert.ok(!/연락처를 남겨|견적서를 받으실|대략 금액만|담당자가 확인해 드려요/.test(r.reply), r.reply); };

test('계산 확인: 간편 50잔 + 츄러스 50인분 = 음식값 315,000원, 285,000원 부족 / 각 100이면 630,000원', async () => {
  const s = await calculateQuote(SMALL); assert.equal(s.status, 'below_minimum'); assert.equal(s.foodValue, 315000); assert.equal(s.short, 285000);
  const b = await calculateQuote(BIG); assert.equal(b.status, 'ok'); assert.equal(b.foodValue, 630000);
});

test('미달(연락처 전): 카드·대략 금액 버튼·연락처 유도 없이 부족 금액과 두 방법만, 상태에 미달 기록', async () => {
  const r = await run({ messages: [U('커피랑 츄러스 같이 주문할 수 있나요?'), A('네, 함께 주문하실 수 있어요.'), U('간편세트 커피 50잔이랑 츄러스 50인분 12월 20일 용인 14시, 전기 가능해요')], script: [tool('calculate_quote', SMALL), MIN_REPLY] });
  noNudge(r);
  assert.match(r.reply, /285,000원이 모자라요/);
  assert.equal(r.body.state.quote, 'below_minimum');
  assert.equal(r.calls.sms.length, 0);
});

test('미달 상태에서 카드를 건너뛴(대략 금액) 손님도 [견적서 받기]·대략 금액 안내 없음', async () => {
  const r = await run({ messages: [U('간편세트 50잔이랑 츄러스 50인분 12월 20일 용인 14시, 전기 가능'), A(CARD), U('번호 없이 대략 금액만 보기')], script: [tool('calculate_quote', SMALL), MIN_REPLY] });
  noNudge(r);
  assert.ok(!/\[견적서 받기\]/.test(r.reply));
});

test('미달 상태가 여러 턴 이어지면(계산 없이 질문만) 카드를 다시 띄우지 않음 — 상태로 판단, 상태가 없으면 직전 답으로 판단', async () => {
  const msgs = [U('간편세트 50잔이랑 츄러스 50인분이요'), A(MIN_ASK), U('최소 주문 금액은 왜 있는 거예요?')];
  const withState = await run({ messages: msgs, state: { type: 'catering', quote: 'below_minimum' }, script: [text('트럭·인력 운영 기준이라서요. 연락처를 남겨 주시면 담당자가 확인해 드려요.')] });
  noNudge(withState);
  assert.equal(withState.body.state.quote, 'below_minimum');
  const noState = await run({ messages: msgs, script: [text('운영 기준이라서요. 견적서 받기로 번호를 남겨 주세요.')] });
  noNudge(noState);
});

test('"최소 금액에 맞추지 말고 그냥 진행"은 모델 호출 없이 진행 불가와 두 방법 안내, "그러면 안 할게요"는 정중히 마무리, 접수 0', async () => {
  const base = [U('간편세트 50잔이랑 츄러스 50인분이요'), A(MIN_ASK)];
  const go = await run({ messages: [...base, U('최소 금액에 맞추지 말고 그냥 진행해 주세요.')], script: [] });
  assert.equal(go.calls.model, 0);
  assert.match(go.reply, /못 미치면 행사 진행이 어려워요/);
  assert.match(go.reply, /최소 주문 금액 맞춤/);
  noNudge(go);
  const no = await run({ messages: [...base, U('최소 금액에 맞추지 말고 그냥 진행해 주세요.'), A(go.reply), U('그러면 그냥 안 할게요')], script: [] });
  assert.equal(no.calls.model, 0);
  assert.match(no.reply, /양해 부탁드려요/);
  assert.equal(go.calls.sms.length + no.calls.sms.length, 0);
});

test('코드에 금액을 적지 않음: 최소 주문 안내(한국어·영어)와 지식 글의 금액은 계산 규칙 RULES·보드 메뉴판 값에서 옴', async () => {
  const { RULES } = require('../src/quote/quote-calc.js');
  const { knowledgeText } = require('../src/knowledge/knowledge.js');
  const k = knowledgeText({ fees: { print: 25000 } });   // 보드 출력물 가격이 바뀌면 안내 글도 바뀜
  assert.match(k, /미만이면 1장당 25,000원이에요/);
  assert.match(k, /X배너는 1장당 25,000원이에요/);
  assert.match(k, /좌·우 현수막 2장 — 50,000원/);
  assert.doesNotMatch(k, /20,000원|40,000원|\{\{/);
  assert.match(k, new RegExp(`음식값 ${RULES.MIN_FOOD / 10000}만 원`));
  assert.match(knowledgeText({ fees: {} }), /1장당 메뉴판 '출력물' 가격이에요/);   // 보드·사본 모두 없으면 지어내지 않음
  const base = [U('We need 50 cups of the 4-drink set and 50 churros'), A(MIN_ASK)];
  const go = await run({ messages: [...base, U('그냥 진행 please, just go ahead anyway')], script: [] });   // 영어 손님(한글 몇 자 섞임)
  assert.equal(go.calls.model, 0);
  assert.match(go.reply, new RegExp(`^Sorry, we cannot run an event below the minimum order \\(food total of ${RULES.MIN_FOOD.toLocaleString('en-US')} KRW`));
});

test('미달 상태에서 번호를 줘도 서버가 대신 접수하지 않음 — 손님이 연락을 분명히 요청하면 예외(기존 정책)', async () => {
  const msgs = (last) => [U('간편세트 50잔이랑 츄러스 50인분이요'), A(MIN_ASK), U(last)];
  const plain = await run({ messages: msgs('010-5555-0199 이거 제 번호예요'), state: { type: 'catering', quote: 'below_minimum' }, script: [text('번호 확인했어요. 두 방법 중 어떻게 할까요?')] });
  assert.equal(plain.calls.sms.length, 0);
  const call = await run({ messages: msgs('그냥 전화 주세요 010-5555-0199'), state: { type: 'catering', quote: 'below_minimum' }, script: [text('담당자가 연락드릴게요.')] });
  assert.equal(call.calls.sms.length, 1);
  assert.match(call.calls.sms[0], /최소 주문 금액 미달/);
});

test('미달이 풀리면 정상 흐름: 수량을 각 100으로 늘리면(630,000원) 연락처 카드, 부족액 추가에 동의하면(맞춤) 정상 견적', async () => {
  const more = await run({ messages: [U('간편세트 50잔이랑 츄러스 50인분이요'), A(MIN_ASK), U('그럼 각각 100개로 늘릴게요. 12월 20일 용인 14시, 전기 가능')], state: { type: 'catering', quote: 'below_minimum' },
    script: [tool('calculate_quote', BIG), text('간편세트 100잔, 츄러스 100인분으로 확인했어요.')] });
  assert.equal(more.body.card, 'ask');
  assert.equal(more.body.state.quote, 'ok');
  const agree = await run({ messages: [U('간편세트 50잔이랑 츄러스 50인분이요. 010-5555-0199'), A(MIN_ASK), U('①로 할게요')], state: { type: 'catering', quote: 'below_minimum' },
    script: [tool('calculate_quote', Object.assign({}, SMALL, { topUpAgreed: true })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('- 최소 주문 금액 맞춤 — 285,000원\n**합계 700,000원** (확정 전 예상 금액)')] });
  assert.equal(agree.body.state.quote, 'ok');
  assert.equal(agree.calls.sms.length, 1);
  assert.match(agree.calls.sms[0], /최소 주문 금액 맞춤 \+285,000원/);
});

test('메뉴별 최소 수량 미달(츄러스 30인분)도 카드·연락처 유도 없음', async () => {
  const r = await run({ messages: [U('츄러스 30인분 12월 20일 용인 14시, 전기 가능')], script: [tool('calculate_quote', { items: [{ name: '츄러스(30cm)', servings: 30 }], region: '용인' }), text('츄러스는 최소 50인분부터 진행할 수 있어요. 50인분으로 계산해 볼까요? 연락처도 남겨 주세요.')] });
  noNudge(r);
  assert.equal(r.body.state.quote, 'below_min_servings');
});
