// #261 좌·우 옆면 현수막(유료 맞춤)은 손님이 따로 제작에 동의한 때만 — 문구만 말하면 기본 디자인 유지·한 번 묻기
// 실제 발송 없음 — fetch 모의, 가짜 번호
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
});
const handler = require('../api/chat.js');
const { sidesFromText, sidesDecision } = require('../src/chat/request-parsers.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const PHONE = '010-0000-0199';
const BASIC = '베이직세트(커피음료 7종)';
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
// 좌·우 무료 기준(공급가 100만 원) 아래가 되도록 작은 행사
const calculate = (input = {}) => tool('calculate_quote', { items: [{ name: BASIC, servings: 180 }], region: '부산 중구', startTime: '14:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });

async function run(messages, script, state) {
  const calls = { slack: [], sheet: [], board: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch, now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 3, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url === 'https://slack.test/lead') { calls.slack.push(body.text); return json({}); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId: 'test-261-side-banner', page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0, '모델 응답 다 씀');
  const meta = calls.board.flatMap((b) => b.p_rows).find((row) => row.role === 'assistant')?.meta || {};
  return { ...res.body, calls, meta, quote: (meta.tools || []).find((t) => t.name === 'calculate_quote') };
}
const sideCost = (q) => (q?.costs?.좌우현수막 || 0) > 0;

test('#261 판정: 문구만 말하면 동의 아님, 따로·맞춤·추가·제작은 동의, 기본·빼기는 기본 디자인', () => {
  for (const t of ['좌우 현수막 문구는 "OO 축제"로 해 주세요', '좌우 현수막 문구는 OO 축제로 해 주세요', '현수막 좌우에 회사 로고 넣어 주세요', '좌측 현수막 문구를 “함께 만드는 축제!”로 변경해 주세요.'])
    assert.equal(sidesFromText(t), undefined, t);
  assert.deepEqual(sidesFromText('좌우 모두 맞춤 현수막으로 넣어 주세요.'), ['좌', '우']);
  assert.deepEqual(sidesFromText('좌우 현수막도 따로 만들어 주세요'), ['좌', '우']);
  assert.deepEqual(sidesFromText('좌우 현수막도 해 주세요'), ['좌', '우']);
  assert.deepEqual(sidesFromText('좌측 맞춤 현수막을 추가해 주세요.'), ['좌']);
  assert.deepEqual(sidesFromText('좌우 현수막은 기본 디자인으로 해 주세요'), []);
  assert.deepEqual(sidesFromText('좌우 맞춤 현수막은 모두 빼 주세요.'), []);
  // 챗봇이 좌·우 따로 제작을 물었고 손님이 그렇다고 답함 → 동의, 문구만 답하면 동의 아님
  const ask = '좌·우 옆면 현수막도 행사 문구로 따로 제작할까요?';
  assert.equal(sidesDecision([{ role: 'assistant', text: ask }, { role: 'user', text: '네 해 주세요' }]), 'yes');
  assert.equal(sidesDecision([{ role: 'assistant', text: ask }, { role: 'user', text: '아니요 기본으로요' }]).length, 0);
  assert.equal(sidesDecision([{ role: 'assistant', text: ask }, { role: 'user', text: '문구는 OO 축제예요' }]), undefined);
});

test('#261 모델 경로: 문구만 말한 손님에게 모델이 좌·우를 넣어도 견적에 좌·우 맞춤 비용 없음, 명시 동의면 들어감', async () => {
  const only = await run([user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. 좌우 현수막 문구는 "OO 축제"로 해 주세요. ${PHONE}`)],
    [calculate({ sideBanners: ['좌', '우'] }), text('예상 견적이에요.')]);
  assert.equal(only.meta.sidesConsentGuard, true);
  assert.equal(sideCost(only.quote), false, '좌·우 맞춤 비용 0');
  assert.ok(!(only.state?.cond?.sides || []).length, '상태에 좌·우 제작으로 남지 않음');
  const agreed = await run([user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. 좌우 모두 맞춤 현수막으로 넣어 주세요. ${PHONE}`)],
    [calculate({ sideBanners: ['좌', '우'] }), text('예상 견적이에요.')]);
  assert.equal(agreed.meta.sidesConsentGuard, undefined);
  assert.equal(sideCost(agreed.quote), true, '명시 동의면 좌·우 맞춤 비용 포함');
  assert.deepEqual(agreed.state.cond.sides, ['좌', '우']);
  // 문구와 함께 "따로 제작"을 말하면 동의(문구 문장이어도 원문으로 판정)
  const withText = await run([user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. 좌우 현수막 문구는 OO 축제로 따로 제작해 주세요. ${PHONE}`)],
    [calculate({ sideBanners: ['좌', '우'] }), text('예상 견적이에요.')]);
  assert.equal(sideCost(withText.quote), true, '문구 + 따로 제작 = 동의');
  // 이전 턴 기본 디자인 결정 뒤 모델이 좌·우를 넣으면 기본 디자인으로 되돌림
  const s1 = user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. 좌우 현수막은 기본으로 해 주세요. ${PHONE}`);
  const keep = await run([s1, bot('예상 견적이에요.'), user('시작을 15시로 바꾸면요?')], [calculate({ startTime: '15:00', sideBanners: ['좌', '우'] }), text('바꾼 견적이에요.')]);
  assert.equal(sideCost(keep.quote), false);
  assert.deepEqual(keep.state.cond.sides, []);
});

// 회귀 확인(수정 전에도 통과): 접수 뒤 문구만 보낸 말은 기존 문구 분리(staffFollowup)로 행사 조건에서 빠져 따로 제작으로 읽히지 않음
test('#261 회귀: 접수 뒤 "좌우 현수막 문구는 ○○로 해 주세요"는 상태·담당자 알림에 따로 제작으로 남지 않음', async () => {
  const start = user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. ${PHONE}`);
  const first = await run([start], [calculate({ sideBanners: [] }), lead(), text('예상 견적이에요.')]);
  const next = await run([start, bot(first.reply), user('좌우 현수막 문구는 "OO 축제"로 해 주세요.')], [text('문구를 전달할게요.')], first.state);
  assert.deepEqual(next.state.cond.sides || [], [], '상태는 기본 디자인 그대로');
  const alert = next.calls.slack.join('\n');
  assert.doesNotMatch(alert, /좌·?우[^\n]*(따로|맞춤)\s*제작|좌우현수막/, '담당자 알림에 따로 제작 없음');
});
