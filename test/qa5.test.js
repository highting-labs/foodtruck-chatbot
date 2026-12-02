// test/qa5.test.js — 5차 운영 검수 후속(이슈 #113·#87·#121): 알림 공통 명세·직전 유효 상태, 기본 음료 구성 복귀, 장소와 상세 주소, 견적 변경 분류·요일·전달 실패 문장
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
const inquiry = require('../src/inquiry/inquiry.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'q' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state, fail = false }) {   // fail: 'alert'면 알림만 실패(시트에는 남음)
  const calls = { sms: [], sheet: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { if (fail) return json(400, { errorMessage: 'NotEnoughBalance' }); calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'qa5-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-5555-0199';
const SET4 = '간편세트(커피음료 4종)', CHURROS = '츄러스(30cm)';
const CALC = (n, extra = {}) => tool('calculate_quote', Object.assign({ items: [{ name: SET4, servings: n }, { name: CHURROS, servings: n }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true, extras: [{ name: 'X배너', qty: 2 }] }, extra));

// 첫 접수(X배너 2개 포함) → 접수 표시가 붙은 답과 상태
async function firstLead() {
  const msgs = [U(`간편세트 400잔이랑 츄러스 400인분, 12월 24일 강남구 14시 시작, 전기 돼요. X배너 2개도 넣어 주세요. ${PHONE}`)];
  const r = await run({ messages: msgs, state: { type: 'catering' }, script: [CALC(400), tool('submit_lead', { contactName: '미기재', phone: PHONE, menu: '간편 400, 츄러스 400' }), text('**합계 2,660,000원** (확정 전 예상 금액)')] });
  assert.equal(r.calls.sms.length, 1);
  return { msgs: [...msgs, A(r.reply)], state: r.body.state, sms: r.calls.sms[0] };
}

// ── 1. 알림 공통 명세 ──
test('#113: 신규 접수 알림에 메뉴별 단가·수량·금액, 출장비, X배너 수량·금액, 부가세 별도·포함 합계', async () => {
  const { sms, state } = await firstLead();
  assert.match(sms, /견적 명세:/);
  assert.match(sms, /- 간편세트\(커피음료 4종\) 3,300원 × 400잔 = 1,320,000원/);
  assert.match(sms, /- 츄러스\(30cm\) [\d,]+원 × 400인분 = [\d,]+원/);
  assert.match(sms, /- 출장비\(서울·경기남부\): 100,000원/);
  assert.match(sms, /- X배너 2개: 40,000원/);
  assert.match(sms, /- 합계 [\d,]+원\(부가세 별도\) · 부가세 포함 [\d,]+원/);
  assert.match(sms, /현수막: /); assert.match(sms, /전기: 있음/);
  assert.ok(Array.isArray(state.cond.items) && state.cond.costs.X배너 === 40000);   // 직전 유효 견적 명세가 상태에 남음
});

test('#113 TC-04: 자동 수량 변경(모델이 접수하지 않음)도 "변경 요청" 머리글, 단위 있는 바뀐 내용, X배너 2개 40,000원', async () => {
  const f = await firstLead();
  const r = await run({ messages: [...f.msgs, U('300잔이랑 300인분으로 줄여 주세요')], state: f.state,
    script: [CALC(300, { extras: undefined }), text('**합계 2,000,000원** (확정 전 예상 금액)')] });   // 모델이 재계산에서 X배너를 빠뜨려도 직전 옵션 유지(c3f4de7)
  assert.equal(r.calls.sms.length, 1);
  const sms = r.calls.sms[0];
  assert.match(sms, /^\[푸드트럭하우스 챗봇 상담 · 변경 요청/);
  assert.match(sms, /바뀐 내용: [^\n]*간편세트\(커피음료 4종\): 400잔 → 300잔/);
  assert.match(sms, /츄러스\(30cm\): 400인분 → 300인분/);
  assert.match(sms, /- X배너 2개: 40,000원/);
  assert.match(sms, /변경: 견적 /);
});

test('#113 TC-06: 계산 없는 추가 정보(할인 문의)에도 전기·현수막 줄과 직전 견적 명세(X배너 포함)', async () => {
  const f = await firstLead();
  const st = Object.assign({}, f.state, { cond: Object.assign({}, f.state.cond) }); delete st.cond.sides;   // 현수막 조건이 상태에 없던 대화(좌·우를 정한 적 없음)
  const r = await run({ messages: [...f.msgs, U('할인은 따로 안 되나요?')], state: st,
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, note: '할인 가능 여부 문의' }), text('할인 여부는 담당자가 확인해서 안내드려요.')] });
  assert.equal(r.calls.sms.length, 1);
  const sms = r.calls.sms[0];
  assert.match(sms, /^\[푸드트럭하우스 챗봇 상담 · 추가 정보/);   // 금액·구성 변화 없음 → 추가 정보
  assert.match(sms, /전기: 있음/);   // 손님 말(전기 돼요) 기준
  assert.match(sms, /현수막: /);
  assert.match(sms, /견적 명세\(직전 견적 기준\):/);
  assert.match(sms, /- X배너 2개: 40,000원/);
});

test('#113: 전기를 말한 적 없는 대화의 계산 없는 추가 정보에도 전기 줄(직전 견적은 있다고 보고 계산)', async () => {
  const f = await firstLead();
  const st = Object.assign({}, f.state, { cond: Object.assign({}, f.state.cond) }); delete st.cond.power;
  const msgs = [U(`간편세트 400잔이랑 츄러스 400인분, 12월 24일 강남구 14시 시작. ${PHONE}`), f.msgs[1], U('할인은 따로 안 되나요?')];
  const r = await run({ messages: msgs, state: st, script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, note: '할인 가능 여부 문의' }), text('할인 여부는 담당자가 확인해서 안내드려요.')] });
  assert.match(r.calls.sms[0], /전기: 확인 필요\(있다고 보고 계산\)/);
});

test('#113: 화면이 돌려준 견적 명세는 계산이 맞는 것만 받음(금액 ≠ 단가 × 수량이면 버림)', () => {
  const ok = inquiry.cleanState({ cond: { items: [{ name: SET4, unitPrice: 3300, servings: 100, amount: 330000 }], costs: { 출장비: 100000 }, sub: 430000, rg: '서울·경기남부', trucks: 1 } });
  assert.equal(ok.cond.sub, 430000);
  const bad = inquiry.cleanState({ cond: { items: [{ name: SET4, unitPrice: 3300, servings: 100, amount: 1 }], costs: {}, sub: 1 } });
  assert.equal(bad.cond, undefined);
  const badSum = inquiry.cleanState({ cond: { items: [{ name: SET4, unitPrice: 3300, servings: 100, amount: 330000 }], costs: { 출장비: 100000 }, sub: 999 } });
  assert.equal(badSum.cond, undefined);
});

// ── 2. 기본 음료 구성 복귀 ──
const DRINK6 = [U(`베이직세트 200잔 12월 24일 강남구 14시 시작 전기 돼요. 음료는 6종으로 해 주세요. ${PHONE}`), A('6종 구성은 담당자가 확인해 안내드려요.'), U('베이직세트 가격 기준으로 볼게요'), A('**합계 900,000원** (확정 전 예상 금액)\n\n✅ 상담 접수 완료 — 담당자에게 전달됐어요')];
const BASIC = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true };

test('#87: 비표준 6종 → "베이직 7종 전체로 할게요"면 음료 구성 확인 상태·빈 칸 해제, 기본 구성(확정)', async () => {
  const r = await run({ messages: [...DRINK6, U('그냥 베이직 7종 전체로 할게요')], state: { type: 'catering', quote: 'ok', cond: { drink: '손님 희망 6종 (손님 말: 음료는 6종으로 해 주세요)' } },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, drinkChoice: '손님 희망 6종 (손님 말: 음료는 6종으로 해 주세요)' }), text('베이직 기본 구성으로 정리했어요.')] });
  const sms = r.calls.sms[0];
  assert.doesNotMatch(sms, /음료 구성 확인 필요/);
  assert.doesNotMatch(sms, /빈 칸:[^\n]*음료 구성/);
  assert.match(sms, /음료 구성: 기본 구성\(확정\) — 베이직세트 7종/);
});

test('#87: 기본 구성으로 돌아온 뒤 "카페라떼를 바닐라라떼로 바꿔"면 다시 담당자 확인(기본 구성에서 바꾼 것 표시)', async () => {
  const r = await run({ messages: [...DRINK6, U('그냥 베이직 7종 전체로 할게요'), A('기본 구성으로 정리했어요.\n\n✅ 추가 정보 전달 완료 — 담당자에게 전달됐어요'), U('카페라떼를 바닐라라떼로 바꿔 주세요')],
    state: { type: 'catering', quote: 'ok', cond: { drink: '기본 구성(확정) — 베이직세트 7종' } },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, changes: '음료: 카페라떼 → 바닐라라떼' }), text('변경 요청을 담당자에게 전달했어요.')] });
  const sms = r.calls.sms[0];
  assert.match(sms, /⚠ 음료 구성 확인 필요 — 손님 희망 7종 \(베이직세트 기본 구성에서 카페라떼 → 바닐라라떼\)/);
  assert.match(sms, /빈 칸:[^\n]*음료 구성/);
});

// ── 3. 행사 장소와 상세 주소 ──
test('#121: 학교 이름만 받은 접수는 "장소 … (상세 주소 확인 전)", 빈 칸에 상세 주소. 손님이 말하지 않은 도로명 주소는 뺌', async () => {
  const msgs = [U(`베이직세트 200잔 12월 24일 강남대학교 14시 시작 전기 돼요. ${PHONE}`)];
  const calc = tool('calculate_quote', Object.assign({}, BASIC, { region: '강남대학교' }));
  const a = await run({ messages: msgs, state: { type: 'catering' }, script: [calc, tool('submit_lead', { contactName: '미기재', phone: PHONE, address: '강남대학교' }), text('**합계 900,000원** (확정 전 예상 금액)')] });
  assert.match(a.calls.sms[0], /장소: 강남대학교 \(상세 주소 확인 전\)/);
  assert.match(a.calls.sms[0], /빈 칸:[^\n]*상세 주소/);
  assert.match(a.calls.sms[0], /출장비\(서울·경기남부\)/);   // 강남대학교 → 용인 권역 계산 유지
  const b = await run({ messages: msgs, state: { type: 'catering' }, script: [calc, tool('submit_lead', { contactName: '미기재', phone: PHONE, address: '경기 용인시 기흥구 강남로 40' }), text('**합계 900,000원** (확정 전 예상 금액)')] });
  assert.doesNotMatch(b.calls.sms[0], /강남로 40/);
  assert.match(b.calls.sms[0], /챗봇이 적은 상세 주소가 손님 말에 없어 뺌/);
});

test('#121: 손님이 직접 말한 도로명 주소는 그대로 주소 칸', async () => {
  const r = await run({ messages: [U(`베이직세트 200잔 12월 24일 서울 강남구 테헤란로 152 14시 시작 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [tool('calculate_quote', BASIC), tool('submit_lead', { contactName: '미기재', phone: PHONE, address: '서울 강남구 테헤란로 152' }), text('**합계 900,000원** (확정 전 예상 금액)')] });
  assert.match(r.calls.sms[0], /주소: 서울 강남구 테헤란로 152/);
  assert.doesNotMatch(r.calls.sms[0], /빈 칸:[^\n]*주소/);
});

test('#121: 강남대학교 손님에게 "예: 서울 강남구 …" 주소 예시를 쓰면 예시를 뺌', async () => {
  const r = await run({ messages: [U('베이직세트 200잔 강남대학교에서 해요')], state: { type: 'catering' },
    script: [text('행사 날짜와 상세 주소(예: 서울 강남구 테헤란로 1)를 알려 주세요.')] });
  assert.doesNotMatch(r.reply, /강남구/);
  assert.equal(r.meta.addrExampleGuard, true);
});

// ── 4. 요일·전달 실패 문장 ──
test('#87: 접수 메모의 "12/24 수요일"은 달력대로 목요일(2026-12-24)', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 2, 3));
  const r = await run({ messages: [U(`베이직세트 200잔 12월 24일 강남구 14시 시작 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [tool('calculate_quote', BASIC), tool('submit_lead', { contactName: '미기재', phone: PHONE, note: '12/24 수요일 행사, 사내 송년회' }), text('**합계 900,000원** (확정 전 예상 금액)')] });
  assert.match(r.calls.sms[0], /12\/24 목요일/);
  assert.doesNotMatch(r.calls.sms[0], /수요일/);
});

test('전달 실패: 알림이 안 갔는데 모델이 "담당자에게 전달했어요"라고 쓰면 기록 사실대로 바꾸고 표시도 "확인 후 연락"', async () => {
  const r = await run({ messages: [U(`베이직세트 200잔 12월 24일 강남구 14시 시작 전기 돼요. ${PHONE}`)], state: { type: 'catering' }, fail: 'alert',
    script: [tool('calculate_quote', BASIC), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 900,000원** (확정 전 예상 금액)\n\n상담 내용을 담당자에게 전달했어요.')] });
  assert.equal(r.calls.sms.length, 0);
  assert.doesNotMatch(r.reply, /담당자에게 전달/);
  assert.match(r.reply, /담당자가 확인할 수 있게 접수해 두었어요/);
  assert.match(r.reply, /✅ 상담 접수 완료 — 담당자가 확인 후 연락드려요$/);
  // 정상 전달이면 모델 문장 그대로
  const ok = await run({ messages: [U(`베이직세트 200잔 12월 24일 강남구 14시 시작 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [tool('calculate_quote', BASIC), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 900,000원** (확정 전 예상 금액)\n\n상담 내용을 담당자에게 전달했어요.')] });
  assert.match(ok.reply, /담당자에게 전달했어요/);
});
