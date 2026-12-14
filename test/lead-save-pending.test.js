// #291 회귀 D1: 상담 기록 저장 실패가 이어지는 동안 같은 접수 반복·접수 여부 질문에서 대표번호 안내가 사라지던 문제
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
const SID = 'aaaaaaaa-2910-4000-8000-000000000001';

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
const { PHONE_TEXT } = require('../src/config/company-contact.js');
const hasPhone = (r) => r.reply.includes(PHONE_TEXT);

async function failedLead() {
  const a = await run([FIRST]);
  const h = [FIRST, bot(a.reply), user('연락처는 ' + PHONE + ' 입니다')];
  const b = await run(h, { state: a.state, board: 'fail' });
  assert.equal(b.leadFailed, true);
  assert.ok(hasPhone(b), '저장 실패 턴: 대표번호 안내');
  return { h, b };
}

test('D1-1 저장 실패가 이어지는 중 같은 연락처를 다시 보냄: 모델 답에 대표번호가 없어도 서버가 붙임, 문자 0통', async () => {
  const { h, b } = await failedLead();
  const c = await run([...h, bot(b.reply), user('연락처는 ' + PHONE + ' 입니다')], { state: b.state, board: 'fail', script: [text('견적 내용 다시 정리해 드릴게요. 합계 800,000원이에요.')] });
  assert.equal(c.calls.sms.length, 0, '재발송 0통');
  assert.ok(hasPhone(c), '대표번호 안내 유지');
  assert.match(c.reply, /아직 저장하지 못해[\s\S]*대표번호/);
  assert.equal(c.reply.split(PHONE_TEXT).length - 1, 1, '대표번호 한 번만');
});

test('D1-2 단일 행사(회귀 재현): 저장 실패 중 같은 연락처 반복·"접수된 거 맞나요?"에서 모델이 번호를 빠뜨려도 대표번호 안내, 모델이 이미 말했으면 한 번만', async () => {
  const start = user('강남에서 12월 23일 14시에 베이직세트 200잔 견적 부탁해요. 전기 있어요. ' + PHONE);
  const r = await run([start], { board: 'fail', script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남', startTime: '14:00', eventDate: '2026-12-23', powerAvailable: true }), tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('예상 견적이에요.')] });
  assert.equal(r.calls.sms.length, 1); assert.equal(r.state.dlv.nb, true); assert.ok(hasPhone(r));
  const h = [start, bot(r.reply)];
  const again = await run([...h, user('연락받을 곳: ' + PHONE + ' / 이름: 시험회사')], { state: r.state, board: 'fail', script: [tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('항목별 견적이에요. 합계 800,000원이에요. 연락처는 담당자에게 전달된 것으로 확인돼요.')] });
  assert.equal(again.calls.sms.length, 0, '재발송 0통');
  assert.equal(again.state.dlv.nb, true, '같은 접수 반복(이미 전달)은 보드 미저장 표시를 지우지 않음');
  assert.ok(hasPhone(again), '반복 접수 턴에도 대표번호 안내');
  const ask = await run([...h, user('접수된 거 맞나요?')], { state: r.state, board: 'fail', script: [text('접수 여부를 확실히 말씀드리기 어려워요. 정보도 함께 전해 주시면 됩니다.')] });
  assert.ok(hasPhone(ask), '접수 여부 질문에 대표번호 안내');
  assert.equal(ask.state.dlv.nb, true);
  const said = await run([...h, user('접수된 거 맞나요?')], { state: r.state, board: 'fail', script: [text(`담당자가 연락처를 확인하지 못할 수 있어 대표번호 ${PHONE_TEXT}로 연락 부탁드려요.`)] });
  assert.equal(said.reply.split(PHONE_TEXT).length - 1, 1, '이미 있으면 다시 붙이지 않음');
  assert.doesNotMatch(said.reply, /아직 저장하지 못해/);
});

test('D1-3 다음 말에서 복구 성공(nb 지움): 서버 문장을 붙이지 않음', async () => {
  const { h, b } = await failedLead();
  assert.ok(b.state && b.state.rec, '맡긴 기록 있음');
  const c = await run([...h, bot(b.reply), user('접수된 거 맞나요?')], { state: b.state, board: 'ok', script: [text('네, 접수돼 있어요. 담당자가 확인 후 연락드려요.')] });
  assert.ok(!(c.state && c.state.dlv && c.state.dlv.nb), '복구로 nb 지움');
  assert.doesNotMatch(c.reply, /아직 저장하지 못해/);
});

test('D1-4 영어 손님: 저장 실패 중 접수 여부 질문에 영어 안내 문장(LEAD_SAVE_PENDING.en)', async () => {
  const start = user('Coffee truck in Gangnam on Dec 23 at 2pm, Basic set 200 cups, power available. ' + PHONE);
  const r = await run([start], { board: 'fail', script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남', startTime: '14:00', eventDate: '2026-12-23', powerAvailable: true }), tool('submit_lead', { contactName: 'Test Co', phone: PHONE }), text('Here is your estimate.')] });
  assert.equal(r.state.dlv.nb, true);
  const ask = await run([start, bot(r.reply), user('Is my request received?')], { state: r.state, board: 'fail', script: [text('I cannot confirm that right now.')] });
  assert.match(ask.reply, /We have not been able to save your earlier request yet[\s\S]*call us/);
  assert.doesNotMatch(ask.reply, /[가-힣]/, '한국어 문장이 섞이지 않음');
});

test('D1-5 "접수된 거 맞나요?"에 모델이 변경 접수(isUpdate, 바뀐 값 없음)를 다시 불러도 변경 문자 0통 — 저장 실패 중·정상 모두', async () => {
  const start = user('강남에서 12월 23일 14시에 베이직세트 200잔 견적 부탁해요. 전기 있어요. ' + PHONE);
  const first = () => [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남', startTime: '14:00', eventDate: '2026-12-23', powerAvailable: true }), tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('예상 견적이에요.')];
  for (const board of ['fail', 'ok']) {
    const r = await run([start], { board, script: first() });
    assert.equal(r.calls.sms.length, 1, board + ': 신규 1통');
    const rep = user('연락받을 곳: ' + PHONE + ' / 이름: 시험회사');
    const again = await run([start, bot(r.reply), rep], { state: r.state, board, script: [tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('항목별 견적이에요.')] });
    assert.equal(again.calls.sms.length, 0, board + ': 같은 연락처 반복 0통');
    const ask = await run([start, bot(r.reply), rep, bot(again.reply), user('접수된 거 맞나요?')], { state: again.state, board, script: [tool('submit_lead', { contactName: '시험회사', phone: PHONE, isUpdate: true, region: '서울 강남구 역삼동', note: '접수 여부 확인 요청', datetime: '2026-12-23 14:00' }), text('확인해 드릴게요.')] });
    assert.equal(ask.calls.sms.length, 0, board + ': 접수 여부 질문에 변경 문자 0통');
    if (board === 'fail') { assert.equal(ask.state.dlv.nb, true, '보드 미저장 표시 유지'); assert.ok(hasPhone(ask), '대표번호 안내'); }
  }
  // 새 값이 있는 말은 그대로 변경 접수(막지 않음)
  const r = await run([start], { script: first() });
  const ch = await run([start, bot(r.reply), user('시간을 15시로 바꿔도 연락 주실 수 있나요?')], { state: r.state, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남', startTime: '15:00', eventDate: '2026-12-23', powerAvailable: true }), tool('submit_lead', { contactName: '시험회사', phone: PHONE, isUpdate: true, changes: '시간: 14:00 → 15:00' }), text('변경 요청을 담당자에게 전달했어요.')] });
  assert.equal(ch.calls.sms.length, 1, '실제 변경은 1통');
});

test('D1-6 접수 여부를 묻더라도 새 정보(장소·이메일·담당자)가 함께 있으면 변경 접수는 그대로 1통(#298 재검수)', async () => {
  const start = user('강남에서 12월 23일 14시에 베이직세트 200잔 견적 부탁해요. 전기 있어요. ' + PHONE);
  const first = () => [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남', startTime: '14:00', eventDate: '2026-12-23', powerAvailable: true }), tool('submit_lead', { contactName: '시험회사', phone: PHONE }), text('예상 견적이에요.')];
  const cases = [
    ['장소가 역삼동 GS타워인데 접수됐나요?', { address: '서울 강남구 역삼동 GS타워', changes: '장소: 강남 → 역삼동 GS타워' }],
    ['이메일 test@example.com 도 전달됐나요?', { email: 'test@example.com' }],
    ['담당자 이름은 김철수 과장인데 전달됐나요?', { contactPerson: '김철수 과장' }],
  ];
  for (const [said, extra] of cases) {
    const r = await run([start], { script: first() });
    const x = await run([start, bot(r.reply), user(said)], { state: r.state, script: [tool('submit_lead', { contactName: '시험회사', phone: PHONE, isUpdate: true, ...extra }), text('전달했어요.')] });
    assert.equal(x.calls.sms.length, 1, said + ' → 1통');
  }
});
