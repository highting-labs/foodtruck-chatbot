// test/set-pick-number.test.js — 세트 목록 뒤 숫자만 한 답("4", "2번")을 고른 세트로 읽음(12-15 실무 대화 재현)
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
const { expandSetPick } = require('../src/chat/request-parsers.js');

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

test('숫자만 한 답: 세트 가짓수와 같은 숫자, "N번"은 목록 순서로 읽음', () => {
  const pick = (u) => expandSetPick(convo(u))[2].content;
  assert.match(pick('4'), /간편세트\(4종\)로 할게요/);
  assert.match(pick('4로'), /간편세트\(4종\)/);
  assert.match(pick('2'), /실속세트\(2종\)/);
  assert.match(pick('1번'), /간편세트\(4종\)/);   // 목록 첫째 줄
  assert.match(pick('2번'), /실속세트\(2종\)/);
});

test('숫자만 한 답: 모델이 쓰는 여러 목록 모양(커피음료 N종·세트 생략·굵은 글씨)도 읽음 — 시험장 #315 실패 회차', () => {
  for (const list of ['- 간편세트(커피음료 4종) 3,300원\n- 실속세트(커피음료 2종) 3,000원', '- **간편(4종)** 3,300원\n- **실속(2종)** 3,000원', '간편 4종 / 실속 2종 중에서 골라 주세요']) {
    const at = (u) => expandSetPick([U('커피3종 200'), A(list), U(u)])[2].content;
    assert.match(at('4'), /간편세트\(4종\)로 할게요/, list);
    assert.match(at('2번'), /실속세트\(2종\)/, list);
    assert.equal(at('3'), '3');
  }
});

test('숫자만 한 답: 세트 목록과 시각·시간·인원 질문이 같은 답에 있으면 바꾸지 않음(모델이 되물음), 숫자와 무관한 질문은 그대로 읽음', () => {
  const L = '- 간편세트(4종) 3,300원\n- 베이직세트(7종) 3,500원\n';
  const at = (bot, u) => expandSetPick([U('커피3종 200'), A(bot), U(u)])[2].content;
  for (const q of ['배식은 몇 시에 시작하세요?', '몇 시간 운영하실까요?', '인원은 몇 명인가요?', '행사 날짜를 알려 주세요.', '수량은 정해 주셨나요?']) assert.equal(at(L + q, '4'), '4', q);
  assert.match(at(L + '행사 장소 주소도 알려 주세요.', '4'), /간편세트\(4종\)/);
  assert.match(at('날짜는 1월 22일, 시간은 15:20~16:00으로 잡을게요.\n' + L + '세트를 골라 주세요.', '4'), /간편세트\(4종\)/);   // 시간이 '안내'일 뿐 질문이 아니면 그대로
});

test('숫자만 한 답: 목록에 없는 숫자·다른 뜻일 수 있는 말·세트 목록이 없던 답 뒤는 그대로', () => {
  for (const u of ['3', '7', '4명', '400', '커피 4', '3번']) assert.equal(expandSetPick(convo(u))[2].content, u);
  assert.equal(expandSetPick([U('4')])[0].content, '4');
  assert.equal(expandSetPick([U('커피 200잔'), A('행사 날짜를 알려 주세요.'), U('4')])[2].content, '4');
});

test('12-15 재현: 3종 요청 뒤 세트 목록에 "4"로 답하면 간편세트 기준 계산(담당자 확인으로만 넘기지 않음)', async () => {
  const r = await run({ messages: convo('4'), script: [tool('calculate_quote', CALC), text('간편세트(4종) 기준으로 계산했어요.\n**합계 0원**')] });
  const calc = r.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.notEqual(calc.status, 'drink_basis_unconfirmed');
  assert.equal(calc.status, 'ok');
  const sent = r.calls.model[0].messages.filter((m) => m.role === 'user' && typeof m.content === 'string').pop().content;
  assert.match(sent, /^4 \(간편세트\(4종\)로 할게요\)$/);   // 모델도 고른 세트를 봄
});

test('대조: 같은 대화에서 세트를 고르지 않은 "3"은 기존대로 담당자 확인', async () => {
  const r = await run({ messages: convo('3'), script: [tool('calculate_quote', CALC), text('3종 구성은 담당자가 확인해서 안내드릴게요.')] });
  assert.equal(r.meta.tools.find((t) => t.name === 'calculate_quote').status, 'drink_basis_unconfirmed');
});
