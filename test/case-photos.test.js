// test/case-photos.test.js — 진행 사례 사진(이슈 #134 실내부스, #135 랩핑 차량)
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다. 연락처는 가짜 번호만.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
delete process.env.POPUP_MANAGERS; delete process.env.POPUP_BROCHURE_URL;
const handler = require('../api/chat.js');
const { WRAP_CASE_MARK, INDOOR_CASE_MARK } = require('../src/chat/case-photos.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'c' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) return json(200, { statusCode: '2000' });
    if (u === 'https://sheet.test/hook') return json(200, {});
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'case-photo-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-0000-0134';
const SET4 = '간편세트(커피음료 4종)';
const CALC = (extra = {}) => tool('calculate_quote', Object.assign({ items: [{ name: SET4, servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }, extra));
const imgs = (s, kind) => (s.match(new RegExp(`/images/cases/${kind}-\\d+-chat\\.jpg`, 'g')) || []).length;

test('#134: 실내부스가 들어간 첫 견적에 실내 사례 사진 2장이 한 번 붙고, 다음 답에는 다시 붙지 않음', async () => {
  const first = await run({ messages: [U(`12월 24일 강남구 회사 로비에서 실내 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.ok(first.reply.includes(INDOOR_CASE_MARK), first.reply);
  assert.equal(imgs(first.reply, 'indoor'), 2);
  assert.equal(first.meta.indoorCase, true);
  const again = await run({ messages: [U(`12월 24일 강남구 회사 로비에서 실내 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`), A(first.reply), U('시작은 15시로 바꿀게요')], state: { type: 'catering' },
    script: [CALC({ startTime: '15:00' }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.equal(imgs(again.reply, 'indoor'), 0, again.reply);
});

test('#134: 야외 행사 견적에는 실내 사례 사진이 없고, 모델이 사진 주소를 직접 써도 뺌', async () => {
  const r = await run({ messages: [U(`12월 24일 강남구 회사 앞마당 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 760,000원** (확정 전 예상 금액)\n![실내](/images/cases/indoor-01-chat.jpg)')] });
  assert.equal(imgs(r.reply, 'indoor'), 0, r.reply);
  assert.ok(!r.reply.includes(INDOOR_CASE_MARK));
  assert.equal(r.meta.casePhotoStrip, true);
});

test('#134: 견적 전이라도 손님이 실내부스 사례 사진을 보여 달라고 하면 붙임', async () => {
  const r = await run({ messages: [U('실내부스로 하면 어떤 모습인지 사진 볼 수 있을까요?')], state: { type: 'catering' },
    script: [text('실내에서는 트럭은 밖에 두고 실내 부스로 운영해요.')] });
  assert.equal(imgs(r.reply, 'indoor'), 2, r.reply);
});

test('#135: 기업 렌탈 상담에서 랩핑을 처음 말하면 랩핑 사례 사진 2장(연락처 칸 안내보다 위), 영어 손님에게는 없음', async () => {
  const r = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?')], state: { type: 'rental_event' },
    script: [text('네, 랩핑을 원하시면 랩핑 비용이 따로 들어요. 행사 날짜와 장소를 알려 주시겠어요?')] });
  assert.ok(r.reply.includes(WRAP_CASE_MARK), r.reply);
  assert.equal(imgs(r.reply, 'wrap'), 2);
  const card = r.reply.indexOf('연락처(휴대폰');
  if (card >= 0) assert.ok(r.reply.indexOf(WRAP_CASE_MARK) < card);
  // 이미 보여 준 대화에서 랩핑 이야기만 이어 가면 다시 붙이지 않음, 사례를 보여 달라고 하면 다시
  const more = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?'), A(r.reply), U('랩핑은 2주 전에 말하면 되죠?')], state: { type: 'rental_event' },
    script: [text('네, 랩핑은 최소 2주 전에 연락 주시면 돼요.')] });
  assert.equal(imgs(more.reply, 'wrap'), 0, more.reply);
  const ask = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?'), A(r.reply), U('다른 사례 사진도 볼 수 있나요?')], state: { type: 'rental_event' },
    script: [text('블로그에서 더 많은 사례를 보실 수 있어요.')] });
  assert.equal(imgs(ask.reply, 'wrap'), 2, ask.reply);
  const en = await run({ messages: [U('We want to rent a food truck for our brand pop-up. Can you wrap the truck?')], state: { type: 'rental_event' },
    script: [text('Yes, wrapping is available at an extra cost.')] });
  assert.equal(imgs(en.reply, 'wrap'), 0, en.reply);
});

test('사례 사진 파일: 채팅·확대용이 모두 있고, 파일 이름에 고객사 이름이 없고, 촬영 정보(EXIF)가 없음', () => {
  const dir = path.join(__dirname, '..', 'images', 'cases');
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['indoor-01-chat.jpg', 'indoor-01-zoom.jpg', 'indoor-02-chat.jpg', 'indoor-02-zoom.jpg', 'wrap-01-chat.jpg', 'wrap-01-zoom.jpg', 'wrap-02-chat.jpg', 'wrap-02-zoom.jpg']);
  for (const f of files) {
    const b = fs.readFileSync(path.join(dir, f));
    assert.ok(!b.includes(Buffer.from('Exif')), f);
    assert.ok(b.length < 600 * 1024, f);
  }
});
