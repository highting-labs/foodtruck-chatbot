// test/relay-promise.test.js — 접수·알림이 없는 답의 "담당자에게 바로 전달해 드릴게요" 약속(12-03 테스터: 급한 연락 요청 6회 중 3회)
// 실제로 전달되는 것이 없으므로 그 약속을 빼고, 연락처가 없으면 연락처를 남기도록 안내한다. 가짜 번호·.test 주소만 씀.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const { dropRelayPromise } = require('../src/chat/lead-marks.js');
const handler = require('../api/chat.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const calls = { sms: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook' || u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: { messages, sessionId: 'relay-test-0001', page: 'test', state }, headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', calls };
}

const URGENT = [{ role: 'user', content: '급해요, 담당자 연락이 안 와요' }];
const SAID = '급하신 상황 확인했어요. 바로 담당자에게 전달해 드릴게요.\n\n급하시면 대표번호 **1877-6901**로 전화 주세요.';

// 12-03 테스터가 실제 모델에서 받은 약속 문장(1차 수정 뒤에도 남은 것 포함)
const PROMISES = [
  '바로 담당자에게 전달해 드릴게요.', '담당자에게 바로 전달할게요.', '담당자께 빠르게 전달드릴게요.', '담당자에게 알려 드릴게요.', '담당자에게 전달하겠습니다.', '담당자에게 전달했어요.',
  '담당자에게 우선 확인 요청을 전달해 드릴게요.', '바로 접수해서 담당자가 확인하고 연락드리게 하겠습니다.',
  '기존에 남겨 주신 내용도 담당자에게 함께 전달돼 있으니 이름이나 행사 내용을 다시 설명하지 않으셔도 돼요.',
  '급하신 상황은 꼭 전달해 두겠습니다.', '급한 사정은 담당자에게 전달되도록 기록해 두겠습니다.', '우선 확인할 수 있도록 전달해 드리겠습니다.',
];
test('전달 약속 판정: 표현이 달라도 약속은 빼고, 연락처를 받는 조건·요청 문장은 남김', () => {
  for (const s of PROMISES) assert.equal(dropRelayPromise(s).trim(), '', s);
  for (const keep of ['연락처를 남겨 주시면 담당자가 확인해서 연락드릴게요.', '성함과 연락처를 남겨 주시면 바로 접수해 드릴게요.', '담당자가 검토 후 연락드릴 수 있게 연락처를 아래에 남겨 주세요.', '영업시간은 평일 09~18시예요.']) {
    assert.equal(dropRelayPromise(keep), keep);
  }
});

for (const [name, state, said] of [
  ['케이터링 경로', { type: 'catering' }, SAID],
  ['케이터링 경로(다른 표현)', { type: 'catering' }, '불편을 드려 죄송해요. 상담 가능 시간은 평일 09~18시예요. 담당자에게 우선 확인 요청을 전달해 드릴게요.'],
  ['일반 문의 경로', { type: 'sales' }, SAID],
  ['일반 문의 경로(번호 없이 약속만)', { type: 'sales' }, '불편을 드려 죄송합니다. 급하신 상황은 꼭 전달해 두겠습니다. 문의 내용은 담당자가 확인해서 안내드리겠습니다.'],
]) {
  test(`${name}: 연락처·접수 없는 급한 연락 요청 — 약속은 빼고 대표번호와 연락처 안내를 꼭 붙임`, async () => {
    const r = await run({ messages: URGENT, script: [text(said)], state });
    for (const p of PROMISES) assert.ok(!r.reply.includes(p.replace(/\.$/, '')), p);
    assert.doesNotMatch(r.reply, /전달해\s?(드릴게요|두겠|드리겠)|전달되도록|연락드리게\s?하겠/);
    assert.equal((r.reply.match(/1877-6901/g) || []).length, 1);   // 대표번호는 한 번
    assert.match(r.reply, /연락처/);                               // 연락처를 남기는 쪽으로
    assert.equal(r.calls.sms.length, 0);
  });
}

test('렌탈 문의 다음 턴의 급한 연락 요청(분류 미정·연락처 칸 흐름): 대표번호를 붙이고 연락처 칸 문구는 맨 끝 그대로', async () => {
  const messages = [{ role: 'user', content: '푸드트럭 렌탈 문의드려요' }, { role: 'assistant', content: '네, 렌탈 문의 확인했어요. 행사 날짜와 장소를 알려 주시겠어요?' }, ...URGENT];
  const r = await run({ messages, script: [text('불편을 드려 죄송합니다. 급한 사정은 담당자에게 전달되도록 기록해 두겠습니다.')], state: { type: 'rental_event' } });
  assert.doesNotMatch(r.reply, /전달되도록|기록해\s?두겠/);
  assert.match(r.reply, /1877-6901/);
  assert.match(r.reply, /연락처/);
  assert.equal(r.calls.sms.length, 0);
});

test('분류 미정(unclear) 대화의 급한 연락 요청도 같은 기준(테스터 재현: 두 번호가 빠지던 흐름)', async () => {
  const messages = [{ role: 'user', content: '푸드트럭 렌탈 문의드려요' }, { role: 'assistant', content: '네, 어떤 행사에 쓰실지 알려 주시겠어요?' }, ...URGENT];
  const say = text('불편을 드려 죄송합니다. 급하신 상황은 꼭 전달해 두겠습니다.');
  const r = await run({ messages, script: [say, say, say], state: { type: 'unclear' } });
  assert.doesNotMatch(r.reply, /전달해\s?두겠/);
  assert.match(r.reply, /1877-6901/);
  assert.match(r.reply, /연락처/);
  assert.equal(r.calls.sms.length, 0);
});

test('급한 연락 요청이 아니면(견적만 급함) 대표번호를 새로 붙이지 않음', async () => {
  const r = await run({ messages: [{ role: 'user', content: '급하게 커피차 100인분 견적 부탁해요' }], script: [text('행사 장소 정확한 주소를 알려 주시겠어요?')], state: { type: 'catering' } });
  assert.doesNotMatch(r.reply, /1877-6901/);
});
