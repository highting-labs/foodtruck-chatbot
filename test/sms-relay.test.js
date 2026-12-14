// #264 직원 문자 중계 서버(ops/sms-relay) + 챗봇 중계 모드 — 실제 발송 없음(솔라피 fetch 모의). 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const TOKEN = 'a'.repeat(64);
Object.assign(process.env, { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_TO: '010-0000-0950', RELAY_TOKEN: TOKEN, MAX_PER_HOUR: '3' });
const { server } = require('../ops/sms-relay/server.js');
for (const k of ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER', 'STAFF_TO', 'RELAY_TOKEN', 'MAX_PER_HOUR']) delete process.env[k];

// 솔라피 쪽 fetch만 모의(중계 서버로 가는 요청은 http 모듈 — 모의 대상 아님)
const upstream = [];
let listBody; // 결과 조회 응답 바꿔 보기(기본: 정상 목록)
const realFetch = global.fetch;
global.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.solapi.com/messages/v4/send')) {
    upstream.push(JSON.parse(opt.body));
    return { ok: true, status: 200, json: async () => ({ messageId: 'M4V20261209TEST0001', statusCode: '2000', to: '01000000950', from: '0200000000' }) };
  }
  if (u.startsWith('https://api.solapi.com/messages/v4/list')) {
    upstream.push({ list: u });
    const body = listBody !== undefined ? listBody : { messageList: { M4V20261209TEST0001: { statusCode: '4000', status: 'COMPLETE', type: 'LMS', to: '01000000950', text: '본문' } } };
    return { ok: true, status: 200, json: async () => body };
  }
  return realFetch(url, opt);
};

let base;
test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = 'http://127.0.0.1:' + server.address().port; r(); })));
test.after(() => new Promise((r) => server.close(r)));

function call(method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('중계: 토큰 없거나 틀리면 401, 솔라피 호출 없음', async () => {
  const n = upstream.length;
  assert.equal((await call('POST', '/v1/send', { body: { message: { type: 'SMS', text: 'x' } } })).status, 401);
  assert.equal((await call('POST', '/v1/send', { token: 'b'.repeat(64), body: { message: { type: 'SMS', text: 'x' } } })).status, 401);
  assert.equal(upstream.length, n);
  assert.equal((await call('GET', '/health')).status, 200);
});

test('중계: 요청의 번호는 무시하고 서버 설정 번호로만 보냄, 응답에 번호 없음', async () => {
  const r = await call('POST', '/v1/send', { token: TOKEN, body: { message: { to: '01000000999', from: '01000000998', type: 'LMS', subject: '푸드트럭 상담', text: '[푸드트럭] 신규 상담' } } });
  assert.equal(r.status, 200);
  assert.equal(r.body.messageId, 'M4V20261209TEST0001');
  assert.equal(r.body.to, undefined);
  const m = upstream.at(-1).message;
  assert.equal(m.to, '01000000950');
  assert.equal(m.from, '0200000000');
  assert.equal(m.type, 'LMS');
});

test('중계: 글자 수는 같고 바이트 수가 다른 토큰(비ASCII)도 예외 없이 401(GPT 검수 7543023799)', async () => {
  const before = upstream.length;
  const r = await call('POST', '/v1/send', { token: 'a'.repeat(63) + 'é', body: { message: { type: 'SMS', text: 'x' } } });
  assert.equal(r.status, 401);
  assert.equal(upstream.length, before);
  assert.equal((await call('GET', '/health')).status, 200, '서버는 계속 살아 있음');
});

test('중계: 잘못된 본문·종류는 400', async () => {
  assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: 'not json' })).status, 400);
  assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'ATA', text: 'x' } } })).status, 400);
});

test('중계: 결과 조회는 messageIds[]로 전달하고 번호·본문은 빼고 돌려줌', async () => {
  const r = await call('GET', '/v1/list?messageIds[]=M4V20261209TEST0001', { token: TOKEN });
  assert.equal(r.status, 200);
  const m = r.body.messageList.M4V20261209TEST0001;
  assert.equal(m.statusCode, '4000');
  assert.equal(m.to, undefined);
  assert.equal(m.text, undefined);
  assert.match(upstream.at(-1).list, /messageIds%5B%5D=M4V20261209TEST0001/);
});

test('중계: 솔라피 목록이 없거나 모양이 틀리면 502(정상 빈 목록으로 바꾸지 않음), 정상 빈 목록은 200', async () => {
  try {
    for (const bad of [{}, { messageList: null }, { messageList: [] }, { messageList: 'x' }]) {
      listBody = bad;
      assert.equal((await call('GET', '/v1/list?messageIds[]=M4V20261209TEST0001', { token: TOKEN })).status, 502, JSON.stringify(bad));
    }
    listBody = { messageList: {} };
    const ok = await call('GET', '/v1/list?messageIds[]=M4V20261209TEST0001', { token: TOKEN });
    assert.deepEqual([ok.status, ok.body.messageList], [200, {}]);
  } finally { listBody = undefined; }
});

test('중계: 시간당 한도를 넘으면 429(솔라피 호출 없음)', async () => {
  // 한도 3 — 앞 시험에서 1건 보냄
  for (let i = 0; i < 2; i++) assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: 'x' } } })).status, 200);
  const n = upstream.length;
  assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: 'x' } } })).status, 429);
  assert.equal(upstream.length, n);
});

test('챗봇 중계 모드: 솔라피 키·담당자 번호 없이 중계 주소로 보내고 결과도 중계로 조회', async () => {
  const keep = { ...process.env };
  for (const k of ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER', 'STAFF_ALERT_TO', 'STAFF_NOTIFY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'CHAT_LOG_KEY']) delete process.env[k];
  // 선점이 확인돼야 보냄(GPT 검수 7543023799) → 보드 DB 선점·기록 함수 모의
  Object.assign(process.env, { SMS_RELAY_URL: 'https://relay.test/', SMS_RELAY_TOKEN: TOKEN, BOARD_URL: 'https://board.test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key' });
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    if (String(url).endsWith('/rpc/staff_notice_claim')) return { ok: true, status: 200, json: async () => body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: 'sending', message_id: null })) };
    if (String(url).endsWith('/rpc/staff_notice_settle')) return { ok: true, status: 200, json: async () => 1 };
    calls.push({ url: String(url), auth: opt.headers && opt.headers.Authorization, body });
    if (String(url).startsWith('https://relay.test/v1/send')) return { ok: true, status: 200, json: async () => ({ messageId: 'M4V20261209TEST0002', statusCode: '2000' }) };
    if (String(url).startsWith('https://relay.test/v1/list')) return { ok: true, status: 200, json: async () => ({ messageList: { M4V20261209TEST0002: { statusCode: '4000' } } }) };
    throw new Error('unexpected ' + url);
  };
  try {
    const { buildNotice, sendStaffNotice, staffNoticeMode } = require('../src/notification/staff-notice.js');
    const { lookupStatus, solapiConfigured } = require('../src/notification/solapi.js');
    assert.equal(staffNoticeMode(), 'sms');
    assert.equal(solapiConfigured(), true);
    const n = buildNotice({ kind: 'new', sessionId: 'sess-relay-1', date: '2026-12-24', text: '강남 행사', menu: '베이직세트 200잔' });
    const r = await sendStaffNotice(n);
    assert.equal(r.state, 'accepted');
    const sent = calls.find((c) => c.url === 'https://relay.test/v1/send');
    assert.equal(sent.auth, 'Bearer ' + TOKEN);
    assert.equal(sent.body.message.to, undefined);
    assert.ok(!calls.some((c) => c.url.startsWith('https://api.solapi.com')));
    const st = await lookupStatus(['M4V20261209TEST0002']);
    assert.equal(st.ok, true);
    assert.equal(st.list.M4V20261209TEST0002.state, 'delivered');
  } finally {
    global.fetch = prev;
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test('챗봇: 중계 주소가 https가 아니면 중계 모드 아님', () => {
  const { relay } = require('../src/notification/solapi.js');
  process.env.SMS_RELAY_URL = 'http://1.2.3.4'; process.env.SMS_RELAY_TOKEN = TOKEN;
  try { assert.equal(relay(), null); } finally { delete process.env.SMS_RELAY_URL; delete process.env.SMS_RELAY_TOKEN; }
});

test('#287 중계: OPS_TO가 없으면 장애 문자(purpose ops)는 거절하고 접수 담당 번호로 보내지 않음, /health는 ops:false, 모르는 purpose는 400', async () => {
  const before = upstream.length;
  const r = await call('POST', '/v1/send', { token: TOKEN, body: { message: { purpose: 'ops', type: 'SMS', text: '[챗봇 장애] 손님에게 오류 답' } } });
  assert.deepEqual([r.status, r.body.errorCode], [400, 'OpsRecipientMissing']);
  assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: { message: { purpose: 'staff2', type: 'SMS', text: 'x' } } })).status, 400);
  assert.equal(upstream.length, before);
  assert.deepEqual((await call('GET', '/health')).body, { ok: true, ops: false });
});
