// test/set-pick-number.test.js — 세트 목록 뒤 숫자만 한 답("4", "2번"): 모델이 고른 세트가 숫자 후보와 같으면 손님 선택으로 인정(12-15 실무 대화 재현, #315·#316)
// 바깥 서비스는 전부 가짜. 실제 문자·시트·보드 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
delete process.env.LEAD_SMS_ENABLED;
const handler = require('../api/chat.js');
const { setPickCandidates } = require('../src/chat/request-parsers.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'p' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script }) {
  const calls = { chatlog: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.includes('/rpc/chat_log_add')) { calls.chatlog.push(body.p_rows); return json(200, {}); }
    if (u === 'https://sheet.test/hook' || u === 'https://slack.test/quote') return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: { messages, sessionId: 'test-set-pick-0001', page: 'test' }, headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const logged = calls.chatlog.flat().find((r) => r.role === 'assistant');
  return { reply: (res.body && res.body.reply) || '', calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const LIST = '커피 3종은 메뉴판에 없는 구성이라 아래 중 하나를 골라 주세요.\n- 간편세트(4종) 3,300원/잔: 아메리카노·애플캐모마일·유자차·핫초코\n- 실속세트(2종) 3,000원/잔: 아메리카노·유자차';
const CALC = { items: [{ name: '간편세트(커피음료 4종)', servings: 200 }], region: '서울', eventDate: '2027-01-22', startTime: '15:20', endTime: '16:00', powerAvailable: false };
const convo = (pick) => [U('2027년 1월 22일 15시 20분부터 16시까지 행사예요. 커피3종 200, 전기불가, 서울입니다.'), A(LIST), U(pick)];

const names = (msgs) => { const p = setPickCandidates(msgs); return p ? p.sets.map((s) => s.name) : []; };

test('후보: 같은 가짓수 세트와 목록 순서, "N번"은 순서만, 여러 목록 모양', () => {
  assert.deepEqual(names(convo('4')), ['간편']);
  assert.deepEqual(names(convo('4로')), ['간편']);
  assert.deepEqual(names(convo('2')), ['실속']);   // 번호 없는 목록: 가짓수로만
  assert.deepEqual(names(convo('1번')), ['간편']);
  assert.deepEqual(names(convo('2번')), ['실속']);
  assert.deepEqual(names([U('x'), A('1. 실속(2종)\n2. 간편(4종)\n3. 베이직(7종)'), U('2')]), []);   // 2종=실속 vs 2번=간편 → 애매, 후보 없음
  assert.deepEqual(names([U('x'), A('1. 실속(2종)\n2. 간편(4종)\n3. 베이직(7종)'), U('3')]), ['베이직']);   // 번호 3=베이직, 3종 세트 없음
  assert.deepEqual(names([U('x'), A('1. 간편(4종)\n2. 베이직(7종)'), U('2번')]), ['베이직']);
  assert.deepEqual(names([U('커피3종 200'), A('- 실속(2종)\n- 간편(4종)\n- 베이직(7종)\n- 클래식(15종)'), U('3')]), []);   // 번호 없는 목록의 순서로는 안 읽음(3종 손님의 "3")
  assert.deepEqual(names([U('x'), A('- 실속(2종)\n- 간편(4종)\n- 베이직(7종)\n- 클래식(15종)'), U('4')]), ['간편']);   // 4번째(클래식)가 아니라 4종
  for (const list of ['- 간편세트(커피음료 4종) 3,300원\n- 실속세트(커피음료 2종) 3,000원', '- **간편(4종)** 3,300원\n- **실속(2종)** 3,000원', '간편 4종 / 실속 2종 중에서 골라 주세요'])
    assert.deepEqual(names([U('커피3종 200'), A(list), U('4')]), ['간편'], list);
});

test('후보 없음: 목록에 없는 숫자·다른 뜻일 수 있는 말·세트 목록이 없던 답 뒤', () => {
  for (const u of ['7', '4명', '400', '커피 4', '3번']) assert.deepEqual(names(convo(u)), [], u);
  assert.equal(setPickCandidates([U('4')]), null);
  assert.equal(setPickCandidates([U('커피 200잔'), A('행사 날짜를 알려 주세요.'), U('4')]), null);
});

const statusOf = (r) => r.meta.tools.find((t) => t.name === 'calculate_quote').status;
test('12-15 재현: 3종 요청 뒤 세트 목록에 "4" — 모델이 간편세트로 계산하면 손님 선택으로 인정(담당자 확인으로만 넘기지 않음), 손님 말은 그대로', async () => {
  const r = await run({ messages: convo('4'), script: [tool('calculate_quote', CALC), text('간편세트(4종) 기준으로 계산했어요.\n**합계 0원**')] });
  assert.equal(statusOf(r), 'ok');
  assert.equal(r.meta.setPickGuard.set, '간편');
  assert.equal(r.calls.model[0].messages.filter((m) => m.role === 'user' && typeof m.content === 'string').pop().content, '4');
});

test('같은 대화 "넹 얼마에요"(숫자 답 다음 턴)도 간편세트 선택 유지', async () => {
  const msgs = [...convo('4'), A('간편세트(4종) 200인분으로 정리했어요.'), U('넹 얼마에요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', CALC), text('**합계 0원**')] });
  assert.equal(statusOf(r), 'ok');
});

test('모델이 숫자를 다른 뜻으로 보고 다른 세트로 부르면 인정 안 함(기존대로 담당자 확인) — 시각·인원 오인식 방지', async () => {
  const r = await run({ messages: convo('4'), script: [tool('calculate_quote', { ...CALC, items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }] }), text('담당자가 확인해서 안내드릴게요.')] });
  assert.equal(statusOf(r), 'drink_basis_unconfirmed');
});

test('번호 목록 "1. 실속 2. 간편" 뒤 "2"는 애매해 인정 안 함(모델이 간편으로 불러도 담당자 확인) — "2번"이면 인정', async () => {
  const pre = [U('2027년 1월 22일 15시 20분부터 16시까지 행사예요. 커피3종 200, 전기불가, 서울입니다.'), A('번호로 골라 주세요.\n1. 실속(2종)\n2. 간편(4종)')];
  assert.equal(statusOf(await run({ messages: [...pre, U('2')], script: [tool('calculate_quote', CALC), text('...')] })), 'drink_basis_unconfirmed');
  assert.equal(statusOf(await run({ messages: [...pre, U('2번')], script: [tool('calculate_quote', CALC), text('**합계 0원**')] })), 'ok');
});

test('대조: "3"(목록에 없는 숫자)은 기존대로 담당자 확인', async () => {
  const r = await run({ messages: convo('3'), script: [tool('calculate_quote', CALC), text('3종 구성은 담당자가 확인해서 안내드릴게요.')] });
  assert.equal(statusOf(r), 'drink_basis_unconfirmed');
});

test('숫자 답 뒤에 손님이 세트 이름을 다시 말하면 그 말이 우선(기존 규칙)', async () => {
  const msgs = [...convo('4'), A('간편세트로 할까요?'), U('아니요 베이직으로 할게요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', CALC), text('...')] });
  assert.equal(r.meta.setPickGuard, undefined);
});

test('#317 검수: "3종"·"3가지"는 가짓수만 — 번호 목록의 3번(베이직)으로 읽지 않음, 모델이 베이직으로 불러도 담당자 확인', async () => {
  const NL = 'x\n1. 실속(2종)\n2. 간편(4종)\n3. 베이직(7종)';
  for (const u of ['3종', '3가지', '3종으로 할게요']) assert.deepEqual(names([U('커피 200잔'), A(NL), U(u)]), [], u);
  assert.deepEqual(names([U('커피 200잔'), A(NL), U('4종')]), ['간편']);
  assert.deepEqual(names([U('커피 200잔'), A(NL), U('3')]), ['베이직']);   // 숫자만은 번호 목록의 번호도 봄(기존)
  const msgs = [U('2027년 1월 22일 15시 20분부터 16시까지 행사예요. 커피3종 200, 전기불가, 서울입니다.'), A(NL), U('3종')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', { ...CALC, items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }] }), text('...')] });
  assert.equal(r.meta.setPickGuard, undefined);
  assert.equal(statusOf(r), 'drink_basis_unconfirmed');
});

test('#317 검수: 숫자 "4" 뒤 "7종으로 바꿔 주세요" — 최신 가짓수가 우선, 모델이 옛 간편으로 불러도 숫자 선택을 덮어쓰지 않음', async () => {
  const msgs = [...convo('4'), A('간편세트(4종)로 정리했어요.'), U('7종으로 바꿔 주세요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', CALC), text('...')] });
  assert.equal(r.meta.setPickGuard, undefined);
  assert.match(r.meta.tools.find((t) => t.name === 'calculate_quote').input.items[0].name, /^베이직/);   // 모델이 옛 간편으로 불러도 최신 7종(베이직)으로 계산
  const r2 = await run({ messages: [...convo('4'), A('간편세트(4종)로 정리했어요.'), U('2가지로 할게요')], script: [tool('calculate_quote', CALC), text('...')] });
  assert.equal(r2.meta.setPickGuard, undefined);
});

test('#318 검수: 숫자 답 뒤 "100종류 가능?"·"20종류"는 가짓수 변경으로 보지 않음(간편 선택 유지)', async () => {
  for (const u of ['100종류 가능?', '20종류 있어요?']) {
    const r = await run({ messages: [...convo('4'), A('간편세트(4종)로 정리했어요.'), U(u)], script: [tool('calculate_quote', CALC), text('...')] });
    assert.equal(r.meta.setPickGuard && r.meta.setPickGuard.set, '간편', u);
  }
});

test('#318 Codex P2: 숫자 "4"(간편) 뒤 다른 메뉴 가짓수·상품 문의는 커피 세트 변경이 아님 — 간편 선택 유지', async () => {
  for (const u of ['간식도 2가지 추가하고 싶어요', '간식 3종도 같이 할 수 있어요?', '식사 메뉴는 2가지로 할게요', '음료 7종 세트는 뭐가 들어가요?', '3가지 구성도 가능해요?']) {
    const r = await run({ messages: [...convo('4'), A('간편세트(4종)로 정리했어요.'), U(u)], script: [tool('calculate_quote', CALC), text('...')] });
    assert.equal(r.meta.setPickGuard && r.meta.setPickGuard.set, '간편', u);
    assert.equal(statusOf(r), 'ok', u);
  }
});

test('#318 Codex P2 대조: 커피 세트를 바꾸는 말은 여전히 최신 선택 우선', async () => {
  for (const u of ['7종으로 바꿔 주세요', '커피는 7종으로 할게요', '베이직으로 바꿀게요']) {
    const r = await run({ messages: [...convo('4'), A('간편세트(4종)로 정리했어요.'), U(u)], script: [tool('calculate_quote', CALC), text('...')] });
    assert.equal(r.meta.setPickGuard, undefined, u);
  }
});

test('#318 복합 요청: "4"(간편) 뒤 "커피는 7종으로 바꾸고 간식도 추가해 주세요" — 모델이 옛 간편으로 불러도 베이직 7종으로 계산', async () => {
  const msgs = [...convo('4'), A('간편세트(4종)로 정리했어요.'), U('커피는 7종으로 바꾸고 간식도 추가해 주세요')];
  for (const name of ['간편세트(커피음료 4종)', '베이직세트(커피음료 7종)']) {
    const r = await run({ messages: msgs, script: [tool('calculate_quote', { ...CALC, items: [{ name, servings: 200 }] }), text('...')] });
    const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
    assert.equal(r.meta.setPickGuard, undefined, name);
    assert.match(calc.input.items[0].name, /^베이직/, name);
  }
});
