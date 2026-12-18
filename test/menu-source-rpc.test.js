// 메뉴판 읽기: 열쇠 확인 함수(site_menus_read)로 보드 id·서비스 분류를 받고, 함수가 없으면 공개 뷰로(보드 안 C, #93 유지)
const test = require('node:test');
const assert = require('node:assert/strict');
const snap = require('../src/menu/menu-snapshot.json');

async function load(handler) {
  const realFetch = global.fetch, seen = [];
  global.fetch = async (url, opt = {}) => { seen.push(String(url)); return handler(String(url), opt); };
  try {
    delete require.cache[require.resolve('../src/menu/menu-source.js')];
    return { data: await require('../src/menu/menu-source.js').getMenuData(), seen };
  } finally { global.fetch = realFetch; }
}
const ok = (v) => ({ ok: true, status: 200, json: async () => v });
const rows = snap.rows.map((r, i) => ({ ...r, id: 1000 + i, price_status: 'fixed' }))
  .concat([{ category: '서비스', name: '현수막 서비스', id: 87, unit_price: 0, type: 'service', price_status: 'fixed', note: null, spec: null, sort_order: 980 }]);

const prevV2 = process.env.HOME_QUOTE_V2;
test.after(() => { if (prevV2 === undefined) delete process.env.HOME_QUOTE_V2; else process.env.HOME_QUOTE_V2 = prevV2; });

test('열쇠가 있으면 site_menus_read를 먼저: 키를 본문으로 보내고 공개 뷰는 읽지 않음, 서비스 id 사용', async () => {
  process.env.CHAT_LOG_KEY = 'test-key'; process.env.HOME_QUOTE_V2 = '1';
  let body = null;
  const { data, seen } = await load((u, o) => { if (u.endsWith('/rpc/site_menus_read')) { body = JSON.parse(o.body); return ok(rows); } throw new Error('뷰를 읽으면 안 됨'); });
  assert.deepEqual(body, { p_key: 'test-key' });
  assert.equal(data.source, 'live');
  assert.equal(data.serviceIds['현수막 서비스'], 87);
  assert.ok(!seen.some((u) => u.includes('/site_menus?')));
});

test('함수가 없거나 실패하면 공개 뷰로(배포 순서 대비)', async () => {
  process.env.CHAT_LOG_KEY = 'test-key'; process.env.HOME_QUOTE_V2 = '1';
  const { data, seen } = await load((u) => (u.endsWith('/rpc/site_menus_read') ? { ok: false, status: 404, json: async () => ({}) } : ok(snap.rows)));
  assert.equal(data.source, 'live');
  assert.ok(seen.some((u) => u.includes('/site_menus?')));
});

test('스위치(HOME_QUOTE_V2)가 꺼져 있으면 열쇠가 있어도 site_menus_read를 부르지 않고 공개 뷰만 — 결과는 예전 경로와 같음(GPT 최종 P1-5)', async () => {
  process.env.CHAT_LOG_KEY = 'test-key'; delete process.env.HOME_QUOTE_V2;
  const off = await load((u) => { if (u.includes('/rpc/')) throw new Error('꺼짐에서 새 함수를 부르면 안 됨'); return ok(snap.rows); });
  assert.ok(!off.seen.some((u) => u.includes('/rpc/')));
  assert.ok(off.seen.some((u) => u.includes('/site_menus?')));
  delete process.env.CHAT_LOG_KEY;   // 열쇠 없는 예전 운영과 같은 결과인지
  const legacy = await load(() => ok(snap.rows));
  const strip = (d) => ({ ...d, at: null });
  assert.deepEqual(strip(off.data), strip(legacy.data));
});
