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
  const calls = { sms: [], sheet: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { if (fail) return json(400, { errorMessage: 'NotEnoughBalance' }); calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'keepmenu-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const SET4 = '간편세트(커피음료 4종)', CHURROS = '츄러스(30cm)';
const { sealChatState } = require('../src/chat/state-trust.js');
const PREV0 = { quote: 'wait', cond: { items: [{ name: SET4, unitPrice: 3300, servings: 300, amount: 990000 }, { name: CHURROS, unitPrice: 3000, servings: 300, amount: 900000 }], costs: { 출장비: 100000 }, sub: 1990000, rg: '서울·경기남부', trucks: 1 } };
const PREV = sealChatState(PREV0, 'keepmenu-test-0001');
const COND = { region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true };
const calc = (items) => tool('calculate_quote', Object.assign({ items }, COND));
const both = [{ name: SET4, servings: 300 }, { name: CHURROS, servings: 300 }];
const guardSeen = (r) => r.calls.model.some((b) => JSON.stringify(b.messages).includes('이번 계산에서 빠졌어요'));

test('v11 V2 실제 모델: 손님이 빼지 않은 메뉴를 모델이 빠뜨리면 다시 부르게 함', async () => {
  const msgs = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U('박스 포장은 4개짜리로요.')];
  const r = await run({ messages: msgs, state: PREV, script: [calc([{ name: SET4, servings: 300 }]), calc(both), text('두 메뉴 그대로 계산했어요.')] });
  assert.ok(guardSeen(r), JSON.stringify(r.calls.model[1].messages.slice(-1)).slice(0, 600));
  assert.equal(r.calls.model.length, 3);
});

for (const [name, said] of [['빼 달라고 함', '츄러스는 빼 주세요.'], ['하나만', '간편세트만으로 할게요.']]) {
  test(`v11 메뉴 빠짐 막음: 손님이 ${name}이면 그대로 계산`, async () => {
    const msgs = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U(said)];
    const r = await run({ messages: msgs, state: PREV, script: [calc([{ name: SET4, servings: 300 }]), text('간편세트만 계산했어요.')] });
    assert.ok(!guardSeen(r));
  });
}

test('v11 메뉴 빠짐 막음: 다른 메뉴로 바꾼 경우와 두 번째 시도는 그대로 계산(반복 없음)', async () => {
  const msgs = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U('츄러스 대신 떡볶이로요.')];
  const r = await run({ messages: msgs, state: PREV, script: [calc([{ name: SET4, servings: 300 }, { name: '떡볶이', servings: 300 }]), text('바꿨어요.')] });
  assert.ok(!guardSeen(r));
  const msgs2 = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U('박스 포장은 4개짜리로요.')];
  const r2 = await run({ messages: msgs2, state: PREV, script: [calc([{ name: SET4, servings: 300 }]), calc([{ name: SET4, servings: 300 }]), text('계산했어요.')] });
  assert.equal(r2.calls.model.length, 3);
});

test('v11 최종 회귀 D: 렌탈 상담에서 최근 답에 이미 물은 목적·장소·제품 질문은 다시 붙이지 않음(새 질문은 남김)', () => {
  const { dropRepeatedAsk } = require('../src/chat/reply-finish.js');
  const prev = [A('행사 목적(브랜드명과 행사 내용), 장소, 홍보하실 제품을 알려 주시겠어요?'), U('7월에 빌리면 얼마예요?'), A('7월은 1,000,000원부터예요.')];
  assert.equal(dropRepeatedAsk('10월은 600,000원부터예요.\n\n행사 장소와 홍보하실 제품을 알려 주세요.', prev), '10월은 600,000원부터예요.');
  assert.equal(dropRepeatedAsk('랩핑은 3,500,000원이에요. 랩핑 기간은 며칠 생각하세요?', prev), '랩핑은 3,500,000원이에요. 랩핑 기간은 며칠 생각하세요?');
  assert.equal(dropRepeatedAsk('행사 장소와 홍보하실 제품을 알려 주세요.', [A('안녕하세요.')]), '행사 장소와 홍보하실 제품을 알려 주세요.');
});

test('v11 최종 회귀 V2: "금액은 날짜와 시각을 알려 주셔야 확정" 문장도 뺌', () => {
  const { dropDateGatedQuote } = require('../src/chat/reply-finish.js');
  assert.equal(dropDateGatedQuote('3ea로 계산했어요. 금액은 행사 날짜와 배식 시작 시각을 알려 주셔야 확정해 드릴 수 있어요.'), '3ea로 계산했어요.');
});

test('v11 최종 회귀 C: 비교 요청은 구성마다 계산하라는 지침', () => {
  const src = require('fs').readFileSync(require.resolve('../src/knowledge/knowledge.js'), 'utf8');
  assert.match(src, /비교할 구성마다 calculate_quote를 각각 부르고/);
});

for (const said of ['츄러스 안 넣을게요', '츄러스는 빠져도 돼요', '츄러스 하지 않을게요', '간편세트 300잔 견적 다시 부탁드려요', '츄러스 빼면 얼마예요?']) {
  test(`v11 독립 검수: 메뉴를 뺐을 수 있는 말("${said}")이면 막지 않음`, async () => {
    const msgs = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U(said)];
    const r = await run({ messages: msgs, state: PREV, script: [calc([{ name: SET4, servings: 300 }]), text('계산했어요.')] });
    assert.ok(!guardSeen(r));
  });
}

test('v11 독립 검수: 연락처만 남긴 접수 턴에서 빠지면 막음', async () => {
  const msgs = [U('간편세트 300잔, 츄러스 300인분, 12월 24일 강남구 14시, 전기 돼요'), A('계산했어요.'), U('견적서 받을 곳: 010-0000-0399')];
  const r = await run({ messages: msgs, state: PREV, script: [calc([{ name: SET4, servings: 300 }]), calc(both), text('계산했어요.')] });
  assert.ok(guardSeen(r));
});

const BASIC7 = '베이직세트(커피음료 7종)';
const CMP_MSGS = [U('간편세트 300잔 12월 24일 강남구 14시 시작 전기 돼요. 010-5555-0188'), A('간편세트로 계산했어요.'), U('두 세트 비교해주세요.')];
const TABLE = '| 구분 | 간편세트 | 베이직세트 |\n|---|---|---|\n| 1잔 가격 | 3,300원 | 3,500원 |\n| 음식값 | 990,000원 | 1,050,000원 |\n\n베이직이 60,000원 높아요.';

test('v11 최종 회귀 C: 두 구성을 계산한 비교 답의 표는 그대로 둠', async () => {
  const r = await run({ messages: CMP_MSGS, script: [calc([{ name: SET4, servings: 300 }]), calc([{ name: BASIC7, servings: 300 }]), text(TABLE)] });
  assert.match(r.reply, /\|---\|/, r.reply);
  assert.match(r.reply, /990,000원/); assert.match(r.reply, /1,050,000원/);
});

test('v11 최종 회귀 C: 표 없이 비교하면 두 구성 명세를 모두 보임', async () => {
  const r = await run({ messages: CMP_MSGS, script: [calc([{ name: SET4, servings: 300 }]), calc([{ name: BASIC7, servings: 300 }]), text('베이직이 간편보다 60,000원 높아요.')] });
  assert.match(r.reply, /간편세트[^\n]*990,000원/, r.reply);
  assert.match(r.reply, /베이직세트[^\n]*1,050,000원/, r.reply);
  assert.equal((r.reply.match(/합계/g) || []).length, 2, r.reply);
});

test('v11 최종 회귀 D: 번호 목록으로 다시 묻는 같은 질문 묶음도 뺌(금액 문단은 남김)', () => {
  const { dropRepeatedAsk } = require('../src/chat/reply-finish.js');
  const h = [A('진행을 위해 브랜드명, 행사 일자, 장소를 알려 주시겠어요?'), A('7월은 1,000,000원부터예요.\n\n행사 장소와 홍보하실 제품, 필요한 설비를 알려 주세요.')];
  assert.equal(dropRepeatedAsk('용인으로 직접 가지러 오시면 출장비는 없어요.\n\n아래 내용을 알려 주시면 정리해 드릴게요.\n1. 브랜드명과 행사 내용\n2. 홍보하실 제품\n3. 필요한 설비', h), '용인으로 직접 가지러 오시면 출장비는 없어요.');
  assert.equal(dropRepeatedAsk('10월은 600,000원부터예요. 행사 장소와 홍보하실 제품을 알려 주시겠어요?', h), '10월은 600,000원부터예요.');
});

test('v11 독립 검수: 같은 메뉴를 인분만 바꿔 두 번 계산하면 마지막 명세 하나만', async () => {
  const r = await run({ messages: CMP_MSGS.slice(0, 2).concat(U('400잔으로 바꿔 주세요.')), script: [calc([{ name: SET4, servings: 300 }]), calc([{ name: SET4, servings: 400 }]), text('400잔으로 다시 계산했어요.')] });
  assert.equal((r.reply.match(/합계/g) || []).length, 1, r.reply);
  assert.match(r.reply, /1,320,000원/, r.reply);
});

test('v11 독립 검수: 문장으로 이어진 문단의 새 질문은 남김', () => {
  const { dropRepeatedAsk } = require('../src/chat/reply-finish.js');
  const h = [A('행사 목적, 장소, 홍보하실 제품을 알려 주세요.')];
  assert.equal(dropRepeatedAsk('행사 장소와 제품, 목적 알려 주세요. 전기는 되나요?', h), '전기는 되나요?');
});

test('v11 최종 회귀 C: 표 없는 비교에서 모델이 쓴 음료 목록을 다른 구성 카드에 붙이지 않음', async () => {
  const r = await run({ messages: CMP_MSGS, script: [calc([{ name: SET4, servings: 300 }]), calc([{ name: BASIC7, servings: 300 }]), text('두 구성 비교예요.\n└ 아메리카노·애플캐모마일·유자차·핫초코\n간편세트가 60,000원 낮아요.')] });
  assert.doesNotMatch(r.reply, /^└ 아메리카노·애플캐모마일·유자차·핫초코$/m, r.reply);
  assert.match(r.reply, /간편세트[^\n]*990,000원/, r.reply);
  assert.match(r.reply, /베이직세트[^\n]*1,050,000원/, r.reply);
});

test('v11 독립 검수: 비교 카드에서 음료를 바꾼 구성은 기본 구성 대신 희망 구성만', () => {
  const { withQuoteDetails } = require('../src/chat/quote-reply.js');
  const mk = (name, price, sub, extra = {}) => Object.assign({ status: 'ok', subtotal: sub, items: [{ name, unitPrice: price, servings: 300, amount: price * 300, unit: '잔', contents: name.startsWith('간편') ? '아메리카노, 라떼, 아이스티, 에이드' : '7종 기본' }], costs: { 출장비: 100000 }, region: '용인', trucks: 1 }, extra);
  const a = mk('간편세트(커피음료 4종)', 3300, 1090000, { drinkWish: '4종 — 딸기라떼 포함' });
  const b = mk('베이직세트(커피음료 7종)', 3500, 1150000);
  for (const calcs of [[a, b], [b, a]]) {
    const out = withQuoteDetails('두 구성 비교예요.\n└ 아메리카노, 라떼\n희망 구성: 4종 — 딸기라떼 포함', calcs, false, '두 세트 비교해주세요.');
    assert.doesNotMatch(out, /기본 구성: 아메리카노, 라떼, 아이스티, 에이드/, out);
    assert.equal((out.match(/희망 구성: 4종 — 딸기라떼 포함/g) || []).length, 1, out);
    assert.match(out, /기본 구성: 7종 기본/);
    assert.doesNotMatch(out, /^└ 아메리카노, 라떼$/m);
  }
});
