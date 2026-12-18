// 견적 통합 개편 C5 안정화(GPT #346 P0·P1) — 실제 모델 없이 모의 도구 호출로 /api/chat 전체 경로를 시험
// 바깥 서비스는 전부 가짜: 모델(api.anthropic.com), 보드 RPC(sb.test), 시트·Slack. 실제 문자·보드·시트로 아무것도 가지 않음. 번호는 가짜(010-0000-01xx)
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead',
});
const { newSid, newToken, hashToken } = require('../src/consult/http.js');
const { runTurn } = require('../src/consult/chat-context.js');
const { handleLead } = require('../src/notification/lead.js');
const { CLASSIC_DRINKS } = require('../src/knowledge/knowledge.js');

const ORIGIN = 'https://foodtruckhouse.com';
const CONSENT = { version: 'privacy-2025-12-04/consent-v1' };
const SEVEN = CLASSIC_DRINKS.slice(0, 7);
const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 't' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const CALC = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2027-03-05', startTime: '11:00', powerAvailable: true };
const LEAD = { contactName: '[시험]', phone: '010-0000-0150', menu: '베이직세트 200잔', region: '강남구', eventDate: '2027-03-05', drinkChoice: SEVEN.join(', ') };

const MENU_ROWS = require('../src/menu/menu-snapshot.json').rows.map((r, i) => ({ ...r, id: r.id ?? 5000 + i, version: 'menu-test-v1' }));
// 가짜 보드: 상담 하나(회차·견적·정보), 저장된 client_key, outbox, 상담 기록
function fakeBoard({ state = 'draft', rev = 0, quote = null, info = null, submitError = null, logFail = false, noop = false, menuVersion = null, bump = 0, verify = null } = {}) {
  const b = { repriced: 0, state, rev, quote, info, menuVersion, bump, verify, keys: new Map(), outbox: [], logs: [], submits: [], calls: [] };
  b.handle = (name, a) => {
    b.calls.push(name);
    if (name === 'chat_resume_check') return [{ valid: true, state: b.state, case_id: b.state === 'active' ? 'case-1' : null }];
    if (name === 'chat_case_current') return b.state === 'active' ? [{ rev: b.rev, quote: b.quote, info: b.info, status_for_customer: 'received' }] : [];
    if (name === 'chat_case_replay') {
      const k = b.keys.get(a.p_client_key);
      return k ? { found: true, match: k.fp === a.p_body_fp, result: k.result, rev: k.rev } : { found: false };
    }
    if (name === 'chat_case_submit') {
      b.submits.push(a);
      if (b.submitError || submitError) return b.submitError || submitError;
      const k = b.keys.get(a.p_client_key);
      if (k) return k.fp === a.p_body_fp ? { ok: true, result: k.result, rev: k.rev, case_id: 'case-1', replay: true, notice_key: k.notice } : { error: 'idempotency_conflict' };
      if (a.p_expected_rev !== b.rev) return { error: 'stale', rev: b.rev, latest: b.quote, latest_info: b.info };
      if (b.repriceAlways) { b.menuVersion = 'menu-test-r' + (++b.repriced); return { error: 'reprice', version: b.menuVersion }; }   // 판이 계속 바뀜(두 번 연속 reprice)
      if (b.menuVersion && a.p_menu_version !== b.menuVersion) return { error: 'reprice', version: b.menuVersion };   // 보드 fix7 판 확인(아무것도 쓰지 않음)
      if (noop) { b.keys.set(a.p_client_key, { fp: a.p_body_fp, result: 'noop', rev: b.rev }); b.logs.push(...(a.p_logs || [])); return { ok: true, result: 'noop', rev: b.rev, case_id: 'case-1' }; }
      const result = b.rev === 0 ? 'new' : 'change';
      b.rev += 1; b.state = 'active'; b.quote = a.p_quote; b.info = a.p_info;
      const notice = `case-1:${b.rev}:${result}`;
      b.keys.set(a.p_client_key, { fp: a.p_body_fp, result, rev: b.rev, notice });
      b.outbox.push(notice); b.logs.push(...(a.p_logs || []));
      return { ok: true, result, rev: b.rev, case_id: 'case-1', notice_key: notice, ...(b.verify ? { verify_state: b.verify, verify_reason: b.verify === 'mismatch' ? ['total'] : [] } : {}) };
    }
    if (name === 'chat_log_add') { if (logFail) return null; b.logs.push(a); return { ok: true }; }
    if (name === 'site_menus_read') return b.menuVersion ? MENU_ROWS.map((r) => ({ ...r, version: b.menuVersion, unit_price: r.unit_price == null ? r.unit_price : r.unit_price + b.bump })) : MENU_ROWS;   // 보드 판(version)이 붙은 메뉴(GPT 최종 P1-1)
    return null;
  };
  return b;
}

async function run({ board, body, script = [], headers = {} }) {
  const queue = [...script];
  const out = { legacy: [], modelCalls: 0 };
  const json = (status, v) => ({ ok: status >= 200 && status < 300, status, json: async () => v, text: async () => JSON.stringify(v) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.anthropic.com/')) { out.modelCalls++; (out.modelBodies = out.modelBodies || []).push(opt.body ? JSON.parse(opt.body) : {}); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://slack.test/') || u === 'https://sheet.test/hook') { out.legacy.push(u); return json(200, {}); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/')) {
      const name = u.split('/').pop(); const a = opt.body ? JSON.parse(opt.body) : {};
      const r = board ? board.handle(name, a) : null;
      return r === null ? json(500, {}) : json(200, r);
    }
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { statusCode: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(s) { this.statusCode = s; return this; },
    json(o) { this.body = o; return this; }, end() { return this; } };
  delete require.cache[require.resolve('../api/chat.js')];
  const handler = require('../api/chat.js');
  try { await handler({ method: 'POST', headers: { origin: ORIGIN, ...headers }, body }, res); }
  finally { global.fetch = realFetch; }
  return { status: res.statusCode, body: res.body, headers: res.headers, ...out };
}

const SID = newSid(), TOKEN = newToken();
const H = { 'x-consult-token': TOKEN };
const turn = (extra) => ({ sid: SID, sessionId: SID, client_key: 'ck-flow-' + (++tid), expected_rev: 0, via: 'home_chat', contact_mode: 'keep', page: 'home', messages: [{ role: 'user', content: '베이직 200잔 견적요' }], ...extra });
const consentTurn = (extra) => turn({ contact_mode: 'replace', consent: CONSENT, input: { contact: { name: '[시험]', phone: '010-0000-0151' } },
  messages: [{ role: 'user', content: '베이직 200잔 견적요' }, { role: 'assistant', content: '견적이에요' }, { role: 'user', content: '견적서 받을 곳: 010-0000-0151' }], ...extra });
const on = () => { process.env.HOME_QUOTE_V2 = '1'; };
const off = () => { delete process.env.HOME_QUOTE_V2; };

test('P0 공통 접수: 동의 턴의 submit_lead → 보드 접수 1건(kind chat), 옛 시트·Slack 0건, 응답에 회차·가린 연락처·카드 음료', async () => {
  on();
  const board = fakeBoard();
  const r = await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(board.submits.length, 1);
  assert.equal(board.submits[0].p_kind, 'chat');
  assert.equal(board.submits[0].p_info.contact.phone, '01000000151', '연락처 칸 번호(모델이 적은 0150 아님)');
  assert.deepEqual(r.legacy, [], '옛 경로(시트·Slack) 발송 없음');
  assert.deepEqual([r.body.status, r.body.rev, r.body.contact_masked.phone], ['created', 1, '***-****-0151']);
  assert.ok(!JSON.stringify(r.body).includes('01000000151'));
  assert.equal(board.outbox.length, 1);
  assert.equal(r.headers['cache-control'], 'no-store');
  off();
});

test('P1 기록 중복 제거·카드 기록: 보드 p_logs는 비우고 상담 기록은 1건, 기록 meta에는 검사 통과 카드만(원본 견적·연락처 없음)', async () => {
  on();
  const board = fakeBoard();
  await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
  assert.equal(board.submits[0].p_logs.length, 1);
  assert.equal(board.submits[0].p_logs[0].content, '견적서 받을 곳: [연락처 가림]', '보드 원문 줄도 연락처 가림');
  const rows = board.logs.filter((l) => Array.isArray(l.p_rows)).flatMap((l) => l.p_rows);
  assert.equal(rows.filter((r) => r.role === 'user').length, 0, '손님 글은 보드 p_logs 한 곳에만(chat_log_add에는 답만)');
  const logText = JSON.stringify(rows);
  assert.ok(!logText.includes('010-0000-0151') && !logText.includes('01000000151'), '기록에 연락처 원문 없음(가림)');
  const am = rows.find((r) => r.role === 'assistant').meta;
  assert.deepEqual(am.case, { client_key: board.submits[0].p_client_key, rev: 1 }, '답 행에 접수 client_key·회차(B9 대조용)');
  assert.equal(am.lead, true);
  const card = am.card;
  assert.equal(card.type, 'quote');
  assert.deepEqual(card.data.lines[0].choices, SEVEN);
  off();
});

test('P0 첫 접수에 동의·연락처 없음: 모델이 번호를 적어도 보드 호출 0, 옛 발송 0, card ask + need_contact', async () => {
  on();
  const board = fakeBoard();
  const r = await run({ board, headers: H, body: turn({ messages: [{ role: 'user', content: '베이직 200잔, 연락처 [연락처 가림]' }] }), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('연락처 남겨 주세요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(board.submits.length, 0);
  assert.deepEqual(r.legacy, []);
  assert.deepEqual([r.body.card, r.body.need_contact], ['ask', true]);
  off();
});

test('P0 모든 handleLead 호출 경로(문의·다회·최소미달·자동 접수 모듈이 직접 부르는 함수)가 새 계약 턴에서는 공통 접수기로, 접수기가 없으면 보류', async () => {
  let calls = 0;
  const store = { submit: async () => { calls++; return { status: 'submitted', kind: 'new', fields: null, delivery: { alert: 'unknown', sheet: 'skip', channel: 'case' } }; } };
  const realFetch = global.fetch; let outbound = 0;
  global.fetch = async () => { outbound++; return { ok: true, status: 200, json: async () => ({}) }; };
  try {
    const out = await runTurn(store, () => handleLead({ contactName: '[시험]', phone: '010-0000-0152', menu: '문의' }, { multiSite: { quote: 'x' } }));
    assert.equal(out.delivery.channel, 'case');
    const held = await runTurn({}, () => handleLead({ contactName: '[시험]', phone: '010-0000-0153' }, {}));
    assert.deepEqual([held.status, held.skippedQuestion], ['not_sent', true]);
    assert.equal(calls, 1);
    assert.equal(outbound, 0, '문자·시트·보드로 나간 요청 없음');
  } finally { global.fetch = realFetch; }
});

test('P1 멱등 순서: 첫 응답 유실 뒤 같은 키·같은 본문 재전송은 모델 없이 저장 결과(200 replay), 같은 키 다른 본문 409, 새 키 옛 회차 409 stale', async () => {
  on();
  const board = fakeBoard();
  const first = consentTurn({ client_key: 'ck-flow-replay-1' });
  await run({ board, headers: H, body: first, script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
  assert.equal(board.rev, 1);
  const again = await run({ board, headers: H, body: JSON.parse(JSON.stringify(first)), script: [] });
  assert.deepEqual([again.status, again.body.replay, again.body.rev, again.body.status, again.modelCalls], [200, true, 1, 'created', 0]);
  // 첫 응답 유실(QA 저장 실패 ii): 재전송 응답에서 접수 답 행(meta.case) 1줄 — rk를 접수 키로 고정해 여러 번 받아도 보드가 한 번만 넣음
  const replayRows = () => board.logs.flatMap((l) => l.p_rows || l).filter((r) => r && r.meta && r.meta.case && r.meta.case.replay);
  assert.deepEqual(replayRows().map((r) => [r.role, r.meta.case.client_key, r.meta.case.rev]), [['assistant', 'ck-flow-replay-1', 1]]);
  await run({ board, headers: H, body: JSON.parse(JSON.stringify(first)), script: [] });
  assert.equal(new Set(replayRows().map((r) => r.meta.rk)).size, 1, '같은 접수 키의 재전송 답 행은 같은 rk');
  const other = await run({ board, headers: H, body: { ...JSON.parse(JSON.stringify(first)), messages: [...first.messages.slice(0, 2), { role: 'user', content: '견적서 받을 곳: 010-0000-0154' }] }, script: [] });
  assert.deepEqual([other.status, other.body.code], [409, 'idempotency_conflict']);
  const stale = await run({ board, headers: H, body: turn({ expected_rev: 0 }), script: [] });
  assert.deepEqual([stale.status, stale.body.code, stale.body.latest.rev, stale.modelCalls], [409, 'stale_rev', 1, 0]);
  assert.equal(board.submits.length, 1);
  off();
});

test('P1 저장 실패는 200 답으로 숨기지 않음: 보드 장애 503, 자격 충돌 403', async () => {
  on();
  for (const [err, status, code] of [[{ error: 'whatever' }, 503, 'store_unavailable'], [{ error: 'session_conflict' }, 403, 'resume_invalid']]) {
    const board = fakeBoard({ submitError: err });
    const r = await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
    assert.deepEqual([r.status, r.body.code, r.body.ok], [status, code, false], JSON.stringify(r.body));
    assert.deepEqual(r.legacy, []);
  }
  off();
});

test('P1 간편견적 → 대화 접수: 새 계산 없으면 이전 견적·지역 key·전기 유지, 진행 요청은 proceed', async () => {
  on();
  const prevQuote = { quote_status: 'ok', subtotal: 820000, vat: 82000, total: 902000, menu_version: 'v1', lines: [{ type: 'set', qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', price: 4000, amount: 800000, choices: SEVEN }] };
  const prevInfo = { contact: { name: '[시험]', phone: '01000000155', email: '' }, event: { date: '2027-03-05', date_tbd: false, start: '11:00', end: '14:00', region: '198', region_label: '서울·경기남부', loc: '확정', address: '[시험] 주소' }, power: { elec: 'yes', gas: 'unknown' }, request: { inquiry: '', offMenu: '', note: '' } };
  const board = fakeBoard({ state: 'active', rev: 1, quote: prevQuote, info: prevInfo });
  const r = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '이대로 진행해 주세요' }] }),
    script: [tool('submit_lead', { contactName: '[시험]', note: '진행 요청' }), text('진행으로 전달했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = board.submits[0];
  assert.equal(a.p_proceed, true);
  assert.deepEqual(a.p_quote.lines, prevQuote.lines, '이전 견적(고른 음료 포함) 그대로 — consult로 덮지 않음');
  assert.deepEqual([a.p_info.event.region, a.p_info.event.start, a.p_info.event.date, a.p_info.power.elec, a.p_info.contact.phone], ['198', '11:00', '2027-03-05', 'yes', '01000000155']);
  assert.equal(a.p_info.request.inquiry, '', '진행 요청은 정보를 바꾸지 않음(보드가 proceed로 판정하게)');
  assert.equal(a.p_fp, require('../src/consult/snapshot.js').semanticFp({ items: prevQuote.lines, options: require('../src/consult/chat-submit.js').optionsOf(prevQuote) }, a.p_info));
  off();
});

test('입구: sid 없는 홈페이지 요청 400, 허용 밖 출처 403, 스위치 꺼지면 sid 있어도 옛 경로(회귀)', async () => {
  on();
  const noSid = await run({ body: { messages: [{ role: 'user', content: '안녕하세요' }], page: 'home' } });
  assert.deepEqual([noSid.status, noSid.body.fields[0].field], [400, 'sid']);
  const bad = await run({ headers: { ...H, origin: 'https://evil.test' }, body: turn() });
  assert.deepEqual([bad.status, bad.body.code], [403, 'origin_denied']);
  off();
  const legacy = await run({ headers: {}, body: { messages: [{ role: 'user', content: '베이직 200잔 견적요' }], sessionId: 'legacy-0001', page: 'test' }, script: [tool('calculate_quote', CALC), text('견적이에요')] });
  assert.equal(legacy.status, 200);
  assert.ok(!('rev' in legacy.body) && !('need_contact' in legacy.body));
});

// ── GPT 재검수(ee927ec) 보완: 같은 회차 재전송·조회 실패·그 회차 견적 복원, 모든 경로 meta.case, 동시 접수 ──
const { readTurn } = require('../src/consult/chat-turn.js');
const { coordinator } = require('../src/consult/chat-submit.js');
const { logChat } = require('../src/integrations/chat-log.js');

test('멱등 보완: 같은 회차 noop 재전송도 모델 전에 replay, 조회 실패 503(stale로 숨기지 않음), 자격 불일치 403, 보드가 준 그 회차 견적으로 복원', async () => {
  on();
  const board = fakeBoard();
  const first = consentTurn({ client_key: 'ck-flow-same-rev' });
  await run({ board, headers: H, body: first, script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
  // 같은 키·본문, 화면이 이미 rev 1을 받아 expected_rev 1로 다시 보낸 경우(회차 일치)도 모델 없이 replay
  const same = await run({ board, headers: H, body: { ...JSON.parse(JSON.stringify(first)), expected_rev: 1 }, script: [] });
  assert.equal(same.status, 409, '본문 지문에 expected_rev가 들어가면 다른 요청 → 충돌');
  const again = await run({ board, headers: H, body: JSON.parse(JSON.stringify(first)), script: [] });
  assert.deepEqual([again.status, again.body.replay, again.modelCalls], [200, true, 0]);
  // 첫 요청이 noop(회차 그대로)이었던 재전송: expected_rev가 최신과 같아도 모델 전에 replay
  const noopBody = turn({ client_key: 'ck-flow-noop', expected_rev: 1 });
  const { turnFp } = require('../src/consult/chat-turn.js');
  const nt = readTurn({ body: noopBody, headers: H }).turn; nt.stateIn = noopBody.state;
  board.keys.set('ck-flow-noop', { fp: turnFp(nt, noopBody.messages, noopBody.state), result: 'noop', rev: 1 });
  const noop = await run({ board, headers: H, body: noopBody, script: [] });
  assert.deepEqual([noop.status, noop.body.replay, noop.body.status, noop.body.rev, noop.modelCalls], [200, true, 'noop', 1, 0]);
  // 조회 실패 → 503
  const h0 = board.handle;
  board.handle = (n, a) => (n === 'chat_case_replay' ? null : h0(n, a));
  const down = await run({ board, headers: H, body: turn({ expected_rev: 1 }), script: [] });
  assert.deepEqual([down.status, down.body.code, down.modelCalls], [503, 'store_unavailable', 0]);
  board.handle = (n, a) => (n === 'chat_case_replay' ? { error: 'auth' } : h0(n, a));
  const auth = await run({ board, headers: H, body: turn({ expected_rev: 1 }), script: [] });
  assert.deepEqual([auth.status, auth.body.code], [403, 'resume_invalid']);
  // 최신이 rev 2로 넘어간 뒤 rev 1 요청 재전송: 보드가 그 회차 견적을 주면 그 견적으로, latest_rev 알림
  const q1 = board.quote, i1 = board.info;
  board.rev = 2;
  board.handle = (n, a) => (n === 'chat_case_replay' ? { found: true, match: true, result: 'new', rev: 1, quote: q1, info: i1, notice_state: 'done', notice_result: 'accepted' } : h0(n, a));
  const old = await run({ board, headers: H, body: JSON.parse(JSON.stringify(first)), script: [] });
  assert.deepEqual([old.status, old.body.rev, old.body.latest_rev, old.body.notice_state, old.body.snapshot.lines[0].choices], [200, 1, 2, 'accepted', SEVEN]);
  board.handle = h0;
  off();
});

test('meta.case 공통 기록: 문의·다회·최소미달·대체 답 등 어느 경로의 logChat이든 접수가 확정된 턴이면 답 행에 같은 client_key·회차', async () => {
  const rows = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opt) => { rows.push(...JSON.parse(opt.body).p_rows); return { ok: true, status: 200, json: async () => ({}) }; };
  try {
    const store = { turn: { clientKey: 'ck-any-path' }, out: { ok: true, rev: 3, status: 'changed' } };
    await runTurn(store, () => logChat({ sessionId: SID, page: 'home', userText: '문의드려요 010-0000-0160', reply: '전달했어요', meta: { inquiry: true } }));
    await runTurn({ turn: { clientKey: 'ck-held' }, out: { need: true } }, () => logChat({ sessionId: SID, page: 'home', userText: '연락처 010-0000-0161', reply: '연락처 칸에 남겨 주세요', meta: {} }));
    await logChat({ sessionId: 'legacy-0002', page: 'index', userText: '안녕', reply: '안녕하세요', meta: { lead: true } });
  } finally { global.fetch = realFetch; }
  const a = rows.filter((r) => r.role === 'assistant');
  assert.deepEqual(a[0].meta.case, { client_key: 'ck-any-path', rev: 3 });
  assert.equal(a[0].meta.inquiry, true);
  assert.equal(rows.filter((r) => r.session_id === SID && r.role === 'user').length, 1, '접수 확정 턴은 손님 줄 없음(보드 p_logs), 보류 턴은 가린 손님 줄');
  assert.ok(!JSON.stringify(rows).includes('010-0000-016'));
  assert.ok(!('case' in a[1].meta) && !('case' in a[2].meta), '보류 턴·옛 경로는 meta.case 없음');
});

test('동시 접수: 같은 턴에 접수 호출 두 개가 동시에 와도 보드 접수 1회, 두 호출 모두 같은 결과', async () => {
  on();
  const board = fakeBoard();
  let release; const gate = new Promise((r) => { release = r; });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const name = String(url).split('/').pop(); const a = opt.body ? JSON.parse(opt.body) : {};
    if (name === 'chat_case_submit') await gate;
    const r = board.handle(name, a);
    return { ok: r !== null, status: r === null ? 500 : 200, json: async () => r, text: async () => JSON.stringify(r) };
  };
  try {
    const body = consentTurn({ client_key: 'ck-flow-concurrent' });
    const t = readTurn({ method: 'POST', headers: { origin: ORIGIN, ...H }, body }).turn;
    Object.assign(t, { state: 'draft', caseId: null, bodyFp: 'fp-concurrent' });
    const store = { turn: t, calcs: [], menuData: { version: 'menu-test-v1' }, messages: body.messages, out: null };
    store.submit = coordinator(store);
    const p = Promise.all([store.submit(LEAD, {}), store.submit(LEAD, {})]);
    await new Promise((r) => setImmediate(r)); release();
    const [x, y] = await p;
    assert.equal(board.submits.length, 1);
    assert.deepEqual(x, y);
    assert.equal(store.out.rev, 1);
  } finally { global.fetch = realFetch; off(); }
});

// ── 실제 모델 시험(R1~R10) 실패 3건 재현·보완 ──
test('R7: 이어서 하는 상담의 "이대로 진행" — 모델이 submit_lead를 안 불러도 서버가 진행 접수, 모델에는 이전 회차 요약(연락처 다시 묻지 말 것)', async () => {
  on();
  const prevQuote = { quote_status: 'ok', menu_version: 'v1', lines: [{ type: 'set', qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', choices: SEVEN }] };
  const prevInfo = { contact: { name: '[시험]', phone: '01000000170', email: '' }, event: { date: '2027-03-05', start: '11:00', end: '14:00', region: '198', region_label: '서울·경기남부' }, power: { elec: 'yes' } };
  const board = fakeBoard({ state: 'active', rev: 1, quote: prevQuote, info: prevInfo });
  const r = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '이대로 진행해 주세요' }] }), script: [text('진행 요청을 담당자에게 전달했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(board.submits.length, 1);
  assert.equal(board.submits[0].p_proceed, true);
  assert.deepEqual(board.submits[0].p_quote.lines, prevQuote.lines);
  assert.equal(r.body.rev, 2);
  const sys = JSON.stringify(r.modelBodies[0].system);
  assert.match(sys, /이미 접수된 상담을 이어서/);
  assert.match(sys, /베이직세트\(커피음료 7종\) 200잔/);
  assert.ok(!sys.includes('01000000170'), '요약에 연락처 원문 없음');
  off();
});

test('R5: 모델이 drinkChoice를 비우고 음료를 메모에만 적어도 손님 글의 음료 7종이 견적 줄 choices·카드로(순서 유지)', async () => {
  on();
  const board = fakeBoard();
  const said = `베이직 음료는 ${SEVEN.join(', ')}로 해 주세요. 견적서 받을 곳: 010-0000-0171`;
  const body = consentTurn({ input: { contact: { name: '[시험]', phone: '010-0000-0171' } }, messages: [{ role: 'user', content: '베이직 200잔' }, { role: 'assistant', content: '견적이에요' }, { role: 'user', content: said }] });
  const lead = { ...LEAD, drinkChoice: '', note: `음료: ${SEVEN.join(', ')}` };
  const r = await run({ board, headers: H, body, script: [tool('calculate_quote', CALC), tool('submit_lead', lead), text('접수했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const set = board.submits[0].p_quote.lines.find((l) => /베이직/.test(l.name));
  assert.deepEqual(set.choices, SEVEN);
  assert.deepEqual(r.body.cards[0].data.lines.find((l) => /베이직/.test(l.name)).choices, SEVEN);
  off();
});

test('응답 답 글의 전화번호는 끝 4자리만(모델이 동의 턴 번호를 옮겨 써도), 옛 경로 답은 그대로', async () => {
  on();
  const board = fakeBoard();
  const r = await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('견적서 받을 곳(010-0000-0151)으로 접수했어요.')] });
  assert.ok(!r.body.reply.includes('010-0000-0151'), r.body.reply);
  assert.match(r.body.reply, /\*\*\*-\*\*\*\*-0151/);
  off();
});

test('draft(접수 전) 상담에 회차 1 이상을 보내면 모델 전에 409 stale_rev latest 0', async () => {
  on();
  const board = fakeBoard();
  const r = await run({ board, headers: H, body: turn({ expected_rev: 1 }), script: [] });
  assert.deepEqual([r.status, r.body.code, r.body.latest.rev, r.modelCalls], [409, 'stale_rev', 0, 0]);
  off();
});

test('접수 턴 답 행 저장 실패: 응답 뒤로 미루지 않고 기다려 화면에 맡김(state.rec) → 다음 요청에서 meta.case 답 행 저장', async () => {
  on();
  const { openChatState } = require('../src/chat/state-trust.js');
  const board = fakeBoard({ logFail: true });
  const r = await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('접수했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'created');
  assert.ok(r.body.state, '맡긴 기록이 든 상태를 돌려줌');
  const st = openChatState(r.body.state, SID);
  assert.equal(typeof st.rec, 'string', '못 넣은 답 행을 암호화해 맡김');
  // 다음 요청(복구 요청)에서 다시 저장 — 답 행에 접수 키·회차
  const board2 = Object.assign(fakeBoard({ state: 'active', rev: 1 }), {});
  const r2 = await run({ board: board2, headers: H, body: { sid: SID, page: 'home', recover: true, state: r.body.state } });   // 홈페이지 조용한 복구: sid·토큰·state만
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  const rows = board2.logs.filter((l) => Array.isArray(l.p_rows)).flatMap((l) => l.p_rows);
  const am = rows.find((x) => x.role === 'assistant');
  assert.ok(am && am.meta.case && am.meta.case.client_key === board.submits[0].p_client_key, '복구된 답 행에 meta.case');
  assert.equal(r2.body.recovered, true);
  assert.ok(!openChatState(r2.body.state, SID).rec, '저장되면 맡긴 기록을 지움');
  assert.equal(r2.modelCalls, 0);
  assert.equal(board2.submits.length, 0, '복구 요청은 접수 없음');
  // 자격 없으면 403
  const board3 = fakeBoard(); const h3 = board3.handle;
  board3.handle = (n, a) => (n === 'chat_resume_check' ? [{ valid: false }] : h3(n, a));
  const r3 = await run({ board: board3, headers: H, body: { sid: SID, page: 'home', recover: true, state: r.body.state } });
  assert.equal(board3.logs.length, 0, '자격 없으면 다시 저장 안 함');
  assert.equal(r3.status, 403);
  off();
});

test('진행 요청이 noop인 턴(진행 중 상담)에도 답 행(meta.case)이 상담 기록에 남음 — 홈페이지 E2E 810bcc54', async () => {
  on();
  const prevQuote = { quote_status: 'ok', menu_version: 'v1', lines: [{ type: 'set', qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', choices: SEVEN }] };
  const prevInfo = { contact: { name: '[시험]', phone: '01000000170', email: '' }, event: { date: '2027-03-05', start: '11:00', end: '14:00', region: '198', region_label: '서울·경기남부' }, power: { elec: 'yes' } };
  const board = fakeBoard({ state: 'active', rev: 2, quote: prevQuote, info: prevInfo, noop: true });
  const body = turn({ expected_rev: 2, messages: [{ role: 'user', content: '베이직 200잔 견적요' }, { role: 'assistant', content: '견적이에요' }, { role: 'user', content: '이대로 진행해 주세요' }] });
  const r = await run({ board, headers: H, body, script: [text('진행 요청을 담당자에게 전달했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'noop');
  const rows = board.logs.filter((l) => Array.isArray(l.p_rows)).flatMap((l) => l.p_rows);
  const am = rows.find((x) => x.role === 'assistant');
  assert.ok(r.body.reply.trim(), '빈 답을 보내지 않음(모델의 "전달했어요" 문장이 보정으로 빠져도 서버 문장)');
  assert.ok(am, '답 행 있음');
  assert.equal(am.content, r.body.reply, '기록된 답 = 손님이 본 답');
  assert.equal(am.meta.case.client_key, body.client_key);
  off();
});

// ── GPT 재검수(12-18) P1-01·P1-02·P1-03: 실제 /api/chat 경로(모의 모델·모의 보드) ──
const PREV_INPUT = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2027-03-05', startTime: '11:00', powerAvailable: true };
const prevCase = (extra = {}) => ({ state: 'active', rev: 1,
  quote: { quote_status: 'ok', menu_version: 'menu-test-v1', lines: [{ type: 'set', qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', price: 3500, amount: 700000, choices: SEVEN }], subtotal: 700000, ...extra },
  info: { contact: { name: '[시험]', phone: '01000000180', email: '' }, event: { date: '2027-03-05', start: '11:00', end: '14:00', region_label: '강남구' }, power: { elec: 'yes' } } });
const priceOf = (q) => (q.lines || []).find((l) => /베이직/.test(l.name)).price;
const MONEY = /\d{1,3}(?:,\d{3})+\s*원|\d+\s*만\s*원/;

test('P1-01 가격 변경 뒤 대화 진행 요청: 이번 턴 계산이 없어도 이전 회차 계산 입력으로 최신 가격을 다시 계산해 같은 키로 재제출, 입력이 없으면 같은 옛 판으로 다시 내지 않고 바로 409', async () => {
  on();
  // 메뉴 캐시를 옛 판(v1)으로 채움
  await run({ board: fakeBoard(), headers: H, body: turn({ messages: [{ role: 'user', content: '안녕하세요' }] }), script: [text('안녕하세요')] });
  const board = fakeBoard({ ...prevCase({ calc_input: PREV_INPUT }), menuVersion: 'menu-test-v2', bump: 1 });
  const r = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '이대로 진행해 주세요' }] }), script: [text('진행 요청을 전달했어요. 총 700,000원입니다.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(board.submits.map((a) => a.p_menu_version), ['menu-test-v1', 'menu-test-v2']);
  assert.equal(board.submits[0].p_client_key, board.submits[1].p_client_key);
  const fresh = board.submits[1].p_quote;
  assert.equal(board.submits[1].p_proceed, true);
  assert.ok(priceOf(fresh) > 3500, '최신 가격으로 다시 계산: ' + priceOf(fresh));
  assert.deepEqual(fresh.lines.find((l) => /베이직/.test(l.name)).choices, SEVEN, '이전에 고른 음료 유지');
  assert.deepEqual(fresh.calc_input.items, PREV_INPUT.items);
  assert.equal(r.body.price_changed, true);
  assert.ok(!r.body.reply.includes('700,000'), '옛 가격 답 없음: ' + r.body.reply);
  // 계산 입력이 없는 예전 회차: 옛 판으로 두 번 내지 않고 1번 거절 뒤 바로 재확인
  const old = fakeBoard({ ...prevCase(), menuVersion: 'menu-test-v3', bump: 2 });
  const r2 = await run({ board: old, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '이대로 진행해 주세요' }] }), script: [text('전달했어요')] });
  assert.equal(r2.status, 409, JSON.stringify(r2.body));
  assert.equal(r2.body.code ?? r2.body.error, 'price_changed');
  assert.equal(old.submits.length, 1);
  off();
});

test('P1-02 변경·비교 선택이 섞인 진행 요청은 이전 견적으로 먼저 접수하지 않음 — 수량 변경은 새 계산으로 1번만, 세트 변경·비교 선택은 모델에 맡김, 단순 진행은 서버 선접수', async () => {
  on();
  const qtyBoard = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const r = await run({ board: qtyBoard, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '300잔으로 변경하고 진행해 주세요' }] }),
    script: [tool('calculate_quote', { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] }), tool('submit_lead', { ...LEAD, menu: '베이직세트 300잔' }), text('300잔으로 바꿔 진행 요청을 전달했어요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(qtyBoard.submits.length, 1, '200잔 선접수 없이 1번');
  assert.equal(qtyBoard.submits[0].p_quote.lines.find((l) => /베이직/.test(l.name)).qty, 300);
  assert.equal(qtyBoard.submits[0].p_proceed, true);
  for (const said of ['클래식세트로 바꿔서 진행해 주세요', '두 번째 견적으로 진행해 주세요', 'B안으로 진행 부탁드려요', '삼백 잔으로 진행해 주세요']) {
    const b = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const x = await run({ board: b, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: said }] }), script: [text('어떤 조건으로 바꿀지 확인할게요.')] });
    assert.equal(x.status, 200, said + JSON.stringify(x.body));
    assert.equal(b.submits.length, 0, said + ': 이전 견적 선접수 없음');
  }
  const simple = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const y = await run({ board: simple, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '네 진행해 주세요' }] }), script: [text('전달했어요.')] });
  assert.equal(simple.submits.length, 1);
  assert.equal(simple.submits[0].p_quote.lines.find((l) => /베이직/.test(l.name)).qty, 200);
  assert.equal(y.status, 200);
  off();
});

test('P1-03 보드 mismatch 판정이면 답 글·대화 기록에도 금액 없음(카드·스냅샷과 같게), 다시 계산한 턴은 옛 가격 답 대신 서버 문장', async () => {
  on();
  const board = fakeBoard({ verify: 'mismatch' });
  const r = await run({ board, headers: H, body: consentTurn(), script: [tool('calculate_quote', CALC), tool('submit_lead', LEAD), text('총 1,234,000원으로 접수했어요. 부가세 포함 1,357,400원이에요.')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.doesNotMatch(r.body.reply, MONEY, r.body.reply);
  assert.match(r.body.reply, /담당자가 확인해 안내/);
  const logged = JSON.stringify(board.logs);
  assert.ok(!logged.includes('1,234,000') && !logged.includes('1,357,400'), '대화 기록에도 모델 금액 없음');
  assert.ok(logged.includes('담당자가 확인해 안내'), '기록된 답 = 손님이 본 답');
  assert.doesNotMatch(JSON.stringify(r.body.cards || []), /"(price|amount|subtotal|vat|total)"/);
  off();
});

test('N1(독립 재검수 12-18): 진행 요청 화이트리스트 — 지역·시간·음료가 덧붙은 진행은 선접수 0건, 단순 진행만 이전 견적으로 1건', async () => {
  on();
  for (const said of ['장소는 수원으로 해서 진행해 주세요', '부산에서 진행해 주세요', '오후로 해서 진행해 주세요', '음료는 아이스 라떼로 진행해 주세요']) {
    const b = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const x = await run({ board: b, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: said }] }), script: [text('바뀐 조건을 확인할게요.')] });
    assert.equal(x.status, 200, said + JSON.stringify(x.body));
    assert.equal(b.submits.length, 0, said + ': 이전 견적 선접수 없음');
  }
  for (const said of ['네 진행해 주세요', '이대로 진행해 주세요', '좋아요 그대로 진행 부탁드려요']) {
    const b = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const y = await run({ board: b, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: said }] }), script: [text('전달했어요.')] });
    assert.equal(y.status, 200, said);
    assert.equal(b.submits.length, 1, said + ': 단순 진행은 선접수 1건');
    assert.equal(b.submits[0].p_proceed, true);
  }
  off();
});

// ── 독립 재검수 4차(12-18) N5·N6: 비교 견적 뒤 진행·비교 확인 질문 뒤 진행·위/앞 견적 ──
const CMP_HOLD_TEXT = '확인을 위해 진행할 견적의 메뉴와 수량을 한 번 더 말씀해 주시겠어요? 말씀하신 견적 그대로 담당자에게 전달해 드릴게요.';
test('N5(a): 활성 상담(200잔)에서 "300잔이면 얼마예요?" 비교 뒤 "이대로 진행해 주세요" → 200잔 선접수 0건, 300잔으로 접수 1건', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '300잔이면 얼마예요?' }] }),
    script: [tool('calculate_quote', { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] }), text('300잔이면 이렇게 돼요.')] });
  assert.equal(ask.status, 200, JSON.stringify(ask.body));
  assert.equal(board.submits.length, 0, '비교 질문 턴은 접수 없음');
  const go = await run({ board, headers: H, body: turn({ expected_rev: 1, state: ask.body.state,
    messages: [{ role: 'user', content: '300잔이면 얼마예요?' }, { role: 'assistant', content: ask.body.reply }, { role: 'user', content: '이대로 진행해 주세요' }] }),
    script: [text('진행 요청을 전달했어요.')] });
  assert.equal(go.status, 200, JSON.stringify(go.body));
  assert.equal(board.submits.filter((a) => a.p_quote.lines.find((l) => /베이직/.test(l.name)).qty === 200).length, 0, '옛 200잔 선접수 없음');
  assert.equal(board.submits.length, 1, '접수 1건: ' + JSON.stringify(board.submits.map((a) => a.p_quote.lines.map((l) => l.qty))));
  assert.equal(board.submits[0].p_quote.lines.find((l) => /베이직/.test(l.name)).qty, 300);
  off();
});

test('N5(b)·N6: 직전 답이 비교 확인 질문이면 "진행해 주세요" 선접수 0건, "위/앞 견적으로 진행" 선접수 0건, 비교 없는 "네 진행해 주세요"는 1건', async () => {
  on();
  const held = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const r = await run({ board: held, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '300잔이면요?' }, { role: 'assistant', content: CMP_HOLD_TEXT }, { role: 'user', content: '진행해 주세요' }] }), script: [text('어떤 견적으로 진행할까요?')] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(held.submits.length, 0, '확인 질문 뒤 진행은 선접수 없음');
  for (const said of ['위 견적으로 진행해 주세요', '앞 견적으로 진행해 주세요', '방금 견적으로 진행해 주세요']) {
    const b = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    await run({ board: b, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: said }] }), script: [text('어떤 견적인지 확인할게요.')] });
    assert.equal(b.submits.length, 0, said);
  }
  const plain = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  await run({ board: plain, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '네 진행해 주세요' }] }), script: [text('전달했어요.')] });
  assert.equal(plain.submits.length, 1);
  off();
});

test('R1(독립 재검수 4차): 비교 견적 뒤 "이대로 진행"의 접수가 실패하면 오류 응답 — 두 번 연속 reprice는 409 price_changed, 보드 장애는 503, 접수 완료 문구 없음', async () => {
  on();
  for (const [setup, status, code] of [[(b) => { b.repriceAlways = true; }, 409, 'price_changed'], [(b) => { b.submitError = { error: 'whatever' }; }, 503, 'store_unavailable']]) {
    const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const ask = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '300잔이면 얼마예요?' }] }),
      script: [tool('calculate_quote', { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] }), text('300잔이면 이렇게 돼요.')] });
    assert.equal(ask.status, 200);
    setup(board);
    const go = await run({ board, headers: H, body: turn({ expected_rev: 1, state: ask.body.state,
      messages: [{ role: 'user', content: '300잔이면 얼마예요?' }, { role: 'assistant', content: ask.body.reply }, { role: 'user', content: '이대로 진행해 주세요' }] }),
      script: [text('진행 요청을 담당자에게 전달했어요.')] });
    assert.deepEqual([go.status, go.body.code], [status, code], JSON.stringify(go.body));
    assert.doesNotMatch(JSON.stringify(go.body), /전달했어요|접수했어요/, '접수 완료 문구 없음');
  }
  off();
});

test('R2(독립 재검수 4차): 비교 대기 턴의 모델 안내에 "이전 회차로 다시 계산·접수하지 말 것", 평소 턴에는 없음', () => {
  const { caseNoteText } = require('../src/consult/chat-submit.js');
  const cur = { rev: 1, quote: { lines: [{ type: 'set', name: '베이직세트', qty: 200, unit: '잔' }] }, info: {} };
  assert.match(caseNoteText(cur, false, true), /비교.*확인 대기.*다시 계산하거나 접수하지 말고/);
  assert.doesNotMatch(caseNoteText(cur, false), /확인 대기/);
});

// ── 교차 검수(12-18, Codex 대신) P1-a·b·c, P2-1·2·3 ──
const qtyOf = (a) => a.p_quote.lines.find((l) => /베이직/.test(l.name)).qty;
const cmpAsk = async (board, said) => run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: said }] }),
  script: [tool('calculate_quote', { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] }), text('300잔이면 이렇게 돼요. 이대로 할까요?')] });
const goTurn = (ask, said, extra = {}) => turn({ expected_rev: 1, state: ask.body.state, ...extra,
  messages: [{ role: 'user', content: '300잔이면요?' }, { role: 'assistant', content: ask.body.reply }, { role: 'user', content: said }] });

test('X-P1a: "300잔이면요?"(견적 문의 표현 아님)로 계산만 한 턴도 비교 봉인 → "네 진행해 주세요"는 200잔 선접수 0건, 300잔 접수 1건', async () => {
  on();
  for (const q of ['300잔이면요?', '300잔으로 하면 어떻게 돼요?']) {
    const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const ask = await cmpAsk(board, q);
    assert.equal(board.submits.length, 0);
    await run({ board, headers: H, body: goTurn(ask, '네 진행해 주세요'), script: [text('진행 요청을 전달했어요.')] });
    assert.deepEqual(board.submits.map(qtyOf), [300], q);
  }
  off();
});

test('X-P1b·P2-1·P2-2: 봉인된 300잔이 있는데 모델이 옛 200잔으로 계산·접수해도 300잔으로 접수, 답은 서버 문장, 모델 접수 입력(메모) 유지', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  const go = await run({ board, headers: H, body: goTurn(ask, '이대로 진행해 주세요'),
    script: [tool('calculate_quote', PREV_INPUT), tool('submit_lead', { note: '[시험] 주차 안내 필요' }), text('200잔 1,000,000원으로 진행 요청을 전달했어요.')] });
  assert.equal(go.status, 200, JSON.stringify(go.body));
  assert.deepEqual(board.submits.map(qtyOf), [300]);
  assert.doesNotMatch(go.body.reply, /200잔|1,000,000/);
  assert.match(go.body.reply, /접수했어요/);
  assert.match(JSON.stringify(board.submits[0].p_info || {}), /주차 안내/, '모델이 넣은 메모가 비교 접수에도 들어감');
  off();
});

test('X-P1c(5차 F1 기준 반영): 비교 봉인 상태의 진행 버튼(proceed:true) — 단순 진행 글이면 300잔 접수, 단순 진행이 아닌 글("그걸로요")이면 옛 200잔도 봉인 재계산도 접수 없이 확인 질문', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  await run({ board, headers: H, body: goTurn(ask, '진행할게요', { proceed: true }), script: [tool('submit_lead', {}), text('전달했어요.')] });
  assert.deepEqual(board.submits.map(qtyOf), [300]);
  const b2 = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask2 = await cmpAsk(b2, '300잔이면 얼마예요?');
  const r2 = await run({ board: b2, headers: H, body: goTurn(ask2, '그걸로요', { proceed: true }), script: [tool('submit_lead', {}), text('전달했어요.')] });
  assert.equal(b2.submits.length, 0);
  assert.match(r2.body.reply || '', /메뉴와 수량을 한 번 더/);
  off();
});

test('X-P2-3: 비교 접수가 503으로 실패한 턴의 대화 기록 답 행은 실패 문장(완료 문구·손님이 못 본 금액 없음)', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  board.submitError = { error: 'whatever' }; board.logs.length = 0;
  const go = await run({ board, headers: H, body: goTurn(ask, '이대로 진행해 주세요'), script: [text('진행 요청을 담당자에게 전달했어요.')] });
  assert.equal(go.status, 503);
  const rows = board.logs.flatMap((l) => l.p_rows || []).filter((r) => r.role === 'assistant');
  assert.ok(rows.length >= 1, '답 행은 남음');
  assert.ok(rows.every((r) => !/전달했어요|원/.test(r.content) && /접수되지 않았어요/.test(r.content)), JSON.stringify(rows.map((r) => r.content)));
  off();
});

// ── 재검수 5차(12-18) F1: 비교 대기 중 "조건 변경 + 진행"은 봉인된 옛 조건으로 서버가 접수하지 않음 ──
test('F1(a): 봉인 300잔 상태에서 "장소는 수원으로 해서 진행해 주세요" + 모델 계산 없이 submit_lead만 → 봉인 재계산 접수 0건, 확인 질문', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  const go = await run({ board, headers: H, body: goTurn(ask, '장소는 수원으로 해서 진행해 주세요'), script: [tool('submit_lead', {}), text('전달했어요.')] });
  assert.equal(board.submits.length, 0, JSON.stringify(board.submits.map(qtyOf)));
  assert.match(go.body.reply || '', /메뉴와 수량을 한 번 더/);
  off();
});

test('F1(b)·(c): 같은 문장에 모델이 수원으로 계산하면 그 계산으로 접수 1건, "네 진행해 주세요"는 봉인 300잔 접수 1건', async () => {
  on();
  const b1 = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const a1 = await cmpAsk(b1, '300잔이면 얼마예요?');
  await run({ board: b1, headers: H, body: goTurn(a1, '장소는 수원으로 해서 진행해 주세요'),
    script: [tool('calculate_quote', { ...PREV_INPUT, region: '수원시', items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] }), tool('submit_lead', {}), text('전달했어요.')] });
  assert.deepEqual(b1.submits.map(qtyOf), [300]);
  assert.equal(b1.submits[0].p_quote.calc_input.region, '수원시', '봉인된 강남이 아닌 손님이 말한 수원 계산으로 접수');
  const b2 = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const a2 = await cmpAsk(b2, '300잔이면 얼마예요?');
  await run({ board: b2, headers: H, body: goTurn(a2, '네 진행해 주세요'), script: [text('전달했어요.')] });
  assert.deepEqual(b2.submits.map(qtyOf), [300]);
  off();
});

// ── Codex 교차 검수(12-18) C1~C6 ──
const p300 = { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] };
test('C1: 봉인 300잔에서 "400잔으로 변경해서 진행" + 모델이 300잔 계산·접수 → 접수 0건 / "장소는 부산으로 바꿔서 진행" + 모델이 강남 그대로 계산 → 접수 0건', async () => {
  on();
  for (const said of ['400잔으로 변경해서 진행해 주세요', '장소는 부산으로 바꿔서 진행해 주세요']) {
    const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
    const ask = await cmpAsk(board, '300잔이면 얼마예요?');
    await run({ board, headers: H, body: goTurn(ask, said), script: [tool('calculate_quote', p300), tool('submit_lead', {}), text('전달했어요.')] });
    assert.equal(board.submits.length, 0, said + ' ' + JSON.stringify(board.submits.map(qtyOf)));
  }
  off();
});

test('C2: 활성 상담 "300잔이면 얼마예요?"에 모델이 계산·submit_lead → 접수 0건(비교로 봉인) / 봉인 뒤 "50잔으로 진행" 계산 실패 → 이전 200잔 접수 0건', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '300잔이면 얼마예요?' }] }), script: [tool('calculate_quote', p300), tool('submit_lead', {}), text('300잔이면 이렇게 돼요.')] });
  assert.equal(board.submits.length, 0, JSON.stringify(board.submits.map(qtyOf)));
  assert.ok(ask.body.state && ask.body.state.cmp, '비교로 봉인');
  const b2 = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const a2 = await cmpAsk(b2, '300잔이면 얼마예요?');
  await run({ board: b2, headers: H, body: goTurn(a2, '50잔으로 진행해 주세요'), script: [tool('calculate_quote', { ...PREV_INPUT, items: [{ name: '베이직세트(커피음료 7종)', servings: 50 }] }), tool('submit_lead', {}), text('전달했어요.')] });
  assert.equal(b2.submits.length, 0, JSON.stringify(b2.submits.map(qtyOf)));
  off();
});

test('C3: "행사 장소가 부산으로 바뀌었어요" 뒤 "말씀드린 조건으로 진행해 주세요"는 이전 강남 회차 선접수 0건', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  await run({ board, headers: H, body: turn({ expected_rev: 1, messages: [{ role: 'user', content: '행사 장소가 부산으로 바뀌었어요' }, { role: 'assistant', content: '확인해 볼게요.' }, { role: 'user', content: '말씀드린 조건으로 진행해 주세요' }] }), script: [text('부산 기준으로 다시 계산해 드릴게요.')] });
  assert.equal(board.submits.length, 0);
  off();
});

test('C4: rev1에서 봉인한 비교 견적을 보드 rev2 뒤에 그대로 보내면 봉인 견적 접수 0건(확인 질문)', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  board.rev = 2;   // 그 사이 다른 회차(장소 변경 등)
  const go = await run({ board, headers: H, body: turn({ expected_rev: 2, state: ask.body.state, messages: [{ role: 'user', content: '300잔이면요?' }, { role: 'assistant', content: ask.body.reply }, { role: 'user', content: '이대로 진행해 주세요' }] }), script: [text('전달했어요.')] });
  assert.equal(board.submits.length, 0, JSON.stringify(board.submits.map(qtyOf)));
  assert.match(go.body.reply || '', /메뉴와 수량을 한 번 더/);
  off();
});

test('C5: 수원으로 계산해 접수하면 보드 행사 정보(region_label)도 수원', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  await run({ board, headers: H, body: goTurn(ask, '장소는 수원으로 해서 진행해 주세요'), script: [tool('calculate_quote', { ...p300, region: '수원시' }), tool('submit_lead', {}), text('전달했어요.')] });
  assert.equal(board.submits.length, 1);
  assert.equal(board.submits[0].p_info.event.region_label, '수원시');
  off();
});

test('C6: 접수 실패(503) 턴의 기록에 미확정 금액(도구 결과·카드)이 남지 않음', async () => {
  on();
  const board = fakeBoard(prevCase({ calc_input: PREV_INPUT }));
  const ask = await cmpAsk(board, '300잔이면 얼마예요?');
  board.submitError = { error: 'whatever' }; board.logs.length = 0;
  await run({ board, headers: H, body: goTurn(ask, '이대로 진행해 주세요'), script: [tool('calculate_quote', PREV_INPUT), tool('submit_lead', {}), text('전달했어요.')] });
  const rows = board.logs.flatMap((l) => l.p_rows || []).filter((r) => r.role === 'assistant');
  assert.ok(rows.length >= 1);
  assert.doesNotMatch(JSON.stringify(rows), /700000|700,000|1050000|1,050,000/);
  off();
});
