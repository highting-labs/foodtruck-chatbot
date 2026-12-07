// test/site-menus-ask-staff.test.js — 보드 #93(site_menus 보안 조치) 대응: 요청 메뉴는 단가 없이 price_status 'ask_staff'로 옴
// 요청 메뉴는 extras(이름·분류)에 그대로 남고, price_status 없이 단가만 빈 행은 지금처럼 건너뜀. 가짜 메뉴 행만 사용.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1' });
const snap = require('../src/menu/menu-snapshot.json').rows;
const basicName = snap.find((r) => r.type === 'menu' && /^베이직세트/.test(r.name)).name;
const rows = [
  ...snap.filter((r) => r.name !== basicName),
  { category: '식사', name: '시험용 요청메뉴 가', spec: '인', unit_price: null, price_status: 'ask_staff', type: 'menu', note: '', sort_order: 9001 },
  { category: '식사', name: '시험용 단가없음 나', spec: '인', unit_price: null, type: 'menu', note: '', sort_order: 9002 },
  { ...snap.find((r) => r.name === basicName), unit_price: null, price_status: 'ask_staff' },   // 기본 메뉴는 단가 없으면 계속 건너뜀
];
const { getMenuData } = require('../src/menu/menu-source.js');
const realFetch = global.fetch;
test.before(() => {
  global.fetch = async (url) => {
    if (String(url).startsWith('https://sb.test/rest/v1/site_menus')) return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    throw new Error('시험이 모르는 주소로 나감: ' + url);
  };
});
test.after(() => { global.fetch = realFetch; });

test('보드 #93: 단가 없는 요청 메뉴(price_status ask_staff)는 extras에 남고, price_status 없는 단가 없음 행은 건너뜀', async () => {
  const d = await getMenuData();
  assert.ok(d.extras.some((m) => m.name === '시험용 요청메뉴 가' && m.cat === '식사'));
  assert.ok(!d.extras.some((m) => m.name === '시험용 단가없음 나'));
  assert.ok(!d.menus.some((m) => m.name === '시험용 단가없음 나' || m.name === '시험용 요청메뉴 가'));
  assert.ok(!d.menus.some((m) => m.name === basicName));
  assert.ok(!d.extras.some((m) => m.name === basicName));
  assert.ok(d.menus.every((m) => typeof m.price === 'number'));
});
