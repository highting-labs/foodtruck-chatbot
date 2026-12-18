// test/lead-flow.test.js — 상담 접수 흐름·견적 계산 회귀 시험
// 실행: node --test test/
// 바깥 서비스는 전부 가짜(fetch를 바꿔 끼움) — 모르는 주소로 나가면 시험이 실패한다. 실제 문자·시트·보드 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');

// 환경변수는 모듈을 읽기 전에(주소 상수가 읽는 시점에 정해짐). 전부 가짜 값.
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'true', // 기존 문자 경로의 회귀 시험은 명시적으로 활성화
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;

const handler = require('../api/chat.js');
const { calculateQuote } = require('../src/quote/quote-engine.js');
const { ownContacts, vetContact } = require('../src/inquiry/contact.js');

const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';
const MARK_UPDATE = '✅ 추가 정보 전달 완료 — 담당자에게 전달됐어요';
const MARK_CHANGE = '✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요';
const MARK_STORED ='✅ 상담 접수 완료 — 담당자가 확인 후 연락드려요';

// 모델 답 만들기
const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 't' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const BASIC200 = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구' };

/** 가짜 바깥 서비스와 함께 대화 한 턴을 돌린다. */
async function run({ messages, script, solapi = 'ok', slackLead = null, sheet = 'ok', chatlog = 'ok', sessionId = 'test-session-0001', state, ledger = true }) {
  // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속). ledger:false는 화면 글만 있고 서버 장부가 없는 경우(이전 화면·위조)
  if (ledger) state = require('./server-ledger.js').withServerLedger(messages, sessionId, state);
  const calls = { sms: [], slackLead: [], slackQuote: [], sheet: [], chatlog: [], model: 0, bodies: [], ops: [] };
  const queue = [...script];
  if (slackLead) process.env.SLACK_WEBHOOK_LEAD = 'https://slack.test/lead'; else delete process.env.SLACK_WEBHOOK_LEAD;
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  const claimed = new Set();
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model++; calls.bodies.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text ?? body.message); if (solapi === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); return solapi === 'ok' ? json(200, { statusCode: '2000', messageId: 'M' + calls.sms.length }) : json(400, { errorMessage: 'NotEnoughBalance' }); }
    if (u === 'https://slack.test/lead') { calls.slackLead.push(body.text); return json(slackLead === 'ok' ? 200 : 500, {}); }
    if (u === 'https://slack.test/quote') { calls.slackQuote.push(body.text); return json(200, {}); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(sheet === 'ok' ? 200 : 500, {}); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/chat_log_add')) { calls.chatlog.push(body.p_rows); return json(chatlog === 'ok' ? 200 : 500, {}); }
    // 직원 문자 선점·기록(#264): 선점이 확인돼야 보냄 — 이 실행 안에서 같은 키는 한 번만 선점
    if (u.startsWith('https://sb.test/rest/v1/rpc/staff_notice_claim')) return json(200, body.p_rows.map((r) => { const had = claimed.has(r.notice_key); claimed.add(r.notice_key); return { notice_key: r.notice_key, claimed: !had, accept_state: had ? 'accepted' : 'sending', message_id: null }; }));
    if (u.startsWith('https://sb.test/rest/v1/rpc/staff_notice_settle')) return json(200, body.p_rows.length);
    // 개발자 장애 알림 기록(#287): 장애 문자 꺼짐(OPS_ALERT 없음) → 기록만
    if (u.startsWith('https://sb.test/rest/v1/rpc/ops_alert_claim')) { calls.ops.push(body); return json(200, [{ alert_key: body.p_alert_key, claimed: true, send_state: body.p_send ? 'sending' : 'recorded' }]); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/capacity_check')) return json(500, {});   // 여유 조회는 실패로(없어도 접수는 됨)
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(500, {});            // 메뉴는 저장소의 스냅숏으로
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId, page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const logged = calls.chatlog.flat().find((r) => r.role === 'assistant');
  const leads = logged && logged.meta ? (logged.meta.tools || []).filter((t) => t.name === 'submit_lead') : [];
  return { reply: (res.body && res.body.reply) || '', body: res.body, code: res.code, calls, leads, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const lastLine = (s) => s.trim().split('\n').pop().trim();

// ───────── 견적 계산 회귀(계산기 결과가 바뀌면 여기서 걸림) ─────────
test('견적: 베이직세트 200잔 강남구 = 음식 70만 + 출장비 10만', async () => {
  const q = await calculateQuote(BASIC200);
  assert.equal(q.status, 'ok');
  assert.equal(q.foodValue, 700000);
  assert.equal(q.costs.출장비, 100000);
  assert.equal(q.subtotal, 800000);
  assert.equal(q.summaryLine, '**합계 800,000원** (확정 전 예상 금액)');   // 합계 줄에 "부가세 별도"를 붙이지 않음(12-01)
  assert.equal(q.costs.최소주문맞춤, 0);
});

test('견적: 실속세트 50잔은 최소 주문 금액 미달(45만 원 모자람) — 동의 전에는 더하지 않음', async () => {
  const q = await calculateQuote({ items: [{ name: '실속세트(커피음료 2종)', servings: 50 }], region: '강남구' });
  assert.equal(q.status, 'below_minimum');
  assert.equal(q.minimum, 600000);
  assert.equal(q.short, 450000);
});

test('견적: 최소 주문 금액 맞춤은 동의(topUpAgreed)했을 때만 더해짐', async () => {
  const q = await calculateQuote({ items: [{ name: '실속세트(커피음료 2종)', servings: 50 }], region: '강남구', topUpAgreed: true });
  assert.equal(q.status, 'ok');
  assert.equal(q.costs.최소주문맞춤, 450000);
  assert.equal(q.foodValue + q.costs.최소주문맞춤, 600000);
  assert.equal(q.subtotal, 700000);
});

test('견적: 최소 인분(50) 미만은 계산하지 않음', async () => {
  const q = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 30 }], region: '강남구' });
  assert.equal(q.status, 'below_min_servings');
});

test('견적: 인원을 200 → 250으로 바꾸면 음식값만 그만큼 늘어남', async () => {
  const a = await calculateQuote(BASIC200);
  const b = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 250 }], region: '강남구' });
  assert.equal(b.foodValue - a.foodValue, 3500 * 50);
  assert.equal(b.costs.출장비, a.costs.출장비);
});

test('견적: 전기가 없으면 자가발전기 비용이 붙고, 말하지 않았으면 붙지 않음', async () => {
  const none = await calculateQuote(BASIC200);
  const off = await calculateQuote(Object.assign({}, BASIC200, { powerAvailable: false }));
  assert.equal(none.costs.자가발전기, 0);
  assert.ok(off.costs.자가발전기 > 0);
  assert.equal(off.subtotal - none.subtotal, off.costs.자가발전기);
});

// 좌·우 추가 현수막: 1장당 20,000원 × 차량 대수, 100만 원 미만일 때 과금(2026-12-02 확정)
test('현수막: 차량 1대 — 좌측만·우측만 20,000원, 양쪽 40,000원, 고르지 않으면 0원', async () => {
  const none = await calculateQuote(Object.assign({}, BASIC200, { sideBanners: [] }));
  for (const [sides, cost] of [[['좌'], 20000], [['우'], 20000], [['좌', '우'], 40000]]) {
    const q = await calculateQuote(Object.assign({}, BASIC200, { sideBanners: sides }));
    assert.equal(q.trucks, 1);
    assert.equal(q.costs.좌우현수막, cost, sides.join('·'));
    assert.equal(q.subtotal - none.subtotal, cost);
  }
  assert.equal(none.costs.좌우현수막, 0);
  assert.deepEqual(none.banners.map((b) => [b.f, b.free]), [['상단', true], ['중앙', true]]);   // 상단·중앙은 기본 제공
});

// 차량 대수(이슈 #83): 일반 견적은 메뉴·인분과 상관없이 1대 기준. 대수가 정해진 계산(calc에 trucks를 넘김)에서는 현수막·출장비가 대수만큼
test('차량: 커피 300잔 + 츄러스 300인분도 차량 1대 기준 — 출장비 1대분, 좌·우 현수막 2장', async () => {
  const one = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 50 }, { name: '츄러스(30cm)', servings: 50 }], region: '강남구', topUpAgreed: true });
  const q = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }, { name: '츄러스(30cm)', servings: 300 }], region: '강남구', sideBanners: ['좌', '우'] });
  assert.equal(q.status, 'ok');
  assert.equal(q.trucks, 1);
  assert.equal(q.costs.출장비, one.costs.출장비);   // 인분이 600이어도 1대분
  assert.equal(q.costs.좌우현수막, 0);
  assert.ok(!q.notes.some((n) => /차량 2대/.test(n)));
  const big = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 1000 }], region: '강남구' });
  assert.equal(big.trucks, 1);
  assert.equal(big.costs.출장비, one.costs.출장비);
});

test('차량: 대수가 정해진 계산은 현수막·출장비가 대수만큼(#78 연동 유지) — 2대 한쪽 40,000원, 양쪽 80,000원', () => {
  const { calc } = require('../src/quote/quote-calc.js');
  const base = { items: [{ name: 'A', price: 3000, qty: 200 }], region: '강남구', travel: { 강남구: 100000 } };
  const one = calc(Object.assign({}, base, { trucks: 2, sides: { 우: true } }), { print: 20000 });
  const both = calc(Object.assign({}, base, { trucks: 2, sides: { 좌: true, 우: true } }), { print: 20000 });
  assert.equal(both.trucks, 2);
  assert.equal(both.travel, 200000);
  assert.equal(one.bannerCost, 40000);
  assert.equal(both.bannerCost, 80000);
  assert.equal(calc(Object.assign({}, base, { sides: { 좌: true, 우: true } }), { print: 20000 }).trucks, 1);   // 넘기지 않으면 1대
});

test('할인: 차량 1대 매출 기준으로만 안내하고 기준 금액은 말하지 않음, 여러 대 총액은 운영 확인으로', async () => {
  const { calc, DISCOUNT_NOTICE, RULES } = require('../src/quote/quote-calc.js');
  assert.equal(RULES.TWO_TRUCK_SERVINGS, undefined);
  assert.ok(!/200만|2,000,000|\d+\s?%/.test(DISCOUNT_NOTICE));
  const hi = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 600 }], region: '강남구' });   // 210만 + 출장비, 1대
  assert.equal(hi.discountable, true);
  assert.ok(hi.benefits.some((b) => b.includes(DISCOUNT_NOTICE)));
  assert.ok(!JSON.stringify(hi.benefits).includes('200만'));
  const lo = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 500 }], region: '강남구' });    // 175만 + 출장비 — 전에는 2대 출장비가 붙던 수량
  assert.equal(lo.discountable, false);
  assert.equal(lo.benefits.length, 0);
  const item = { name: 'A', price: 3500, qty: 600 };
  const two = calc({ items: [item], region: '강남구', travel: { 강남구: 100000 }, trucks: 2 }, {});   // 2대 총액 230만 — 총액만으로 대상이라고 하지 않음
  assert.equal(two.discountable, false);
  assert.equal(two.discountCheck, true);
});

test('할인 문의: 메뉴·인원을 줄이자는 권유 문장은 빠지고, 다시 안내한 합계 줄에 "부가세 별도"가 붙지 않음(12-01 실무 검수)', async () => {
  const prev = [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }, { role: 'assistant', content: '- 베이직세트 3,500원 × 200잔 — 700,000원\n**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK }];
  const r = await run({ messages: [...prev, { role: 'user', content: '좀 비싼데 할인 안 되나요?' }],
    script: [text('할인 여부는 담당자가 확인해 드려요. 인원을 150명으로 줄이시면 금액을 낮출 수 있어요. 간편세트로 바꾸시면 더 저렴해요.\n**합계 800,000원** (부가세 별도, 확정 전 예상 금액)')] });
  assert.match(r.reply, /할인 여부는 담당자가 확인해 드려요/);
  assert.ok(!/줄이시면|간편세트로 바꾸시면/.test(r.reply));
  assert.match(r.reply, /\*\*합계 800,000원\*\* \(확정 전 예상 금액\)/);
  assert.ok(!/부가세 별도/.test(r.reply));
  assert.equal(r.meta.downsellGuard, true);
  // 손님이 줄이는 방법을 물었을 때는 그대로
  const ask = await run({ messages: [...prev, { role: 'user', content: '비싼데 인원을 줄이면 얼마예요?' }], script: [text('인원을 150명으로 줄이시면 금액이 내려가요. 계산해 드릴까요?')] });
  assert.match(ask.reply, /줄이시면/);
});

test('할인·차량: 담당자 알림에 할인 검토 대상·증차 확인이 표시됨', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 600잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 600 }], region: '강남구' }), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 600잔' }), text('접수했어요.')],
  });
  assert.match(r.calls.sms[0], /차량: 1대 기준 계산 — 증차 필요 여부 운영 확인/);
  assert.match(r.calls.sms[0], /할인: 검토 대상\(차량 1대 매출 기준\)/);
  assert.equal(r.leads[0].fields.computed.trucks, 1);
});

test('현수막: 고액 견적(100만 원 이상) 좌·우 무료', async () => {
  const q = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 400 }], region: '강남구', sideBanners: ['좌', '우'] });
  assert.ok(q.foodValue >= 1000000);
  assert.equal(q.costs.좌우현수막, 0);
  assert.ok(q.banners.filter((b) => /측/.test(b.f)).every((b) => b.free === true && b.amount === 0));
  assert.ok(!JSON.stringify([q.notes, q.benefits]).includes('좌·우도 서비스'));
  assert.ok(!(q.benefits || []).some((b) => /현수막/.test(b)));
});

test('현수막: 금액 계산식 — 차량 1~3대 × 좌/우/양쪽', () => {
  const { sideBannerCost, RULES } = require('../src/quote/quote-calc.js');
  assert.equal(RULES.SIDE_FREE, 1000000);
  assert.deepEqual([1, 2, 3].map((t) => sideBannerCost(1, t, 20000)), [20000, 40000, 60000]);
  assert.deepEqual([1, 2, 3].map((t) => sideBannerCost(2, t, 20000)), [40000, 80000, 120000]);
  assert.equal(sideBannerCost(0, 3, 20000), 0);
});

// 커피차 소개(이슈 #84): 실속 2종 포함 4세트 + 간식 안내
test('커피차 소개: 실속(2종)이 빠지면 메뉴판 값으로 채우고, 간식 안내·간식 메뉴판을 한 번 붙임', async () => {
  const intro = '커피차 세트는 이렇게 있어요.\n- 간편세트(4종) — 1잔 3,000원\n- 베이직세트(7종) — 1잔 3,500원\n- 클래식세트(15종) — 1잔 4,000원\n어떤 세트가 좋으세요?';
  const r = await run({ messages: [{ role: 'user', content: '커피차 문의드려요' }], script: [text(intro)] });
  const lines = r.reply.split('\n');
  const v = lines.findIndex((l) => /실속세트\(2종\) — 1잔 [\d,]+원/.test(l));
  assert.ok(v >= 0 && v < lines.findIndex((l) => /간편세트/.test(l)));   // 실속 → 간편 순서
  assert.match(lines[v], /아메리카노/);   // 사무실 기본 구성
  assert.match(r.reply, /커피와 함께 간식도 같이 주문하실 수 있어요\. 커피에는 츄러스/);
  assert.match(r.reply, /menu-snack-chat\.jpg/);
  assert.match(r.reply, /menu-coffee-set-chat\.jpg/);
  assert.equal(r.calls.model, 1);   // 간식을 견적에 넣는 계산은 없음
  // 메뉴판 사진 사이에 글이 끼지 않음 — 간식 추천 문장은 사진들 위에, 사진은 세트 → 15종 → 간식 순서로 이어서(사용자 검수 12-02: 사진 사이 문장은 모르고 지나감)
  const paras = r.reply.split(/\n{2,}/), isImg = (p) => /^!\[[^\]]*\]\([^)]+\)$/.test(p.trim());
  const first = paras.findIndex(isImg), last = paras.length - 1 - [...paras].reverse().findIndex(isImg);
  assert.ok(paras.slice(first, last + 1).every(isImg), r.reply);
  assert.ok(paras.findIndex((p) => /커피와 함께 간식도/.test(p)) < first);
  assert.deepEqual(paras.filter(isImg).map((p) => p.match(/menu-[a-z-]+-chat/)[0]), ['menu-coffee-set-chat', 'menu-coffee-classic-chat', 'menu-snack-chat']);
  // 이미 간식 메뉴판을 보여 준 대화면 다시 붙이지 않음
  const again = await run({ messages: [{ role: 'user', content: '커피차 문의드려요' }, { role: 'assistant', content: r.reply }, { role: 'user', content: '세트 다시 알려 주세요' }], script: [text(intro)] });
  assert.equal((again.reply.match(/menu-snack-chat\.jpg/g) || []).length, 0);
  assert.match(again.reply, /실속세트\(2종\)/);
});

test('커피차 소개: 4세트를 다 적은 답은 그대로, 세트를 정해 견적을 받은 답에는 간식 권유를 붙이지 않음', async () => {
  const full = '- 실속세트(2종) — 1잔 2,500원\n- 간편세트(4종) — 1잔 3,000원\n- 베이직세트(7종) — 1잔 3,500원\n- 클래식세트(15종) — 1잔 4,000원\n간식도 같이 주문하실 수 있어요.';
  const a = await run({ messages: [{ role: 'user', content: '커피차 가격 알려 주세요' }], script: [text(full)] });
  assert.equal((a.reply.match(/실속세트/g) || []).length, 1);
  assert.ok(!a.meta.valueSetGuard);
  assert.equal((a.reply.match(/간식도 같이 주문/g) || []).length, 1);
  const quoted = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('- 베이직세트 3,500원 × 200잔 — 700,000원\n**합계 800,000원**\n간편세트·클래식세트로 바꾸실 수도 있어요.')] });
  assert.ok(!/menu-snack-chat\.jpg/.test(quoted.reply));
  assert.ok(!quoted.meta.snackSuggest);
});

test('최소 기준 미달: "계산이 어렵다" 대신 진행이 어려운 조건임을 말하고, 맞추지 않겠다는 손님은 모델 호출 없이 정중히 마무리(12-01 실무 검수)', async () => {
  const q = await calculateQuote({ items: [{ name: '실속세트(커피음료 2종)', servings: 50 }], region: '강남구' });
  assert.match(q.message, /이 금액에 못 미치면 행사 진행이 어려워요/);
  assert.match(q.message, /계산이 어렵다.*하지 말고/);
  const few = await run({ messages: [{ role: 'user', content: '츄러스 30인분 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', { items: [{ name: '츄러스(30cm)', servings: 30 }], region: '강남구' }), text('30인분은 계산이 어려워요. 츄러스는 최소 50인분부터 진행할 수 있어요. 50인분으로 계산해 볼까요?')] });
  assert.match(few.reply, /30인분은 진행이 어려워요/);
  assert.ok(!/계산이 어려/.test(few.reply));
  const asked = '최소 주문은 음식값 600,000원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 150,000원이라 450,000원이 모자라요. ① 모자란 금액을 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?';
  const base = [{ role: 'user', content: '실속세트 50잔 강남구 견적 주세요' }, { role: 'assistant', content: asked }];
  const no = await run({ messages: [...base, { role: 'user', content: '그럼 안 할게요' }], script: [] });
  assert.equal(no.calls.model, 0);
  assert.match(no.reply, /최소 주문 기준에 맞지 않으면 행사 진행이 어려운 점 양해 부탁드려요/);
  assert.ok(!/[?？]|연락처|다른 메뉴/.test(no.reply));   // 추가 질문·권유·연락처 요청 없음
  assert.equal(no.meta.minDeclineClose, true);
  // 고르는 말·수량을 늘리는 말은 마무리로 보지 않음
  const yes = await run({ messages: [...base, { role: 'user', content: '①로 진행할게요' }], script: [text('연락처를 남겨 주세요.')] });
  assert.equal(yes.calls.model, 1);
  assert.ok(!yes.meta || !yes.meta.minDeclineClose);
});

// 연락처 카드 노출 조건(이슈 #86 실무 검수): 행사 조건이 모이기 전에는 카드가 뜨지 않음 — 서버가 정함
test('연락처 카드: 날짜·시간·전기를 받기 전에는 카드 대신 조건부터 한 번 묻고, 조건이 모였거나 이미 물었으면 카드', async () => {
  const early = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요' }],
    script: [tool('calculate_quote', BASIC200), text('베이직세트 200잔, 강남구로 확인했어요. 행사 날짜와 배식 시작 시각, 전기 연결 가능 여부를 알려 주시겠어요? 연락처도 남겨 주세요.')] });
  assert.equal(early.body.card, undefined);
  assert.ok(!/견적서를 받으실 연락처/.test(early.reply));
  assert.ok(!/연락처도 남겨/.test(early.reply));
  assert.ok(!/800,000/.test(early.reply));
  assert.match(early.reply, /행사 날짜와 배식 시작 시각/);
  assert.deepEqual(early.meta.tools[0].waitConditions, ['행사 날짜', '배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부']);
  // 조건이 모이면 카드
  const ready = await run({ messages: [{ role: 'user', content: '12월 20일 14시 강남구 베이직세트 200잔, 전기 됩니다' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true })), text('조건 확인했어요.')] });
  assert.equal(ready.body.card, 'ask');
  assert.match(ready.reply, /견적서를 받으실 연락처/);
  // 일부만 답하면(날짜만 미정) 남은 조건(시간·전기)만 다시 묻고 카드는 아직(이슈 #121 — 전에는 물어본 것만으로 카드)
  const asked = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요' }, { role: 'assistant', content: early.reply }, { role: 'user', content: '날짜는 아직 미정이에요' }],
    script: [tool('calculate_quote', BASIC200), text('네, 날짜는 정해지면 알려 주세요.')] });
  assert.equal(asked.body.card, undefined);
  assert.deepEqual(asked.meta.tools[0].waitConditions, ['배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부']);
  // 남은 것도 모른다고 하면 카드
  const all = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요' }, { role: 'assistant', content: early.reply }, { role: 'user', content: '날짜는 아직 미정이에요' },
    { role: 'assistant', content: asked.reply }, { role: 'user', content: '시간이랑 전기도 아직 몰라요' }],
    script: [tool('calculate_quote', BASIC200), text('알겠습니다.')] });
  assert.equal(all.body.card, 'ask');
});

test('접수 뒤 시작 시각 변경: 14시 → 17시는 기본 3시간 기준 17:00~20:00으로 전달되고 손님 답에도 범위가 보임', async () => {
  // 모델이 시작 시각만 넣거나 예전 범위를 그대로 둔 경우
  for (const serveTime of ['17:00', '14:00~17:00', undefined]) {
    const r = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }],
      script: [tool('submit_lead', Object.assign({ contactName: '미기재', phone: '010-5555-0199', changes: '배식 시작 시각: 14시 → 17시' }, serveTime ? { serveTime } : {})), text('변경 요청을 담당자에게 전달했어요.')] });
    assert.match(r.calls.sms[0], /날짜·시간: 17:00~20:00\(끝 시각은 기본 3시간 기준\)/, String(serveTime));
    assert.equal(r.leads[0].input.serveTime, '17:00~20:00');
    assert.match(r.reply, /변경 요청하신 배식 시간: 17:00~20:00/);
  }
  // 서버가 손님 말 그대로 대신 전달하는 경우에도 같은 범위
  const auto = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], script: [text('네, 확인했어요.')] });
  assert.match(auto.calls.sms[0], /날짜·시간: 17:00~20:00/);
  assert.match(auto.reply, /17:00~20:00/);
  // 손님이 끝 시각을 말한 변경은 그대로
  const explicit = await run({ messages: [...FIRST, { role: 'user', content: '시간을 17시부터 21시까지로 변경해 주세요' }],
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', serveTime: '17:00~21:00', changes: '배식 시간: 14:00~17:00 → 17:00~21:00' }), text('전달했어요.')] });
  assert.match(explicit.calls.sms[0], /날짜·시간: 17:00~21:00\n/);
});

// 2차 실무 검수 TC-02: 판매 → 케이터링으로 바꾼 뒤 "배식 시간과 전기 둘 다 몰라요" — 견적·연락처 흐름이 이어져야 함
test('TC-02: 조건을 물은 뒤 손님이 모른다고 하면 다시 붙잡지 않고 연락처 카드, 전기는 "가능"으로 기록하지 않음', async () => {
  const asked = '츄러스(30cm) 300인분, 12월 20일 용인 행사로 정리했어요. 견적을 내기 전에 아래 2가지만 알려 주세요.\n1. 배식 시작 시각 (기본 제공 3시간, 모르시면 비워 두셔도 돼요)\n2. 행사장에서 220V 전기 연결이 가능한지 (모르시면 비워 두셔도 돼요)';
  const msgs = [{ role: 'user', content: '판매 방식 말고 회사에서 음식을 제공하는 케이터링으로 바꾸고 싶어요.' }, { role: 'assistant', content: '케이터링으로 정리할게요. 메뉴와 인분을 알려 주세요.' },
    { role: 'user', content: '츄러스 300인분으로 견적 받고 싶어요. 12월 20일 용인이에요' }, { role: 'assistant', content: asked }, { role: 'user', content: '배식 시간과 전기 여부는 둘 다 몰라요.' }];
  const CH = { items: [{ name: '츄러스(30cm)', servings: 300 }], region: '용인', eventDate: '2026-12-20' };
  // ① 모델이 전기를 '가능'으로 넣어 다시 계산한 경우 → 전기는 비우고, 조건은 이미 물었으므로 카드
  const a = await run({ messages: msgs, script: [tool('calculate_quote', Object.assign({}, CH, { powerAvailable: true })), text('알겠습니다. 전기는 가능한 것으로 보고 계산했어요.')] });
  assert.equal(a.meta.tools[0].input.powerAvailable, undefined);
  assert.equal(a.meta.powerUnknownGuard, true);
  assert.equal(a.body.card, 'ask');
  assert.match(a.reply, /견적서를 받으실 연락처/);
  // ② 모델이 계산을 다시 부르지 않은 경우: 서버 상태로 유효한 견적(조건 대기·최소 주문 통과)과 물은 조건이 확인될 때만 카드(리뷰 #107-2)
  const ASKED2 = ['배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부'];
  const noCalc = () => [text('대략적인 시작 시각을 알려 주시면 바로 계산해 드릴게요.')];
  const b = await run({ messages: msgs, state: { type: 'catering', quote: 'wait', asked: ASKED2 }, script: noCalc() });
  assert.equal(b.body.card, 'ask');
  assert.equal(b.meta.cardAfterWait, true);
  assert.equal((await run({ messages: msgs, script: noCalc() })).body.card, undefined);                                                    // 상태 없음
  assert.equal((await run({ messages: msgs, state: { type: 'catering', quote: 'below_minimum', asked: ASKED2 }, script: noCalc() })).body.card, undefined);   // 최소 미달
  assert.equal((await run({ messages: msgs, state: { type: 'catering', quote: 'unknown_menu', asked: ASKED2 }, script: noCalc() })).body.card, undefined);    // 메뉴 미확정
  assert.equal((await run({ messages: msgs, state: { type: 'catering', quote: 'wait' }, script: noCalc() })).body.card, undefined);                          // 물은 조건 기록 없음
  const cancel = [...msgs.slice(0, -1), { role: 'user', content: '음 그냥 다음에 다시 생각해 볼게요' }];
  assert.equal((await run({ messages: cancel, state: { type: 'catering', quote: 'wait', asked: ASKED2 }, script: noCalc() })).body.card, undefined);          // 손님이 보류
  // 서버가 조건을 물으라고 한 답은 상태에 견적 상태(wait)와 물은 조건을 실어 돌려줌
  const first = await run({ messages: msgs.slice(0, 3), script: [tool('calculate_quote', CH), text('배식 시작 시각과 전기를 알려 주세요.')] });
  assert.equal(first.body.state.quote, 'wait');
  assert.deepEqual(first.body.state.asked, ASKED2);
  // 손님에게 보이는 문장도 "전기는 가능한 것으로 보고"라고 하지 않음
  assert.match(a.reply, /전기는 확인 전이라 연결 가능 기준으로 계산했어요/);
  // 한 답 안의 같은 문장 반복 정리
  const d = await run({ messages: [{ role: 'user', content: '츄러스 견적 주세요' }], script: [text('견적을 바로 계산하려면 아래 4가지만 알려 주세요. 아래 4가지만 알려 주세요.\n1. 행사 날짜')] });
  assert.equal((d.reply.match(/아래 4가지만 알려 주세요/g) || []).length, 1);
  // ③ 연락처를 받으면 접수 알림의 전기는 '확인 필요'
  const c = await run({ messages: [...msgs, { role: 'assistant', content: a.reply }, { role: 'user', content: '견적서 받을 곳: 010-5555-0199' }],
    script: [tool('calculate_quote', CH), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '츄러스 300인분' }), text('**합계 1,000,000원**')] });
  assert.match(c.calls.sms[0], /전기: 확인 필요/);
  assert.match(c.calls.sms[0], /견적서 빈 칸: [^\n]*전기/);
});

test('전기 상태는 손님의 최근 말 기준: 가능→몰라요는 미정, 몰라요→가능은 가능, 가능→없어요는 불가, "가능 여부는 확인 중"은 미정(리뷰 #107-1)', async () => {
  const CH = { items: [{ name: '츄러스(30cm)', servings: 300 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00' };
  const go = async (said, power) => {
    const msgs = said.flatMap((t, i) => (i < said.length - 1 ? [{ role: 'user', content: t }, { role: 'assistant', content: '네, 확인했어요.' }] : [{ role: 'user', content: t }]));
    msgs.push({ role: 'assistant', content: '견적서 받을 곳을 알려 주세요.' }, { role: 'user', content: '견적서 받을 곳: 010-5555-0199' });
    const r = await run({ messages: msgs, script: [tool('calculate_quote', Object.assign({}, CH, power === undefined ? {} : { powerAvailable: power })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('**합계 1,000,000원**')] });
    return { input: r.meta.tools[0].input.powerAvailable, sms: r.calls.sms[0] };
  };
  let x = await go(['츄러스 300인분 용인, 전기 가능합니다', '아 전기는 아직 몰라요'], true);
  assert.equal(x.input, undefined); assert.match(x.sms, /전기: 확인 필요/);
  x = await go(['츄러스 300인분 용인, 전기는 아직 몰라요', '확인해 보니 전기 됩니다'], true);
  assert.equal(x.input, true); assert.match(x.sms, /전기: 있음/);
  x = await go(['츄러스 300인분 용인, 전기 가능합니다', '전기가 없대요'], true);
  assert.equal(x.input, false); assert.match(x.sms, /전기: 없음\(자가발전기 포함\)/);
  x = await go(['츄러스 300인분 용인, 전기 가능 여부는 확인 중이에요'], true);
  assert.equal(x.input, undefined); assert.match(x.sms, /전기: 확인 필요/);
});

test('같은 답에서 번호 검사에 걸렸다가 바로 접수됐으면 "번호가 한 자리 빠진 것 같아요" 같은 재요청 문장은 뺌(테스터 G08R-이상9-2 #3)', async () => {
  const r = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구요. 김테스트 010 5555 019 이요 아니 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '김테스트', phone: '010-5555-019' }), tool('submit_lead', { contactName: '김테스트', phone: '010-5555-0199' }),
      text('연락처 번호가 한 자리 빠진 것 같아요. 다시 알려 주시겠어요?\n**합계 800,000원**\n접수했어요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.ok(!/한 자리 빠진|다시 알려 주시겠어요/.test(r.reply));
  assert.equal(lastLine(r.reply), MARK);
});

test('카드 건너뛰기: "번호는 나중에요. 대략 얼마예요?"도 건너뛰기로 인식하고, [견적서 받기] 안내는 한 번만', async () => {
  const card = '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
  const r = await run({ messages: [{ role: 'user', content: '12월 20일 14시 베이직세트 200잔 강남구요, 전기 됩니다' }, { role: 'assistant', content: card }, { role: 'user', content: '번호는 나중에요. 대략 얼마예요? 부가세 포함이에요?' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true })), text('대략 80만 원(확정 전)이에요. 안내 금액은 모두 부가세 별도예요.\n항목별 금액은 번호나 이메일을 남겨 주시면 바로 보여 드릴게요. 나중에 남기셔도 괜찮아요.')] });
  assert.equal(r.body.card, 'reopen');
  assert.match(r.reply, /대략 80만 원/);
  assert.equal((r.reply.match(/번호나 이메일/g) || []).length, 1);
  assert.match(r.reply, /\[견적서 받기\]/);
});

test('챗봇 사정을 말하는 문장("제가 임의로 말씀드릴 수 없어요")은 빠짐', async () => {
  const r = await run({ messages: [{ role: 'user', content: '트럭 2대로 해 주실 수 있어요?' }], script: [text('차량 대수는 제가 임의로 말씀드릴 수 없어요. 담당자가 메뉴·규모를 보고 정해서 안내드려요.')] });
  assert.ok(!/임의로/.test(r.reply));
  assert.match(r.reply, /담당자가 메뉴·규모를 보고 정해서 안내드려요/);
});

// 배식 시간 범위·트럭 배치 장소(이슈 #86)
test('배식 시간: 시작만 말하면 기본 3시간 범위(14:00~17:00, 12:00~15:00), 끝 시각·길이를 말하면 그 값 우선', async () => {
  const at = async (extra) => calculateQuote(Object.assign({}, BASIC200, extra));
  const a = await at({ startTime: '14:00' });
  assert.equal(a.serveTime, '14:00~17:00');
  assert.equal(a.serveHoursDefault, true);
  assert.ok(a.notes.some((n) => n.includes('배식 14:00~17:00 (기본 제공 3시간)')));
  assert.equal((await at({ startTime: '12:00' })).serveTime, '12:00~15:00');
  const long = await at({ startTime: '10:00', endTime: '19:00' });
  assert.equal(long.serveTime, '10:00~19:00');
  assert.equal(long.serveHours, 9);
  assert.equal(long.serveHoursDefault, false);
  assert.equal(long.subtotal - a.subtotal, long.costs.추가시간);
  assert.ok(long.costs.추가시간 > 0);
  const night = await at({ startTime: '22:00', endTime: '02:00' });   // 자정 넘김
  assert.equal(night.serveTime, '22:00~02:00');
  assert.equal(night.serveHours, 4);
  assert.equal((await at({ startTime: '23:00' })).serveTime, '23:00~02:00');
  assert.equal((await at({ startTime: '10:00', serviceHours: 5 })).serveTime, '10:00~15:00');
  const none = await at({});
  assert.equal(none.serveTime, '');
  assert.equal(none.subtotal, a.subtotal);
});

test('배식 시간: 답에 끝 시각이 없으면 범위 줄을 붙이고, 접수 데이터의 배식 시간도 견적과 같음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '12월 20일 14시부터 베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { startTime: '14:00' })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔', serveTime: '14:00' }),
      text('14시 시작으로 견적 드려요.\n- 베이직세트 3,500원 × 200잔 — 700,000원\n**합계 800,000원** (확정 전 예상 금액)')],
  });
  assert.match(r.reply, /\*\*합계 800,000원\*\*[^\n]*\n(?:※ 부가세 별도\(10%\)예요\.\n)?배식 14:00~17:00 \(기본 제공 3시간\)/);
  assert.match(r.calls.sms[0], /날짜·시간: 14:00~17:00/);
  assert.equal(r.leads[0].input.serveTime, '14:00~17:00');
  const ok = await run({
    messages: [{ role: 'user', content: '10시부터 19시까지 베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { startTime: '10:00', endTime: '19:00' })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', serveTime: '10:00~19:00' }),
      text('배식 10시~19시(9시간)로 계산했어요.\n**합계 980,000원** (확정 전 예상 금액)')],
  });
  assert.ok(!ok.meta.serveTimeGuard);   // 이미 끝 시각이 있으면 덧붙이지 않음
  assert.match(ok.calls.sms[0], /날짜·시간: 10:00~19:00/);
});

test('장소: 문구는 "트럭 배치 장소", 학교 이름만으로는 허가 안내를 붙이지 않고 실제 미정·허가 이야기는 유지', async () => {
  const { VENUE_NOTICE_SHORT, VENUE_NOTICE_FULL } = require('../src/quote/quote-calc.js');
  assert.match(VENUE_NOTICE_SHORT, /^트럭 배치 장소는 고객사에서 섭외/);
  assert.match(VENUE_NOTICE_FULL, /^트럭 배치 장소는 따로 섭외드리고 있지 않습니다/);
  assert.ok(!/행사장소|행사 장소/.test(VENUE_NOTICE_SHORT + VENUE_NOTICE_FULL));
  const calcIn = Object.assign({}, BASIC200, { venueStatus: '허가필요' });
  const school = await run({ messages: [{ role: 'user', content: '아주대학교에서 베이직세트 200잔 견적 주세요. 010-5555-0199' }], script: [tool('calculate_quote', calcIn), text('**합계 800,000원**')] });
  assert.equal(school.meta.venueGuard, true);
  assert.equal(school.meta.tools[0].input.venueStatus, undefined);
  const real = await run({ messages: [{ role: 'user', content: '학교인데 아직 허가를 못 받았어요. 베이직세트 200잔 견적 주세요. 010-5555-0199' }], script: [tool('calculate_quote', calcIn), text('**합계 800,000원**')] });
  assert.equal(real.meta.tools[0].input.venueStatus, '허가필요');
  const undecided = await calculateQuote(Object.assign({}, BASIC200, { venueStatus: '미정' }));
  assert.equal(undecided.venueNotice, VENUE_NOTICE_FULL);
  assert.ok(undecided.consultReasons.some((x) => /협의된 장소/.test(x)));
});

// 메뉴별 최소 수량(이슈 #85): 손님에게 먼저 말하지 않음. 내부 검증(below_min_servings)·최소 주문 금액은 그대로
test('최소 수량 안내: 혼합 가능 문의에 "각 50인분부터" 문장은 빠지고, 메뉴판 글에도 손님용 최소 표시가 없음', async () => {
  const r = await run({ messages: [{ role: 'user', content: '커피랑 분식 같이 주문할 수 있나요?' }],
    script: [text('네, 커피와 분식을 함께 주문하실 수 있어요. 커피와 분식 각 50인분부터 주문 가능해요. 최소 주문은 음식값 60만 원(부가세 별도) 이상부터 진행되고, 출장비는 따로예요.')] });
  assert.ok(!/50인분/.test(r.reply));
  assert.match(r.reply, /함께 주문하실 수 있어요/);
  assert.match(r.reply, /음식값 60만 원\(부가세 별도\) 이상부터/);   // 전체 최소 주문 금액 안내는 유지
  assert.equal(r.meta.perMenuMinGuard, true);
  const { getMenuData, menuPromptText } = require('../src/menu/menu-source.js');
  assert.ok(!/※ \d+인분 이상부터/.test(menuPromptText(await getMenuData())));
});

test('최소 수량 안내: 손님이 최소를 물었거나 메뉴별 최소보다 적게 주문하면 그대로 안내(검증 유지)', async () => {
  const ask = await run({ messages: [{ role: 'user', content: '츄러스는 최소 몇 인분부터예요?' }], script: [text('츄러스는 50인분부터 주문하실 수 있어요.')] });
  assert.match(ask.reply, /50인분부터/);
  const few = await run({ messages: [{ role: 'user', content: '츄러스 30인분 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', { items: [{ name: '츄러스(30cm)', servings: 30 }], region: '강남구' }), text('츄러스는 최소 50인분부터 주문할 수 있어요. 50인분으로 계산해 볼까요?')] });
  assert.match(few.reply, /50인분부터/);
  const q = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 50 }, { name: '츄러스(30cm)', servings: 50 }], region: '강남구' });
  assert.equal(q.status, 'below_minimum');   // 여러 메뉴 각 50인분은 자동 확정되지 않음 — 동의 전에는 금액을 더하지 않음
});

// 간식 주문 방식(이슈 #265, 12-14 확정): 주문 방식을 물으면 메뉴별 최소 50인분까지 설명 — 일반 혼합 문의(#85)는 그대로 뺌
test('#265 간식 주문 방식: 현장 선택·메뉴별 배분을 물으면 "메뉴별 최소 50인분" 설명을 남기고, 혼합 문의는 #85대로 뺌', async () => {
  const ans = '간식은 현장에서 자유롭게 골라 드시는 방식이 아니에요. 행사 전에 메뉴별 인분 수를 정해 주시면 그 수량만 준비해 가요.\n예를 들어 150인분이면 떡볶이 50인분, 츄러스 50인분, 핫바 50인분처럼 나눠 정하실 수 있어요. 다만 메뉴별로 최소 50인분부터 주문하실 수 있어요.';
  for (const q of ['간식은 현장에서 자유롭게 골라 먹는 건가요?', '간식 150인분을 떡볶이 츄러스 핫바로 나눠서 주문해도 돼요?', '분식은 메뉴별로 몇 인분씩 정해야 해요?']) {
    const r = await run({ messages: [{ role: 'user', content: q }], script: [text(ans)] });
    assert.match(r.reply, /메뉴별로 최소 50인분부터/, q);
    assert.match(r.reply, /떡볶이 50인분, 츄러스 50인분, 핫바 50인분/, q);
    assert.equal(r.meta.snackOrderAsk, true, q);
    assert.ok(!r.meta.perMenuMinGuard, q);
  }
  const mix = await run({ messages: [{ role: 'user', content: '커피랑 분식 같이 주문할 수 있나요?' }],
    script: [text('네, 함께 주문하실 수 있어요. 커피와 분식 각 50인분부터 주문 가능해요.')] });
  assert.ok(!/50인분/.test(mix.reply));
  assert.equal(mix.meta.perMenuMinGuard, true);
  const intro = await run({ messages: [{ role: 'user', content: '간식 메뉴 뭐 있어요?' }], script: [text('떡볶이·츄러스·핫바 등이 있어요. 각 50인분부터 가능해요.')] });
  assert.ok(!/50인분/.test(intro.reply));
});

test('#265 GPT 검수: 여러 턴 — 앞 답에서 주문 방식을 설명했으면 후속 배분 질문도 50인분 안내 유지, 숫자 없는 "섞어서 주문 돼요?"는 #85대로 뺌', async () => {
  const explained = '간식은 현장에서 자유롭게 골라 드시는 방식이 아니에요. 행사 전에 메뉴별 인분 수를 정해 주시면 그 수량만 준비해 가요.';
  const follow = await run({ messages: [{ role: 'user', content: '간식은 현장에서 골라 먹는 건가요?' }, { role: 'assistant', content: explained }, { role: 'user', content: '그럼 떡볶이랑 츄러스로 나눠서 하면요?' }],
    script: [text('네, 떡볶이와 츄러스로 나눠 정하실 수 있어요. 메뉴별로 최소 50인분부터라 예를 들어 각 50인분씩 정하시면 돼요.')] });
  assert.match(follow.reply, /메뉴별로 최소 50인분부터/);
  assert.equal(follow.meta.snackOrderAsk, true);
  const other = await run({ messages: [{ role: 'user', content: '간식은 현장에서 골라 먹는 건가요?' }, { role: 'assistant', content: explained }, { role: 'user', content: '행사 날짜는 12월 20일이에요' }],
    script: [text('12월 20일로 받아 둘게요. 장소는 어디인가요?')] });
  assert.ok(!other.meta.snackOrderAsk);
  for (const q of ['떡볶이랑 츄러스 섞어서 주문 돼요?', '분식이랑 간식 섞어서 주문 가능해요?']) {
    const r = await run({ messages: [{ role: 'user', content: q }], script: [text('네, 섞어서 주문하실 수 있어요. 각 50인분부터 가능해요.')] });
    assert.ok(!/50인분/.test(r.reply), q);
    assert.equal(r.meta.perMenuMinGuard, true, q);
  }
});

test('#285 GPT 검수 S3b: 혼합 가능 문의에는 "150인분이면 떡볶이 50·츄러스 50·핫바 50" 배분 예시를 뺌 — 주문 방식 질문·손님이 수량을 말한 답은 그대로', async () => {
  const s3b = '네, 섞어서 주문하실 수 있어요. 다만 현장에서 골라 드시는 방식이 아니라, 행사 전에 메뉴별 인분 수를 정해 주시면 그 수량만 준비해 가요.\n\n예를 들어 150인분이면 떡볶이 50인분, 츄러스 50인분, 핫바 50인분처럼 나눠 정할 수 있어요.\n\n떡볶이와 츄러스를 몇 인분씩 생각하고 계신가요?';
  const mix = await run({ messages: [{ role: 'user', content: '떡볶이랑 츄러스 섞어서 주문 돼요?' }], script: [text(s3b)] });
  assert.ok(!/50인분/.test(mix.reply), mix.reply);
  assert.match(mix.reply, /섞어서 주문하실 수 있어요/);
  assert.match(mix.reply, /몇 인분씩 생각하고 계신가요/);
  const how = await run({ messages: [{ role: 'user', content: '간식은 현장에서 골라 먹는 건가요?' }], script: [text(s3b)] });
  assert.match(how.reply, /떡볶이 50인분, 츄러스 50인분, 핫바 50인분/);
  // 재시험 회귀: 번호 목록 질문 줄의 괄호 예시만 빼고 번호·질문은 남김("4."만 남은 빈 줄이 되던 일)
  const list = await run({ messages: [{ role: 'user', content: '떡볶이랑 츄러스 섞어서 주문 돼요?' }], script: [text('네, 섞어서 주문하실 수 있어요. 아래를 알려 주세요.\n1. 행사 날짜\n2. 행사 주소\n3. 배식 시간\n4. 떡볶이·츄러스 인분 수 (예: 떡볶이 50인분, 츄러스 50인분)\n5. 전기 사용 가능 여부')] });
  assert.match(list.reply, /^4\. 떡볶이·츄러스 인분 수$/m, list.reply);
  assert.ok(!/50인분/.test(list.reply), list.reply);
  assert.match(list.reply, /^5\. 전기/m);
  const said = await run({ messages: [{ role: 'user', content: '떡볶이 50인분이랑 츄러스 50인분 섞어서 돼요?' }], script: [text('네, 떡볶이 50인분, 츄러스 50인분으로 섞어서 주문하실 수 있어요.')] });
  assert.match(said.reply, /떡볶이 50인분, 츄러스 50인분/);
});

test('#285 GPT 검수 S5a: 계산 도구 없이 "N인분이면 X만 원" 계산 금액은 메뉴판의 다른 금액(출장비 15만 원)과 숫자가 같아도 뺌 — 단가·최소 주문 기준·검증 견적은 그대로', async () => {
  const s5a = '츄러스는 50인분부터 주문하실 수 있어요. 50인분으로 계산해 드릴까요?\n\n참고로 음식값 60만 원(부가세 별도) 이상부터 진행되고, 출장비는 따로 붙어요. 츄러스 1인분은 3,000원이라 50인분이면 음식값이 15만 원이어서, 최소 주문 금액을 맞추려면 메뉴를 더 추가하셔야 해요.';
  const r = await run({ messages: [{ role: 'user', content: '츄러스 30인분 강남구 견적 부탁해요' }], script: [text(s5a)] });
  assert.ok(!/15만\s?원/.test(r.reply), r.reply);
  assert.equal(r.meta.amountGuard, true);
  assert.match(r.reply, /50인분부터/);   // 최소 수량 안내는 그대로(손님이 30인분을 말함)
  assert.match(r.reply, /음식값 60만 원\(부가세 별도\) 이상부터/);   // 최소 주문 기준 안내는 그대로
  // 메뉴 단가 소개(10만 원 미만)·수량 없는 금액 안내는 그대로
  const unit = await run({ messages: [{ role: 'user', content: '츄러스 얼마예요?' }], script: [text('츄러스는 1인분 3,000원이에요. 최소 주문은 음식값 60만 원(부가세 별도) 이상부터예요.')] });
  assert.match(unit.reply, /1인분 3,000원/);
  assert.match(unit.reply, /음식값 60만 원/);
  assert.ok(!unit.meta.amountGuard);
  // 계산 도구로 나온 견적 금액은 그대로
  const ok = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적이요. 010-5555-0198' }], script: [tool('calculate_quote', BASIC200), text('계산 결과 그대로 안내드려요.')] });
  assert.ok(!ok.meta.amountGuard);
  assert.match(ok.reply, /합계/);
});

test('#265 간식 주문 방식: 지식에 확정 규칙이 있고 적재량 수치를 만들지 않음, 메뉴별 최소·최소 주문 금액 계산은 그대로', async () => {
  const { knowledgeText } = require('../src/knowledge/knowledge.js');
  const k = typeof knowledgeText === 'function' ? await knowledgeText() : String(knowledgeText);
  assert.match(k, /간식 주문 방식\(12-14 확정, 이슈 #265/);
  assert.match(k, /메뉴별로 최소 50인분부터예요/);
  assert.match(k, /최대 적재량·증차 기준 같은 수치는 정해진 것이 없으니 만들지 않습니다/);
  assert.match(k, /메뉴별 최소와 배분 예시\(150인분 = 50\+50\+50\)를 먼저 말하지 않음/);
  const few = await calculateQuote({ items: [{ name: '츄러스(30cm)', servings: 30 }], region: '강남구' });
  assert.equal(few.status, 'below_min_servings');
  const q = await calculateQuote({ items: [{ name: '베이직세트(커피음료 7종)', servings: 50 }, { name: '츄러스(30cm)', servings: 50 }], region: '강남구' });
  assert.equal(q.status, 'below_minimum');
});

test('최소 수량 안내: 계산 전이라도 손님이 메뉴별 최소보다 적게 말했으면 이유 문장을 남김 — "50인분으로 계산해 볼까요?"만 남던 일(사용자 검수 12-02)', async () => {
  const ask = '다음주 수요일은 **12월 9일(수)**로 잡았어요. 연세대학교, 13시 시작으로 진행할게요.\n\n견적을 내려면 두 가지만 확인해 주세요.\n\n1. **커피 세트**: 아래 중 어느 것으로 하실지 골라 주세요.\n- 실속(2종) 1잔 3,000원\n- 간편(4종) 1잔 3,300원\n\n2. 츄러스는 50인분부터 주문할 수 있어요. 50인분으로 계산해 볼까요?';
  const r = await run({ messages: [{ role: 'user', content: '커피츄러스할게요' }, { role: 'assistant', content: '인분 수를 알려 주세요.' }, { role: 'user', content: '커피100인분 츄러스 30인분\n다음주수요일\n연세대학교\n1시' }], script: [text(ask)] });
  assert.match(r.reply, /츄러스는 50인분부터 주문할 수 있어요\. 50인분으로 계산해 볼까요\?/);
  assert.ok(!r.meta.perMenuMinGuard);
  // 최소보다 적게 말하지 않은 손님에게 먼저 꺼낸 최소 수량 문장은 그대로 뺌
  const many = await run({ messages: [{ role: 'user', content: '커피 100인분 츄러스 100인분 견적 부탁해요' }], script: [text('커피와 츄러스 모두 가능해요. 츄러스는 50인분부터 주문할 수 있어요.')] });
  assert.ok(!/50인분/.test(many.reply));
});

// ───────── 연락처 판정 ─────────
test('연락처 판정: 남의 번호로 말한 것은 손님 연락처가 아님', () => {
  const u = (content) => [{ role: 'user', content }];
  assert.deepEqual(ownContacts(u('관리실 번호는 02-123-4567이에요')).phones, []);
  assert.deepEqual(ownContacts(u('베이직세트 200잔 강남구 견적 주세요. 행사장 관리실 번호는 02-123-4567이에요')).phones, []);   // 앞 문장의 "견적 주세요"에 속지 않음
  assert.deepEqual(ownContacts(u('현장 담당자분 번호는 010-5555-0188입니다. 이쪽으로 연락 주세요.')).phones, ['010-5555-0188']);
  assert.deepEqual(ownContacts(u('관리실 번호는 02-123-4567이에요. 견적서는 메일로 보내 주세요.')).phones, []);
  assert.deepEqual(ownContacts(u('친구 010-2222-3333 한테 들었어요')).phones, []);
  assert.deepEqual(ownContacts(u('I need 200 cups in Gangnam-gu. The venue office number is 02-123-4567.')).phones, []);   // 실제 모델 시험에서 대신 접수되던 문장
  assert.deepEqual(ownContacts(u("My friend's phone number is 010-2222-3333")).phones, []);
  assert.deepEqual(ownContacts(u('My office number is 02-123-4567')).phones, ['02-123-4567']);
  assert.deepEqual(ownContacts(u('You can reach me at 010-5555-0144')).phones, ['010-5555-0144']);
  assert.deepEqual(ownContacts(u('The venue manager number is 010-5555-0144, please call him')).phones, ['010-5555-0144']);
  assert.deepEqual(ownContacts(u('010-2222-3333은 경비실이에요')).phones, []);
  assert.deepEqual(ownContacts(u('010-2222-3333 이 번호로는 연락하지 마세요')).phones, []);
  assert.deepEqual(ownContacts(u('010-5555-0199')).phones, ['010-5555-0199']);
  assert.deepEqual(ownContacts(u('베이직세트 200잔이요. 제 번호는 010-5555-0199')).phones, ['010-5555-0199']);
  assert.deepEqual(ownContacts(u('현장 담당자분 010-5555-0199로 연락 주세요')).phones, ['010-5555-0199']);   // 그 번호로 연락해 달라고 하면 연락처
  assert.deepEqual(ownContacts(u('담당자 김대리 010-5555-0199 입니다')).phones, ['010-5555-0199']);          // 회사 담당자 번호는 연락처
  assert.deepEqual(ownContacts(u('견적서 받을 곳: 010-5555-0199')).phones, ['010-5555-0199']);               // 연락처 카드
  assert.deepEqual(ownContacts(u('대표님 생신 행사예요. 010-5555-0199')).phones, ['010-5555-0199']);
  assert.deepEqual(ownContacts(u('친구 결혼식이에요. 메일은 a.b@example.com')).emails, ['a.b@example.com']);
});

test('연락처 판정: 남의 번호도 챗봇이 확인하고 손님이 그렇다고 하면 연락처', () => {
  const m = [{ role: 'user', content: '관리실 번호는 02-123-4567이에요' },
    { role: 'assistant', content: '견적서와 확인 연락을 이 번호로 드리면 될까요? 아니면 다른 연락처를 남겨 주시겠어요?' },
    { role: 'user', content: '네 그 번호로 주세요' }];
  assert.deepEqual(ownContacts(m).phones, ['02-123-4567']);
  m[2].content = '아니요 제 번호는 010-5555-0199예요';
  assert.deepEqual(ownContacts(m).phones, ['010-5555-0199']);
});

test('접수 검사: 자릿수·손님 글에 없는 번호·이메일 모양', () => {
  const m = [{ role: 'user', content: '연락처 0105551119, 메일 a.b@example.com' }];
  assert.equal(vetContact({}, m).status, 'need_contact');
  assert.equal(vetContact({ phone: '0105551119' }, m).status, 'check_phone');
  assert.equal(vetContact({ phone: '010-5555-1119' }, m).status, 'check_phone');        // 모델이 숫자를 보탠 번호
  assert.equal(vetContact({ email: 'a.b@example' }, m).status, 'check_email');
  assert.equal(vetContact({ email: 'other@example.com' }, m).status, 'check_email');     // 손님 글에 없는 주소
  assert.deepEqual(vetContact({ phone: '010-5555-1119', email: 'a.b@example.com' }, m), { status: null, dropPhone: true, dropEmail: false });
  assert.equal(vetContact({ phone: '0105551119' }, m).reason, 'length');
  assert.equal(vetContact({ phone: '010-5555-1119' }, m).reason, 'mismatch');
  // 같은 숫자 반복·연속 숫자는 손님이 그대로 써도 접수 안 함(12-15 실무 요청)
  assert.equal(vetContact({ phone: '010-2222-2222' }, [{ role: 'user', content: '010-2222-2222' }]).reason, 'pattern');
  assert.equal(vetContact({ phone: '010-1234-5678' }, [{ role: 'user', content: '010-1234-5678' }]).reason, 'pattern');
  assert.equal(vetContact({ phone: '010-242-2421' }, [{ role: 'user', content: '010-242-2421' }]).reason, 'length');
  // 한글로 적은 번호는 정상 번호(11-27 회귀 FS-05: 계속 거절돼 접수 손실)
  const ko = [{ role: 'user', content: '제 번호는 공일공 공공공공 일일공오 입니다' }];
  assert.equal(vetContact({ phone: '010-0000-1105' }, ko).status, null);
  assert.equal(vetContact({ phone: '010-0000-1106' }, ko).status, 'check_phone');
  assert.equal(vetContact({ phone: '010-1234-5679' }, [{ role: 'user', content: '010 일이삼사 5679' }]).status, null);
  // 국제 형식(+82)으로 준 번호는 정상 번호(11-27 고정 세트 FS-14: 처음에 거절됨)
  const intl = [{ role: 'user', content: 'My number is +82 10 5555 0199' }];
  assert.equal(vetContact({ phone: '+82 10 5555 0199' }, intl).status, null);
  assert.equal(vetContact({ phone: '010-5555-0199' }, intl).status, null);
  assert.equal(vetContact({ phone: '+82-10-5555-0199' }, [{ role: 'user', content: '010-5555-0199' }]).status, null);
  assert.equal(vetContact({ phone: '+82 (0)10 5555 0199' }, [{ role: 'user', content: '+82 (0)10 5555 0199' }]).status, null);
  assert.equal(vetContact({ phone: '+82 10 5555 019' }, [{ role: 'user', content: '+82 10 5555 019' }]).status, 'check_phone');
  assert.deepEqual(ownContacts(intl).phones, ['+82 10 5555 0199']);
  const ok = [{ role: 'user', content: '010 5555 0199 입니다' }];
  assert.equal(vetContact({ phone: '010-5555-0199' }, ok).status, null);
  assert.equal(vetContact({ phone: '02-123-4567' }, [{ role: 'user', content: '관리실 번호는 02-123-4567' }]).status, 'confirm_contact');
});

// ───────── 접수 흐름 ─────────
test('정상 번호로 접수: 문자 1건·시트 1건·"전달됐어요" 표시, 가정한 값이 구분돼 남음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', region: '강남구', menu: '베이직세트 200잔', drinkChoice: '기본 구성(임시) · 담당자 확인' }), text('**합계 800,000원**\n접수했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.equal(r.calls.sheet.length, 1);
  assert.equal(lastLine(r.reply), MARK);
  assert.match(r.calls.sms[0], /연락처: 010-5555-0199/);
  assert.match(r.calls.sms[0], /견적: 800,000원/);
  assert.equal(r.leads.length, 1);
  assert.deepEqual(r.leads[0].delivery, { alert: 'ok', channel: 'sms', sheet: 'ok', kind: 'new', notice: 'new' });
  assert.equal(r.meta.leadState, 'delivered');
  assert.equal(r.leads[0].fields.said.phone, '010-5555-0199');
  assert.equal(r.leads[0].fields.computed.subtotal, 800000);
});

test('전기·현수막을 말하지 않은 접수: 알림에 "확인 필요", 기록에는 가정한 값·확인할 것으로 구분', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    // 모델이 묻지도 듣지도 않은 현수막 값(빈 배열)을 넣어도 서버가 뺌
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { sideBanners: [] })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔', drinkChoice: '기본 구성(임시) · 담당자 확인' }), text('접수했어요.')],
  });
  assert.match(r.calls.sms[0], /전기: 확인 필요\(있다고 보고 계산\)/);
  assert.match(r.calls.sms[0], /현수막: 확인 필요\(상단·중앙 서비스 · 좌·우 기본 디자인 예정\)/);
  assert.match(r.calls.sms[0], /견적서 빈 칸: .*전기, 출력물\(현수막\)/);
  const f = r.leads[0].fields;
  assert.deepEqual(f.assumed, ['전기 220V 연결 가능', '현수막 좌·우 기본 디자인', '음료 기본 구성', '배식 3시간']);
  assert.ok(f.needsCheck.includes('전기') && f.needsCheck.includes('출력물(현수막)') && f.needsCheck.includes('주소'));
  assert.equal(f.said.drinkChoice, undefined);
});

test('손님이 전기 없음·좌우 현수막을 말한 접수: 가정으로 적지 않음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구, 전기는 없고 좌우 현수막도 해주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { powerAvailable: false, sideBanners: ['좌', '우'] })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔' }), text('접수했어요.')],
  });
  assert.match(r.calls.sms[0], /전기: 없음\(자가발전기 포함\)/);
  assert.match(r.calls.sms[0], /현수막: 상단·중앙 서비스 · 좌·우 따로 제작/);
  assert.ok(!r.leads[0].fields.assumed.includes('전기 220V 연결 가능'));
  assert.ok(!r.leads[0].fields.assumed.includes('현수막 좌·우 기본 디자인'));
});

test('잘못된 번호(10자리 010): 모델이 숫자를 보태 접수하려 해도 접수 안 됨, 접수 표시 없음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적, 연락처 0101111111' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-1111-1111', menu: '베이직세트 200잔' }), text('번호가 한 자리 빠진 것 같아요. 다시 확인해 주시겠어요?')],
  });
  assert.equal(r.calls.sms.length, 0);
  assert.equal(r.calls.sheet.length, 0);
  assert.ok(!r.reply.includes('✅'));
  assert.equal(r.leads[0].status, 'check_phone');
  // 보드가 접수 연락처로 읽는 input에는 받아들이지 않은 번호가 없음
  assert.equal(r.leads[0].input.phone, undefined);
  assert.deepEqual(r.leads[0].rejected, { phone: '010-1111-1111' });
});

test('보드 연동 계약: 접수 기록의 기존 칸(name·input·status)과 접수 판정 값(submitted·received)은 그대로', async () => {
  const ok = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script() });
  const failed = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), solapi: 'fail' });
  for (const [r, status] of [[ok, 'submitted'], [failed, 'received']]) {
    const t = r.leads[0];
    assert.equal(t.name, 'submit_lead');
    assert.equal(t.status, status);
    assert.equal(t.input.phone, '010-5555-0199');
    assert.equal(t.input.menu, '베이직세트 200잔');
    assert.equal(r.meta.lead, true);
    assert.ok(r.meta.tools.some((x) => x.name === 'calculate_quote'));
  }
});

test('한글로 적은 번호: 모델이 숫자로 바꿔 접수하면 접수됨', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 견적서 받을 곳: 공일공 공공공공 일일공오' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-0000-1105', menu: '베이직세트 200잔' }), text('접수했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /연락처: 010-0000-1105/);
  assert.equal(lastLine(r.reply), MARK);
});

test('국제 형식(+82) 번호: 모델이 그대로 넣어도, 010으로 바꿔 넣어도 접수됨', async () => {
  for (const phone of ['+82 10 5555 0199', '010-5555-0199']) {
    const r = await run({
      messages: [{ role: 'user', content: 'I need a quote for 200 cups of the basic coffee set in Gangnam. My number is +82 10 5555 0199' }],
      script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: 'N/A', phone, menu: 'Basic set 200 cups' }), text('Your request is in.')],
    });
    assert.equal(r.calls.sms.length, 1, phone);
    assert.equal(r.leads[0].status, 'submitted', phone);
  }
});

test('남의 번호만 말한 대화: 서버가 대신 접수하지 않고, 연락처 카드 단계 그대로', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구, 12월 20일 14시 시작이고 전기 돼요. 행사장 관리실 번호는 02-123-4567이에요' }],
    script: [tool('calculate_quote', Object.assign({}, BASIC200, { eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true })), text('베이직세트 200잔, 강남구로 확인했어요.')],   // 행사 조건이 모인 상태(카드 단계)
  });
  assert.equal(r.calls.sms.length, 0);
  assert.equal(r.calls.sheet.length, 0);
  assert.ok(!r.reply.includes('✅'));
  assert.ok(!/800,000/.test(r.reply), '연락처 전에는 금액을 보여 주지 않음');
  assert.match(r.reply, /견적서를 받으실 연락처/);
});

test('남의 번호를 모델이 접수하려 하면 먼저 확인하게 하고, 손님이 그렇다고 하면 접수', async () => {
  const first = [{ role: 'user', content: '베이직세트 200잔 강남구요. 행사장 관리실 번호는 02-123-4567이에요' }];
  const a = await run({ messages: first, script: [tool('submit_lead', { contactName: '미기재', phone: '02-123-4567', menu: '베이직세트 200잔' }), text('견적서와 확인 연락을 이 번호로 드리면 될까요? 아니면 다른 연락처를 남겨 주시겠어요?')] });
  assert.equal(a.calls.sms.length, 0);
  assert.equal(a.leads[0].status, 'confirm_contact');
  const b = await run({
    messages: [...first, { role: 'assistant', content: a.reply }, { role: 'user', content: '네 그 번호로 주세요' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '02-123-4567', menu: '베이직세트 200잔' }), text('접수했어요.')],
  });
  assert.equal(b.calls.sms.length, 1);
  assert.match(b.calls.sms[0], /연락처: 02-123-4567/);
  assert.equal(lastLine(b.reply), MARK);
});

test('연락처 없는 접수 시도: 접수 안 됨', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구로 상담 신청할게요' }],
    script: [tool('submit_lead', { contactName: '홍길동', menu: '베이직세트 200잔' }), text('연락처를 남겨 주시겠어요?')],
  });
  assert.equal(r.calls.sms.length, 0);
  assert.equal(r.calls.sheet.length, 0);
  assert.ok(!r.reply.includes('✅'));
  assert.equal(r.leads[0].status, 'need_contact');
  assert.match(r.reply, /연락처/, '모델 답이 연락처 요청 한 문장뿐이어도 빈 답이 나가지 않음');
});

test('번호를 받았는데 모델이 접수를 빠뜨리면 서버가 대신 접수(1건만)', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), text('**합계 800,000원**')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /서버가 대신 접수/);
  assert.equal(lastLine(r.reply), MARK);
});

test('중복 접수: 같은 답에서 같은 내용을 두 번 접수해도 알림은 1건', async () => {
  const lead = { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔' };
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', lead), tool('submit_lead', lead), text('접수했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.equal(r.calls.sheet.length, 1);
  // 같은 요청의 접수는 모아 합쳐 한 번만 보내고 기록도 한 건(PR #126 코드 검수 — 전에는 두 번째를 '중복'으로 따로 기록)
  assert.equal(r.leads.length, 1);
  assert.equal(r.leads[0].merged, 2);
});

test('중복 접수: 이미 접수한 대화의 다음 접수는 새 접수가 아니라 "추가 정보"', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' },
      { role: 'assistant', content: '**합계 800,000원**\n접수했어요.\n\n' + MARK },
      { role: 'user', content: '이름은 홍길동입니다' }],
    script: [tool('submit_lead', { contactName: '홍길동', phone: '010-5555-0199', menu: '베이직세트 200잔' }), text('성함 전달했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 AI 상담 · 추가 정보/);
  assert.equal(lastLine(r.reply), MARK_UPDATE);
});

test('접수 뒤 인원 변경: 모델이 다시 접수하지 않아도 바뀐 견적이 자동 전달됨', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' },
      { role: 'assistant', content: '- 베이직세트 3,500원 × 200잔 — 700,000원\n- 출장비(강남구) — 100,000원\n**합계 800,000원** (부가세 별도)\n\n' + MARK },
      { role: 'user', content: '250잔으로 바꿔 주세요' }],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 250 }], region: '강남구' }), text('**합계 975,000원** (부가세 별도)')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /견적 변경\(자동 전달\)/);
  assert.match(r.calls.sms[0], /800,000원 → 975,000원/);
  assert.match(r.calls.sms[0], /연락처: 010-5555-0199/);
  assert.match(r.calls.sms[0], /변경 요청 1차\]/);   // 손님이 "바꿔 주세요"라고 한 변경
  assert.equal(lastLine(r.reply), MARK_CHANGE);
});

// ───────── 접수 뒤 변경 요청(12-01) ─────────
const QUOTED = '- 베이직세트 3,500원 × 200잔 — 700,000원\n- 출장비(강남구) — 100,000원\n**합계 800,000원** (부가세 별도)\n배식 14:00~17:00\n\n' + MARK;
const FIRST = [{ role: 'user', content: '12월 20일 14시부터 베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }, { role: 'assistant', content: QUOTED }];
const TIME_CHANGE = '행사 시작 시간을 14시에서 17시로 변경해 주세요';

test('변경 요청: 접수 뒤 14시 → 17시 — "변경 요청"으로 구분돼 다시 전달되고 최초 접수와 같은 상담 번호', async () => {
  const first = await run({ messages: [FIRST[0]], script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔', serveTime: '14:00~17:00' }), text('**합계 800,000원**')] });
  assert.match(first.calls.sms[0], /^\[푸드트럭하우스 AI 상담 신청\]/);
  assert.ok(!/변경 요청/.test(first.calls.sms[0]));
  const r = await run({
    messages: [...FIRST, { role: 'user', content: TIME_CHANGE }],
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔', serveTime: '17:00~20:00', changes: '배식 시작 시각: 14시 → 17시' }), text('변경 요청을 담당자에게 전달했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 AI 상담 · 변경 요청 1차\]\n상태: 변경 요청( · [^\n]*)?\n바뀐 내용: 배식 시작 시각: 14시 → 17시\n※ 앞서 접수된 상담 건의 변경 요청\(새 상담 아님\)/);
  assert.match(r.calls.sms[0], /날짜·시간: 17:00~20:00/);
  assert.match(r.calls.sms[0], /연락처: 010-5555-0199/);
  const id = (s) => (s.match(/상담 번호: (\S+)/) || [])[1];
  assert.ok(id(first.calls.sms[0]) && id(first.calls.sms[0]) === id(r.calls.sms[0]));
  assert.match(String(r.calls.sheet[0].note), /^\[변경 요청 1차\] 배식 시작 시각: 14시 → 17시/);
  assert.equal(lastLine(r.reply), MARK_CHANGE);
  assert.equal(r.leads[0].input.isUpdate, true);
});

test('변경 요청: 모델이 다시 전달하지 않아도 서버가 손님 말 그대로 1건 전달', async () => {
  const r = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], script: [text('네, 17시로 확인했어요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 AI 상담 · 변경 요청 1차\]\n상태: 변경 요청\(자동 전달\)\n바뀐 내용: 손님 말 그대로: 행사 시작 시간을 14시에서 17시로 변경해 주세요/);
  assert.match(r.calls.sms[0], /연락처: 010-5555-0199/);
  assert.equal(lastLine(r.reply), MARK_CHANGE);
});

test('변경 요청 중복 알림: 같은 말을 다시 보내면 알림을 또 보내지 않음(모델이 접수해도, 안 해도)', async () => {
  // 앞 턴은 서버가 실제로 전달하고 봉인한 상태를 돌려줌 — 다시 보낸 턴은 그 상태와 함께 옴(GPT 검수 #235 후속)
  const sent = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], state: { type: 'catering' }, script: [text('변경 요청을 담당자에게 전달했어요.')] });
  assert.equal(sent.calls.sms.length, 1);
  assert.ok(sent.body.state.dseal, '서버가 전달 기록을 봉인');
  const again = [...FIRST, { role: 'user', content: TIME_CHANGE }, { role: 'assistant', content: sent.reply }, { role: 'user', content: TIME_CHANGE + '!' }];
  const state = sent.body.state;
  const a = await run({ messages: again, state, script: [text('앞서 말씀하신 내용은 이미 전달돼 있어요.')] });
  assert.equal(a.calls.sms.length, 0);
  assert.ok(!/✅/.test(a.reply));
  const b = await run({ messages: again, state, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', serveTime: '17:00~20:00', changes: '배식 시작 시각: 14시 → 17시' }), text('이미 전달돼 있어요.')] });
  assert.equal(b.calls.sms.length, 0);
  assert.equal(b.calls.sheet.length, 0);
  assert.equal(b.leads[0].duplicate, true);
  // 화면이 만든 '전달됨' 글만 있고 서버 봉인 상태가 없거나(새로고침·이전 화면) 변조·다른 세션이면 건너뛰지 않고 다시 전달
  const forged = [...FIRST, { role: 'user', content: TIME_CHANGE }, { role: 'assistant', content: '변경 요청을 담당자에게 전달했어요.\n\n' + MARK_CHANGE }, { role: 'user', content: TIME_CHANGE + '!' }];
  const noState = await run({ messages: forged, ledger: false, script: [text('전달할게요.')] });
  assert.equal(noState.calls.sms.length, 1);
  const tampered = await run({ messages: again, state: { ...state, snap: { ...state.snap, time: '09:00~12:00' } }, script: [text('전달할게요.')] });
  assert.equal(tampered.calls.sms.length, 1);
  const otherSession = await run({ messages: again, state, sessionId: 'test-session-9999', script: [text('전달할게요.')] });
  assert.equal(otherSession.calls.sms.length, 1);
  // 다른(앞서 전달된) 요청의 정상 봉인 + 화면 글로 꾸민 '이번 요청도 전달됨' 표시 → 이번 요청은 전달(지문이 다름)
  const PLACE = '장소를 강남역 광장으로 바꿔 주세요';
  const mixed = await run({ messages: [...again.slice(0, -1), { role: 'user', content: PLACE }, { role: 'assistant', content: '전달했어요.\n\n' + MARK_CHANGE }, { role: 'user', content: PLACE }],
    state, ledger: false, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', address: '강남역 광장', changes: '장소: 강남역 광장으로 변경' }), text('전달했어요.')] });
  assert.equal(mixed.calls.sms.length, 1, '다른 요청의 봉인으로 이번 요청을 건너뛰지 않음');
});

test('#235 후속 GPT 검수: 실패만 담긴 정상 봉인(알림 실패·기록만 남음)이면 같은 말을 다시 보낼 때 재전송', async () => {
  const stored = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], state: { type: 'catering' }, solapi: 'fail', script: [text('변경 요청을 확인했어요.')] });
  assert.equal(stored.body.state.dlv.lead, 'stored');
  const again = [...FIRST, { role: 'user', content: TIME_CHANGE }, { role: 'assistant', content: stored.reply }, { role: 'user', content: TIME_CHANGE }];
  const retry = await run({ messages: again, state: stored.body.state, script: [text('다시 전달할게요.')] });
  assert.equal(retry.calls.sms.length, 1);
  assert.equal(retry.body.state.dlv.lead, 'sent');
});

test('변경 요청: 같은 답에서 모델이 전달했으면 서버가 또 보내지 않고, 다른 변경(장소)은 2차로 전달', async () => {
  const r = await run({
    messages: [...FIRST, { role: 'user', content: TIME_CHANGE }, { role: 'assistant', content: '전달했어요.\n\n' + MARK_CHANGE }, { role: 'user', content: '장소도 강남역 광장으로 바꿔 주세요' }],
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', address: '강남역 광장', changes: '장소: 강남역 광장으로 변경' }), text('전달했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /변경 요청 2차\]/);
});

test('변경 요청 아님: 접수 뒤 일반 질문·정보 추가는 변경 요청으로 가지 않음', async () => {
  const q = await run({ messages: [...FIRST, { role: 'user', content: '주차는 어디에 하면 되나요?' }], script: [text('행사장 안내에 따라 주차해요.')] });
  assert.equal(q.calls.sms.length, 0);
  const add = await run({ messages: [...FIRST, { role: 'user', content: '이름은 홍길동입니다' }], script: [tool('submit_lead', { contactName: '홍길동', phone: '010-5555-0199' }), text('전달했어요.')] });
  assert.match(add.calls.sms[0], /추가 정보 1차\]\n상태: 정보 추가/);
  assert.equal(lastLine(add.reply), MARK_UPDATE);
});

test('변경 요청 아님: 묻기만 하는 말은 전달하지 않고, 바꿀 값이 있는 질문은 전달', async () => {
  for (const q of ['메뉴 바꿀 수 있나요?', '혹시 날짜 변경도 가능한가요?', '시간 변경하면 추가 비용 있나요?', '장소를 바꿔도 되는지요']) {
    const r = await run({ messages: [...FIRST, { role: 'user', content: q }], script: [text('네, 담당자와 협의해 도와드려요.')] });
    assert.equal(r.calls.sms.length, 0, q);
    assert.ok(!/✅/.test(r.reply), q);
  }
  const r = await run({ messages: [...FIRST, { role: 'user', content: '14시에서 17시로 변경 가능할까요?' }], script: [text('담당자가 확인해 드려요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /변경 요청\(자동 전달\)/);
});

test('접수 뒤 옵션 추가: 메뉴·인분이 같아도 "추가해 주세요"면 바뀐 견적 전달, "넣으면 얼마예요?"는 전달 안 함', async () => {
  const calc = tool('calculate_quote', Object.assign({}, BASIC200, { powerAvailable: false }));
  const add = await run({ messages: [...FIRST, { role: 'user', content: '전기가 없어서 발전기도 추가해 주세요' }], script: [calc, text('**합계 850,000원** (부가세 별도)')] });
  assert.equal(add.calls.sms.length, 1);
  assert.match(add.calls.sms[0], /견적 변경\(자동 전달\)/);
  assert.match(add.calls.sms[0], /800,000원 → 8\d\d,000원/);
  const ask = await run({ messages: [...FIRST, { role: 'user', content: '발전기 넣으면 얼마예요?' }], script: [calc, text('**합계 850,000원** (부가세 별도)')] });
  assert.equal(ask.calls.sms.length, 0);
});

test('접수 뒤 되돌리기: 옵션을 빼거나 수량을 되돌려 예전 금액이 돼도 전달, 전달 안 된 비교 뒤 원래대로는 전달 안 함', async () => {
  const sent850 = { role: 'assistant', content: '- 자가발전기 — 50,000원\n**합계 850,000원** (부가세 별도)\n\n' + MARK_CHANGE };
  const back = await run({ messages: [...FIRST, { role: 'user', content: '전기가 없어서 발전기도 추가해 주세요' }, sent850, { role: 'user', content: '발전기는 빼 주세요' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원** (부가세 별도)')] });
  assert.equal(back.calls.sms.length, 1);
  assert.match(back.calls.sms[0], /850,000원 → 800,000원/);
  const sent975 = { role: 'assistant', content: '- 베이직세트 3,500원 × 250잔 — 875,000원\n**합계 975,000원** (부가세 별도)\n\n' + MARK_CHANGE };
  const qty = await run({ messages: [...FIRST, { role: 'user', content: '250잔으로 바꿔 주세요' }, sent975, { role: 'user', content: '다시 200잔으로 바꿔 주세요' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원** (부가세 별도)')] });
  assert.equal(qty.calls.sms.length, 1);
  assert.match(qty.calls.sms[0], /975,000원 → 800,000원/);
  // 비교만 해 본 금액(전달 안 됨) 뒤에 원래대로 — 담당자 쪽은 이미 800,000원이라 다시 보내지 않음
  const shown = { role: 'assistant', content: '발전기를 넣으면\n**합계 850,000원** (부가세 별도)' };
  const keep = await run({ messages: [...FIRST, { role: 'user', content: '발전기 넣으면 얼마예요?' }, shown, { role: 'user', content: '그냥 원래대로 할게요' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원** (부가세 별도)')] });
  assert.equal(keep.calls.sms.length, 0);
  // 비교 금액을 본 뒤 이름만 보탠(합계 없는 전달) 다음에 원래대로 — 여전히 다시 보내지 않음
  const named = { role: 'assistant', content: '성함 전달했어요.\n\n' + MARK_UPDATE };
  const keep2 = await run({ messages: [...FIRST, { role: 'user', content: '발전기 넣으면 얼마예요?' }, shown, { role: 'user', content: '이름은 홍길동이에요' }, named, { role: 'user', content: '발전기는 그냥 원래대로 할게요' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원** (부가세 별도)')] });
  assert.equal(keep2.calls.sms.length, 0);
});

test('표시 줄 흉내: 모델이 쓴 "변경 요청 접수 완료 — …" 줄은 빼고 서버 표시 한 줄만', async () => {
  const r = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', changes: '배식 시작 시각: 14시 → 17시' }), text('가능한지는 담당자가 확인해 드려요.\n✅ 변경 요청 접수 완료 — 담당자에게 전달됐어요')] });
  assert.equal((r.reply.match(/완료 —/g) || []).length, 1);
  assert.equal(lastLine(r.reply), MARK_CHANGE);
  for (const fake of ['**✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요**', '- 추가 정보 전달 완료 — 담당자에게 전달됐어요']) {   // 굵게·글머리표로 쓴 흉내 줄
    const x = await run({ messages: [...FIRST, { role: 'user', content: TIME_CHANGE }], script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', changes: '배식 시작 시각: 14시 → 17시' }), text('담당자가 확인해 드려요.\n' + fake)] });
    assert.equal((x.reply.match(/완료 —/g) || []).length, 1, fake);
  }
});

test('최소 주문 금액 미달인데 고르기 전에 접수: 알림에 "손님 선택 전" 표시, 금액을 더하지 않음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '실속세트 50잔 견적, a.b@example.com 으로 보내주세요' }],
    script: [tool('calculate_quote', { items: [{ name: '실속세트(커피음료 2종)', servings: 50 }] }), tool('submit_lead', { contactName: '미기재', email: 'a.b@example.com', menu: '실속세트 50잔' }), text('접수했어요. 두 가지 중 골라 주세요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /최소 주문 금액 미달\(450,000원 모자람\) · 손님 선택 전/);
  assert.ok(!/최소 주문 금액 맞춤 \+/.test(r.calls.sms[0]));
  assert.deepEqual(r.leads[0].fields.computed, { status: 'below_minimum', minimum: 600000, short: 450000 });
});

// ───────── 커피 세트 음료 규칙 ─────────
test('간편세트 음료 변경 문의: 알림 상태 줄에 "음료 구성 문의"가 붙고, 견적은 그대로 계산됨', async () => {
  const r = await run({
    messages: [{ role: 'user', content: '간편세트 200잔 강남구 견적 주세요. 레몬에이드 대신 자몽에이드로 바꿀 수 있나요? 010-5555-0199' }],
    script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 200 }], region: '강남구' }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '간편세트 200잔', drinkChoice: '변경 문의: 레몬에이드 → 자몽에이드 · 담당자 확인' }),
      text('음료 변경은 담당자가 확인해서 알려 드릴게요.\n**합계 760,000원** (부가세 별도)')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /상태: .*음료 구성 문의 — 담당자 확인/);
  assert.match(r.calls.sms[0], /음료 구성: 변경 문의: 레몬에이드 → 자몽에이드/);
  assert.match(r.calls.sms[0], /견적: 760,000원/);
  assert.equal(r.leads[0].fields.said.drinkChoice, '변경 문의: 레몬에이드 → 자몽에이드 · 담당자 확인');
});

// 비표준 음료 구성(이슈 #87): 5종 요청은 간편 4종으로 임시 계산하되, 손님이 원한 구성과 확인 필요 상태가 담당자에게 빠짐없이 감
const FIVE = '간편세트로 하되 음료는 5종으로 하고 싶어요. 아메리카노, 카페라떼, 바닐라라떼, 복숭아아이스티, 레몬에이드요. 200잔 강남구 견적 주세요. 010-5555-0199';
const SIMPLE200 = { items: [{ name: '간편세트(커피음료 4종)', servings: 200 }], region: '강남구' };
test('5종 요청: 4종 기준 임시 견적 + 알림 맨 위에 "음료 구성 확인 필요", 손님이 말한 음료 5개가 모두 남음', async () => {
  const r = await run({ messages: [{ role: 'user', content: FIVE }],
    script: [tool('calculate_quote', SIMPLE200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '간편세트 200잔', drinkChoice: '변경 문의: 5종 요청 · 담당자 확인' }), text('5종 구성은 담당자가 확인해서 알려 드릴게요.\n**합계 760,000원**')] });
  const sms = r.calls.sms[0];
  assert.equal(r.calls.sms.length, 1);
  assert.match(sms, /^\[푸드트럭하우스 AI 상담 신청\]\n상태: [^\n]*음료 구성 문의 — 담당자 확인[^\n]*\n⚠ 음료 구성 확인 필요 — 손님 희망 5종: 아메리카노, 카페라떼, 바닐라라떼, 복숭아아이스티, 레몬에이드 · 견적은 기존 세트 기준 임시 계산\(제공 여부·금액 미확정\)/);
  assert.match(sms, /견적서 빈 칸: [^\n]*음료 구성/);
  assert.match(sms, /메뉴\/인분: 간편세트\(커피음료 4종\) 200잔/);
  assert.match(sms, /견적: 760,000원/);   // 금액은 4종 기준 그대로(5종 금액을 만들지 않음)
  const dc = r.leads[0].input.drinkChoice;
  for (const d of ['아메리카노', '카페라떼', '바닐라라떼', '복숭아아이스티', '레몬에이드']) assert.ok(dc.includes(d), d);
  assert.match(dc, /^변경 문의: 5종 요청 · 담당자 확인 \/ 손님 희망 5종/);
  assert.ok(r.leads[0].fields.needsCheck.includes('음료 구성'));
  assert.match(String(r.calls.sheet[0].note), /^\[음료 구성 확인 필요\]/);
  assert.match(String(r.calls.sheet[0].note), /레몬에이드/);
});

test('5종 요청: 모델이 음료 구성을 비워도, 접수 뒤 변경 요청·서버 자동 전달에도 같은 표시가 감(중복 알림 없음)', async () => {
  const blank = await run({ messages: [{ role: 'user', content: FIVE }], script: [tool('calculate_quote', SIMPLE200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('**합계 760,000원**')] });
  assert.match(blank.calls.sms[0], /⚠ 음료 구성 확인 필요 — 손님 희망 5종/);
  assert.match(blank.calls.sms[0], /음료 구성: 손님 희망 5종: 아메리카노, 카페라떼, 바닐라라떼, 복숭아아이스티, 레몬에이드 \(손님 말: /);
  const first = [{ role: 'user', content: '간편세트 200잔 강남구 견적 주세요. 010-5555-0199' }, { role: 'assistant', content: '- 간편세트 3,300원 × 200잔 — 660,000원\n**합계 760,000원**\n\n' + MARK }];
  const later = '음료를 6종으로 변경해 주세요. 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드, 청포도에이드로요';
  const chg = await run({ messages: [...first, { role: 'user', content: later }], state: { type: 'catering' }, script: [text('담당자가 확인해서 알려 드릴게요.')] });   // 모델이 전달을 빠뜨림 → 서버 자동 전달
  assert.equal(chg.calls.sms.length, 1);
  assert.match(chg.calls.sms[0], /변경 요청 1차\]/);
  assert.match(chg.calls.sms[0], /⚠ 음료 구성 확인 필요 — 손님 희망 6종: 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드, 청포도에이드/);
  // 다시 보낸 턴은 서버가 봉인해 돌려준 상태와 함께 옴(GPT 검수 #235 후속)
  const resend = await run({ messages: [...first, { role: 'user', content: later }, { role: 'assistant', content: chg.reply }, { role: 'user', content: later }], state: chg.body.state, script: [text('이미 전달돼 있어요.')] });
  assert.equal(resend.calls.sms.length, 0);
});

test('5종 요청: 세트 줄 아래 구성 줄에 희망 음료를 쓰면 기준 세트의 기본 구성으로 바로잡고, 대략 금액 줄의 "부가세 별도"도 뺌(테스터 G03-103A)', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));   // 동절기 기본 구성
  const msg = '음료 5종으로 200잔 강남구 견적 주세요. 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드요. 010-5555-0199';
  const r = await run({ messages: [{ role: 'user', content: msg }],
    script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 200 }], region: '강남구' }), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }),
      text('간편세트(커피음료 4종) 3,300원 × 200잔 — 660,000원\n└ 아메리카노·카페라떼·유자차·핫초코·레몬에이드\n출장비(강남구) — 100,000원\n**합계 760,000원** (확정 전 예상 금액)')] });
  const lines = r.reply.split('\n');
  const at = lines.findIndex((l) => /간편세트/.test(l) && /×/.test(l));
  assert.match(lines[at + 1], /^└ 기본 구성: /);
  assert.ok(!/레몬에이드|카페라떼/.test(lines[at + 1]));   // 간편 겨울 기본 구성에는 없는 음료
  assert.match(r.reply, /희망 구성: 5종 — 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드/);
  assert.equal(r.meta.drinkContentsGuard, true);
  // 연락처 카드를 건너뛴 손님의 대략 금액 줄
  const rough = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구요' }, { role: 'assistant', content: '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.' }, { role: 'user', content: '번호 없이 대략 금액만 보기' }],
    script: [tool('calculate_quote', BASIC200), text('대략 80만 원(부가세 별도, 확정 전)이에요.\n금액은 부가세 별도예요. 날짜가 정해지면 알려 주세요.')] });
  assert.match(rough.reply, /대략 80만 원/);
  assert.ok(!/부가세 별도/.test(rough.reply));
  assert.match(rough.reply, /날짜가 정해지면 알려 주세요/);   // 같은 줄의 다른 문장은 남김
});

test('5종 요청: 모델이 베이직 7종으로 올려 계산해도 간편 4종 기준으로 고정되고, 답에 희망 구성과 임시 기준이 구분돼 나옴(12-01 실무 검수)', async () => {
  const msg = '음료 5종으로 200잔 강남구 견적 주세요. 아메리카노, 카페라떼, 바닐라라떼, 복숭아아이스티, 레몬에이드요. 010-5555-0199';
  const r = await run({ messages: [{ role: 'user', content: msg }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('- 간편세트 3,300원 × 200잔 — 660,000원\n- 출장비(강남구) — 100,000원\n**합계 760,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.input.items[0].name, '간편세트(커피음료 4종)');   // 베이직으로 온 입력을 간편으로
  assert.equal(calc.subtotal, 760000);
  assert.equal(r.meta.drinkBasisGuard, true);
  assert.match(r.reply, /희망 구성: 5종 — 아메리카노, 카페라떼, 바닐라라떼, 복숭아아이스티, 레몬에이드 \(간편세트\(4종\) 기준 임시 견적 · 담당자 확인 후 확정\)\n\*\*합계 760,000원\*\*/);
  assert.match(r.calls.sms[0], /⚠ 음료 구성 확인 필요 — 손님 희망 5종/);
  assert.match(r.calls.sms[0], /견적: 760,000원/);
  // 손님이 직접 베이직을 골랐으면 그대로
  const own = await run({ messages: [{ role: 'user', content: '베이직세트로 하되 5종만 해 주세요. 200잔 강남구. 010-5555-0199' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원**')] });
  assert.equal(own.meta.tools.find((t) => t.name === 'calculate_quote').input.items[0].name, '베이직세트(커피음료 7종)');
  // 손님이 베이직을 골랐는데 모델이 5종 규칙에 끌려 간편으로 요청한 경우(테스터 G03-103C·G06-103C) → 베이직으로 맞춤
  const SIMPLE = { items: [{ name: '간편세트(커피음료 4종)', servings: 200 }], region: '강남구' };
  const pulled = await run({ messages: [{ role: 'user', content: '베이직으로 5종만 할게요. 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드. 200잔 강남구 12월 12일. 010-5555-0199' }],
    script: [tool('calculate_quote', SIMPLE), text('**합계 800,000원**')] });
  const pc = pulled.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(pc.input.items[0].name, '베이직세트(커피음료 7종)');
  assert.equal(pc.subtotal, 800000);
  assert.match(pulled.reply, /희망 구성: 5종 — 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드 \(베이직세트\(7종\) 기준 임시 견적/);
  // 앞에서 간편을 말했다가 베이직으로 바꾼 경우 — 나중에 말한 세트
  const changed = await run({ messages: [{ role: 'user', content: '간편세트 보고 있는데요' }, { role: 'assistant', content: '네, 간편세트 안내해 드릴게요.' }, { role: 'user', content: '아니다, 베이직으로 5종만 할게요. 200잔 강남구. 010-5555-0199' }],
    script: [tool('calculate_quote', SIMPLE), text('**합계 800,000원**')] });
  assert.equal(changed.meta.tools.find((t) => t.name === 'calculate_quote').input.items[0].name, '베이직세트(커피음료 7종)');
});

test('6종 요청: 임시 가격 기준이 정해지지 않아 임의 세트로 계산하지 않고, 손님이 세트를 고르면 그 세트로 계산', async () => {
  const r = await run({ messages: [{ role: 'user', content: '음료 6종으로 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('6종 구성은 담당자가 확인해서 금액과 함께 안내드려요.')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.status, 'drink_basis_unconfirmed');
  assert.equal(calc.subtotal, undefined);
  assert.ok(!/합계|800,000/.test(r.reply));
  assert.match(r.calls.sms[0], /⚠ 음료 구성 확인 필요 — 손님 희망 6종/);
  const picked = await run({ messages: [{ role: 'user', content: '음료 6종으로 하고 싶은데 일단 베이직세트 기준으로 200잔 강남구 견적 주세요. 010-5555-0199' }], script: [tool('calculate_quote', BASIC200), text('**합계 800,000원**')] });
  assert.equal(picked.meta.tools.find((t) => t.name === 'calculate_quote').status, 'ok');
  assert.match(picked.reply, /희망 구성: 6종 \(베이직세트\(7종\) 기준 임시 견적/);
});

test('표준 세트(2·4·7·15종)만 말한 대화에는 음료 구성 확인 표시가 붙지 않음', async () => {
  const r = await run({ messages: [{ role: 'user', content: '베이직세트 7종 200잔 강남구 견적 주세요. 010-5555-0199' }], script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', drinkChoice: '기본 구성(임시) · 담당자 확인' }), text('**합계 800,000원**')] });
  assert.ok(!/음료 구성 확인 필요|음료 구성 문의/.test(r.calls.sms[0]));
  assert.ok(!r.leads[0].fields.needsCheck.includes('음료 구성'));
});

test('음료 고르기 버튼: 베이직(7종)에만 뜨고 25종에서 고름(12-04 꿀고구마라떼 제외), 간편(4종)·실속(2종)에는 안 뜸', async () => {
  const ask = (set, line) => run({
    messages: [{ role: 'user', content: set + ' 200잔 강남구 견적 주세요. 010-5555-0199' }],
    script: [tool('calculate_quote', { items: [{ name: set, servings: 200 }], region: '강남구' }),
      text('- ' + set + ' × 200잔\n  └ ' + line + '\n**합계 800,000원**\n\n음료는 기본 구성으로 잡아 둘까요? 바꾸고 싶은 음료가 있으면 말씀해 주세요.')],
  });
  const basic = await ask('베이직세트(커피음료 7종)', '아메리카노·카페라떼·복숭아아이스티·핫초코·유자차·얼그레이밀크티·애플캐모마일');
  assert.equal(basic.body.picker.count, 7);
  assert.equal(basic.body.picker.options.length, 25);
  assert.ok(['카라멜마끼야또', '유자차', '핫초코', '말차라떼', '생강레몬티'].every((d) => basic.body.picker.options.includes(d)));
  assert.equal((await ask('간편세트(커피음료 4종)', '아메리카노·핫초코·유자차·애플캐모마일')).body.picker, undefined);
  assert.equal((await ask('실속세트(커피음료 2종)', '아메리카노·유자차')).body.picker, undefined);
});

test('커피 세트 구성: 보드 DB 비고가 예전 것이어도 사무실 기본 구성으로 안내(가격은 DB 그대로)', async () => {
  const { getMenuData, seasonNote } = require('../src/menu/menu-source.js');
  const d = await getMenuData();
  const note = (n) => d.menus.find((m) => m.name === n).note;
  assert.match(note('실속세트(커피음료 2종)'), /동절기: 아메리카노·유자차$/);
  assert.match(note('베이직세트(커피음료 7종)'), /^하절기: 아메리카노·카페라떼·복숭아아이스티·레몬에이드·자몽에이드·청포도에이드·애플캐모마일 \/ 동절기: 아메리카노·카페라떼·복숭아아이스티·핫초코·유자차·얼그레이밀크티·애플캐모마일$/   /* 새 메뉴판(2026-12) 기준 */);
  assert.match(note('베이직세트(커피음료 7종)'), /^하절기: .*자몽에이드·청포도에이드·애플캐모마일 \//);
  for (const n of ['실속세트(커피음료 2종)', '간편세트(커피음료 4종)', '베이직세트(커피음료 7종)', '클래식세트(커피음료 15종+)']) {
    const kinds = Number(n.match(/(\d+)종/)[1]);
    for (const season of ['하절기', '동절기']) {
      const list = note(n).split(' / ').find((x) => x.startsWith(season)).replace(season + ': ', '').split('·');
      assert.equal(list.length, kinds, n + ' ' + season);
      assert.equal(new Set(list).size, kinds, n + ' ' + season + ' 중복');
      // 모든 음료가 고를 수 있는 25종 안에 있음
      const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');
      for (const x of list) assert.ok(CLASSIC_DRINKS.includes(x), n + ' ' + season + ': ' + x);
    }
  }
  assert.equal(d.menus.find((m) => m.name === '베이직세트(커피음료 7종)').price, 3500);
  assert.ok(!seasonNote(note('실속세트(커피음료 2종)')).includes('/'));
});

// ───────── 알림·기록 실패 ─────────
const LEAD_TURN = {
  messages: [{ role: 'user', content: '베이직세트 200잔 강남구 견적 주세요. 010-5555-0199' }],
  script: () => [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔' }), text('접수했어요.')],
};

test('기본 Slack 전용: 문자 API 호출 없이 접수 전달, 실패·미설정 시 기록만 남김', async () => {
  const old = process.env.LEAD_SMS_ENABLED;
  delete process.env.LEAD_SMS_ENABLED;
  try {
    for (const slackLead of ['ok', 'fail', null]) {
      const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), slackLead });
      assert.equal(r.calls.sms.length, 0);
      assert.equal(r.calls.sheet.length, 1);
      assert.equal(r.calls.slackLead.length, slackLead ? 1 : 0);
      if (slackLead === 'ok') {
        assert.equal(lastLine(r.reply), MARK);
        assert.equal(r.leads[0].delivery.channel, 'slack');
        assert.match(r.calls.slackLead[0], /견적: 800,000원/);
        assert.equal(r.calls.slackQuote.length, 0);
      } else {
        assert.equal(lastLine(r.reply), MARK_STORED);
        assert.equal(r.leads[0].delivery.alert, 'fail');
        // 접수 알림 실패는 Slack 장애 채널로 보내지 않음(#287 — 정기 점검 요약)
        assert.equal(r.calls.slackQuote.length, 0);
      }
    }
  } finally { if (old === undefined) delete process.env.LEAD_SMS_ENABLED; else process.env.LEAD_SMS_ENABLED = old; }
});

test('문자 실패 + 슬랙 접수 채널 성공: 전달된 것으로 봄', async () => {
  const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), solapi: 'fail', slackLead: 'ok' });
  assert.equal(r.calls.slackLead.length, 1);
  assert.equal(lastLine(r.reply), MARK);
  assert.equal(r.leads[0].delivery.channel, 'slack');
});

test('문자·슬랙 알림 실패 + 시트 기록 성공: "전달됐어요" 대신 "확인 후 연락", 장애 알림에는 손님 번호 없음', async () => {
  const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), solapi: 'fail' });
  assert.equal(lastLine(r.reply), MARK_STORED);
  assert.deepEqual(r.leads[0].delivery, { alert: 'fail', sheet: 'ok', kind: 'new', notice: 'new' });
  assert.equal(r.meta.leadState, 'stored');
  // 장애 알림은 Slack을 쓰지 않고(#287), 접수 문자 실패는 즉시 알리지 않음(정기 점검 요약) — 장애 기록에도 손님 번호 없음
  assert.equal(r.calls.slackQuote.length, 0);
  assert.ok(!/5555/.test(JSON.stringify(r.calls.ops)));
});

test('시트 기록 실패 + 문자 성공: 접수는 전달됨, 기록 실패가 남음', async () => {
  const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), sheet: 'fail' });
  assert.equal(lastLine(r.reply), MARK);
  assert.equal(r.leads[0].delivery.sheet, 'fail');
  assert.equal(r.calls.sms.length, 1);
});

test('알림·시트 실패 + 상담 기록 성공: 접수는 남았으므로 "확인 후 연락"', async () => {
  const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), solapi: 'fail', sheet: 'fail' });
  assert.equal(lastLine(r.reply), MARK_STORED);
  assert.equal(r.meta.leadState, 'pending');
  assert.equal(r.calls.slackQuote.length, 0);   // 장애 알림은 Slack을 쓰지 않음(#287)
});

test('알림·시트·상담 기록 모두 실패: 접수됐다고 하지 않고 다시 보내 달라고 안내', async () => {
  const r = await run({ messages: LEAD_TURN.messages, script: LEAD_TURN.script(), solapi: 'fail', sheet: 'fail', chatlog: 'fail' });
  assert.ok(!r.reply.includes('✅'));
  assert.ok(!/접수했어요/.test(r.reply));
  assert.match(r.reply, /전달되지 않았어요/);
  assert.match(r.reply, /1877-6901/);
  assert.equal(r.body.leadFailed, true);
  assert.equal(r.calls.slackQuote.length, 0);   // 장애 알림은 Slack을 쓰지 않음(#287)
  // 손님에게 오류 답(모두 실패)은 개발자 장애 기록 1건 — 손님 번호·상담 id 없음
  assert.deepEqual(r.calls.ops.map((o) => o.p_kind), ['error']);
  assert.ok(!/5555|test-session/.test(JSON.stringify(r.calls.ops)));
});

// ───────── 영어 대화 ─────────
const EN_TURN = {
  messages: [{ role: 'user', content: 'Hello, I need a quote for 200 cups of the basic coffee set in Gangnam. My phone number is 010-5555-0199' }],
  script: () => [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: 'N/A', phone: '010-5555-0199', menu: 'Basic set 200 cups' }), text('**Total 800,000 KRW**\nYour request is in.')],
};

test('영어 대화: 접수 표시가 영어로, 알림 실패 때는 "received"', async () => {
  const ok = await run({ messages: EN_TURN.messages, script: EN_TURN.script() });
  assert.equal(lastLine(ok.reply), '✅ Your request has been sent to our staff.');
  assert.equal(ok.calls.sms.length, 1);
  const stored = await run({ messages: EN_TURN.messages, script: EN_TURN.script(), solapi: 'fail' });
  assert.equal(lastLine(stored.reply), '✅ Your request has been received. Our staff will check and contact you.');
});

test('영어 대화: 알림·시트·상담 기록 모두 실패하면 영어로 실패 안내, 다음 턴에 다시 접수 가능', async () => {
  const r = await run({ messages: EN_TURN.messages, script: EN_TURN.script(), solapi: 'fail', sheet: 'fail', chatlog: 'fail' });
  assert.ok(!r.reply.includes('✅'));
  assert.match(r.reply, /could not be delivered/);
  const again = await run({
    messages: [...EN_TURN.messages, { role: 'assistant', content: r.reply }, { role: 'user', content: 'Please send it again' }],
    script: EN_TURN.script(),
  });
  assert.equal(again.calls.sms.length, 1);
  assert.match(again.calls.sms[0], /^\[푸드트럭하우스 AI 상담 신청\]/);
});

test('영어 대화: 남의 번호(venue)로 말한 것은 대신 접수하지 않음', async () => {
  const r = await run({
    messages: [{ role: 'user', content: 'I need 200 cups of the basic coffee set in Gangnam. The venue number is 02-123-4567' }],
    script: [tool('calculate_quote', BASIC200), text('Got it: basic set, 200 cups, Gangnam.')],
  });
  assert.equal(r.calls.sms.length, 0);
  assert.ok(!r.reply.includes('✅'));
});

test('모두 실패한 다음 턴: 접수 표시가 없으므로 다시 접수됨(새 접수로)', async () => {
  const r = await run({
    messages: [...LEAD_TURN.messages, { role: 'assistant', content: '죄송해요, 지금 상담 신청이 담당자에게 전달되지 않았어요. 잠시 후 다시 보내 주시거나 대표번호 1877-6901로 연락 주세요.' }, { role: 'user', content: '다시 접수해 주세요' }],
    script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔' }), text('접수했어요.')],
  });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 AI 상담 신청\]/);
  assert.equal(lastLine(r.reply), MARK);
});

// 테스터 G10-107-PWR: 전기 "확인 중"이라고 한 손님 — 조건 대기에 멈추지 않고 카드, 번호를 주면 다시 계산해 금액, 접수 확인 문장 중복 없음
test('G10-107-PWR: 전기 확인 중이면 전기를 다시 붙잡지 않고 카드, 번호 뒤에는 다시 계산 안내', async () => {
  const first = [U('베이직 커피세트 200잔, 서울 강남구 역삼동, 12월 12일 14시 시작이요. 전기 가능 여부는 확인 중이에요.')];
  const CALC = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '서울', eventDate: '2026-12-12', startTime: '14:00' };
  const a = await run({ messages: first, script: [tool('calculate_quote', CALC), text('베이직세트 200잔, 12월 12일 14시로 정리했어요.')] });
  assert.equal(a.body.state.quote, 'ok');
  assert.equal(a.body.card, 'ask');
  assert.equal(a.meta.tools[0].waitConditions, undefined);
  // 카드 전에 번호를 준 경우(앞 상태 wait)도 다시 계산하라는 안내가 모델에 감
  const msgs = [...first, A('전기 연결 여부가 정해지면 알려 주세요.'), U('연락처 010-5555-0199')];
  const b = await run({ messages: msgs, state: { type: 'catering', quote: 'wait', asked: ['전기(220V) 연결 가능 여부'] },
    script: [tool('calculate_quote', CALC), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직세트 200잔' }), text('**합계 800,000원** (확정 전 예상 금액)\n\n상담 신청이 접수되었습니다.')] });
  assert.ok(JSON.stringify(b.calls.bodies[0]).includes('손님이 견적서 받을 곳(연락처)을 남겼어요'));
  assert.doesNotMatch(b.reply, /상담 신청이 접수되었습니다/);
  assert.equal(lastLine(b.reply), MARK);
  assert.match(b.calls.sms[0], /전기: 확인 필요/);
});

// 이슈 #113: 접수 뒤 변경에서 계산이 없어도 전기·현수막을 이어 쓰고, 바뀐 내용은 이번 말 기준·직전 시각 기준, 견적 줄에 엉뚱한 금액 설명을 붙이지 않음
test('#113: 변경 요청 데이터 — 조건 유지, 바뀐 내용 정리, 견적 줄 금액 설명', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));
  const START = U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199');
  const CALC = { items: [{ name: '간편세트(커피음료 4종)', servings: 400 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true };
  // ① 최초 접수 → 상태에 조건(전기 있음·시작 12:00)
  const a = await run({ messages: [START], script: [tool('calculate_quote', CALC), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '간편세트 400잔' }), text('**합계 1,420,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(a.body.state.cond, { power: 'yes', start: '12:00', range: '12:00~15:00', date: '2026-12-24', items: [{ name: '간편세트(커피음료 4종)', unitPrice: 3300, servings: 400, amount: 1320000, unit: '잔' }], costs: { 출장비: 100000 }, sub: 1420000, region: '용인', rg: '서울·경기남부', trucks: 1 });   // 직전 유효 견적 명세(5차 검수 #113)
  // ② 좌우 현수막 제거(계산 있음) → 현수막 '상단·중앙만'이 상태에 남음
  const hist = [START, A(a.reply), U('좌우 현수막은 빼 주세요')];
  const b = await run({ messages: hist, state: a.body.state, script: [tool('calculate_quote', Object.assign({}, CALC, { sideBanners: [] })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '현수막: 좌우 → 없음' }), text('**합계 1,420,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(b.body.state.cond, { ...a.body.state.cond, sides: [] });
  // ③ 시간만 변경(계산 없음): 모델이 바뀐 내용에 앞서 처리한 현수막 제거를 섞고, 이전 시각을 14시로 잘못 씀
  const hist2 = [...hist, A(b.reply), U('배식 시작 시간을 오후 3시로 변경해 주세요')];
  const c = await run({ messages: hist2, state: b.body.state, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '현수막: 좌우 제거 / 배식 시작: 14시 → 15시' }), text('변경 요청을 담당자에게 전달했어요.')] });
  const sms = c.calls.sms[0];
  assert.match(sms, /바뀐 내용: 배식 시간: 12:00~15:00 → 15:00~18:00\n/);
  assert.doesNotMatch(sms, /바뀐 내용:[^\n]*현수막/);
  assert.match(sms, /전기: 있음/);
  assert.match(sms, /현수막: 상단·중앙 서비스 · 좌·우 기본 디자인/);
  assert.doesNotMatch(sms, /견적서 빈 칸:[^\n]*(전기|출력물)/);
  assert.equal(c.body.state.cond.start, '15:00');
  // ④ 300잔으로 줄임(계산 있음): 모델 견적 설명의 "1,000,000원 아님"은 견적 줄에 붙지 않음
  const hist3 = [...hist2, A(c.reply), U('커피를 300잔으로 줄여주세요')];
  const d = await run({ messages: hist3, state: c.body.state, script: [tool('calculate_quote', Object.assign({}, CALC, { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], startTime: '15:00', sideBanners: [] })),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '커피: 400잔 → 300잔, 좌·우 현수막 제외', quote: '1,090,000원 (1,000,000원 아님)' }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  const sms2 = d.calls.sms[0];
  assert.match(sms2, /견적: 1,090,000원 \(부가세 별도\) · 부가세 포함 1,199,000원\n/);
  assert.doesNotMatch(sms2, /1,000,000원 아님/);
  assert.match(sms2, /바뀐 내용: 간편세트\(커피음료 4종\): 400잔 → 300잔\n/);
  // 상태로 받은 조건은 정해진 값만(엉뚱한 값은 버림)
  const inquiry = require('../src/inquiry/inquiry.js');
  assert.deepEqual(inquiry.cleanState({ cond: { power: 'maybe', sides: ['좌', '<b>'], start: '25:99' } }), {});
});

test('#113: 접수 뒤 "전기 아직 모르겠어요" — 모델이 전달하지 않아도 서버가 전기 변경을 알리고, 손님 답은 가능으로 확정하지 않음', async () => {
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('전기 사용 가능 여부는 아직 모르겠어요')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', sides: [] } }, script: [text('전기는 모르셔도 괜찮아요. 가능한 것으로 보고 계산해 둔 상태라 그대로 두면 돼요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /바뀐 내용: 전기: 있음 → 미정\(손님 확인 중\)/);
  assert.match(r.calls.sms[0], /전기: 확인 필요\(손님 미정\)/);
  assert.match(r.calls.sms[0], /현수막: 상단·중앙 서비스 · 좌·우 기본 디자인/);
  assert.doesNotMatch(r.reply, /가능한 것으로 보고/);
  assert.equal(lastLine(r.reply), MARK_CHANGE);
  assert.equal(r.body.state.cond.power, 'unknown');
  // 같은 말을 다시 하면(전기 상태 그대로) 다시 알리지 않음
  const again = await run({ messages: [...msgs, A(r.reply), U('전기는 아직 몰라요')], state: r.body.state, script: [text('네, 확인되면 알려 주세요.')] });
  assert.equal(again.calls.sms.length, 0);
});

test('#113: 시작 시각을 바꾼 뒤 수량만 바꾸면 모델이 예전 시각을 넣어도 직전 시작 시각으로 계산', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('배식 시작 시간을 오후 3시로 변경해 주세요'), A('변경 요청을 전달했어요.\n\n' + MARK_CHANGE), U('커피를 300잔으로 줄여주세요')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '15:00', sides: [] } },
    script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true, sideBanners: [] }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '커피: 400잔 → 300잔', serveTime: '12:00~15:00' }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.input.startTime, '15:00');
  assert.equal(r.meta.startKeepGuard, true);
  assert.match(r.calls.sms[0], /날짜·시간: (2026-12-24 )?15:00~18:00/);
  // 손님이 이번 말에서 시간을 말하면 그 시각 그대로
  const r2 = await run({ messages: [...msgs.slice(0, 4), U('배식 시작을 오후 5시로 다시 바꿔 주세요')], state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '15:00' } },
    script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 400 }], region: '용인', eventDate: '2026-12-24', startTime: '17:00', powerAvailable: true }), text('**합계 1,420,000원** (확정 전 예상 금액)')] });
  assert.equal(r2.meta.tools.find((t) => t.name === 'calculate_quote').input.startTime, '17:00');
});

// 테스터 G12-113 6차: 다시 계산한 턴에 모델이 sideBanners를 빠뜨려도 직전 현수막(상단·중앙만) 유지
test('G12-113: 재계산 턴에도 현수막 조건 유지', async () => {
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('커피를 300잔으로 줄여주세요')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', sides: [] } },
    script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '커피: 400잔 → 300잔' }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.deepEqual(r.meta.tools.find((t) => t.name === 'calculate_quote').input.sideBanners, []);
  assert.match(r.calls.sms[0], /현수막: 상단·중앙 서비스 · 좌·우 기본 디자인/);
  assert.doesNotMatch(r.calls.sms[0], /견적서 빈 칸:[^\n]*출력물/);
});

// 테스터 G12-CHG: 시간 변경 접수 뒤 발전기 비교(850,000원)를 보고 "원래대로 할게요" — 시간은 그대로, 비교 금액을 이전 견적으로 쓰지 않음
test('G12-CHG: "원래대로"는 비교만 되돌림 — 시간 유지, 바뀐 내용에서 시간 빼기, 이전 견적은 접수된 금액', async () => {
  const msgs = [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK),
    U('17시로 바꿔 주세요'), A('배식 17:00~20:00으로 변경 요청을 전달했어요.\n\n' + MARK_CHANGE),
    U('발전기 넣으면 얼마예요?'), A('발전기를 넣으면 이렇게 돼요.\n**합계 850,000원** (확정 전 예상 금액)'),
    U('원래대로 할게요')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '17:00', sides: [] } },
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-12', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '배식 시작 시각: 17시 → 14시(원래대로), 발전기 추가 취소' }), text('원래 조건으로 정리했어요.\n**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.meta.tools.find((t) => t.name === 'calculate_quote').input.startTime, '17:00');
  assert.ok(JSON.stringify(r.calls.bodies[1]).includes('배식 시작 시각은 손님이 앞서 정한 17:00 그대로예요'));
  const sms = r.calls.sms[0];
  assert.match(sms, /바뀐 내용: 발전기 추가 취소\n/);
  assert.match(sms, /17:00~20:00/);
  assert.doesNotMatch(sms, /850,000원 →/);
});

// ── 12-03 응답 품질(테스터 재현 원문): 조건 확인 답 → "번호 없이 대략 금액만 보기" 답 ──
test('대략 금액 답: "안팎"으로 바꾼 금액은 정해진 표기로, 앞 답과 같은 배식 시간 문장은 빼고, 앞 조건을 다시 늘어놓지 말라고 지시', async () => {
  const first = '말씀하신 조건으로 견적 계산을 마쳤어요.\n\n- 장소: 서울 강남구\n- 배식 시간: 14:00~17:00 (3시간)\n- 메뉴: 베이직세트 200잔\n\n견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
  const r = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 14시부터요' }, { role: 'assistant', content: first }, { role: 'user', content: '번호 없이 대략 금액만 보기' }],
    script: [tool('calculate_quote', BASIC200), text('배식 시간은 14:00~17:00(3시간)로 잡았어요.\n\n대략 금액은 **80만 원 안팎**이에요(확정 전 예상, 부가세 별도).\n\n이 구성으로 진행하실까요?')] });
  assert.match(JSON.stringify(r.calls.bodies[1]), /앞 답에서 확인한 행사 조건\(날짜·장소·배식 시간·전기\)은 다시 늘어놓지/);
  assert.match(r.reply, /금액은 \*\*대략 80만 원\(확정 전\)\*\*이에요\./);
  assert.doesNotMatch(r.reply, /안팎|확정 전 예상|대략 금액은 \*\*대략|부가세 별도/);
  assert.doesNotMatch(r.reply, /배식 시간은 14:00~17:00/);
  assert.match(r.reply, /이 구성으로 진행하실까요\?/);
  // 배식 시간을 바꾸는 말이면 남김
  const keep = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 14시부터요' }, { role: 'assistant', content: first }, { role: 'user', content: '번호 없이 대략 금액만 보기' }],
    script: [tool('calculate_quote', BASIC200), text('대략 80만 원(확정 전)이에요. 배식 시간 14:00~17:00을 바꾸시려면 말씀해 주세요.')] });
  assert.match(keep.reply, /배식 시간 14:00~17:00을 바꾸시려면/);
  // 금액이 같이 든 배식 문장은 남기고, 앞에 다른 숫자가 붙은 금액("180만 원 정도")은 바꾸지 않음(리뷰 #231)
  const amt = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 14시부터요' }, { role: 'assistant', content: first }, { role: 'user', content: '번호 없이 대략 금액만 보기' }],
    script: [tool('calculate_quote', BASIC200), text('배식 시간 14:00~17:00 기준으로 대략 80만 원(확정 전)이에요. 큰 행사는 180만 원 정도 들기도 해요.')] });
  assert.match(amt.reply, /배식 시간 14:00~17:00 기준으로 대략 80만 원\(확정 전\)이에요\./);
  assert.doesNotMatch(amt.reply, /\d대략/);
  // 같은 줄에 금액 문장이 이어져도 앞 답과 같은 배식 시간 문장만 뺌
  const line = await run({ messages: [{ role: 'user', content: '베이직세트 200잔 강남구 14시부터요' }, { role: 'assistant', content: first }, { role: 'user', content: '번호 없이 대략 금액만 보기' }],
    script: [tool('calculate_quote', BASIC200), text('배식 시간은 14:00~17:00로 잡았어요. 대략 80만 원(확정 전)이에요.')] });
  assert.equal(line.reply.split('\n')[0], '대략 80만 원(확정 전)이에요.');   // 계산기에 없는 "180만 원" 문장은 기존 보정이 빼고, 숫자가 "1대략 80만"으로 깨지지 않음
});

// ───────── #254 GPT 재검수: 장부는 서버의 실제 접수 결과로, 같은 문장이라도 중간에 다른 답이 끼면 새 요청 ─────────
test('#254 GPT 재검수: 같은 문장을 다시 보내도 중간에 다른 답(비교 견적)이 있었으면 이전 성공으로 건너뛰지 않고 다시 전달', async () => {
  const GO = '이 견적으로 진행해 주세요 부탁드립니다';
  const sent = await run({ messages: [...FIRST, U(GO)], state: { type: 'catering' }, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '진행 요청' }), text('전달했어요.')] });
  assert.equal(sent.calls.sms.length, 1);
  assert.equal(sent.body.state.dlv.lead, 'sent');
  assert.ok(sent.body.state.dlv.last);
  // 바로 같은 말을 다시 보내면 같은 요청(재전송 안 함)
  const again = await run({ messages: [...FIRST, U(GO), A(sent.reply), U(GO)], state: sent.body.state, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '진행 요청' }), text('이미 전달됐어요.')] });
  assert.equal(again.calls.sms.length, 0);
  // 중간에 비교 견적만 보여 준 답이 끼면 지문을 버림 → 같은 문장도 새 요청으로 다시 전달
  const compare = await run({ messages: [...FIRST, U(GO), A(sent.reply), U('클래식세트로 하면 얼마예요?')], state: sent.body.state, script: [text('클래식세트 200잔이면 대략 90만 원이에요.')] });
  assert.equal(compare.calls.sms.length, 0);
  assert.equal(compare.body.state.dlv.last, undefined);
  // 비교를 계산 없이 답한 뒤 "이 견적"은 어느 견적인지 애매 → 이전 견적으로 보내지 않고 확인 질문(v10 실제 수신 TC-04b)
  const go2 = await run({ messages: [...FIRST, U(GO), A(sent.reply), U('클래식세트로 하면 얼마예요?'), A(compare.reply), U(GO)], state: compare.body.state, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '클래식세트로 진행 요청' }), text('전달했어요.')] });
  assert.equal(go2.calls.sms.length, 0, '확인 전에는 이전 견적으로 진행 전달 안 함');
  assert.match(go2.reply, /메뉴와 수량을 한 번 더/);
  // 손님이 메뉴·수량을 다시 말하면 같은 진행 요청도 이전 성공으로 건너뛰지 않고 다시 전달
  const go3 = await run({ messages: [...FIRST, U(GO), A(sent.reply), U('클래식세트로 하면 얼마예요?'), A(compare.reply), U(GO), A(go2.reply), U('베이직세트 200잔으로 진행해 주세요 부탁드립니다')], state: go2.body.state, script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '진행 요청' }), text('전달했어요.')] });
  assert.equal(go3.calls.sms.length, 1, '확인 뒤 다시 전달');
});

test('#254 GPT 재검수: 최소 주문 마무리 경로(답에 접수 표시 없음)도 실제 알림 결과로 장부 갱신 — 실패면 다음 요청에서 다시 보냄', async () => {
  const asked = '최소 주문은 음식값 600,000원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 150,000원이라 450,000원이 모자라요. ① 모자란 금액을 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?';
  const msgs = [U('실속세트 50잔 강남구 견적 주세요. 010-5555-0199'), A('견적이에요.\n\n' + MARK), U('실속세트 50잔으로 할게요'), A(asked), U('그럼 안 할게요')];
  const ok = await run({ messages: msgs, script: [] });
  assert.equal(ok.meta.minDeclineClose, true);
  assert.equal(ok.calls.sms.length, 1);
  assert.doesNotMatch(lastLine(ok.reply), /전달됐어요|접수 완료/);   // 손님 안내 문구는 그대로(표시 줄 없음)
  assert.ok(!ok.body.state || ok.body.state.dlv.lead === 'sent', '알림 성공이면 장부는 그대로 sent(바뀐 게 없으면 상태를 다시 보내지 않음)');
  const fail = await run({ messages: msgs, solapi: 'fail', script: [] });
  assert.equal(fail.calls.sms.length, 1);
  assert.equal(fail.body.state.dlv.lead, 'stored', '알림 실패는 표시 줄이 없어도 장부에 기록만 남은 접수로');
  // 다음 요청: 기록만 남은 접수 → 다시 보냄(유실 방지)
  const next = await run({ messages: [...msgs, A(fail.reply), U('연락처는 010-5555-0199예요')], state: fail.body.state, script: [text('확인했어요.')] });
  assert.equal(next.calls.sms.length, 1);
});

// ───────── #263 직원 알림톡: Slack 없이 담당자 알림·전달 상태·개인정보 제외·중복 방지 ─────────
test('#263 직원 문자 켜짐(12-09 문자 전용): Slack 대신 문자 1건, 고객 연락처 없음, 같은 요청 반복 0건, 잔액 부족은 접수 보존·전달 실패, 응답 불명은 재발송 0, 예전 문자 설정이 켜져도 손님 정보 문자 없음', async () => {
  const keep = { ...process.env };
  Object.assign(process.env, { STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test' }); delete process.env.STAFF_NOTIFY;
  try {
    const sent = await run({ messages: [U('12월 20일 14시부터 베이직세트 200잔 강남구 역삼로 123 견적 주세요. 010-5555-0199')], slackLead: 'ok', sessionId: 'aaaaaaaa-1111-2222-3333-444444444444',
      script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '홍길동', phone: '010-5555-0199', email: 'a@b.co', address: '강남구 역삼로 123', region: '강남구', eventDate: '2026-12-20', menu: '베이직세트 200잔' }), text('전달했어요.')] });
    assert.equal(sent.calls.slackLead.length, 0, 'Slack을 부르지 않음');
    assert.equal(sent.calls.sms.length, 1, '문자 1건');
    const m = sent.calls.sms[0];
    const dl = sent.leads[0] && sent.leads[0].delivery;
    assert.equal(dl && dl.noticeState, 'accepted', '문자 상태는 상담 기록과 따로 남김(보드·홈페이지 계약)');
    assert.match(dl && dl.noticeKey, /^[0-9a-f]{40}$/, 'staff_notices.event_key와 같은 키');
    assert.equal(typeof m, 'string', '알림톡 아님(문자 본문) — 수신 번호·SMS/LMS 구분은 staff-notice.test.js');
    assert.equal(m, '[푸드트럭 AI 상담]\n\n신규 상담이 접수되었습니다.\n\n날짜: 12/20\n시간: 확인 필요\n지역: 강남\n메뉴: 베이직세트(커피음료 7종)\n수량: 200잔\n\n보드 상담 바로가기\nhttps://board.test/index.html?chat=aaaaaaaa-1111-2222-3333-444444444444', '지역 목록 지명·서버 메뉴·바로가기만');
    assert.doesNotMatch(sent.reply, /전달됐어요/, '문자 접수는 수신 확인이 아니라 "접수 완료" 표시');
    const all = JSON.stringify(m);
    for (const pii of ['5555', '0199', '홍길동', 'a@b.co', '역삼로']) assert.ok(!all.includes(pii), '알림에 개인정보 없음: ' + pii);
    assert.equal(sent.body.state.dlv.lead, 'sent', '문자 접수 = 다시 보내지 않음(장부)');
    // 바로 같은 요청을 다시 보내면 중복 발송 없음(기존 전달 장부)
    const again = await run({ messages: [U('12월 20일 14시부터 베이직세트 200잔 강남구 역삼로 123 견적 주세요. 010-5555-0199'), A(sent.reply), U('12월 20일 14시부터 베이직세트 200잔 강남구 역삼로 123 견적 주세요. 010-5555-0199')], state: sent.body.state, sessionId: 'aaaaaaaa-1111-2222-3333-444444444444',
      script: [tool('submit_lead', { contactName: '홍길동', phone: '010-5555-0199', isUpdate: true }), text('이미 전달됐어요.')] });
    assert.equal(again.calls.sms.length, 0, '같은 요청 반복은 재발송 안 함');
    // 잔액 부족: 알림 실패여도 상담 기록은 저장, 손님에게 "전달됨"이라 하지 않음
    const poor = await run({ messages: [U('12월 21일 베이직세트 200잔 강남구 견적이요. 010-5555-0199')], solapi: 'fail', sessionId: 'bbbbbbbb-1111-2222-3333-444444444444',
      script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', region: '강남구' }), text('접수됐어요.')] });
    assert.equal(poor.calls.sms.length, 1);
    assert.ok(poor.calls.chatlog.length >= 1, '상담 기록 보존');
    assert.notEqual(poor.body.state?.dlv?.lead, 'sent', '실패는 전달 성공으로 남기지 않음');
    // 응답 불명(시간 초과): 손님에겐 접수까지만, 같은 요청 반복에도 다시 보내지 않음(실제로 나갔을 수 있음)
    const T = U('12월 22일 베이직세트 200잔 강남구 견적이요. 010-5555-0199');
    const slow = await run({ messages: [T], solapi: 'timeout', sessionId: 'cccccccc-1111-2222-3333-444444444444',
      script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', region: '강남구' }), text('접수됐어요.')] });
    assert.equal(slow.calls.sms.length, 1);
    assert.equal(slow.leads[0].delivery.alert, 'unknown', '보드 기록에 접수 불명으로 남김');
    assert.match(lastLine(slow.reply), /접수/, '손님 답 표시는 접수');
    const slow2 = await run({ messages: [T, A(slow.reply), T], state: slow.body.state, solapi: 'ok', sessionId: 'cccccccc-1111-2222-3333-444444444444',
      script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', region: '강남구', isUpdate: true }), text('이미 접수됐어요.')] });
    assert.equal(slow2.calls.sms.length, 0, '응답 불명 뒤 반복 요청에 재발송 없음');
    // 예전 문자 설정(LEAD_SMS_ENABLED)이 켜져 있어도 직원 알림 모드에선 손님 정보 문자를 보내지 않음
    process.env.LEAD_SMS_ENABLED = 'true';
    const legacy = await run({ messages: [U('12월 23일 베이직세트 200잔 강남구 견적이요. 010-5555-0199')], solapi: 'fail', sessionId: 'dddddddd-1111-2222-3333-444444444444',
      script: [tool('calculate_quote', BASIC200), tool('submit_lead', { contactName: '홍길동', phone: '010-5555-0199', region: '강남구' }), text('접수됐어요.')] });
    assert.equal(legacy.calls.sms.length, 1, '직원 알림 1건만(예전 문자 경로 없음)');
    assert.ok(!JSON.stringify(legacy.calls.sms).includes('5555') && !JSON.stringify(legacy.calls.sms).includes('홍길동'));
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});
