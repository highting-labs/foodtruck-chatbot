// test/drink-wish.test.js — 손님 희망 음료 목록(이슈 #87): 메뉴판 밖 음료 보존, 추가·삭제·교체·전체 재지정, 가격 기준만 바꿀 때는 그대로
// 바깥 서비스는 전부 가짜. 실제 문자·시트·보드 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  LEAD_SMS_ENABLED: 'true', // 알림 내용 검사는 문자 경로로(#108 뒤 기본은 Slack 전용)
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const handler = require('../api/chat.js');
const { drinkRequest } = handler;

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'd' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script }) {
  const calls = { sms: [], sheet: [], chatlog: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.includes('/rpc/chat_log_add')) { calls.chatlog.push(body.p_rows); return json(200, {}); }
    if (u === 'https://slack.test/quote') return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: { messages, sessionId: 'drink-wish-0001', page: 'test' }, headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const logged = calls.chatlog.flat().find((r) => r.role === 'assistant');
  return { reply: (res.body && res.body.reply) || '', calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const FIVE = '아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼 이렇게 5종으로 해주세요.';
const SIX = ['아메리카노', '카페라떼', '딸기라떼', '애플시나몬티', '초코라떼', '유자차'];

test('희망 목록: 메뉴판 밖 음료(딸기라떼·애플시나몬티·초코라떼)도 그대로, 커피·분식·떡볶이·세트 이름은 음료로 잡지 않음', () => {
  const r = drinkRequest(['커피 200잔, 분식 100인분이고 12월 24일 14시 시작입니다.', FIVE, '분식은 떡볶이 100인분으로 해주세요.']);
  assert.equal(r.count, 5);
  assert.deepEqual(r.names, ['아메리카노', '카페라떼', '딸기라떼', '애플시나몬티', '초코라떼']);
  assert.equal(r.mismatch, false);
});

test('희망 목록: 추가(5→6) 뒤 가격 기준만 바꾸면 그대로 6개 — 이슈 #87 재현 순서', () => {
  const add = drinkRequest([FIVE, '음료에 유자차도 추가해서 6종으로 바꿔주세요.']);
  assert.equal(add.count, 6);
  assert.deepEqual(add.names, SIX);
  const basis = drinkRequest([FIVE, '음료에 유자차도 추가해서 6종으로 바꿔주세요.', '일단 베이직세트 가격 기준으로 계산해 주세요.']);
  assert.deepEqual(basis.names, SIX);
});

test('희망 목록: 삭제·교체·전체 재지정의 의미를 구분하고, 가짓수와 목록이 다르면 임의로 채우지 않고 표시', () => {
  assert.deepEqual(drinkRequest([FIVE, '초코라떼는 빼 주세요']).names, ['아메리카노', '카페라떼', '딸기라떼', '애플시나몬티']);
  assert.deepEqual(drinkRequest([FIVE, '딸기라떼 대신 바닐라라떼로 해 주세요']).names, ['아메리카노', '카페라떼', '바닐라라떼', '애플시나몬티', '초코라떼']);
  assert.deepEqual(drinkRequest([FIVE, '애플시나몬티를 유자차로 바꿔 주세요']).names, ['아메리카노', '카페라떼', '딸기라떼', '유자차', '초코라떼']);
  assert.deepEqual(drinkRequest([FIVE, '다시 정할게요. 아메리카노, 녹차, 레몬에이드, 핫초코, 밀크티 5종이요']).names, ['아메리카노', '녹차', '레몬에이드', '핫초코', '밀크티']);
  const mis = drinkRequest([FIVE, '6종으로 늘려 주세요']);
  assert.equal(mis.count, 6);
  assert.equal(mis.names.length, 5);
  assert.equal(mis.mismatch, true);
});

test('표준 세트 안 음료 교체(베이직 7종에서 2개 교체)는 비표준 요청으로 잡지 않음', () => {
  assert.equal(drinkRequest(['베이직세트 200잔이요', '카페라떼 대신 바닐라라떼로, 유자차 대신 레몬에이드로 바꿔 주세요']), null);
});

test('#87 흐름: 6종 + 베이직 기준 견적에서 모델이 초코라떼를 빠뜨린 희망 구성 줄을 서버가 6개로 바로잡고, 알림·시트에도 6개', async () => {
  const msgs = [U('커피 200잔, 분식 100인분이고 12월 24일 서울대학교에서 14시 시작입니다. 전기 가능합니다.'), A('커피 세트와 분식 메뉴를 알려 주세요.'), U(FIVE), A('간편 기준으로 볼게요.'),
    U('분식은 떡볶이 100인분으로 해주세요. 010-5555-0199'), A('**합계 1,160,000원**\n\n✅ 상담 접수 완료 — 담당자에게 전달됐어요'), U('음료에 유자차도 추가해서 6종으로 바꿔주세요.'), A('6종 구성은 담당자가 확인해서 금액과 함께 안내드려요.\n\n✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요'),
    U('일단 베이직세트 가격 기준으로 계산해 주세요.')];
  const CALC = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }, { name: '떡볶이', servings: 100 }], region: '서울 관악구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true };
  const r = await run({ messages: msgs, script: [tool('calculate_quote', CALC), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', changes: '커피 세트: 간편 → 베이직 기준', drinkChoice: '희망 6종: 아메리카노·카페라떼·딸기라떼·애플시나몬티·유자차' }),
    text('- 베이직세트 3,500원 × 200잔 — 700,000원\n희망 구성: 6종 — 아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 유자차 (베이직세트(7종) 기준 임시 견적 · 담당자 확인 후 확정)\n**합계 1,200,000원** (확정 전 예상 금액)')] });
  const line = r.reply.split('\n').find((l) => /희망 구성/.test(l));
  assert.equal(line, '희망 구성: 6종 — 아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼, 유자차 (베이직세트(7종) 기준 임시 견적 · 담당자 확인 후 확정)');
  assert.equal(r.meta.drinkWishFixGuard, true);
  assert.equal(r.calls.sms.length, 1);
  for (const d of SIX) { assert.ok(r.calls.sms[0].includes(d), d); assert.ok(String(r.calls.sheet[0].note).includes(d), 'sheet ' + d); }
  assert.match(r.calls.sms[0], /⚠ 음료 구성 확인 필요 — 손님 희망 6종: 아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼, 유자차 · 견적은 기존 세트 기준 임시 계산/);
  const lead = r.meta.tools.find((t) => t.name === 'submit_lead');
  for (const d of SIX) assert.ok(lead.input.drinkChoice.includes(d), 'board ' + d);
});

test('#87: 구성만 바꾸고 이번 턴에 견적이 없으면, 앞선 견적을 이 구성의 임시 견적처럼 쓰지 않음', async () => {
  const msgs = [U('커피 200잔 12월 24일 서울대 14시, 전기 가능. ' + FIVE + ' 010-5555-0199'), A('**합계 1,160,000원**\n\n✅ 상담 접수 완료 — 담당자에게 전달됐어요'), U('음료에 유자차도 추가해서 6종으로 바꿔주세요.')];
  const r = await run({ messages: msgs, script: [text('6종 구성은 담당자가 확인해서 금액과 함께 안내드려요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /손님 희망 6종: 아메리카노, 카페라떼, 딸기라떼, 애플시나몬티, 초코라떼, 유자차 · 이 구성으로는 아직 견적 전\(앞서 안내한 견적은 이전 구성 기준\)/);
});

// 테스터 G10-112B·112D: 손님이 가짓수 없이 목록을 줄이거나 다시 정하면 가짓수도 목록을 따라감(가짓수 확인 필요로 보이지 않게)
test('G10-112B·D: 삭제·전체 재지정 뒤 가짓수는 목록 수, 첫 말의 가짓수 불일치는 그대로 표시', () => {
  const del = drinkRequest([FIVE, '초코라떼는 빼 주세요.']);
  assert.equal(del.count, 4); assert.equal(del.mismatch, false);
  const re = drinkRequest([FIVE, '음료는 다시 정할게요. 아메리카노, 카페라떼, 핫초코 세 가지로 해 주세요.']);
  assert.equal(re.count, 3); assert.deepEqual(re.names, ['아메리카노', '카페라떼', '핫초코']); assert.equal(re.mismatch, false);
  const add = drinkRequest([FIVE, '유자차도 추가해 주세요']);
  assert.equal(add.count, 6); assert.equal(add.mismatch, false);
  const e = drinkRequest(['음료는 6종으로 할게요: 아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼']);
  assert.equal(e.count, 6); assert.equal(e.names.length, 5); assert.equal(e.mismatch, true);
});

test('G10-112E: 이번 말에서 가짓수와 음료 수가 다르면 손님에게 확인 질문을 붙임', async () => {
  const r = await run({ messages: [U('커피 200잔 강남구 12월 12일 14시, 전기 돼요. 음료는 6종으로 할게요: 아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼.')], script: [text('6종은 담당자가 확인해서 안내드릴게요.')] });
  assert.match(r.reply, /음료를 6종으로 말씀하셨는데 적어 주신 음료는 5가지\(아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼\)예요\. 나머지 음료도 알려 주시겠어요, 아니면 이 5가지로 할까요\?/);
  // 다음 턴(다른 말)에는 다시 묻지 않음
  const r2 = await run({ messages: [U('음료는 6종으로 할게요: 아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼'), A('확인했어요.'), U('날짜는 12월 12일이에요')], script: [text('확인했어요.')] });
  assert.doesNotMatch(r2.reply, /적어 주신 음료는/);
});

test('G10-112RB: 베이직으로 5종만 — 모델이 음료 요청을 offMenu에 넣어도 빼고 베이직 기준으로 계산', async () => {
  const r = await run({ messages: [U('베이직으로 5종만 할게요. 아메리카노, 카페라떼, 유자차, 핫초코, 레몬에이드. 200잔 강남구 12월 12일 14시, 전기 돼요, 연락처 010-5555-0199')],
    script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '서울 강남구', eventDate: '2026-12-12', startTime: '14:00', powerAvailable: true, offMenu: '베이직 기준 5종 요청(아메리카노·카페라떼·유자차·핫초코·레몬에이드)' }), text('**합계 800,000원** (확정 전 예상 금액)')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.input.offMenu, undefined);
  assert.equal(r.meta.drinkOffMenuGuard, true);
  assert.equal(calc.status, 'ok');
});

test('G10-112B: 5종에서 하나 빼 4종이 되면 간편(4종) 기준으로 계산(금액을 막지 않음)', async () => {
  const msgs = [U('커피 200잔 12월 24일 서울대 14시, 전기 가능. ' + FIVE), A('간편 기준으로 볼게요.'), U('초코라떼는 빼 주세요.')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '서울 관악구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }), text('다시 계산했어요.')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(calc.status, 'ok');
  assert.equal(calc.input.items[0].name, '간편세트(커피음료 4종)');
});

test('요일 바로잡기: 12월 20일(토) → (일), 맞는 요일은 그대로, 지난 날짜는 다음 해 기준', () => {
  const { fixWeekdays } = handler;
  const now = Date.UTC(2026, 11, 1, 3);   // 2026-12-01 한국 시각 낮
  assert.equal(fixWeekdays('12월 20일(토) 행사', now), '12월 20일(일) 행사');
  assert.equal(fixWeekdays('12월 24일(목)', now), '12월 24일(목)');
  assert.equal(fixWeekdays('1월 5일(월요일)', now), '1월 5일(화요일)');   // 2027-01-05는 화요일
});

test('G12-112E: 모델 답에 "가짓수"라는 말만 있고 묻지 않았으면 확인 질문을 붙임', async () => {
  const r = await run({ messages: [U('커피 200잔 강남구 12월 12일 14시, 전기 돼요. 음료는 6종으로 할게요: 아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼.')], script: [text('음료 6종은 메뉴판에 없는 가짓수라 금액을 여기서 확정해 드리기 어려워요.')] });
  assert.match(r.reply, /적어 주신 음료는 5가지/);
  const asked = await run({ messages: [U('음료는 6종으로 할게요: 아메리카노, 카페라떼, 유자차, 핫초코, 초코라떼.')], script: [text('6종 중 나머지 한 가지는 어떤 음료로 할까요? 가짓수를 확인해 주세요?')] });
  assert.doesNotMatch(asked.reply, /적어 주신 음료는/);
});
