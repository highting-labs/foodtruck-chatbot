// #264 Slack 없는 운영(12-09: 직원 문자 SMS/LMS 전용): 실제 대화 흐름별 직원 알림 건수·종류, 보드 저장 실패 안내, 발송 기록, 최종 결과 확인(Cron)
// 실제 발송 없음 — fetch 모의. 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
});
delete process.env.SLACK_WEBHOOK_LEAD; delete process.env.SLACK_WEBHOOK_QUOTE; delete process.env.STAFF_NOTIFY;
const handler = require('../api/chat.js');
const statusHandler = require('../api/notice-status.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const PHONE = '010-0000-0199';
const MENU = (name, servings) => ({ name, servings });
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const V9 = '간편세트(커피음료 4종)';
const coffee = (n, input = {}) => tool('calculate_quote', { items: [MENU(V9, n)], region: '용인', startTime: '12:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const start = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. ' + PHONE);
// 새 화면처럼 서버가 발급한 표로 대화(#279) — 저장·문자 바로가기·발송 기록의 상담 id는 표 안의 서버 id
const ISSUED = require('../src/chat/session-id.js').resolveSid('', 'chat');
const SID = ISSUED.sid;

async function run(messages, script, state, { boardOK = true, solapi = 'ok', sessionId = ISSUED.token } = {}) {
  const calls = { sms: [], slack: 0, sheet: [], board: [], noticeRows: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch, now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 3, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}, boardOK ? 200 : 500); }
    if (url.includes('/rpc/staff_notice_claim')) { calls.noticeRows.push(...body.p_rows.map((r) => ({ ...r }))); return json(body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null }))); }
    if (url.includes('/rpc/staff_notice_settle')) { for (const r of body.p_rows) Object.assign(calls.noticeRows.find((x) => x.notice_key === r.notice_key) || {}, r); return json(body.p_rows.length); }
    if (url.startsWith('https://api.solapi.com/messages/v4/send')) { calls.sms.push(body.message); return solapi === 'ok' ? json({ statusCode: '2000', messageId: 'M' + calls.sms.length }) : json({ errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' }, 400); }
    if (url.includes('slack')) { calls.slack++; return json({}); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0, '모델 응답 다 씀');
  return { ...res.body, calls, raw: JSON.stringify(res.body) };
}
const tpl = (r) => r.calls.sms.map((m) => m.text.split('\n').filter(Boolean).slice(0, 2).join(' '));

test('#264 흐름: 신규 1건 → 비교 0건 → 진행 1건(진행 템플릿) → 같은 요청 반복 0건, Slack 0건, 기록·응답에 개인정보·메시지 id 없음', async () => {
  const first = await run([start], [coffee(400), lead(), text('예상 견적이에요.')]);
  assert.deepEqual(tpl(first), ['[푸드트럭 챗봇 상담] 신규 상담이 접수되었습니다.']);
  const m = first.calls.sms[0];
  assert.equal(m.text, '[푸드트럭 챗봇 상담]\n\n신규 상담이 접수되었습니다.\n\n날짜: 12/24\n시간: 12:00~15:00\n지역: 용인\n메뉴: 간편세트(커피음료 4종)\n수량: 400잔\n\n보드 상담 바로가기\nhttps://board.test/index.html?chat=' + SID, '바로가기 상담 id = 이 상담');
  assert.deepEqual([m.type, m.kakaoOptions], ['LMS', undefined], '문자(90바이트 넘어 LMS)');
  assert.match(first.reply, /접수 완료 — 담당자가 확인 후 연락드려요/); assert.doesNotMatch(first.reply, /전달됐어요/, '문자 접수는 수신 확인이 아님');
  assert.equal(first.calls.noticeRows.length, 1);
  const nr = first.calls.noticeRows[0];
  assert.deepEqual([nr.session_id, nr.lead_kind, nr.channel, nr.accept_state, nr.final_state, nr.message_id], [SID, 'new', 'lms', 'accepted', 'pending', 'M1']);
  // 상담 기록의 접수(submit_lead) ↔ 문자 기록을 같은 키로 이음(보드·홈페이지 #145 계약)
  const sl = first.calls.board.flatMap((b) => b.p_rows).flatMap((r) => (r.meta && r.meta.tools) || []).find((t) => t.name === 'submit_lead' && t.status === 'submitted');
  assert.ok(sl, '접수 판정 = submit_lead status submitted');
  assert.deepEqual([sl.delivery.noticeKey, sl.delivery.noticeState], [nr.event_key, 'accepted']);
  assert.ok(!first.calls.sms[0].text.includes('0199'), '알림 내용에 손님 번호 없음');
  assert.ok(!JSON.stringify(first.calls.noticeRows).includes('0199') && !JSON.stringify(first.calls.noticeRows).includes('0901'), '발송 기록에 손님·직원 번호 없음');
  assert.ok(!first.raw.includes('M1') && !first.raw.includes('0901') && !first.raw.includes('messageId'), '손님 응답에 메시지 id·직원 번호 없음');
  // 비교 견적 요청: 0건
  const ask = [start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(ask, [coffee(300), text('300잔이면 이래요.')], first.state);
  assert.equal(cmp.calls.sms.length, 0, '비교는 발송 0건');
  // 진행 의사: 1건, 진행 템플릿
  const h = [...ask, bot(cmp.reply), user('300잔으로 진행해 주세요.')];
  const go = await run(h, [coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')], cmp.state);
  assert.deepEqual(tpl(go), ['[푸드트럭 챗봇 상담] 고객 진행 요청이 접수되었습니다.']);
  // 같은 요청 반복: 0건
  const again = await run([...h, bot(go.reply), user('300잔으로 진행해 주세요.')], [lead({ isUpdate: true }), text('이미 전달됐어요.')], go.state);
  assert.equal(again.calls.sms.length, 0, '같은 요청 반복 0건');
  assert.equal(first.calls.slack + cmp.calls.slack + go.calls.slack + again.calls.slack, 0, 'Slack 호출 0건');
});

test('#264 흐름: 중요 변경 1건(변경 템플릿), 계산 실패한 비교 뒤 진행은 확인 보류 0건', async () => {
  const first = await run([start], [coffee(400), lead(), text('예상 견적이에요.')]);
  const chg = await run([start, bot(first.reply), user('수량을 500잔으로 바꿔 주세요.')], [coffee(500), lead({ isUpdate: true, changes: '수량 500잔' }), text('500잔으로 바꿨어요.')], first.state);
  assert.deepEqual(tpl(chg), ['[푸드트럭 챗봇 상담] 상담 변경 요청이 접수되었습니다.']);
  const ask = [start, bot(first.reply), user('프리미엄세트 300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(ask, [tool('calculate_quote', { items: [MENU('없는메뉴세트', 300)], region: '용인', startTime: '12:00' }), text('어떤 메뉴인지 알려 주세요.')], first.state);
  const hold = await run([...ask, bot(cmp.reply), user('이 견적으로 진행해 주세요.')], [lead({ isUpdate: true, note: '진행 의사' }), text('진행할게요.')], cmp.state);
  assert.equal(cmp.calls.sms.length + hold.calls.sms.length, 0, '계산 실패·확인 보류 0건');
  assert.match(hold.reply, /메뉴와 수량을 한 번 더/);
});

test('#264 보드 저장 실패: 알림이 갔어도 정상 접수로 안내하지 않음(직원 알림은 상세가 보드에만 있음)', async () => {
  const r = await run([start], [coffee(400), lead(), text('예상 견적이에요.')], undefined, { boardOK: false, sessionId: 'aaaaaaaa-2640-4000-8000-000000000002' });
  assert.equal(r.leadFailed, true);
  assert.match(r.reply, /전달되지 않았어요/);
});

test('#264 알림 실패(잔액 부족): 상담 기록은 저장, 손님에겐 접수까지만, 기록에 실패·잔액 부족 표시', async () => {
  const r = await run([start], [coffee(400), lead(), text('예상 견적이에요.')], undefined, { solapi: 'fail', sessionId: 'aaaaaaaa-2640-4000-8000-000000000003' });
  assert.equal(r.calls.sms.length, 1);
  assert.ok(r.calls.board.length >= 1, '상담 기록 저장');
  assert.doesNotMatch(r.reply, /전달 완료/);
  assert.deepEqual([r.calls.noticeRows[0].accept_state, r.calls.noticeRows[0].final_state, r.calls.noticeRows[0].balance_low], ['failed', 'failed', true]);
});

test('#264 최종 결과 확인(Cron): 비밀값 없으면 401, 접수 → 수신 완료·문자 대체·최종 실패·조회 한도 넘으면 unknown', async () => {
  const out = () => ({ status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const keep = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'cron-test';
  const original = global.fetch;
  const updates = [];
  try {
    const r0 = out(); await statusHandler({ headers: {} }, r0); assert.equal(r0.code, 401);
    global.fetch = async (url, opts = {}) => {
      const json = (v) => ({ ok: true, status: 200, json: async () => v });
      if (url.includes('/rpc/staff_notice_due')) return json([{ notice_key: 'a', message_id: 'MA', check_count: 0 }, { notice_key: 'b', message_id: 'MB', check_count: 3 }, { notice_key: 'c', message_id: 'MC', check_count: 1 }, { notice_key: 'd', message_id: 'MD', check_count: 47 }]);
      if (url.startsWith('https://api.solapi.com/messages/v4/list')) return json({ messageList: { MA: { statusCode: '4000' }, MB: { statusCode: '4000', replacement: true, type: 'LMS' }, MC: { statusCode: '3104', reason: '카카오톡 미사용자' }, MD: { statusCode: '3000' } } });
      if (url.includes('/rpc/staff_notice_update')) { updates.push(...JSON.parse(opts.body).p_rows); return json(4); }
      throw new Error('예상하지 않은 호출: ' + url);
    };
    const r = out(); await statusHandler({ headers: { authorization: 'Bearer cron-test' } }, r);
    assert.equal(r.code, 200);
    assert.deepEqual(r.body, { ok: true, checked: 4, delivered: 2, failed: 1, pending: 0, unknown: 1 });
    const by = Object.fromEntries(updates.map((u) => [u.notice_key, u]));
    assert.equal(by.a.final_state, 'delivered'); assert.equal(by.a.replaced, false);
    assert.equal(by.b.replaced, true); assert.equal(by.b.replaced_type, 'LMS');
    assert.equal(by.c.final_state, 'failed'); assert.match(by.c.fail_reason, /카카오톡 미사용자/);
    assert.equal(by.d.final_state, 'unknown'); assert.equal(by.d.fail_reason, 'status_timeout');
    assert.ok(!JSON.stringify(r.body).includes('M'), '응답에 메시지 id 없음');
  } finally { global.fetch = original; if (keep === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = keep; }
});

test('#264 최종 결과 확인(Cron) 실패 노출: 기록 조회·솔라피 조회·결과 반영이 실패하면 502(0건 성공으로 숨기지 않음)', async () => {
  const out = () => ({ status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const keep = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'cron-test';
  const original = global.fetch;
  const json = (v, s = 200) => ({ ok: s === 200, status: s, json: async () => v });
  const due = [{ notice_key: 'a', message_id: 'MA', check_count: 0 }];
  try {
    for (const [fail, error] of [['due', 'due_failed'], ['list', 'lookup_failed'], ['update', 'update_failed']]) {
      global.fetch = async (url) => {
        if (url.includes('/rpc/staff_notice_due')) return fail === 'due' ? json({}, 500) : json(due);
        if (url.startsWith('https://api.solapi.com/messages/v4/list')) return fail === 'list' ? json({ errorCode: 'Unauthorized' }, 401) : json({ messageList: { MA: { statusCode: '4000' } } });
        if (url.includes('/rpc/staff_notice_update')) return fail === 'update' ? json({}, 500) : json(1);
        throw new Error('예상하지 않은 호출: ' + url);
      };
      const r = out(); await statusHandler({ headers: { authorization: 'Bearer cron-test' } }, r);
      assert.deepEqual([r.code, r.body.ok, r.body.error], [502, false, error], fail);
    }
  } finally { global.fetch = original; if (keep === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = keep; }
});

test('#264 장애 알림(Slack 없음): 손님 오류 답은 직원 번호로 짧은 문자 1건, 10분 안 반복은 0건, 접수 알림 실패는 문자로 다시 안 보냄', async () => {
  const { alertFailure } = require('../src/notification/slack-alert.js');
  const original = global.fetch;
  const sent = [];
  try {
    global.fetch = async (url, opts = {}) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ statusCode: '2000', messageId: 'X' }) }; };
    await alertFailure('error', { where: 'AI 호출', reason: '오류', sessionId: SID, summary: '손님 010-0000-0199' });
    await alertFailure('error', { where: 'AI 호출', reason: '오류' });
    await alertFailure('sms', { where: '챗봇 접수', reason: 'balance_low' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.message.to, '01000000901');
    assert.ok(!JSON.stringify(sent[0].body).includes('0199') && !JSON.stringify(sent[0].body).includes(SID), '손님 번호·상담 id 없음');
  } finally { global.fetch = original; }
});
