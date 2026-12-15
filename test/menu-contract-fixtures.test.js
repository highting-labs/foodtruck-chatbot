'use strict';
// test/menu-contract-fixtures.test.js — 이슈 #238 1단계 2차: 손으로 쓴 독립 계약 fixture(snapshot 역변환 아님)로 엄격 검증·경계·stale/snapshot 확약 차단을 확인
// 메뉴 이름은 기본 메뉴판(BASIC_MENU) 이름을 쓰되 값은 시험용 가짜. 가짜 fetch만 사용하고 운영 DB·계약 주소에는 나가지 않음.
// 보드 실제 quote_history 보존 시험은 별도 게이트(여기서는 챗봇이 저장값을 다시 계산하지 않는 것만 확인).
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1', MENU_CONTRACT_URL: 'https://contract.test/menu' });
delete process.env.MENU_SOURCE;
const snap = require('../src/menu/menu-snapshot.json').rows;
const clone = (o) => JSON.parse(JSON.stringify(o));

// ── 손으로 쓴 계약(값은 시험용)
const M = (code, name, category, o = {}) => ({ menu_code: code, group_code: 'G-' + code, name, category, scope: 'basic', price: null, price_status: 'fixed', price_unit: '인', serving: { quantity: 1, unit: '인' }, min_servings: 50, season: 'all', composition: null, aliases: [], sort_order: Number(code.replace(/\D/g, '')) || 0, ...o });
const DRINKS = (n) => Array.from({ length: n }, (_, i) => '음료' + (i + 1)).join('·');
const classic = (n) => ({ type: 'seasonal', summer: DRINKS(n), winter: DRINKS(n) });
function handContract() {
  return {
    schema_version: 1, revision: 21, content_hash: 'hand-1', published_at: '2026-12-15T00:00:00Z',
    menus: [
      M('H01', '간편세트(커피음료 4종)', '커피음료', { price: 3300 }),
      M('H02', '클래식세트(커피음료 15종+)', '커피음료', { price: 4000, composition: classic(15) }),
      M('H03', '츄러스(30cm)', '간식류', { price: 3000 }),
      M('H04', '그릴소세지', '간식류', { price: 3500 }),                                        // 제공 수량 1: 지원
      M('H05', '닭꼬치', '간식류', { price: 4000, serving: { quantity: 2, unit: '개' } }),      // 제공 수량 2: 미지원 → 자동 확약 제외
      M('H06', '후라이드닭꼬치', '간식류', { price: 5000, serving: { quantity: 5, unit: '개' } }), // 제공 수량 5: 미지원 → 자동 확약 제외
      M('H07', '핫바', '간식류', { price: 0 }),                                                // 확정 0원: 정책 없음 → 자동 견적 제외
      M('H08', '떡튀 세트(떡볶이, 튀김4ea)', '분식류', { price: 6000 }),
      M('H09', '떡어 세트(떡볶이, 어묵2ea)', '분식류', { scope: 'request', price: 6000, aliases: ['떡어', '떡어세트'] }),   // 요청 + 가격이 실려 와도 판매 제외
      M('H10', '뷔페 하', '뷔페', { price: 10000, min_servings: 200 }),
      M('H11', '뷔페 우', '뷔페', { price: 15000, min_servings: 200 }),
      M('H12', '시험용 요청메뉴', '식사-기타 및 안주류', { scope: 'request', price_status: 'ask_staff', min_servings: 100 }),
      M('H13', '시험용 비공개', '간식류', { scope: 'internal', price: 1000 }),
      M('H14', '시험용 종료', '간식류', { scope: 'retired', price: 1000 }),
      M('H15', '시험용 구버전', '간식류', { scope: 'legacy', price: 1000 }),
      M('H16', '시험용 미공개', '간식류', { scope: 'draft', price: 1000 }),   // 모르는 scope
    ],
    fees: [
      { fee_code: 'gen', name: '자가발전기 대여', unit: '대', price: 50000, note: '전기 지원 불가능 시' },
      { fee_code: 'overHour', name: '시간추가', unit: '시간', price: 30000, note: null },
      { fee_code: 'print', name: '출력물 추가', unit: '장', price: 20000, note: null },
      { fee_code: 'sticker', name: '스티커 추가', unit: '회', price: 40000, note: null },
      { fee_code: 'monitor', name: '모니터(영상재생) 추가', unit: '대', price: 30000, note: null },
      { fee_code: 'sector', name: '섹터이동', unit: '구역', price: 50000, note: null },
      { fee_code: 'booth', name: '실내부스 pop up 등', unit: '회', price: 150000, note: null },
      { fee_code: 'travel_1', name: '서울·경기남부', unit: '대', price: 100000, note: null },
      { fee_code: 'travel_2', name: '제주·섬지역권', unit: '대', price: null, note: null },
    ],
  };
}

// ── 가짜 네트워크
const net = { site: 'ok', contract: 'ok', contractBody: handContract(), calls: [] };
const realFetch = global.fetch, realNow = Date.now;
let skew = 0;
global.fetch = async (url, opt = {}) => {
  const u = String(url); net.calls.push(u);
  const isC = u.startsWith('https://contract.test/'), isS = u.startsWith('https://sb.test/rest/v1/site_menus');
  if (!isC && !isS) throw new Error('시험이 모르는 주소로 나감: ' + u);
  const mode = isC ? net.contract : net.site;
  if (mode === 'neterr') throw new TypeError('fetch failed');
  if (mode === 'http500') return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => clone(isC ? net.contractBody : snap) };
};
Date.now = () => realNow() + skew;
test.after(() => { global.fetch = realFetch; Date.now = realNow; });
test.beforeEach(() => { Object.assign(net, { site: 'ok', contract: 'ok', contractBody: handContract(), calls: [] }); skew = 0; delete process.env.MENU_SOURCE; });
function load(source) {
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k) && !k.includes('node_modules')) delete require.cache[k];
  if (source) process.env.MENU_SOURCE = source; else delete process.env.MENU_SOURCE;
  return { ms: require('../src/menu/menu-source.js'), engine: require('../src/quote/quote-engine.js'), adapter: require('../src/menu/menu-contract-adapter.js') };
}
const C = () => load('contract');
const IN = (items) => ({ items, region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true });
const quote = async (x, items) => x.engine.calculateQuote(IN(items));
const names = (d) => d.menus.map((m) => m.name);

test('손으로 쓴 계약이 live로 읽히고 정책 덮개가 그대로 적용됨(요청 메뉴는 extras, 제외 scope는 어디에도 없음)', async () => {
  const x = C(); const d = await x.ms.getMenuData();
  assert.equal(d.source, 'live'); assert.ok(!d.commitBlocked);
  assert.deepStrictEqual(names(d), ['간편세트(커피음료 4종)', '클래식세트(커피음료 15종+)', '츄러스(30cm)', '그릴소세지', '떡튀 세트(떡볶이, 튀김4ea)', '뷔페 하', '뷔페 우']);
  assert.deepStrictEqual(d.extras.map((e) => e.name), ['시험용 요청메뉴']);
  for (const n of ['시험용 비공개', '시험용 종료', '시험용 구버전', '시험용 미공개']) assert.ok(!names(d).includes(n) && !d.extras.some((e) => e.name === n), n);
  assert.equal(d.revision, 21); assert.equal(d.content_hash, 'hand-1');
});

test('경계: 뷔페 199인분은 최소 인분 미달, 200인분부터 견적', async () => {
  const x = C();
  const r199 = await quote(x, [{ name: '뷔페 하', servings: 199 }]);
  assert.equal(r199.status, 'below_min_servings'); assert.equal(r199.items[0].min, 200);
  const r200 = await quote(x, [{ name: '뷔페 하', servings: 200 }]);
  assert.equal(r200.status, 'ok'); assert.equal(r200.foodValue, 2000000);
});

test('경계: 최소 주문 60만 원 — 59.7만 원(199×3,000)은 미달, 60만 원(200×3,000)은 통과', async () => {
  const x = C();
  const lo = await quote(x, [{ name: '츄러스(30cm)', servings: 199 }]);
  assert.equal(lo.status, 'below_minimum'); assert.equal(lo.foodValue, 597000); assert.equal(lo.short, 3000);
  const ok = await quote(x, [{ name: '츄러스(30cm)', servings: 200 }]);
  assert.equal(ok.status, 'ok'); assert.equal(ok.foodValue, 600000); assert.equal(ok.subtotal, 700000);   // + 출장비(서울·경기남부)
  const { RULES, calc } = require('../src/quote/quote-calc.js');
  const d = await x.ms.getMenuData();
  const c = calc({ items: [{ name: '츄러스(30cm)', price: 3000, qty: 200, cat: '간식류' }], region: ok.regionGroup, travel: d.travel, hours: 3, elecOk: true }, d.fees);
  assert.equal(c.total, c.subtotal * (1 + RULES.VAT));   // 부가세: 반올림 없음 그대로
});

test('클래식 세트 구성 14/15/16종: 구성 글은 계약이 아니라 챗봇 SET_NOTES가 정함(계약 구성은 같은 이름 세트에는 반영되지 않음 — 이관은 3단계)', async () => {
  const notes = [];
  for (const n of [14, 15, 16]) {
    const c = handContract(); c.menus.find((m) => m.name.startsWith('클래식세트')).composition = classic(n); c.content_hash = 'hand-c' + n; net.contractBody = c;
    const d = await C().ms.getMenuData();
    notes.push(d.menus.find((m) => m.name.startsWith('클래식세트')).note);
  }
  assert.ok(notes.every((t) => t === notes[0]));   // 14·16이 와도 달라지지 않음
  assert.equal(notes[0].match(/하절기:\s*([^/]+?)\s*\//)[1].split('·').length, 15);   // 기본 구성 15종(하절기) 그대로
  // 덮개 대상이 아닌 메뉴는 계약 구성(seasonal)이 하절기/동절기 모양으로 그대로 전달됨
  const c = handContract(); c.menus.find((m) => m.name === '그릴소세지').composition = { type: 'seasonal', summer: 'A·B', winter: 'C' }; net.contractBody = c;
  assert.equal((await C().ms.getMenuData()).menus.find((m) => m.name === '그릴소세지').note, '하절기: A·B / 동절기: C');
});

test('떡어: 계약이 request+가격+별칭으로 보내도 판매 제외 — 별칭(떡어·떡어세트)으로 불러도 찾지 못하고 견적도 나오지 않음', async () => {
  const x = C(); const d = await x.ms.getMenuData();
  assert.ok(!names(d).some((n) => /떡어/.test(n)) && !d.extras.some((e) => /떡어/.test(e.name)));
  for (const n of ['떡어', '떡어세트', '떡어 세트', '떡어 세트(떡볶이, 어묵2ea)']) { assert.equal(x.ms.findMenu(d, n), null, n); assert.equal(x.ms.findExtra(d, n), null, n); }
  const r = await quote(x, [{ name: '떡어 세트', servings: 100 }]);
  assert.notEqual(r.status, 'ok'); assert.equal(r.subtotal, undefined);
  assert.ok(!x.ms.menuPromptText(d).includes('떡어'));
});

test('요청·미공개·0원: 요청 메뉴는 금액 없이 extras, 비공개·종료·구버전·모르는 scope는 어디에도 없음, 확정 0원은 자동 견적 제외(0원으로 계산되지 않음)', async () => {
  const x = C(); const d = await x.ms.getMenuData();
  assert.ok(!names(d).includes('핫바') && !d.extras.some((e) => e.name === '핫바'));
  assert.ok(d.menus.every((m) => m.price > 0));
  const hot = await quote(x, [{ name: '핫바', servings: 100 }, { name: '츄러스(30cm)', servings: 200 }]);
  assert.notEqual(hot.status, 'ok');
  const req = await quote(x, [{ name: '시험용 요청메뉴', servings: 100 }]);
  assert.equal(req.status, 'extra_menu'); assert.equal(req.subtotal, undefined);   // 요청 메뉴 금액은 말하지 않음
  const gone = await quote(x, [{ name: '시험용 비공개', servings: 100 }]);
  assert.notEqual(gone.status, 'ok'); assert.notEqual(gone.status, 'extra_menu');
});

test('제공 수량: 1은 단가대로 견적, 2·5는 아직 지원하지 않는 구조라 자동 확약 대상에서 제외(미지원)', async () => {
  const x = C(); const d = await x.ms.getMenuData();
  assert.ok(names(d).includes('그릴소세지'));
  assert.ok(!names(d).includes('닭꼬치') && !names(d).includes('후라이드닭꼬치'));   // 수량 2·5: 미지원 → 메뉴 단가로 올리지 않음
  assert.ok(!d.extras.some((e) => /닭꼬치/.test(e.name)));
  const ok = await quote(x, [{ name: '그릴소세지', servings: 200 }]); assert.equal(ok.status, 'ok'); assert.equal(ok.foodValue, 700000);
  for (const n of ['닭꼬치', '후라이드닭꼬치']) { const r = await quote(x, [{ name: n, servings: 200 }]); assert.notEqual(r.status, 'ok', n); assert.equal(r.subtotal, undefined, n); }
});

test('엄격 검증: 모르는 schema_version·price_status, 빠진/중복 menu_code, 틀린 serving·비용은 계약 전체 실패', () => {
  const { contractToRows } = C().adapter;
  const mut = (f) => { const c = handContract(); f(c); return c; };
  const cases = {
    '모르는 schema_version': (c) => { c.schema_version = 99; },
    'schema_version 없음': (c) => { delete c.schema_version; },
    '모르는 price_status': (c) => { c.menus[2].price_status = 'maybe'; },
    'menu_code 없음': (c) => { delete c.menus[2].menu_code; },
    'menu_code 중복': (c) => { c.menus[3].menu_code = c.menus[2].menu_code; },
    '제외 scope 줄도 menu_code 중복이면 실패': (c) => { c.menus[12].menu_code = c.menus[2].menu_code; },
    'serving 없음': (c) => { delete c.menus[2].serving; },
    'serving 수량 0': (c) => { c.menus[2].serving.quantity = 0; },
    'serving 수량 소수': (c) => { c.menus[2].serving.quantity = 1.5; },
    'serving 단위 없음': (c) => { c.menus[2].serving.unit = ''; },
    '확정 가격 없음': (c) => { c.menus[2].price = null; },
    '필수 비용 누락(booth)': (c) => { c.fees = c.fees.filter((f) => f.fee_code !== 'booth'); },
    '비용 단위 없음': (c) => { delete c.fees[0].unit; },
    '비용 가격 0': (c) => { c.fees[0].price = 0; },
    '비용 가격 null(필수 비용)': (c) => { c.fees[0].price = null; },
    '비용 fee_code 중복': (c) => { c.fees.push({ ...c.fees[0] }); },
    '출장비 없음': (c) => { c.fees = c.fees.filter((f) => !f.fee_code.startsWith('travel_')); },
    'seasonal 구성 불완전': (c) => { c.menus[1].composition = { type: 'seasonal', summer: 'A' }; },
  };
  for (const [label, f] of Object.entries(cases)) assert.throws(() => contractToRows(mut(f)), /메뉴 계약 오류/, label);
  assert.ok(contractToRows(handContract()).length > 5);   // 정상 계약은 통과
  // 제외 scope 줄은 나머지 값이 엉망이어도(공개하지 않으므로) 읽기를 실패시키지 않고 조용히 빠짐
  const ok = mut((c) => { Object.assign(c.menus[12], { price: 'abc', price_status: '??', serving: null }); });
  assert.ok(!contractToRows(ok).some((r) => r.name === '시험용 비공개'));
});

test('누락 비용: 계약 읽기 실패 → 정상 live가 아니라 사본·확약 차단(줄만 빼고 live로 처리하지 않음)', async () => {
  const c = handContract(); c.fees = c.fees.filter((f) => f.fee_code !== 'gen'); net.contractBody = c;
  const d = await C().ms.getMenuData();
  assert.equal(d.source, 'snapshot'); assert.equal(d.commitBlocked, true);
});

// ── stale/snapshot 확약 차단(계약 경로 한정, 연결 지점 = quote-engine.calculateQuote)
test('계약 읽기 실패 + 캐시 없음: snapshot 표시·확약 차단 → calculateQuote는 금액 없이 menu_unverified', async () => {
  net.contract = 'neterr';
  const x = C(); const d = await x.ms.getMenuData();
  assert.equal(d.source, 'snapshot'); assert.equal(d.commitBlocked, true);
  const r = await quote(x, [{ name: '간편세트(커피음료 4종)', servings: 100 }, { name: '츄러스(30cm)', servings: 100 }]);
  assert.equal(r.status, 'menu_unverified'); assert.equal(r.source, 'snapshot');
  assert.equal(r.subtotal, undefined); assert.equal(r.foodValue, undefined); assert.match(r.message, /금액을 계산하거나 말하지 말고/);
});

test('캐시 만료 후 읽기 실패: stale 표시·확약 차단, 다시 읽기에 성공하면 live로 돌아와 견적 재개', async () => {
  const x = C(); const live = await x.ms.getMenuData(); assert.equal(live.source, 'live');
  const ok = await quote(x, [{ name: '츄러스(30cm)', servings: 200 }]); assert.equal(ok.status, 'ok');
  net.contract = 'http500'; skew = 6 * 60 * 1000;
  const stale = await x.ms.getMenuData();
  assert.equal(stale.source, 'stale'); assert.equal(stale.commitBlocked, true); assert.ok(!('commitBlocked' in live));
  const blocked = await quote(x, [{ name: '츄러스(30cm)', servings: 200 }]); assert.equal(blocked.status, 'menu_unverified'); assert.equal(blocked.source, 'stale');
  net.contract = 'ok'; skew = 12 * 60 * 1000;
  const back = await x.ms.getMenuData(); assert.equal(back.source, 'live'); assert.ok(!back.commitBlocked);
  assert.equal((await quote(x, [{ name: '츄러스(30cm)', servings: 200 }])).status, 'ok');
});

test('기본 경로(MENU_SOURCE 미설정)는 그대로: 읽기에 실패해도 stale·commitBlocked 표시 없이 예전처럼 사본으로 견적', async () => {
  net.site = 'neterr';
  const x = load(null); const d = await x.ms.getMenuData();
  assert.equal(d.source, 'snapshot'); assert.ok(!('commitBlocked' in d)); assert.ok(!('revision' in d));
  const r = await quote(x, [{ name: '간편세트(커피음료 4종)', servings: 100 }, { name: '츄러스(30cm)', servings: 100 }]);
  assert.equal(r.status, 'ok'); assert.equal(r.foodValue, 630000);
  // 캐시가 있다가 만료 뒤 실패해도 같은 객체를 그대로 돌려줌
  net.site = 'ok'; const y = load(null); const first = await y.ms.getMenuData(); net.site = 'http500'; skew = 6 * 60 * 1000;
  assert.strictEqual(await y.ms.getMenuData(), first); assert.ok(!('commitBlocked' in first));
  assert.ok(net.calls.every((u) => !u.startsWith('https://contract.test/')));   // 계약 주소로는 나가지 않음
});

test('가격 게시 후 변경: 변경 전에 받은 접수 금액(저장값)은 그대로, 새 견적만 새 가격 — 챗봇은 저장값을 다시 계산하지 않음', async () => {
  // 한계: 보드 quote_history의 실제 보존은 별도 게이트. 여기서는 저장 견적이 캐시·계약 데이터와 이어져 있지 않고(얼린 값), 읽기·변환이 그것을 바꾸지 않음을 확인
  const deepFreeze = (o) => { Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v)); return Object.freeze(o); };
  const x = C();
  const lead = deepFreeze(JSON.parse(JSON.stringify(await quote(x, [{ name: '츄러스(30cm)', servings: 200 }]))));   // 접수 시점 견적(금액 포함)
  const before = JSON.stringify(lead); assert.equal(lead.subtotal, 700000);
  const c = handContract(); c.revision = 22; c.content_hash = 'hand-2'; c.menus.find((m) => m.name === '츄러스(30cm)').price = 3500; net.contractBody = deepFreeze(c);
  skew = 6 * 60 * 1000;
  const d = await x.ms.getMenuData(); assert.equal(d.menus.find((m) => m.name === '츄러스(30cm)').price, 3500);
  assert.equal(JSON.stringify(lead), before); assert.equal(lead.subtotal, 700000);
  assert.equal((await quote(x, [{ name: '츄러스(30cm)', servings: 200 }])).subtotal, 800000);   // 새 견적만 새 가격
});
