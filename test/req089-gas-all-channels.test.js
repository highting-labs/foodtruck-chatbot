// 실무 요청 089(12-16 직접 검증): 손님이 "가스 사용 불가"라고 하면 담당자 문자·시트·보드 기록 세 곳 모두에 명시
// 운영과 같은 설정(직원 문자 전용 STAFF_ALERT_TO, Slack 없음)으로 돌림. 실제 발송 없음 — fetch 모의, 가짜 번호만
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0902',
  BOARD_URL: 'https://board.test', SHEET_WEBHOOK_URL: 'https://sheet.test/hook',
});
for (const k of ['SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'STAFF_NOTIFY', 'SMS_RELAY_URL', 'SMS_RELAY_TOKEN', 'OPS_ALERT']) delete process.env[k];
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const { buildNotice } = require('../src/notification/staff-notice.js');

const PHONE = '010-0000-0298';
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'g' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });

async function run(messages, script) {
  const calls = { sms: [], sheet: [], board: [] };
  const queue = [...script];
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url), body = opts.body ? JSON.parse(opts.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(queue.shift()); }
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (u.includes('/rpc/capacity_check')) return json({}, 503);
    if (u.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json({}); }
    if (u.includes('/rpc/staff_notice_claim')) return json(body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null })));
    if (u.includes('/rpc/staff_notice_settle')) return json(body.p_rows.length);
    if (u.includes('/rpc/ops_alert_claim')) return json([{ alert_key: body.p_alert_key, claimed: true, send_state: 'recorded' }]);
    if (u.startsWith('https://api.solapi.com/messages/v4/send')) { calls.sms.push(body.message.text); return json({ statusCode: '2000', messageId: 'M' + calls.sms.length }); }
    throw new Error('예상하지 않은 외부 호출: ' + u);
  };
  const res = { status(code) { this.code = code; return this; }, json(b) { this.body = b; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, sessionId: 'bbbbbbbb-0890-4000-8000-000000000089', page: 'test' } }, res); }
  finally { global.fetch = original; }
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}

test('REQ-089: 가스 사용 불가 → 담당자 문자·시트·보드 기록(손님 글·담당자 메모) 모두에 명시, 문자에 손님 번호 없음', async () => {
  const first = '용인 행사장이라 가스 사용 금지예요. 미니붕어빵 300인분, 12월 24일 14시 시작, 전기 있어요. 연락처 ' + PHONE;
  const r = await run([{ role: 'user', content: first }], [
    tool('calculate_quote', { items: [{ name: '미니붕어빵(5ea)', servings: 300 }], region: '용인', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }),
    tool('submit_lead', { contactName: '미기재', phone: PHONE, menu: '미니붕어빵 300인분' }),
    text('견적 드려요.'),
  ]);
  // 1) 담당자 문자(운영 알림 경로)
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /※ 가스 사용 불가 — 전기 조리 메뉴·장비 확인/);
  assert.ok(!r.calls.sms[0].includes('0298'), '문자에 손님 번호 없음');
  // 2) 시트
  assert.equal(r.calls.sheet.length, 1);
  assert.match(JSON.stringify(r.calls.sheet[0]), /가스 사용 불가/);
  // 3) 보드 상담 기록: 담당자용 본문(user 행)과 접수 메모(submit_lead note)
  const rowsLogged = r.calls.board.flatMap((b) => b.p_rows);
  assert.ok(rowsLogged.length > 0, '보드 기록 저장 호출');
  const note = rowsLogged.flatMap((x) => (x.meta && x.meta.tools) || []).filter((t) => t.name === 'submit_lead').map((t) => t.input.note).join('\n');
  assert.match(note, /가스 사용 불가/, '보드 💬 문의 칸에 보이는 접수 메모');
});

test('REQ-089: 가스 조건이 없거나 가능하면 문자에 가스 줄 없음, 여러 장소는 "장소 있음"으로', () => {
  const base = { kind: 'new', eventDate: '2026-12-24', region: '용인', items: [{ name: '미니붕어빵(5ea)', servings: 300 }], sessionId: 'x' };
  assert.doesNotMatch(buildNotice(base).text, /가스/);
  assert.match(buildNotice({ ...base, gasNo: 'all' }).text, /※ 가스 사용 불가 — 전기 조리 메뉴·장비 확인/);
  assert.match(buildNotice({ ...base, gasNo: 'some' }).text, /※ 가스 사용 불가 장소 있음 — 보드에서 확인/);
});
