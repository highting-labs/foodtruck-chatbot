// 견적 통합 개편 C8 — 기능 스위치(입구 / 회수 분리). 실제 문자 없음(모의 보드)
const test = require('node:test');
const assert = require('node:assert');
const { apiOn, outboxOn } = require('../src/consult/switch.js');
const rpc = require('../src/consult/board-rpc.js');

const withEnv = async (env, fn) => {
  const keep = { HOME_QUOTE_V2: process.env.HOME_QUOTE_V2, HOME_QUOTE_OUTBOX: process.env.HOME_QUOTE_OUTBOX };
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

test('스위치 판정: 입구는 1일 때만, 회수는 따로 켜고 끌 수 있고 없으면 입구를 따름', async () => {
  const cases = [
    [{ HOME_QUOTE_V2: undefined, HOME_QUOTE_OUTBOX: undefined }, false, false],
    [{ HOME_QUOTE_V2: '1', HOME_QUOTE_OUTBOX: undefined }, true, true],
    [{ HOME_QUOTE_V2: 'true', HOME_QUOTE_OUTBOX: undefined }, false, false],
    [{ HOME_QUOTE_V2: '0', HOME_QUOTE_OUTBOX: 'on' }, false, true],   // 홈페이지만 되돌림 — 회수 유지
    [{ HOME_QUOTE_V2: '1', HOME_QUOTE_OUTBOX: 'off' }, true, false],  // 발송기 되돌림 — 회수 먼저 끔
  ];
  for (const [env, a, o] of cases) await withEnv(env, () => { assert.strictEqual(apiOn(), a, JSON.stringify(env)); assert.strictEqual(outboxOn(), o, JSON.stringify(env)); });
});

async function cron() {
  delete require.cache[require.resolve('../api/notice-status.js')];
  const handler = require('../api/notice-status.js');
  process.env.CRON_SECRET = 'test-cron-secret';
  return new Promise((resolve) => {
    const o = {};
    handler({ method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } }, {
      status(s) { o.status = s; return this; }, json(b) { o.body = b; resolve(o); return this; },
    });
  });
}

test('예약 작업: 홈페이지만 되돌려도(V2 끔, 회수 on) 회수 단계가 돔 / 회수 off면 안 돔', async () => {
  let claims = 0;
  const prev = rpc.setRpc(async (name) => { if (name === 'chat_outbox_claim') { claims++; return { ok: true, data: [] }; } return { ok: true, data: [] }; });
  try {
    await withEnv({ HOME_QUOTE_V2: '0', HOME_QUOTE_OUTBOX: 'on' }, async () => { const r = await cron(); assert.ok(r.body.outbox, '회수 결과가 붙어야 함'); });
    assert.strictEqual(claims, 1);
    await withEnv({ HOME_QUOTE_V2: '1', HOME_QUOTE_OUTBOX: 'off' }, async () => { const r = await cron(); assert.ok(!('outbox' in r.body)); });
    assert.strictEqual(claims, 1);
  } finally { rpc.setRpc(prev); delete process.env.CRON_SECRET; }
});

test('입구 꺼짐: 새 API는 모두 404, 옛 경로 파일은 스위치를 보지 않음', async () => {
  const fs = require('fs'), path = require('path');
  await withEnv({ HOME_QUOTE_V2: undefined }, async () => {
    for (const f of ['consult/start.js', 'consult/current.js', 'consult/revoke.js']) {
      const h = require(path.join('..', 'api', f));
      const r = await new Promise((resolve) => { const o = { headers: {} }; h({ method: 'POST', headers: { origin: 'https://foodtruckhouse.com' }, query: {}, body: {} }, {
        setHeader: (k, v) => { o.headers[k] = v; }, status(s) { o.status = s; return this; }, json(b) { o.body = b; resolve(o); return this; }, end() { resolve(o); return this; } }); });
      assert.strictEqual(r.status, 404, f);
    }
  });
  for (const f of ['api/chat.js', 'api/notify.js', 'api/menu.js']) assert.ok(!fs.readFileSync(path.join(__dirname, '..', f), 'utf8').includes('HOME_QUOTE'), f);
});
