// test/session-id.test.js — 상담 id 계약 v2(#279, 보드 #152): 상담 id는 서버만 만들고, 저장·알림·보드 링크에는 개인정보 없는 불투명 UUID만
// 배포 경계: 배포 전 서버(출시 후보 9ddc1e1)가 실제로 남긴 봉인 상태·영수증(test/fixtures/sid-v1-*.json, make-sid-v1-fixture.js로 생성)을
// 새 서버가 이어받아 기존 상담 id·?chat= 링크·문자 선점 키가 끊기거나 중복되지 않는지 확인. 실제 발송 없음 — 바깥 서비스 전부 가짜, 번호는 가짜
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const F = require('./fixtures/make-sid-v1-fixture.js');

function useEnv(kind) {
  for (const k of [...F.UNSET, 'SHEET_WEBHOOK_URL', 'LEAD_SMS_ENABLED', 'STAFF_ALERT_TO', 'SMS_RELAY_URL', 'SMS_RELAY_TOKEN', 'SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER', 'ANTHROPIC_API_KEY']) delete process.env[k];
  Object.assign(process.env, F.ENV[kind]);
}
useEnv('chat');
const { resolveSid, readToken, isSafeSid, MAX_RAW } = require('../src/chat/session-id.js');
const { logChat } = require('../src/integrations/chat-log.js');
const chat = require('../api/chat.js');
const notify = require('../api/notify.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const V1_CHAT = require('./fixtures/sid-v1-chat.json');
const V1_QUICK = require('./fixtures/sid-v1-quick.json');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const QUICK_RE = /^quick-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PHONE_SID = '010-0000-9145';   // 전화번호 모양 상담 id(가상 번호)

// ── 규칙(단위)
test('발급: 빈 값 → 서버가 무작위 UUID(간편 견적은 quick-UUID)와 서명 표를 만듦, 표는 그 종류에서만 통함', () => {
  useEnv('chat');
  const a = resolveSid('', 'chat'), b = resolveSid('', 'chat'), q = resolveSid(undefined, 'quick');
  assert.deepEqual([a.how, q.how], ['new', 'new']);
  assert.match(a.sid, UUID_RE); assert.match(q.sid, QUICK_RE); assert.notEqual(a.sid, b.sid);
  assert.match(a.token, /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(resolveSid(a.token, 'chat'), { ...a, how: 'signed' }, '표를 돌려주면 같은 id');
  assert.equal(readToken(a.token, 'quick'), '', '대화형 표는 간편 견적에서 안 통함');
  assert.equal(readToken(q.token, 'chat'), '');
  assert.ok(isSafeSid(a.sid) && isSafeSid(q.sid) && !isSafeSid(a.token) && !isSafeSid(PHONE_SID));
});

test('서명 없는 값·위조 표: 그대로 쓰지 않고 서버 비밀값 UUID로(같은 값 → 같은 UUID, 원래 글자 없음)', () => {
  useEnv('chat');
  const p = resolveSid(PHONE_SID, 'chat');
  assert.equal(p.how, 'derived'); assert.match(p.sid, UUID_RE);
  assert.ok(!p.sid.includes('9145') && !p.sid.replace(/-/g, '').includes('01000009145'), '전화번호 글자 없음');
  assert.equal(resolveSid(PHONE_SID, 'chat').sid, p.sid, '재접속해도 같은 상담');
  assert.notEqual(resolveSid('010-0000-9146', 'chat').sid, p.sid);
  // UUID 모양 안에 숫자를 박은 값(GPT 7574601728 #1): 예전 서버 증명이 없으면 그대로 저장하지 않음
  const shaped = '01000009-1450-4000-8000-010000009145';
  const s = resolveSid(shaped, 'chat');
  assert.equal(s.how, 'derived'); assert.notEqual(s.sid, shaped); assert.ok(!s.sid.includes('9145'));
  // 위조 표(서명 틀림) → 표 안의 id를 쓰지 않음
  const good = resolveSid('', 'chat');
  const forged = good.sid + '.' + 'A'.repeat(22);
  assert.equal(resolveSid(forged, 'chat').how, 'derived'); assert.notEqual(resolveSid(forged, 'chat').sid, good.sid);
  // 증명(proves)은 UUID 모양에만 — 그 밖의 값은 증명이 있어도 원래 글자를 쓰지 않음
  assert.equal(resolveSid(PHONE_SID, 'chat', { proves: () => true }).how, 'derived');
  assert.equal(resolveSid(shaped, 'chat', { proves: (x) => x === shaped }).sid, shaped, '예전 서버가 증명한 UUID는 그대로');
});

test('길이: 100자 넘는 값은 자르지 않고 버림 — 앞 100자가 같은 두 값이 같은 상담이 되지 않음', () => {
  useEnv('chat');
  const head = 'x'.repeat(MAX_RAW);
  const a = resolveSid(head + 'a', 'chat'), b = resolveSid(head + 'b', 'chat');
  assert.deepEqual([a.how, b.how], ['new', 'new']); assert.notEqual(a.sid, b.sid);
  assert.equal(resolveSid(head, 'chat').how, 'derived', '100자까지는 값 그대로 비밀값 UUID');
});

test('비밀값 없음: 고정 문자열로 대신하지 않고 id 없음(no_key) — 열쇠를 바꾸면 진행 중 표만 무효', () => {
  useEnv('chat');
  const t = resolveSid('', 'chat');
  delete process.env.CHAT_LOG_KEY;
  assert.deepEqual(resolveSid('', 'chat'), { sid: '', token: '', how: 'no_key' });
  assert.deepEqual(resolveSid(t.token, 'quick'), { sid: '', token: '', how: 'no_key' });
  process.env.CHAT_LOG_KEY = 'rotated';
  const r = resolveSid(t.token, 'chat');
  assert.equal(r.how, 'derived', '예전 열쇠 표 → 새 id로 이어짐(이미 저장된 id는 무작위 값이라 영향 없음)');
  assert.notEqual(r.sid, t.sid);
  useEnv('chat');
});

test('상담 기록: UUID가 아닌 id는 저장하지 않음(마지막 방어선)', async () => {
  const original = global.fetch;
  const hits = [];
  global.fetch = async (url, o) => { hits.push(JSON.parse(o.body)); return { ok: true, status: 200 }; };
  try {
    assert.deepEqual(await logChat({ sessionId: PHONE_SID, userText: '안녕하세요', reply: '네' }), { ok: false, skipped: 'no session' });
    const tok = resolveSid('', 'quick').token;
    assert.deepEqual(await logChat({ sessionId: tok, userText: 'a', reply: 'b' }), { ok: false, skipped: 'no session' }, '표(서명 포함)는 저장 안 함');
    assert.equal(hits.length, 0);
    const u = 'quick-6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    assert.equal((await logChat({ sessionId: u, userText: 'a', reply: 'b' })).ok, true);
    assert.equal(hits[0].p_rows[0].session_id, u);
  } finally { global.fetch = original; }
});

test('브라우저: 상담 id를 만들지 않음 — 대화형은 서버 표를 받아 저장, 간편 견적은 보내기 전에 서버 표를 받음', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /randomUUID|getRandomValues|function uuid4|function quickSid/, '화면이 id를 만들지 않음');
  assert.match(html, /sidV: 2/);
  assert.match(html, /sessionId = data\.sessionId/);
  assert.match(html, /issueSid:'quick'/);
});

// ── 대화형 흐름
const { user, bot, coffee, lead, text } = F;
const START = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. 010-0000-0199');
async function runChat(body, script) {
  useEnv('chat');
  const w = F.fakeWorld(rows, script);
  const r = await F.call(chat, w, { page: 'test', ...body });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(script.length, 0, '모델 응답 다 씀');
  return { ...r.body, calls: w.calls, sids: [...new Set([...w.calls.board, ...w.calls.notices.map((n) => n.session_id)])] };
}

test('새 화면: 빈 id로 시작 → 서버 표를 받아 다음 턴에 돌려줌, 저장·문자 바로가기는 표 안의 서버 id', async () => {
  const first = await runChat({ messages: [START], sessionId: '', sidV: 2 }, [coffee(400), lead(), text('예상 견적이에요.')]);
  const sid = readToken(first.sessionId, 'chat');
  assert.match(sid, UUID_RE);
  assert.deepEqual(first.sids, [sid]);
  assert.ok(first.calls.sms[0].text.endsWith('https://board.test/index.html?chat=' + sid));
  const h = [START, bot(first.reply), user('300잔으로 진행해 주세요.')];
  const go = await runChat({ messages: h, state: first.state, sessionId: first.sessionId, sidV: 2 }, [coffee(300), lead({ isUpdate: true }), text('진행할게요.')]);
  assert.equal(go.sessionId, first.sessionId, '같은 표');
  assert.deepEqual(go.sids, [sid]);
  assert.equal(go.calls.sms.length, 1, '진행 요청 1건');
  const again = await runChat({ messages: [...h, bot(go.reply), user('300잔으로 진행해 주세요.')], state: go.state, sessionId: go.sessionId, sidV: 2 }, [lead({ isUpdate: true }), text('이미 전달됐어요.')]);
  assert.equal(again.calls.sms.length, 0, '같은 요청 반복 0건');
});

test('일반 상담: 전화번호 모양 id로 접수해도 저장·발송 기록·문자 바로가기는 서버 UUID, 원래 글자 없음', async () => {
  const r = await runChat({ messages: [START], sessionId: PHONE_SID }, [coffee(400), lead(), text('예상 견적이에요.')]);
  const want = resolveSid(PHONE_SID, 'chat').sid;
  assert.deepEqual(r.sids, [want]);
  assert.ok(r.calls.sms[0].text.endsWith('?chat=' + want));
  assert.ok(!JSON.stringify([r.calls.board, r.calls.notices, r.calls.sms]).includes('9145'), '저장·발송 어디에도 원래 id 글자 없음');
});

// ── 배포 경계(배포 전 서버가 실제로 남긴 값)
test('전환: 배포 전 서버의 고정 자료가 유효함(배포 전 접수가 실제로 원래 UUID로 저장·발송됨)', () => {
  assert.deepEqual([V1_CHAT.board, V1_CHAT.sms], [[V1_CHAT.sid], 2]);
  assert.deepEqual([V1_QUICK.board, V1_QUICK.sms], [[V1_QUICK.sid], 1]);
  assert.ok(V1_CHAT.state.dseal && V1_CHAT.state.dlv, '전달 근거 봉인');
});

for (const [label, sidV] of [['배포 전 화면(캐시된 예전 JS)', undefined], ['새 화면이 저장된 예전 id를 보냄', 2]]) {
  test(`전환 — ${label}: 배포 전 대화를 이어도 같은 상담 id, 같은 요청 반복 0건, 다음 변경은 같은 상담에 1건`, async () => {
    const r = await runChat({ messages: V1_CHAT.messages, state: V1_CHAT.state, sessionId: V1_CHAT.sid, sidV }, [lead({ isUpdate: true }), text('이미 전달됐어요.')]);
    assert.equal(r.calls.sms.length, 0, '배포 전에 간 진행 요청을 다시 보내지 않음');
    assert.ok(r.sids.every((x) => x === V1_CHAT.sid), '기존 상담 id 그대로(보드 ?chat= 링크 유지)');
    assert.equal(readToken(r.sessionId, 'chat'), V1_CHAT.sid, '이후 표도 같은 id');
    // 다음 턴(새 표·새 봉인)으로 바뀐 내용은 같은 상담에 1건, 그 반복은 0건
    const h = [...V1_CHAT.messages, bot(r.reply), user('200잔으로 바꿔 주세요.')];
    const ch = await runChat({ messages: h, state: r.state, sessionId: r.sessionId, sidV: 2 }, [coffee(200), lead({ isUpdate: true }), text('200잔으로 바꿨어요.')]);
    assert.equal(ch.calls.sms.length, 1);
    assert.deepEqual(ch.sids, [V1_CHAT.sid]);
    const old = new Set(V1_CHAT.notices.map((n) => n.notice_key));
    assert.ok(ch.calls.notices.every((n) => !old.has(n.notice_key)), '새 변경은 새 선점 키');
    const rep = await runChat({ messages: [...h, bot(ch.reply), user('200잔으로 바꿔 주세요.')], state: ch.state, sessionId: ch.sessionId, sidV: 2 }, [lead({ isUpdate: true }), text('이미 전달됐어요.')]);
    assert.equal(rep.calls.sms.length, 0);
  });
}

test('전환: 예전 서버 봉인은 그 id에만 — 다른 UUID로 같은 상태를 보내면 증명 안 됨(서버 비밀값 UUID)', async () => {
  const other = 'bbbbbbbb-2790-4000-8000-000000000009';
  const r = await runChat({ messages: [START], state: V1_CHAT.state, sessionId: other }, [coffee(400), lead(), text('예상 견적이에요.')]);
  assert.ok(r.sids.length && r.sids.every((x) => x !== other && UUID_RE.test(x)));
  assert.equal(r.sids[0], resolveSid(other, 'chat').sid);
});

test('전환: 새 서버 봉인을 예전 서버 증명으로 쓸 수 없음(봉인 묶음 v2:) — 표 없이 그 UUID만 보내도 그대로 저장 안 됨', async () => {
  const first = await runChat({ messages: [START], sessionId: '', sidV: 2 }, [coffee(400), lead(), text('예상 견적이에요.')]);
  const sid = readToken(first.sessionId, 'chat');
  const h = [START, bot(first.reply), user('300잔으로 진행해 주세요.')];
  const r = await runChat({ messages: h, state: first.state, sessionId: sid }, [coffee(300), lead({ isUpdate: true }), text('진행할게요.')]);
  assert.ok(r.sids.length && r.sids.every((x) => x !== sid), '표 없는 UUID는 새 서버가 만든 값이어도 증명으로 보지 않음');
});

test('비밀값 없음(대화형): 상담 id 없이 답만 — 상담 기록·문자 선점 없음, 표 없음', async () => {
  useEnv('chat');
  const w = F.fakeWorld(rows, [coffee(400), lead(), text('예상 견적이에요.')]);
  delete process.env.CHAT_LOG_KEY;
  let r;
  try { r = await F.call(chat, w, { messages: [START], sessionId: '', sidV: 2, page: 'test' }); } finally { useEnv('chat'); }
  assert.equal(r.code, 200);
  assert.equal(r.body.sessionId, undefined, '표 없음(화면은 이전 값을 그대로 둠)');
  assert.deepEqual([w.calls.board.length, w.calls.notices.length], [0, 0]);
});

// ── 간편 견적
async function runQuick(body) {
  useEnv('quick');
  const w = F.fakeWorld(rows);
  try { const r = await F.call(notify, w, body); return { ...r, calls: w.calls }; } finally { useEnv('chat'); }
}

test('간편 견적 발급: issueSid → 서버 표(quick-UUID), 비밀값 없으면 503 sid_unavailable(고정 문자열로 접수하지 않음)', async () => {
  notify._reset();
  const ok = await runQuick({ issueSid: 'quick' });
  assert.equal(ok.code, 200);
  useEnv('quick'); const sid = readToken(ok.body.sid, 'quick'); useEnv('chat');
  assert.match(sid, QUICK_RE);
  useEnv('quick'); delete process.env.CHAT_LOG_KEY;
  const w = F.fakeWorld(rows);
  let no, noSend;
  try {
    no = await F.call(notify, w, { issueSid: 'quick' });
    noSend = await F.call(notify, w, { quick: { ...V1_QUICK.quick, sid: ok.body.sid } });
  } finally { useEnv('chat'); }
  assert.deepEqual([no.code, no.body.reason], [503, 'sid_unavailable']);
  assert.deepEqual([noSend.code, noSend.body.reason, w.calls.notices.length, w.calls.board.length], [503, 'sid_unavailable', 0, 0], '접수 문자·상담 기록 없음');
  // 문자가 있다면 장애 알림뿐(손님 정보 없음, 종류별 10분에 1건 — 앞 시험의 알림 때문에 묶일 수 있음)
  assert.ok(w.calls.sms.length <= 1 && w.calls.sms.every((m) => /^\[푸드트럭 챗봇 장애\] 간편 견적/.test(m.text) && !m.text.includes('0199')));
});

test('간편 견적 전환: 배포 전 접수의 재시도(예전 영수증) → 같은 상담 id·같은 신청 키, 문자 0건', async () => {
  notify._reset();
  const r = await runQuick({ quick: V1_QUICK.quick, retry: { receipt: V1_QUICK.receipt } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.key, V1_QUICK.key, '신청 키(문자 선점 키의 바탕) 그대로');
  assert.equal(r.calls.sms.length, 0, '이미 간 문자 다시 안 보냄');
  assert.ok(r.calls.board.every((x) => x === V1_QUICK.sid));
  assert.equal(r.body.complete, true);
});

test('간편 견적 전환: 영수증이 다른 신청 것이면 증명 안 됨 — 서명 없는 quick-UUID는 서버 비밀값 UUID로', async () => {
  notify._reset();
  const q = { ...V1_QUICK.quick, items: [{ ...V1_QUICK.quick.items[0], qty: 301 }] };
  const r = await runQuick({ quick: q, retry: { receipt: V1_QUICK.receipt } });
  useEnv('quick'); const want = resolveSid(V1_QUICK.sid, 'quick').sid; useEnv('chat');
  assert.ok(r.calls.board.length && r.calls.board.every((x) => x === want && x !== V1_QUICK.sid), JSON.stringify([r.code, r.body, r.calls.board]));
});
