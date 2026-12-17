// 견적 통합 개편 C5 1단계 — /api/chat 접수 가능 턴 계약·입구 가림·구조 카드(M0 C-3·C-4·§2-3-3, C7). 모델·보드·문자 호출 없음
const test = require('node:test');
const assert = require('node:assert');
const rpc = require('../src/consult/board-rpc.js');
const { readTurn, maskTurn, turnFp, cardsFor, CONSENT_VERSION } = require('../src/consult/chat-turn.js');
const { newSid, newToken, hashToken } = require('../src/consult/http.js');

const ORIGIN = 'https://foodtruckhouse.com';
const on = () => { process.env.HOME_QUOTE_V2 = '1'; };
const off = () => { delete process.env.HOME_QUOTE_V2; };
const base = (extra) => ({ sid: SID, sessionId: SID, client_key: 'ck-c5-0001', expected_rev: 0, via: 'home_chat', contact_mode: 'keep', messages: [{ role: 'user', content: '커피 200잔 견적' }], ...extra });
const SID = newSid(), TOKEN = newToken();
const req = (body, headers = {}) => ({ method: 'POST', headers: { origin: ORIGIN, 'x-consult-token': TOKEN, ...headers }, body });

test('스위치 꺼짐 또는 sid 없음 → null(옛 경로 그대로)', () => {
  off(); assert.strictEqual(readTurn(req(base())), null);
  on(); assert.strictEqual(readTurn(req({ messages: [] })), null);
});

test('필수 칸·sessionId=sid·keep+contact 거절·동의 버전·토큰', () => {
  on();
  const bad = (body, headers) => readTurn(req(body, headers));
  assert.deepStrictEqual(bad(base({ client_key: 'x' })).fields, [{ field: 'client_key', reason: 'invalid' }]);
  assert.strictEqual(bad(base({ expected_rev: -1 })).code, 'invalid');
  assert.strictEqual(bad(base({ contact_mode: 'merge' })).code, 'invalid');
  assert.deepStrictEqual(bad(base({ sessionId: 'other-session' })).fields, [{ field: 'sessionId', reason: 'must_equal_sid' }]);
  assert.deepStrictEqual(bad(base({ input: { contact: { phone: '010-0000-0110' } } })).fields, [{ field: 'contact', reason: 'not_allowed' }]);
  assert.strictEqual(bad(base({ contact_mode: 'replace', input: { contact: { phone: '010-0000-0110' } } })).code, 'consent_required');
  assert.strictEqual(bad(base({ consent: { version: 'old' } })).code, 'consent_version_invalid');
  assert.strictEqual(bad(base(), { 'x-consult-token': 'short' }).status, 403);
  const ok = readTurn(req(base({ contact_mode: 'replace', consent: { version: CONSENT_VERSION }, input: { contact: { phone: '010-0000-0110' } } })));
  assert.ok(ok.ok); assert.strictEqual(ok.turn.cred.tokenHash, hashToken(TOKEN)); assert.ok(!('at' in ok.turn.consent), '동의 시각은 서버가 정함');
});

test('입구 가림: 동의 전 손님 글의 전화·이메일 → [연락처 가림], 동의+연락처 교체 턴의 마지막 글만 그대로', () => {
  const msgs = () => [{ role: 'user', content: '010-0000-0111로 연락 주세요' }, { role: 'assistant', content: '대표번호 안내' }, { role: 'user', content: '메일은 a@example.test' }];
  const m1 = msgs(); maskTurn(m1, { consent: null, contact: null });
  assert.deepStrictEqual(m1.map((m) => m.content), ['[연락처 가림]로 연락 주세요', '대표번호 안내', '메일은 [연락처 가림]']);
  const m2 = msgs(); maskTurn(m2, { consent: { version: CONSENT_VERSION }, contact: { phone: '010-0000-0112' } });
  assert.deepStrictEqual(m2.map((m) => m.content), ['[연락처 가림]로 연락 주세요', '대표번호 안내', '메일은 a@example.test']);
});

test('body_fp: 같은 원요청이면 같고, 글·rev·상태가 바뀌면 다름(모델 출력은 재료 아님)', () => {
  const t = { sid: SID, expectedRev: 0, via: 'home_chat', contactMode: 'keep', consent: null, proceed: false, contact: null };
  const m = [{ role: 'user', content: '커피 200잔' }];
  const fp = turnFp(t, m, { a: 1 });
  assert.strictEqual(turnFp(t, [...m, { role: 'assistant', content: '모델 답' }].slice(0, 1), { a: 1 }), fp);
  assert.notStrictEqual(turnFp(t, [{ role: 'user', content: '커피 250잔' }], { a: 1 }), fp);
  assert.notStrictEqual(turnFp({ ...t, expectedRev: 1 }, m, { a: 1 }), fp);
  assert.notStrictEqual(turnFp(t, m, { a: 2 }), fp);
});

test('구조 카드: 마지막 ok 계산으로, 관문 ask면 금액 없음, open이면 금액', () => {
  const calc = { status: 'ok', subtotal: 3000, items: [{ name: '베이직세트(커피음료 7종)', servings: 3, unitPrice: 1000, amount: 3000 }] };
  const menuData = { menus: [{ id: 3, name: '베이직세트(커피음료 7종)', price: 1000, cat: '커피음료', spec: '인' }] };
  const ask = cardsFor({ calcs: [{ status: 'error' }, calc], gate: 'ask', menuData });
  assert.strictEqual(ask.length, 1); assert.strictEqual(ask[0].type, 'quote'); assert.strictEqual(ask[0].data.gated, 'ask');
  assert.ok(!/"(price|amount|subtotal|vat|total)"/.test(JSON.stringify(ask)));
  const open = cardsFor({ calcs: [calc], gate: null, menuData });
  assert.strictEqual(open[0].data.subtotal, 3000); assert.strictEqual(open[0].data.lines[0].qid, 3);
  assert.deepStrictEqual(cardsFor({ calcs: [{ status: 'below_minimum' }], gate: null, menuData }), []);
});

function call(body, headers, method = 'POST') {
  delete require.cache[require.resolve('../api/chat.js')];
  const handler = require('../api/chat.js');
  return new Promise((resolve) => {
    const o = { headers: {} };
    handler({ method, headers: { origin: ORIGIN, 'x-consult-token': TOKEN, ...headers }, body }, {
      setHeader: (k, v) => { o.headers[k.toLowerCase()] = v; }, status(s) { o.status = s; return this; },
      json(b) { o.body = b; resolve(o); return this; }, end() { resolve(o); return this; },
    });
  });
}

test('/api/chat: 홈페이지 출처 사전 요청 204, 잘못된 턴 400, 자격 없음 403, 보드 장애 503 — 모델 호출 전', async () => {
  on();
  const pre = await call(undefined, {}, 'OPTIONS');
  assert.strictEqual(pre.status, 204); assert.strictEqual(pre.headers['access-control-allow-origin'], ORIGIN);
  assert.match(pre.headers['access-control-allow-headers'], /X-Consult-Token/);
  assert.strictEqual((await call(base({ client_key: 'x' }))).status, 400);
  const prev = rpc.setRpc(async (name) => (name === 'chat_resume_check' ? { ok: true, data: [{ valid: false }] } : { ok: false }));
  try { const r = await call(base()); assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'resume_invalid'); }
  finally { rpc.setRpc(prev); }
  const prev2 = rpc.setRpc(async () => ({ ok: false }));
  try { assert.strictEqual((await call(base())).status, 503); } finally { rpc.setRpc(prev2); }
  off();
  const old = await call(undefined, {}, 'OPTIONS');
  assert.strictEqual(old.status, 405); assert.ok(!old.headers['access-control-allow-origin'], '스위치 꺼지면 CORS 없음');
});
