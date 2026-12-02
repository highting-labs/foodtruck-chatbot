// test/menu-off.test.js — 보드 견적 메뉴판에서 커피 세트 하나가 꺼져 있을 때(12-01 운영: 실속세트 사용 안 함)의 동작
// 메뉴 데이터 흐름: 보드 DB quote_menus(사용 중인 것만) → 보기 site_menus → src/menu/menu-source.js getMenuData → /api/menu·챗봇 메뉴판 글·견적 계산(findMenu)
// 가격은 메뉴판에서만 읽는다. 꺼진 세트는 코드가 가격을 대신 만들어 내지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1' });
const rows = require('../src/menu/menu-snapshot.json').rows.filter((r) => !/^실속세트/.test(r.name));   // 실속세트가 빠진 실시간 메뉴판

const handler = require('../api/chat.js');
const { calculateQuote } = require('../src/quote/quote-engine.js');
const { getMenuData, menuPromptText } = require('../src/menu/menu-source.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const realFetch = global.fetch;
let modelReqs = [], queue = [];
test.before(() => {
  global.fetch = async (url, opt = {}) => {
    const u = String(url);
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(200, rows);
    if (u.startsWith('https://api.anthropic.com/')) { modelReqs.push(JSON.parse(opt.body)); return json(200, queue.shift()); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/')) return json(200, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
});
test.after(() => { global.fetch = realFetch; });

test('메뉴판에서 꺼진 세트: 메뉴 데이터·메뉴판 글에 없고, 견적은 계산되지 않음(가격을 만들어 내지 않음)', async () => {
  const d = await getMenuData();
  assert.equal(d.source, 'live');
  assert.ok(!d.menus.some((m) => /실속/.test(m.name)));
  assert.ok(!/실속세트/.test(menuPromptText(d)));
  const q = await calculateQuote({ items: [{ name: '실속세트(커피음료 2종)', servings: 300 }], region: '강남구' });
  assert.equal(q.status, 'unknown_menu');
  assert.equal(q.subtotal, undefined);
});

test('메뉴판에서 꺼진 세트: 모델에게 "지금 있는 세트"를 알려 주고, 소개 답에는 실속을 지어 넣지 않으며 세트·15종·간식 메뉴판 사진을 붙임', async () => {
  modelReqs = []; queue = [text('커피차 세트는 이렇게 있어요.\n- 간편세트(4종) — 1잔 3,300원\n- 베이직세트(7종) — 1잔 3,500원\n- 클래식세트(15종) — 1잔 4,000원\n어떤 세트가 좋으세요?')];
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  await handler({ method: 'POST', body: { messages: [{ role: 'user', content: '커피차 문의드려요' }], sessionId: 'menu-off-0001', page: 'test' }, headers: {} }, res);
  const sys = JSON.stringify(modelReqs[0].system);
  assert.match(sys, /지금 메뉴판에 있는 커피 세트는 간편세트\(4종\) · 베이직세트\(7종\) · 클래식세트\(15종\)뿐/);
  assert.match(sys, /실속세트는 지금 진행 여부를 담당자가 확인해서 안내드려요/);
  const reply = res.body.reply;
  assert.ok(!/실속/.test(reply));
  assert.match(reply, /menu-coffee-set-chat\.jpg/);
  assert.match(reply, /menu-coffee-classic-chat\.jpg/);
  assert.match(reply, /menu-snack-chat\.jpg/);
  assert.equal((reply.match(/menu-coffee-classic-chat\.jpg/g) || []).length, 1);
});
