// test/strengthening-guidance.test.js — 챗봇 강화(1202) 작업 B: 커피차 문의 메뉴판 순서, 현수막 안내(무료 제공/추가 제작/견적서 발행 정보), 여러 지역 행사 직영 차량 안내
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
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const IMG = { set: '![커피·음료 세트 메뉴판](/images/menus/menu-coffee-set-chat.jpg)', classic: '![커피·음료 15종 메뉴판](/images/menus/menu-coffee-classic-chat.jpg)', snack: '![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)' };
const order = (reply) => [...reply.matchAll(/menu-([a-z-]+)-chat\.jpg/g)].map((m) => m[1]);

// ── 커피차 문의에 디저트 메뉴판만 나오던 일(엑셀 2번) ──
test('강화 B: 커피차 문의에 간식 메뉴판만 붙은 답 — 커피 세트 메뉴판을 먼저 붙임', async () => {
  const r = await run({ messages: [U('다음 주 회사 행사에 커피차 부르고 싶어요')], state: { type: 'catering' },
    script: [text(`커피차 가능해요! 인원과 날짜를 알려 주세요.\n\n${IMG.snack}`)] });
  assert.deepEqual(order(r.reply), ['coffee-set', 'snack']);
  assert.ok(r.reply.indexOf('인원과 날짜') < r.reply.indexOf('menu-coffee-set'));
});
test('강화 B: 메뉴판 사진은 커피 세트 → 클래식 → 간식 순서, 사이 문장은 사진 위로(#175 유지)', async () => {
  const r = await run({ messages: [U('커피차 메뉴 보여 주세요')], state: { type: 'catering' },
    script: [text(`메뉴판이에요.\n\n${IMG.snack}\n\n간식도 함께 고르실 수 있어요.\n\n${IMG.classic}\n${IMG.set}`)] });
  assert.deepEqual(order(r.reply), ['coffee-set', 'coffee-classic', 'snack']);
  assert.ok(r.reply.indexOf('간식도 함께') < r.reply.indexOf('menu-coffee-set'));
});
test('강화 B: 커피 이야기가 없는 간식 문의에는 커피 메뉴판을 붙이지 않음', async () => {
  const r = await run({ messages: [U('츄러스랑 핫도그 메뉴판 보여 주세요')], state: { type: 'catering' }, script: [text(`간식 메뉴판이에요.\n\n${IMG.snack}`)] });
  assert.deepEqual(order(r.reply), ['snack']);
});

// ── 현수막 안내: 무료 제공 / 추가 제작 / 견적서 발행 정보(엑셀 2-1·2-2) ──
const EX_ORDER = ['banner-ex-t09-sides', 'banner-ex-t09-custom', 'banner-ex-t12-sides', 'banner-ex-t12-custom'];
const exOrder = (reply) => [...reply.matchAll(/(banner-ex-t\d+-[a-z]+)-chat\.jpg/g)].map((m) => m[1]);
test('강화 B: 견적 전 현수막 문의 — 세 칸으로 나눈 안내, 기존 예시 사진 순서 유지, 첫머리 중복 문장 없음', async () => {
  const r = await run({ messages: [U('현수막은 어떻게 나와요?')], state: { type: 'catering' }, script: [text('현수막 안내드릴게요.')] });
  assert.match(r.reply, /🎨 현수막 디자인 안내/);
  assert.match(r.reply, /🎁 기본 제공 \(무료\)\n· 상단·중앙 현수막/);
  assert.match(r.reply, /따로 요청이 없으면 기본 디자인으로 나가요/);
  assert.match(r.reply, /➕ 추가 제작 \(선택\)\n· 좌·우 옆면 맞춤 현수막 \/ X배너 — 1장당 [\d,]+원/);
  assert.match(r.reply, /📝 견적서 발행 정보/);
  assert.doesNotMatch(r.reply, /상단·중앙 현수막은 기본으로 들어가요\(서비스\)/);
  assert.deepEqual(exOrder(r.reply), EX_ORDER);
  assert.ok(r.reply.indexOf('🎨') < r.reply.indexOf('banner-ex-t09'));
  assert.equal(r.meta.bannerGuide, 'no_quote');
});
const Q760 = '- 간편세트(커피음료 4종) 3,300원 × 200잔 — 660,000원\n- 출장비(강남구) — 100,000원\n**합계 760,000원** (확정 전 예상 금액)';
test('강화 B: 100만 원 미만 견적 뒤 현수막 문의 — 좌·우 맞춤은 추가 제작(유료)으로 안내', async () => {
  const r = await run({ messages: [U('강남구 간편세트 200잔이요'), A(Q760), U('현수막 예시 보여 주세요')], state: { type: 'catering' }, script: [text('예시예요.')] });
  assert.match(r.reply, /· 좌·우 옆면 맞춤 현수막 \/ X배너 — 1장당/);
  assert.doesNotMatch(r.reply, /혜택/);
  assert.equal(r.meta.bannerGuide, 'paid');
});
test('강화 B: 무료 기준(계산기 RULES.SIDE_FREE)이 있을 때 100만 원 경계 — 좌·우 비용을 뺀 금액으로 판단', () => {
  const { RULES } = require('../src/quote/quote-calc.js');
  const { sideFreeFrom, bannerGuide } = require('../src/chat/banner-examples.js');
  const had = Object.prototype.hasOwnProperty.call(RULES, 'SIDE_FREE'), keep = RULES.SIDE_FREE;
  RULES.SIDE_FREE = 1000000;
  try {
    assert.equal(sideFreeFrom([{ status: 'ok', subtotal: 1000000, costs: { 좌우현수막: 0 } }], []), true);
    assert.equal(sideFreeFrom([{ status: 'ok', subtotal: 1030000, costs: { 좌우현수막: 40000 } }], []), false);   // 좌·우 비용 빼면 99만
    assert.equal(sideFreeFrom([{ status: 'ok', subtotal: 1200000, bannerFree: false }], []), false);             // 계산기 결과가 있으면 그대로
    assert.equal(sideFreeFrom([], [A('**합계 1,040,000원** (확정 전 예상 금액)\n- 좌·우 현수막 2장 — 40,000원')]), true);
    assert.equal(sideFreeFrom([], [A(Q760)]), false);
    assert.equal(sideFreeFrom([], []), null);
    const free = bannerGuide({ print: 20000, free: true });
    assert.match(free, /🎁 기본 제공 \(무료\) — 견적 100만 원 이상 혜택\n· 상단·중앙 \+ 좌·우 옆면 현수막/);
    assert.match(free, /➕ 추가 제작 \(선택\)\n· X배너 — 1장당 20,000원/);
    assert.match(bannerGuide({ print: 20000, free: null }), /100만 원 이상이면 좌·우 맞춤 현수막은 무료/);
  } finally { if (had) RULES.SIDE_FREE = keep; else delete RULES.SIDE_FREE; }
});
test('강화 B: 연락처를 묻는 답에는 견적서 발행 정보 칸을 빼서 두 번 묻지 않음', async () => {
  const r = await run({ messages: [U('현수막 예시 있나요?')], state: { type: 'catering' }, script: [text('네, 예시 보여 드릴게요. 받으실 분 성함도 함께 알려 주세요.')] });
  assert.match(r.reply, /성함도 함께/);
  assert.match(r.reply, /🎨 현수막 디자인 안내/);
  assert.doesNotMatch(r.reply, /📝 견적서 발행 정보/);
});

// ── 여러 지역 행사: 직영 차량 13대 운영 구조 안내, 특정 날짜 배정 약속 안 함(엑셀 3번) ──
test('강화 B: 여러 지역 같은 날 행사 — "가능 여부 말씀드리기 어려워요"를 빼고 직영 차량 안내(한 대화에 한 번)', async () => {
  const r = await run({ messages: [U('35곳에서 같은 날 행사를 하려는데 가능할까요?')], state: { type: 'catering' },
    script: [text('지금 가능 여부를 말씀드리기 어려워요. 행사 지역과 인원을 알려 주세요.')] });
  assert.doesNotMatch(r.reply, /말씀드리기 어려워요/);
  assert.match(r.reply, /직영 차량 13대로 운영해서 여러 지역 일정이 같은 날 겹쳐도 대응할 수 있는 구조예요/);
  assert.match(r.reply, /날짜별 차량 배정은 담당자가 확인해서 안내드려요/);
  assert.doesNotMatch(r.reply, /진행\s?가능합니다|모두 가능해요/);
  assert.match(r.reply, /행사 지역과 인원을 알려 주세요/);
  const again = await run({ messages: [U('35곳에서 같은 날 행사를 하려는데 가능할까요?'), A(r.reply), U('지역별로 인원이 달라요')], state: { type: 'catering' }, script: [text('지역별 인원을 알려 주세요.')] });
  assert.doesNotMatch(again.reply, /직영 차량 13대/);
});
test('강화 B: 한 곳 행사에는 직영 차량 안내를 붙이지 않음', async () => {
  const r = await run({ messages: [U('강남구 1곳에서 행사해요')], state: { type: 'catering' }, script: [text('인원을 알려 주세요.')] });
  assert.doesNotMatch(r.reply, /직영 차량/);
});
