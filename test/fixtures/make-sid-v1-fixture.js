// test/fixtures/make-sid-v1-fixture.js — 배포 전 서버(상담 id 계약 v1)가 남긴 값을 그대로 떠 두는 도구(#279 전환 시험용)
// 사용: node test/fixtures/make-sid-v1-fixture.js <배포 전 코드 폴더> <chat|quick> <출력 json>
//   배포 전 코드 폴더 = 출시 후보 커밋을 내보낸 폴더(git archive 등). 바깥 서비스는 전부 가짜, 번호는 가짜(010-0000-xxxx).
// 인자 없이 불리면(node --test가 test/ 아래 파일을 훑을 때) 아무것도 하지 않음(맨 아래)

const NOW = Date.UTC(2026, 11, 3, 3);
const CHAT_SID = 'aaaaaaaa-2790-4000-8000-000000000001';
const QUICK_SID = 'quick-aaaaaaaa-2790-4000-8000-000000000002';
const PHONE = '010-0000-0199';
const ENV = {
  chat: {
    ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
    LEAD_SMS_ENABLED: 'false', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
    SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
  },
  quick: {
    RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key',
    SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(64), BOARD_URL: 'https://board.test',
  },
};
const UNSET = ['SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'STAFF_NOTIFY', 'RECEIPT_SECRET'];

// 가짜 바깥 서비스 — 시험(test/session-id.test.js)도 같은 것을 씀
// notices: 문자 선점 기록(가짜 staff_notices) — 여러 요청이 같은 DB를 보는 경우 넘겨서 같이 씀
function fakeWorld(rows, script = [], notices = new Map()) {
  const calls = { sms: [], board: [], rows: [], notices: [] };
  const json = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value, text: async () => JSON.stringify(value) });
  const fetch = async (url, opts = {}) => {
    const u = String(url), body = opts.body ? JSON.parse(opts.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!script.length) throw new Error('모델 응답 큐 비었음'); return json(script.shift()); }
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (u.includes('/rpc/capacity_check')) return json({}, 503);
    if (u.includes('/rpc/chat_log_add')) { calls.board.push(...body.p_rows.map((x) => x.session_id)); calls.rows.push(...body.p_rows); return json({}); }
    if (u.includes('/rpc/staff_notice_claim')) return json(body.p_rows.map((r) => {
      calls.notices.push({ notice_key: r.notice_key, session_id: r.session_id });
      if (notices.has(r.notice_key)) return { notice_key: r.notice_key, claimed: false, accept_state: 'accepted', message_id: 'M1' };
      notices.set(r.notice_key, r); return { notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null };
    }));
    if (u.includes('/rpc/staff_notice_settle')) return json(body.p_rows.length);
    if (u.startsWith('https://api.solapi.com/messages/v4/send') || u === 'https://relay.test/v1/send') { calls.sms.push(body.message); return json({ statusCode: '2000', messageId: 'M' + calls.sms.length }); }
    if (u === 'https://sheet.test/lead') return json({});
    throw new Error('예상하지 않은 외부 호출: ' + u);
  };
  return { calls, notices, fetch };
}
async function call(handler, world, body) {
  const original = global.fetch, now = Date.now;
  global.fetch = world.fetch; Date.now = () => NOW;
  const res = { status(code) { this.code = code; return this; }, json(b) { this.body = b; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: JSON.parse(JSON.stringify(body)) }, res); }
  finally { global.fetch = original; Date.now = now; }
  return { code: res.code, body: res.body };
}

// 대화형: 같은 대화 2턴(신규 접수 → 진행 요청). 결과 상태(전달 근거 봉인 포함)를 떠 둠
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const coffee = (n) => tool('calculate_quote', { items: [{ name: '간편세트(커피음료 4종)', servings: n }], region: '용인', startTime: '12:00', eventDate: '2026-12-24', powerAvailable: true });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const START = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. ' + PHONE);
const GO = '300잔으로 진행해 주세요.';

async function makeChat(root) {
  const rows = require(root + '/src/menu/menu-snapshot.json').rows;
  const handler = require(root + '/api/chat.js');
  const w = fakeWorld(rows, [coffee(400), lead(), text('예상 견적이에요.'), coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')]);
  const first = await call(handler, w, { messages: [START], sessionId: CHAT_SID, page: 'test' });
  const h = [START, bot(first.body.reply), user(GO)];
  const go = await call(handler, w, { messages: h, state: first.body.state, sessionId: CHAT_SID, page: 'test' });
  return { sid: CHAT_SID, messages: [...h, bot(go.body.reply), user(GO)], state: go.body.state, sms: w.calls.sms.length, board: [...new Set(w.calls.board)], notices: w.calls.notices };
}

async function makeQuick(root) {
  const rows = require(root + '/src/menu/menu-snapshot.json').rows;
  const handler = require(root + '/api/notify.js');
  const { getMenuData } = require(root + '/src/menu/menu-source.js');
  const QuoteCalc = require(root + '/src/quote/quote-calc.js');
  const w = fakeWorld(rows);
  const original = global.fetch; global.fetch = w.fetch;
  const D = await getMenuData().finally(() => { global.fetch = original; });
  const basic = D.menus.find((m) => /^베이직세트/.test(m.name));
  const region = Object.keys(D.travel).find((k) => /서울/.test(k) && D.travel[k] > 0);
  const q = { kind: 'quote', sid: QUICK_SID, contact: { name: '시험회사', phone: PHONE }, items: [{ name: basic.name, qty: 300 }], region, loc: '확정', elecOk: true, startH: 11, endH: 14, sides: { 좌: false, 우: false }, xbannerQty: 0, stickerBundles: 0, sectorQty: 0, monitorQty: 0, offMenu: '', inquiry: '' };
  q.claimedSubtotal = QuoteCalc.calc({ items: [{ name: basic.name, qty: 300, price: basic.price }], region, travel: D.travel, loc: '확정', elecOk: true, startH: 11, endH: 14, sides: q.sides, xbannerQty: 0 },
    { gen: D.fees.gen, overHour: D.fees.overHour, print: D.fees.print, sticker: D.fees.sticker, sector: D.fees.sector, monitor: D.fees.monitor }).subtotal;
  const r = await call(handler, w, { quick: q });
  if (r.code !== 200 || !r.body.receipt) throw new Error('배포 전 서버 접수 실패: ' + JSON.stringify(r.body));
  return { sid: QUICK_SID, quick: q, key: r.body.key, receipt: r.body.receipt, sms: w.calls.sms.length, board: [...new Set(w.calls.board)], notices: w.calls.notices };
}

async function main() {
  const [root, kind, out] = process.argv.slice(2).map((x, i) => (i === 1 ? x : require('path').resolve(x)));
  Object.assign(process.env, ENV[kind]);
  for (const k of [...UNSET, ...(kind === 'quick' ? ['SHEET_WEBHOOK_URL', 'LEAD_SMS_ENABLED', 'STAFF_ALERT_TO'] : [])]) delete process.env[k];
  const made = kind === 'chat' ? await makeChat(root) : await makeQuick(root);
  require('fs').writeFileSync(out, JSON.stringify({ made: 'v1 서버(출시 후보 9ddc1e1)', now: NOW, ...made }, null, 1) + '\n');
  console.log(kind, 'sms', made.sms, 'board', made.board.join(','));
}

module.exports = { fakeWorld, call, ENV, UNSET, NOW, user, bot, tool, text, coffee, lead };
if (require.main === module && process.argv[4]) main().catch((e) => { console.error(e); process.exit(1); });
