// test/banner-ex.test.js — 현수막 적용 예시 사진(이슈 #88): 처음 항목별 견적·현수막 디자인 질문에만, 반복·케이터링 외 상담에는 붙이지 않음
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead',
});
const handler = require('../api/chat.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'x' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://slack.test/') || u === 'https://sheet.test/hook') return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'banner-ex-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return (res.body && res.body.reply) || '';
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PICS = /!\[9호 차량 예시 — 좌·우만 기본 디자인\(상단·중앙은 행사 디자인\)\]\(\/images\/banners\/banner-ex-t09-sides-chat\.jpg\) !\[9호 차량 예시 — 4곳 모두 고객 행사 디자인\]\(\/images\/banners\/banner-ex-t09-custom-chat\.jpg\) !\[12호 차량 예시 — 좌·우만 기본 디자인\(상단·중앙은 행사 디자인\)\]\(\/images\/banners\/banner-ex-t12-sides-chat\.jpg\) !\[12호 차량 예시 — 4곳 모두 고객 행사 디자인\]\(\/images\/banners\/banner-ex-t12-custom-chat\.jpg\)/;
const CALC = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '강남구', eventDate: '2026-12-12', startTime: '14:00', powerAvailable: true };
const QUOTE = '- 베이직세트(커피음료 7종) 3,500원 × 200잔 — 700,000원\n**합계 800,000원** (확정 전 예상 금액)\n\n트럭에 행사용 현수막을 붙여 드려요. 상단·중앙은 서비스로 들어가요. 그 외에 좌·우 옆면이나 X배너에도 현수막을 다실 생각 있으세요? 추가는 1장당 20,000원이에요.\n![푸드트럭 현수막 위치 안내](/images/banners/banner-guide-chat.jpg)';

test('사진 파일: 채팅용·확대용 8개가 있고 채팅용은 150KB 이하', () => {
  for (const v of ['t09', 't12']) for (const k of ['sides', 'custom']) {
    const chat = path.join(__dirname, '..', 'images', 'banners', `banner-ex-${v}-${k}-chat.jpg`), zoom = path.join(__dirname, '..', 'images', 'banners', `banner-ex-${v}-${k}-zoom.jpg`);
    assert.ok(fs.existsSync(chat) && fs.existsSync(zoom), chat);
    assert.ok(fs.statSync(chat).size < 150 * 1024, 'chat size ' + chat);
    assert.ok(fs.statSync(zoom).size < 450 * 1024, 'zoom size ' + zoom);
  }
});

test('처음 항목별 견적: 답 끝에 안내 문구와 예시 4장(한 줄), 위치 그림은 빼고 견적 질문은 그대로', async () => {
  const r = await run({ messages: [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199')], script: [tool('calculate_quote', CALC), text(QUOTE)] });
  assert.match(r, /별도 디자인 요청이 없으시면 기본 현수막 디자인으로 준비해 드려요\. 아래는 차량별 예시예요 — 좌·우만 기본 디자인인 경우\(상단·중앙은 행사 디자인\)와 4곳 모두 행사 디자인으로 따로 제작한 경우예요\. 기본 디자인은 샘플 시안 중 랜덤으로 배치되고, 실제 배정 차량과 디자인은 담당자가 확인 후 정해요\./);
  assert.match(r, PICS);
  assert.doesNotMatch(r, /banner-guide-chat\.jpg/);
  assert.match(r, /추가는 1장당 20,000원이에요/);   // 견적 규칙·질문은 그대로
  assert.equal((r.match(/banner-ex-t09-sides-chat/g) || []).length, 1);
});

test('이미 보여 준 대화에서 수량만 바꾸면 다시 붙이지 않고, 모델이 넣은 예시 사진도 뺌', async () => {
  const first = await run({ messages: [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199')], script: [tool('calculate_quote', CALC), text(QUOTE)] });
  const msgs = [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199'), A(first), U('300잔으로 늘려 주세요')];
  const r = await run({ messages: msgs, script: [tool('calculate_quote', Object.assign({}, CALC, { items: [{ name: '베이직세트(커피음료 7종)', servings: 300 }] })),
    text('**합계 1,150,000원** (확정 전 예상 금액)\n![9호 차량 예시 — 좌·우만 기본 현수막](/images/banners/banner-ex-t09-sides-chat.jpg)')] });
  assert.doesNotMatch(r, /banner-ex-/);
  assert.doesNotMatch(r, /기본 현수막 디자인으로 준비/);
});

test('손님이 현수막 디자인을 물으면 이미 보여 준 대화여도 다시 붙임', async () => {
  const first = await run({ messages: [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199')], script: [tool('calculate_quote', CALC), text(QUOTE)] });
  const r = await run({ messages: [U('베이직 200잔 12월 12일 강남구 14시, 전기 돼요. 010-5555-0199'), A(first), U('현수막 디자인은 어떻게 생겼어요?')],
    script: [text('별도 요청이 없으시면 기본 디자인으로 준비해 드려요.')] });
  assert.match(r, PICS);
});

test('견적이 없는 첫 답·케이터링이 아닌 상담에는 붙이지 않음', async () => {
  assert.doesNotMatch(await run({ messages: [U('커피차 견적 받고 싶어요')], script: [text('메뉴와 인원을 알려 주세요.')] }), /banner-ex-/);
  const sales = await run({ messages: [U('행사장에서 방문객에게 음식 판매할 트럭 입점 문의요'), A('판매 입점 문의로 확인했어요. 날짜와 장소를 알려 주세요.'), U('현수막 디자인은 어떻게 생겼어요?')],
    state: { type: 'sales' }, script: [text('현수막은 담당자가 확인해서 안내드려요.')] });
  assert.doesNotMatch(sales, /banner-ex-/);
});
