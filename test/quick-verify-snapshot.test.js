// test/quick-verify-snapshot.test.js — 메뉴판 DB 장애 때 간편 견적(이슈 #248): 저장본 가격으로 계산하되 담당자 확인 표시
// 새 프로세스에서 돌아야 메뉴판 캐시가 비어 있음(파일 분리 이유). 바깥 서비스는 모두 가짜.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, { RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead' });
delete process.env.LEAD_SMS_ENABLED; delete process.env.SHEET_WEBHOOK_URL;
const handler = require('../api/notify.js');
const snap = require('../src/menu/menu-snapshot.json').rows;

test('#248 메뉴판 DB 장애: 저장본 가격으로 계산하고 "저장본 가격 기준, 담당자 확인" 표시', async () => {
  const slack = [];
  const original = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url);
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
    if (u.includes('/rpc/chat_log_add')) return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    if (u === 'https://slack.test/lead') { slack.push(JSON.parse(opt.body).text); return { ok: true, status: 200, json: async () => ({}), text: async () => '' }; }
    throw new Error('시험이 모르는 주소: ' + u);
  };
  const basic = snap.find((r) => r.type === 'menu' && /^베이직세트/.test(r.name)).name;
  const res = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
  try {
    await handler({ method: 'POST', headers: {}, body: { quick: { kind: 'quote', sid: 'quick-test-0003', contact: { name: '시험회사', phone: '010-0000-0008' }, items: [{ name: basic, qty: 300 }], region: '', loc: '확정', elecOk: true, startH: 12, endH: 15, sides: {}, claimedSubtotal: 1 } } }, res);
  } finally { global.fetch = original; }
  assert.equal(res.code, 200);
  assert.equal(res.body.verify, 'review');   // 저장본 가격은 확정 금액 아님
  assert.match(slack[0], /검토 필요: .*메뉴판 DB 연결 실패 — 저장본 가격 기준/);
  assert.match(slack[0], /확정 아님/);
  assert.equal(res.body.channels.sheet, 'skip');
});
