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

// ── C5 2단계: 대화상담 접수(chat_case_submit) ──
const { submitChatCase, pickedDrinks } = require('../src/consult/chat-submit.js');
const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');
const SEVEN = CLASSIC_DRINKS.slice(0, 7);
const CALC = { status: 'ok', subtotal: 3000, items: [{ name: '베이직세트(커피음료 7종)', servings: 3, unitPrice: 1000, amount: 3000 }] };
const MENU = { version: 'menu-test-v1', menus: [{ id: 3, name: '베이직세트(커피음료 7종)', price: 1000, cat: '커피음료', spec: '잔' }] };
const cred = { sid: SID, tokenHash: hashToken(TOKEN) };
const turnOf = (extra) => ({ cred, sid: SID, clientKey: 'ck-c5-sub-0001', expectedRev: 0, via: 'home_chat', contactMode: 'replace', consent: { version: CONSENT_VERSION }, proceed: false,
  contact: { name: '[시험]', phone: '010-0000-0130' }, state: 'draft', caseId: null, ...extra });
const MSGS = [{ role: 'user', content: '베이직 200잔 접수해 주세요' }];
function board(reply) {
  const calls = [];
  const prev = rpc.setRpc(async (name, args) => { calls.push({ name, args }); return reply(name, args); });
  return { calls, done: () => rpc.setRpc(prev) };
}

test('접수: 첫 회차는 동의+연락처 칸 없으면 보드를 부르지 않고 연락처 요청(모델이 적은 번호는 쓰지 않음)', async () => {
  const b = board(() => ({ ok: false }));
  try {
    assert.deepStrictEqual(await submitChatCase({ turn: turnOf({ consent: null, contact: null }), input: { phone: '010-0000-0131' }, calcs: [CALC], menuData: MENU, messages: MSGS }), { need: 'contact' });
    assert.deepStrictEqual(await submitChatCase({ turn: turnOf({ consent: null }), input: {}, calcs: [CALC], menuData: MENU, messages: MSGS }), { need: 'contact' });
    assert.strictEqual(b.calls.length, 0);
  } finally { b.done(); }
});

test('접수: kind chat·멱등 키·서버 동의 시각·로그 rk, 베이직 고른 음료는 줄 choices, 응답은 가린 연락처', async () => {
  const b = board((name) => (name === 'chat_case_submit' ? { ok: true, data: { ok: true, result: 'new', case_id: SID, rev: 1, notice_key: `${SID}:1:new` } } : { ok: false }));
  try {
    const out = await submitChatCase({ turn: turnOf(), input: { drinkChoice: SEVEN.join(', '), eventDate: '2027-03-05', serveTime: '11:00~14:00', region: '수원', note: '010-0000-0132 로 연락' },
      calcs: [CALC], menuData: MENU, messages: MSGS, state: { a: 1 }, now: new Date('2026-12-17T00:00:00Z') });
    assert.deepStrictEqual([out.ok, out.status, out.rev], [true, 'created', 1]);
    const a = b.calls.find((c) => c.name === 'chat_case_submit').args;
    assert.deepStrictEqual([a.p_kind, a.p_via, a.p_client_key, a.p_expected_rev], ['chat', 'home_chat', 'ck-c5-sub-0001', 0]);
    assert.deepStrictEqual(a.p_consent, { version: CONSENT_VERSION, at: '2026-12-17T00:00:00.000Z' });
    assert.deepStrictEqual(a.p_logs, [{ role: 'user', content: MSGS[0].content, meta: { rk: 'ck-c5-sub-0001' } }]);
    assert.deepStrictEqual(a.p_quote.lines.find((l) => l.qid === 3).choices, SEVEN);
    assert.strictEqual(a.p_info.contact.phone, '01000000130');
    assert.ok(!a.p_info.request.inquiry.includes('0132'), '요청 글 전화 가림');
    assert.deepStrictEqual([a.p_info.event.date, a.p_info.event.start, a.p_info.event.end], ['2027-03-05', '11:00', '14:00']);
    assert.strictEqual(out.snapshot.contact_masked.phone, '***-****-0130');
    assert.deepStrictEqual(out.snapshot.lines.find((l) => l.qid === 3).choices, SEVEN);
    assert.ok(!JSON.stringify(out.snapshot).includes('01000000130'));
  } finally { b.done(); }
});

test('접수 음료: 정책 밖(목록 밖·개수 다름·기본 구성)은 줄에 넣지 않음', () => {
  assert.strictEqual(pickedDrinks('기본 구성(확정): 아메리카노'), null);
  assert.strictEqual(pickedDrinks('기본 구성(임시) · 담당자 확인'), null);
  const { chatQuote } = require('../src/consult/chat-submit.js');
  for (const t of [SEVEN.slice(0, 6).join(', '), [...SEVEN.slice(0, 6), '없는음료'].join(', ')]) {
    assert.ok(!('choices' in chatQuote([CALC], MENU, t).lines[0]), t);
  }
});

test('접수: 보드 stale·자격·멱등 충돌 → 오류 코드(409·403), 계산 없으면 금액 없는 consult', async () => {
  for (const [err, status, code] of [[{ error: 'stale', rev: 2, latest: { quote_status: 'ok', lines: [] }, latest_info: {} }, 409, 'stale_rev'], [{ error: 'session_conflict' }, 403, 'resume_invalid'], [{ error: 'idempotency_conflict' }, 409, 'idempotency_conflict']]) {
    const b = board(() => ({ ok: true, data: err }));
    try {
      const out = await submitChatCase({ turn: turnOf(), input: {}, calcs: [], menuData: MENU, messages: MSGS });
      assert.deepStrictEqual([out.error.status, out.error.code], [status, code]);
      if (code === 'stale_rev') assert.strictEqual(out.error.latest.rev, 2);
      assert.strictEqual(b.calls[0].args.p_quote.quote_status, 'consult');
    } finally { b.done(); }
  }
});

test('/api/chat: 활성 상담의 옛 회차 턴은 모델 호출 전 409 stale_rev(최신 회차·가린 연락처)', async () => {
  on();
  const prev = rpc.setRpc(async (name) => (name === 'chat_resume_check' ? { ok: true, data: [{ valid: true, state: 'active', case_id: SID }] }
    : name === 'chat_case_current' ? { ok: true, data: [{ rev: 3, quote: { quote_status: 'ok', lines: [] }, info: { contact: { phone: '01000000133' } } }] } : name === 'chat_case_replay' ? { ok: true, data: { found: false } } : { ok: false }));
  try {
    const r = await call(base({ expected_rev: 2 }));
    assert.deepStrictEqual([r.status, r.body.code, r.body.latest.rev], [409, 'stale_rev', 3]);
    assert.ok(!JSON.stringify(r.body).includes('01000000133'));
  } finally { rpc.setRpc(prev); off(); }
});

test('카드: 접수 견적이면 고른 음료(choices)를 줄에 싣고 관문 ask여도 유지, 금액만 막음', () => {
  const quote = { quote_status: 'ok', subtotal: 3000, lines: [{ qid: 3, name: '베이직세트(커피음료 7종)', qty: 3, unit: '잔', price: 1000, amount: 3000, choices: SEVEN }] };
  const ask = cardsFor({ calcs: [], gate: 'ask', menuData: MENU, quote });
  assert.deepStrictEqual(ask[0].data.lines[0].choices, SEVEN);
  assert.strictEqual(ask[0].data.preview, false);
  assert.ok(!/"(price|amount|subtotal)"/.test(JSON.stringify(ask)));
  const { validCard } = require('../src/consult/card.js');
  assert.strictEqual(validCard({ ...ask[0], data: { ...ask[0].data, lines: [{ ...ask[0].data.lines[0], choices: [1] }] } }), null, '문자열 아닌 음료는 거절');
});

test('대화 접수 판 재검증(GPT 최종 P1-1): reprice면 메뉴 다시 읽고 마지막 계산을 새 가격으로 다시 해 같은 키로 재제출, 두 번째도 reprice면 409, 판 없으면 503', async () => {
  const cs = require('../src/consult/chat-submit.js');
  const saved = { ...cs.deps };
  const NEW_MENU = { version: 'menu-test-v2', menus: [{ id: 3, name: '베이직세트(커피음료 7종)', price: 1100, cat: '커피음료', spec: '잔' }] };
  let reloads = 0, recalcInput = null;
  cs.deps.reload = async () => { reloads++; return NEW_MENU; };
  cs.deps.recalc = async (input) => { recalcInput = input; return { status: 'ok', subtotal: 3300, items: [{ name: '베이직세트(커피음료 7종)', servings: 3, unitPrice: 1100, amount: 3300 }] }; };
  let reprices = 1;
  const b = board((name) => {
    if (name !== 'chat_case_submit') return { ok: false };
    if (reprices > 0) { reprices--; return { ok: true, data: { error: 'reprice', version: 'menu-test-v2' } }; }
    return { ok: true, data: { ok: true, result: 'new', case_id: SID, rev: 1, notice_key: `${SID}:1:new`, verify_state: 'verified', verify_reason: [] } };
  });
  try {
    const calc = { ...CALC, _input: { items: [{ name: '베이직세트(커피음료 7종)', servings: 3 }] } };
    const out = await submitChatCase({ turn: turnOf(), input: {}, calcs: [calc], menuData: MENU, messages: MSGS });
    assert.deepStrictEqual([out.ok, out.status, out.repriced], [true, 'created', true]);
    const subs = b.calls.filter((c) => c.name === 'chat_case_submit').map((c) => c.args);
    assert.strictEqual(subs.length, 2);
    assert.deepStrictEqual(subs.map((a) => [a.p_menu_version, a.p_client_key]), [['menu-test-v1', 'ck-c5-sub-0001'], ['menu-test-v2', 'ck-c5-sub-0001']]);
    assert.strictEqual(subs[1].p_quote.subtotal, 3300);   // 새 가격으로 다시 계산한 견적
    assert.strictEqual(reloads, 1);
    assert.deepStrictEqual(recalcInput.userTexts, [MSGS[0].content]);
    assert.strictEqual(cs.caseFields(out).price_changed, true);
    reprices = 2;
    const twice = await submitChatCase({ turn: turnOf({ clientKey: 'ck-c5-sub-0002' }), input: {}, calcs: [calc], menuData: MENU, messages: MSGS });
    assert.deepStrictEqual(twice, { error: { status: 409, code: 'price_changed' } });
    const n = b.calls.length;
    const noVersion = await submitChatCase({ turn: turnOf({ clientKey: 'ck-c5-sub-0003' }), input: {}, calcs: [calc], menuData: { menus: MENU.menus }, messages: MSGS });
    assert.deepStrictEqual(noVersion, { error: { status: 503, code: 'menu_unavailable' } });
    assert.strictEqual(b.calls.length, n);   // 보드 접수 안 함
  } finally { b.done(); Object.assign(cs.deps, saved); }
});

test('대화 접수 금액 판정(GPT 최종 P1-3): 보드 mismatch면 응답·카드에 금액 없음, 문자는 견적 확인 필요', async (t) => {
  const staff = require('../src/notification/staff-notice.js');
  const original = staff.sendStaffNotice, mode = process.env.STAFF_NOTIFY;
  t.after(() => { staff.sendStaffNotice = original; process.env.STAFF_NOTIFY = mode; });
  process.env.STAFF_NOTIFY = 'sms';
  const sent = [];
  staff.sendStaffNotice = async (n) => { sent.push(n); return { state: 'accepted' }; };
  const b = board((name) => (name === 'chat_case_submit' ? { ok: true, data: { ok: true, result: 'new', case_id: SID, rev: 1, notice_key: `${SID}:1:new`, verify_state: 'mismatch', verify_reason: ['total'] } } : { ok: false }));
  try {
    const out = await submitChatCase({ turn: turnOf(), input: {}, calcs: [CALC], menuData: MENU, messages: MSGS });
    assert.strictEqual(out.quote.verify_state, 'mismatch');
    assert.doesNotMatch(JSON.stringify(out.snapshot), /"(price|amount|subtotal|vat|total)"/);
    const { quoteCard } = require('../src/consult/card.js');
    assert.doesNotMatch(JSON.stringify(quoteCard(out.quote, { gate: 'open', preview: false })), /"(price|amount|subtotal|vat|total)"/);
    assert.match(sent[0].text, /견적 확인 필요/);
  } finally { b.done(); }
});
