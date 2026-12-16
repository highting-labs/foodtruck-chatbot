// test/inquiry.test.js — 문의 유형 판정과 유형별 상담 흐름(이슈 #80·#81·#82)
// 실행: node --test test/   바깥 서비스는 전부 가짜. 모델에 보낸 요청 본문을 받아 메뉴판·가격 도구가 들어갔는지까지 검사한다.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'true', // 기존 문자 경로의 회귀 시험은 명시적으로 활성화
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;

const handler = require('../api/chat.js');
const inquiry = require('../src/inquiry/inquiry.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'q' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';

async function run({ messages, script, state }) {
  const calls = { sms: [], sheet: [], chatlog: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/chat_log_add')) { calls.chatlog.push(body.p_rows); return json(200, {}); }
    if (u.startsWith('https://sb.test/rest/v1/rpc/capacity_check')) return json(500, {});
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'inq-session-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  const logged = calls.chatlog.flat().find((r) => r.role === 'assistant');
  return { reply: (res.body && res.body.reply) || '', body: res.body, calls, meta: logged && logged.meta, left: queue.length };
}
const U = (c) => ({ role: 'user', content: c });
const A = (c) => ({ role: 'assistant', content: c });
// 모델에 보낸 본 답 요청(분류 요청 제외)에 케이터링 재료가 없는지
const noCatering = (req) => {
  const sys = JSON.stringify(req.system);
  assert.ok(!(req.tools || []).some((t) => t.name === 'calculate_quote'), '가격 도구가 들어감');
  assert.ok(!/현재 메뉴판|베이직세트\(커피음료|menu-coffee/.test(sys), '케이터링 메뉴판이 들어감');
};

// ───────── 유형 판정(분류 호출이 필요한지, 유지되는지) ─────────
test('판정 계획: 단서가 없으면 호출 없이 케이터링, 단서가 있으면 분류, 정해진 유형은 날짜·장소만으로 바뀌지 않음', () => {
  assert.deepEqual(inquiry.plan(['베이직세트 200잔 강남구 견적 주세요'], null), { need: false, keep: 'catering' });
  assert.equal(inquiry.plan(['축제에 푸드트럭 입점해서 방문객 대상으로 판매하고 싶어요'], null).need, true);
  for (const t of ['12월 20일이에요', '장소는 수원시청 광장입니다', '10시부터 19시까지요', '전기는 없어요', '네 맞아요', '방문객은 1,000명 정도예요'])
    assert.deepEqual(inquiry.plan(['일반판매 문의', t], { type: 'sales' }), { need: false, keep: 'sales' }, t);
  assert.deepEqual(inquiry.plan(['일반판매 문의', '판매 말고 케이터링으로 할게요'], { type: 'sales' }), { need: false, keep: 'catering', rule: 'catering_ask' });   // 케이터링을 분명히 고른 말은 규칙으로
  assert.equal(inquiry.plan(['일반판매 문의', '사실은 행사장 렌탈이 필요해요'], { type: 'sales' }).need, true);   // 그 밖에 목적을 바꾸는 말은 분류
  assert.equal(inquiry.plan(['커피차 견적', '아 그런데 푸드트럭 대여도 되나요?'], { type: 'catering' }).need, true);
  assert.equal(inquiry.plan(['견적'], { type: '엉뚱한값' }).keep, 'catering');   // 허용 목록 밖 상태는 버림
});

test('판정: 분류 답 읽기 7종 + 모호', () => {
  for (const t of [...inquiry.TYPES, 'unclear']) assert.equal(inquiry.parseType('TYPE: ' + t), t);
  assert.equal(inquiry.parseType('모르겠어요'), null);
  assert.match(inquiry.classifyRequest('m', [U('차만 빌려서 저희 상품을 팔고 싶어요')]).messages[0].content, /손님: 차만 빌려서/);
});

// ───────── #81 일반판매 ─────────
const SALES = '12월 20일 수원시청 광장 축제에 방문객 대상으로 푸드트럭 입점 판매를 요청드려요. 예상 방문객 1,000명, 커피·간식·분식 트럭 3대 희망합니다.';
test('일반판매: 케이터링 메뉴판·가격 도구 없이 정보만 모으고, 다 모이기 전에는 연락처 칸이 뜨지 않음', async () => {
  const r = await run({ messages: [U(SALES)], script: [text('TYPE: sales'),
    tool('note_inquiry', { date: '12월 20일', place: '수원시청 광장', trucks: '3대 희망(커피·간식·분식)', overview: '축제, 예상 방문객 1,000명' }),
    text('일반판매 문의 확인했어요. 운영 시간과 전기 지원 가능 여부를 알려 주시겠어요? 연락처도 남겨 주세요.\n- 베이직세트 3,500원 × 1,000잔 — 3,500,000원')] });
  assert.equal(r.body.state.type, 'sales');
  assert.equal(r.calls.model.length, 3);
  noCatering(r.calls.model[1]); noCatering(r.calls.model[2]);
  assert.deepEqual(r.calls.model[1].tools.map((t) => t.name), ['note_inquiry', 'submit_lead']);
  assert.match(r.reply, /운영 시간과 전기 지원 가능 여부/);
  assert.ok(!/3,500원|1,000잔|베이직세트/.test(r.reply));   // 방문객 수를 주문 수량으로 바꾼 케이터링 견적 줄은 빠짐
  assert.ok(!/연락처도 남겨/.test(r.reply));                // 정보가 모이기 전의 연락처 요청은 빠짐
  assert.equal(r.body.card, undefined);
  assert.equal(r.calls.sms.length, 0);
  // 개요 칸에 방문객 수만 있으면 행사 성격은 아직 없는 것으로 봄(2차 실무 검수)
  // 손님이 말한 "예상 방문객 1,000명"은 모델이 빠뜨려도 서버가 채움(테스터 G08-02-S)
  assert.deepEqual(r.meta.tools[0].missing, ['운영 시간', '전기 지원 가능 여부', '트럭 배치 공간(위치·공간 크기) 또는 레이아웃']);
  assert.equal(r.meta.inquirySlots.visitors, '1,000명');
});

test('일반판매: 유형이 여러 턴 유지되고(분류 호출 없음), 정보가 다 모이면 연락처 칸, 연락처를 받으면 "일반판매"로 접수', async () => {
  const full = { date: '12월 20일', place: '수원시청 광장', hours: '10:00~19:00', trucks: '3대 희망(커피·간식·분식)', power: '없음', visitors: '1,000명', overview: '시 주최 겨울 축제', layout: '미정' };   // 손님이 모른다고 한 칸은 '미정'
  const turn2 = [U(SALES), A('운영 시간과 전기 지원 가능 여부를 알려 주시겠어요?'), U('10시부터 19시까지고 전기는 없어요. 시 주최 겨울 축제고 배치 공간은 아직 몰라요')];
  const r2 = await run({ messages: turn2, state: { type: 'sales' }, script: [tool('note_inquiry', full), text('말씀해 주신 내용 확인했어요. 12월 20일 수원시청 광장, 10~19시, 트럭 3대 희망이에요.')] });
  assert.equal(r2.calls.model.length, 2);   // 날짜·시간·전기만 더한 말 — 다시 분류하지 않음
  noCatering(r2.calls.model[0]);
  assert.equal(r2.body.card, 'ask');
  assert.equal(r2.body.cardKind, 'inquiry');   // 화면이 '견적서 받을 곳' 대신 '연락받을 곳' 칸을 띄움
  assert.match(r2.reply, /담당자가 검토 후 연락드릴 수 있게 연락처/);
  assert.equal(r2.body.state.type, 'sales');
  const turn3 = [...turn2, A(r2.reply), U('연락받을 곳: 010-5555-0199')];   // 연락처 칸이 보내는 말
  const r3 = await run({ messages: turn3, state: { type: 'sales' }, script: [tool('note_inquiry', full), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', eventDate: '2026-12-20', quote: '3,500,000원' }), text('일반판매 문의로 접수했어요. 담당자가 검토 후 연락드릴게요.')] });
  assert.equal(r3.calls.sms.length, 1);
  const sms = r3.calls.sms[0];
  assert.match(sms, /^\[푸드트럭하우스 챗봇 상담 신청 · 일반판매\(방문객 직접 구매\)\]/);
  assert.match(sms, /문의 유형: 일반판매\(방문객 직접 구매\) — 케이터링 견적 아님/);
  assert.match(sms, /희망 트럭 대수와 메뉴 유형·규모: 3대 희망\(커피·간식·분식\)/);
  assert.match(sms, /운영 시간: 10:00~19:00/);
  assert.match(sms, /전기 지원 가능 여부: 없음/);
  assert.ok(!/견적:|견적서 빈 칸|손님이 본 금액/.test(sms));
  assert.match(String(r3.calls.sheet[0].note), /^\[일반판매\(방문객 직접 구매\) 문의\]/);
  const lead = r3.meta.tools.find((t) => t.name === 'submit_lead');
  assert.equal(lead.input.inquiryType, 'sales');
  assert.equal(lead.status, 'submitted');
  assert.equal(r3.reply.trim().split('\n').pop(), MARK);
});

test('일반판매: 상태를 못 받은 화면(예전 화면)에서도 대화 전체로 다시 판정해 유지', async () => {
  const r = await run({ messages: [U(SALES), A('운영 시간을 알려 주세요.'), U('10시부터 19시까지요')], script: [text('TYPE: sales'), tool('note_inquiry', { hours: '10:00~19:00' }), text('전기 지원이 가능한지 알려 주시겠어요?')] });
  assert.equal(r.body.state.type, 'sales');
  noCatering(r.calls.model[1]);
});

test('일반판매: 연락처를 줬는데 모델이 접수를 빠뜨리면 서버가 대신 접수(유형 표시 포함)', async () => {
  const r = await run({ messages: [U(SALES + ' 연락처는 010-5555-0199입니다')], script: [text('TYPE: sales'), tool('note_inquiry', { date: '12월 20일' }), text('확인했어요.')] });
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /상담 신청 · 일반판매/);
  assert.match(r.calls.sms[0], /확인 안 된 정보: /);
});

test('유형 바꾸기: 일반판매에서 "케이터링으로 할게요"라고 하면 케이터링 흐름(메뉴판·가격 도구)으로 돌아감', async () => {
  const r = await run({ messages: [U(SALES), A('운영 시간을 알려 주세요.'), U('아니요, 판매 말고 저희가 비용을 내는 케이터링으로 할게요. 커피 200잔이요')], state: { type: 'sales' },
    script: [text('커피 세트를 안내해 드릴게요.')] });
  assert.equal(r.body.state.type, 'catering');
  assert.equal(r.calls.model.length, 1);   // 분류 호출 없이 바로 케이터링
  assert.ok(r.calls.model[0].tools.some((t) => t.name === 'calculate_quote'));
});

test('유형 바꾸기: 일반판매 도중 "케이터링 견적도 주세요. 베이직 커피세트 300잔"은 분류 호출 없이 케이터링으로(상태 있든 없든)', async () => {
  const msgs = [U(SALES), A('운영 시간을 알려 주세요.'), U('그럼 케이터링 견적도 주세요. 베이직 커피세트 300잔으로요')];
  const withState = await run({ messages: msgs, state: { type: 'sales' }, script: [text('베이직세트 300잔으로 견적을 낼게요.')] });
  assert.equal(withState.body.state.type, 'catering');
  assert.equal(withState.calls.model.length, 1);   // 분류 호출 없음
  assert.ok(withState.calls.model[0].tools.some((t) => t.name === 'calculate_quote'));
  assert.equal(withState.meta.inquiry.rule, 'catering_ask');
  const noState = await run({ messages: msgs, script: [text('베이직세트 300잔으로 견적을 낼게요.')] });   // 상태를 안 보내는 경로(시험장 도구·예전 화면)
  assert.equal(noState.body.state.type, 'catering');
  assert.equal(noState.calls.model.length, 1);
  // "케이터링 말고"는 규칙으로 바꾸지 않음
  assert.equal(inquiry.CATERING_ASK('케이터링 말고 판매로 할게요'), false);
  assert.equal(inquiry.CATERING_ASK('그럼 케이터링 견적도 주세요'), true);
  assert.equal(inquiry.CATERING_ASK('간편세트 200잔 견적 부탁해요'), true);
  assert.equal(inquiry.CATERING_ASK('10시부터 19시까지요'), false);
});

test('케이터링이 아닌 답의 안내문에 요일을 쓰지 말라는 규칙이 있음', () => {
  assert.match(inquiry.systemFor('sales'), /요일은 쓰지 않습니다/);
});

// ───────── 2차 실무 검수(12-01) 재현 ─────────
test('TC-01: "푸드트럭 대여해서 학생들에게 간식을 제공" — 단어(대여)보다 목적(참석자에게 음식 제공)으로 케이터링, 분류 호출 없음', async () => {
  const r = await run({ messages: [U('푸드트럭 대여해서 학생들에게 간식을 제공하려고요.')], script: [text('학생 간식 행사로 도와드릴게요. 어떤 간식을 몇 인분 생각하세요?')] });
  assert.equal(r.calls.model.length, 1);
  assert.ok(r.calls.model[0].tools.some((t) => t.name === 'calculate_quote'));
  assert.equal(r.body.state.type, 'catering');
  assert.equal(r.meta.inquiry.rule, 'catering_purpose');
  // 목적 규칙이 다른 문의를 잘못 건드리지 않음
  for (const t of ['브랜드 팝업에 푸드트럭 차량만 대여해서 저희 제품을 나눠 드리고 싶어요', '축제에 트럭 섭외해서 방문객에게 간식을 판매하려고요', '푸드트럭 빌려서 직원들 상대로 장사 좀 해보려고요'])
    assert.notEqual(inquiry.plan([t], null).rule, 'catering_purpose', t);
  for (const t of ['밥차 대여해서 스태프에게 식사 제공하려고요', '차량만 대여해서 직원들에게 간식을 제공하려고요', '트럭만 빌려서 학생들한테 간식 나눠 주려고요'])   // 리뷰 #107-3: 분류(또는 목적 확인)로
    assert.notEqual(inquiry.plan([t], null).rule, 'catering_purpose', t);
  for (const t of ['커피차 섭외해서 임직원들에게 커피 대접하려고요', '렌탈해서 행사 참석자에게 무료로 음식 나눠 주려고요'])
    assert.equal(inquiry.plan([t], null).keep, 'catering', t);
});

test('일반판매: 모델이 묻지도 않은 칸을 "미정"으로 채워도 손님이 모른다고 한 적이 없으면 연락처 칸을 띄우지 않음', async () => {
  const filled = { date: '12월 20일', place: '용인', trucks: '2대 희망', visitors: '500명', hours: '미정', power: '미정', overview: '미정', layout: '미정' };
  const r = await run({ messages: [U('축제에서 손님들이 직접 구매하는 방식으로 트럭 2대'), A('일자와 장소를 알려 주세요.'), U('12월 20일 용인이고 방문객은 500명이에요')], state: { type: 'sales' },
    script: [tool('note_inquiry', filled), text('정리했어요.')] });
  assert.equal(r.body.card, undefined);
  assert.deepEqual(r.meta.tools[0].missing, ['운영 시간', '전기 지원 가능 여부', '행사 성격·개요(어떤 행사인지)', '트럭 배치 공간(위치·공간 크기) 또는 레이아웃']);
  // 손님이 모른다고 했으면 "미정"으로 받아 연락처 칸
  const ok = await run({ messages: [U('축제에서 손님들이 직접 구매하는 방식으로 트럭 2대'), A('운영 시간 등을 알려 주세요.'), U('12월 20일 용인, 500명이고 나머지는 아직 몰라요')], state: { type: 'sales' },
    script: [tool('note_inquiry', filled), text('정리했어요.')] });
  assert.equal(ok.body.card, 'ask');
});

test('일반판매: 개요 칸에 방문객 수만 있으면 행사 성격을 더 확인하고, 손님이 모른다고 한 칸은 "미정"으로 채워짐', () => {
  const miss = (o) => inquiry.missingSlots('sales', Object.assign({ date: '12월 20일', place: '수원', hours: '10~19시', trucks: '3대 희망', power: '없음', visitors: '1,000명', layout: '미정' }, o));
  assert.deepEqual(miss({ overview: '예상 방문객 1,000명' }), ['행사 성격·개요(어떤 행사인지)']);
  assert.deepEqual(miss({ overview: '시 주최 겨울 축제' }), []);
  assert.deepEqual(miss({ overview: '미정' }), []);
});

test('일반판매: 분류 전 턴에 말한 방문객 수·트럭 대수는 모델이 빠뜨려도 칸에 들어가 다시 묻지 않고, 접수 알림에도 남음(테스터 G08-02-S)', async () => {
  const msgs = [U('축제 푸드트럭 문의예요. 방문객은 1,000명 정도 올 것 같아요'), A('어떤 방식으로 진행하시나요?'), U('방문객이 직접 사 먹는 판매 방식으로 트럭 3대 섭외하고 싶어요. 12월 20일 수원, 10~19시, 전기 없음, 시 주최 겨울 축제, 배치 공간은 아직 몰라요. 010-5555-0199')];
  const r = await run({ messages: msgs, script: [text('TYPE: sales'), tool('note_inquiry', { date: '12월 20일', place: '수원', hours: '10~19시', power: '없음', overview: '시 주최 겨울 축제', layout: '미정' }), tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199' }), text('접수했어요.')] });
  assert.equal(r.meta.tools[0].missing.length, 0);
  assert.match(r.calls.sms[0], /예상 방문객 규모: 1,000명/);
  assert.match(r.calls.sms[0], /희망 트럭 대수와 메뉴 유형·규모: 3대 희망/);
  assert.ok(!/확인 안 된 정보/.test(r.calls.sms[0]));
});

test('판매 단서: "학생들한테 간식 팔 푸드트럭 구해요"처럼 \'팔다\'만 써도 분류로 보내 케이터링으로 바로 가지 않음(테스터 G08-NEG3)', () => {
  for (const t of ['학교 축제에서 학생들한테 간식 팔 푸드트럭 구해요', '행사에서 커피 팔려고 하는데요', '축제에서 음식 팔아 보려고요'])
    assert.equal(inquiry.plan([t], null).need, true, t);
  assert.equal(inquiry.plan(['학생들에게 간식 제공하려고 푸드트럭 불러요'], null).keep, 'catering');
});

// ───────── #82 렌탈·비지원 ─────────
test('행사 렌탈: 목적·집기를 묻고 "판매대행"이라는 말은 빠짐, 접수는 렌탈로 구분', async () => {
  // 팝업 + 대여는 기업 팝업·렌탈 규칙으로 바로 정함(12-02 챗봇 강화 — 분류 호출 없음)
  const r = await run({ messages: [U('브랜드 팝업 행사에 푸드트럭 차량만 대여해서 저희 제품을 나눠 드리고 싶어요')], script: [
    tool('note_inquiry', { purpose: '브랜드 팝업, 자체 제품 제공' }), text('브랜드 팝업용 차량 렌탈 문의 확인했어요.\n저희가 판매대행으로 진행해 드릴 수도 있어요.\n일자와 장소, 필요한 집기를 알려 주시겠어요?')] });
  assert.equal(r.body.state.type, 'rental_event');
  noCatering(r.calls.model[0]);
  assert.ok(!/판매대행/.test(r.reply));
  assert.match(r.reply, /필요한 집기/);
  assert.equal(r.body.card, undefined);
});

test('개인 창업·차량 구매·제작: 모델 호출 없이 정해진 글로 분명히 거절하고, 접수·연락처 요청·메뉴판이 없음', async () => {
  for (const [msg, type, key] of [['푸드트럭 창업하려고 하는데 차량 대여 되나요?', 'rental_personal', /개인 창업·개인 판매.*진행하지 않고 있어요/], ['중고 푸드트럭 구매하고 싶어요', 'vehicle_trade', /구매·판매\(매매\)는 진행하지 않고 있어요/], ['푸드트럭 제작 문의드립니다', 'vehicle_build', /제작·특장·개조는 진행하지 않고 있어요/]]) {
    const r = await run({ messages: [U(msg + ' 010-5555-0199')], script: [text('TYPE: ' + type)] });
    assert.equal(r.calls.model.length, 1, msg);   // 분류 1회뿐
    assert.match(r.reply, key);
    assert.equal(r.calls.sms.length, 0);          // 번호를 남겨도 접수하지 않음
    assert.ok(!/✅|menu-|견적/.test(r.reply));
    assert.equal(r.body.card, undefined);
    assert.equal(r.body.state.type, type);
  }
});

test('비지원 문의의 다음 말: 도구·메뉴판 없이 짧게 답하고, 행사 문의로 바꾸면 다시 판정', async () => {
  const closed = inquiry.CLOSE_TEXT.rental_personal.ko;
  const r = await run({ messages: [U('푸드트럭 창업하려고 차량 대여 문의해요'), A(closed), U('네 알겠습니다')], state: { type: 'rental_personal' }, script: [text('네, 감사합니다. 좋은 하루 보내세요.')] });
  assert.equal(r.calls.model.length, 1);
  assert.equal(r.calls.model[0].tools, undefined);
  noCatering(r.calls.model[0]);
  const sw = await run({ messages: [U('푸드트럭 창업하려고 차량 대여 문의해요'), A(closed), U('그럼 회사 행사 케이터링은 되나요?')], state: { type: 'rental_personal' }, script: [text('TYPE: catering'), text('네, 가능해요.')] });
  assert.equal(sw.body.state.type, 'catering');
});

test('모호한 문의: 목적을 한 번 정해진 질문으로 확인하고(가격·메뉴판·연락처 없음), 유형을 단정하지 않음', async () => {
  const r = await run({ messages: [U('차만 빌려서 저희 상품을 팔고 싶어요')], script: [text('TYPE: unclear')] });
  assert.equal(r.calls.model.length, 1);
  assert.match(r.reply, /어떤 목적으로 문의 주셨는지/);
  assert.ok(!/판매대행|menu-|원/.test(r.reply));
  assert.equal(r.body.state.type, 'unclear');
  const next = await run({ messages: [U('차만 빌려서 저희 상품을 팔고 싶어요'), A(r.reply), U('회사 신제품 홍보 팝업이에요')], state: { type: 'unclear' }, script: [tool('note_inquiry', { purpose: '신제품 홍보 팝업' }), text('일자와 장소를 알려 주시겠어요?')] });   // 팝업 홍보는 규칙으로 바로 렌탈(분류 호출 없음)
  assert.equal(next.body.state.type, 'rental_event');
  assert.match(next.reply, /일자와 장소/);
});

test('목적 질문은 한 번만(12-02 사용자 결정, 테스터 G24-7): 물은 뒤에도 분류가 모호면 다시 묻지 않고 이어서 진행', async () => {
  const first = await run({ messages: [U('회사 행사로 차량만 하루 렌탈하고 싶어요')], script: [text('TYPE: unclear')] });
  assert.match(first.reply, /어떤 목적으로 문의 주셨는지/);
  const conv = [U('회사 행사로 차량만 하루 렌탈하고 싶어요'), A(first.reply), U('그냥 차량만 하루 쓰려고요')];
  const r = await run({ messages: conv, state: { type: 'unclear' }, script: [text('TYPE: unclear'), tool('note_inquiry', { purpose: '회사 행사 차량 렌탈' }), text('행사 일자와 장소를 알려 주시겠어요?')] });
  assert.equal(r.body.state.type, 'rental_event');
  assert.equal(r.meta.inquiry.afterAsk, 'rental_event');
  assert.doesNotMatch(r.reply, /어떤 목적으로|목적을/);
  // 회사·행사 근거가 없으면 null(모호 그대로) — 케이터링으로 바꾸지 않음(리뷰 #162)
  assert.equal(inquiry.afterAskType(['차만 빌려서 저희 상품을 팔고 싶어요', '음 아직 잘 모르겠어요']), null);
  assert.equal(inquiry.askedPurpose(['안녕하세요']), false);
});

test('목적 질문 뒤에도 근거가 없으면 케이터링으로 바꾸지 않고 모호 그대로 — 다시 묻지 않고 연락처 칸, 연락처를 주면 목적 확인 필요로 접수(리뷰 #162)', async () => {
  const q = inquiry.ASK_PURPOSE.ko;
  const conv = [U('차만 빌려서 저희 상품을 팔고 싶어요'), A(q), U('음 아직 잘 모르겠어요')];
  const r = await run({ messages: conv, state: { type: 'unclear' }, script: [text('TYPE: unclear'), text('알겠습니다. 담당자가 확인해서 맞는 방식으로 안내드릴게요.')] });
  assert.equal(r.body.state.type, 'unclear');
  assert.equal(r.meta.inquiry.afterAsk, 'unclear');
  const sys = JSON.stringify(r.calls.model[1].system);
  assert.match(sys, /목적을 다시 묻지 않습니다/);
  assert.doesNotMatch(sys, /다시 확인합니다/);
  assert.ok(!r.calls.model[1].tools || !r.calls.model[1].tools.some((t) => t.name === 'calculate_quote'));   // 케이터링 견적 도구 없음
  assert.equal(r.body.card, 'ask');
  const withPhone = await run({ messages: [...conv, A(r.reply), U('010-5555-0199')], state: { type: 'unclear' }, script: [text('TYPE: unclear'), text('감사합니다. 담당자가 확인 후 연락드릴게요.')] });
  assert.equal(withPhone.calls.sms.length, 1);
  assert.match(withPhone.calls.sms[0], /문의 목적 확인 필요/);
});

test('밥차: 가격을 만들지 않고 정보 수집 뒤 담당자 확인으로 연결', async () => {
  const r = await run({ messages: [U('밥차 문의드려요. 300명 점심이요')], script: [text('TYPE: meal'), tool('note_inquiry', { headcount: '300명', hours: '점심' }), text('밥차는 담당자가 조건을 확인해서 안내드려요. 행사 일자와 장소를 알려 주시겠어요?\n**합계 3,000,000원**')] });
  assert.equal(r.body.state.type, 'meal');
  noCatering(r.calls.model[1]);
  assert.ok(!/합계|3,000,000/.test(r.reply));
});

test('케이터링 회귀: 단서 없는 보통 문의는 분류 호출 없이 예전과 같은 요청(메뉴판·가격 도구 포함)', async () => {
  const r = await run({ messages: [U('베이직세트 200잔 강남구 견적 주세요')], script: [text('연락처를 남겨 주세요.')] });
  assert.equal(r.calls.model.length, 1);
  assert.ok(r.calls.model[0].tools.some((t) => t.name === 'calculate_quote'));
  assert.equal(r.body.state, undefined);
});

test('기업 렌탈 비용·문의 기한(12-02 실무 확정, 이슈 #135): 렌탈 상담에만 안내하고 다른 유형에는 금액이 없음', () => {
  const rental = inquiry.systemFor('rental_event');
  assert.match(rental, /비수기\(1~2월·6~8월\) 600,000원부터, 성수기\(3~5월·9~12월\) 1,000,000원부터/);   // 12-16 확정(#269)
  assert.match(rental, /랩핑비가 차량 1대당 하루 3,500,000원 따로/);
  assert.match(rental, /랩핑을 하려면 최소 2주 전/);
  assert.match(rental, /랩핑 없는 렌탈에는 이 기한을 말하지 않음/);   // 12-02: 2주 전은 랩핑할 때만
  assert.match(rental, /출장비는 지역에 따라 100,000~300,000원/);   // 12-16: 렌탈 출장비 지역별(12-02 '없음' 대체)
  assert.match(rental, /용인 차고지에서 직접 픽업·반납하시면 출장비가 없습니다/);
  assert.match(rental, /지역별 출장비 금액을 지어내지 않습니다/);
  assert.match(rental, /곱한 합계를 계산하지 않고/);
  assert.match(rental, /5일 이상 장기 렌탈은 담당자가 따로 견적/);
  assert.match(rental, /주말·공휴일이라고 성수기로 보지 않습니다/);
  assert.match(rental, /날짜가 정해지지 않았으면 비수기·성수기 시작 가격을 둘 다/);
  assert.match(rental, /최종 가격으로 보장하지 않습니다/);
  assert.match(rental, /1차 예상 금액/);
  assert.match(rental, /렌탈 금액을 처음 말하는 답부터/);   // 12-16 통합 회귀 R1: 첫 답에 1차 예상·부가세 별도가 빠짐
  assert.match(rental, /케이터링 최소 음식값을 적용하지 않습니다/);
  assert.match(rental, /부가세 별도이고, 모든 비용을 더한 금액에 부가세 10%가 따로/);   // 12-02 공통 부가세 정책 확정
  assert.doesNotMatch(rental, /부가세·출장비/);   // 부가세는 더 이상 담당자 확인 항목이 아님
  assert.match(rental, /렌탈 소개서는 아직 없으니/);
  assert.match(rental, /랩핑 차량 사례 사진은 서버가 붙이니/);   // 12-08 사례 사진 받음(#135)
  for (const t of ['sales', 'meal']) assert.doesNotMatch(inquiry.systemFor(t), /600,000원|1,000,000원|3,500,000원|성수기/, t);
  assert.doesNotMatch(inquiry.CLOSED_SYSTEM('rental_personal'), /600,000원|1,000,000원|3,500,000원/);
  assert.doesNotMatch(inquiry.systemFor('catering'), /600,000원부터|성수기\(3~5월/);
  // 렌탈 금액 안내 줄은 케이터링 누출로 지워지지 않음
  const r = inquiry.stripCatering('차량 렌탈은 1일 1,000,000원이고, 랩핑을 원하시면 랩핑 비용 3,500,000원이 따로 들어요.', 'rental_event');
  assert.equal(r.hit, false);
  assert.match(r.reply, /3,500,000원/);
});

test('랩핑 비용을 안내한 답에 문의 기한이 없으면 서버가 한 줄 붙임(테스터 G22-rental 1턴), 랩핑 없는 렌탈·기한 있음·다른 유형이면 그대로', async () => {
  const fee = '차량 렌탈은 1일 1,000,000원이고, 랩핑을 원하시면 랩핑 비용 3,500,000원이 따로 들어요.';
  assert.match(inquiry.withRentalLeadTime(fee, 'rental_event', 'ko'), /랩핑을 하시려면 최소 2주 전에 연락/);
  const dayOnly = '차량 렌탈은 1일 1,000,000원이에요(출장비는 따로 붙지 않아요).';   // 랩핑 이야기가 없으면 2주 기한을 붙이지 않음(12-02)
  assert.equal(inquiry.withRentalLeadTime(dayOnly, 'rental_event', 'ko'), dayOnly);
  const has = fee + ' 랩핑은 최소 2주 전에 연락 주세요.';
  assert.equal(inquiry.withRentalLeadTime(has, 'rental_event', 'ko'), has);
  assert.equal(inquiry.withRentalLeadTime('일자와 장소를 알려 주세요.', 'rental_event', 'ko'), '일자와 장소를 알려 주세요.');
  assert.equal(inquiry.withRentalLeadTime(fee, 'sales', 'ko'), fee);
  // handler 끝까지: 렌탈 상담 답에 기한 줄이 붙고 meta 표시
  const r = await run({ messages: [U('회사 홍보 팝업으로 푸드트럭 차량 렌탈 비용이 어떻게 되나요?')], state: { type: 'rental_event' }, script: [text(fee + '\n\n일자와 장소를 알려 주세요.')] });
  assert.match(r.reply, /랩핑을 하시려면 최소 2주 전에 연락 주셔야 해요/);
  assert.equal((r.reply.match(/2주/g) || []).length, 1);
});

// ───────── v8 TC-08: 스티커·현수막 문의가 목적 질문으로 빠지던 일 ─────────
test('v8 TC-08: "스티커 제작"·"현수막 제작"은 차량 제작 단서가 아님 — 분류 없이 케이터링, 차량 제작은 그대로 분류', () => {
  for (const t of ['컵홀더 스티커 제작 가능해요?', '현수막 제작 기간은 얼마나 걸려요?', 'X배너도 제작해 주시나요?', '차량 부착용 현수막 제작 가능해요?', '차에 붙일 로고 스티커 제작돼요?'])
    assert.deepEqual(inquiry.plan([t], null), { need: false, keep: 'catering' }, t);
  // 트럭과 제작 사이에 꾸미는 말이 있어도 차량 제작(Codex 리뷰 #217)
  for (const t of ['푸드트럭 제작 문의드려요', '트럭 만들어 주시나요?', '차량 제작도 하세요?', '특장 견적 받고 싶어요', '푸드트럭 신규 제작 문의드립니다', '트럭 새로 만들고 싶어요', '차량 맞춤 제작 가능한가요?'])
    assert.equal(inquiry.plan([t], null).need, true, t);
});

test('v8 TC-08: 출력물 확정 정책 글 — 보드 값만 쓰고, 없으면 금액을 만들지 않음', () => {
  const p = inquiry.printPolicy({ sticker: 40000, print: 20000 });
  assert.match(p, /컵홀더 로고 스티커: 1,000장 단위 40,000원, 제작 기간 약 1주일/);
  assert.match(p, /남은 스티커는 요청하시면 전달해 드릴 수 있어요/);
  assert.match(p, /X배너: 1장당 20,000원/);
  assert.match(p, /케이터링 견적 공급가액 100만 원 이상이면 무료/);
  const none = inquiry.printPolicy({});
  assert.doesNotMatch(none, /40,000|20,000|X배너/);
  assert.match(none, /1,000장 단위, 제작 기간 약 1주일/);
});

test('v8 TC-08: 목적이 모호해도 출력물을 물으면 확정 정책을 먼저 안내하고 목적 질문', async () => {
  const r = await run({ messages: [U('차만 빌려서 행사하려는데 컵홀더 스티커도 되나요?')], script: [text('TYPE: unclear')] });
  assert.match(r.reply, /^출력물은 이렇게 안내드려요\./);
  assert.match(r.reply, /1,000장 단위[^\n]*제작 기간 약 1주일/);
  assert.match(r.reply, /어떤 목적으로 문의 주셨는지/);
  assert.equal(r.meta.printPolicy, true);
  // 출력물 말이 없으면 예전 그대로 목적 질문만
  const plain = await run({ messages: [U('회사 행사로 차량만 하루 렌탈하고 싶어요')], script: [text('TYPE: unclear')] });
  assert.equal(plain.reply, inquiry.ASK_PURPOSE.ko);
});

test('v8 TC-08: 목적 질문 뒤 모호 상태에서도 출력물 확정 정책을 모델에 넘김(담당자 확인으로만 넘기지 않게)', async () => {
  const q = inquiry.ASK_PURPOSE.ko;
  const conv = [U('차만 빌려서 저희 상품을 팔고 싶어요'), A(q), U('스티커 제작 기간은요?')];
  const r = await run({ messages: conv, state: { type: 'unclear' }, script: [text('TYPE: unclear'), text('컵홀더 로고 스티커는 제작 기간이 약 1주일이에요.')] });
  const sys = JSON.stringify(r.calls.model[1].system);
  assert.match(sys, /출력물 확정 정책/);
  assert.match(sys, /제작 기간 약 1주일/);
  assert.match(r.reply, /약 1주일/);
});

test('v8 TC-08: 판매·렌탈·밥차 상담에는 케이터링 현수막 무료 기준을 적용하지 않음(모호 상태는 케이터링 기준으로 밝혀 안내)', () => {
  const line = '좌·우 맞춤 현수막은 공급가액 100만 원 이상이면 무료예요.';
  for (const t of ['sales', 'rental_event', 'meal']) assert.equal(inquiry.stripCatering(line, t).hit, true, t);
  assert.equal(inquiry.stripCatering(line, 'unclear').hit, false);
  assert.match(inquiry.systemFor('sales'), /케이터링 견적 기준[^\n]*적용하지 않습니다/);
});

test('v8 TC-08: 케이터링 지식에 스티커 단가를 보드 값으로 채움', () => {
  const { knowledgeText } = require('../src/knowledge/knowledge.js');
  assert.match(knowledgeText({ fees: { print: 20000, sticker: 40000 } }), /컵홀더 로고 스티커 제작은 1,000장 단위 40,000원이고 제작 기간은 약 1주일/);
  assert.doesNotMatch(knowledgeText({ fees: {} }), /\{\{스티커\}\}/);
});

test('#267 렌탈 브랜딩·영상(12-14 확정): 랩핑 2주·현수막 2일·영상 되묻기·비용은 담당자 확인, 렌탈 상담에만', () => {
  const rental = inquiry.systemFor('rental_event');
  assert.match(rental, /랩핑: 차량 외관 전체를 디자인으로 감싸는 방식, 행사일 최소 2주 전까지 요청/);
  assert.match(rental, /현수막: 행사 2일 전까지도 제작 가능/);
  assert.match(rental, /단기 행사는 예산에 맞춰 현수막으로/);
  assert.match(rental, /실제 제작 가능 여부는 담당자가 확인/);
  assert.match(rental, /비교 자료는 담당 매니저가 안내해 드린다고만/);
  assert.match(rental, /브랜딩 위치 참고 예시 사진·스탠바이미\(영상 모니터\) 진행 예시 사진은 손님이 물으면 서버가 붙이니/);
  assert.match(rental, /스탠바이미 영상 출력 모니터를 별도로 보유/);
  assert.match(rental, /영상을 송출해 브랜딩하는 방식을 원하는지 한 번 되묻습니다/);
  assert.match(rental, /모니터 비용은 담당자가 조건을 확인해서 안내드려요/);
  assert.match(rental, /렌탈 조건.{0,40}짧게 요약해 확인/);
  assert.match(rental, /성수기\(3~5월·9~12월\) 1,000,000원부터/);   // 12-16 렌탈 비용
  assert.equal(inquiry.WRAP_RENTAL.bannerLeadDays, 2);
  for (const t of ['sales', 'meal']) assert.doesNotMatch(inquiry.systemFor(t), /스탠바이미|행사 2일 전까지/, t);
  assert.doesNotMatch(inquiry.CLOSED_SYSTEM('rental_personal'), /스탠바이미|행사 2일 전까지/);
  // 렌탈 답의 브랜딩·영상 문장은 케이터링 누출로 지워지지 않음
  const ans = '브랜딩은 랩핑과 현수막 두 가지가 있어요.\n현수막은 행사 2일 전까지도 제작이 가능해요. 단기 행사는 예산에 맞춰 현수막으로 진행하시는 경우가 많아요.\n네, 영상도 가능해요! 스탠바이미 영상 출력 모니터를 별도로 보유하고 있어요.';
  assert.deepEqual(inquiry.stripCatering(ans, 'rental_event'), { reply: ans, hit: false });
});

test('#267 스탠바이미는 케이터링 옵션 "모니터"와 같은 상품 — 지식에 연결, 금액은 보드 값', () => {
  const { knowledgeText } = require('../src/knowledge/knowledge.js');
  assert.match(knowledgeText({ fees: {} }), /'스탠바이미'·영상 출력 모니터를 원하면 '모니터' 옵션/);
});

test('#286 GPT 검수 R3: 렌탈 급건 현수막 문의는 대표번호·담당자 확인을 한 안내로(확약 없음) — 당일·1일 전·2일 전은 급건, 3일 전은 기존 안내', async () => {
  const day = (n) => { const d = new Date(Date.now() + 9 * 3600e3 + n * 86400e3); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`; };
  const first = '네, 브랜드 팝업 렌탈 문의 확인했어요. 행사 일자와 판매하실 제품을 알려 주시겠어요?';
  const model = '행사가 가까워 급하시겠네요. 현수막은 행사 2일 전까지 제작 가능하다고 안내드리고 있어서, 단기 행사는 현수막으로 진행하시는 경우가 많아요. 다만 이번 행사는 제작 기한이 가까워서 실제 제작 가능 여부는 담당자가 확인해서 안내드릴게요.\n\n팝업에서 판매하거나 홍보할 제품은 무엇인가요?';
  for (const n of [0, 1, 2, 3]) {
    const r = await run({ messages: [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요. 성수동이에요.'), A(first), U(`행사가 ${day(n)}인데 현수막 돼요?`)], state: { type: 'rental_event' }, script: [text(model)] });
    if (n === 3) {
      assert.doesNotMatch(r.reply, /1877|대표번호/, `${n}일 전`);
      assert.match(r.reply, /담당자가 확인해서 안내드릴게요/);
      continue;
    }
    const say = `${n}일 전: ${r.reply}`;
    assert.equal((r.reply.match(/1877-6901/g) || []).length, 1, say);
    assert.equal((r.reply.match(/담당자/g) || []).length, 1, say);   // 담당자 확인·대표번호가 한 안내로
    assert.match(r.reply, /대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 연락 주시면 담당자가/, say);
    assert.doesNotMatch(r.reply, /제작이 어려울 수 있어요|제작 가능합니다|제작해 드릴게요/, say);
    assert.doesNotMatch(r.reply, /2일 전까지/, say + ' — 평소 제작 기한이 급건 답 첫머리에 남지 않음(#289 관찰 1)');
    assert.match(r.reply, /판매하거나 홍보할 제품/, say);   // 남은 질문은 그대로
  }
});
