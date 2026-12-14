// #287 중계 서버의 개발자 장애 문자 경로(OPS_TO 등록된 경우) — 실제 발송 없음(솔라피 fetch 모의). 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOKEN = 'a'.repeat(64);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ops-'));
const STATE = path.join(DIR, 'ops-sent.json');
const ENV = { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_TO: '010-0000-0950', OPS_TO: '010-0000-0970', RELAY_TOKEN: TOKEN, MAX_PER_HOUR: '3', MAX_OPS_PER_HOUR: '2', MAX_OPS_PER_DAY: '3', OPS_STATE_FILE: STATE };
// 서버 모듈을 새로 읽음(재시작 흉내) — 환경변수는 읽은 뒤 지움
function load(env = ENV) {
  Object.assign(process.env, env);
  delete require.cache[require.resolve('../ops/sms-relay/server.js')];
  const m = require('../ops/sms-relay/server.js');
  for (const k of Object.keys(ENV)) delete process.env[k];
  return m.server;
}
let server = load();

const upstream = [];
const realFetch = global.fetch;
global.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('https://api.solapi.com/messages/v4/send')) {
    upstream.push(JSON.parse(opt.body).message);
    return { ok: true, status: 200, json: async () => ({ messageId: 'M4V20261214OPS0' + upstream.length, statusCode: '2000', to: 'x', from: 'y' }) };
  }
  return realFetch(url, opt);
};
let base;
test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = 'http://127.0.0.1:' + server.address().port; r(); })));
test.after(() => new Promise((r) => server.close(r)).then(() => fs.rmSync(DIR, { recursive: true, force: true })));
// 실행 중인 서버를 새로 읽은 서버로 바꿈
async function restart(env) {
  await new Promise((r) => server.close(r));
  server = load(env);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => { base = 'http://127.0.0.1:' + server.address().port; r(); }));
}
function call(method, path, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const ops = (text = '[챗봇 장애] 손님에게 오류 답', extra = {}) => call('POST', '/v1/send', { token: TOKEN, body: { message: { purpose: 'ops', type: 'SMS', text, ...extra } } });

test('#287 중계: /health는 ops:true(번호는 알려 주지 않음)', async () => {
  const r = await call('GET', '/health');
  assert.deepEqual(r.body, { ok: true, ops: true });
  assert.ok(!JSON.stringify(r.body).includes('0970'));
});

test('#287 중계: 장애 문자는 OPS_TO로만 — 요청의 번호는 무시, 손님 접수 문자는 STAFF_TO 그대로', async () => {
  const a = await ops('[챗봇 장애] 손님에게 오류 답', { to: '01000000999' });
  assert.equal(a.status, 200);
  assert.equal(upstream.at(-1).to, '01000000970');
  const b = await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: '[푸드트럭] 신규 상담' } } });
  assert.equal(b.status, 200);
  assert.equal(upstream.at(-1).to, '01000000950');
});

test('#287 중계: 장애 문자 시간당 상한은 따로 — 장애가 몰려도 손님 접수 문자는 막히지 않음', async () => {
  assert.equal((await ops()).status, 200);   // 앞 시험 1통 + 이번 1통 = 상한 2
  assert.equal((await ops()).status, 429);
  const staff = await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: '[푸드트럭] 신규 상담' } } });
  assert.equal(staff.status, 200);
});

test('#287 중계: 재시작해도 장애 문자 상한 유지(기록 파일), 24시간 상한(MAX_OPS_PER_DAY)', async () => {
  assert.equal(JSON.parse(fs.readFileSync(STATE, 'utf8')).length, 2, '보낸 2통이 파일에 남음');
  await restart();
  assert.equal((await ops()).status, 429, '재시작 뒤에도 시간당 상한(2) 유지');
  // 1시간 넘게 지난 기록 2개로 바꿈 → 시간 상한은 풀리고 하루 상한(3)만 남음
  const old = Date.now() - 2 * 3600 * 1000;
  fs.writeFileSync(STATE, JSON.stringify([old, old + 1]));
  await restart();
  assert.equal((await ops()).status, 200);
  assert.equal((await ops()).status, 429, '하루 3통 상한');
  assert.equal(JSON.parse(fs.readFileSync(STATE, 'utf8')).length, 3);
});

test('#287 중계: 기록 파일이 없거나 저장이 안 되면 장애 문자를 보내지 않음(health ops:false / 503) — 손님 접수 문자는 그대로', async () => {
  await restart({ ...ENV, OPS_STATE_FILE: '' });
  assert.deepEqual((await call('GET', '/health')).body, { ok: true, ops: false });
  assert.equal((await ops()).status, 400);
  const n = upstream.length;
  await restart({ ...ENV, OPS_STATE_FILE: path.join(DIR, 'no-such-dir', 'x.json') });
  assert.equal((await ops()).status, 503);
  assert.equal(upstream.length, n, '사업자 호출 없음');
  const staff = await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: '[푸드트럭] 신규 상담' } } });
  assert.equal(staff.status, 200);
});

test('#287 중계: 기록 파일 손상·읽기 실패는 처음 시작과 구분 — 장애 문자 중단(health ops:false), 손님 접수 문자는 그대로 / 파일 없음은 정상 시작', async () => {
  for (const bad of ['{not json', '[1,"x"]', '{"a":1}']) {
    fs.writeFileSync(STATE, bad);
    await restart();
    assert.deepEqual((await call('GET', '/health')).body, { ok: true, ops: false }, bad);
    const n = upstream.length;
    assert.equal((await ops()).status, 400, bad);
    assert.equal(upstream.length, n);
    assert.equal(fs.readFileSync(STATE, 'utf8'), bad, '손상 파일을 덮어쓰지 않음(확인용으로 남김)');
    assert.equal((await call('POST', '/v1/send', { token: TOKEN, body: { message: { type: 'SMS', text: '[푸드트럭] 신규 상담' } } })).status, 200);
  }
  await restart({ ...ENV, OPS_STATE_FILE: DIR });   // 디렉터리 = 읽기 실패(ENOENT 아님)
  assert.equal((await call('GET', '/health')).body.ops, false);
  fs.rmSync(STATE);
  await restart();
  assert.equal((await call('GET', '/health')).body.ops, true, '파일 없음 = 처음 시작');
  assert.equal((await ops()).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(STATE, 'utf8')).length, 1);
});
