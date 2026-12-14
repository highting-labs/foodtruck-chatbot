// test/round6.test.js — 6차 사용자 검수 실패 사례 회귀 시험(우유 음료 문의·복귀 명세·손님이 고른 세트)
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
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-5555-0199';
const calcOf = (r) => r.meta.tools.find((t) => t.name === 'calculate_quote');
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';
const CALCY = (name) => tool('calculate_quote', { items: [{ name, servings: 200 }], region: '용인', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true });
const FIRST = [U(`간편세트 200잔 12월 24일 용인 14시 전기 돼요. ${PHONE}`), A('**합계 760,000원** (확정 전 예상 금액)\n\n' + MARK)];
const COND0 = { items: [{ name: '간편세트(커피음료 4종)', unitPrice: 3300, servings: 200, amount: 660000 }], costs: { 출장비: 100000 }, sub: 760000, rg: '서울·경기남부', power: 'yes', date: '2026-12-24', start: '14:00' };

// ── P1-1: 우유 음료를 묻기만 한 말("변경 가능한가요?"·"가능할까요"·"추가하면 얼마인가요?")은 변경이 아님 ──
for (const q of ['카페라떼로 변경 가능한가요?', '카페라떼도 가능할까요', '카페라떼 추가하면 얼마인가요?']) {
  test(`6차 P1-1: "${q}"는 질문 — 견적·구성 그대로, 변경 접수 알림 없음`, async () => {
    const { milkWish, milkQuestion } = require('../src/chat/request-parsers.js');
    assert.deepEqual(milkWish([q]), []);
    assert.equal(milkQuestion(q), '카페라떼');
    const r = await run({ messages: [...FIRST, U(q)], state: { type: 'catering', quote: 'ok', cond: COND0 },
      script: [CALCY('간편세트(커피음료 4종)'), tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '카페라떼로 변경' }), text('**합계 760,000원** (확정 전 예상 금액)')] });
    const c = calcOf(r);
    assert.equal(c.input.milkDrinks, undefined);
    assert.equal(c.subtotal, 760000);
    assert.equal(r.calls.sms.length, 0);
    assert.equal(r.meta.milkQuestionGuard, true);
  });
}

// ── P1-3: 손님이 직접 고른 위 세트는 유지(모델이 혼자 올린 세트만 되돌림) ──
test('6차 P1-3: 간편세트 견적 뒤 "베이직세트 7종으로 바꾸고 바닐라라떼 넣어 주세요" — 베이직세트 유지, 우유 음료 가격은 운영 매니저 확인', async () => {
  const r = await run({ messages: [...FIRST, U('베이직세트 7종으로 바꾸고 바닐라라떼 넣어 주세요')], state: { type: 'catering', quote: 'ok', cond: COND0 },
    script: [CALCY('베이직세트(커피음료 7종)'), text('**합계 800,000원** (확정 전 예상 금액)')] });
  const c = calcOf(r);
  assert.equal(c.items[0].name, '베이직세트(커피음료 7종)');
  assert.equal(c.items[0].unitPrice, 3500);
  assert.equal(r.meta.milkSetRevert, undefined);
  assert.deepEqual(c.input.milkDrinks, ['바닐라라떼']);
  if (process.env.SHOW) console.log(r.calls.sms.join('\n---\n'), '\n', r.reply);
  assert.equal(r.calls.sms.length, 1);   // 접수된 대화의 견적 변경 — 서버가 변경으로 전달
  assert.match(r.calls.sms[0], /⚠ 우유 음료 변경 요청\(바닐라라떼\) — 베이직세트\(커피음료 7종\) 변경 가격은 운영 매니저 확인/);
  assert.match(r.calls.sms[0], /베이직세트\(커피음료 7종\) 3,500원 × 200잔 = 700,000원/);
  // 모델이 혼자 올린 세트는 여전히 되돌림(손님 말에 세트 이름 없음)
  const up = await run({ messages: [...FIRST, U('바닐라라떼 넣어 주세요')], state: { type: 'catering', quote: 'ok', cond: COND0 },
    script: [CALCY('베이직세트(커피음료 7종)'), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(calcOf(up).items[0].name, '간편세트(커피음료 4종)');
  assert.ok(up.meta.milkSetRevert);
});

test('6차 P2: 카페라떼를 원한 뒤 바닐라라떼로 바꾸면 카페라떼 요청은 지움("○○로 바꿔"·"A에서 B로 교체"), "도 추가"면 둘 다', () => {
  const { milkWish } = require('../src/chat/request-parsers.js');
  assert.deepEqual(milkWish(['카페라떼 넣어 주세요', '바닐라라떼로 바꿔 주세요']), ['바닐라라떼']);
  assert.deepEqual(milkWish(['카페라떼 넣어 주세요', '카페라떼에서 바닐라라떼로 교체해 주세요']), ['바닐라라떼']);
  assert.deepEqual(milkWish(['카페라떼 넣어 주세요', '바닐라라떼로 변경할게요']), ['바닐라라떼']);
  assert.deepEqual(milkWish(['카페라떼 넣어 주세요', '바닐라라떼도 추가해 주세요']), ['카페라떼', '바닐라라떼']);
  assert.deepEqual(milkWish(['카페라떼 넣어 주세요', '아메리카노를 바닐라라떼로 바꿔 주세요']), ['카페라떼', '바닐라라떼']);   // 아메리카노를 바꾸는 말
});

test('6차 P2: 바꾼 뒤 알림의 우유 음료 표시는 바닐라라떼만', async () => {
  const hist = [...FIRST, U('카페라떼 넣어 주세요'), A('- 간편세트(커피음료 4종) 3,500원 × 200잔 — 700,000원\n└ 바꿀 음료: 카페라떼 (담당자 확인 후 확정)\n**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK)];
  const r = await run({ messages: [...hist, U('바닐라라떼로 바꿔 주세요')], state: { type: 'catering', quote: 'ok', cond: COND_MILK0() },
    script: [CALCY('간편세트(커피음료 4종)'), tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '카페라떼 → 바닐라라떼' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(calcOf(r).input.milkDrinks, ['바닐라라떼']);
  assert.match(r.calls.sms[0], /우유 음료 변경\(바닐라라떼\)/);
  assert.doesNotMatch(r.calls.sms[0].replace(/^바뀐 내용:.*$/m, ''), /카페라떼/);   // 바뀐 내용 줄("카페라떼 → 바닐라라떼") 말고는 카페라떼가 남지 않음
});
function COND_MILK0() { return { items: [{ name: '간편세트(커피음료 4종)', unitPrice: 3500, servings: 200, amount: 700000 }], costs: { 출장비: 100000 }, sub: 800000, rg: '서울·경기남부', power: 'yes' }; }

// ── P1-2: 우유 음료 변경(800,000원) 뒤 기본 구성 복귀(760,000원) — 알림 명세도 최신 견적 ──
const COND_MILK = { items: [{ name: '간편세트(커피음료 4종)', unitPrice: 3500, servings: 200, amount: 700000 }], costs: { 출장비: 100000 }, sub: 800000, rg: '서울·경기남부', power: 'yes', date: '2026-12-24', start: '14:00' };
const MILK_HIST = [...FIRST, U('바닐라라떼 넣어 주세요'), A('- 간편세트(커피음료 4종) 3,500원 × 200잔 — 700,000원\n└ 바꿀 음료: 바닐라라떼 (담당자 확인 후 확정)\n**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK)];
const LEAD_BACK = (extra = {}) => tool('submit_lead', Object.assign({ contactName: '미기재', phone: PHONE, isUpdate: true, changes: '바닐라라떼 취소, 기본 구성' }, extra));
for (const [name, script, bounced] of [
  // 다시 계산하지 않고 접수하려 하면 서버가 접수를 미루고 다시 계산하게 함 → 다시 계산한 결과로 접수
  ['모델이 다시 계산하지 않고 접수', [LEAD_BACK({ quote: '760,000원' }), CALCY('간편세트(커피음료 4종)'), LEAD_BACK(), text('기본 구성으로 바꿔 **합계 760,000원** (확정 전 예상 금액)')], true],
  ['모델이 다시 계산하고 접수', [CALCY('간편세트(커피음료 4종)'), LEAD_BACK(), text('**합계 760,000원** (확정 전 예상 금액)')], false],
]) {
  test(`6차 P1-2: 기본 구성 복귀 알림의 견적·명세·변경 내역이 모두 최신 견적 760,000원(${name})`, async () => {
    const r = await run({ messages: [...MILK_HIST, U('바닐라라떼는 빼고 기본 구성으로 해 주세요')], state: { type: 'catering', quote: 'ok', cond: COND_MILK }, script });
    const sms = r.calls.sms.join('\n---\n');
    if (process.env.SHOW) console.log(sms);
    assert.equal(r.calls.sms.length, 1);
    assert.equal(r.meta.milkRecalcGuard, bounced || undefined);
    assert.match(sms, /변경: 견적 800,000원 → 760,000원/);
    assert.match(sms, /견적: 760,000원 \(부가세 별도\) · 부가세 포함 836,000원/);
    const spec = sms.slice(sms.indexOf('견적 명세'));
    assert.doesNotMatch(spec, /직전 견적 기준|800,000|3,500원|700,000/);
    assert.match(spec, /간편세트\(커피음료 4종\) 3,300원 × 200잔 = 660,000원/);
    assert.match(spec, /합계 760,000원\(부가세 별도\) · 부가세 포함 836,000원/);
    assert.doesNotMatch(sms, /우유 음료 변경|바닐라라떼\)/);
    // 상담 상태도 최신 견적
    assert.equal(r.body.state.cond.sub, 760000);
  });
}
