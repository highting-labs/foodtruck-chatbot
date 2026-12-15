// #290 상담 기록 실패·상담 번호 없음일 때 직원 접수 문자가 턴마다 다시 나가던 문제(#289 통합 회귀 관찰 B)
// 실제 발송 없음 — fetch 모의(솔라피·보드 DB). 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
});
for (const k of ['SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'STAFF_NOTIFY', 'SHEET_WEBHOOK_URL', 'SMS_RELAY_URL', 'SMS_RELAY_TOKEN', 'OPS_ALERT']) delete process.env[k];
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const PHONE = '010-0000-0198';
const SID = 'aaaaaaaa-2900-4000-8000-000000000001';

// board: 'ok' | 'fail'(상담 기록 저장 실패) / sms: 'ok' | 'timeout'(접수 여부 불명)
async function run(messages, { state, sessionId = SID, board = 'ok', sms = 'ok', script = [] } = {}) {
  const calls = { sms: [], board: 0, claims: [], model: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { calls.model.push(JSON.stringify(body)); assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board++; return json({}, board === 'ok' ? 200 : 500); }
    if (url.includes('/rpc/staff_notice_claim')) { calls.claims.push(...body.p_rows); return json(body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null }))); }
    if (url.includes('/rpc/staff_notice_settle')) return json(body.p_rows.length);
    if (url.includes('/rpc/ops_alert_claim')) return json([{ id: 1, claimed: true, send_state: 'recorded' }]);
    if (url.startsWith('https://api.solapi.com/messages/v4/send')) {
      calls.sms.push(body.message);
      if (sms === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
      return json({ statusCode: '2000', messageId: 'M' + calls.sms.length });
    }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(b) { this.body = b; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; }
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}
const FIRST = user('경기권 35곳에 커피차 보내고 싶어요. 장소당 간편세트 200잔이요.');
const kinds = (r) => r.calls.sms.map((m) => (m.text.match(/(신규 상담|상담 변경 요청|추가 정보|고객 진행 요청)/) || [])[1]);

test('#290 B1 상담 번호 없음(빈 값·짧은 값): 직원 문자를 보내지 않고, 턴을 거듭해도 0통 — 손님에겐 전달 안 됨 안내', async () => {
  for (const sessionId of ['', 'x']) {
    const a = await run([FIRST], { sessionId });
    const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
    const b = await run(h, { sessionId, state: a.state });
    const c = await run([...h, bot(b.reply), user('확인 부탁드려요')], { sessionId, state: b.state });
    assert.equal(b.calls.sms.length + c.calls.sms.length, 0, `sessionId=${JSON.stringify(sessionId)}: 문자 0통`);
    assert.equal(b.calls.claims.length + c.calls.claims.length, 0, '문자 선점 기록도 없음');
    assert.equal(b.leadFailed, true);
    assert.match(b.reply, /전달되지 않았어요/);
  }
});

test('#290 B2 문자는 사업자 접수, 상담 기록 저장 실패: "전달 안 됨·다시 보내 달라" 대신 실제 상태 안내, 다음 턴 재발송 0통', async () => {
  const a = await run([FIRST]);
  const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
  const b = await run(h, { state: a.state, board: 'fail' });
  assert.deepEqual(kinds(b), ['신규 상담'], '신규 1통');
  assert.equal(b.leadFailed, true, '대표번호 안내 허용 유지');
  assert.doesNotMatch(b.reply, /전달되지 않았어요|다시 보내/, '실제로는 문자 접수됨');
  assert.doesNotMatch(b.reply, /접수 완료/, '보드 기록이 없어 정상 접수로 안내하지 않음(#264 P0-2)');
  assert.match(b.reply, /알림은 접수됐지만, 상담 내용을 저장하지 못해[\s\S]*대표번호/, '나중에 저장된다고 약속하지 않고 대표번호 연락 부탁');
  assert.doesNotMatch(b.reply, /늦어지/);
  assert.ok(b.state && b.state.snap, '전달한 상담 상태 유지(다음 턴 변경 판단)');
  // 다음 턴: 손님이 안내대로 기다리며 다시 물음·같은 말 반복 → 문자 0통
  const c = await run([...h, bot(b.reply), user('접수된 거 맞나요?')], { state: b.state, board: 'fail' });
  const d = await run([...h, bot(b.reply), user('연락처는 ' + PHONE + ' 입니다')], { state: b.state });
  assert.equal(c.calls.sms.length + d.calls.sms.length, 0, '재발송 0통');
  for (const r of [c, d]) assert.doesNotMatch(r.reply, /전달되지 않았어요|다시 보내/, '다음 턴에도 실제와 다른 실패 안내 없음');
});

test('#290 B3 문자 접수 여부 불명 + 저장 실패: 자동 재발송 없음, 전달됐다고 하지 않음', async () => {
  const a = await run([FIRST]);
  const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
  const b = await run(h, { state: a.state, board: 'fail', sms: 'timeout' });
  assert.equal(b.calls.sms.length, 1);
  assert.equal(b.leadFailed, true);
  assert.match(b.reply, /전송 결과를 확인하지 못했고[\s\S]*대표번호/, '불명은 알림이 갔다고도 하지 않음');
  assert.doesNotMatch(b.reply, /전달됐어요|전달되지 않았어요|다시 보내|알림은 접수됐/);
  const c = await run([...h, bot(b.reply), user('네 기다릴게요')], { state: b.state });
  assert.equal(c.calls.sms.length, 0, '불명은 다시 보내지 않음');
});

test('#290 B6 보드 미저장 표시는 다음 접수가 정상 기록되면 지움', async () => {
  const a = await run([FIRST]);
  const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
  const b = await run(h, { state: a.state, board: 'fail' });
  assert.equal(b.state.dlv.nb, true);
  const c = await run([...h, bot(b.reply), user('장소를 40곳으로 변경해 주세요')], { state: b.state });
  assert.equal(c.calls.sms.length, 1, '실제 변경은 정상 알림');
  assert.equal(c.state.dlv.nb, undefined, '정상 기록 뒤 표시 해제');
});

test('#290 B4 정상 접수·실제 변경 알림은 그대로: 신규 1통 → 장소 수 변경 1통', async () => {
  const a = await run([FIRST]);
  const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
  const b = await run(h, { state: a.state });
  assert.deepEqual(kinds(b), ['신규 상담']);
  assert.match(b.reply, /접수 완료/);
  const c = await run([...h, bot(b.reply), user('장소를 40곳으로 변경해 주세요')], { state: b.state });
  assert.deepEqual(kinds(c), ['상담 변경 요청']);
});

test('#290 B5 단일 행사도 같은 규칙: 문자 접수 + 저장 실패면 실제 상태 안내, 상담 번호 없으면 문자 0통', async () => {
  const start = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. ' + PHONE);
  const script = () => [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 400 }], region: '용인', startTime: '12:00', eventDate: '2026-12-24', powerAvailable: true }), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('예상 견적이에요.')];
  const r = await run([start], { board: 'fail', script: script() });
  assert.equal(r.calls.sms.length, 1);
  assert.doesNotMatch(r.reply, /전달되지 않았어요|접수 완료/);
  assert.match(r.reply, /상담 내용을 저장하지 못해/);
  assert.equal(r.state.dlv.nb, true, '보드 미저장 표시를 장부에 봉인');
  assert.ok(r.state.snap, '전달한 단일 행사 상태(snap) 유지');
  // 다음 턴(저장 복구 후): 다른 말로 같은 연락처를 다시 남겨도 재발송 0통 — 같은 말 판정이 아니라 snap 비교로 막힘
  const again = await run([start, bot(r.reply), user('추가로 문의드려요, 연락처는 ' + PHONE + ' 입니다')], { state: r.state, script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true }), text('확인했어요.')] });
  assert.equal(again.calls.sms.length, 0, '단일 행사 다음 턴 재발송 0통');
  // 접수 여부를 물으면: 모델에게 "접수돼 있어요" 대신 대표번호 안내를 지시, 답의 대표번호 허용
  const ask = await run([start, bot(r.reply), user('접수된 거 맞나요?')], { state: r.state, board: 'fail', script: [text('담당자가 연락처를 확인하지 못할 수 있어 대표번호 1877-6901로 연락 부탁드려요.')] });
  assert.match(ask.calls.model[0], /상담 내용 저장에 실패해/);
  assert.doesNotMatch(ask.calls.model[0], /네, 접수돼 있어요/);
  assert.match(ask.reply, /1877-6901/, '대표번호가 지워지지 않음');
  assert.equal(ask.state.dlv.nb, true, '접수 없는 턴에도 표시 유지(저장 복구도 실패한 동안)');
  const n = await run([start], { sessionId: '', script: script() });
  assert.equal(n.calls.sms.length, 0, '상담 번호 없으면 문자 0통');
  assert.match(n.reply, /전달되지 않았어요/);
});
