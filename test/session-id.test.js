// test/session-id.test.js — 상담 id 서버 계약(보드 #152): 저장·알림·보드 링크의 상담 id는 개인정보 없는 불투명 소문자 UUID만
// 실제 발송 없음 — fetch 모의. 번호는 가짜(010-0000-xxxx)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
});
delete process.env.SLACK_WEBHOOK_LEAD; delete process.env.SLACK_WEBHOOK_QUOTE; delete process.env.STAFF_NOTIFY;
const { chatSid, quickSid, isSafeSid } = require('../src/chat/session-id.js');
const { logChat } = require('../src/integrations/chat-log.js');
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;

const PHONE_SID = '010-0000-9145';   // 전화번호 모양 상담 id(가상 번호)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QUICK_RE = /^quick-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('상담 id 규칙: UUID는 그대로(소문자로), 그 밖은 서버 비밀값 UUID로 — 같은 값은 같은 UUID, 원래 글자 없음', () => {
  const u = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
  assert.equal(chatSid(u), u);
  assert.equal(chatSid(u.toUpperCase()), u, '대문자 UUID는 소문자로');
  const p = chatSid(PHONE_SID);
  assert.match(p, UUID_RE);
  assert.ok(!p.includes('9145') && !p.replace(/-/g, '').includes('01000009145'), '전화번호 글자 없음');
  assert.equal(chatSid(PHONE_SID), p, '같은 값 → 같은 UUID(재접속·진행 중 대화 이어짐)');
  assert.notEqual(chatSid('010-0000-9146'), p);
  assert.match(chatSid('s' + 'lx3k9a2b' + 'q8w7e6r5t4'), UUID_RE, '예전 화면 대체 id도 UUID로');
  assert.equal(chatSid(''), ''); assert.equal(chatSid(undefined), ''); assert.equal(chatSid({ x: 1 }), '');
  // 간편 견적: quick-UUID는 그대로, 예전에 받던 quick-영숫자는 quick-UUID로, 그 밖은 거절(빈 값)
  assert.equal(quickSid('quick-' + u), 'quick-' + u);
  assert.match(quickSid('quick-lx3k9a2bq8w7e6'), QUICK_RE);
  assert.match(quickSid('quick-' + PHONE_SID), QUICK_RE);
  assert.ok(!quickSid('quick-' + PHONE_SID).includes('9145'));
  assert.equal(quickSid(PHONE_SID), '', 'quick- 없는 값은 거절');
  assert.equal(quickSid(u), '', '대화형 UUID는 간편 견적 id 아님');
  assert.ok(isSafeSid(u) && isSafeSid('quick-' + u) && !isSafeSid(PHONE_SID) && !isSafeSid('s123456789'));
  // 서버 비밀값이 다르면 다른 UUID(비밀값 없이 원래 값을 맞춰 볼 수 없음)
  const before = process.env.CHAT_LOG_KEY;
  process.env.CHAT_LOG_KEY = 'other';
  assert.notEqual(chatSid(PHONE_SID), p);
  process.env.CHAT_LOG_KEY = before;
});

test('상담 기록: UUID가 아닌 id는 저장하지 않음(마지막 방어선)', async () => {
  const original = global.fetch;
  const hits = [];
  global.fetch = async (url, o) => { hits.push(JSON.parse(o.body)); return { ok: true, status: 200 }; };
  try {
    assert.deepEqual(await logChat({ sessionId: PHONE_SID, userText: '안녕하세요', reply: '네' }), { ok: false, skipped: 'no session' });
    assert.deepEqual(await logChat({ sessionId: 's1234567890', userText: '안녕하세요', reply: '네' }), { ok: false, skipped: 'no session' });
    assert.equal(hits.length, 0);
    const u = 'quick-6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    assert.equal((await logChat({ sessionId: u, userText: 'a', reply: 'b' })).ok, true);
    assert.equal(hits[0].p_rows[0].session_id, u);
  } finally { global.fetch = original; }
});

test('브라우저: randomUUID가 없어도 대체 id가 UUID 모양(간편 견적은 quick-UUID)', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const src = html.match(/function uuid4\(\)\{[^\n]+\n/)[0] + html.match(/function quickSid\(\)\{[^\n]+\n/)[0];
  const webcrypto = require('crypto').webcrypto;
  const noRandomUUID = { getRandomValues: (a) => webcrypto.getRandomValues(a) };
  const make = new Function('crypto', src + 'return { uuid4, quickSid };');
  for (const c of [noRandomUUID, webcrypto]) {
    const f = make(c);
    const ids = Array.from({ length: 50 }, () => f.uuid4());
    assert.ok(ids.every((x) => UUID_RE.test(x) && x[14] === '4' && '89ab'.includes(x[19])), ids[0]);
    assert.equal(new Set(ids).size, 50);
    assert.match(f.quickSid(), QUICK_RE);
  }
  assert.doesNotMatch(html, /return 's' \+ Date\.now\(\)|'quick-' \+ Date\.now\(\)/, '예전 영숫자 대체 id 없음');
});

// ── 대화형 흐름(일반 상담·재접속·중복 접수·직원 문자 바로가기)
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const V9 = '간편세트(커피음료 4종)';
const PHONE = '010-0000-0199';
const coffee = (n) => tool('calculate_quote', { items: [{ name: V9, servings: n }], region: '용인', startTime: '12:00', eventDate: '2026-12-24', powerAvailable: true });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const start = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. ' + PHONE);

async function run(messages, script, state, sessionId) {
  const calls = { sms: [], board: [], noticeRows: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch, now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 3, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url.includes('/rpc/staff_notice_claim')) { calls.noticeRows.push(...body.p_rows.map((r) => ({ ...r }))); return json(body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null }))); }
    if (url.includes('/rpc/staff_notice_settle')) return json(body.p_rows.length);
    if (url.startsWith('https://api.solapi.com/messages/v4/send')) { calls.sms.push(body.message); return json({ statusCode: '2000', messageId: 'M' + calls.sms.length }); }
    if (url === 'https://sheet.test/lead') return json({});
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0, '모델 응답 다 씀');
  return { ...res.body, calls };
}
const sids = (r) => [...new Set([...r.calls.board.flatMap((b) => b.p_rows.map((x) => x.session_id)), ...r.calls.noticeRows.map((x) => x.session_id)])];

test('일반 상담: 전화번호 모양 id로 접수해도 저장·발송 기록·문자 바로가기는 서버 UUID, 원래 글자 없음', async () => {
  const r = await run([start], [coffee(400), lead(), text('예상 견적이에요.')], undefined, PHONE_SID);
  const want = chatSid(PHONE_SID);
  assert.deepEqual(sids(r), [want], '상담 기록·문자 기록 모두 같은 UUID');
  assert.equal(r.calls.sms.length, 1);
  assert.ok(r.calls.sms[0].text.endsWith('https://board.test/index.html?chat=' + want), '문자 바로가기 = 저장된 상담 id');
  const stored = JSON.stringify([r.calls.board, r.calls.noticeRows, r.calls.sms]);
  assert.ok(!stored.includes(PHONE_SID) && !stored.includes('9145'), '저장·발송 어디에도 원래 id 글자 없음');
});

test('재접속·중복 접수: 같은 예전 id로 이어서 보내면 같은 UUID, 봉인된 상태가 열려 같은 요청 반복은 문자 0건', async () => {
  const legacy = 's' + 'lx3k9a2bq8w7e6r5';   // 예전 화면(randomUUID 없음)이 만든 대체 id — 배포 전에 시작한 대화
  const first = await run([start], [coffee(400), lead(), text('예상 견적이에요.')], undefined, legacy);
  const h = [start, bot(first.reply), user('300잔으로 진행해 주세요.')];
  const go = await run(h, [coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')], first.state, legacy);
  assert.equal(go.calls.sms.length, 1, '진행 요청 1건');
  // 배포 전 서버가 원래 id로 봉인한 상태를 그대로 재현(봉인 칸만 다시 만듦) — 새 서버가 이 봉인을 열어야 전달 기록이 남아 중복 발송이 없음
  const { sealChatState } = require('../src/chat/state-trust.js');
  const { dseal, ...unsealed } = go.state;
  assert.ok(dseal && unsealed.snap && unsealed.dlv, '전달 근거(snap·dlv)가 봉인돼 있음');
  const realNow = Date.now; Date.now = () => Date.UTC(2026, 11, 3, 3);   // 시험 서버 시각과 같게(봉인 유효 시간)
  const oldServerState = sealChatState(unsealed, legacy);
  Date.now = realNow;
  const again = await run([...h, bot(go.reply), user('300잔으로 진행해 주세요.')], [lead({ isUpdate: true }), text('이미 전달됐어요.')], oldServerState, legacy);
  assert.equal(again.calls.sms.length, 0, '같은 요청 반복 0건(상태 봉인은 원래 id 기준이라 배포 전후로 이어짐)');
  assert.deepEqual([...new Set([...sids(first), ...sids(go), ...sids(again)])], [chatSid(legacy)], '재접속해도 한 상담');
});

test('UUID 상담 id는 바뀌지 않음(기존 상담·보드 링크 호환)', async () => {
  const SID = 'aaaaaaaa-2640-4000-8000-000000000152';
  const r = await run([start], [coffee(400), lead(), text('예상 견적이에요.')], undefined, SID);
  assert.deepEqual(sids(r), [SID]);
  assert.ok(r.calls.sms[0].text.endsWith('?chat=' + SID));
});
