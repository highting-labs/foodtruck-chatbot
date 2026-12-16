'use strict';
// test/menu-contract-compare.test.js — 이슈 #238 1단계: 공통 메뉴 계약 읽기 어댑터(MENU_SOURCE=contract)와 기존 site_menus 경로의 동일성 시험
// 운영 DB·계약 주소에는 나가지 않음: fetch는 전부 가짜, 계약 fixture는 menu-snapshot.json에서 이 파일 안에서 따로 만듦. 실제 고객 정보 없음.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1', MENU_CONTRACT_URL: 'https://contract.test/menu' });
delete process.env.MENU_SOURCE;
const snap = require('../src/menu/menu-snapshot.json').rows;

// ── 계약 fixture: snapshot → 계약 shape (어댑터를 쓰지 않고 독립으로 만듦)
const CAT_MIN = { '커피음료': 50, '간식류': 50, '디저트&베이커리': 50, '컵과일&아이스크림': 50, '분식류': 50, '겨울간식': 50, '식사-덮밥류': 100, '식사-누들류': 100, '식사-기타 및 안주류': 100, '뷔페': 200 };
const FEE_CODE = [['gen', /발전기/], ['overHour', /시간추가/], ['print', /출력물/], ['sticker', /스티커 추가/], ['monitor', /모니터/], ['sector', /섹터/], ['booth', /실내부스/]];
const { isBasic } = require('../src/menu/basic-menu.js');
function toContract(rows) {
  const menus = rows.filter((r) => r.type === 'menu').map((r, i) => {
    const basic = isBasic(r.name);
    const seasonal = String(r.note || '').match(/^하절기:\s*(.*?)\s*\/\s*동절기:\s*(.*)$/);
    return {
      menu_code: 'T' + String(i + 1).padStart(3, '0'), group_code: 'G' + (r.category || ''), name: r.name, category: r.category,
      scope: basic ? 'basic' : 'request', price: basic ? r.unit_price : null, price_status: basic && r.unit_price != null ? 'fixed' : 'request',
      price_unit: r.spec || '인', serving: { quantity: 1, unit: r.spec || '인' }, min_servings: CAT_MIN[r.category] != null ? CAT_MIN[r.category] : (/^식사/.test(r.category) ? 100 : 50),
      season: seasonal ? 'seasonal' : 'all', composition: seasonal ? { type: 'seasonal', summer: seasonal[1], winter: seasonal[2] } : (r.note ? { type: 'note', text: r.note } : null),
      aliases: [], sort_order: r.sort_order,
    };
  });
  const fees = [];
  rows.filter((r) => r.category === '기타비용').forEach((r) => fees.push({ fee_code: FEE_CODE.find(([, re]) => re.test(r.name))[0], name: r.name, unit: r.spec, price: r.unit_price, note: r.note, sort_order: r.sort_order }));
  rows.filter((r) => r.category === '출장비').forEach((r, i) => fees.push({ fee_code: 'travel_' + (i + 1), name: r.name, unit: r.spec, price: r.unit_price, note: r.note, sort_order: r.sort_order }));
  return { schema_version: 1, revision: 7, published_at: '2026-12-15T00:00:00Z', content_hash: 'hash-a', menus, fees };
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const CONTRACT = toContract(snap);

// ── 가짜 네트워크: 경로마다 동작을 바꿈
const net = { site: 'ok', contract: 'ok', siteRows: snap, contractBody: CONTRACT, calls: [] };
const realFetch = global.fetch, realNow = Date.now;
let skew = 0;
const hang = (opt) => new Promise((_, rej) => opt.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
global.fetch = async (url, opt = {}) => {
  const u = String(url); net.calls.push(u);
  const mode = u.startsWith('https://contract.test/') ? net.contract : u.startsWith('https://sb.test/rest/v1/site_menus') ? net.site : null;
  if (mode == null) throw new Error('시험이 모르는 주소로 나감: ' + u);
  const body = u.startsWith('https://contract.test/') ? net.contractBody : net.siteRows;
  if (mode === 'neterr') throw new TypeError('fetch failed');
  if (mode === 'timeout') return hang(opt);
  if (mode === 'http500') return { ok: false, status: 500, json: async () => ({}) };
  if (mode === 'emptybody') return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } };
  if (mode === 'badschema') return { ok: true, status: 200, json: async () => ({ hello: 'world' }) };
  return { ok: true, status: 200, json: async () => clone(body) };
};
Date.now = () => realNow() + skew;
test.after(() => { global.fetch = realFetch; Date.now = realNow; });
test.beforeEach(() => { Object.assign(net, { site: 'ok', contract: 'ok', siteRows: snap, contractBody: CONTRACT, calls: [] }); skew = 0; delete process.env.MENU_SOURCE; });

// 경로마다 모듈을 새로 불러와 캐시를 분리
function load(source) {
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k) && !k.includes('node_modules')) delete require.cache[k];
  if (source) process.env.MENU_SOURCE = source; else delete process.env.MENU_SOURCE;
  return { ms: require('../src/menu/menu-source.js'), engine: require('../src/quote/quote-engine.js'), adapter: require('../src/menu/menu-contract-adapter.js') };
}
const strip = (d) => { const c = { ...d }; delete c.at; delete c.revision; delete c.content_hash; delete c.commitBlocked; return c; };
const A = () => load(null), B = () => load('contract');

test('A(기본)·B(계약) 메뉴 데이터 동일: menus(순서·이름·가격·cat·min·spec·note)·cats·extras·travel·fees·feeNotes', async () => {
  const a = await A().ms.getMenuData(), b = await B().ms.getMenuData();
  assert.equal(a.source, 'live'); assert.equal(b.source, 'live');
  assert.ok(a.menus.length > 50 && a.extras.length > 0 && Object.keys(a.fees).length === 7 && Object.keys(a.travel).length > 5);
  for (const k of ['menus', 'cats', 'extras', 'travel', 'fees', 'feeNotes']) assert.deepStrictEqual(b[k], a[k], k);
  assert.deepStrictEqual(strip(b), strip(a));
  assert.ok(net.calls.every((u) => u.startsWith('https://sb.test/rest/v1/site_menus') || u === 'https://contract.test/menu'));
});

test('기본 경로는 MENU_SOURCE가 contract일 때만 바뀜: 미설정·다른 값이면 계약 주소로 나가지 않고 revision도 없음', async () => {
  for (const v of [null, '', 'site', 'Contract']) {
    net.calls = [];
    const d = await load(v).ms.getMenuData();
    assert.ok(net.calls.length === 1 && net.calls[0].startsWith('https://sb.test/rest/v1/site_menus'), String(v));
    assert.ok(!('revision' in d) && !('content_hash' in d));
  }
});

test('계약 경로는 revision·content_hash를 데이터에 기록만 함', async () => {
  const b = await B().ms.getMenuData();
  assert.equal(b.revision, 7); assert.equal(b.content_hash, 'hash-a');
});

test('경계: 별칭 해석이 두 경로에서 같음', async () => {
  const a = A(), b = B(); const da = await a.ms.getMenuData(), db = await b.ms.getMenuData();
  const names = ['간편세트', '4종간편세트', '클래식세트', '15종클래식세트', '떡튀', '떡순어', '분식4종', '어떡', '어묵', '컵닭강정', '닭강정(큰컵)', '1만원뷔페', '메인2개뷔페', '하', '우', '타코야끼', '아이스크림', '없는메뉴'];
  const got = (x, d) => names.map((n) => { const m = x.ms.findMenu(d, n); return m ? m.name : null; });
  assert.deepStrictEqual(got(b, db), got(a, da));
  assert.ok(got(a, da).filter(Boolean).length >= 15);
  assert.deepStrictEqual(names.map((n) => b.ms.suggest(db, n)), names.map((n) => a.ms.suggest(da, n)));
});

test('경계: 최소 인분 동일 — 계약 min_servings와 챗봇 CAT_INFO 결과도 같음', async () => {
  const da = await A().ms.getMenuData(), db = await B().ms.getMenuData();
  assert.deepStrictEqual(db.menus.map((m) => m.min), da.menus.map((m) => m.min));
  const byCat = new Map(CONTRACT.menus.map((m) => [m.category, m.min_servings]));
  for (const m of db.menus) assert.equal(byCat.get(m.cat), m.min, m.name);
  assert.equal(db.menus.find((m) => m.cat === '뷔페').min, 200);
});

test('경계: 세트 구성 비고(클래식 15종+ 포함)가 동일하고 하절기/동절기 모양을 유지', async () => {
  const da = await A().ms.getMenuData(), db = await B().ms.getMenuData();
  const pick = (d) => d.menus.filter((m) => /세트\(커피음료/.test(m.name)).map((m) => [m.name, m.note]);
  assert.deepStrictEqual(pick(db), pick(da));
  const classic = db.menus.find((m) => m.name === '클래식세트(커피음료 15종+)');
  assert.match(classic.note, /^하절기: .+ \/ 동절기: .+/);
  assert.deepStrictEqual(db.menus.map((m) => m.note), da.menus.map((m) => m.note));
});

test('미정 가격·확정 0원: 모두 null + ask_staff(0원이 되지 않음)', () => {
  const { contractToRows } = B().adapter;
  const base = { schema_version: 1, fees: CONTRACT.fees };
  const mk = (o) => ({ menu_code: 'X', group_code: 'X', name: '시험 메뉴', category: '간식류', scope: 'basic', price: null, price_status: 'fixed', price_unit: '인', serving: { quantity: 1, unit: '인' }, min_servings: 50, season: 'all', composition: null, aliases: [], sort_order: 1, ...o });
  const row = (o) => contractToRows({ ...base, menus: [mk(o)] })[0];
  assert.deepStrictEqual([row({ price: null, price_status: 'ask_staff' }).unit_price, row({ price: null, price_status: 'ask_staff' }).price_status], [null, 'ask_staff']);
  assert.equal(row({ price: 0, price_status: 'ask_staff' }).unit_price, null);   // 미정인데 0이 실려 와도 0원이 아님
  assert.equal(row({ price: 5000, price_status: 'request' }).unit_price, null);
  assert.equal(row({ price: 0, price_status: 'fixed' }).unit_price, null);   // 확정 0원: 승인된 정책이 없어 신규 자동 견적에서 제외(ask_staff로 취급, 0원으로 계산하지 않음)
  assert.equal(row({ price: 0, price_status: 'fixed' }).price_status, 'ask_staff');
  assert.equal(row({ price: 7000, price_status: 'fixed', scope: 'request' }).unit_price, null);   // 요청 메뉴 가격은 쓰지 않음
  assert.equal(row({ price: 7000, price_status: 'fixed' }).unit_price, 7000);
});

test('미정 가격 메뉴는 두 경로 모두 menus에 0원으로 올라가지 않음(기본 메뉴는 건너뜀, 요청 메뉴는 extras)', async () => {
  const askBasic = snap.find((r) => r.name === '츄러스(30cm)');
  const siteRows = [...snap.filter((r) => r !== askBasic), { ...askBasic, unit_price: null, price_status: 'ask_staff' }, { category: '식사-기타 및 안주류', name: '시험용 요청메뉴', spec: '인', unit_price: null, price_status: 'ask_staff', type: 'menu', note: '', sort_order: 9001 }];
  net.siteRows = siteRows;
  const c = toContract(siteRows); c.menus.forEach((m) => { if (m.name === askBasic.name) { m.price = null; m.price_status = 'ask_staff'; } });
  c.menus.find((m) => m.name === '시험용 요청메뉴').price_status = 'ask_staff';
  net.contractBody = c;
  const a = await A().ms.getMenuData(), b = await B().ms.getMenuData();
  assert.deepStrictEqual(strip(b), strip(a));
  assert.ok(b.menus.every((m) => m.price > 0) && !b.menus.some((m) => m.name === askBasic.name));
  assert.ok(b.extras.some((m) => m.name === '시험용 요청메뉴'));
});

test('떡어 판매 제외 유지: 계약이 request + 가격으로 보내거나 basic으로 보내도 menus·extras·findMenu에 없음', async () => {
  const mk = (scope) => ({ menu_code: 'T-NO', group_code: 'G', name: '떡어 세트(떡볶이, 어묵2ea)', category: '분식류', scope, price: 6000, price_status: scope === 'basic' ? 'fixed' : 'request', price_unit: '인', serving: { quantity: 1, unit: '인' }, min_servings: 50, season: 'all', composition: null, aliases: ['떡어'], sort_order: 9999 });
  for (const scope of ['request', 'basic']) {
    const c = clone(CONTRACT); c.menus.push(mk(scope)); c.content_hash = 'hash-' + scope;
    net.contractBody = c;
    const { ms } = B(); const d = await ms.getMenuData();
    assert.ok(!d.menus.some((m) => /떡어세트/.test(m.name.replace(/\s/g, ''))) && !d.extras.some((m) => /떡어세트/.test(m.name.replace(/\s/g, ''))), scope);
    assert.equal(ms.findMenu(d, '떡어 세트(떡볶이, 어묵2ea)'), null);
    assert.equal(ms.findMenu(d, '떡어세트'), null);
    assert.equal(ms.findExtra(d, '떡어 세트(떡볶이, 어묵2ea)'), null);
    assert.ok(!ms.menuPromptText(d).includes('떡어 세트'));
    assert.deepStrictEqual(strip(d), strip(await A().ms.getMenuData()));
  }
});

test('숯불치킨: 현재 동작(기본 메뉴, 가격 안내)이 두 경로에서 같음 — 정책은 바꾸지 않음', async () => {
  const a = A(), b = B(); const da = await a.ms.getMenuData(), db = await b.ms.getMenuData();
  const fa = a.ms.findMenu(da, '숯불치킨'), fb = b.ms.findMenu(db, '숯불치킨');
  assert.ok(fa && fb);   // 현재: 기본 메뉴(BASIC_MENU 우선)
  assert.deepStrictEqual(fb, fa);
  assert.equal(a.ms.findExtra(da, '숯불치킨'), b.ms.findExtra(db, '숯불치킨'));
  // 계약이 '요청'으로 보내도 BASIC_MENU가 우선이라 달라지지 않는 것이 아니라, 가격이 없으면 기본 메뉴는 건너뜀(기존 build 동작) — 두 경로가 같은 입력에서 같은지만 고정
  const row = snap.find((r) => r.name === '숯불치킨');
  const siteRows = [...snap.filter((r) => r !== row), { ...row, unit_price: null, price_status: 'ask_staff' }];
  net.siteRows = siteRows;
  const c = toContract(siteRows); const m = c.menus.find((x) => x.name === '숯불치킨'); m.price = null; m.price_status = 'ask_staff'; net.contractBody = c;
  assert.deepStrictEqual(strip(await B().ms.getMenuData()), strip(await A().ms.getMenuData()));
});

// 대표 견적 3건 — 입력은 test/min-block.test.js와 같은 모양
const SMALL = { items: [{ name: '간편세트(커피음료 4종)', servings: 50 }, { name: '츄러스(30cm)', servings: 50 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true };
const FIXED = { ...SMALL, items: [{ name: '간편세트(커피음료 4종)', servings: 100 }, { name: '츄러스(30cm)', servings: 100 }] };
const HUGE = { ...SMALL, items: [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 300 }] };
for (const [label, input, status, large] of [['최소 미달', SMALL, 'below_minimum', undefined], ['확정가', FIXED, 'ok', false], ['큰 행사 범위', HUGE, 'ok', true]]) {
  test(`대표 견적(${label}): 두 경로의 calculateQuote·calc(부가세 포함) 전체 결과가 같음`, async () => {
    const a = A(), b = B();
    const ra = await a.engine.calculateQuote(clone(input)), rb = await b.engine.calculateQuote(clone(input));
    assert.deepStrictEqual(rb, ra);
    assert.equal(ra.status, status); assert.equal(ra.large, large);
    // 부가세·합계는 quote-calc.calc가 계산(엔진 결과에는 없음) — 두 경로가 넘겨받는 단가·출장비·기타비용으로 전체 결과를 비교
    const { calc, RULES } = require('../src/quote/quote-calc.js');
    const run = async (x) => {
      const d = await x.ms.getMenuData();
      const items = input.items.map((it) => { const m = x.ms.findMenu(d, it.name); return { name: m.name, price: m.price, qty: it.servings, cat: m.cat }; });
      return calc({ items, region: ra.regionGroup, travel: d.travel, hours: 3, elecOk: true, allowTopUp: true }, d.fees);
    };
    const ca = await run(a), cb = await run(b);
    assert.deepStrictEqual(cb, ca);
    assert.equal(ca.vat, ca.subtotal * RULES.VAT);
    assert.equal(ca.total, ca.subtotal * (1 + RULES.VAT));   // 반올림 없음
    assert.equal(ca.large, large === undefined ? false : large);
    if (status === 'ok') assert.equal(ca.subtotal, ra.subtotal);
    if (label === '최소 미달') { assert.equal(ca.topUp, ca.minShort); assert.ok(ca.minShort > 0); }
  });
}

// 폴백: 계약 읽기 실패 4종 → 경로 A의 사본 결과와 같음, 직전 캐시가 있으면 그것
const FAILS = ['neterr', 'emptybody', 'badschema', 'timeout'];
for (const f of FAILS) {
  test(`폴백(${f}): 사본으로 떨어져 경로 A의 사본 결과와 같음`, { timeout: 15000 }, async () => {
    net.contract = f; net.site = 'neterr';
    const b = await B().ms.getMenuData();
    const a = await A().ms.getMenuData();   // 기본 경로도 읽기 실패 → 사본
    assert.equal(b.source, 'snapshot'); assert.equal(a.source, 'snapshot');
    assert.deepStrictEqual(strip(b), strip(a));
    assert.ok(!('revision' in b));
    assert.equal(b.commitBlocked, true); assert.ok(!('commitBlocked' in a));   // 계약 경로 사본에만 확약 차단 표시, 기본 경로에는 없음
  });
  test(`폴백(${f}): 직전 캐시가 있으면 그 값을 유지`, { timeout: 15000 }, async () => {
    const { ms } = B(); const first = await ms.getMenuData();
    assert.equal(first.source, 'live');
    net.contract = f; skew = 6 * 60 * 1000;   // 5분 TTL 만료
    const again = await ms.getMenuData();
    assert.deepStrictEqual({ ...again, source: 'live', commitBlocked: undefined }, { ...first, commitBlocked: undefined });   // 내용은 직전 캐시 그대로
    assert.equal(again.source, 'stale'); assert.equal(again.commitBlocked, true); assert.ok(!('commitBlocked' in first));
    assert.equal(again.revision, 7);
  });
}

test('폴백: 계약 주소 미설정이면 읽기 실패로 보고 사본으로 동작(바깥으로 나가지 않음)', async () => {
  const keep = process.env.MENU_CONTRACT_URL; delete process.env.MENU_CONTRACT_URL;
  try { const d = await B().ms.getMenuData(); assert.equal(d.source, 'snapshot'); assert.deepStrictEqual(net.calls, []); } finally { process.env.MENU_CONTRACT_URL = keep; }
});

test('방어: 알 수 없는 fee_code는 그 줄만 경고하고 건너뜀 / 숫자가 아닌 필수 가격은 계약 전체 실패(줄만 빼고 live로 처리하지 않음)', async () => {
  const { contractToRows } = B().adapter;
  const warns = []; const realWarn = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  try {
    const c = clone(CONTRACT); c.fees.push({ fee_code: 'mystery', name: '모르는 비용', unit: '건', price: 1000 });
    assert.deepStrictEqual(contractToRows(c), contractToRows(CONTRACT));
    assert.equal(warns.length, 1); assert.ok(/mystery/.test(warns[0]));
  } finally { console.warn = realWarn; }
  const withMenu = (o) => { const c = clone(CONTRACT); c.menus.push({ ...c.menus.find((m) => m.scope === 'basic'), menu_code: 'T-NEW', name: '숫자 이상 메뉴', ...o }); return c; };
  for (const c of [withMenu({ price: '5,000원', price_status: 'fixed' }), withMenu({ price: -1, price_status: 'fixed' }), withMenu({ price: null, price_status: 'fixed' })]) assert.throws(() => contractToRows(c), /메뉴 계약 오류/);
  const badFee = clone(CONTRACT); badFee.fees.find((x) => x.fee_code === 'gen').price = 'abc';
  assert.throws(() => contractToRows(badFee), /비용/);
  net.contractBody = badFee;
  const d = await B().ms.getMenuData();   // 전체 실패 → 사본·확약 차단(정상 live가 아님)
  assert.equal(d.source, 'snapshot'); assert.equal(d.commitBlocked, true);
});

test('검증: 형식이 틀린 계약은 throw(호출 쪽이 폴백)', () => {
  const { contractToRows } = B().adapter;
  for (const bad of [null, [], {}, { schema_version: 1, menus: [], fees: [] }, { schema_version: 1, menus: [{ name: 'a' }], fees: [] }, { schema_version: 1, menus: CONTRACT.menus, fees: 'x' }, { menus: CONTRACT.menus, fees: [] }]) {
    assert.throws(() => contractToRows(bad), /메뉴 계약/);
  }
});

test('revision·content_hash는 기록만 함: 해시가 같아도 캐시를 재사용하지 않고 새로 읽어 만듦', async () => {
  const { ms } = B(); const first = await ms.getMenuData();
  const c = clone(CONTRACT); c.revision = 8; c.menus.find((m) => m.name === '츄러스(30cm)').price = 3100;   // 해시는 그대로(신뢰 근거로 쓰지 않음을 확인)
  net.contractBody = c; skew = 6 * 60 * 1000;
  const next = await ms.getMenuData();
  assert.notStrictEqual(next, first); assert.equal(next.revision, 8); assert.equal(next.content_hash, 'hash-a');
  assert.equal(next.menus.find((m) => m.name === '츄러스(30cm)').price, 3100);
});

test('과거 견적 결과는 메뉴 데이터가 바뀌어도 다시 계산되지 않음(계산은 입력만 보는 순수 함수, 어댑터는 저장된 견적·입력 계약을 바꾸지 않음)', async () => {
  // 한계: 보드의 quote_history 재가격 방지는 보드 DB 쪽 시험 대상이고 여기서는 확인할 수 없음. 여기서는 순수성·비변형만 고정함.
  const deepFreeze = (o) => { Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v)); return Object.freeze(o); };
  const { calc } = require('../src/quote/quote-calc.js');
  const items = [{ name: '츄러스(30cm)', price: 9000, qty: 100, cat: '간식류' }];
  const stored = deepFreeze(calc({ items, region: '용인', travel: { 용인: 100000 }, hours: 3, elecOk: true }, { gen: 0 }));
  const before = JSON.stringify(stored);
  assert.equal(stored.food, 900000);
  // 메뉴 가격이 8000으로 게시된 계약을 읽어도(얼린 계약 — 변형하면 strict 모드에서 throw)
  const c = deepFreeze((() => { const x = clone(CONTRACT); x.revision = 8; x.content_hash = 'hash-8k'; x.menus.find((m) => m.name === '츄러스(30cm)').price = 8000; return x; })());
  net.contractBody = c;
  const { ms, adapter } = B();
  adapter.contractToRows(c);
  const d = await ms.getMenuData();
  assert.equal(d.menus.find((m) => m.name === '츄러스(30cm)').price, 8000);
  assert.equal(JSON.stringify(stored), before);   // 저장된 견적: 900,000원 그대로
  const fresh = calc({ items: [{ ...items[0], price: 8000 }], region: '용인', travel: { 용인: 100000 }, hours: 3, elecOk: true }, { gen: 0 });
  assert.equal(fresh.food, 800000);   // 새 견적에만 새 가격
  assert.equal(stored.food, 900000);
});
