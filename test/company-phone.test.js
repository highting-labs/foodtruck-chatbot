// test/company-phone.test.js — 대표번호 공통 설정(이슈 #182): "모바일 / 기존" 두 번호로 통일, 모바일 번호는 확정값 고정,
// 기존 노출 조건 유지, 회사 번호를 손님 연락처로 받지 않음. COMPANY_MOBILE은 더 이상 쓰지 않음. 확정 공개 번호(010-2482-6901 / 1877-6901, 12-14)는 기본값 시험
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const cc = require('../src/config/company-contact.js');
const { ownContacts, vetContact } = require('../src/inquiry/contact.js');
const { withUrgentEventGuidance } = require('../src/utils/urgent-event.js');
const { limitMessage } = require('../src/utils/rate-limit.js');
const { LEAD_FAIL } = require('../src/chat/lead-marks.js');
const { knowledgeText } = require('../src/knowledge/knowledge.js');
const handler = require('../api/chat.js');
const BOTH = '010-2482-6901 / 1877-6901';

test('#182 공통 설정: 모바일 / 기존 순서, 설정이 없거나 틀리면 확정 기본 모바일 번호(12-14)', () => {
  assert.equal(cc.PHONE_TEXT, BOTH);
  const DEFAULT = '010-2482-6901 / 1877-6901';
  assert.equal(cc.phoneText({}), DEFAULT);
  assert.equal(cc.phoneText({ COMPANY_MOBILE: '010-1234' }), DEFAULT);
  assert.equal(cc.phoneText({ COMPANY_MOBILE: '02-123-4567' }), DEFAULT);
  // 12-14: COMPANY_MOBILE은 더 이상 쓰지 않음 — 형식이 맞는 다른 번호(매니저 번호 포함)도 손님에게 안내하지 않음
  assert.equal(cc.phoneText({ COMPANY_MOBILE: '010-0000-0911' }), DEFAULT);
  assert.equal(cc.isCompanyPhone('010-0000-0911', { COMPANY_MOBILE: '010-0000-0911' }), false);
  assert.equal(cc.phoneText({ POPUP_MANAGERS: '테스트=010-2482-6901' }), DEFAULT);   // 매니저 번호와 같아도 숨기지 않음(12-14 확정)
  for (const v of ['010-2482-6901', '01024826901', '+82 10-2482-6901', '1877-6901', '18776901']) assert.equal(cc.isCompanyPhone(v), true, v);
  assert.equal(cc.isCompanyPhone('010-5555-0101'), false);
  assert.equal(cc.isCompanyPhone('010-0000-6901', {}), false);   // 다른 번호는 회사 번호가 아님
  for (const v of ['010-2482-6901', '01024826901', '+82 10-2482-6901']) assert.equal(cc.isCompanyPhone(v, {}), true, v);   // 기본 모바일 대표번호
});

test('#182 안내 문구: 급건·호출 제한·접수 실패·지식(전화 요청·개인정보·연락처 안내) 모두 두 번호', async () => {
  assert.ok(withUrgentEventGuidance('', false).includes(`**${BOTH}**`));
  assert.ok(withUrgentEventGuidance('', true).includes(BOTH));
  assert.ok(limitMessage('min').includes(BOTH) && limitMessage('all').includes(BOTH));
  assert.ok(LEAD_FAIL.ko.includes(BOTH) && LEAD_FAIL.en.includes(BOTH));
  const k = String(await knowledgeText());
  assert.match(k, /대표번호\(010-2482-6901 \/ 1877-6901\)는 손님이 전화·통화를 원하거나/);
  assert.match(k, /전화번호 → 대표번호 010-2482-6901 \/ 1877-6901/);
  assert.doesNotMatch(k, /\$\{PHONE_TEXT\}/);
  assert.equal((k.match(/1877-6901/g) || []).length, (k.match(/010-2482-6901 \/ 1877-6901/g) || []).length);   // 기존 번호만 따로 나오는 곳 없음
  // 모델이 모바일 번호만 쓴 문장도 빼고 정해진 급건 안내를 한 번만(번호가 두 번 보이지 않게)
  const u = withUrgentEventGuidance('네, 확인했어요. 급하시면 010-2482-6901로 전화 주세요.', false);
  assert.equal((u.match(/010-2482-6901/g) || []).length, 1);
  assert.match(u, /^네, 확인했어요\.\n\n가까운 일정이라/);
});

test('#182 손님 연락처 판정: 회사 번호는 손님 번호로 받지 않음', () => {
  const own = ownContacts([{ role: 'user', content: '010-2482-6901로 전화했는데 안 받으시네요. 제 번호는 010-5555-0101이에요. 1877-6901도 통화중이었어요' }]);
  assert.deepEqual(own.phones, ['010-5555-0101']);
  assert.deepEqual(own.others, []);
  assert.equal(vetContact({ phone: '010-2482-6901' }, [{ role: 'user', content: '010-2482-6901로 연락했어요' }]).status, 'need_contact');
  assert.equal(vetContact({ phone: '010-5555-0101' }, [{ role: 'user', content: '제 번호 010-5555-0101' }]).status, null);
});

// ── 대화 경로: 노출 조건 유지(전화를 원할 때만), 회사 번호만 말한 손님은 자동 접수하지 않음 ──
const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script }) {
  const calls = { sms: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook' || u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: { messages, sessionId: 'phone-test-0001', page: 'test', state: { type: 'catering' } }, headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', calls };
}
test('#182 노출 조건 유지: 전화를 원하지 않은 답에 붙은 대표번호(두 번호 모두)는 빼고, 전화를 원하면 둠', async () => {
  const say = `인원과 날짜를 알려 주세요. 대표번호 ${BOTH}로도 문의하실 수 있어요.`;
  const off = await run({ messages: [{ role: 'user', content: '커피차 견적 받고 싶어요' }], script: [text(say)] });
  assert.doesNotMatch(off.reply, /010-2482-6901|1877-6901/);
  assert.match(off.reply, /인원과 날짜를 알려 주세요/);
  const mob = await run({ messages: [{ role: 'user', content: '커피차 견적 받고 싶어요' }], script: [text('인원과 날짜를 알려 주세요. 급하시면 010-2482-6901로 연락 주세요.')] });
  assert.doesNotMatch(mob.reply, /010-2482-6901/);
  const on = await run({ messages: [{ role: 'user', content: '전화로 상담하고 싶어요. 번호 알려 주세요' }], script: [text(`대표번호 ${BOTH}로 전화 주세요.`)] });
  assert.ok(on.reply.includes(BOTH));
});
test('#182 손님이 회사 번호만 말하면 연락처로 접수하지 않음', async () => {
  const r = await run({ messages: [{ role: 'user', content: '010-2482-6901 이 번호가 대표번호 맞나요?' }], script: [text('네, 맞아요.')] });
  assert.equal(r.calls.sms.length, 0);
});

test('#182 간편 견적 화면: /api/menu가 대표번호를 함께 주고, 화면 기본값은 확정 번호', async () => {
  const menu = require('../api/menu.js');
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' });
  const res = { body: null, code: 0, setHeader() {}, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  try { await menu({}, res); } finally { global.fetch = realFetch; }
  assert.equal(res.body.phone, BOTH);
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /COMPANY_PHONE=d\.phone/);
  assert.match(html, /COMPANY_PHONE='010-2482-6901 \/ 1877-6901'/);   // 기본값은 확정 공개 번호(서버 값으로 덮어씀)
});

test('대표번호 안내: 지시문을 옮긴 3인칭 설명("손님이 먼저 전화를 원하셨으니…")은 빼고 번호는 남김(12-03 미리보기 재현)', async () => {
  const said = `손님이 먼저 전화를 원하셨으니 대표번호를 알려 드릴게요.\n\n📞 **010-2482-6901** / **1877-6901** (푸드트럭하우스)\n\n영업시간은 평일 09~18시예요.`;
  const r = await run({ messages: [{ role: 'user', content: '전화로 상담하고 싶어요. 대표번호 알려 주세요' }], script: [text(said)] });
  assert.doesNotMatch(r.reply, /손님이/);
  // #247 GPT 검수: 이름표 없는 번호 나열은 서버의 대표번호 한 문장으로 바꿈(문구 통일·한 번만)
  assert.doesNotMatch(r.reply, /📞/);
  assert.match(r.reply, /대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주시면 돼요\./);
  assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);
  assert.match(r.reply, /영업시간은 평일 09~18시예요/);
  // 이유 설명이 아닌 평범한 문장은 그대로
  const keep = await run({ messages: [{ role: 'user', content: '전화번호 알려 주세요' }], script: [text(`대표번호는 ${BOTH}예요. 손님이 말씀하신 시간에 맞춰 연락드릴게요.`)] });
  assert.match(keep.reply, /손님이 말씀하신 시간에 맞춰/);
});

// ── #247 GPT 검수: 번호 정규화·대표번호 문구 통일·번호 요청 판정 ──
test('#247 번호 모양 정규화: 하이픈·공백·점·괄호·+82 국제 형식을 국내 숫자열로', () => {
  for (const v of ['010-2482-6901', '010 2482 6901', '010.2482.6901', '(010) 2482-6901', '+82 10-2482-6901', '+82 (0)10 2482 6901', '+821024826901', '01024826901'])
    assert.deepEqual(cc.phoneDigits(`번호는 ${v}예요`), ['01024826901'], v);
  assert.deepEqual(cc.phoneDigits('대표번호 1877 6901'), ['18776901']);
  assert.deepEqual(cc.phoneDigits('합계 1,750,000원, 35곳'), []);
  assert.equal(cc.isCompanyPhone('+82 10 2482 6901'), true);
});
test('12-14 후속: 짧은 번호 요청("대표번호요")도 번호 요청 — 서버 문장으로 한 번, 손님 서술·오탐은 아님', async () => {
  const { PHONE_ASKED } = require('../src/chat/contact-card.js');
  for (const q of ['대표번호요', '대표번호?', '대표 번호 알려줘', '연락처요', '회사 번호', '네. 대표번호요', '전화번호요']) assert.equal(PHONE_ASKED(q), true, q);
  for (const q of ['대표번호로 연락드릴게요', '대표 메뉴가 뭐예요?', '연락처는 안 알려 주셔도 돼요', '제 연락처 남길게요', '번호 필요 없어요']) assert.equal(PHONE_ASKED(q), false, q);
  const r = await run({ messages: [{ role: 'user', content: '대표번호요' }], script: [text('푸드트럭하우스로 연락 주시면 됩니다.')] });
  assert.match(r.reply, /대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주시면 돼요\./);
  assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);
  const no = await run({ messages: [{ role: 'user', content: '커피차 견적 받고 싶어요' }], script: [text('날짜를 알려 주세요. 대표번호 1877-6901로 문의하세요.')] });
  assert.doesNotMatch(no.reply, /1877|010-2482/);   // 번호를 묻지 않은 일반 상담은 기존대로 지움
});
test('#247 번호 요청 판정: 실제 요청(한국어·영어)만 — 번호를 말하거나 주는 말·거절은 아님', () => {
  const { PHONE_ASKED } = require('../src/chat/contact-card.js');
  for (const s of ['회사 전화번호 알려 주세요', '대표번호가 어떻게 되나요?', '제가 직접 통화하고 싶어요', '전화 상담 가능할까요?', '고객센터 번호 있나요?', '급해서 빨리 연락 주세요',
    "What's your phone number?", 'Can I call you?', "I'd like to call instead", 'Please share your contact number', 'It is urgent, I need to call someone'])
    assert.equal(PHONE_ASKED(s), true, s);
  for (const s of ['제 전화번호는 010-5555-0123이에요', '전화번호 남길게요', '전화번호는 안 알려 주셔도 돼요', '통화는 필요 없어요', '통화 가능한 시간은 오후예요', '제 번호 알려 드릴게요',
    'My phone number is 010-5555-0123', "I don't need your phone number", 'No need to call me'])
    assert.equal(PHONE_ASKED(s), false, s);
});
test('#247 대표번호 문구 통일: 이름표 있는 첫 문장만 두고, 이름표 없는 나열·중복은 서버 한 문장으로', () => {
  const line = cc.phoneLine(false);
  assert.equal(line, `대표번호 **${BOTH}**로 전화 주시면 돼요.`);
  assert.equal(cc.phoneLine(true), `You can call our main number **${BOTH}**.`);
  // 이름표 없는 나열 → 요청이 있었으면 서버 문장 한 번
  assert.equal(cc.unifyPhone('개인 연락처는 안내하지 않아요.\n- 010-2482-6901\n- 1877-6901', { allowed: true }), `개인 연락처는 안내하지 않아요.\n\n${line}`);
  // 요청이 없었으면 나열만 뺌
  assert.equal(cc.unifyPhone('일정 알려 주세요. 1877-6901', { allowed: false }), '일정 알려 주세요.');
  // 이름표 있는 안내가 두 번이면 첫 문장만
  assert.equal(cc.unifyPhone(`대표번호는 ${BOTH}예요. 급하시면 대표번호 **${BOTH}**로 전화 주세요.`, { allowed: true }), `대표번호는 ${BOTH}예요.`);
  // 영어 손님
  assert.equal(cc.unifyPhone('Call 1877-6901.', { allowed: true, english: true }), `You can call our main number **${BOTH}**.`);
});
test('#247 영어 번호 요청: 모델이 쓴 대표번호를 지우지 않고 서버 문장으로 한 번(미리보기: 번호 없이 영업시간만 답함)', async () => {
  const r = await run({ messages: [{ role: 'user', content: "Hi, what's your phone number? I'd like to call." }], script: [text('You can reach us at 1877-6901. Our business hours are weekdays 9:00 to 18:00.')] });
  assert.match(r.reply, /You can call our main number \*\*010-2482-6901 \/ 1877-6901\*\*\./);
  assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);
  // 번호를 청했는데 모델이 번호를 빼고 답하면 서버 문장을 한 번 붙임(미리보기 재현)
  const miss = await run({ messages: [{ role: 'user', content: "Hi, what's your phone number? I'd like to call." }], script: [text('Our hours are weekdays 9:00 to 18:00.')] });
  assert.match(miss.reply, /^Our hours are weekdays 9:00 to 18:00\.\n\nYou can call our main number \*\*010-2482-6901 \/ 1877-6901\*\*\.$/);
  const ko = await run({ messages: [{ role: 'user', content: '회사 전화번호 알려 주세요' }], script: [text('영업시간은 평일 09~18시예요.')] });
  assert.equal((ko.reply.match(/대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주시면 돼요\./g) || []).length, 1);
  const no = await run({ messages: [{ role: 'user', content: 'Thanks, that is all for now.' }], script: [text('Thank you! You can also call 1877-6901.')] });
  assert.doesNotMatch(no.reply, /1877-6901/);   // 묻지 않은 영어 대화에는 붙이지 않음(기존 정책)
});
test('#247 기존 안내 유지: 접수 실패·호출 제한·급건 행사·급한 연락 안내 문구는 서버 허용 표시가 있으면 그대로 지나감', () => {
  for (const t of [LEAD_FAIL.ko, LEAD_FAIL.en, limitMessage('min'), limitMessage('day'), withUrgentEventGuidance('견적 안내드려요.', false)]) {
    assert.equal(cc.unifyPhone(t, { allowed: true }), t, t.slice(0, 30));
    assert.doesNotMatch(cc.unifyPhone(t, { allowed: false }), /1877-6901/, t.slice(0, 30));   // 문구 모양만으로 예외를 추정하지 않음
  }
  const { fixNoLeadReply } = require('../src/chat/lead-marks.js');
  const fx = fixNoLeadReply('확인해 볼게요.', { urgent: true, hasContact: false });
  assert.match(fx.reply, /급하시면 대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주세요\./);
  assert.equal(cc.unifyPhone(fx.reply, { allowed: true }), fx.reply);
});

// ── #247 GPT 최종 검수: 허용 조건이 false면 대표번호를 남기지도 새로 만들지도 않음 ──
test('#247 허용 안 됨: 이름표 있는 대표번호 문장도 빼고, 번호만 있던 답은 연락처 접수 안내로(번호 새로 만들지 않음)', () => {
  assert.equal(cc.unifyPhone('행사 날짜를 알려 주세요. 대표번호 1877-6901로 문의하세요.', { allowed: false, asked: false, env: {} }), '행사 날짜를 알려 주세요.');
  const only = cc.unifyPhone('1877-6901', { allowed: false, asked: false, env: {} });
  assert.doesNotMatch(only, /1877|대표번호/);
  assert.match(only, /연락처.*남겨 주시면/);
  assert.doesNotMatch(cc.unifyPhone('Call 1877-6901', { allowed: false, english: true, env: {} }), /1877/);
  assert.equal(cc.unifyPhone('일정 알려 주세요.', { allowed: false, asked: true, env: {} }), '일정 알려 주세요.');   // 허용 없이 asked만으로는 붙이지 않음
});
test('#247 번호 모양: + 없는 82 국제 형식(가짜 번호)도 국내 숫자열로, 금액·긴 숫자는 번호로 보지 않음', () => {
  for (const v of ['82-10-0000-0002', '82 10 0000 0002', '821000000002', '82.10.0000.0002'])
    assert.deepEqual(cc.phoneDigits(`번호는 ${v}예요`), ['01000000002'], v);
  assert.deepEqual(cc.phoneDigits('합계 8,210,000원, 1,821,000,000원'), []);
  assert.deepEqual(cc.phoneDigits('주문번호 3821000000002'), []);
  assert.equal(cc.isCompanyPhone('82-10-2482-6901'), true);
});
test('#247 서버가 확인한 예외만 대표번호 허용: 대화 길이 초과·급건 행사·호출 제한', async () => {
  const many = [];
  for (let i = 0; i < 41; i++) many.push({ role: 'user', content: `질문 ${i}` }, { role: 'assistant', content: '네.' });
  many.pop();
  const turns = await run({ messages: many, script: [] });
  assert.match(turns.reply, /대화가 길어져서/);
  assert.equal((turns.reply.match(/1877-6901/g) || []).length, 1);
  // 급건 행사(내일): 서버 안내의 대표번호는 남음
  const tmr = new Date(Date.now() + 9 * 3600e3 + 24 * 3600e3).toISOString().slice(5, 10).replace('-', '월 ').replace(/^0/, '').replace(/ 0/, ' ') + '일';
  const urgent = await run({ messages: [{ role: 'user', content: `${tmr} 강남에서 커피차 200잔 견적 부탁드려요` }], script: [text('인원과 장소 확인했어요.')] });
  assert.match(urgent.reply, /1877-6901/);
  // 호출 제한: limitMessage의 대표번호는 남음
  const rl = require('../src/utils/rate-limit.js');
  const keep = { off: process.env.RL_OFF, min: rl.LIMITS.chat.perMin };
  delete process.env.RL_OFF; rl.LIMITS.chat.perMin = -1;
  try {
    const lim = await run({ messages: [{ role: 'user', content: '커피차 견적 받고 싶어요' }], script: [] });
    assert.match(lim.reply, /너무 빠르게/);
    assert.match(lim.reply, /1877-6901/);
  } finally { process.env.RL_OFF = keep.off; rl.LIMITS.chat.perMin = keep.min; }
});

test('12-15 옛 대표번호 재노출 방지: 이전 대화의 옛 010 대표번호(매니저·회사 번호 아님)를 모델이 다시 옮겨도 손님에게 나가지 않음, 손님이 남긴 번호 되읽기는 유지', async () => {
  const OLD = '010-0000-0911';
  const old = `대표번호 ${OLD} / 1877-6901로 전화 주시면 돼요.`;
  assert.doesNotMatch(cc.dropStaleCompanyPhone(`일정 알려 주세요. ${old}`), /0911/);
  assert.equal(cc.dropStaleCompanyPhone('남겨 주신 010-5555-0101로 연락드릴게요.'), '남겨 주신 010-5555-0101로 연락드릴게요.');   // 이름표 없는 손님 번호는 그대로
  assert.equal(cc.dropStaleCompanyPhone(`대표번호 ${BOTH}로 전화 주시면 돼요.`), `대표번호 ${BOTH}로 전화 주시면 돼요.`);
  const r = await run({ messages: [{ role: 'user', content: '전화로 상담하고 싶어요' }, { role: 'assistant', content: old }, { role: 'user', content: '그 번호 다시 알려 주세요' }], script: [text(old)] });
  assert.doesNotMatch(r.reply, /0911/);
  assert.match(r.reply, /대표번호 \*\*010-2482-6901 \/ 1877-6901\*\*로 전화 주시면 돼요\./);
  assert.doesNotMatch(JSON.stringify(r.calls.model[0].messages), /0911/);   // 모델에 보내는 이전 대화에서도 뺌
  const mine = await run({ messages: [{ role: 'user', content: '제 번호는 010-5555-0101이에요' }], script: [text('남겨 주신 010-5555-0101로 연락드릴게요.')] });
  assert.match(mine.reply, /010-5555-0101/);
});
