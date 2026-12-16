// 12-15 실무 요청: ① 담당자 확인으로 넘기는 답에서 바로 정해진 마지막 멘트로 연락처를 받음(성함 없어도 접수)
// ② 연락처 1차 검사 — 자릿수가 안 맞거나(010-242-2421, 1234-1234) 같은 숫자 반복·연속 숫자(010-2222-2222)는 접수하지 않고 다시 받음. 8자리는 대표번호 형식(15xx·16xx·18xx)만
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
});
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const { phoneProblem } = require('../src/quote/quote-calc.js');
const { ownContacts, badPhonesIn, vetContact } = require('../src/inquiry/contact.js');
const { readQuick } = require('../src/quote/quick-verify.js');
const { CONTACT_CLOSING, PHONE_RECHECK } = require('../src/chat/reply-guards.js');

const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const count = (s, sub) => s.split(sub).length - 1;

async function run(messages, script, state, sessionId = 'test-contact-1215') {
  const calls = { slack: [], sheet: [], board: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  const now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 15, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url === 'https://slack.test/lead') { calls.slack.push(body.text); return json({}); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0);
  return { ...res.body, calls };
}

test('연락처 1차 검사 규칙: 자릿수·반복·연속, 8자리는 대표번호 형식만', () => {
  const bad = { '010-242-2421': 'length', '1234-1234': 'length', '010-2222-2222': 'pattern', '010-1234-5678': 'pattern', '010-9876-5432': 'pattern',
    '010-1234-1234': 'pattern', '01000000000': 'pattern', '010 1111 1111': 'pattern', '010-12345-678': 'pattern', '0101234567': 'length' };
  for (const [v, why] of Object.entries(bad)) assert.equal(phoneProblem(v), why, v);
  for (const v of ['010-5555-0199', '010-0000-0901', '010-2263-1234', '+82 10-5555-0199', '02-123-4567', '031-987-6543', '011-123-4567', '070-1234-5679', '1588-8888', '1877-6901', '1644-1234'])
    assert.equal(phoneProblem(v), null, v);
});

test('대화에 적은 번호: 검사에 걸린 번호는 연락처로 보지 않고, 다시 받을 번호로 잡음(날짜·금액·시각은 아님)', () => {
  assert.deepEqual(ownContacts([user('연락처 010-2222-2222요')]).phones, []);
  assert.deepEqual(ownContacts([user('010-5555-0199로 주세요')]).phones, ['010-5555-0199']);
  assert.deepEqual(badPhonesIn('010-242-2421'), ['010-242-2421']);
  assert.deepEqual(badPhonesIn('연락처는 1234-1234'), ['1234-1234']);
  for (const t of ['2027년 1월 22일 15:20~16:00', '3,500원 × 200잔', '010-5555-0199', '1877-6901로 전화했는데요', '2027-01-22']) assert.deepEqual(badPhonesIn(t), [], t);
  assert.equal(vetContact({ phone: '010-2222-2222' }, [user('010-2222-2222')]).reason, 'pattern');
});

test('간편 견적: 반복·연속 번호는 연락처 형식 오류(접수 안 함)', () => {
  const data = { menus: [], cats: [] };
  assert.deepEqual(readQuick({ contact: { name: '시험', phone: '010-2222-2222' } }, data).contactProblems, ['연락처 형식']);
  assert.deepEqual(readQuick({ contact: { name: '시험', phone: '010-5555-0199' } }, data).contactProblems, []);
});

const ASK = user('방송통신대학교 행사예요. 2027년 1월 22일 15시 20분부터 커피 3종 200잔, 전기는 안 돼요.');
const HANDOFF = '3종 구성은 메뉴판에 없어서 금액은 담당자가 확인해서 금액과 함께 안내드릴게요.\n\n정리하면 이래요.\n- 메뉴: 간편세트(4종) 200잔(희망 음료 3종은 담당자 확인)\n- 전기: 불가';

test('담당자 확인으로 넘기는 답: 견적 전이어도 그 자리에서 마지막 멘트로 연락처를 받고, 모델의 다른 연락처 요청은 하나로', async () => {
  const r = await run([ASK], [text(HANDOFF + '\n\n성함과 연락처를 남겨 주시면 연락드릴게요.')]);
  assert.ok(r.reply.trim().endsWith(CONTACT_CLOSING), r.reply);
  assert.equal(count(r.reply, '연락처'), 1, r.reply);
  assert.equal(r.calls.slack.length, 0);
  // 다음 답에서 또 담당자 확인으로 넘겨도 마지막 멘트는 한 대화에 한 번
  const r2 = await run([ASK, bot(r.reply), user('네 얼마예요')], [text('3종 금액은 담당자가 확인해서 금액과 함께 안내드릴게요.')], r.state);
  assert.ok(!r2.reply.includes(CONTACT_CLOSING), r2.reply);
});

test('담당자 확인이 아닌 가벼운 답에는 마지막 멘트를 붙이지 않음', async () => {
  const r = await run([user('노란색 차도 있어요?')], [text('차량 색은 행사마다 달라서 배정 때 안내드려요.')]);
  assert.ok(!r.reply.includes(CONTACT_CLOSING), r.reply);
});

test('반복 번호를 남기면: 모델이 접수하려 해도 접수 안 됨(문자 0건), 다시 받는 문장', async () => {
  const history = [ASK, bot(HANDOFF + '\n\n' + CONTACT_CLOSING), user('010-2222-2222')];
  const r = await run(history, [tool('submit_lead', { contactName: '미기재', phone: '010-2222-2222', menu: '간편세트 200잔' }), text('확인해 볼게요.')]);
  assert.equal(r.calls.slack.length, 0);
  assert.equal(r.calls.sheet.length, 0);
  assert.ok(r.reply.includes(PHONE_RECHECK), r.reply);
  assert.ok(!/접수 완료/.test(r.reply), r.reply);
});

test('자릿수가 모자란 번호(010-242-2421): 서버가 대신 접수하지 않고 다시 받음', async () => {
  const history = [ASK, bot(HANDOFF + '\n\n' + CONTACT_CLOSING), user('010-242-2421')];
  const r = await run(history, [text('감사합니다.')]);
  assert.equal(r.calls.slack.length, 0);
  assert.ok(r.reply.includes(PHONE_RECHECK), r.reply);
});

test('정상 번호는 성함 없이도 접수', async () => {
  const history = [ASK, bot(HANDOFF + '\n\n' + CONTACT_CLOSING), user('010-5555-0199')];
  const r = await run(history, [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '간편세트(커피음료 4종) 200잔' }), text('접수했어요.')]);
  assert.equal(r.calls.slack.length, 1);
  assert.ok(!r.reply.includes(PHONE_RECHECK), r.reply);
});

// PR #310 독립 검수 지적 1~3
test('검수: 숫자 범위·주문번호·시각 뒤 숫자는 번호로 보지 않음', () => {
  for (const t of ['5000-6000 원', '인원 2000-3000명', '예산 3000-5000만원', '주문번호 2022-2222', '100-1000-1000', '12:00~14:00 1234-5678'])
    assert.deepEqual(badPhonesIn(t), [], t);
  assert.deepEqual(badPhonesIn('연락처는 1234-1234요'), ['1234-1234']);
});

test('검수: 걸린 번호 + 담당자 확인 답이면 연락처 요청은 다시 받기 한 문장만', async () => {
  const r = await run([user('커피 3종 200잔 010-2222-2222')], [text('3종 구성은 담당자가 확인해서 금액과 함께 안내드릴게요.')]);
  assert.ok(r.reply.includes(PHONE_RECHECK), r.reply);
  assert.ok(!r.reply.includes(CONTACT_CLOSING), r.reply);
  assert.equal(r.calls.slack.length, 0);
});

test('검수: "담당자가 다시 확인"이라는 답이어도 번호 다시 받기는 붙음', async () => {
  const r = await run([user('커피 200잔 010-2222-2222')], [text('네, 담당자가 다시 확인해서 안내드릴게요.')]);
  assert.ok(r.reply.includes(PHONE_RECHECK), r.reply);
});

test('검수: 범위 숫자만 말한 손님에게 번호 다시 받기를 붙이지 않음', async () => {
  const r = await run([user('인원 2000-3000명 규모 커피 문의요')], [text('규모가 커서 담당자가 확인해서 견적과 함께 안내드릴게요.')]);
  assert.ok(!r.reply.includes(PHONE_RECHECK), r.reply);
  assert.ok(r.reply.includes(CONTACT_CLOSING), r.reply);
});


// #310 후속: 실제 금액 인계만 표시. 사진·조건 문의·이미 계산된 금액은 제외.
test('마지막 멘트 판정: 실제 금액 인계와 단순 정보 질문을 분리', () => {
  const { shouldCloseForQuote } = require('../src/chat/card-and-followups.js');
  const reply = '담당자가 확인해서 견적과 함께 안내드릴게요.';
  const yes = (lastUserText, more = {}) => shouldCloseForQuote({ lastUserText, reply, ...more });
  for (const t of ['랩핑 비용 얼마예요?', '추가 비용 알려주세요', '견적 부탁드려요', '행사 커피 200잔 준비하려고요', '사진도 보여주시고 비용은 얼마예요?'])
    assert.equal(yes(t), true, t);
  for (const t of ['실내 부스 사진 있어요?', '영상 촬영 사례 보여 주세요', '스탠바이미 사진 있나요?', '커피 메뉴 구성 어떻게 되나요?', '가격표 사진 보여 주세요', '행사 커피 200잔 진행 사례 사진 있어요?'])
    assert.equal(yes(t), false, t);
  assert.equal(yes('네, 그렇게 부탁드려요', { tools: [{ name: 'calculate_quote', status: 'drink_basis_unconfirmed' }] }), true);
  assert.equal(yes('네', { calcs: [{ status: 'portion_unconfirmed' }] }), true);
  assert.equal(yes('얼마예요?', { reply: '담당자가 확인해서 구성 안내드릴게요.' }), false);
  assert.equal(yes('얼마예요?', { reply: '견적은 아래와 같아요. 담당자가 확인해 드릴게요.' }), false);
});

test('마지막 멘트 판정: 필수 조건 대기·금액 계산 완료·최소 미달은 인계하지 않음', () => {
  const { shouldCloseForQuote } = require('../src/chat/card-and-followups.js');
  const reply = '담당자가 확인해서 금액을 안내드릴게요.';
  const check = (more) => shouldCloseForQuote({ lastUserText: '커피 견적 부탁해요', reply, ...more });
  assert.equal(check({ waiting: true }), false);
  assert.equal(check({ calcs: [{ status: 'ok', _wait: true }] }), false);
  assert.equal(check({ calcs: [{ status: 'ok' }] }), false);
  for (const status of ['unknown_menu', 'below_minimum', 'below_min_servings', 'need_conditions'])
    assert.equal(check({ tools: [{ name: 'calculate_quote', status }] }), false, status);
  assert.equal(check({ tools: [{ name: 'calculate_quote', status: 'extra_menu', waitConditions: ['행사 날짜'] }] }), false);
  for (const ask of ['행사 날짜와 장소를 알려 주세요.', '메뉴와 수량을 먼저 정해 주세요.', '전기 연결이 가능한가요?'])
    assert.equal(check({ reply: reply + '\n' + ask }), false, ask);
  assert.equal(check({ reply: reply + '\n**합계**: 1,200,000원' }), false);
});

test('실제 상담 흐름: 사진 요청에 담당자 확인과 견적이라는 말이 있어도 마지막 멘트는 붙이지 않음', async () => {
  const r = await run([user('실내 부스 진행 사진 있어요?')], [text('실내 부스 사진은 블로그에서 보실 수 있어요. 담당자가 확인해서 견적과 함께 안내드릴게요.')], { type: 'catering' });
  assert.ok(!r.reply.includes(CONTACT_CLOSING), r.reply);
  assert.equal(r.calls.slack.length, 0);
});


test('마지막 멘트 판정: 숫자 목록의 번호 뒤에서 문장이 갈려도 인계로 오인하지 않음', () => {
  const { shouldCloseForQuote } = require('../src/chat/card-and-followups.js');
  const handoff = '담당자가 확인해서 금액을 안내드릴게요.';
  const check = (reply) => shouldCloseForQuote({ lastUserText: '금액 얼마예요?', reply });
  for (const marker of ['1.', '12.', '2)', '-', '·', '•', '*']) {
    assert.equal(check('안내 사항입니다.\n' + marker + ' ' + handoff), false, marker);
  }
  assert.equal(check('안내 사항입니다.\n1. 메뉴 안내\n\n' + handoff), true);
  assert.equal(check(handoff + '\n2. 행사 날짜를 알려 주세요.'), false);
});


test('마지막 멘트 판정: 질문 머리말과 바로 뒤 조건 목록을 함께 판단(#320)', () => {
  const { shouldCloseForQuote } = require('../src/chat/card-and-followups.js');
  const handoff = '담당자가 확인해서 금액을 안내드릴게요.';
  const check = (reply) => shouldCloseForQuote({ lastUserText: '커피 견적 부탁해요', reply });
  for (const block of [
    '아래 내용을 알려 주세요.\n1. 세트 종류\n2. 배식 시간',
    '다음 정보를 말씀해 주세요.\n\n- 행사 날짜\n- 전기',
    '아래 항목을 선택해 주세요.\n1) 세트 종류',
  ]) {
    assert.equal(check(handoff + '\n\n' + block), false, block);
    assert.equal(check(block + '\n\n' + handoff), false, block);
  }
  assert.equal(check('행사 조건을 정리했어요.\n1. 배식 시간: 14시\n2. 전기 가능\n\n' + handoff), true);
  assert.equal(check('아래 내용을 알려 주세요.\n참고 자료입니다.\n1. 배식 시간: 14시\n\n' + handoff), true);
  assert.equal(check('아래 내용을 알려 주세요.\n1. 성함\n2. 연락처\n\n' + handoff), true);
});


test('#321 후속: 선택·확인 머리말과 굵은 조건 목록에서도 마지막 멘트 제외', () => {
  const { shouldCloseForQuote } = require('../src/chat/card-and-followups.js');
  const handoff = '담당자가 확인해서 금액을 안내드릴게요.';
  const check = (reply) => shouldCloseForQuote({ lastUserText: '커피 견적 부탁해요', reply });
  for (const block of [
    '아래 중 골라 주세요.\n1. 세트 종류',
    '확인 부탁드립니다.\n1. 배식 시간',
    '아래 내용을 알려 주세요.\n**1. 세트 종류**\n**2. 배식 시간**',
    '확인 부탁드립니다.\n__1. 행사 날짜__',
  ]) {
    assert.equal(check(handoff + '\n\n' + block), false, block);
    assert.equal(check(block + '\n\n' + handoff), false, block);
  }
  assert.equal(check('행사 조건을 정리했어요.\n**1. 배식 시간: 14시**\n\n' + handoff), true);
  assert.equal(check('확인 부탁드립니다.\n참고 자료입니다.\n1. 배식 시간: 14시\n\n' + handoff), true);
  assert.equal(check('확인 부탁드립니다.\n1. 성함\n2. 연락처\n\n' + handoff), true);
  assert.equal(check('아래 중 골라 주세요.\n1. 로고 디자인\n\n' + handoff), true);
});
