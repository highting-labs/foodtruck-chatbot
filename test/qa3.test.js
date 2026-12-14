// test/qa3.test.js — 3차 실무 검수(이슈 #121·#113·#87): 연락처 요청 시점, 지역 확인 뒤 출장비, 알림 정확성, 현수막 사진 재노출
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

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'q' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const calls = { sms: [], sheet: [], bodies: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.bodies.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  state = require('./server-ledger.js').withServerLedger(messages, 'qa3-test-0001', state);   // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속)
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'qa3-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const INTRO = '커피차 견적 도와드릴게요. 아래 5가지만 알려 주세요.\n1. 행사 날짜\n2. 행사 장소 정확한 주소\n3. 배식 시간(모르시면 비워 두셔도 돼요)\n4. 커피 세트 종류와 잔 수\n5. 220V 전기 연결 가능 여부';
const ITEMS = [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 300 }];
const ALL4 = ['행사 날짜', '행사 장소 정확한 주소', '배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부'];

test('#121 TC-01: 메뉴·수량만 말하면 첫 안내에서 조건을 물었어도 카드 없이 조건 4개를 묻고, 모델의 연락처 요청도 뺌', async () => {
  const r = await run({ messages: [U('커피차 견적 받고 싶어요'), A(INTRO), U('간편세트 300잔이랑 츄러스 300인분이요')], state: { type: 'catering' },
    script: [tool('calculate_quote', { items: ITEMS }), text('간편세트 300잔과 츄러스 300인분으로 확인했어요. 행사 날짜·장소·배식 시간·전기를 알려 주세요. 연락처도 남겨 주세요.')] });
  assert.equal(r.body.card, undefined);
  assert.deepEqual(r.meta.tools[0].waitConditions, ALL4);
  assert.deepEqual(r.body.state.asked, ALL4);
  assert.equal(r.body.state.quote, 'wait');
  assert.doesNotMatch(r.reply, /연락처|견적서를 받으실/);
  assert.doesNotMatch(r.reply, /1,890,000|1,990,000/);
});

test('#121: 조건을 기다리는 중 계산 없는 턴(관련 없는 질문)에는 카드도, 모델의 연락처 요청도 없음', async () => {
  const msgs = [U('간편세트 300잔이랑 츄러스 300인분이요'), A('날짜·장소·배식 시간·전기를 알려 주세요.'), U('츄러스는 무슨 맛이에요?')];
  const r = await run({ messages: msgs, state: { type: 'catering', quote: 'wait', asked: ALL4 }, script: [text('기본 시나몬 츄러스예요. 연락처를 남겨 주시면 담당자가 안내해 드려요.')] });
  assert.equal(r.body.card, undefined);
  assert.doesNotMatch(r.reply, /연락처/);
  assert.match(r.reply, /시나몬 츄러스/);
});

test('#121: 조건을 기다리는 중 일부만 "몰라요"면 카드 없음, 남은 것도 모른다고 하면 카드(계산 없는 턴)', async () => {
  const ASK2 = ['배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부'];
  const base = [U('베이직 200잔 12월 12일 강남구'), A('배식 시작 시각과 220V 전기 연결 가능 여부를 알려 주세요(모르시면 비워 두셔도 돼요).')];
  const part = await run({ messages: [...base, U('시간은 아직 몰라요')], state: { type: 'catering', quote: 'wait', asked: ASK2 }, script: [text('네, 전기는 어떠세요?')] });
  assert.equal(part.body.card, undefined);
  const both = await run({ messages: [...base, U('둘 다 몰라요')], state: { type: 'catering', quote: 'wait', asked: ASK2 }, script: [text('알겠습니다.')] });
  assert.equal(both.body.card, 'ask');
});

test('#121: 연락처를 먼저 준 손님(예외)은 접수하되 지역이 없으면 출장비 미포함을 표시, 상태에 지역 없음 기록', async () => {
  const r = await run({ messages: [U('간편세트 300잔이랑 츄러스 300인분이요. 010-5555-0199')], state: { type: 'catering' },
    script: [tool('calculate_quote', { items: ITEMS }), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '간편 300, 츄러스 300' }), text('**합계 1,890,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /견적: 1,890,000원 \(부가세 별도\)[^\n]* · 출장비 미포함\(행사 지역 확인 전\)/);
  assert.match(r.calls.sms[0], /⚠ 출장비 미포함 — 행사 지역 확인 뒤 출장비 더해야 함/);
  assert.equal(r.body.state.cond.noRegion, true);
  // 다음 턴: 지역을 알려 주면 수량이 같아도 다시 계산하라는 안내가 모델에 감, 다시 계산하면 출장비 100,000원 포함 1,990,000원·변경 전달
  const msgs = [U('간편세트 300잔이랑 츄러스 300인분이요. 010-5555-0199'), A(r.reply), U('12월 24일 강남대학교 14시, 전기 가능해요')];
  const r2 = await run({ messages: msgs, state: r.body.state,
    script: [tool('calculate_quote', { items: ITEMS, region: '강남대학교', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }), text('**합계 1,990,000원** (확정 전 예상 금액)')] });
  assert.ok(JSON.stringify(r2.calls.bodies[0]).includes('앞선 견적은 행사 지역 없이 계산돼 출장비가 빠져 있어요'));
  const calc = r2.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.subtotal, 1990000);
  assert.equal(calc.costs.출장비, 100000);
  assert.equal(r2.calls.sms.length, 1);
  assert.match(r2.calls.sms[0], /변경: 견적 1,890,000원 → 1,990,000원/);
  assert.equal(r2.body.state.cond.noRegion, undefined);
});

test('#121: 손님이 시간을 말하지 않았는데 모델이 시작 시각을 넣으면 빼고, 시간은 아직 물을 조건으로 남김', async () => {
  const r = await run({ messages: [U('간편세트 300잔이랑 츄러스 300인분, 12월 24일 강남대학교, 전기 돼요')], state: { type: 'catering' },
    script: [tool('calculate_quote', { items: ITEMS, region: '강남대학교', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }), text('확인했어요. 배식 시작 시각을 알려 주세요.')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.input.startTime, undefined);
  assert.equal(r.meta.startInventGuard, true);
  assert.deepEqual(calc.waitConditions, ['배식 시작 시각(기본 제공 3시간)']);
  assert.equal(r.body.card, undefined);
});

test('조건을 2번 물어도 답이 없으면 미정으로 넘기고 카드(사용자 결정 12-01) — 1번째·2번째는 다시 물음', async () => {
  const ASK2 = ['배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부'];
  const CALC = { items: ITEMS, region: '강남대학교', eventDate: '2026-12-24' };
  const msgs = [U('간편세트 300잔이랑 츄러스 300인분, 12월 24일 강남대학교요'), A('배식 시작 시각과 220V 전기를 알려 주세요.'), U('츄러스는 무슨 맛이에요?')];
  // 한 번 물은 뒤 답 없음 → 다시 물음(물은 횟수 2)
  const second = await run({ messages: msgs, state: { type: 'catering', quote: 'wait', asked: ASK2, askN: { [ASK2[0]]: 1, [ASK2[1]]: 1 } },
    script: [tool('calculate_quote', CALC), text('시나몬이에요. 배식 시작 시각과 전기도 알려 주세요.')] });
  assert.equal(second.body.card, undefined);
  assert.deepEqual(second.body.state.askN, { [ASK2[0]]: 2, [ASK2[1]]: 2 });
  // 두 번 물었는데도 답 없음 → 미정으로 넘기고 카드
  const third = await run({ messages: [...msgs, A(second.reply), U('커피는 따뜻한 것도 되죠?')], state: second.body.state,
    script: [tool('calculate_quote', CALC), text('네, 따뜻한 음료도 돼요.')] });
  assert.equal(third.body.card, 'ask');
  assert.deepEqual(third.meta.condGaveUp, ASK2);
  // 계산 없는 턴도 같은 기준
  const noCalc = await run({ messages: [...msgs, A(second.reply), U('커피는 따뜻한 것도 되죠?')], state: second.body.state, script: [text('네, 따뜻한 음료도 돼요.')] });
  assert.equal(noCalc.body.card, 'ask');
});

// ── 알림 정확성(3차 검수 #113·#87) ──
const STATE_OK = { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', date: '2026-12-24', sides: [] } };
const CALC400 = { items: [{ name: '간편세트(커피음료 4종)', servings: 400 }], region: '용인', eventDate: '2026-12-24', startTime: '12:00', powerAvailable: true };
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';

test('#113: 바뀐 내용의 모델 금액(직전 금액 틀림)은 빼고 서버 변경 줄만, 좌·우 따로 제작 표시', async () => {
  const msgs = [U('12월 24일 용인 간편세트 커피 250잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 925,000원** (확정 전 예상 금액)\n\n' + MARK), U('좌측 현수막 따로 만들어 주세요')];
  const r = await run({ messages: msgs, state: STATE_OK, script: [tool('calculate_quote', Object.assign({}, CALC400, { items: [{ name: '간편세트(커피음료 4종)', servings: 250 }], sideBanners: ['좌'] })),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '좌측 현수막 1장 추가 (합계 1,400,000원 → 945,000원)' }), text('**합계 945,000원** (확정 전 예상 금액)')] });
  const sms = r.calls.sms[0];
  assert.match(sms, /바뀐 내용: 현수막: 좌·우 기본 디자인 → 좌측 따로 제작 · 우측 기본 디자인\n/);   // 4차 검수: 현수막 변경은 서버가 아는 직전 → 지금 값으로
  assert.doesNotMatch(sms, /1,400,000원 →/);
  assert.match(sms, /변경: 견적 925,000원 → 945,000원/);
  assert.match(sms, /현수막: 상단·중앙 서비스 · 좌측 따로 제작 · 우측 기본 디자인\(1장 20,000원\)/);
});

test('#113: 전기 변경 알림의 문의 칸에 예전 시간 변경 이야기가 다시 나오지 않음', async () => {
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('전기 사용 가능 여부는 아직 모르겠어요')];
  const r = await run({ messages: msgs, state: STATE_OK, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '전기: 가능 → 미정', note: '배식 시작 12시 → 15시 변경 요청 포함. 전기 사용 여부 모름(손님 말).' }), text('전기는 담당자가 확인해 드릴게요.')] });
  const sms = r.calls.sms[0];
  assert.doesNotMatch(sms, /문의:[^\n]*12시/);
  assert.match(sms, /문의:[^\n]*전기 사용 여부 모름/);
});

test('#87: 자동 전달(계산 있음)·계산 없는 추가 접수에도 날짜·시간 줄에 행사 날짜', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));
  const msgs = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK), U('300잔으로 줄여 주세요')];
  const auto = await run({ messages: msgs, state: STATE_OK, script: [tool('calculate_quote', Object.assign({}, CALC400, { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }] })), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.match(auto.calls.sms[0], /날짜·시간: 2026-12-24 12:00~15:00/);
  const noCalc = await run({ messages: [...msgs.slice(0, 2), U('이메일도 드릴게요 test@example.com')], state: STATE_OK,
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', email: 'test@example.com', isUpdate: true }), text('이메일도 전달했어요.')] });
  assert.match(noCalc.calls.sms[0], /날짜·시간: 2026-12-24/);
});

test('#87: 가짓수는 같고 음료만 바꾼 변경은 "견적 전"이 아니라 앞선 임시 견적 그대로로 표시', async () => {
  const SIX = '아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼, 유자차 6종으로 해 주세요';
  const msgs = [U('베이직 200잔 12월 24일 서울대 14시 전기 가능 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n\n' + MARK), U(SIX),
    A('6종은 담당자가 확인해요.\n**합계 800,000원** (확정 전 예상 금액)\n\n✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요'), U('딸기라떼 대신 바닐라라떼로 해 주세요')];
  const r = await run({ messages: msgs, script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '딸기라떼 → 바닐라라떼' }), text('교체 요청을 전달했어요. 견적은 베이직 기준 임시 800,000원 그대로예요.')] });
  assert.match(r.calls.sms[0], /가짓수는 같고 음료만 바뀜 — 앞서 안내한 세트 기준 임시 견적 그대로/);
  assert.doesNotMatch(r.calls.sms[0], /이 구성으로는 아직 견적 전/);
});

test('#113: 성함·회사명은 한 번만 물음(접수·변경 뒤 반복 제거)', async () => {
  const msgs = [U('베이직 200잔 12월 24일 서울대 14시 전기 가능 010-5555-0199'), A('**합계 800,000원** (확정 전 예상 금액)\n견적서에 넣을 성함(회사명)도 남겨 주시겠어요?\n\n' + MARK), U('300잔으로 늘려 주세요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }], region: '관악구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true, sideBanners: [] }),
    text('**합계 1,150,000원** (확정 전 예상 금액)\n견적서에 넣을 성함(회사명)도 알려 주시면 함께 정리해 드릴게요.')] });
  assert.doesNotMatch(r.reply, /성함/);
  assert.match(r.reply, /1,150,000/);
});

test('#113: 전기 변경의 바뀐 내용은 서버가 아는 직전 값으로, 수량 변경 메모에 남은 앞선 시간 변경 이야기는 비움', async () => {
  const base = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK)];
  const p = await run({ messages: [...base, U('전기 사용 가능 여부는 아직 모르겠어요')], state: STATE_OK,
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '전기 연결 여부: 미확인 → 미확인 상태로 기록' }), text('전기는 담당자가 확인해 드릴게요.')] });
  assert.match(p.calls.sms[0], /바뀐 내용: 전기: 있음 → 미정\(손님 확인 중\)\n/);
  const q = await run({ messages: [...base, U('커피를 300잔으로 줄여주세요')], state: Object.assign({}, STATE_OK, { cond: Object.assign({}, STATE_OK.cond, { start: '15:00' }) }),
    script: [tool('calculate_quote', Object.assign({}, CALC400, { items: [{ name: '간편세트(커피음료 4종)', servings: 300 }], startTime: '15:00' })),
      tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '수량: 400잔 → 300잔', note: '배식 시작 시각 14시→15시 변경 요청 반영(15:00~18:00).' }), text('**합계 1,090,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(q.calls.sms[0], /문의:/);
  assert.match(q.calls.sms[0], /바뀐 내용: 수량: 400잔 → 300잔/);
});

// ── 현수막 사진(3차 검수) ──
test('현수막 사진: 기본 디자인으로 바꾸거나 맞춤 현수막을 취소하는 말에는 다시 붙이지 않고, 예시를 보여 달라면 붙임', async () => {
  const msgs = (last) => [U('베이직 200잔 12월 24일 서울대 14시 전기 가능 010-5555-0199'), A('**합계 840,000원** (확정 전 예상 금액)\n별도 디자인 요청이 없으시면 기본 현수막 디자인으로 준비해 드려요.\n\n' + MARK), U(last)];
  for (const said of ['좌우 현수막은 기본 디자인으로 할게요', '맞춤 현수막은 취소해 주세요']) {
    const r = await run({ messages: msgs(said), script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '관악구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true, sideBanners: [] }), text('**합계 800,000원** (확정 전 예상 금액)')] });
    assert.doesNotMatch(r.reply, /banner-ex-/, said);
  }
  const show = await run({ messages: msgs('현수막 예시 사진 다시 보여 주세요'), script: [text('네, 예시예요.')] });
  assert.match(show.reply, /banner-ex-t09-sides-chat\.jpg/);
});

// ── 테스터 G13·G14 반영 ──
const BASE_LEAD = [U('12월 24일 용인 간편세트 커피 400잔, 12시 시작, 전기 가능해요. 010-5555-0199'), A('**합계 1,420,000원** (확정 전 예상 금액)\n\n' + MARK)];

test('발전기 직접 준비(사용자 결정 12-01): 전기 없음이어도 대여료 없이 계산, 알림 "손님이 발전기 직접 준비 — 대여료 없음"', async () => {
  const r = await run({ messages: [...BASE_LEAD, U('전기가 안 된대요. 발전기는 저희 회사에 있어서 저희가 준비할게요. 그럼 얼마예요?')], state: STATE_OK,
    script: [tool('calculate_quote', Object.assign({}, CALC400, { powerAvailable: false })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '전기: 있음 → 없음(발전기 손님 준비)' }), text('**합계 1,420,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.input.ownGenerator, true);
  assert.equal(calc.costs.자가발전기, 0);
  assert.equal(calc.subtotal, 1420000);
  assert.match(r.calls.sms[0], /전기: 없음\(손님이 발전기 직접 준비 — 대여료 없음\)/);
  assert.match(r.calls.sms[0], /견적: 1,420,000원/);
  // 발전기를 빌리겠다고 하면 다시 대여료
  const rent = await run({ messages: [...BASE_LEAD, U('전기가 안 돼요. 발전기는 빌려 주세요')], state: STATE_OK,
    script: [text('TYPE: catering'), tool('calculate_quote', Object.assign({}, CALC400, { powerAvailable: false, ownGenerator: true })), text('**합계 1,470,000원** (확정 전 예상 금액)')] });   // "빌려"는 렌탈 단서라 분류 호출이 먼저 감
  const c2 = rent.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(c2.input.ownGenerator, undefined);
  assert.equal(c2.costs.자가발전기, 50000);
});

test('테스터 G14-113 #7: 전기를 모른다는 손님에게 모델이 발전기 옵션을 넣어도 빼고 1,420,000원 그대로, 알림 "확인 필요"', async () => {
  const r = await run({ messages: [...BASE_LEAD, U('전기 사용 가능 여부는 아직 모르겠어요.')], state: STATE_OK,
    script: [tool('calculate_quote', Object.assign({}, CALC400, { extras: [{ name: '발전기', qty: 1 }] })), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, changes: '전기: 있음 → 미정' }), text('**합계 1,420,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.subtotal, 1420000);
  assert.equal(r.meta.genExtraGuard, true);
  assert.match(r.calls.sms[0], /전기: 확인 필요/);
  assert.doesNotMatch(r.calls.sms[0], /1,470,000/);
});

test('테스터 G14-TC03: 판매 → 케이터링으로 넘어온 대화(상태에 횟수 없음)는 앞선 판매 질문을 세지 않고 조건을 묻고, "둘 다 몰라"는 전기도 미정', async () => {
  const msgs = [U('행사장에서 방문객에게 판매할 트럭 입점 문의요'), A('운영 시간과 전기 지원 가능 여부를 알려 주세요.'), U('운영 시간은 10시부터요. 전기 지원 가능 여부는 확인해 볼게요'),
    A('운영 시간, 전기 지원 가능 여부, 예상 방문객을 알려 주세요.'), U('판매 말고 회사가 음식을 제공하는 케이터링으로 바꿀게요. 츄러스 300인분으로 견적 받고 싶어요. 12월 20일 용인이에요')];
  const CH = { items: [{ name: '츄러스(30cm)', servings: 300 }], region: '용인', eventDate: '2026-12-20' };
  const a = await run({ messages: msgs, state: { type: 'catering', quote: 'ok', cond: { date: '2026-12-20' } }, script: [tool('calculate_quote', CH), text('츄러스 300인분, 12월 20일 용인으로 확인했어요. 배식 시작 시각과 전기를 알려 주세요.')] });
  assert.equal(a.body.card, undefined);
  assert.deepEqual(a.meta.tools[0].waitConditions, ['배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부']);
  const b = await run({ messages: [...msgs, A(a.reply), U('둘 다 몰라')], state: a.body.state,
    script: [tool('calculate_quote', Object.assign({}, CH, { powerAvailable: true })), text('배식 시간과 전기는 기본값(배식 3시간, 전기 가능한 것으로 보고)으로 맞춰서 계산했어요.')] });
  assert.equal(b.meta.tools[0].input.powerAvailable, undefined);
  assert.equal(b.body.card, 'ask');
  assert.equal(b.body.state.cond.power, 'unknown');
  assert.doesNotMatch(b.reply, /가능한 것으로 보고/);
});

test('테스터 G13-B1: 계산 없는 턴에 "좌우는 기본으로 할게요" — 알림 현수막 줄 "좌·우 기본 디자인", 빈 칸에 출력물 없음, 상태에 남김', async () => {
  const r = await run({ messages: [...BASE_LEAD, U('좌우는 기본으로 할게요')], state: { type: 'catering', quote: 'ok', cond: { power: 'yes', start: '12:00', date: '2026-12-24' } },
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', isUpdate: true, note: '좌우 현수막 기본 디자인으로' }), text('네, 좌우는 기본 디자인으로 준비할게요.')] });
  assert.match(r.calls.sms[0], /현수막: 상단·중앙 서비스 · 좌·우 기본 디자인/);
  assert.doesNotMatch(r.calls.sms[0], /견적서 빈 칸:[^\n]*출력물/);
  assert.deepEqual(r.body.state.cond.sides, []);
});
