// 견적 통합 개편 C1 — 자격 선발급·이어서 하기·새로 시작(M0 §1-2·§1-5·§2-2, 10장 C-2). 모의 보드만 씀(네트워크 없음)
const test = require('node:test');
const assert = require('node:assert');

process.env.HOME_QUOTE_V2 = '1';
process.env.RL_OFF = '1';
delete process.env.HOME_QUOTE_ORIGINS;

const rpc = require('../src/consult/board-rpc.js');
const start = require('../api/consult/start.js');
const current = require('../api/consult/current.js');
const revoke = require('../api/consult/revoke.js');
const { hashToken } = require('../src/consult/http.js');

// 모의 보드: chat_resume_* 와 chat_case_current 만
function mockBoard() {
  const resume = new Map();   // token_hash → { sid, state, revoked }
  const cases = new Map();    // case_id → { rev, quote, info }
  const calls = [];
  const fn = async (name, a) => {
    calls.push({ name, a });
    if (name === 'chat_resume_issue') {
      if ([...resume.values()].some((r) => r.sid === a.p_sid && r.state === 'active')) return { ok: true, data: [{ ok: false, error: 'exists', expires_at: null }] };
      resume.set(a.p_token_hash, { sid: a.p_sid, state: 'draft', revoked: false }); return { ok: true, data: [{ ok: true, error: null, expires_at: '2026-12-18T00:00:00Z' }] };
    }
    if (name === 'chat_resume_check') {
      const r = resume.get(a.p_token_hash);
      const valid = !!r && !r.revoked && r.sid === a.p_sid;
      return { ok: true, data: [{ valid, state: valid ? r.state : null, case_id: valid && r.state === 'active' ? r.sid : null }] };
    }
    if (name === 'chat_resume_revoke') { const r = resume.get(a.p_token_hash); if (r && r.sid === a.p_sid) r.revoked = true; return { ok: true, data: true }; }
    if (name === 'chat_case_current') { const c = cases.get(a.p_case_id); return { ok: true, data: c ? [c] : [] }; }
    return { ok: false };
  };
  return { fn, resume, cases, calls };
}

function call(handler, { method = 'GET', headers = {}, body, query } = {}) {
  return new Promise((resolve) => {
    const out = { status: 0, headers: {}, body: null };
    const res = {
      setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
      status(s) { out.status = s; return this; },
      json(b) { out.body = b; resolve(out); return this; },
      end() { resolve(out); return this; },
    };
    Promise.resolve(handler({ method, headers, body, query: query || {} }, res));
  });
}
const ORIGIN = { origin: 'https://foodtruckhouse.com' };

test('start: sid·token 발급, 보드에는 해시만 draft로', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const r = await call(start, { method: 'POST', headers: ORIGIN, body: {} });
    assert.strictEqual(r.status, 200);
    assert.match(r.body.sid, /^[0-9a-f-]{36}$/);
    assert.strictEqual(r.body.token.length, 43);
    assert.strictEqual(r.headers['cache-control'], 'no-store');
    const issued = b.calls.find((c) => c.name === 'chat_resume_issue').a;
    assert.strictEqual(issued.p_token_hash, hashToken(r.body.token));
    assert.ok(!JSON.stringify(b.calls).includes(r.body.token), '토큰 원문이 보드로 가면 안 됨');
  } finally { rpc.setRpc(prev); }
});

test('start 응답 유실 뒤 재호출: 다른 sid, 상담 행 없음', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const a = await call(start, { method: 'POST', headers: ORIGIN });
    const c = await call(start, { method: 'POST', headers: ORIGIN });
    assert.notStrictEqual(a.body.sid, c.body.sid);
    assert.strictEqual(b.cases.size, 0);
  } finally { rpc.setRpc(prev); }
});

test('출처: http·www·다른 출처는 403 origin_denied, 보드 호출 없음', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    for (const o of ['http://foodtruckhouse.com', 'https://www.foodtruckhouse.com', 'https://evil.example']) {
      const r = await call(start, { method: 'POST', headers: { origin: o } });
      assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'origin_denied');
    }
    assert.strictEqual(b.calls.length, 0);
  } finally { rpc.setRpc(prev); }
});

test('기능 스위치가 꺼지면 404', async () => {
  process.env.HOME_QUOTE_V2 = '0';
  try { const r = await call(start, { method: 'POST', headers: ORIGIN }); assert.strictEqual(r.status, 404); }
  finally { process.env.HOME_QUOTE_V2 = '1'; }
});

test('보드 장애면 503 store_unavailable(자격을 주지 않음)', async () => {
  const prev = rpc.setRpc(async () => ({ ok: false }));
  try { const r = await call(start, { method: 'POST', headers: ORIGIN }); assert.strictEqual(r.status, 503); assert.strictEqual(r.body.token, undefined); }
  finally { rpc.setRpc(prev); }
});

test('current: draft는 rev 0·snapshot null', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    const r = await call(current, { headers: { ...ORIGIN, 'x-consult-token': s.token }, query: { sid: s.sid } });
    assert.deepStrictEqual(r.body, { ok: true, sid: s.sid, rev: 0, snapshot: null, status_for_customer: 'draft' });
  } finally { rpc.setRpc(prev); }
});

test('current: 위조·다른 sid·형식 오류는 모두 같은 403 resume_invalid', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    const other = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    const cases = [
      { t: 'A'.repeat(43), sid: s.sid },          // 위조 토큰
      { t: other.token, sid: s.sid },              // 남의 토큰
      { t: s.token, sid: other.sid },              // 남의 sid
      { t: 'short', sid: s.sid },                  // 형식 오류
      { t: s.token, sid: 'quick-123' },            // 옛 sid 형식
    ];
    for (const c of cases) {
      const r = await call(current, { headers: { 'x-consult-token': c.t }, query: { sid: c.sid } });
      assert.strictEqual(r.status, 403); assert.deepStrictEqual(r.body, { ok: false, code: 'resume_invalid' });
    }
  } finally { rpc.setRpc(prev); }
});

test('current: active는 투영 결과만(내부 info 원문 그대로 안 줌)', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  current.setProjector((quote, info) => ({ total: quote.total, contact_masked: { phone: '010-****-0101' } }));
  try {
    const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    b.resume.get(hashToken(s.token)).state = 'active';
    b.cases.set(s.sid, { rev: 2, quote: { total: 880000 }, info: { contact: { phone: '010-0000-0101', name: '시험' } }, status_for_customer: 'received' });
    const r = await call(current, { headers: { 'x-consult-token': s.token }, query: { sid: s.sid } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.rev, 2);
    assert.ok(!JSON.stringify(r.body).includes('010-0000-0101'), '연락처 원문이 나가면 안 됨');
  } finally { rpc.setRpc(prev); current.setProjector(null); }
});

test('revoke: 폐기 뒤 current는 403, 다시 폐기해도 403', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    const h = { ...ORIGIN, 'x-consult-token': s.token };
    assert.strictEqual((await call(revoke, { method: 'POST', headers: h, body: { sid: s.sid } })).status, 200);
    assert.strictEqual((await call(current, { headers: h, query: { sid: s.sid } })).status, 403);
    assert.strictEqual((await call(revoke, { method: 'POST', headers: h, body: { sid: s.sid } })).status, 403);
  } finally { rpc.setRpc(prev); }
});

test('메서드·OPTIONS: GET start는 405, OPTIONS는 204 + CORS', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    assert.strictEqual((await call(start, { method: 'GET', headers: ORIGIN })).status, 405);
    const o = await call(start, { method: 'OPTIONS', headers: ORIGIN });
    assert.strictEqual(o.status, 204);
    assert.strictEqual(o.headers['access-control-allow-origin'], 'https://foodtruckhouse.com');
    assert.match(o.headers['access-control-allow-headers'], /X-Consult-Token/);
  } finally { rpc.setRpc(prev); }
});

test('보드가 발급을 거절하면(error exists) 자격을 주지 않음', async () => {
  const prev = rpc.setRpc(async () => ({ ok: true, data: [{ ok: false, error: 'exists', expires_at: null }] }));
  try { const r = await call(start, { method: 'POST', headers: ORIGIN }); assert.strictEqual(r.status, 503); assert.strictEqual(r.body.token, undefined); }
  finally { rpc.setRpc(prev); }
});

test('current: 투영 모듈이 없거나 실패하면 500이 아니라 503, 원본 안 나감(GPT C1 검수)', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  current.setProjector(() => { throw new Error('snapshot 모듈 없음'); });
  try {
    const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
    b.resume.get(hashToken(s.token)).state = 'active';
    b.cases.set(s.sid, { rev: 1, quote: { total: 880000 }, info: { contact: { phone: '010-0000-0102' } }, status_for_customer: 'received' });
    const r = await call(current, { headers: { 'x-consult-token': s.token }, query: { sid: s.sid } });
    assert.strictEqual(r.status, 503); assert.strictEqual(r.body.code, 'store_unavailable');
    assert.ok(!JSON.stringify(r.body).includes('010-0000-0102'));
  } finally { rpc.setRpc(prev); current.setProjector(null); }
});

test('revoke: DB가 폐기 안 했다고 답하면(false·[{ok:false}]) 성공으로 치지 않음(GPT C1 검수)', async () => {
  for (const data of [false, [{ ok: false }]]) {
    const b = mockBoard();
    const prev = rpc.setRpc(async (name, a) => (name === 'chat_resume_revoke' ? { ok: true, data } : b.fn(name, a)));
    try {
      const s = (await call(start, { method: 'POST', headers: ORIGIN })).body;
      const r = await call(revoke, { method: 'POST', headers: { ...ORIGIN, 'x-consult-token': s.token }, body: { sid: s.sid } });
      assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'resume_invalid');
    } finally { rpc.setRpc(prev); }
  }
});

test('revoke: 자격 확인이 한 번 실패해도 다시 물어 폐기(E2E 503 보완), 두 번 실패면 503', async () => {
  const b = mockBoard(); const prev = rpc.setRpc(b.fn);
  try {
    const s = await call(start, { method: 'POST', headers: ORIGIN, body: {} });
    let fails = 1;
    rpc.setRpc(async (name, a) => (name === 'chat_resume_check' && fails-- > 0 ? { ok: false } : b.fn(name, a)));
    const r = await call(revoke, { method: 'POST', headers: { ...ORIGIN, 'x-consult-token': s.body.token }, body: { sid: s.body.sid } });
    assert.strictEqual(r.status, 200);
    assert.ok(b.resume.get(hashToken(s.body.token)).revoked);
    rpc.setRpc(async () => ({ ok: false }));
    const r2 = await call(revoke, { method: 'POST', headers: { ...ORIGIN, 'x-consult-token': s.body.token }, body: { sid: s.body.sid } });
    assert.strictEqual(r2.status, 503);
  } finally { rpc.setRpc(prev); }
});
