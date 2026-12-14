// #287 중계 서버의 개발자 장애 문자 경로(OPS_TO 등록된 경우) — 실제 발송 없음(솔라피 fetch 모의). 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const TOKEN = 'a'.repeat(64);
Object.assign(process.env, { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_TO: '010-0000-0950', OPS_TO: '010-0000-0970', RELAY_TOKEN: TOKEN, MAX_PER_HOUR: '3', MAX_OPS_PER_HOUR: '2' });
const { server } = require('../ops/sms-relay/server.js');
for (const k of ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER', 'STAFF_TO', 'OPS_TO', 'RELAY_TOKEN', 'MAX_PER_HOUR', 'MAX_OPS_PER_HOUR']) delete process.env[k];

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
test.after(() => new Promise((r) => server.close(r)));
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
