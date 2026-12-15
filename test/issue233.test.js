// test/issue233.test.js — 이슈 #233: 견적이 덜 됐어도 손님이 담당자 확인을 분명히 청하면 연락처 카드(담당자 연락용),
// 실내·지하주차장·높이 2.3m·실내부스·외부 주차 미정 같은 현장 조건 원문을 접수 알림·특이사항에 보존, 연락처가 이미 있으면 중복 접수 없음
// 바깥 서비스는 전부 가짜(fetch를 바꿔 끼움) — 실제 문자·시트·보드 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'true',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;

const handler = require('../api/chat.js');
const { managerCheckAsked } = require('../src/chat/contact-card.js');
const { siteFacts } = require('../src/chat/site-checks.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'm' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';

async function run({ messages, script, state = { type: 'catering' } }) {
  const calls = { sms: [], sheet: [], model: 0 };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model++; if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://slack.test/quote') return json(200, {});
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/chat_log_add')) return json(200, {});
    if (u.startsWith('https://sb.test/rest/v1/rpc/capacity_check')) return json(500, {});
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  state = require('./server-ledger.js').withServerLedger(messages, 'issue233-test-01', state);   // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속)
  try { await handler({ method: 'POST', body: { messages, sessionId: 'issue233-test-01', page: 'test', state }, headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });

// v9 TC-07 63~68쪽 흐름(연락처 전)
const TC07 = [
  U('12월 20일 판교 회사 실내 행사로 커피랑 간식 하려고요'), A('실내 행사도 가능 여부를 담당자가 확인해요. 트럭은 어디에 세우실 수 있나요?'),
  U('트럭은 지하주차장에 세워야 해요'), A('지하주차장이면 진입 높이를 알려 주시겠어요?'),
  U('지하주차장 높이 2.3m예요. 외부 주차는 아직 미정이에요'), A('트럭 높이가 약 3m라 진입이 어려울 수 있어요. 담당자가 현장 조건을 확인해야 해요.'),
  U('가스는 안 되고 전기는 돼요'), A('가스 사용이 어려우면 전기 조리 메뉴로 검토해요.'),
  U('실내부스 15만원이에요?'), A('실내부스 세팅 비용은 행사 1건당 1회 들어가요. 정확한 진행 가능 여부는 담당자 확인이 필요해요.'),
];

test('판정: 담당자 확인을 분명히 청하는 말만 — 절차 질문·거절·연락처 문의·단순 질문은 아님', () => {
  for (const s of ['담당자에게 확인 부탁드릴게요', '담당자 확인 부탁해요', '현장 확인 요청할게요', '담당자님이랑 상담하고 싶어요', '담당자 확인 좀 부탁드려도 될까요?'])
    assert.equal(managerCheckAsked(s), true, s);
  for (const s of ['담당자가 확인해 주나요?', '통화는 필요 없어요', '담당자 연락처 알려 주세요', '주차 돼요?', '실내부스 15만원이에요?', '확인 부탁드려요', '담당자 연락은 언제쯤 오나요?'])
    assert.equal(managerCheckAsked(s), false, s);
});

test('TC-07 원문: 견적 없이 "담당자에게 확인 부탁드릴게요" → 담당자 연락용 카드(연락받을 곳), 대표번호 선제 안내·금액 약속 없음(#246 후속)', async () => {
  const r = await run({ messages: [...TC07, U('담당자에게 확인 부탁드릴게요')],
    script: [text('네, 담당자가 지하주차장 진입과 실내부스 진행 가능 여부를 확인해 드릴게요. 연락처를 남겨 주시면 담당자가 연락드릴게요.')] });
  assert.equal(r.body.card, 'ask');
  assert.equal(r.body.cardKind, 'inquiry');   // 화면: "연락받을 곳" 카드, "대략 금액만 보기" 건너뛰기 없음
  assert.match(r.reply, /담당자가 지하주차장 진입과 실내부스 진행 가능 여부를 확인해 드릴게요\./);
  assert.match(r.reply, /담당자가 현장 조건을 확인해 연락드릴 수 있게 아래에 연락처\(휴대폰·회사번호 또는 이메일\)를 남겨 주세요\./);
  assert.doesNotMatch(r.reply, /대표번호|1877-6901/);   // 손님이 번호를 묻거나 급하지 않으면 대표번호를 먼저 안내하지 않음
  assert.equal((r.reply.match(/연락처/g) || []).length, 1);   // 모델의 연락처 요청과 겹치지 않게 한 번만
  assert.doesNotMatch(r.reply, /항목별 금액|대략 금액|합계/);
  assert.equal(r.calls.sms.length, 0);   // 연락처 전이라 접수 없음
});

test('#246 후속: 담당자 확인과 함께 통화를 원하거나 급하다고 하면 카드에 대표번호를 함께 안내', async () => {
  for (const q of ['담당자에게 확인 부탁드릴게요. 제가 직접 통화하고 싶어요', '담당자에게 확인 부탁드려요. 급해서 빨리 연락 주세요', '담당자 확인 부탁드려요, 회사 전화번호도 알려 주세요']) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('네, 담당자가 확인해 드릴게요.')] });
    assert.equal(r.body.cardKind, 'inquiry', q);
    assert.match(r.reply, /대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주시면 돼요\./, q);   // 서버 공통 문구(phoneLine)
  }
  // 번호를 말하거나 주는 말·거절은 요청이 아님(GPT 검수 #247) — 카드에 대표번호 없음
  for (const q of ['담당자에게 확인 부탁드릴게요. 제 전화번호는 010-5555-0123이에요', '담당자에게 확인 부탁드릴게요. 전화번호는 안 알려 주셔도 돼요']) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('네, 담당자가 확인해 드릴게요.')] });
    assert.doesNotMatch(r.reply, /대표번호|1877-6901/, q);
  }
  // 모델 답에 대표번호가 이미 있으면 카드 안내에 또 붙이지 않음(미리보기: 같은 번호가 두 번 나옴)
  const r = await run({ messages: [...TC07, U('담당자에게 확인 부탁드릴게요. 제가 직접 통화하고 싶어요')], script: [text('대표번호는 1877-6901이에요.')] });
  assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);
  assert.equal(r.body.cardKind, 'inquiry');
});

test('같은 대화의 단순 질문·절차 질문에는 카드를 띄우지 않음(일반 조건 수집 정책 그대로)', async () => {
  for (const q of ['주차는 어떻게 하나요?', '담당자가 확인해 주나요?']) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('담당자가 현장 조건을 확인해요.')] });
    assert.equal(r.body.card, undefined, q);
    assert.equal(r.body.cardKind, undefined, q);
  }
});

test('카드로 연락처를 남기면 접수 알림·특이사항에 현장 조건 원문(지하주차장·높이 2.3m·외부 주차 미정·실내부스)과 가스 조건 보존, 금액 없음', async () => {
  const before = [...TC07, U('담당자에게 확인 부탁드릴게요'), A('담당자가 현장 조건을 확인해 연락드릴 수 있게 아래에 연락처(휴대폰·회사번호 또는 이메일)를 남겨 주세요.')];
  const r = await run({ messages: [...before, U('연락받을 곳: 010-5555-0199')],
    script: [tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', eventDate: '2026-12-20', address: '판교', note: '담당자 현장 확인 요청' }), text('담당자에게 전달했어요.')] });
  assert.equal(r.calls.sms.length, 1);
  const sms = r.calls.sms[0];
  assert.match(sms, /⚠ 현장 조건\(손님 말\): /);
  for (const s of ['실내 행사로 커피랑 간식 하려고요', '트럭은 지하주차장에 세워야 해요', '지하주차장 높이 2.3m예요', '외부 주차는 아직 미정이에요', '실내부스 15만원이에요?'])
    assert.ok(sms.includes(s), s);
  assert.match(sms, /가스/);                     // 가스 사용 불가 조건(#183) 그대로
  assert.match(sms, /⚠ 실내 행사/);              // 기존 실내 행사 경고 그대로
  assert.doesNotMatch(sms, /010-5555-0199.*현장 조건|연락받을 곳/);   // 연락처 카드 제출 말은 현장 조건에 섞지 않음
  assert.doesNotMatch(sms, /합계 [\d,]+원/);      // 미확정 견적을 만들지 않음
  const sheetNote = JSON.stringify(r.calls.sheet);
  assert.match(sheetNote, /현장 조건\(손님 말\)/);
  assert.match(sheetNote, /지하주차장 높이 2\.3m예요/);
});

test('연락처가 이미 있는 대화(접수됨)에서 담당자 확인을 청하면 카드도 새 접수도 없음(중복 접수 막기)', async () => {
  const msgs = [...TC07, U('연락받을 곳: 010-5555-0199'), A('담당자에게 전달했어요.\n\n' + MARK), U('담당자에게 확인 부탁드릴게요')];
  const r = await run({ messages: msgs, script: [text('네, 앞서 남겨 주신 내용으로 담당자가 확인 후 연락드릴게요.')] });
  assert.equal(r.body.card, undefined);
  assert.equal(r.calls.sms.length, 0);
});

test('일반 견적 카드 회귀: 금액을 막은 견적 답은 견적 카드(견적서 받을 곳) 그대로 — 같은 말에 담당자 확인이 있어도', async () => {
  const FULL = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true };
  for (const said of ['베이직세트 200잔 강남구 삼성로 100, 12월 24일 14시 시작, 전기 돼요', '베이직세트 200잔 강남구 삼성로 100, 12월 24일 14시 시작, 전기 돼요. 담당자 확인도 부탁드려요']) {
    const r = await run({ messages: [U(said)], state: undefined,
      script: [tool('calculate_quote', FULL), text('베이직세트 200잔, 강남구 기준으로 확인했어요.')] });
    assert.equal(r.body.card, 'ask', said);
    assert.equal(r.body.cardKind, undefined, said);   // 담당자 카드로 바꾸지 않음
    assert.match(r.reply, /견적서를 받으실 연락처/, said);
    assert.doesNotMatch(r.reply, /담당자가 현장 조건을 확인해 연락드릴 수 있게/, said);
  }
});

test('조건이 덜 모인 견적 단계: 그냥 견적이면 조건부터 묻고(카드 없음, #121), 담당자 확인을 청하면 담당자 카드', async () => {
  const PART = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구' };
  const plain = await run({ messages: [U('베이직세트 200잔 강남구요')], state: undefined, script: [tool('calculate_quote', PART), text('날짜와 시작 시각, 전기 여부를 알려 주세요.')] });
  assert.equal(plain.body.card, undefined);
  const ask = await run({ messages: [U('베이직세트 200잔 강남구요. 날짜는 미정이라 담당자 확인 부탁드릴게요')], state: undefined, script: [tool('calculate_quote', PART), text('날짜와 시작 시각, 전기 여부를 알려 주세요.')] });
  assert.equal(ask.body.card, 'ask');
  assert.equal(ask.body.cardKind, 'inquiry');
  assert.doesNotMatch(ask.reply, /항목별 금액|합계/);
});

test('현장 조건 원문 모으기: 2.3m 소수점·1,000 쉼표는 자르지 않고, 연락처 카드 제출 말·관계없는 말은 뺌', () => {
  assert.deepEqual(siteFacts(['지하주차장 높이 2.3m예요, 1,000명 와요', '견적서 받을 곳: 010-5555-0199', '츄러스(30cm) 100인분']), ['지하주차장 높이 2.3m예요']);
});

test('현장 조건 원문: 가스·화기 제한과 전기 제한은 옮기고, "전기 돼요" 같은 흔한 말은 뺌(테스터 #237 TC-07)', () => {
  assert.deepEqual(siteFacts(['실내 행사예요. 가스는 안 돼요', '전기는 220V 콘센트 하나뿐이고 용량 부족해요', '전기 돼요']),
    ['실내 행사예요', '가스는 안 돼요', '전기는 220V 콘센트 하나뿐이고 용량 부족해요']);
  assert.deepEqual(siteFacts(['LPG 반입 불가', '화기 사용 금지래요']), ['LPG 반입 불가', '화기 사용 금지래요']);
  assert.deepEqual(siteFacts(['전기 사용 가능해요', '전기 있어요']), []);
});

test('판정 보강(검증 리뷰): 흔한 요청 말·영어 요청은 잡고, "말고"·영어 절차 질문은 아님', () => {
  for (const s of ['담당자 확인 후 연락 주세요', '담당자 전화 주세요', '담당자 바꿔주세요', '담당자분께 여쭤봐 주세요', '견적은 담당자한테 받을게요', '직접 답사 와 주세요',
    '사장님께 확인 부탁드려요', '사람이랑 얘기하고 싶어요', '괜찮아요, 담당자께 확인 부탁드려요', 'I want to talk to a manager', 'please have a manager check'])
    assert.equal(managerCheckAsked(s), true, s);
  for (const s of ['담당자 말고 확인 부탁해요', '담당자 확인은 괜찮아요 견적만 주세요', '매니저 검토 필요 없어요', '직원이 직접 오나요?', '통화 말고 문자로 해주세요',
    '담당자 연락 안 해 주셔도 괜찮아요', 'Does a manager check this?', '사람이 몇 명 와요'])
    assert.equal(managerCheckAsked(s), false, s);
});

test('현장 조건 원문: 다른 사람 번호·이메일은 가리고, 주문 수량·주소만 있는 말은 뺌', () => {
  const f = siteFacts(['지하주차장 관리실 02-555-1234, kim.a@ex.co.kr 문의', '김밥 부스 2개 주세요', '주소는 서울시 강남구 주차장로 12']);
  assert.deepEqual(f, ['지하주차장 관리실 (번호 생략)']);
  assert.deepEqual(siteFacts(['지하주차장 관리실 kim.a@ex.co.kr 문의']), ['지하주차장 관리실 (이메일 생략) 문의']);
});

test('현장 조건을 말하지 않은 손님에게는 일반 문구("내용을 확인해"), 연락처 문장을 지운 뒤 남은 꼬리("남겨 주시면 …")도 뺌(테스터 #237 참고 ①②)', async () => {
  const card = '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
  const msgs = [U('12월 20일 강남구 회사 행사예요'), A('어떤 메뉴로 생각하세요?'), U('베이직세트 200잔이요'), A('조건으로 계산했어요.\n\n' + card),
    U('번호 없이 대략 금액만 보기'), A('대략 90만 원(확정 전)이에요.'), U('담당자에게 확인 부탁드릴게요')];
  const r = await run({ messages: msgs, script: [text('네, 담당자 확인이 필요하시군요. 연락처를\n남겨 주시면 지금까지 말씀하신 내용을 함께 볼게요.')] });
  assert.equal(r.body.cardKind, 'inquiry');
  assert.match(r.reply, /담당자가 내용을 확인해 연락드릴 수 있게 아래에 연락처/);
  assert.doesNotMatch(r.reply, /현장 조건|^남겨|\n남겨/);
  assert.match(r.reply, /^네, 담당자 확인이 필요하시군요\./);
});

test('연락처 문장 뒤에 이어지던 말("함께 …도 알려 주시면", "이메일만 남기셔도")은 앞말이 빠지므로 같이 뺌(테스터 #237 재검 원문)', async () => {
  const card = '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
  const msgs = [U('12월 20일 강남구 회사 행사예요'), A('어떤 메뉴로 생각하세요?'), U('베이직세트 200잔이요'), A('조건으로 계산했어요.\n\n' + card),
    U('번호 없이 대략 금액만 보기'), A('대략 90만 원(확정 전)이에요.'), U('담당자에게 확인 부탁드릴게요')];
  const r = await run({ messages: msgs, script: [text('네, 담당자 확인이 필요하시군요. 연락처를 남겨 주시면 담당자가 연락드려요. 함께 행사 날짜·주소·메뉴·인분 수도 알려 주시면 정리해서 전달할게요.\n이메일만 남기셔도 괜찮아요.')] });
  assert.equal(r.body.cardKind, 'inquiry');
  assert.match(r.reply, /^네, 담당자 확인이 필요하시군요\.\n\n담당자가 내용을 확인해 연락드릴 수 있게/);
  assert.doesNotMatch(r.reply, /함께 행사|이메일만/);
  // 이어 주는 말이 아닌 보통 문장은 남김
  const r2 = await run({ messages: msgs, script: [text('네, 담당자 확인이 필요하시군요. 이메일 견적서도 보내 드릴 수 있어요.')] });
  assert.match(r2.reply, /이메일 견적서도 보내 드릴 수 있어요/);
});

test('카드를 건너뛴 손님(대략 금액만)이 담당자 확인을 청하면 담당자 카드(연락받을 곳)로 다시 — 금액 안내 문장은 빼지 않고 RANGE 줄만 대신', async () => {
  const card = '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.';
  const msgs = [...TC07, U('베이직세트 200잔이요'), A('조건으로 계산했어요.\n\n' + card), U('번호 없이 대략 금액만 보기'), A('대략 90만 원(확정 전)이에요.'), U('담당자에게 확인 부탁드릴게요')];
  const r = await run({ messages: msgs, script: [text('네, 담당자가 지하주차장 진입을 확인해 드릴게요.')] });
  assert.equal(r.body.card, 'ask');
  assert.equal(r.body.cardKind, 'inquiry');
  assert.doesNotMatch(r.reply, /\[견적서 받기\]/);
  assert.match(r.reply, /담당자가 현장 조건을 확인해 연락드릴 수 있게/);
});

test('상담 거절 표현(Codex 리뷰·GPT 재현 #237): 거절이면 담당자 카드 없음, 거절 뒤 분명히 다시 청하면 카드, 일반 견적 질문은 카드 없음', async () => {
  for (const s of ['담당자와 상담하고 싶지 않아요', '담당자에게 연락 요청은 안 할게요', '담당자 상담은 받지 않을게요', '담당자 연락은 원하지 않아요', "I don't want to talk to a manager", 'I do not need a manager to call',
    '담당자 확인은 필요하지 않아요', '연락처를 남기고 싶지 않아요',   // #243에서 흡수
    '담당자 확인 부탁드리고 싶지는 않아요', '담당자에게 연락 요청은 안 하고 싶어요', "Please don't have a manager call me", "I'd rather not talk to a manager", "I'd prefer not to speak to a manager"])   // 독립 리뷰
    assert.equal(managerCheckAsked(s), false, s);
  // 쉼표 없이 연결어미로 이어진 다른 조건 부정은 거절 아님(독립 리뷰)
  for (const s of ['담당자 상담 받고 싶은데 예산은 정하지 않았어요', '담당자 상담 받고 싶고 날짜는 확정하지 않았어요']) assert.equal(managerCheckAsked(s), true, s);
  // GPT 검수(cbe8055): 쉼표 뒤 상담 자체의 거절·정정은 거절, 쉼표 뒤 절차 질문은 요청 유지
  for (const s of ['담당자 확인 요청은, 안 할게요.', '담당자와 상담하고 싶어요, 아니요 상담은 하지 않겠어요.', '담당자 확인 부탁해요. 아니 상담은 안 할게요.']) assert.equal(managerCheckAsked(s), false, s);
  for (const s of ['담당자 확인 부탁드려요, 언제쯤 연락이 오나요?', '담당자 확인 부탁드려요, 통화는 필요 없어요']) assert.equal(managerCheckAsked(s), true, s);
  // 다른 행사 조건(날짜·장소)의 부정은 상담 거절이 아님(최신 Codex 리뷰 #242)
  for (const s of ['담당자 확인 부탁드려요, 아직 날짜는 확정하지 않았어요', "I don't know the date yet, please have a manager check", '담당자 확인 부탁드려요 아직 장소는 안 정했어요',
    '날짜는 아직 안 정했어요. 담당자 확인 부탁드려요', "The venue isn't decided yet, but please have a manager check"])
    assert.equal(managerCheckAsked(s), true, s);
  // 2문장: 거절 뒤 분명한 재요청은 요청, 다른 말 뒤 거절은 거절
  assert.equal(managerCheckAsked('담당자와 상담하고 싶지 않았어요. 그래도 담당자 연락 부탁드려요.'), true);
  assert.equal(managerCheckAsked('견적은 좋네요. 담당자에게 연락 요청은 안 할게요.'), false);
  // 대화: 거절 두 문장 → 카드 없음
  for (const q of ['담당자와 상담하고 싶지 않아요', '담당자에게 연락 요청은 안 할게요', '담당자 확인은 필요하지 않아요', '연락처를 남기고 싶지 않아요', "I don't want to talk to a manager"]) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('알겠어요. 견적 조건부터 정리해 볼게요.')] });
    assert.equal(r.body.card, undefined, q);
    assert.equal(r.body.cardKind, undefined, q);
    assert.equal(r.calls.sms.length, 0, q);
    assert.doesNotMatch(r.reply, /연락드릴 수 있게 아래에 연락처/, q);
  }
  // 날짜 미확정을 함께 말한 요청은 담당자 카드(한국어·영어)
  for (const q of ['담당자 확인 부탁드려요, 아직 날짜는 확정하지 않았어요', "I don't know the date yet, please have a manager check", '담당자 확인 부탁드려요, 언제쯤 연락이 오나요?']) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('네, 담당자가 확인해 드릴게요.')] });
    assert.equal(r.body.cardKind, 'inquiry', q);
  }
  // 쉼표 뒤 상담 거절·정정은 카드·접수 없음(GPT 검수 cbe8055)
  for (const q of ['담당자 확인 요청은, 안 할게요.', '담당자와 상담하고 싶어요, 아니요 상담은 하지 않겠어요.']) {
    const r = await run({ messages: [...TC07, U(q)], script: [text('알겠어요. 견적 조건부터 정리해 볼게요.')] });
    assert.equal(r.body.cardKind, undefined, q);
    assert.equal(r.calls.sms.length, 0, q);
  }
  // 대화: 거절했다가 다음 턴에 분명히 다시 청하면 담당자 카드
  const again = await run({ messages: [...TC07, U('담당자와 상담하고 싶지 않아요'), A('알겠어요. 견적 조건부터 정리해 볼게요.'), U('아니에요, 담당자에게 확인 부탁드릴게요')],
    script: [text('네, 담당자가 확인해 드릴게요.')] });
  assert.equal(again.body.cardKind, 'inquiry');
  // 일반 견적 질문은 카드 없음
  const plain = await run({ messages: [...TC07, U('견적은 얼마 정도 나와요?')], script: [text('조건을 조금 더 알려 주세요.')] });
  assert.equal(plain.body.cardKind, undefined);
});
