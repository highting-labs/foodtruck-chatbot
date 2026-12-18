// 견적 통합 개편 C3 — GET /api/menus(M0 §2-2·§2-3-1). 가격 비노출, EA 묶음, 세트 음료 개수, 출장 지역, id 보존
const test = require('node:test');
const assert = require('node:assert');
const { menusView, groupOf } = require('../src/consult/menus-view.js');
const { pickCountOf, checkChoices } = require('../src/consult/set-choices.js');
const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');

const data = {
  menus: [
    { id: 12, name: '베이직세트(커피음료 7종)', price: 3500, cat: '커피음료', spec: '인' },
    { id: 14, name: '클래식세트(커피음료 15종+)', price: 4500, cat: '커피음료', spec: '인' },
    { id: 207, name: '미니붕어빵(4ea)', price: 3500, cat: '간식류', spec: '인' },
    { id: 208, name: '미니붕어빵(5ea)', price: 4000, cat: '간식류', spec: '인' },
    { id: null, name: '어묵(2ea+국물)', price: 3000, cat: '간식류', spec: '' },
  ],
  travel: { '서울': 150000, '제주': null },
  travelIds: { '서울': 198, '제주': null },
  fees: { gen: 50000 },
};

test('가격·최소 수량 숫자가 응답에 없음', () => {
  const v = menusView(data);
  const s = JSON.stringify(v);
  for (const n of ['3500', '4000', '4500', '150000', '50000']) assert.ok(!s.includes(n), n + ' 노출');
  assert.ok(!('price' in v.menus[0]) && !('min' in v.menus[0]));
});

test('id 보존, 없으면 null', () => {
  const v = menusView(data);
  assert.strictEqual(v.menus[2].id, 207);
  assert.strictEqual(v.menus[4].id, null);
});

test('EA 묶음은 이름에서 (Nea)만 뺌 — 표시용', () => {
  assert.strictEqual(groupOf('미니붕어빵(4ea)'), '미니붕어빵');
  assert.strictEqual(groupOf('타코야끼(10EA)'), '타코야끼');
  assert.strictEqual(groupOf('어묵(2ea+국물)'), null);
  const v = menusView(data);
  assert.strictEqual(v.menus[2].group, v.menus[3].group);
  assert.notStrictEqual(v.menus[2].id, v.menus[3].id);
});

test('세트 음료 정책(12-17 확정): 베이직만 7종 선택, 실속·간편·클래식은 기본 구성(null), 세트 아님 → 칸 없음', () => {
  assert.strictEqual(pickCountOf({ name: '실속세트(커피음료 2종)' }), null);
  assert.strictEqual(pickCountOf({ name: '간편세트(커피음료 4종)' }), null);
  assert.strictEqual(pickCountOf({ name: '베이직세트(커피음료 7종)' }), 7);
  assert.strictEqual(pickCountOf({ name: '클래식세트(커피음료 15종+)' }), null);
  const v = menusView(data);
  assert.ok(!('pick_count' in v.menus[2]));
  const s = menusView({ menus: [
    { id: 1, name: '실속세트(커피음료 2종)', cat: '커피음료', note: '하절기: 아메리카노·복숭아아이스티' },
    { id: 3, name: '베이직세트(커피음료 7종)', cat: '커피음료', note: '기본 7종' },
  ] }).menus;
  assert.deepStrictEqual([s[0].selection_mode, s[0].pick_count, s[0].choices, s[0].composition], ['fixed', undefined, undefined, '하절기: 아메리카노·복숭아아이스티']);
  assert.deepStrictEqual([s[1].selection_mode, s[1].pick_count, s[1].choices], ['pick', 7, CLASSIC_DRINKS]);
  const o = menusView({ menus: [{ id: 4, name: '클래식세트(커피음료 15종+)', cat: '커피음료' }, { id: 215, name: '떡순 세트(떡볶이, 순대)', cat: '분식' }] }).menus;
  assert.deepStrictEqual([o[0].selection_mode, 'pick_count' in o[0]], ['all', false]);
  assert.ok(!('selection_mode' in o[1]) && !('pick_count' in o[1]), '분식 세트는 커피세트 정책 밖');
  assert.ok(!/"(price|amount)"/.test(JSON.stringify(s)));
});

test('세트 음료 서버 검증: 중복·목록 밖·개수 불일치·기본 구성 세트에 선택', () => {
  const basic = { name: '베이직세트(커피음료 7종)' }, seven = CLASSIC_DRINKS.slice(0, 7);
  assert.strictEqual(checkChoices(basic, seven), null);
  assert.strictEqual(checkChoices(basic, [...seven.slice(0, 6), seven[0]]), 'duplicate');
  assert.strictEqual(checkChoices(basic, [...seven.slice(0, 6), '없는음료']), 'not_allowed');
  assert.strictEqual(checkChoices(basic, seven.slice(0, 6)), 'pick_count');
  assert.strictEqual(checkChoices({ name: '실속세트(커피음료 2종)' }, ['아메리카노']), 'not_allowed');
  assert.strictEqual(checkChoices({ name: '실속세트(커피음료 2종)' }, []), null);
  assert.strictEqual(checkChoices({ name: '아메리카노' }, []), null);
});

test('출장 지역: 출장비 행 이름, id가 있으면 key로', () => {
  const v = menusView(data);
  assert.deepStrictEqual(v.regions, [{ key: '198', label: '서울' }, { key: '제주', label: '제주' }]);
});

test('version: 가격이 바뀌면 바뀌고, 같으면 같음', () => {
  const a = menusView(data).version;
  assert.strictEqual(menusView(JSON.parse(JSON.stringify(data))).version, a);
  const d2 = JSON.parse(JSON.stringify(data)); d2.menus[0].price = 3600;
  assert.notStrictEqual(menusView(d2).version, a);
});

test('API: 스위치 켜짐인데 판(version)·id 없는 사본 메뉴뿐이면 503 menu_unavailable(대체 메뉴를 내보내지 않음, 홈페이지 합의 12-18)', async () => {
  process.env.HOME_QUOTE_V2 = '1';
  const handler = require('../api/menus.js');
  const out = await new Promise((resolve) => {
    const o = { headers: {} };
    handler({ method: 'GET', headers: { origin: 'https://foodtruckhouse.com' }, query: {} }, {
      setHeader: (k, v) => { o.headers[k.toLowerCase()] = v; },
      status(s) { o.status = s; return this; }, json(b) { o.body = b; resolve(o); return this; }, end() { resolve(o); return this; },
    });
  });
  assert.strictEqual(out.status, 503);
  assert.strictEqual(out.body.code ?? out.body.error, 'menu_unavailable');
});

test('API: 판이 있는 보드 메뉴면 200, 가격 없음', async (t) => {
  process.env.HOME_QUOTE_V2 = '1';
  const ms = require('../src/menu/menu-source.js');
  const real = ms.getMenuData;
  const snap = require('../src/menu/menu-snapshot.json');
  const realFetch = global.fetch, key = process.env.CHAT_LOG_KEY;
  t.after(() => { global.fetch = realFetch; if (key === undefined) delete process.env.CHAT_LOG_KEY; else process.env.CHAT_LOG_KEY = key; delete require.cache[require.resolve('../src/menu/menu-source.js')]; delete require.cache[require.resolve('../api/menus.js')]; });
  process.env.CHAT_LOG_KEY = 'test-key';
  global.fetch = async (u) => ({ ok: String(u).includes('/rpc/site_menus_read'), status: 200, json: async () => snap.rows.map((r, i) => ({ ...r, id: 7000 + i, version: 'v-test' })) });
  delete require.cache[require.resolve('../src/menu/menu-source.js')];
  delete require.cache[require.resolve('../api/menus.js')];
  const handler = require('../api/menus.js');
  const out = await new Promise((resolve) => {
    const o = { headers: {} };
    handler({ method: 'GET', headers: { origin: 'https://foodtruckhouse.com' }, query: {} }, {
      setHeader: (k, v) => { o.headers[k.toLowerCase()] = v; },
      status(s) { o.status = s; return this; }, json(b) { o.body = b; resolve(o); return this; }, end() { resolve(o); return this; },
    });
  });
  assert.strictEqual(out.status, 200);
  assert.ok(typeof out.body.version === 'string' && out.body.version);
  assert.ok(out.body.menus.length > 0 && out.body.regions.length > 0);
  assert.ok(out.body.menus.every((m) => !('price' in m) && m.id != null));
});

test('pick_count: 보드 구조화 값(숫자·명시적 null) 우선, 없으면 확정 정책', () => {
  const v = menusView({ menus: [
    { id: 1, name: '실속세트(커피음료 2종)', cat: '커피음료', pick_count: 3 },
    { id: 4, name: '클래식세트(커피음료 15종+)', cat: '커피음료', pick_count: null },
    { id: 2, name: '간편세트(커피음료 4종)', cat: '커피음료' },
    { id: 3, name: '베이직세트(커피음료 7종)', cat: '커피음료', pick_count: 'x' },
  ] });
  assert.deepStrictEqual(v.menus.map((m) => [m.selection_mode, m.pick_count]), [['pick', 3], ['all', undefined], ['fixed', undefined], ['pick', 7]]);
});

test('로더: 최소 주문 금액 맞춤 행 id를 feeIds.minFill로 보존', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => [
    { id: 211, category: '기타비용', name: '최소 주문 금액 맞춤', spec: '식', unit_price: 1, type: 'fee' },
    { id: 198, category: '출장비', name: '서울·경기남부', spec: '대', unit_price: 2 },
    { id: 87, category: '서비스', name: '현수막 서비스', spec: '', unit_price: 0 },
  ] }));
  delete require.cache[require.resolve('../src/menu/menu-source.js')];
  const d = await require('../src/menu/menu-source.js').getMenuData();
  assert.strictEqual(d.feeIds.minFill, 211);
  assert.strictEqual(d.travelIds['서울·경기남부'], 198);
  assert.strictEqual(d.serviceIds['현수막 서비스'], 87);
  delete require.cache[require.resolve('../src/menu/menu-source.js')];
});
