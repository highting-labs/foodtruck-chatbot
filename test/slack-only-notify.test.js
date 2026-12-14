// 간편 견적 접수: 외부 호출 없이 Slack 전용 기본 동작 검증
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, { RL_OFF: '1', SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', KAKAO_PFID: 'pf', KAKAO_TEMPLATE_ID: 'template' });
delete process.env.LEAD_SMS_ENABLED;
const handler = require('../api/notify.js');
test('간편 견적: Slack 성공/실패/미설정에서 SOLAPI 호출 없음', async () => {
  const original = global.fetch;
  try {
    for (const mode of ['ok', 'fail', 'missing']) {
      if (mode === 'missing') delete process.env.SLACK_WEBHOOK_LEAD; else process.env.SLACK_WEBHOOK_LEAD = 'https://slack.test/lead';
      const calls = [];
      global.fetch = async (url, opt = {}) => {
        calls.push({ url: String(url), body: opt.body });
        const u = String(url);
        if (!['https://slack.test/lead','https://slack.test/quote','https://sheet.test/hook'].includes(u)) throw new Error('unexpected URL: ' + u);
        const status = u === 'https://slack.test/lead' && mode === 'fail' ? 500 : 200;
        return { ok: status === 200, status, json: async () => ({}), text: async () => '' };
      };
      const res = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
      await handler({ method: 'POST', headers: {}, body: { message: '테스트 견적 800,000원 / 연락처 010-5555-0199', vars: { 연락처: '010-5555-0199' } } }, res);
      assert.equal(calls.filter(c => c.url.includes('solapi')).length, 0);
      assert.equal(calls.filter(c => c.url === 'https://sheet.test/hook').length, 1);
      assert.equal(calls.filter(c => c.url === 'https://slack.test/lead').length, mode === 'missing' ? 0 : 1);
      if (mode === 'ok') { assert.equal(res.code, 200); assert.equal(res.body.channel, 'slack'); }
      // 접수 알림 실패는 Slack 장애 채널로 보내지 않음(#287 — 정기 점검이 건수 요약)
      else { assert.equal(res.code, 502); assert.equal(res.body.ok, false); assert.equal(calls.filter(c => c.url === 'https://slack.test/quote').length, 0); }
    }
  } finally { global.fetch = original; }
});
