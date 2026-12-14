// #287 개발자용 장애 알림(Slack 없음, 손님 접수 문자와 분리) — 실제 발송·DB 없음(fetch 모의). 번호는 가짜(010-0000-0xxx)
// 보드 DB 함수(ops_alert_claim 등)의 중복·상한 규칙은 아래 가짜 DB가 흉내 냄 — SQL 자체는 보드 시험 DB에서 따로 검증(docs/integrations/ops-alerts.sql)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', BOARD_URL: 'https://board.test',
  SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',   // 웹훅이 있어도 장애 알림은 Slack으로 가지 않아야 함
  SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(40), STAFF_ALERT_TO: '010-0000-0901',
});
const { alertFailure } = require('../src/notification/slack-alert.js');
const { sendOps, leadFailDigest, safePlace } = require('../src/notification/ops-alert.js');

const HOUR = 3600e3, TEN = 600e3;
// 가짜 보드 DB: alert_key 하나에 한 행, 새 장애는 최근 1시간 6건·24시간 20건 넘으면 suppressed
function fakeDb() {
  const rows = new Map();
  let clock = 0;
  return {
    rows, setClock: (t) => { clock = t; },
    claim(b) {
      const had = rows.get(b.p_alert_key);
      if (had) { had.hit_count++; return [{ alert_key: had.alert_key, claimed: false, send_state: had.send_state }]; }
      const live = [...rows.values()].filter((r) => ['sending', 'accepted', 'failed', 'unknown'].includes(r.send_state));
      let st = 'sending', note = null;
      if (!b.p_send) { st = 'recorded'; note = b.p_note || 'ops_off'; }
      else if (live.filter((r) => r.at > clock - HOUR).length >= 6) { st = 'suppressed'; note = 'hour_cap'; }
      else if (live.filter((r) => r.at > clock - 24 * HOUR).length >= 20) { st = 'suppressed'; note = 'day_cap'; }
      rows.set(b.p_alert_key, { alert_key: b.p_alert_key, kind: b.p_kind, place: b.p_place, send_state: st, note, hit_count: 1, at: clock, lead_fail_count: b.p_lead_fail_count });
      return [{ alert_key: b.p_alert_key, claimed: true, send_state: st }];
    },
    settle(b) { const r = rows.get(b.p_alert_key); if (r && r.send_state === 'sending') { r.send_state = b.p_state; r.fail_reason = b.p_fail_reason; return 1; } return 0; },
  };
}

// 모의 fetch: 보드 DB·중계 서버·Slack. relay: { ops: 중계 서버가 OPS_TO를 가졌는지, send: 'ok'|'fail'|'timeout' }
function mock({ db = fakeDb(), dbDown = false, relay = { ops: true, send: 'ok' }, leadFail = 0 } = {}) {
  const calls = { relaySend: [], slack: [], solapi: [], health: 0 };
  const json = (v, s = 200) => ({ ok: s === 200, status: s, json: async () => v });
  global.fetch = async (url, opt = {}) => {
    const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/rpc/')) {
      if (dbDown) throw Object.assign(new Error('down'), { name: 'TimeoutError' });
      if (u.endsWith('/ops_alert_claim')) return json(db.claim(b));
      if (u.endsWith('/ops_alert_settle')) return json(db.settle(b));
      if (u.endsWith('/ops_lead_fail_count')) return json([{ fail_count: leadFail, since: '2026-12-14T00:00:00Z' }]);
    }
    if (u === 'https://relay.test/health') { calls.health++; return json({ ok: true, ops: relay.ops }); }
    if (u === 'https://relay.test/v1/send') {
      calls.relaySend.push(b.message);
      if (relay.send === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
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
const T0 = Date.parse('2026-12-14T01:00:00Z');

test('T1 장애 문자 꺼짐(OPS_ALERT 없음): Slack 웹훅이 있어도 Slack·문자 없이 보드 기록만(recorded)', () => withEnv({ OPS_ALERT: undefined }, async () => {
  const { db, calls } = mock();
  const r = await alertFailure('error', { where: 'AI 호출', reason: '오류 010-0000-0199', sessionId: 'sid-secret', summary: '손님 글' });
  assert.equal(r.state, 'recorded');
  assert.equal(calls.slack.length + calls.relaySend.length + calls.solapi.length, 0);
  const row = [...db.rows.values()][0];
  assert.deepEqual([row.kind, row.place, row.send_state, row.note], ['error', 'AI 호출', 'recorded', 'ops_off']);
}));

test('T2 장애 문자 켜짐: 개발자용(purpose ops)으로 1통 — 수신 번호는 요청에 없음, 손님 번호·상담 id·오류 원문 없음, 결과 기록', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { db, calls } = mock();
  const r = await sendOps({ kind: 'error', place: 'AI 호출', now: T0 });
  assert.equal(r.state, 'accepted');
  assert.equal(calls.slack.length, 0);
  assert.equal(calls.relaySend.length, 1);
  const m = calls.relaySend[0];
  assert.equal(m.purpose, 'ops');
  assert.ok(!('to' in m) && !('from' in m), '수신·발신 번호는 중계 서버가 정함');
  assert.equal(m.text, '[챗봇 장애] 손님에게 오류 답\n경로: AI 호출\nhttps://board.test/index.html?chat=all');
  assert.equal([...db.rows.values()][0].send_state, 'accepted');
}));

test('T3·T4 같은 장애는 인스턴스가 여러 개여도 10분에 1통(공유 DB 선점), 다음 10분 구간엔 1통 더', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { db, calls } = mock();
  db.setClock(T0);
  const res = await Promise.all([1, 2, 3, 4, 5].map(() => sendOps({ kind: 'store', place: '간편 견적 접수', now: T0 + 1000 })));
  assert.equal(calls.relaySend.length, 1);
  assert.equal(res.filter((r) => r.state === 'duplicate').length, 4);
  assert.equal([...db.rows.values()][0].hit_count, 5);
  db.setClock(T0 + TEN);
  await sendOps({ kind: 'store', place: '간편 견적 접수', now: T0 + TEN + 1000 });
  assert.equal(calls.relaySend.length, 2);
}));

test('T5 전체 상한: 서로 다른 장애가 1시간에 7건이면 6통만, 7번째는 suppressed(보드에 남음)', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { db, calls } = mock();
  db.setClock(T0);
  const places = ['AI 호출', '서버 예외', '도구 반복 끝', '다회 행사 접수', '간편 견적 접수', '챗봇 접수', 'AI 호출(문의 유형)'];
  const out = [];
  for (const p of places) out.push(await sendOps({ kind: 'error', place: p, now: T0 }));
  assert.equal(calls.relaySend.length, 6);
  assert.equal(out[6].state, 'suppressed');
  assert.equal([...db.rows.values()].find((r) => r.place === 'AI 호출(문의 유형)').note, 'hour_cap');
}));

test('T6 중계 서버가 장애 수신자를 모름(예전 중계 서버·OPS_TO 미등록): 보내지 않고 실패로 기록 — 접수 담당 번호로 새지 않음', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { db, calls } = mock({ relay: { ops: false, send: 'ok' } });
  const r = await sendOps({ kind: 'error', place: 'AI 호출', now: T0 });
  assert.deepEqual([r.state, r.reason], ['failed', 'relay_not_ready']);
  assert.equal(calls.relaySend.length, 0);
  assert.equal([...db.rows.values()][0].fail_reason, 'relay_not_ready');
}));

test('T7 발송 실패·시간 초과: 다시 보내지 않음(1번만 호출), 결과는 기록', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  for (const send of ['fail', 'timeout']) {
    const { db, calls } = mock({ relay: { ops: true, send } });
    const r = await sendOps({ kind: 'error', place: '서버 예외', now: T0 });
    assert.equal(calls.relaySend.length, 1, send);
    assert.equal(r.state, 'unknown', send);   // 중계 500·시간 초과는 나갔는지 모름 → 재시도 안 함
    assert.equal([...db.rows.values()][0].send_state, 'unknown');
  }
}));

test('T8 보드 DB 장애: 이 인스턴스 안에서만 10분 1통·1시간 3통으로 막고 보냄', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { calls } = mock({ dbDown: true });
  const t = T0 + 100 * HOUR;   // 다른 시험의 인스턴스 안 기록과 겹치지 않는 시각
  await sendOps({ kind: 'error', place: 'AI 호출', now: t });
  const again = await sendOps({ kind: 'error', place: 'AI 호출', now: t + 1000 });
  assert.equal(again.state, 'throttled');
  for (const p of ['서버 예외', '도구 반복 끝', '다회 행사 접수']) await sendOps({ kind: 'error', place: p, now: t + 2000 });
  assert.equal(calls.relaySend.length, 3);
}));

test('T9 접수 문자 실패(sms)는 즉시 알리지 않음, 알 수 없는 종류도 무시', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const { db, calls } = mock();
  await alertFailure('sms', { where: '챗봇 접수', reason: 'balance_low' });
  await sendOps({ kind: 'whatever', place: 'x', now: T0 });
  assert.equal(calls.relaySend.length + db.rows.size, 0);
}));

test('T10 정기 점검 요약: 실패·불명 3건이면 1통("3건"), 같은 1시간 안 다시 돌아도 0통, 0건이면 안 보냄', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  const db = fakeDb();
  let { calls } = mock({ db, leadFail: 3 });
  const a = await leadFailDigest(T0);
  assert.deepEqual([a.count, a.state], [3, 'accepted']);
  assert.match(calls.relaySend[0].text, /^\[챗봇 장애\] 직원 접수 문자 실패·불명 3건\n/);
  ({ calls } = mock({ db, leadFail: 1 }));
  assert.equal((await leadFailDigest(T0 + 60e3)).state, 'duplicate');
  assert.equal(calls.relaySend.length, 0);
  ({ calls } = mock({ db, leadFail: 0 }));
  assert.deepEqual(await leadFailDigest(T0 + 2 * HOUR), { ok: true, count: 0 });
  assert.equal(calls.relaySend.length, 0);
}));

test('T11 개인정보: 경로 라벨의 숫자(전화·id)·기호는 빼고, 문자 길이는 SMS/LMS 판정 그대로', () => withEnv({ OPS_ALERT: 'sms' }, async () => {
  assert.equal(safePlace('AI 호출 010-0000-0199 <b>sid:abc123</b>'), 'AI 호출 bsidabcb');
  const { calls } = mock();
  await sendOps({ kind: 'error', place: '서버 예외 010-0000-0199', now: T0 });
  assert.ok(!/\d{4}/.test(calls.relaySend[0].text.replace('https://board.test', '')));
}));

test('T12 직접 모드(중계 없음): OPS_ALERT_TO로만 — 접수 담당 번호(STAFF_ALERT_TO)로 보내지 않고, OPS_ALERT_TO가 없으면 보내지 않음', () => withEnv({
  OPS_ALERT: 'sms', SMS_RELAY_URL: undefined, SMS_RELAY_TOKEN: undefined, SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', OPS_ALERT_TO: '010-0000-0970',
}, async () => {
  let { calls } = mock();
  await sendOps({ kind: 'error', place: 'AI 호출', now: T0 });
  assert.equal(calls.solapi.length, 1);
  assert.equal(calls.solapi[0].to, '01000000970');
  delete process.env.OPS_ALERT_TO;
  ({ calls } = mock());
  const r = await sendOps({ kind: 'error', place: 'AI 호출', now: T0 });
  assert.equal(r.reason, 'relay_not_ready');
  assert.equal(calls.solapi.length, 0);
}));
