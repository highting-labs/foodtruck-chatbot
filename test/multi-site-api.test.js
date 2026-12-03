const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
  SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});

const handler = require('../api/chat.js');
const snapshot = require('../src/menu/menu-snapshot.json');
const rows = snapshot.rows;
const modelText = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
const user = (content) => ({ role: 'user', content });
const won = (n) => n.toLocaleString('ko-KR') + '원';

async function run(t, messages, { state, script = [modelText('담당자에게 문의해 주세요.')] } = {}) {
  const calls = { model: [], logs: [], leads: [] };
  const json = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.startsWith('https://sb.test/rest/v1/site_menus?')) return json(rows);
    if (url === 'https://api.anthropic.com/v1/messages') {
      calls.model.push(body);
      assert.ok(script.length);
      const next = script.shift();
      return json(typeof next === 'function' ? next(body) : next);
    }
    if (url === 'https://sb.test/rest/v1/rpc/chat_log_add') { calls.logs.push(body); return json({}); }
    if (url === 'https://slack.test/lead' || url === 'https://sheet.test/lead') { calls.leads.push(body); return json({}); }
    throw new Error(`예상하지 않은 외부 호출: ${url}`);
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  await handler({ method: 'POST', headers: {}, body: { messages, state, page: 'test', sessionId: 'test-multi-site' } }, res);
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}

test('다회 행사 API 예상 견적은 모델 호출 없이 제공, 연락처 이후 중요 거래처 접수',async(t)=>{
  const first=user('경기권 35곳에 커피차 보내고 싶은데 대략 견적 얼마예요?');
  const r=await run(t,[first]);
  assert.match(r.reply,/24,500,000원/);
  assert.match(r.reply,/부가세 별도/);
  assert.equal(r.calls.model.length,0);
  assert.equal(r.calls.leads.length,0);
  assert.equal(r.card,'ask');
  assert.equal(r.cardKind,'inquiry');
  assert.equal(r.state.cond,undefined);
  const phone='010-0000-0299';
  const r2=await run(t,[first,{role:'assistant',content:r.reply},user('연락받을 곳: '+phone)],{state:r.state});
  assert.match(r2.reply,/24,500,000원/);
  const slack=r2.calls.leads.find(c=>c.text);
  const sheet=r2.calls.leads.find(c=>c.note);
  assert.match(slack.text,/중요 거래처/);
  assert.match(slack.text,/공급가액 24,500,000원/);
  assert.match(sheet.quote,/공급가액 24,500,000원/);
  assert.equal(r2.state.snap.type,'multi_site');
  assert.equal(r2.state.snap.total,'24500000');
  assert.equal(r2.calls.model.length,0);
  assert.equal(r2.state.cond,undefined);
});

test('다회 접수 후 가스 제한 변경: 총액 유지·고객 안내·중요 거래처 Slack/시트 갱신',async(t)=>{
  const first=user('경기권 35곳에 커피차 견적 요청합니다');
  const contact=user('연락받을 곳: 010-0000-0299');
  const initial=await run(t,[first,contact]);
  assert.equal(initial.state.snap.total,'24500000');
  const restriction=user('5곳은 가스 사용 불가입니다');
  const r=await run(t,[first,contact,{role:'assistant',content:initial.reply},restriction],{state:initial.state});
  assert.match(r.reply,/메뉴에 제한/);
  assert.match(r.reply,/24,500,000원/);
  assert.equal(r.state.snap.gas,'no');
  assert.equal(r.state.snap.total,'24500000');
  assert.match(r.calls.leads.find(c=>c.text).text,/중요 거래처/);
  assert.match(r.calls.leads.find(c=>c.text).text,/가스 사용 불가/);
  assert.match(r.calls.leads.find(c=>c.note).note,/가스 사용 불가/);
  const again=await run(t,[first,contact,{role:'assistant',content:initial.reply},restriction,{role:'assistant',content:r.reply},user('5곳은 가스 사용 불가입니다')],{state:r.state});
  assert.equal(again.calls.leads.length,0);
  assert.equal(again.state.snap.gas,'no');
  const updated=await run(t,[first,contact,{role:'assistant',content:initial.reply},restriction,{role:'assistant',content:r.reply},user('10곳은 가스 사용 불가입니다')],{state:r.state});
  assert.equal(updated.state.snap.total,'24500000');
  assert.match(updated.calls.leads.find(c=>c.text).text,/10곳은 가스 사용 불가/);
  const release=await run(t,[first,contact,{role:'assistant',content:initial.reply},restriction,{role:'assistant',content:r.reply},user('모든 장소 가스 사용 가능해요')],{state:r.state});
  assert.equal(release.state.snap.gas,'yes');
  assert.doesNotMatch(release.reply,/메뉴에 제한/);
  assert.match(release.calls.leads.find(c=>c.note).note,/전체 장소 가스 사용 가능/);
});
