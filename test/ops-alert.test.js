// #287 개발자용 장애 알림(Slack 없음, 손님 접수 문자와 분리) — 실제 발송·DB 없음(fetch 모의). 번호는 가짜(010-0000-0xxx)
// 가짜 보드 DB가 docs/integrations/ops-alerts.sql 규칙을 흉내 냄(직전 10분 중복, 1시간 6·24시간 20 상한, 접수 문자 실패 요약 기준 시각)
// SQL 자체는 보드 시험 DB에서 따로 검증
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

Object.assign(process.env, {
  SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', BOARD_URL: 'https://board.test',
  SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',   // 웹훅이 있어도 장애 알림은 Slack으로 가지 않아야 함
  SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(40), STAFF_ALERT_TO: '010-0000-0901',
});
const { alertFailure } = require('../src/notification/slack-alert.js');
const { sendOps, leadFailDigest, outboxStaleAlert, placeCode, reasonCode } = require('../src/notification/ops-alert.js');

const MIN = 60e3, HOUR = 60 * MIN;
const SEND_STATES = ['sending', 'accepted', 'failed', 'unknown'];
// 가짜 보드 DB(시각은 clock으로 움직임)
function fakeDb() {
  const rows = [];
  let clock = Date.parse('2026-12-14T01:00:00Z'), id = 0;
  const notices = [];   // staff_notices 실패·불명 행 { at(updated_at), key(notice_key+created_at) }
  const items = [];     // ops_lead_fail_items { alert, key }
  const cap = () => {
    const live = rows.filter((r) => SEND_STATES.includes(r.send_state));
    if (live.filter((r) => r.at > clock - HOUR).length >= 6) return 'hour_cap';
    if (live.filter((r) => r.at > clock - 24 * HOUR).length >= 20) return 'day_cap';
    return null;
  };
  return {
    rows, notices, now: () => clock, tick: (ms) => { clock += ms; },
    claim(b) {
      const g = b.p_kind + ':' + b.p_place;
      const hit = rows.filter((r) => r.group_key === g && r.at > clock - 10 * MIN).at(-1);
      if (hit) { hit.hit_count++; return [{ id: hit.id, claimed: false, send_state: hit.send_state }]; }
      let st = 'sending', note = null;
      if (!b.p_send) { st = 'recorded'; note = 'ops_off'; } else if ((note = cap())) st = 'suppressed';
      const r = { id: ++id, group_key: g, kind: b.p_kind, place: b.p_place, send_state: st, note, hit_count: 1, at: clock };
      rows.push(r);
      return [{ id: r.id, claimed: true, send_state: st }];
    },
    leadFailClaim(b) {
      if (rows.some((r) => r.kind === 'lead_fail' && ((['sending', 'accepted', 'unknown', 'recorded', 'suppressed'].includes(r.send_state) && r.at > clock - HOUR) || (r.send_state === 'failed' && r.at > clock - 30 * MIN)))) return [{ id: null, claimed: false, send_state: null, fail_count: 0 }];
      notices.forEach((x, i) => { if (!x.key) x.key = 'n' + i; });
      const live = (a) => ['sending', 'accepted', 'unknown'].includes(rows.find((r) => r.id === a).send_state);
      const pick = notices.filter((x) => x.at > clock - 7 * 24 * HOUR && !items.some((it) => it.key === x.key && live(it.alert)));
      const n = pick.length;
      if (!n) return [{ id: null, claimed: false, send_state: null, fail_count: 0 }];
      let st = 'sending', note = null;
      if (!b.p_send) { st = 'recorded'; note = 'ops_off'; } else if ((note = cap())) st = 'suppressed';
      const r = { id: ++id, group_key: 'lead_fail:cron', kind: 'lead_fail', place: 'cron', send_state: st, note, hit_count: 1, at: clock, lead_fail_count: n };
      rows.push(r);
      for (const x of pick) items.push({ alert: r.id, key: x.key });
      return [{ id: r.id, claimed: true, send_state: st, fail_count: n }];
    },
    settle(b) {
      const r = rows.find((x) => x.id === b.p_id && x.send_state === 'sending');
      if (!r) return 0;
      Object.assign(r, { send_state: b.p_state, fail_reason: b.p_fail_reason, message_id: b.p_message_id });
      return 1;
    },
  };
}

// 모의 fetch. db: 가짜 DB / dbMode: 'ok'|'down'|'odd'(이상한 응답) / settleMode: 'ok'|'zero'|'down' / relay: { ops, send }
function mock({ db = fakeDb(), dbMode = 'ok', settleMode = 'ok', relay = { ops: true, send: 'ok' }, delay = 0 } = {}) {
  const calls = { relaySend: [], slack: [], solapi: [], rpc: [] };
  const json = (v, s = 200) => ({ ok: s === 200, status: s, json: async () => v });
  global.fetch = async (url, opt = {}) => {
    const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/rpc/')) {
      calls.rpc.push({ name: u.split('/').pop(), body: b });
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (u.endsWith('/ops_alert_settle')) {
        if (settleMode === 'down') throw Object.assign(new Error('down'), { name: 'TimeoutError' });
        return json(settleMode === 'zero' ? 0 : db.settle(b));
      }
      if (dbMode === 'down') throw Object.assign(new Error('down'), { name: 'TimeoutError' });
      if (dbMode === 'odd') return json([]);
      if (u.endsWith('/ops_alert_claim')) return json(db.claim(b));
      if (u.endsWith('/ops_lead_fail_claim')) return json(db.leadFailClaim(b));
    }
    if (u === 'https://relay.test/health') return json({ ok: true, ops: relay.ops });
    if (u === 'https://relay.test/v1/send') {
      calls.relaySend.push(b.message);
      if (relay.send === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
      if (relay.send === 'reject') return json({ errorCode: 'BadRequest', errorMessage: 'x' }, 400);
      return relay.send === 'ok' ? json({ messageId: 'M' + calls.relaySend.length + 'OPSTEST01', statusCode: '2000' }) : json({ errorCode: 'X' }, 500);
    }
    if (u.startsWith('https://slack.test/')) { calls.slack.push(u); return json({}); }
    if (u.startsWith('https://api.solapi.com/')) { calls.solapi.push(b.message); return json({ messageId: 'MDIRECT0001', statusCode: '2000' }); }
    throw new Error('시험이 모르는 주소: ' + u);
  };
  return { db, calls };
}
const original = global.fetch;
const withEnv = async (env, fn) => {
  const keep = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { global.fetch = original; for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const ON = { OPS_ALERT: 'sms' };

test('꺼짐(OPS_ALERT 없음): Slack 웹훅이 있어도 Slack·문자 없이 보드 기록만(recorded)', () => withEnv({ OPS_ALERT: undefined }, async () => {
  const { db, calls } = mock();
  const r = await alertFailure('error', { where: 'AI 호출', reason: '오류 010-0000-0199', sessionId: 'sid-secret', summary: '손님 글' });
  assert.deepEqual(r, { state: 'recorded', record: 'ok' });
  assert.equal(calls.slack.length + calls.relaySend.length + calls.solapi.length, 0);
  assert.deepEqual([db.rows[0].kind, db.rows[0].place, db.rows[0].send_state, db.rows[0].note], ['error', 'ai_call', 'recorded', 'ops_off']);
  assert.ok(!/0199|sid-secret|손님 글|오류/.test(JSON.stringify(calls.rpc)), 'DB 요청에 손님 정보·원문 없음');
}));

test('켜짐: 개발자용(purpose ops) 1통 — 번호는 요청에 없음, 정해진 문구만, 사업자 접수·DB 기록을 따로 돌려줌', () => withEnv(ON, async () => {
  const { db, calls } = mock();
  const r = await sendOps({ kind: 'error', where: 'AI 호출' });
  assert.deepEqual(r, { state: 'accepted', record: 'ok' });
  const m = calls.relaySend[0];
  assert.equal(calls.relaySend.length, 1);
  assert.equal(m.purpose, 'ops');
  assert.ok(!('to' in m) && !('from' in m), '수신·발신 번호는 중계 서버가 정함');
  assert.equal(m.text, '[챗봇 장애] 손님에게 오류 답\n경로: AI 호출\nhttps://board.test/index.html?chat=all');
  assert.equal(db.rows[0].send_state, 'accepted');
  assert.equal(calls.slack.length, 0);
}));

test('같은 장애: 서버 여러 대가 동시에 5번 → 1통, 10분 구간 경계(9:59·10:00)에도 1통, 10분 지나면 1통 더, 서버 재시작과 무관(DB만 봄)', () => withEnv(ON, async () => {
  const { db, calls } = mock();
  const res = await Promise.all([1, 2, 3, 4, 5].map(() => sendOps({ kind: 'store', where: '간편 견적 접수' })));
  assert.equal(calls.relaySend.length, 1);
  assert.equal(res.filter((r) => r.state === 'duplicate').length, 4);
  assert.equal(db.rows[0].hit_count, 5);
  db.tick(9 * MIN + 59e3);   // 고정 구간이면 새 구간 — 직전 10분 기준이라 같은 장애
  delete require.cache[require.resolve('../src/notification/ops-alert.js')];   // 서버 재시작 흉내(메모리 상태 없음)
  const fresh = require('../src/notification/ops-alert.js');
  assert.equal((await fresh.sendOps({ kind: 'store', where: '간편 견적 접수' })).state, 'duplicate');
  db.tick(2e3);
  assert.equal((await fresh.sendOps({ kind: 'store', where: '간편 견적 접수' })).state, 'accepted');
  assert.equal(calls.relaySend.length, 2);
}));

test('전체 상한: 서로 다른 장애 7건/1시간 → 6통, 7번째 suppressed / 24시간 20통 넘으면 day_cap', () => withEnv(ON, async () => {
  const { db, calls } = mock();
  const places = ['AI 호출', '서버 예외', '도구 반복 끝(답 없음)', '다회 행사 접수', 'AI 호출(문의 유형)', '챗봇 접수(알림·시트·상담 기록 모두 실패)', '모르는 경로'];
  const out = [];
  for (const p of places) out.push(await sendOps({ kind: 'error', where: p }));
  assert.equal(calls.relaySend.length, 6);
  assert.deepEqual([out[6].state, db.rows[6].note], ['suppressed', 'hour_cap']);
  for (let h = 0; h < 4; h++) { db.tick(HOUR + MIN); for (const p of places.slice(0, 6)) await sendOps({ kind: 'error', where: p }); }
  assert.equal(calls.relaySend.length, 20);
  assert.equal(db.rows.at(-1).note, 'day_cap');
}));

test('DB 선점을 확인 못 하면(장애·빈 응답) 보내지 않음 — 인스턴스별 예비 발송 없음', () => withEnv(ON, async () => {
  for (const dbMode of ['down', 'odd']) {
    const { calls } = mock({ dbMode });
    for (let i = 0; i < 4; i++) assert.deepEqual(await sendOps({ kind: 'error', where: 'AI 호출' }), { state: 'not_claimed', record: 'fail' });
    assert.equal(calls.relaySend.length, 0, dbMode);
  }
}));

test('중계 서버가 장애 수신자를 모름(예전 서버·OPS_TO 미등록): 보내지 않고 relay_not_ready로 기록 — 접수 담당 번호로 새지 않음', () => withEnv(ON, async () => {
  const { db, calls } = mock({ relay: { ops: false, send: 'ok' } });
  assert.deepEqual(await sendOps({ kind: 'error', where: 'AI 호출' }), { state: 'failed', record: 'ok', reason: 'relay_not_ready' });
  assert.equal(calls.relaySend.length, 0);
  assert.equal(db.rows[0].fail_reason, 'relay_not_ready');
}));

test('발송 실패·시간 초과·거절: 다시 보내지 않음(1번만), 사유는 정해진 코드로 기록', () => withEnv(ON, async () => {
  for (const [send, state, reason] of [['fail', 'unknown', 'http_5xx'], ['timeout', 'unknown', 'timeout'], ['reject', 'failed', 'rejected']]) {
    const { db, calls } = mock({ relay: { ops: true, send } });
    const r = await sendOps({ kind: 'error', where: '서버 예외' });
    assert.equal(calls.relaySend.length, 1, send);
    assert.deepEqual([r.state, r.record, r.reason], [state, 'ok', reason], send);
    assert.deepEqual([db.rows[0].send_state, db.rows[0].fail_reason], [state, reason]);
  }
}));

test('결과 기록 확인: 바뀐 행이 1이 아니거나 DB가 안 되면 record=fail — 사업자 접수(accepted)와 따로 보여 줌', () => withEnv(ON, async () => {
  for (const settleMode of ['zero', 'down']) {
    mock({ settleMode });
    assert.deepEqual(await sendOps({ kind: 'error', where: 'AI 호출' }), { state: 'accepted', record: 'fail' }, settleMode);
  }
}));

test('접수 문자 실패(sms)는 즉시 알리지 않음, 알 수 없는 종류도 무시, 알 수 없는 경로는 other', () => withEnv(ON, async () => {
  const { calls } = mock();
  await alertFailure('sms', { where: '챗봇 접수', reason: 'balance_low' });
  await sendOps({ kind: 'whatever', where: 'x' });
  assert.equal(calls.relaySend.length + calls.rpc.length, 0);
  assert.equal(placeCode('AI 호출 010-0000-0199'), 'other');
  assert.equal(reasonCode({ state: 'failed', reason: '3104 손님 이름 홍길동' }), 'rejected');   // 원문은 남기지 않음
}));

test('부르는 곳의 경로 문구는 모두 허용 코드에 있음(other로 빠지는 경로 없음)', () => {
  const root = path.join(__dirname, '..');
  const files = ['api/chat.js', 'api/notify.js', 'src/chat/inquiry-flow.js', 'src/chat/multi-site-flow.js', 'src/notification/lead.js'];
  const wheres = [];
  for (const f of files) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/alertFailure\(\s*'(error|store)'\s*,\s*\{\s*where\s*:\s*'([^']+)'/g)) wheres.push(m[2]);
  assert.ok(wheres.length >= 8, wheres.join(','));
  for (const w of wheres) assert.notEqual(placeCode(w), 'other', w);
});

// Vercel 요청 문맥 흉내(@vercel/functions waitUntil이 읽는 것과 같은 자리)
const CTX = Symbol.for('@vercel/request-context');
function fakeVercel() {
  const waited = [];
  globalThis[CTX] = { get: () => ({ waitUntil: (p) => waited.push(p) }) };
  return waited;
}

test('Vercel: 손님 응답은 1.5초까지만 기다리고(pending — 성공 아님), 남은 기록·발송은 waitUntil에 맡겨 끝까지 실행', () => withEnv(ON, async () => {
  const waited = fakeVercel();
  try {
    const { db, calls } = mock({ delay: 2500 });
    const t = Date.now();
    const r = await alertFailure('error', { where: 'AI 호출' });
    assert.ok(Date.now() - t < 2200, String(Date.now() - t));
    assert.deepEqual(r, { state: 'pending', record: 'pending', background: true });
    assert.equal(waited.length, 1, 'waitUntil에 등록');
    const done = await waited[0];   // Vercel이 응답 뒤에 기다려 주는 작업
    assert.deepEqual(done, { state: 'accepted', record: 'ok' });
    assert.equal(calls.relaySend.length, 1);
    assert.equal(db.rows[0].send_state, 'accepted');
  } finally { delete globalThis[CTX]; }
}));

test('Vercel: 빨리 끝나면 실제 결과를 그대로 돌려줌 / waitUntil이 없는 곳(로컬)은 끝까지 기다림', () => withEnv(ON, async () => {
  const waited = fakeVercel();
  try {
    mock();
    assert.deepEqual(await alertFailure('error', { where: 'AI 호출' }), { state: 'accepted', record: 'ok' });
    assert.equal(waited.length, 1);
  } finally { delete globalThis[CTX]; }
  mock({ delay: 1700 });
  assert.deepEqual(await alertFailure('store', { where: '간편 견적 접수' }), { state: 'accepted', record: 'ok' });
}));

test('선점·결과 응답 엄격 검증: 정확한 타입·한 행만 믿음 — 어긋나면 보내지 않거나 record=fail', () => withEnv(ON, async () => {
  const bad = [[{ id: '1', claimed: true, send_state: 'sending' }], [{ id: 1, claimed: 'true', send_state: 'sending' }], [{ id: 1, claimed: true, send_state: 'sent' }],
    [{ id: 0, claimed: true, send_state: 'sending' }], [{ id: 1, claimed: true, send_state: 'sending' }, { id: 2, claimed: true, send_state: 'sending' }], { id: 1, claimed: true, send_state: 'sending' }, [null]];
  for (const data of bad) {
    const calls = { relaySend: [] };
    global.fetch = async (url, opt = {}) => {
      const u = String(url);
      if (u.endsWith('/ops_alert_claim')) return { ok: true, status: 200, json: async () => data };
      if (u.endsWith('/v1/send')) { calls.relaySend.push(1); return { ok: true, status: 200, json: async () => ({}) }; }
      return { ok: true, status: 200, json: async () => ({ ok: true, ops: true }) };
    };
    assert.equal((await sendOps({ kind: 'error', where: 'AI 호출' })).state, 'not_claimed', JSON.stringify(data));
    assert.equal(calls.relaySend.length, 0);
  }
  for (const sd of ['1', true, [1], 2]) {
    const db = fakeDb();
    mock({ db });
    const prev = global.fetch;
    global.fetch = async (url, opt) => (String(url).endsWith('/ops_alert_settle') ? { ok: true, status: 200, json: async () => sd } : prev(url, opt));
    assert.deepEqual(await sendOps({ kind: 'error', where: 'AI 호출' }), { state: 'accepted', record: 'fail' }, JSON.stringify(sd));
  }
  for (const data of [[{ id: null, claimed: false, send_state: null }], [{ id: null, claimed: false, send_state: null, fail_count: '0' }], [{ id: 5, claimed: true, send_state: 'sending', fail_count: -1 }]]) {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => data });
    assert.deepEqual(await leadFailDigest(), { ok: false }, JSON.stringify(data));
  }
}));

test('접수 문자 실패 요약: 3건 → 1통, 같은 1시간 안 다시(동시 Cron 포함) 0통, 상한·거절된 요약의 건수는 다음 요약에 포함, 접수된 요약 뒤엔 새 건만', () => withEnv(ON, async () => {
  const db = fakeDb();
  let { calls } = mock({ db });
  db.notices.push({ at: db.now() - 3 * MIN }, { at: db.now() - 2 * MIN }, { at: db.now() - MIN });
  const [a, b] = await Promise.all([leadFailDigest(), leadFailDigest()]);
  assert.deepEqual([a.count, a.state, a.record], [3, 'accepted', 'ok']);
  assert.equal(b.state, 'none');
  assert.match(calls.relaySend[0].text, /^\[챗봇 장애\] 직원 접수 문자 실패·불명 3건\n/);
  db.notices.push({ at: db.now() + 1 });   // 집계 뒤 생긴 실패
  db.tick(HOUR + MIN);
  ({ calls } = mock({ db, relay: { ops: true, send: 'reject' } }));
  const c = await leadFailDigest();
  assert.deepEqual([c.count, c.state], [1, 'failed']);   // 새 1건만(앞 3건은 접수된 요약에 포함)
  db.notices.push({ at: db.now() + 1 });
  db.tick(2 * MIN);
  ({ calls } = mock({ db }));
  assert.equal((await leadFailDigest()).state, 'none', '거절 요약 뒤 30분 안은 다시 안 만듦(상한 소모 방지)');
  db.tick(29 * MIN);
  const d = await leadFailDigest();   // 거절된 요약에 든 건은 다시 셈 → 1 + 새 1 = 2건
  assert.deepEqual([d.count, d.state], [2, 'accepted']);
  db.tick(HOUR + MIN);
  db.notices.forEach((x) => { x.at = db.now(); });   // 재확인·3일 미확인 처리로 updated_at만 바뀜 → 다시 세지 않음
  assert.deepEqual(await leadFailDigest(), { ok: true, count: 0, state: 'none' });
  db.notices.push({ at: db.now() - 5 * MIN });   // 늦게 커밋돼 과거 시각으로 보이는 변경도 다음 요약에 잡힘
  db.tick(MIN);
  assert.equal((await leadFailDigest()).count, 1);
}));

test('직접 모드(중계 없음): OPS_ALERT_TO로만 — 접수 담당 번호로 보내지 않고, OPS_ALERT_TO가 없으면 보내지 않음', () => withEnv({
  OPS_ALERT: 'sms', SMS_RELAY_URL: undefined, SMS_RELAY_TOKEN: undefined, SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', OPS_ALERT_TO: '010-0000-0970',
}, async () => {
  let { calls } = mock();
  await sendOps({ kind: 'error', where: 'AI 호출' });
  assert.equal(calls.solapi[0].to, '01000000970');
  delete process.env.OPS_ALERT_TO;
  ({ calls } = mock());
  assert.equal((await sendOps({ kind: 'error', where: 'AI 호출' })).reason, 'relay_not_ready');
  assert.equal(calls.solapi.length, 0);
}));

test('접수 문자 실패 요약: 장애 문자 꺼짐(기록만)·상한이어도 5분 점검마다 행이 쌓이지 않음 — 1시간에 1행, 그 건수는 다음 요약에 다시 셈', () => withEnv({ OPS_ALERT: undefined }, async () => {
  const db = fakeDb();
  mock({ db });
  db.notices.push({ at: db.now() - MIN }, { at: db.now() - MIN });
  assert.deepEqual(await leadFailDigest(), { ok: true, count: 2, state: 'recorded', record: 'ok' });
  for (let i = 0; i < 11; i++) { db.tick(5 * MIN); assert.equal((await leadFailDigest()).state, 'none'); }
  assert.equal(db.rows.length, 1, '1시간 동안 기록만 1행');
  db.tick(6 * MIN);
  assert.deepEqual(await leadFailDigest(), { ok: true, count: 2, state: 'recorded', record: 'ok' });
}));

test('접수 알림 지연 경보(C8, 보드 chat_outbox_stale_claim): 0건 행 없음, 선점 1통·결과 기록, 1시간 안 재선점 없음, 이상 응답은 안 보냄', () => withEnv(ON, async () => {
  const { db, calls } = mock();
  const base = global.fetch;
  let reply = [], sent = [];
  global.fetch = async (url, opt) => {
    if (String(url).endsWith('/chat_outbox_stale_claim')) { sent.push(JSON.parse(opt.body)); return { ok: true, status: 200, json: async () => reply }; }
    return base(url, opt);
  };
  assert.deepEqual(await outboxStaleAlert(), { ok: true, count: 0, state: 'none' });
  assert.equal(sent[0].p_send, true);
  db.rows.push({ id: 900, group_key: 'outbox_stale', kind: 'outbox_stale', place: 'cron', send_state: 'sending', hit_count: 1, at: db.now() });
  reply = [{ claimed: true, send_state: 'sending', id: 900, pending_old: 4, claimed_old: 1, held: 1 }];
  const a = await outboxStaleAlert();
  assert.deepEqual([a.count, a.state, a.record], [6, 'accepted', 'ok']);
  assert.equal(calls.relaySend.length, 1);
  assert.equal(calls.relaySend[0].text, '[챗봇 장애] 접수 알림 처리 지연 6건\nhttps://board.test/index.html?chat=all');
  assert.equal(db.rows.find((r) => r.id === 900).send_state, 'accepted');
  reply = [{ claimed: false, send_state: 'accepted', id: 900, pending_old: 6, claimed_old: 0, held: 0 }];
  assert.equal((await outboxStaleAlert()).state, 'duplicate');
  for (const bad of [[{ claimed: true, send_state: 'sending', id: 901, pending_old: -1, claimed_old: 0, held: 0 }], [{ claimed: true, send_state: 'odd', id: 901, pending_old: 1, claimed_old: 0, held: 0 }], [{}, {}]]) {
    reply = bad; assert.deepEqual(await outboxStaleAlert(), { ok: false }, JSON.stringify(bad));
  }
  assert.equal(calls.relaySend.length, 1, '두 번째·이상 응답은 보내지 않음');
}));
