// test/menu-correction-1204.test.js — 12-04 실무 정정(이슈 #238 코멘트, 최신 메뉴판 2장·review_r2 기준)
// 1) 클래식세트 25종 중 15종, 꿀고구마라떼 제외 · 고구마라떼 단품은 신규 공개·추천·자동 견적 제외
// 2) 일반붕어빵(2ea) 3,000원(1ea 비례 1,500원), 미니붕어빵(5ea) 3,500원 그대로 — 보드 값(12-15 반영 후 3,000원) 그대로 챗봇·간편 견적에 사용
// 바깥 서비스는 전부 가짜 — 운영 DB에는 아무것도 가지 않음.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1' });

const SNAP = require('../src/menu/menu-snapshot.json').rows;
const row = (category, name, unit_price) => ({ category, name, spec: '인', unit_price, type: 'menu', note: '', sort_order: 999 });
// 운영 보드 모양(12-15 반영): 일반붕어빵(2ea) 3,000원, 고구마라떼 단품·일반붕어빵(1ea) 줄이 있음
const LIVE = [...SNAP, row('겨울간식', '일반붕어빵 (2ea)', 3000), row('겨울간식', '일반붕어빵 (1ea)', 1500), row('커피음료', '고구마라떼', 4000)];

const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
function load(rows) {
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  global.fetch = async (url) => { if (String(url).startsWith('https://sb.test/rest/v1/site_menus')) return json(rows); throw new Error('시험이 모르는 주소: ' + url); };
  return { ms: require('../src/menu/menu-source.js'), qe: require('../src/quote/quote-engine.js'), menuApi: require('../api/menu.js'), kn: require('../src/knowledge/knowledge.js') };
}
const realFetch = global.fetch;
test.after(() => { global.fetch = realFetch; });
const Q = (items) => ({ items, region: '강남구', eventDate: '2026-12-20', startTime: '12:00', powerAvailable: true });

test('클래식 음료는 25종(꿀고구마라떼 없음), 상담 지식도 25종 중 15종', () => {
  const { kn } = load(LIVE);
  assert.equal(kn.CLASSIC_DRINKS.length, 25);
  assert.ok(!kn.CLASSIC_DRINKS.some((d) => /고구마/.test(d)));
  assert.match(kn.knowledgeText(), /고를 수 있는 음료 25종\(클래식은 이 중 15종 선택/);
  assert.doesNotMatch(kn.knowledgeText(), /26종|꿀고구마라떼/);
});

test('고구마라떼 단품: 메뉴판 글(챗봇 소개)에 없음, 손님이 물으면 금액 없이 담당자 확인(자동 견적 안 함), 음식 사진 없음', async () => {
  const { ms, qe } = load(LIVE);
  const d = await ms.getMenuData();
  assert.doesNotMatch(ms.menuPromptText(d), /고구마라떼/);
  const q = await qe.calculateQuote(Q([{ name: '고구마라떼', servings: 100 }]));
  assert.equal(q.status, 'extra_menu');
  assert.equal(q.subtotal, undefined);
  const { FOOD_PHOTOS } = require('../src/menu/food-photos.js');
  assert.ok(!FOOD_PHOTOS.some(([, name]) => /고구마/.test(name)));
});

test('일반붕어빵(2ea) 3,000원 — 보드 값 그대로(덮어쓰기 없음) 챗봇 견적·간편 견적 모두 3,000원, 1개씩이면 1,500원, 미니붕어빵 3,500원 그대로', async () => {
  const { ms, qe, menuApi } = load(LIVE);
  const q = await qe.calculateQuote(Q([{ name: '일반붕어빵', servings: 400 }]));
  assert.equal(q.status, 'ok');
  assert.equal(q.items[0].unitPrice, 3000);
  assert.equal(q.items[0].amount, 1200000);
  const { pricePortion } = require('../src/quote/portion-price.js');
  const base = ms.findMenu(await ms.getMenuData(), '일반붕어빵 (2ea)');
  assert.deepEqual(pricePortion(base, 1), { status: 'ok', name: '일반붕어빵 (1ea)', price: 1500, base: 2, pieces: 1 });
  assert.equal((await qe.calculateQuote(Q([{ name: '미니붕어빵', servings: 400 }]))).items[0].unitPrice, 3500);
  const res = { body: null, setHeader() {}, status() { return this; }, json(o) { this.body = o; return this; } };
  await menuApi({ method: 'GET' }, res);
  assert.equal(res.body.menus.find((m) => m.n === '일반붕어빵 (2ea)').p, 3000);
});

test('챗봇이 보여 주는 메뉴판 사진: 커피 15종·겨울간식 이미지를 최신본으로(파일 있음, 채팅용 720px)', () => {
  for (const f of ['menu-coffee-classic-chat.jpg', 'menu-coffee-classic-zoom.jpg', 'menu-winter-chat.jpg', 'menu-winter-zoom.jpg'])
    assert.ok(fs.statSync(path.join(__dirname, '..', 'images', 'menus', f)).size > 30000, f);
});

test('R2·최신 메뉴판 철자 "카라멜마끼야또": 클래식 목록·사진 이름과 같고, 손님이 예전 철자로 써도 우유 음료로 봄', () => {
  const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');
  const { milkWish } = require('../src/chat/request-parsers.js');
  const { FOOD_PHOTOS } = require('../src/menu/food-photos.js');
  assert.ok(CLASSIC_DRINKS.includes('카라멜마끼야또') && !CLASSIC_DRINKS.includes('카라멜마끼아또'));
  assert.ok(FOOD_PHOTOS.some((p) => /^카라멜마끼야또/.test(p[1])));
  for (const s of ['카라멜마끼야또로 바꿔 주세요', '카라멜마끼아또로 바꿔 주세요']) assert.equal(milkWish([s]).length, 1, s);
});

test('12-15 미니붕어빵 개수별 보드 줄(2ea·3ea·4ea)은 메뉴판 글의 "담당자 확인" 목록에 안 올림 — 메뉴판 글에 "담당자 확인"으로 안 올라가고 2ea는 비례 단가 1,400원', async () => {
  const rows = [...LIVE, row('겨울간식', '미니붕어빵(2ea)', 1500), row('겨울간식', '미니붕어빵(3ea)', 2100), row('겨울간식', '미니붕어빵(4ea)', null), row('겨울간식', '군고구마(1ea)', 2500)];
  const { ms, qe } = load(rows);
  const d = await ms.getMenuData();
  assert.ok(!d.menus.some((m) => /미니붕어빵\((?:2|3|4)ea\)/.test(m.name)));   // 보드 개수별 줄은 메뉴판 단가로 쓰지 않음(비례 유지)
  assert.ok(!/미니붕어빵\(2ea\)/.test(ms.menuPromptText(d)));
  assert.ok(d.extras.some((x) => x.name === '군고구마(1ea)'));   // 기본 메뉴가 아닌 개수별 줄은 그대로 추가 요청 메뉴
  const q = await qe.calculateQuote({ ...Q([{ name: '미니붕어빵', servings: 500 }]), userTexts: ['미니붕어빵 2ea로 500인분'] });
  assert.equal(q.status, 'ok');
  assert.equal(q.items[0].unitPrice, 1400);
});

test('12-15 보드를 못 읽어 사본을 쓸 때: 일반붕어빵(2ea) 3,000원이 있고, 사본에 없는 메뉴는 금액 없이 "없는 메뉴"·담당자 확인', async () => {
  const { ms, qe } = load(SNAP);
  assert.equal(ms.findMenu(await ms.getMenuData(), '일반붕어빵').price, 3000);
  assert.equal((await qe.calculateQuote(Q([{ name: '일반붕어빵', servings: 400 }]))).items[0].unitPrice, 3000);
  for (const n of ['군고구마', '과자선물세트']) {
    const q = await qe.calculateQuote(Q([{ name: n, servings: 400 }]));
    assert.notEqual(q.status, 'ok', n);
    assert.equal(q.subtotal, undefined, n);
  }
});
