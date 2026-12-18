const test = require('node:test');
const assert = require('node:assert/strict');

// 가짜 보드와 중계 외의 모든 네트워크 요청을 막는다.
Object.assign(process.env, { HOME_QUOTE_V2: '1', RL_OFF: '1', STAFF_NOTIFY: 'off' });
delete process.env.HOME_QUOTE_ORIGINS;
const rpc = require('../src/consult/board-rpc.js');
const { hashToken } = require('../src/consult/http.js');
const { sweepOutbox } = require('../src/consult/outbox.js');
const staff = require('../src/notification/staff-notice.js');
const preview = require('../api/quote-preview.js');
const submit = require('../api/quick-submit.js');

const SID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'A'.repeat(43);
const VERSION = 'privacy-2025-12-04/consent-v1';
const PHONE = '010-0000-0101';
const FREE_PHONE = '010-0000-0102';
const EMAIL = 'quick-test@example.invalid';
const region = '서울·경기남부';
const menu = (id, name, extra) => ({ id, name, price: 4321, cat: '간식류', spec: '인분', ...extra });
const data = {
  source: 'live', version: 'menu-v1', menus: [menu(1, '시험 간식'), menu(2, '종료 간식', { active: false }),
    menu(3, '중복 메뉴'), menu(4, '중복 메뉴'), menu(5, '시험 커피 세트', { pick_count: 2, spec: '잔' }),
    menu(6, '베이직세트(커피음료 7종)', { spec: '잔' }), menu(7, '실속세트(커피음료 2종)', { spec: '잔' })],
  cats: [{ cat: '간식류', min: 150 }], travel: { [region]: 56789 }, travelIds: { [region]: 198 }, fees: {},
};
const input = (extra) => ({ items: [{ id: 1, name: '시험 간식', qty: 200 }],
  event: { date: 'undecided', start: '11:15', end: '14:45', region: '198', loc: '확정', address: '시험 장소' },
  power: { elec: 'yes', gas: 'unknown' }, ...extra });
const body = (extra) => ({ sid: SID, client_key: 'test-key-0001', expected_rev: 0, via: 'home_quick', contact_mode: 'replace',
  consent: { version: VERSION }, input: input({ contact: { name: '시험 담당', phone: PHONE } }), ...extra });

async function call(handler, payload, options = {}) {
  const result = { headers: {} };
  const res = { setHeader(k, v) { result.headers[k.toLowerCase()] = v; }, status(n) { result.status = n; return this; },
    json(value) { result.body = value; return this; }, end() { return this; } };
  await handler({ method: 'POST', headers: { origin: 'https://foodtruckhouse.com', 'x-consult-token': TOKEN }, body: payload, ...options }, res);
  return result;
}

function mockBoard() {
  const calls = [], submits = new Map(), revs = new Map();
  let current, pending;
  const fn = async (name, a) => {
    calls.push({ name, a });
    if (name === 'chat_resume_check') {
      const valid = a.p_token_hash === hashToken(TOKEN) && a.p_sid === SID;
      return { ok: true, data: [{ valid, state: current ? 'active' : 'draft', case_id: current ? SID : null }] };
    }
    if (name === 'chat_case_current') return { ok: true, data: current ? [current] : [] };
    if (name === 'chat_outbox_claim') {
      const rows = pending ? [pending] : [];
      pending = null;
      return { ok: true, data: rows };
    }
    if (name === 'chat_outbox_settle') return { ok: true, data: true };
    if (name === 'chat_case_replay') {
      const saved = submits.get(a.p_client_key);
      if (!saved) return { ok: true, data: { found: false } };
      const r = revs.get(saved.response.rev) || {};
      return { ok: true, data: { found: true, match: saved.fp === a.p_body_fp, result: saved.response.result, rev: saved.response.rev, quote: r.quote, info: r.info, notice_state: 'done', notice_result: 'accepted' } };
    }
    assert.equal(name, 'chat_case_submit');
    const { p_case_id, p_session_id, p_token_hash, p_client_key, p_body_fp, p_expected_rev, p_quote, p_info, p_fp, p_proceed } = a;
    assert.equal(p_case_id, SID);
    assert.equal(p_session_id, SID);
    assert.equal(p_token_hash, hashToken(TOKEN));
    const saved = submits.get(p_client_key);
    if (saved) return { ok: true, data: saved.fp === p_body_fp ? { ...saved.response, replay: true } : { error: 'idempotency_conflict' } };
    if (p_expected_rev !== (current?.rev ?? 0)) {
      return { ok: true, data: { error: 'stale', rev: current?.rev ?? 0, latest: current?.quote, latest_info: current?.info } };
    }
    const result = !current ? 'new' : p_fp !== current.fp ? 'change' : p_proceed ? 'proceed' : 'noop';
    const rev = (current?.rev ?? 0) + (result === 'noop' ? 0 : 1);
    const notice_key = result === 'noop' ? null : `${SID}:${rev}:${result}`;
    if (result === 'new' || result === 'change') current = { rev, quote: p_quote, info: p_info, fp: p_fp };
    if (result === 'proceed') current = { ...current, rev, quote: p_quote };   // 보드 확정(12-18): proceed 회차 스냅샷 = 이번 p_quote
    revs.set(rev, { quote: current.quote, info: current.info });
    if (notice_key) pending = { notice_key, case_id: SID, rev, kind: result, source: 'quick', claim_token: 'claim-1', quote: current.quote, info: current.info };
    const response = { ok: true, result, case_id: SID, rev, notice_key };
    submits.set(p_client_key, { fp: p_body_fp, response });
    return { ok: true, data: response };
  };
  return { fn, calls, submissions: () => calls.filter(({ name }) => name === 'chat_case_submit').map(({ a }) => a) };
}

let board, catalog, unexpectedFetches, originalFetch, previousRpc;
test.beforeEach(() => {
  board = mockBoard();
  catalog = { ...data, at: new Date().toISOString() };
  previousRpc = rpc.setRpc(board.fn);
  preview.setMenuSource(async () => catalog);
  unexpectedFetches = [];
  originalFetch = global.fetch;
  global.fetch = async (url) => { unexpectedFetches.push(String(url)); throw new Error('Unexpected network call'); };
});
test.afterEach(() => {
  rpc.setRpc(previousRpc);
  preview.setMenuSource(null);
  process.env.STAFF_NOTIFY = 'off';
  process.env.HOME_QUOTE_V2 = '1';
  process.env.RL_OFF = '1';
  global.fetch = originalFetch;
  assert.deepEqual(unexpectedFetches, []);
});

test('preview: 자격 없이 줄과 판만 공개하고 연락처·동의·금액은 버림', async () => {
  const r = await call(preview, { ...input({ contact: { phone: PHONE }, consent: { version: VERSION } }), subtotal: 987654 }, { headers: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, lines: [{ id: 1, name: '시험 간식', status: 'ok', qty: 200, unit: '인분', message: '' }], status: 'ok', menu_version: 'menu-v1' });
  assert.doesNotMatch(JSON.stringify(r.body), /4321|56789|987654|864200|contact|consent|price|amount|subtotal|vat|total/);
  assert.equal(board.calls.length, 0);
});

test('preview: 줄 7종과 review 전파, 잘못된 id는 이름으로 대체하지 않음', async () => {
  const cases = [
    [{ id: 1, name: '시험 간식', qty: 200 }, 'ok'],
    [{ id: 1, name: '옛 이름', qty: 200 }, 'renamed'],
    [{ id: 2, name: '시험 간식', qty: 200 }, 'inactive'],
    [{ id: 99, name: '시험 간식', qty: 200 }, 'id_mismatch'],
    [{ id: 1, name: '시험 간식', cat: '다른 분류', qty: 200 }, 'id_mismatch'],
    [{ name: '시험 간식', qty: 200 }, 'legacy_matched'],
    [{ name: '중복 메뉴', qty: 200 }, 'not_found'],
    [{ id: null, src: 'v2', name: '시험 간식', qty: 200 }, 'not_found'],
    [{ id: 1, name: '시험 간식', qty: 149 }, 'below_min'],
  ];
  for (const [item, expected] of cases) {
    const r = await call(preview, input({ items: [item] }));
    assert.equal(r.status, 200);
    assert.equal(r.body.lines[0].status, expected);
    assert.equal(r.body.status, ['ok', 'renamed', 'legacy_matched'].includes(expected) ? 'ok' : 'review');
    if (expected === 'below_min') assert.deepEqual(r.body.lines[0].message.match(/\d+/g), ['150']);
  }
  const mixed = await call(preview, input({ items: [cases[0][0], cases[2][0]] }));
  assert.equal(mixed.body.status, 'review');
  assert.deepEqual(mixed.body.lines.map((x) => x.status), ['ok', 'inactive']);
  catalog = { ...catalog, menus: catalog.menus.map((x) => ({ ...x, id: null })) };
  const fallback = await call(preview, input({ items: [cases[3][0]] }));
  assert.equal(fallback.body.lines[0].id, null);
  assert.equal(fallback.body.lines[0].status, 'legacy_matched');
});

test('bad_qty: 두 API 모두 400과 입력 칸 반환', async () => {
  for (const qty of [0, -1, 1.5, 100001, '200']) {
    const raw = input({ items: [{ id: 1, name: '시험 간식', qty }], contact: body().input.contact });
    for (const r of [await call(preview, raw), await call(submit, body({ input: raw }))]) {
      assert.equal(r.status, 400);
      assert.equal(r.body.code, 'invalid');
      assert.deepEqual(r.body.fields, [{ field: 'items[0].qty', reason: 'bad_qty' }]);
    }
  }
  assert.equal(board.submissions().length, 0);
});

test('입력 경계: 날짜·시각·옵션·세트 선택·중복 ID 검사', async () => {
  const base = input();
  for (const change of [
    { event: { ...base.event, date: '2000-02-29' } }, { event: { ...base.event, date: '2099-02-29' } },
    { event: { ...base.event, end: base.event.start } },
    { options: { xbanner: 51 } }, { power: { ...base.power, gas: 'maybe' } },
    { items: [base.items[0], base.items[0]] }, { items: [{ id: 5, name: '시험 커피 세트', qty: 200, choices: ['음료 한 종류'] }] },
    { request: { note: '가'.repeat(1001) } },
  ]) assert.equal((await call(preview, input(change))).status, 400);
  assert.equal((await call(preview, input({ event: { ...base.event, start: '22:30', end: '02:15' } }))).status, 200);
});

test('preview: 메뉴 단계(행사 칸 빈 값)는 줄 판정만 하고 확정 판정은 내지 않음, 접수는 여전히 400', async () => {
  const empty = { date: '', start: '', end: '', loc: '', region: '', address: '' };
  for (const event of [empty, undefined, { date: undefined }]) {
    const r = await call(preview, input({ event }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.lines[0].status, 'ok');
    assert.equal(r.body.status, 'review');
  }
  const low = await call(preview, input({ event: empty, items: [{ id: 1, name: '시험 간식', qty: 100 }] }));
  assert.equal(low.body.lines[0].status, 'below_min');
  const ended = await call(preview, input({ event: empty, items: [{ id: 2, name: '종료 간식', qty: 200 }] }));
  assert.equal(ended.body.lines[0].status, 'inactive');
  // 채운 칸은 그대로 검사
  assert.equal((await call(preview, input({ event: { ...empty, date: '2000-01-01' } }))).status, 400);
  assert.equal((await call(preview, input({ event: { ...empty, start: '25:00' } }))).status, 400);
  // 접수는 행사 칸 필수 유지
  const r = await call(submit, body({ input: input({ event: empty, contact: { name: '시험 담당', phone: PHONE } }) }));
  assert.equal(r.status, 400);
  assert.ok(r.body.fields.some((f) => f.field === 'event.date'));
  assert.equal(board.submissions().length, 0);
});

test('submit: 첫 동의·교체 필수, keep+contact 거절, 커밋 0건', async () => {
  for (const [payload, code] of [
    [body({ consent: undefined }), 'consent_required'], [body({ consent: { version: 'old' } }), 'consent_version_invalid'],
    [body({ contact_mode: 'keep' }), 'invalid'], [body({ contact_mode: 'keep', input: input() }), 'invalid'],
  ]) {
    const r = await call(submit, payload);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, code);
  }
  assert.equal(board.submissions().length, 0);
});

test('submit: 가린 로그·정보와 서버 동의 시각, 서버 계산 금액과 고객용 투영', async () => {
  const before = Date.now();
  const b = body({ menu_version: 'preview-old', consent: { version: VERSION, at: '2000-01-01' } });
  b.input.request = { note: `전화 ${FREE_PHONE}`, inquiry: `메일 ${EMAIL}`, offMenu: '메뉴판 밖 요청' };
  b.input.claimedSubtotal = 123;
  const r = await call(submit, b);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'created');
  assert.equal(r.body.quote_status, 'review');
  assert.equal(r.body.notice_state, 'off');
  assert.equal(r.body.price_changed, true);
  assert.equal(r.body.snapshot.subtotal, 4321 * 200 + 56789);
  assert.equal(r.body.snapshot.contact_masked.phone, '***-****-0101');
  assert.doesNotMatch(JSON.stringify(r.body), /010-0000-01|010000001|quick-test@example\.invalid|"info"|"diff"/);
  const [a] = board.submissions();
  assert.equal(a.p_kind, 'quick');
  assert.equal(a.p_info.event.start, '11:15');
  assert.equal(a.p_info.event.region_label, region);
  assert.equal(a.p_info.contact.phone, '01000000101');
  assert.equal(a.p_consent.version, VERSION);
  assert.ok(Date.parse(a.p_consent.at) >= before && Date.parse(a.p_consent.at) <= Date.now());
  assert.match(a.p_body_fp, /^[a-f0-9]{64}$/);
  assert.match(a.p_fp, /^[a-f0-9]{64}$/);
  assert.deepEqual(a.p_logs.map((x) => [x.role, x.meta.rk]), [['user', b.client_key]]);
  assert.match(a.p_logs[0].content, /^\[간편견적\].*\[연락처 가림\]/s);
  const stored = JSON.stringify([a.p_info, a.p_logs]);
  assert.ok(!stored.includes(FREE_PHONE) && !stored.includes('01000000102') && !stored.includes(EMAIL));
  assert.equal(board.calls.some(({ name }) => name.startsWith('chat_outbox_')), false);
});

test('submit: 메뉴 문제는 전체 review, 자동 견적 대상이 없으면 금액 없는 consult', async () => {
  const review = body();
  review.input.items.push({ id: 2, name: '종료 간식', qty: 200 });
  const a = await call(submit, review);
  assert.equal(a.body.quote_status, 'review');
  assert.equal(a.body.snapshot.lines.find((x) => x.qid === 2).status, 'inactive');
  assert.equal(board.submissions()[0].p_quote.amount_state, 'partial');
  const change = body({ client_key: 'test-key-0002', expected_rev: 1, contact_mode: 'keep', consent: undefined, input: input({ items: [] }) });
  const b = await call(submit, change);
  assert.equal(b.body.status, 'changed');
  assert.equal(b.body.quote_status, 'consult');
  assert.doesNotMatch(JSON.stringify(b.body.snapshot), /"(price|amount|subtotal|vat|total)"/);
});

test('submit: 같은 client_key 재전송은 보드 확정 금액, 다른 본문은 충돌, stale은 최신 금액과 가린 연락처', async () => {
  const b = body();
  const first = await call(submit, b);
  catalog = { ...catalog, version: 'menu-v2', menus: catalog.menus.map((m) => ({ ...m, price: m.price + 100 })) };
  const retry = await call(submit, { input: b.input, ...b, consent: { at: '2099-01-01', version: VERSION } });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.rev, 1);
  assert.deepEqual(retry.body.snapshot, first.body.snapshot);
  assert.equal(retry.body.replay, true);
  assert.equal(board.submissions().length, 1);   // 재전송은 접수 전에 보드 replay로 처음 결과를 돌려줌(GPT 최종 P1-2)
  const replayCall = board.calls.find(({ name }) => name === 'chat_case_replay');
  assert.equal(replayCall.a.p_body_fp, board.submissions()[0].p_body_fp);
  const different = body();
  different.input.event.end = '15:45';
  assert.equal((await call(submit, different)).body.code, 'idempotency_conflict');
  const stale = await call(submit, body({ client_key: 'test-key-0002' }));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'stale_rev');
  assert.deepEqual(stale.body.latest, { rev: 1, snapshot: first.body.snapshot });
  assert.doesNotMatch(JSON.stringify(stale.body), /010-0000-01|010000001|"info"|"diff"/);
});

test('submit: 변경·noop·진행 재요청은 각각 확정 회차를 공개', async () => {
  assert.equal((await call(submit, body())).body.status, 'created');
  const next = body({ client_key: 'test-key-0002', expected_rev: 1, contact_mode: 'keep', consent: undefined,
    input: input({ request: { note: '내용 변경' } }) });
  assert.equal((await call(submit, next)).body.status, 'changed');
  catalog = { ...catalog, menus: catalog.menus.map((m) => ({ ...m, price: m.price + 100 })) };
  const noop = await call(submit, { ...next, client_key: 'test-key-0003', expected_rev: 2 });
  assert.equal(noop.body.status, 'noop');
  assert.equal(noop.body.rev, 2);
  const proceed = await call(submit, { ...next, client_key: 'test-key-0004', expected_rev: 2, proceed: true });
  assert.equal(proceed.body.status, 'proceeded');
  assert.equal(proceed.body.rev, 3);
  // 가격이 바뀐 뒤의 진행 요청: 옛 금액(noop이 보여 준 2회차)이 아니라 지금 가격으로 다시 계산한 견적(GPT 최종 P1-1, 보드 확정 12-18)
  assert.equal(proceed.body.snapshot.lines[0].price, noop.body.snapshot.lines[0].price + 100);
  assert.deepEqual(proceed.body.snapshot.event, noop.body.snapshot.event);
  assert.deepEqual(proceed.body.snapshot.contact_masked, noop.body.snapshot.contact_masked);
});

test('submit: 거절된 첫 회차는 draft로 남고, 과거 replay는 새 회차 금액을 섞지 않고 그 회차 견적(보드 replay)으로 복원', async () => {
  const draft = await call(submit, body({ expected_rev: 1, client_key: 'test-key-0002' }));
  assert.deepEqual(draft.body, { ok: false, code: 'stale_rev', latest: { rev: 0, snapshot: null } });
  assert.equal((await call(submit, body())).body.status, 'created');
  const next = body({ client_key: 'test-key-0002', expected_rev: 1 });
  next.input.event.end = '15:45';
  assert.equal((await call(submit, next)).body.status, 'changed');
  const first = await call(submit, body());
  assert.deepEqual([first.status, first.body.status, first.body.rev, first.body.replay, first.body.latest_rev, first.body.notice_state], [200, 'created', 1, true, 2, 'accepted']);
  assert.notEqual(first.body.snapshot.event.end, '15:45', '새 회차(2) 값이 아니라 1회차 견적');
});

test('호출 한도: 미리보기는 IP, 제출은 IP가 달라도 같은 sid로 제한', async (t) => {
  const key = process.env.CHAT_LOG_KEY;
  t.after(() => { if (key !== undefined) process.env.CHAT_LOG_KEY = key; });
  delete process.env.CHAT_LOG_KEY;
  delete process.env.RL_OFF;
  const { LIMITS } = require('../src/utils/rate-limit.js');
  const limit = LIMITS.chat.perMin;
  const fromIp = (ip) => ({ headers: { 'x-forwarded-for': ip, 'x-consult-token': TOKEN } });
  for (let i = 0; i < limit; i++) assert.equal((await call(preview, input(), fromIp('192.0.2.99'))).status, 200);
  assert.equal((await call(preview, input(), fromIp('192.0.2.99'))).status, 429);
  for (let i = 1; i <= 5; i++) assert.equal((await call(submit, body(), fromIp(`192.0.2.${i}`))).status, 200);
  const r = await call(submit, body(), fromIp('192.0.2.6'));
  assert.deepEqual([r.status, r.body.code, r.body.retry_after], [429, 'rate_limited', 60]);
  assert.equal(board.submissions().length, 1);   // 같은 요청 재전송 4건은 보드 replay로(접수 0)
  assert.equal(board.calls.filter(({ name }) => name === 'chat_case_replay').length, 4);
});

test('문자 발송 실패가 접수를 되돌리거나 outbox를 정산하지 않음', async (t) => {
  const original = staff.sendStaffNotice;
  t.after(() => { staff.sendStaffNotice = original; });
  staff.sendStaffNotice = async () => ({ state: 'failed' });
  const r = await call(submit, body());
  assert.deepEqual([r.status, r.body.status, r.body.notice_state], [200, 'created', 'failed']);
  assert.equal(board.calls.some(({ name }) => name.startsWith('chat_outbox_')), false);
});

test('오류 매핑과 기능 스위치', async () => {
  const invalidToken = await call(submit, body(), { headers: { 'x-consult-token': 'B'.repeat(43) } });
  assert.equal(invalidToken.status, 403);
  assert.equal(invalidToken.body.code, 'resume_invalid');
  for (const [response, status, code] of [[{ ok: false }, 503, 'store_unavailable'],
    [{ ok: true, data: { error: 'auth' } }, 403, 'resume_invalid'], [{ ok: true, data: { error: 'bad_request' } }, 400, 'invalid']]) {
    rpc.setRpc(async (name, args) => name === 'chat_case_submit' ? response : board.fn(name, args));
    const r = await call(submit, body());
    assert.deepEqual([r.status, r.body.code], [status, code]);
  }
  process.env.HOME_QUOTE_V2 = '0';
  assert.equal((await call(preview, input())).status, 404);
  assert.equal((await call(submit, body())).status, 404);
});

test('즉시 발송 후 회수가 같은 키를 선점하면 중계 요청은 1건만', async (t) => {
  const env = { STAFF_NOTIFY: 'sms', SUPABASE_URL: 'https://board.test', SUPABASE_ANON_KEY: 'fake-anon',
    CHAT_LOG_KEY: 'fake-board-key', SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'z'.repeat(64) };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  Object.assign(process.env, env);
  const blockedFetch = global.fetch;
  const claims = [], records = new Map(), sent = [];
  const reply = (data) => ({ ok: true, status: 200, json: async () => data });
  global.fetch = async (url, options) => {
    const b = JSON.parse(options.body);
    if (url === 'https://board.test/rest/v1/rpc/staff_notice_claim') return reply(b.p_rows.map((row) => {
      claims.push(row.notice_key);
      const existing = records.get(row.notice_key);
      if (existing) return { ...existing, claimed: false };
      records.set(row.notice_key, row);
      return { ...row, claimed: true };
    }));
    if (url === 'https://board.test/rest/v1/rpc/staff_notice_settle') {
      for (const row of b.p_rows) records.set(row.notice_key, row);
      return reply(1);
    }
    if (url === 'https://relay.test/v1/send') { sent.push(b); return reply({ statusCode: '2000', messageId: 'fake-message' }); }
    return blockedFetch(url);
  };
  const r = await call(submit, body());
  assert.equal(r.body.notice_state, 'accepted');
  assert.equal(board.calls.some(({ name }) => name === 'chat_outbox_settle'), false);
  const sweep = await sweepOutbox();
  assert.deepEqual([sweep.claimed, sweep.accepted], [1, 1]);
  assert.deepEqual(claims, [`${SID}:1:new:1`, `${SID}:1:new:1`]);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(JSON.stringify(sent), /010-0000-01|010000001/);
});

test('판: /api/menus version = 미리보기 menu_version = snapshot menu_version(같은 함수)', () => {
  const { menuVersion } = require('../src/consult/quick-input.js');
  const { menusView } = require('../src/consult/menus-view.js');
  const { buildSnapshot } = require('../src/consult/snapshot.js');
  const data = { menus: [{ id: 3, name: '베이직세트(커피음료 7종)', price: 1000, cat: '커피음료', spec: '인' }],
    travel: { '서울·경기남부': 2000 }, travelIds: { '서울·경기남부': 198 }, fees: { print: 500 }, feeIds: { print: 181 } };
  const v = menusView(data).version;
  assert.strictEqual(menuVersion(data), v);
  assert.strictEqual(buildSnapshot({}, data).menu_version, v);
});

test('커피세트 음료(12-17 확정): 베이직 7종 서버 검증, 실속은 기본 구성, 고른 구성은 스냅샷 줄에', async () => {
  const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');
  const seven = CLASSIC_DRINKS.slice(0, 7);
  const basic = (choices) => input({ items: [{ id: 6, name: '베이직세트(커피음료 7종)', qty: 200, choices }] });
  const reason = async (inp) => (await call(preview, inp)).body.fields?.[0]?.reason;
  assert.equal(await reason(basic([...seven.slice(0, 6), seven[0]])), 'duplicate');
  assert.equal(await reason(basic([...seven.slice(0, 6), '없는 음료'])), 'not_allowed');
  assert.equal(await reason(basic(seven.slice(0, 6))), 'pick_count');
  assert.equal(await reason(input({ items: [{ id: 7, name: '실속세트(커피음료 2종)', qty: 200, choices: ['아메리카노'] }] })), 'not_allowed');
  assert.equal((await call(preview, input({ items: [{ id: 7, name: '실속세트(커피음료 2종)', qty: 200 }] }))).status, 200);
  assert.equal((await call(preview, basic(seven))).status, 200);
  const r = await call(submit, body({ client_key: 'test-key-drinks-1', input: { ...basic(seven), contact: { name: '시험 담당', phone: PHONE } } }));
  assert.equal(r.status, 200);
  const line = (r.body.snapshot?.lines || []).find((l) => l.qid === 6);
  assert.deepEqual(line?.choices, seven);
});

test('간편견적 지문 = 대화 접수가 같은 견적으로 다시 계산한 지문(진행 요청이 변경으로 잡히지 않게 — 실제 모델 R7 재시험)', async () => {
  const first = await call(submit, body({ client_key: 'test-key-fp-1' }));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const a = board.submissions().at(-1);
  const { semanticFp } = require('../src/consult/snapshot.js');
  const { optionsOf } = require('../src/consult/chat-submit.js');
  const lines = (a.p_quote.lines || []).filter((l) => ['menu', 'set', 'drink'].includes(l.type));
  assert.equal(semanticFp({ items: lines, options: optionsOf(a.p_quote) }, a.p_info), a.p_fp);
});

test('재전송 순서(GPT 최종 P1-2): 커밋 뒤 메뉴가 판매 종료되고 가격이 바뀌고 날짜가 지나도 같은 요청은 메뉴·날짜 검증 전에 처음 결과', async () => {
  const dated = body({ input: input({ contact: { name: '시험 담당', phone: PHONE }, event: { date: '2099-01-10', start: '11:15', end: '14:45', region: '198', loc: '확정', address: '시험 장소' } }) });
  const first = await call(submit, dated);
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'created');
  // 메뉴 판매 종료 + 가격 변경
  catalog = { ...catalog, version: 'menu-v9', menus: catalog.menus.map((m) => (m.id === 1 ? { ...m, active: false, price: 9999 } : m)) };
  // 같은 요청 재전송은 그대로 처음 결과(회차·견적), 접수 호출 없음
  const retry = await call(submit, dated);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.replay, true);
  assert.equal(retry.body.status, 'created');
  assert.equal(retry.body.rev, 1);
  assert.deepEqual(retry.body.snapshot, first.body.snapshot);
  assert.equal(retry.body.price_changed, undefined);
  // 날짜가 지난 뒤(서버 시계를 행사일 뒤로) 재전송도 같음
  const RealDate = Date, LATER = new RealDate('2099-02-01T00:00:00Z').getTime();
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [LATER])); } static now() { return LATER; } };
  try {
    const late = await call(submit, dated);
    assert.equal(late.status, 200);
    assert.equal(late.body.rev, 1);
    // 대조: 같은 시점의 새 요청(다른 키)은 지난 날짜로 검증에서 거절됨
    const fresh = await call(submit, { ...dated, client_key: 'test-key-0099', expected_rev: 1, contact_mode: 'keep', consent: undefined,
      input: input({ event: dated.input.event }) });
    assert.equal(fresh.status, 400);
  } finally { global.Date = RealDate; }
  assert.equal(board.submissions().length, 1);
  // 같은 키에 다른 본문은 검증 전에 충돌
  const other = structuredClone(dated); other.input.items[0].qty = 300;
  assert.equal((await call(submit, other)).body.code, 'idempotency_conflict');
});

test('가격 판 재검증(GPT 최종 P1-1): reprice면 메뉴를 다시 읽어 새 가격으로 같은 client_key 재제출, 두 번째도 reprice면 409 price_changed', async () => {
  const inner = board.fn;
  let reprices = 1, seenVersions = [];
  rpc.setRpc(async (name, a) => {
    if (name === 'chat_case_submit') {
      seenVersions.push([a.p_menu_version, a.p_price_version, a.p_quote.lines?.[0]?.price]);
      if (reprices > 0) { reprices--; return { ok: true, data: { error: 'reprice', version: 'menu-v2' } }; }   // 거절은 기록을 남기지 않음(보드 계약)
    }
    return inner(name, a);
  });
  let loads = 0;
  preview.setMenuSource(async (opts) => {
    loads++;
    return opts?.fresh ? { ...catalog, version: 'menu-v2', menus: catalog.menus.map((m) => ({ ...m, price: m.price + 100 })) } : catalog;
  });
  const r = await call(submit, body());
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'created');
  assert.equal(loads, 2);   // 처음 + 거절 뒤 새로 읽음(캐시 건너뜀)
  assert.deepEqual(seenVersions.map((v) => v.slice(0, 2)), [['menu-v1', 'menu-v1'], ['menu-v2', 'menu-v2']]);
  assert.equal(seenVersions[1][2], 4421);   // 새 가격으로 다시 계산
  assert.equal(board.submissions().length, 1);
  assert.equal(board.submissions()[0].p_client_key, 'test-key-0001');
  // 두 번 연속 판이 바뀌면 손님에게 확인 요청
  reprices = 2; seenVersions = [];
  const again = await call(submit, body({ client_key: 'test-key-0002', expected_rev: 1, contact_mode: 'keep', consent: undefined, input: input({ request: { note: '변경' } }) }));
  assert.deepEqual([again.status, again.body.code], [409, 'price_changed']);
  assert.equal(seenVersions.length, 2);
});

test('판(version)이 없는 메뉴(공개 뷰·사본)로는 새 경로 접수를 하지 않음(GPT 최종 P1-1)', async () => {
  preview.setMenuSource(async () => { const { version, ...rest } = catalog; return rest; });
  const r = await call(submit, body());
  assert.deepEqual([r.status, r.body.code], [503, 'menu_unavailable']);
  assert.equal(board.submissions().length, 0);
});

test('보드 금액 판정(GPT 최종 P1-3): mismatch면 고객 응답에 금액 없음·문자는 견적 확인 필요, verified면 금액', async (t) => {
  const original = staff.sendStaffNotice, mode = process.env.STAFF_NOTIFY;
  t.after(() => { staff.sendStaffNotice = original; process.env.STAFF_NOTIFY = mode; });
  process.env.STAFF_NOTIFY = 'sms';
  const sent = [];
  staff.sendStaffNotice = async (n) => { sent.push(n); return { state: 'accepted' }; };
  const inner = board.fn;
  let verdict = { verify_state: 'mismatch', verify_reason: ['line_amount'] };
  rpc.setRpc(async (name, a) => {
    const r = await inner(name, a);
    return name === 'chat_case_submit' && r.data?.ok ? { ...r, data: { ...r.data, ...verdict } } : r;
  });
  const bad = await call(submit, body());
  assert.equal(bad.status, 200);
  assert.doesNotMatch(JSON.stringify(bad.body.snapshot), /"(price|amount|subtotal|vat|total)"/);
  assert.match(sent[0].text, /견적 확인 필요/);
  verdict = { verify_state: 'verified', verify_reason: [] };
  const good = await call(submit, body({ client_key: 'test-key-0002', expected_rev: 1, contact_mode: 'keep', consent: undefined, input: input({ request: { note: '변경' } }) }));
  assert.equal(good.body.status, 'changed');
  assert.match(JSON.stringify(good.body.snapshot), /"subtotal"/);
  assert.doesNotMatch(sent[1].text, /견적 확인 필요/);
});

test('판 일치(홈페이지 격리 X3): /api/menus version = 미리보기·접수 menu_version — 그 값을 보낸 접수는 price_changed 없음', async () => {
  const { menusView } = require('../src/consult/menus-view.js');
  const v = menusView(data).version;
  assert.equal(v, 'menu-v1');
  const r = await call(submit, body({ menu_version: v }));
  assert.equal(r.body.status, 'created');
  assert.ok(!('price_changed' in r.body));
  const other = await call(submit, body({ client_key: 'test-key-0009', expected_rev: 1, contact_mode: 'keep', consent: undefined, menu_version: 'old-version', input: input({ request: { note: '변경' } }) }));
  assert.equal(other.body.price_changed, true);
});

test('간편견적 6탭(12-18): 행사 유형·인원·예산이 보드 상담 정보로, 바꾸면 변경 회차, 옛 형식(최상위 people)·빈 값은 칸 없음', async () => {
  const b = body();
  b.input.event = { ...b.input.event, kind: '기업 행사', people: `예상 200명 / 정확 180명 ${FREE_PHONE}` };
  b.input.request = { budget: '200~300만원' };
  const r = await call(submit, b);
  assert.equal(r.body.status, 'created');
  const [a] = board.submissions();
  assert.equal(a.p_info.event.kind, '기업 행사');
  assert.match(a.p_info.event.people, /^예상 200명 \/ 정확 180명/);
  assert.doesNotMatch(a.p_info.event.people, /010-0000-01/, '인원 칸 자유 글의 전화번호는 가림');
  assert.equal(a.p_info.request.budget, '200~300만원');
  assert.equal(r.body.snapshot.event.kind, '기업 행사');
  assert.equal(r.body.snapshot.request.budget, '200~300만원');
  // 예산만 바꿔도 변경 회차(담당자가 알아야 함)
  const next = { ...b, client_key: 'test-key-0002', expected_rev: 1, contact_mode: 'keep', consent: undefined,
    input: { ...b.input, request: { budget: '300~500만원' } } };
  delete next.input.contact;
  const ch = await call(submit, next);
  assert.equal(ch.body.status, 'changed', JSON.stringify(ch.body));
  // 길이 초과는 400
  const long = body({ client_key: 'test-key-0009' });
  long.input.event = { ...long.input.event, kind: 'x'.repeat(31) };
  long.input.request = { budget: 'y'.repeat(41) };
  const bad = await call(submit, long);
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.fields.map((f) => f.field).sort(), ['event.kind', 'request.budget']);
});

test('간편견적 6탭: 새 칸이 없는 옛 형식 접수는 상담 정보·지문이 예전과 같음(최상위 people은 event.people로)', async () => {
  const b = body({ input: input({ contact: { name: '시험 담당', phone: PHONE }, people: '약 100명' }) });
  assert.equal((await call(submit, b)).body.status, 'created');
  const [a] = board.submissions();
  assert.equal(a.p_info.event.people, '약 100명');
  assert.ok(!('kind' in a.p_info.event) && !('budget' in a.p_info.request), '빈 값은 칸 없음');
  const { buildInfo, semanticFp } = require('../src/consult/snapshot.js');
  const old = { event: { date: '2027-01-01', start: '11:00', end: '14:00' }, request: { note: 'x' } };
  assert.deepEqual(Object.keys(buildInfo(old).event).sort(), ['address', 'date', 'date_tbd', 'end', 'loc', 'region', 'region_label', 'start']);
  assert.equal(semanticFp([], old), semanticFp([], { ...old, event: { ...old.event, kind: '' }, request: { ...old.request, budget: '  ' } }));
});
