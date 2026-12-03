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

test('전달 약속 판정: 미래형·과거형 모두, 일반 안내 문장은 아님', () => {
  for (const s of ['바로 담당자에게 전달해 드릴게요.', '담당자에게 바로 전달할게요.', '담당자께 빠르게 전달드릴게요.', '담당자에게 알려 드릴게요.', '담당자에게 전달하겠습니다.', '담당자에게 전달했어요.']) {
    assert.equal(dropRelayPromise(s).trim(), '', s);
  }
  const keep = '연락처를 남겨 주시면 담당자가 확인해서 연락드릴게요.';
  assert.equal(dropRelayPromise(keep), keep);
});

for (const [name, state] of [['케이터링 경로', { type: 'catering' }], ['일반 문의 경로', { type: 'sales' }]]) {
  test(`${name}: 연락처·접수 없는 급한 연락 요청에 "담당자에게 전달해 드릴게요" 약속을 빼고 연락처를 받도록 안내`, async () => {
    const r = await run({ messages: URGENT, script: [text(SAID)], state });
    assert.doesNotMatch(r.reply, /전달해\s?드릴게요/);
    assert.match(r.reply, /1877-6901/);           // 전화 안내는 그대로
    assert.match(r.reply, /연락처/);              // 연락처를 남기는 쪽으로
    assert.equal(r.calls.sms.length, 0);
  });
}
