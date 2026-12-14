// test/qa4.test.js — 4차 운영 검수(이슈 #121·#113·#87·#88): 배식 시간 근거·같은 요청 중복 접수, 장소 출장비·완료 표시, 알림 정확성, 음료 기준, 고객 안내 문구
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const handler = require('../api/chat.js');
const { calculateQuote } = require('../src/quote/quote-engine.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'r' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state, fail = false }) {   // fail: true면 알림(문자)·시트가 모두 실패, 'alert'면 알림만 실패(시트에는 남음)
  const calls = { sms: [], sheet: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { if (fail) return json(400, { errorMessage: 'NotEnoughBalance' }); calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { if (fail === true) return json(500, {}); calls.sheet.push(body); return json(200, {}); }
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  state = require('./server-ledger.js').withServerLedger(messages, 'qa4-test-0001', state);   // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속)
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'qa4-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';
const ITEMS = [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 300 }];

// ── P0 배식 시간·중복 접수 ──
test('TC-02·06: 손님이 시간을 말하지 않았는데 모델이 접수에 14:00~17:00을 넣고 같은 답에서 미정으로 정정 접수 → 시각 빼고 알림 1건', async () => {
  const r = await run({ messages: [U('간편세트 300잔이랑 츄러스 300인분 견적이요. 연락처 010-5555-0199')], state: { type: 'catering' },
    script: [tool('calculate_quote', { items: ITEMS, startTime: '14:00' }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', serveTime: '14:00~17:00', datetime: '2026-12-24 14:00', menu: '간편 300, 츄러스 300' }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, serveTime: '', changes: '배식 시간: 14:00~17:00 → 미정' }),
      text('**합계 1,890,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  assert.doesNotMatch(r.calls.sms[0], /14:00/);
  assert.equal(r.meta.leadTimeGuard, true);
  assert.equal(r.meta.leadMergedInRequest, true);
  assert.equal((r.reply.match(/✅/g) || []).length, 1);
});

test('테스터 G16·G17-TC02: 분류 전 "1,000명 정도 되는 규모"를 방문객 칸에 넣어 모델이 빠뜨려도 다시 묻지 않음', async () => {
  const msgs = [U('1,000명 정도 되는 규모에 푸드트럭 섭외 가능해요? 3대 정도 생각하고 있어요.'), A('행사 날짜와 장소를 알려 주세요.'), U('손님들이 직접 사 먹을 수 있도록 운영하고 싶어요.'),
    A('일반판매로 정리할게요. 날짜·장소·운영 시간을 알려 주세요.'), U('12월 25일 연세대학교에서 10시부터 19시까지 진행합니다. 커피차, 간식차, 분식차 희망하고 전기는 없어요.')];
  const r = await run({ messages: msgs, state: { type: 'sales' }, script: [tool('note_inquiry', { date: '12월 25일', place: '연세대학교', hours: '10시~19시', power: '없음' }), text('정리했어요.')] });
  const note = r.meta.tools.find((t) => t.name === 'note_inquiry');
  assert.equal(note.input.visitors, '1,000명 정도');
  assert.ok(!note.missing.includes('예상 방문객 규모'));
});

test('앞서 시각을 말했다가 나중에 "시간은 아직 미정"이라고 하면 예전 시각을 접수·계산·상태에 쓰지 않음', async () => {
  const msgs = [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK), U('아 배식 시간은 아직 미정이에요')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '14:00', date: '2026-12-24' } },
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, serveTime: '14:00~17:00', changes: '배식 시간: 14시 → 미정' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.meta.tools.find((t) => t.name === 'calculate_quote').input.startTime, undefined);
  assert.doesNotMatch(r.calls.sms[0], /날짜·시간:[^\n]*14:00/);
  assert.equal(r.body.state.cond.start, undefined);
});

// PR #126 코드 검수: 같은 요청의 여러 접수는 모아 합친 최종 내용으로 한 번만
test('같은 요청에서 첫 접수 뒤 실제 조건(날짜)을 정정하면 정정된 최종 내용으로 한 번만 보냄', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));
  const r = await run({ messages: [U('베이직 200잔 강남구 14시 전기 돼요. 날짜는 26일이에요. 010-5555-0199')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-26', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', eventDate: '2026-12-24', menu: '베이직 200' }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', eventDate: '2026-12-26', isUpdate: true }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 챗봇 상담 신청\]/);   // 신규 1건
  assert.match(r.calls.sms[0], /날짜·시간: 2026-12-26/);
  assert.doesNotMatch(r.calls.sms[0], /2026-12-24/);
  const lead = r.meta.tools.filter((t) => t.name === 'submit_lead');
  assert.equal(lead.length, 1); assert.equal(lead[0].merged, 2);
});

test('같은 요청에서 이메일이 더해지면 합친 내용(번호 + 이메일)으로 한 번만 보냄', async () => {
  const r = await run({ messages: [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199 이메일은 test@example.com')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', email: 'test@example.com', isUpdate: true }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /연락처: 010-5555-0199/);
  assert.match(r.calls.sms[0], /이메일: test@example\.com/);
});

test('알림·시트 전달 실패 뒤 같은 내용을 다시 보내면 막지 않고 다시 전달(실패 상태를 "전달됨"으로 남기지 않음)', async () => {
  const msg = [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199')];
  const CALC = tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true });
  const LEAD = { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24' };
  const failed = await run({ messages: msg, fail: true, script: [CALC, tool('submit_lead', LEAD), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(failed.calls.sms.length, 0);
  assert.equal(failed.body.state.snap, undefined);   // 전달 실패 상태는 남기지 않음
  assert.doesNotMatch(failed.reply, /담당자에게 전달됐어요/);
  const retry = await run({ messages: [...msg, A(failed.reply), U('접수 다시 해 주세요')], state: failed.body.state,
    script: [tool('submit_lead', Object.assign({}, LEAD, { isUpdate: true })), text('다시 접수했어요.')] });
  assert.equal(retry.calls.sms.length, 1);
  assert.ok(retry.body.state.snap);
});

// 테스터 G18: 알림만 실패하고 기록에는 남은 접수("확인 후 연락" 표시) 뒤 같은 말을 다시 보내면 알림이 다시 가야 함
const G18 = '베이직 커피세트 200잔, 서울 강남구, 12월 12일 14시 시작, 전기 돼요. 연락처 010-5555-0199';
const G18_CALC = tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-12', startTime: '14:00', powerAvailable: true });
const G18_LEAD = { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-12', region: '강남구' };
async function g18First() {
  const r = await run({ messages: [U(G18)], fail: 'alert', script: [G18_CALC, tool('submit_lead', G18_LEAD), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 0); assert.equal(r.calls.sheet.length, 1);
  assert.match(r.reply, /✅ 상담 접수 완료 — 담당자가 확인 후 연락드려요$/);   // 기록에만 남은 표시
  assert.equal(r.body.state.snap, undefined);
  return r;
}

test('테스터 G18: 알림만 실패한 뒤 같은 말을 다시 보내고 모델이 다시 접수하면 신규 상담 신청 1건 전달', async () => {
  const first = await g18First();
  const r = await run({ messages: [U(G18), A(first.reply), U(G18)], state: first.body.state,
    script: [G18_CALC, tool('submit_lead', Object.assign({}, G18_LEAD, { isUpdate: true })), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 챗봇 상담 신청\]/);   // 담당자는 아직 이 손님을 모르므로 '추가 정보'가 아니라 신규
  assert.ok(!r.meta.tools.some((t) => t.resent || t.duplicate));
  assert.match(r.reply, /담당자에게 전달됐어요$/);
  assert.ok(r.body.state.snap);
});

test('테스터 G18: 알림만 실패한 뒤 모델이 다시 접수하지 않아도 서버가 다시 전달, 그다음 같은 말은 다시 보내지 않음', async () => {
  const first = await g18First();
  const second = await run({ messages: [U(G18), A(first.reply), U(G18)], state: first.body.state,
    script: [G18_CALC, text('**합계 800,000원** (확정 전 예상 금액)\n\n이미 접수돼 있어요.')] });
  assert.equal(second.calls.sms.length, 1);
  assert.equal(second.meta.alertRetry, true);
  assert.match(second.reply, /담당자에게 전달됐어요$/);
  const third = await run({ messages: [U(G18), A(first.reply), U(G18), A(second.reply), U(G18)], state: second.body.state,
    script: [G18_CALC, tool('submit_lead', Object.assign({}, G18_LEAD, { isUpdate: true })), text('이미 전달돼 있어요.')] });
  assert.equal(third.calls.sms.length, 0);   // 전달에 성공한 뒤의 같은 말은 중복 알림 없음
});

test('테스터 G18: 알림만 실패한 뒤 다른 말("접수됐나요?")에도 다시 접수하면 신규로 전달', async () => {
  const first = await g18First();
  const r = await run({ messages: [U(G18), A(first.reply), U('혹시 접수됐나요?')], state: first.body.state, script: [tool('submit_lead', G18_LEAD), text('네, 접수돼 있어요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /^\[푸드트럭하우스 챗봇 상담 신청\]/);
});

test('정규화 상태 비교: 금액이 같아도 전기가 바뀌면 보내고, 성함만 새로 생겨도 보냄', async () => {
  const msg = [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199')];
  const first = await run({ messages: msg, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  const hist = [...msg, A(first.reply)];
  const pw = await run({ messages: [...hist, U('전기 사용 가능 여부는 아직 몰라요')], state: first.body.state,
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24', isUpdate: true }), text('전기는 담당자가 확인해요.')] });
  assert.equal(pw.calls.sms.length, 1);
  const name = await run({ messages: [...hist, U('저는 김민수예요')], state: first.body.state,
    script: [tool('submit_lead', { contactName: '김민수', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24', isUpdate: true }), text('감사합니다.')] });
  assert.equal(name.calls.sms.length, 1);
  assert.match(name.calls.sms[0], /김민수/);
});

test('정규화 상태 비교: 일반판매에서 금액 없이 차량 대수만 바뀌어도 보냄', async () => {
  const sales = (trucks) => ({ date: '2026-12-20', place: '판교 광장', hours: '11:00~17:00', trucks, power: '있음', visitors: '1,000명', overview: '사내 가족 축제', layout: '광장 주차장 한쪽' });
  const msg = [U('회사 축제에 트럭 입점해서 방문객에게 판매하고 싶어요. 010-5555-0199')];
  const first = await run({ messages: msg, state: { type: 'sales' }, script: [tool('note_inquiry', sales('2대')), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('접수했어요.')] });
  assert.equal(first.calls.sms.length, 1);
  const again = await run({ messages: [...msg, A(first.reply), U('트럭은 3대로 할게요')], state: first.body.state,
    script: [tool('note_inquiry', sales('3대')), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true }), text('변경을 전달했어요.')] });
  assert.equal(again.calls.sms.length, 1);
  assert.match(again.calls.sms[0], /3대/);
});

test('앞서 전달한 상담 상태와 같으면 다시 보내지 않고, 새 문의 주제(할인)가 생긴 추가 정보는 보냄', async () => {
  const first = await run({ messages: [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.ok(first.body.state.snap && first.body.state.snap.total === '800000');
  const hist = [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199'), A(first.reply)];
  const same = await run({ messages: [...hist, U('접수 잘 됐죠?')], state: first.body.state,
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24', isUpdate: true }), text('네, 접수돼 있어요.')] });
  assert.equal(same.calls.sms.length, 0);
  const disc = await run({ messages: [...hist, U('할인도 되나요?')], state: first.body.state,
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '베이직 200', eventDate: '2026-12-24', isUpdate: true, note: '할인 문의' }), text('할인은 담당자가 확인해 드려요.')] });
  assert.equal(disc.calls.sms.length, 1);
  assert.match(disc.calls.sms[0], /문의: 할인 문의/);
});

// ── P0 장소 출장비·완료 표시 ──
test('TC-03: 강남대학교는 근거 있는 매핑(용인)으로 서울·경기남부 출장비 100,000원, 이름으로 알 수 없는 장소는 권역 미정', async () => {
  const a = await calculateQuote({ items: ITEMS, region: '강남대학교' });
  assert.equal(a.regionGroup, '서울·경기남부'); assert.equal(a.costs.출장비, 100000); assert.equal(a.subtotal, 1990000);
  const b = await calculateQuote({ items: ITEMS, region: '무슨대학교' });
  assert.equal(b.travelPending, true); assert.equal(b.subtotal, 1890000);
});

test('TC-03: 모델이 흉내 낸 완료 줄("견적 변경 접수 완료 — …")은 빼고 서버 완료 표시 1개만', async () => {
  const r = await run({ messages: [U('베이직 200잔 12월 24일 강남구 14시 전기 돼요. 010-5555-0199')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('**합계 800,000원** (확정 전 예상 금액)\n\n✅ 견적 변경 접수 완료 — 담당자에게 전달됐어요')] });
  assert.equal((r.reply.match(/접수 완료/g) || []).length, 1);
});

// ── P1 알림 정확성 ──
test('TC-05: 행사 장소(서울대학교)를 회사명 칸에 넣으면 뺌(손님이 소속이라고 하지 않음)', async () => {
  const r = await run({ messages: [U('베이직 200잔 12월 24일 서울대학교에서 14시, 전기 돼요. 010-5555-0199')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '서울대학교', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', company: '서울대학교', address: '서울대학교' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.calls.sms[0], /담당자\/회사: 서울대학교/);
  assert.match(r.calls.sms[0], /견적서 빈 칸: 행사명·회사/);
});

test('TC-04: 자동 수량 변경 접수에도 직전 음료 구성과 견적서 빈 칸이 남음', async () => {
  const STATE = { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', date: '2026-12-24', sides: [], drink: '기본 구성(확정): 아메리카노·애플캐모마일·유자차·핫초코' } };
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('300잔으로 줄여 주세요')];
  const r = await run({ messages: msgs, state: STATE, script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true, sideBanners: [] }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.match(r.calls.sms[0], /음료 구성: 기본 구성\(확정\): 아메리카노/);
  assert.match(r.calls.sms[0], /견적서 빈 칸: /);
  assert.match(r.calls.sms[0], /현수막: 상단·중앙 서비스 · 좌·우 기본 디자인/);
});

test('TC-05: 지난 음료 변경 메모(초코라떼 삭제)는 이번 말과 무관하면 문의 칸에서 빠짐', async () => {
  const STATE = { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '14:00', date: '2026-12-24', sides: [] } };
  const msgs = [U('베이직 200잔 12월 24일 관악구 14시 전기 돼요. 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK), U('날짜를 12월 26일로 바꿔 주세요')];
  const r = await run({ messages: msgs, state: STATE, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '날짜: 12월 24일 → 12월 26일', note: '초코라떼 삭제 요청 반영. 날짜 변경 요청.' }), text('변경 요청을 전달했어요.')] });
  assert.doesNotMatch(r.calls.sms[0], /초코라떼/);
  assert.match(r.calls.sms[0], /문의: 날짜 변경 요청\./);
});

// ── P1 비표준 음료 ──
test('TC-05: 손님이 베이직세트 기준을 고른 뒤 음료를 빼면(6→5종) "아직 견적 전" 대신 고른 세트 기준 임시 견적 그대로', async () => {
  const msgs = [U('베이직 200잔 12월 24일 서울대 14시 전기 가능 010-5555-0199'), A('**합계 800,000원**\n\n' + MARK),
    U('아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼, 유자차 6종으로 해 주세요'), A('6종은 담당자가 확인해요.\n\n✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요'),
    U('일단 베이직세트 가격 기준으로 계산해 주세요'), A('**합계 1,200,000원** (확정 전 예상 금액)\n\n✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요'), U('초코라떼는 빼 주세요')];
  const r = await run({ messages: msgs, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '초코라떼 삭제' }), text('초코라떼를 뺀 5종으로 전달했어요. 견적은 베이직 기준 임시 그대로예요.')] });
  assert.match(r.calls.sms[0], /손님이 고른 베이직세트 기준 임시 견적 그대로/);
  assert.doesNotMatch(r.calls.sms[0], /아직 견적 전/);
});

test('전기 모름과 수량 변경을 한 번에 말하면 바뀐 내용에 전기 변경도 들어감(모델이 빠뜨려도)', async () => {
  const STATE = { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', date: '2026-12-24', sides: [] } };
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('전기 사용 가능 여부는 아직 모르겠어요. 커피를 300잔으로 줄여 주세요')];
  const r = await run({ messages: msgs, state: STATE, script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', sideBanners: [] }),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '인분: 400잔 → 300잔' }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.match(r.calls.sms[0], /바뀐 내용: 인분: 400잔 → 300잔 \/ 전기: 있음 → 미정\(손님 확인 중\)/);
});

test('테스터 G15-CHK12: 발전기 직접 준비 턴에 모델이 X배너를 빠뜨려도 직전 옵션 유지, "X배너 빼 주세요"면 뺌', async () => {
  const BASE = { items: [{ name: '베이직세트(커피음료 7종)', servings: 400 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00' };
  const first = await run({ messages: [U('베이직 400잔 12월 24일 강남구 14시요. X배너 2개 넣으면 얼마예요? 전기 안 돼요')],
    script: [tool('calculate_quote', Object.assign({}, BASE, { powerAvailable: false, extras: [{ name: 'X배너', qty: 2 }] })), text('확인했어요.')] });
  assert.deepEqual(first.body.state.cond.extras, [{ name: 'X배너', qty: 2 }]);
  const msgs = [U('베이직 400잔 12월 24일 강남구 14시요. X배너 2개 넣으면 얼마예요? 전기 안 돼요'), A(first.reply), U('발전기는 저희 회사에 있어서 저희가 준비할게요. 그럼 얼마로 줄어요? 010-5555-0199')];
  const r = await run({ messages: msgs, state: first.body.state, script: [tool('calculate_quote', Object.assign({}, BASE, { powerAvailable: false, extras: [] })), text('**합계 1,540,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.deepEqual(r.meta.extrasKeepGuard, ['X배너']);
  assert.equal(calc.costs.X배너, 40000);
  assert.equal(calc.costs.자가발전기, 0);
  const off = await run({ messages: [...msgs.slice(0, 2), U('X배너는 빼 주세요')], state: first.body.state, script: [tool('calculate_quote', Object.assign({}, BASE, { powerAvailable: false, extras: [] })), text('뺐어요.')] });
  assert.equal(off.meta.tools.find((t) => t.name === 'calculate_quote').costs.X배너, 0);
});

// ── P2 고객 안내 문구 ──
test('TC-04: 좌우 맞춤 취소로 금액이 줄었는데 "견적은 그대로"라고 하면 실제 바뀐 금액으로', async () => {
  const STATE = { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', date: '2026-12-24', sides: ['좌', '우'] } };
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,460,000원** (확정 전 예상 금액)\n\n' + MARK), U('좌우 맞춤 현수막은 취소할게요')];
  const r = await run({ messages: msgs, state: STATE, script: [tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: 400 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true, sideBanners: [] }),
    text('좌우는 기본 디자인으로 바꿨어요. 견적은 그대로예요.\n**합계 1,420,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(r.reply, /견적은 그대로/);
  assert.match(r.reply, /합계가 1,460,000원에서 1,420,000원으로 바뀌었어요\./);
});

test('전기 미정이면 계산 기준을 한 번 밝히고, 짧은 장소 고지는 한 대화에 한 번', async () => {
  const VN = '📍 트럭 배치 장소는 고객사에서 섭외해 주셔야 해요. 섭외되지 않은 장소에서 진행해 민원·과태료·주차비 등이 생기면 고객님 부담이에요.';
  const msgs = [U('베이직 200잔 12월 24일 강남구 14시. 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n' + VN + '\n\n' + MARK), U('전기는 아직 몰라요. 300잔으로 늘려 주세요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00' }),
    text('**합계 1,150,000원** (확정 전 예상 금액)\n' + VN)] });
  assert.match(r.reply, /※ 전기는 확인 전이라 220V 연결 가능 기준으로 계산했어요\. 연결이 안 되면 자가발전기 50,000원이 더해져요\./);
  assert.doesNotMatch(r.reply, /트럭 배치 장소는 고객사에서/);
  // 모델이 고지를 첫 문장만 잘라 써도 같은 고지로 봄
  const cut = await run({ messages: msgs, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00' }),
    text('**합계 1,150,000원** (확정 전 예상 금액)\n📍 트럭 배치 장소는 고객사에서 섭외해 주셔야 해요.')] });
  assert.doesNotMatch(cut.reply, /트럭 배치 장소는 고객사에서/);
});
