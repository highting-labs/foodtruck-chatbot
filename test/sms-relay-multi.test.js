// 직원 문자 여러 명(STAFF_TO 쉼표 목록) — 첫 번호 결과만 챗봇에 돌려줘 기존 결과 추적 그대로, 나머지는 같이 보냄. 실제 발송 없음(솔라피 fetch 모의). 번호는 가짜(010-0000-09xx)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const TOKEN = 'c'.repeat(64);
Object.assign(process.env, { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_TO: '010-0000-0951, 01000000952 ,010-0000-0953', RELAY_TOKEN: TOKEN, MAX_PER_HOUR: '3' });
delete require.cache[require.resolve('../ops/sms-relay/server.js')];
const { server, parseStaff } = require('../ops/sms-relay/server.js');
for (const k of ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER', 'STAFF_TO', 'RELAY_TOKEN', 'MAX_PER_HOUR']) delete process.env[k];

const upstream = [];
let failTo = null;   // 이 번호로 가는 발송은 실패시킴
const realFetch = global.fetch;
global.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.solapi.com/messages/v4/send')) {
    const m = JSON.parse(opt.body).message;
    upstream.push(m);
    if (m.to === failTo) return { ok: false, status: 400, json: async () => ({ errorCode: 'ValidationError', errorMessage: 'bad', to: m.to }) };
    return { ok: true, status: 200, json: async () => ({ messageId: 'M4V' + m.to, statusCode: '2000', to: m.to, from: m.from }) };
  }
  return realFetch(url, opt);
};

let base;
test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = 'http://127.0.0.1:' + server.address().port; r(); })));
test.after(() => new Promise((r) => server.close(r)));

function call(body) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + '/v1/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body)); req.end();
  });
}
const msg = { message: { to: '01000000999', type: 'LMS', subject: '푸드트럭 상담', text: '[푸드트럭] 신규 상담' } };

test('번호 목록 읽기: 쉼표·공백·하이픈 허용, 잘못된 번호·중복 제외, 최대 5명', () => {
  assert.deepEqual(parseStaff('010-0000-0951, 01000000952 ,010-0000-0953'), ['01000000951', '01000000952', '01000000953']);
  assert.deepEqual(parseStaff('01000000951'), ['01000000951']);
  assert.deepEqual(parseStaff('01000000951,01000000951,12345,'), ['01000000951']);
  assert.deepEqual(parseStaff('01000000951,01000000952,01000000953,01000000954,01000000955,01000000956').length, 5);
  assert.deepEqual(parseStaff(''), []);
});

test('세 명에게 각각 보내고, 응답은 첫 번호 결과(번호 칸 없음) — 챗봇 결과 추적 그대로', async () => {
  upstream.length = 0;
  const r = await call(msg);
  assert.equal(r.status, 200);
  assert.equal(r.body.messageId, 'M4V01000000951');
  assert.equal(r.body.to, undefined);
  assert.deepEqual(upstream.map((m) => m.to).sort(), ['01000000951', '01000000952', '01000000953']);
  assert.ok(upstream.every((m) => m.from === '0200000000' && m.text === '[푸드트럭] 신규 상담' && m.type === 'LMS'));
});

test('두 번째 번호만 실패해도 첫 번호 결과로 성공 응답, 세 번째도 보냄', async () => {
  upstream.length = 0; failTo = '01000000952';
  const r = await call(msg);
  failTo = null;
  assert.equal(r.status, 200);
  assert.equal(r.body.messageId, 'M4V01000000951');
  assert.equal(upstream.length, 3);
});

test('첫 번호가 실패하면 그 실패를 그대로 돌려줌(보드에 직접 확인 표시), 나머지는 보냄', async () => {
  upstream.length = 0; failTo = '01000000951';
  const r = await call(msg);
  failTo = null;
  assert.equal(r.status, 400);
  assert.equal(r.body.errorCode, 'ValidationError');
  assert.equal(r.body.to, undefined);
  assert.equal(upstream.length, 3);
});

test('시간당 한도는 접수 건 단위(받는 사람 수로 곱하지 않음)', async () => {
  upstream.length = 0;
  // 앞 시험에서 3건 접수 → 한도 3 도달
  const r = await call(msg);
  assert.equal(r.status, 429);
  assert.equal(upstream.length, 0);
});
