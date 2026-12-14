// #292 접수 턴 상담 기록(보드) 저장 실패 복구 — 직원 문자는 다시 보내지 않고 기록만 다시 저장
// 실제 발송·저장 없음 — fetch 모의(솔라피·보드 DB). 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
});
for (const k of ['SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'STAFF_NOTIFY', 'SHEET_WEBHOOK_URL', 'SMS_RELAY_URL', 'SMS_RELAY_TOKEN', 'OPS_ALERT']) delete process.env[k];
const handler = require('../api/chat.js');
const { openRec } = require('../src/chat/log-recovery.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const PHONE = '010-0000-0292';
const SID = 'aaaaaaaa-2920-4000-8000-000000000001';

// board: 보드 저장 결과 차례(배열, 다 쓰면 마지막 값 반복) — 'ok' | 'fail'
async function run(body, { board = ['ok'] } = {}) {
  const calls = { sms: [], saved: [], tried: [], board: 0, model: 0, ops: [] };
  const seq = [...board];
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const b = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { calls.model++; throw new Error('이 시험은 모델을 부르지 않음'); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) {
      calls.board++;
      const r = seq.length > 1 ? seq.shift() : seq[0];
      calls.tried.push(...b.p_rows);
      if (r === 'hang') return new Promise((_, no) => opts.signal.addEventListener('abort', () => no(new Error('aborted'))));   // 3초 시간 초과
      if (r === 'ok') calls.saved.push(...b.p_rows);
      return json(b.p_rows.length, r === 'ok' ? 200 : 500);
    }
    if (url.includes('/rpc/staff_notice_claim')) return json(b.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null })));
    if (url.includes('/rpc/staff_notice_settle')) return json(b.p_rows.length);
    if (url.includes('/rpc/ops_')) { calls.ops.push(url.split('/rpc/')[1]); return url.includes('_claim') ? json([{ id: 1, claimed: true, send_state: 'recorded' }]) : json(1); }
    if (url.startsWith('https://api.solapi.com/messages/v4/send')) { calls.sms.push(b.message); return json({ statusCode: '2000', messageId: 'M' + calls.sms.length }); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(v) { this.body = v; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { sessionId: SID, page: 'test', ...body } }, res); }
  finally { global.fetch = original; }
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}
const FIRST = user('경기권 35곳에 커피차 보내고 싶어요. 장소당 간편세트 200잔이요.');
const CONTACT = user('연락처는 ' + PHONE + ' 입니다');

// 접수 턴에서 보드 저장 실패(재시도까지) → 맡긴 기록이 든 상태
async function failedLead() {
  const a = await run({ messages: [FIRST] });
  const h = [FIRST, bot(a.reply), CONTACT];
  const b = await run({ messages: h, state: a.state }, { board: ['fail'] });
  return { h, b };
}

test('#292 R1 접수 턴 저장 실패: 문자 1통, 실패 기록은 암호화해 화면에 맡김(연락처 원문이 상태에 드러나지 않음)', async () => {
  const { b } = await failedLead();
  assert.equal(b.calls.sms.length, 1, '직원 문자 1통');
  assert.equal(b.calls.board, 2, '저장 실패는 한 번만 다시 시도');
  assert.equal(b.leadFailed, true);
  assert.equal(b.state.dlv.nb, true);
  assert.equal(typeof b.state.rec, 'string');
  assert.doesNotMatch(JSON.stringify(b.state), /0000-0292|0000\s*0292/, '상태에 연락처 원문 없음');
  const p = openRec(b.state.rec, SID);
  assert.ok(p.rows.some((r) => r.role === 'user' && r.content.includes(PHONE)), '연락처가 든 손님 말이 기록에 있음');
  assert.ok(p.rows.some((r) => r.role === 'assistant' && r.meta && r.meta.rk && r.meta.tools.some((t) => t.name === 'submit_lead')), '접수 meta·지문 보존');
});

test('#292 R2 화면의 조용한 복구 요청: 기록만 다시 저장, 문자·모델 0, 맡긴 기록·보드 미저장 표시 지움', async () => {
  const { b } = await failedLead();
  const first = openRec(b.state.rec, SID);
  const r = await run({ recover: true, state: b.state });
  assert.equal(r.recovered, true);
  assert.equal(r.calls.sms.length + r.calls.model, 0, '문자·모델 0');
  assert.equal(r.state.rec, undefined, '맡긴 기록 지움');
  assert.equal(r.state.dlv.nb, undefined, '보드 미저장 표시 지움');
  assert.equal(r.state.dlv.lead, 'sent', '접수 장부 유지(다음 턴 재발송 없음)');
  assert.ok(r.state.dseal, '다시 봉인');
  assert.equal(r.calls.saved.length, 2);
  const [u, a] = r.calls.saved;
  assert.ok(u.content.includes(PHONE), '연락처 복구');
  const rk = first.rows.find((x) => x.role === 'assistant').meta.rk;
  assert.equal(a.meta.rk, rk, '처음 저장하려던 기록과 같은 지문');
  assert.equal(u.meta.rk, rk, '손님 말 행도 같은 묶음');
  assert.ok(a.meta.recovered.at && u.meta.recovered.at, '처음 저장하려던 시각');
  assert.ok(!('_at' in u) && !('_at' in a), '내부 칸은 넣지 않음');
});

test('#292 R3 복구 저장도 실패하면 기록·표시 그대로 다시 맡김', async () => {
  const { b } = await failedLead();
  const r = await run({ recover: true, state: b.state }, { board: ['fail'] });
  assert.equal(r.recovered, false);
  assert.equal(typeof r.state.rec, 'string');
  assert.equal(r.state.dlv.nb, true);
  const again = await run({ recover: true, state: r.state });
  assert.equal(again.recovered, true, '나중에 성공');
});

test('#292 R4 손님 다음 말: 맡긴 기록을 먼저 저장하고, 문자는 다시 보내지 않음, 이후 정상 안내', async () => {
  const { h, b } = await failedLead();
  const c = await run({ messages: [...h, bot(b.reply), CONTACT], state: b.state });
  assert.equal(c.calls.sms.length, 0, '같은 접수 문자 재발송 0통');
  assert.ok(c.calls.saved.some((r) => r.role === 'user' && r.content.includes(PHONE) && r.meta && r.meta.recovered), '앞 접수 기록 복구');
  assert.equal(c.state.rec, undefined);
  assert.notEqual(c.state.dlv && c.state.dlv.nb, true, '보드 미저장 표시 지움');
});

test('#292 R5 바꾼 기록·다른 상담의 기록은 열지 않고 버림(가짜 접수 행을 보드에 넣을 수 없음)', async () => {
  const { b } = await failedLead();
  const bad = b.state.rec.slice(0, -4) + (b.state.rec.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  for (const [rec, sessionId] of [[bad, SID], [b.state.rec, 'bbbbbbbb-2920-4000-8000-000000000009']]) {
    const r = await run({ recover: true, sessionId, state: { ...b.state, rec } });
    assert.equal(r.recovered, false);
    assert.equal(r.calls.saved.length, 0, '아무것도 저장하지 않음');
    assert.equal(r.state.rec, undefined, '열 수 없는 기록은 버림');
  }
});

test('#292 R6 일시적 저장 실패는 같은 요청에서 한 번 다시 넣어 해결 — 손님 안내·맡김 없음', async () => {
  const a = await run({ messages: [FIRST] });
  const r = await run({ messages: [FIRST, bot(a.reply), CONTACT], state: a.state }, { board: ['fail', 'ok'] });
  assert.equal(r.calls.sms.length, 1);
  assert.notEqual(r.leadFailed, true);
  assert.equal(r.state.rec, undefined);
  assert.equal(r.calls.saved.length, 2, '다시 넣기로 저장');
});

test('#292 R7 복구 전에 또 저장 실패하면 앞 기록 뒤에 쌓아 함께 맡기고 한 번에 복구', async () => {
  const { h, b } = await failedLead();
  const c = await run({ messages: [...h, bot(b.reply), user('행사 날짜를 12월 26일로 변경해 주세요')], state: b.state }, { board: ['fail'] });
  const p = openRec(c.state.rec, SID);
  assert.ok(p.rows.length >= 2 && p.rows[0].content.includes(PHONE), '앞 기록이 먼저 남아 있음');
  const r = await run({ recover: true, state: c.state });
  assert.equal(r.recovered, true);
  assert.equal(r.calls.saved.length, p.rows.length, '맡긴 행 모두 저장');
});

test('#292 R8 화면: 맡긴 기록이 있으면 조용히 복구 요청, 성공하면 멈춤, 그 사이 상태가 바뀌면 응답 버림', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const block = html.slice(html.indexOf('// [chat-recover:start]'), html.indexOf('// [chat-recover:end]'));
  const timers = [];
  const ctx = { setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; } };
  vm.runInNewContext(block + '\nthis.makeRecover = makeRecover;', ctx);
  const tick = async () => { const t = timers.shift(); t.f(); for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); return t.ms; };
  // 1) 첫 복구 실패 → 다음 차례, 두 번째 성공 → 멈춤
  let state = { rec: 'R1' }; const posts = []; let ok = false;
  const rc = ctx.makeRecover({ get: () => state, set: (s) => { state = s; }, busy: () => false, sid: () => 'sid', post: async (b) => { posts.push(b); return ok ? { recovered: true, state: { dlv: {} } } : { recovered: false, state: { rec: 'R1' } }; } });
  rc.reset();
  assert.equal(await tick(), 20000);
  assert.equal(JSON.stringify(posts[0]), JSON.stringify({ recover: true, sessionId: 'sid', state: { rec: 'R1' } }));
  ok = true;
  assert.equal(await tick(), 90000);
  assert.equal(state.rec, undefined, '복구되면 맡긴 기록 지움');
  assert.equal(timers.length, 0, '더 요청하지 않음');
  // 2) 응답 오기 전에 손님이 새로 말해 상태가 바뀌면 그 응답은 쓰지 않음
  state = { rec: 'R2' }; let release;
  const rc2 = ctx.makeRecover({ get: () => state, set: (s) => { state = s; }, busy: () => false, sid: () => 'sid', post: () => new Promise((r) => { release = r; }) });
  rc2.reset(); timers.shift().f();
  state = { rec: 'R3', newer: true };
  release({ recovered: true, state: { old: true } });
  await new Promise((r) => setImmediate(r));
  assert.equal(state.newer, true, '새 상태 유지');
});

test('#296 검수 R9 요청 검사·호출 제한 전에는 다시 저장하지 않음(400 응답에서 저장만 되고 상태가 안 돌아가던 일)', async () => {
  const { b } = await failedLead();
  const res = { status(code) { this.code = code; return this; }, json(v) { this.body = v; return this; } };
  const original = global.fetch; let saves = 0;
  global.fetch = async (url) => { if (String(url).includes('/rpc/chat_log_add')) saves++; throw new Error('호출 없어야 함: ' + url); };
  try { for (let i = 0; i < 3; i++) await handler({ method: 'POST', headers: {}, body: { sessionId: SID, state: b.state } }, res); }
  finally { global.fetch = original; }
  assert.equal(res.code, 400);
  assert.equal(saves, 0, '메시지 없는 요청은 저장하지 않음');
});

test('#296 검수 R10 상태를 싣지 않던 응답 경로(대화 길이 초과)도 복구하면 상태를 꼭 돌려줌 — 같은 기록 반복 저장 없음', async () => {
  const { h, b } = await failedLead();
  const long = [...h, bot(b.reply)];
  for (let i = 0; i < 41; i++) long.push(user('추가 문의 ' + i), bot('네'));
  long.push(user('마지막 질문이요'));
  const r = await run({ messages: long, state: b.state });
  assert.ok(r.calls.saved.some((x) => x.meta && x.meta.recovered), '복구 저장');
  assert.ok(r.state, '상태를 돌려줌');
  assert.equal(r.state.rec, undefined, '맡긴 기록 지움');
  assert.notEqual(r.state.dlv && r.state.dlv.nb, true, '보드 미저장 표시 지움');
});

test('#296 검수 R11 시간 초과는 다시 넣지 않고, 복구 행의 손님 말·답 모두 처음 시도와 같은 rk', async () => {
  const a = await run({ messages: [FIRST] });
  const b = await run({ messages: [FIRST, bot(a.reply), CONTACT], state: a.state }, { board: ['hang'] });
  assert.equal(b.calls.board, 1, '시간 초과는 같은 요청에서 다시 넣지 않음');
  const [u0, a0] = b.calls.tried;
  assert.ok(u0.meta && u0.meta.rk && u0.meta.rk === a0.meta.rk, '처음부터 손님 말 행에도 같은 rk');
  const r = await run({ recover: true, state: b.state });
  const [u1, a1] = r.calls.saved;
  assert.deepEqual([u1.meta.rk, a1.meta.rk], [u0.meta.rk, u0.meta.rk], '보드가 rk로 중복을 가를 수 있음');
});

test('#296 검수 R12 나눠 넣다 중간 실패하면 남은 행만 다시 맡김, 열 수 없는 기록은 조용히 버림(장애 알림 없음)', async () => {
  const { sealRec } = require('../src/chat/log-recovery.js');
  const six = Array.from({ length: 6 }, (_, i) => ({ session_id: SID, role: i % 2 ? 'assistant' : 'user', content: '행' + i, meta: { rk: 'r' + (i >> 1) }, page: 'test' }));
  const r = await run({ recover: true, state: { rec: sealRec(six, SID) } }, { board: ['ok', 'fail'] });
  assert.equal(r.recovered, false);
  assert.deepEqual(openRec(r.state.rec, SID).rows.map((x) => x.content), ['행4', '행5'], '이미 넣은 4행은 빼고 남은 2행만');
  const bad = await run({ recover: true, state: { rec: 'AAAA' + sealRec(six, SID).slice(4) } });
  assert.equal(bad.calls.ops.length, 0, '엉터리 기록으로 실제 접수 실패 장애 알림을 울리지 못함');
  assert.equal(bad.calls.saved.length, 0);
});

test('#296 검수 R13 화면: 새로 시작해도 맡긴 기록은 예전 상담 번호로 따로 남겨 다시 저장', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const block = html.slice(html.indexOf('// [chat-recover:start]'), html.indexOf('// [chat-recover:end]'));
  const ctx = { setTimeout: () => 0 };
  vm.runInNewContext(block + '\nthis.makeOldRec = makeOldRec;', ctx);
  let store = null, ok = false; const posts = [];
  const old = ctx.makeOldRec({ load: () => store, save: (v) => { store = v; }, post: async (b) => { posts.push(JSON.parse(JSON.stringify(b))); return ok ? { recovered: true, state: { dlv: {} } } : { recovered: false }; } });
  await old.add('old-sid', { rec: 'R' });
  assert.equal(posts[0].sessionId, 'old-sid', '예전 상담 번호로 요청');
  assert.equal(JSON.parse(store).length, 1, '실패하면 남겨 둠');
  ok = true;
  await old.flush();
  assert.equal(JSON.parse(store).length, 0, '저장되면 지움');
  await old.add('x', { dlv: {} });
  assert.equal(posts.length, 2, '맡긴 기록이 없으면 요청 안 함');
});
