// #262·#259·#289 관찰 A: 다회 행사 직원 문자 내용(날짜·시간·지역·메뉴·장소 수·장소당 수량), 변경 없는 턴 0통, 이름·메모 보존, 지난 전기 경고 제거, 장소별 전기 안내
// 실제 발송 없음 — fetch 모의. 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test',
});
for (const k of ['SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'STAFF_NOTIFY', 'SHEET_WEBHOOK_URL', 'SMS_RELAY_URL', 'SMS_RELAY_TOKEN', 'OPS_ALERT']) delete process.env[k];
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const SID = 'aaaaaaaa-2620-4000-8000-000000000001';
const PHONE = '010-0000-0297';

async function run(messages, state) {
  const calls = { sms: [], board: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url.includes('/rpc/staff_notice_claim')) return json(body.p_rows.map((r) => ({ notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null })));
    if (url.includes('/rpc/staff_notice_settle')) return json(body.p_rows.length);
    if (url.startsWith('https://api.solapi.com/messages/v4/send')) { calls.sms.push(body.message.text); return json({ statusCode: '2000', messageId: 'M' + calls.sms.length }); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(b) { this.body = b; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId: SID, page: 'test' } }, res); }
  finally { global.fetch = original; }
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}
// 대화를 이어 가며 턴마다 결과를 돌려줌
function convo() {
  const h = []; let last = null;
  return async (say) => { if (last) h.push(bot(last.reply)); h.push(user(say)); last = await run([...h], last && last.state); return last; };
}
const leadNote = (r) => r.calls.board.flatMap((b) => b.p_rows).flatMap((x) => (x.meta && x.meta.tools) || []).filter((t) => t.name === 'submit_lead').map((t) => t.input.note).join('\n');
const field = (sms, name) => (sms.match(new RegExp('^' + name + ': (.*)$', 'm')) || [])[1];

test('#262 A1 신규 문자: 손님이 말한 날짜·시간·지역·메뉴·장소 수·장소당 수량이 들어감, 번호·이름은 문자에 없음, 이름·회사는 담당자 전달에 보존', async () => {
  const say = convo();
  await say('경기권 35곳에 간편세트 200잔씩, 12월 24일 12시 시작으로 견적 요청합니다');
  const r = await say('홍길동 시험회사입니다. 연락처 ' + PHONE);
  assert.equal(r.calls.sms.length, 1);
  const s = r.calls.sms[0];
  assert.match(s, /신규 상담/);
  assert.deepEqual([field(s, '날짜'), field(s, '시간'), field(s, '지역'), field(s, '메뉴'), field(s, '장소 수'), field(s, '수량')],
    ['12/24', '12:00', '경기권(세부 지역 확인 필요)', '간편세트(커피음료 4종)', '35곳', '장소당 200잔']);
  assert.ok(!s.includes('0297') && !s.includes('홍길동'), '문자에 손님 번호·이름 없음');
  assert.match(leadNote(r), /연락처와 함께 남긴 말: 홍길동 시험회사입니다/, '이름·회사를 추측하지 않고 손님 말 그대로 보존');
  assert.doesNotMatch(leadNote(r).match(/연락처와 함께 남긴 말: [^/]*/)[0], /0297/, '보존한 말에서 번호는 뺌');
});

test('#262 A2 모르는 칸만 확인 필요: 날짜·시간을 말하지 않으면 그 두 칸만 확인 필요', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 견적 요청합니다');
  const r = await say('연락받을 곳: ' + PHONE);
  const s = r.calls.sms[0];
  assert.deepEqual([field(s, '날짜'), field(s, '시간')], ['확인 필요', '확인 필요']);
  assert.deepEqual([field(s, '지역'), field(s, '메뉴'), field(s, '장소 수'), field(s, '수량')], ['경기권(세부 지역 확인 필요)', '간편세트(커피음료 4종)', '35곳', '장소당 200잔']);
  assert.doesNotMatch(leadNote(r), /연락처와 함께 남긴 말/, '연락처만 남긴 말은 메모 없음');
});

test('#289 관찰 A 변경 없는 턴은 0통, 실제 변경(장소 수·날짜)만 1통씩 — 바뀐 값이 문자에 보임', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 견적 요청합니다');
  const first = await say('연락받을 곳: ' + PHONE);
  assert.equal(first.calls.sms.length, 1);
  for (const q of ['같은 날 모든 장소 다 가능한가요?', '네 감사합니다', '확인 부탁드려요', '견적서는 언제 받을 수 있나요?']) {
    const r = await say(q);
    assert.equal(r.calls.sms.length, 0, `변경 없는 턴 0통: ${q}`);
  }
  const sites = await say('장소를 40곳으로 변경해 주세요');
  assert.equal(sites.calls.sms.length, 1);
  assert.match(sites.calls.sms[0], /변경 요청/);
  assert.equal(field(sites.calls.sms[0], '장소 수'), '40곳');
  const date = await say('날짜는 12월 26일로 변경해 주세요');
  assert.equal(date.calls.sms.length, 1);
  assert.equal(field(date.calls.sms[0], '날짜'), '12/26');
  assert.equal(field(date.calls.sms[0], '장소 수'), '40곳', '앞 변경 유지');
});

test('#262 A4 전기 조건이 부분 변경되면 지난 "모든 장소 전기 불가" 경고를 빼고 현재 조건만 / #259 고객 답에 장소별 전기 안내(금액 그대로)', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 견적 요청합니다');
  await say('연락받을 곳: ' + PHONE);
  await say('모든 장소 전기 사용 불가입니다');
  const r = await say('전체 35곳 중 10곳만 전기 사용이 가능해요.');
  const note = leadNote(r);
  assert.match(note, /10곳 전기 사용 가능 · 나머지 장소 별도 확인/);
  assert.doesNotMatch(note, /현장 조건\(손님 말\):[^/]*전기/, '지난 전기 원문이 현장 조건 경고로 남지 않음');
  assert.match(r.reply, /10곳은 전기 사용이 가능하다고 하셨어요\. 나머지 25곳은 전기 사용 여부를 담당자가 확인하며, 전기 사용이 어려운 장소는 발전기 비용이 추가될 수 있어요\(예상 금액 미포함\)/);
  assert.match(r.reply, /35곳 기준 \*\*약 26,600,000원/, '금액은 기존 계산 그대로');
});

test('#262 A5 날짜가 여러 개면 여러 날짜(보드 확인), 연락 시각은 행사 시간으로 쓰지 않음', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩, 12월 24일과 12월 26일 이틀 진행해요');
  const r = await say('3시에 전화 주세요 ' + PHONE);
  const s = r.calls.sms[0];
  assert.equal(field(s, '날짜'), '여러 날짜(보드 확인)');
  assert.equal(field(s, '시간'), '확인 필요', '"3시에 전화"는 행사 시간 아님');
});

test('#293 검수 A6 질문·마감·지난 날짜는 행사 날짜·시간을 바꾸지 않음(0통), 변경 요청만 바꿈', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 13시부터 16시까지 진행해요');
  const first = await say('연락받을 곳: ' + PHONE);
  assert.deepEqual([field(first.calls.sms[0], '날짜'), field(first.calls.sms[0], '시간')], ['12/24', '13:00~16:00'], '말한 범위는 그대로');
  for (const q of ['오후 3시에도 가능한가요?', '12월 20일까지 답 주세요', '결제는 12월 31일까지 하면 되나요?', '작년 12월 10일에도 했었어요']) {
    const r = await say(q);
    assert.equal(r.calls.sms.length, 0, `0통: ${q}`);
  }
  const moved = await say('시간을 오후 2시로 변경해 주세요');
  assert.equal(moved.calls.sms.length, 1);
  assert.deepEqual([field(moved.calls.sms[0], '날짜'), field(moved.calls.sms[0], '시간')], ['12/24', '14:00'], '날짜 유지, 바꾼 시작 시각만(종료를 만들지 않음)');
});

test('#293 검수 A7 오전·오후 없는 1~6시와 지난 연도 날짜는 확인 필요', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 2025년 12월 24일 1시 시작');
  const r = await say('연락받을 곳: ' + PHONE);
  assert.deepEqual([field(r.calls.sms[0], '날짜'), field(r.calls.sms[0], '시간')], ['확인 필요', '확인 필요']);
});

test('#293 검수 A8 연락처와 함께 남긴 말: 긴 숫자(계좌 등) 가림, 낱말 안의 "번호"는 그대로', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 견적 요청합니다');
  const r = await say('시험회사 담당입니다. 계좌번호 110-123-456789 로 입금 예정 ' + PHONE);
  const memo = leadNote(r).match(/연락처와 함께 남긴 말: [^/]*/)[0];
  assert.doesNotMatch(memo, /456789|0297/);
  assert.match(memo, /계좌번호/);
  assert.match(memo, /숫자 생략/);
});

test('#293 검수 A9 전기와 진입 높이를 한 마디에 말하면 높이 값은 현장 조건에 남김 / #259 일부 장소 전기 불가 안내', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 견적 요청합니다');
  await say('지하 주차장이라 전기 안 되고 진입 높이 2.1m예요');
  const r = await say('연락받을 곳: ' + PHONE);
  assert.match(leadNote(r), /현장 조건\(손님 말\):[^/]*2\.1m/);
  const part = await say('전체 35곳 중 5곳은 전기 사용이 불가해요.');
  assert.match(part.reply, /5곳은 전기 사용이 어렵다고 하셨어요\. 이 장소들은 발전기 비용이 추가될 수 있고\(예상 금액 미포함\), 나머지 30곳/);
  assert.equal((part.reply.match(/발전기 비용이 추가될 수/g) || []).length, 1, '같은 안내 중복 없음');
});

test('#293 검수 A10 "오후 1시부터 4시까지"처럼 종료가 시작보다 앞서게 읽히면 종료를 추측하지 않고 시작 시각만', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 오후 1시부터 4시까지 진행해요');
  const r = await say('연락받을 곳: ' + PHONE);
  assert.equal(field(r.calls.sms[0], '시간'), '13:00');
});

test('#293 재검수 A11 동사 없는 변경("시간은 오후 2시로요", "날짜는 12월 26일로요")도 1통씩 새 값으로', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
  await say('연락받을 곳: ' + PHONE);
  const t = await say('시간은 오후 2시로요');
  assert.equal(t.calls.sms.length, 1);
  assert.equal(field(t.calls.sms[0], '시간'), '14:00');
  const d = await say('날짜는 12월 26일로요');
  assert.equal(d.calls.sms.length, 1);
  assert.deepEqual([field(d.calls.sms[0], '날짜'), field(d.calls.sms[0], '시간')], ['12/26', '14:00']);
});

test('#293 재검수 A12 변경 요청인데 새 값을 확정할 수 없으면 옛 값 대신 확인 필요(변경 문자는 감)', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
  await say('연락받을 곳: ' + PHONE);
  const t = await say('12시 말고 1시로 해주세요');
  assert.equal(t.calls.sms.length, 1);
  assert.equal(field(t.calls.sms[0], '시간'), '확인 필요', '오전·오후 없는 1시는 확정하지 않음 — 12:00을 그대로 찍지 않음');
  const d = await say('24일 말고 26일로 해 주세요');
  assert.equal(d.calls.sms.length, 1, '월 없는 날짜 변경도 놓치지 않음');
  assert.equal(field(d.calls.sms[0], '날짜'), '확인 필요');
});

test('#293 최종 검수 A13 다른 변경에 "일정은 동일/날짜는 그대로"를 붙이면 날짜·시간 유지', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
  await say('연락받을 곳: ' + PHONE);
  const a = await say('장소를 40곳으로 변경해 주세요. 일정은 동일합니다');
  assert.equal(a.calls.sms.length, 1);
  assert.deepEqual([field(a.calls.sms[0], '날짜'), field(a.calls.sms[0], '시간'), field(a.calls.sms[0], '장소 수')], ['12/24', '12:00', '40곳']);
  const b = await say('장소를 45곳으로 바꿔 주세요, 날짜와 시간은 그대로요');
  assert.deepEqual([field(b.calls.sms[0], '날짜'), field(b.calls.sms[0], '시간')], ['12/24', '12:00']);
});

test('#293 최종 검수 A14 "오전 말고 오후에 전화 주세요"는 행사 시간 변경이 아님 — 통화 요청 알림만, 시간 유지', async () => {
  const say = convo();
  await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
  await say('연락받을 곳: ' + PHONE);
  const r = await say('오전 말고 오후에 전화 주세요');
  // 통화 요청은 기존 규칙대로 담당자에게 알림(실제 요청). 행사 시간은 지우지 않음
  assert.ok(r.calls.sms.length <= 1);
  for (const s of r.calls.sms) assert.deepEqual([field(s, '날짜'), field(s, '시간')], ['12/24', '12:00'], '연락 시각이 행사 시간을 지우지 않음');
  assert.match(leadNote(r), /담당자 통화 요청/, '알림 사유 = 통화 요청');
  const t = await say('시간은 오후 2시로요');
  assert.equal(field(t.calls.sms[0], '날짜'), '12/24');
  assert.equal(field(t.calls.sms[0], '시간'), '14:00');
});

test('#293 최종 검수 A15 한 문장에서 한 칸은 유지·다른 칸은 변경 — 바뀐 칸만 새 값', async () => {
  const cases = [
    ['날짜는 그대로, 시간만 오후 2시로 변경해 주세요', ['12/24', '14:00']],
    ['장소는 동일하고 날짜만 12월 26일로 변경해 주세요', ['12/26', '12:00']],
    ['행사 시간 오후 2시로 변경, 연락 부탁드려요', ['12/24', '14:00']],
  ];
  for (const [said, want] of cases) {
    const say = convo();
    await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
    await say('연락받을 곳: ' + PHONE);
    const r = await say(said);
    assert.equal(r.calls.sms.length, 1, said);
    assert.deepEqual([field(r.calls.sms[0], '날짜'), field(r.calls.sms[0], '시간')], want, said);
  }
});

test('#293 최종 검수 A16 숫자만 쓴 날짜 변경("12/26로", "2026.12.26로")도 1통·새 날짜', async () => {
  for (const said of ['12/26로 변경해 주세요', '2026.12.26로 변경해 주세요']) {
    const say = convo();
    await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
    await say('연락받을 곳: ' + PHONE);
    const r = await say(said);
    assert.equal(r.calls.sms.length, 1, said);
    assert.deepEqual([field(r.calls.sms[0], '날짜'), field(r.calls.sms[0], '시간')], ['12/26', '12:00'], said);
  }
});

test('#293 최종 검수 A17 마감 날짜("12/20까지", "견적서 2026.12.20까지")는 행사 날짜를 바꾸거나 지우지 않음', async () => {
  const cases = [
    ['12/20까지 변경 가능 여부 알려 주세요', 0],
    ['견적서 2026.12.20까지 바꿔서 보내 주세요', null],
    ['12/20까지 메뉴 변경 가능한가요?', null],
    ['12월 20일 전에 메뉴 바꿔도 되나요?', null],
  ];
  for (const [said, count] of cases) {
    const say = convo();
    await say('경기권 35곳 간편세트 200잔씩 12월 24일 12시 시작');
    await say('연락받을 곳: ' + PHONE);
    const r = await say(said);
    if (count !== null) assert.equal(r.calls.sms.length, count, said);
    for (const s of r.calls.sms) assert.equal(field(s, '날짜'), '12/24', said);
  }
});
