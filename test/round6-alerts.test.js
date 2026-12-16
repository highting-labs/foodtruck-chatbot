// test/round6-alerts.test.js — 6차 사용자 검수 P2: 알림 문구가 실제 정책·실제 발송과 맞는지(기업 렌탈 가격 안내 문구, 급건 현수막 문의 "전달" 표현)
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
const handler = require('../api/chat.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'i' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const calls = { sms: [], model: [] };
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { calls.model.push(body); if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') return json(200, {});
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  state = require('./server-ledger.js').withServerLedger(messages, 'site-test-0001', state);   // 앞 턴 접수 표시 = 그때 서버가 봉인한 장부(#235 후속)
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'site-test-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', body: res.body || {}, calls, meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-5555-0199';
const MARK = '✅ 상담 접수 완료 — 담당자에게 전달됐어요';

// ── 기업 렌탈 알림: 챗봇은 기본 렌탈·랩핑 단가를 안내함(12-02 실무 확정, #149) — "가격을 안내하지 않음"은 실제 정책과 다름 ──
test('6차 P2: 기업 렌탈 접수 알림은 "기본 렌탈·랩핑 단가 안내, 최종 견적은 운영 매니저 확인"', async () => {
  const full = { purpose: '신제품 홍보 팝업', period: '12월 20일 하루', place: '성수동 팝업 공간', equipment: '없음' };
  const r = await run({ messages: [U('회사 신제품 홍보 팝업에 푸드트럭 차량만 렌탈하고 싶어요'), A('일자와 장소를 알려 주시겠어요?'), U(`12월 20일 하루, 성수동 팝업 공간이고 집기는 필요 없어요. ${PHONE}`)], state: { type: 'rental_event' },
    script: [tool('note_inquiry', full), tool('submit_lead', { contactName: '미기재', phone: PHONE, eventDate: '2026-12-20' }), text('렌탈 문의로 접수했어요.')] });
  assert.equal(r.calls.sms.length, 1);
  const sms = r.calls.sms[0];
  assert.doesNotMatch(sms, /챗봇은 가격을 안내하지 않음/);
  assert.match(sms, /안내한 것: 담당자가 검토 후 연락\(기본 렌탈·랩핑 단가는 물으면 안내, 최종 견적·차량 배정은 약속 안 함\)/);
  assert.match(sms, /문의 유형: 행사·기업 목적 차량 렌탈 — 케이터링 견적 아님\(챗봇은 물으면 1대 1일 렌탈 비수기 600,000원~·성수기 1,000,000원~, 랩핑 3,500,000원\/일, 출장비 100,000~300,000원\(용인 차고지 픽업 시 없음\)만 안내, 최종 견적은 운영 매니저 확인\)/);
});

// ── 급건 현수막 문의: 손님 답의 "담당자에게 전달했어요"와 실제 알림 발송이 일치 ──
const URGENT_QUOTE = '- 간편세트(커피음료 4종) 3,300원 × 200잔 — 660,000원\n- 출장비(강남구) — 100,000원\n**합계 760,000원** (확정 전 예상 금액)';
const URGENT_FIRST = [U(`내일 강남구 행사, 간편세트 200잔, 14시 시작, 전기 있어요. ${PHONE}`), A(URGENT_QUOTE + '\n\n' + MARK)];
test('6차 P2: 급건 현수막 문의 — 접수(알림)를 하지 않은 답에서 "담당자에게 전달했어요"라고 하지 않음', async () => {
  const r = await run({ messages: [...URGENT_FIRST, U('내일 행사인데 맞춤 현수막 제작도 되나요?')], state: { type: 'catering' },
    script: [text('TYPE: catering'), text('현수막 제작 문의는 담당자에게 전달했어요. 확인 후 연락드릴게요.')] });   // "제작"이 차량 제작 단서라 유형 확인을 한 번 거침
  if (process.env.SHOW) console.log(JSON.stringify(r.body));
  assert.equal(r.calls.sms.length, 0);
  assert.doesNotMatch(r.reply, /담당자에게 전달했어요|전달 완료/);
  assert.match(r.reply, /1877-6901/);   // 급건 안내(대표번호·출력물 제작 제한)는 그대로
  assert.match(r.reply, /맞춤 출력물은 제작이 어려울 수 있어요/);
});

test('6차 P2: 급건 현수막 문의 — 실제로 전달(알림 발송)한 답은 "전달" 표현과 전달 표시가 함께', async () => {
  const r = await run({ messages: [...URGENT_FIRST, U('현수막 문구는 "푸드트럭하우스 송년회"로 해 주세요')], state: { type: 'catering' },
    script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, note: '현수막 문구: 푸드트럭하우스 송년회' }), text('현수막 문구를 담당자에게 전달했어요.')] });
  if (process.env.SHOW) console.log(r.calls.sms[0], '\n', r.reply);
  assert.equal(r.calls.sms.length, 1);
  assert.match(r.calls.sms[0], /푸드트럭하우스 송년회/);
  // 문구 속 "하우스"의 '우'를 우측 현수막으로 읽지 않음
  assert.doesNotMatch(r.calls.sms[0], /우측 따로 제작/);
  assert.match(r.reply, /✅ 추가 정보 전달 완료/);
  assert.match(r.reply, /담당자에게 전달했어요/);   // 실제로 보냈으면 그 표현은 그대로
});

test('6차 P2: 좌·우 현수막 판정은 쪽을 말한 경우만(문구 속 글자로 정하지 않음)', async () => {
  for (const [said, want] of [['우측 현수막도 따로 만들어 주세요', '우측 따로 제작'], ['왼쪽 현수막만 따로 만들어 주세요', '좌측 따로 제작'], ['좌우 현수막 따로 해 주세요', '좌·우 따로 제작']]) {
    const r = await run({ messages: [...URGENT_FIRST, U(said)], state: { type: 'catering' },
      script: [tool('submit_lead', { contactName: '미기재', phone: PHONE, isUpdate: true, note: said }), text('네, 반영해 전달했어요.')] });
    assert.match(r.calls.sms[0], new RegExp(`현수막: 상단·중앙 서비스 · ${want}`), said);
  }
});
