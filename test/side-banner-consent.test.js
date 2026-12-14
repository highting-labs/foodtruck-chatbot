// #261 좌·우 옆면 현수막(유료 맞춤)은 손님이 그 면을 따로 제작해 달라고 분명히 요청한 때만
// 가격 질문·문구/로고 변경·거절·다른 옵션 거절·다른 질문에 "네"는 동의 아님, 동의한 면만 계산, 영어도 같음
// 가격 엔진은 그대로 — 좌·우 단가는 보드 메뉴판(시험 기준 장당 20,000원, 좌·우 합계 40,000원). 실제 발송 없음(fetch 모의, 가짜 번호)
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
});
delete process.env.STAFF_NOTIFY;
const handler = require('../api/chat.js');
const { sidesFromText, sidesDecision } = require('../src/chat/side-banner-consent.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const PHONE = '010-0000-0199';
const BASIC = '베이직세트(커피음료 7종)';
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
// 좌·우 무료 기준(좌우 비용 뺀 공급가 100만 원) 아래: 베이직 180잔 + 부산 출장비 = 930,000원
const calculate = (input = {}) => tool('calculate_quote', { items: [{ name: BASIC, servings: 180 }], region: '부산 중구', startTime: '14:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const EVENT = `부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 있어요. ${PHONE}`;

async function run(messages, script, state, sessionId = 'test-261-side-banner') {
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
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0, '모델 응답 다 씀');
  const meta = calls.board.flatMap((b) => b.p_rows).find((row) => row.role === 'assistant')?.meta || {};
  const tools = meta.tools || [];
  return { ...res.body, calls, meta, quote: tools.filter((t) => t.name === 'calculate_quote').pop(), leadTool: tools.find((t) => t.name === 'submit_lead') };
}
const sideCost = (q) => (q?.costs?.좌우현수막 || 0);
// 고객 견적·상태·담당자 접수 명세(보드 계산값·Slack)가 같은 좌·우 결정인지
function sameEverywhere(r, sides, cost) {
  assert.equal(sideCost(r.quote), cost, '고객 견적 좌·우 비용');
  assert.deepEqual(r.state.cond.sides || [], sides, '상태 좌·우');
  if (r.leadTool) {
    assert.equal(r.leadTool.fields.computed.costs?.좌우현수막 || 0, cost, '보드 접수 명세 좌·우 비용');
    assert.equal(r.leadTool.fields.computed.subtotal, r.quote.subtotal, '보드 합계 = 고객 견적 합계');
    const slack = r.calls.slack.join('\n');
    if (cost) assert.match(slack, new RegExp((cost).toLocaleString('ko-KR') + '원'), 'Slack 명세에 좌·우 비용');
    else assert.doesNotMatch(slack.replace(/[^\n]*→/g, ''), /좌·?우[^\n]*(따로|맞춤)/, 'Slack에 좌·우 맞춤 없음(바뀐 내용은 → 뒤 기준)');
  }
}

test('#261 판정: 가격 질문·문구/로고·부정·다른 옵션 거절·영어', () => {
  const cases = [
    ['좌우 현수막은 따로 제작하면 얼마인가요?', undefined],
    ['좌우 현수막 문구에 회사 로고를 추가해 주세요', undefined],
    ['좌우 현수막 문구는 "OO 축제"로 해 주세요', undefined],
    ['좌측 현수막 문구를 “함께 만드는 축제!”로 변경해 주세요.', undefined],
    ['좌우 현수막은 따로 제작하지 말아 주세요', []],
    ['좌우 현수막은 기본 디자인으로 해 주세요', []],
    ['좌우 맞춤 현수막은 모두 빼 주세요.', []],
    ['발전기는 필요 없어요. 좌우 현수막은 따로 제작해 주세요.', ['좌', '우']],
    ['발전기는 필요 없고 좌우 현수막은 따로 제작해 주세요', ['좌', '우']],
    ['좌우 현수막은 맞춤으로 하고 상단은 기본으로 해 주세요', ['좌', '우']],
    ['좌우 현수막 문구는 OO 축제로 따로 제작해 주세요', ['좌', '우']],
    ['좌우 모두 맞춤 현수막으로 넣어 주세요.', ['좌', '우']],
    ['좌우 현수막도 해 주세요', ['좌', '우']],
    ['좌측 맞춤 현수막을 추가해 주세요.', ['좌']],
    ['좌측만 따로 제작해 주세요', ['좌']],
    ['Please add custom banners on both sides.', ['좌', '우']],
    ['Custom banner on the left side only, please.', ['좌']],
    ['How much would custom side banners cost?', undefined],
    ["We don't need custom side banners.", []],
  ];
  for (const [t, want] of cases) assert.deepEqual(sidesFromText(t), want, t);
  const D = (arr) => sidesDecision(arr.map(([role, t]) => ({ role, text: t })));
  assert.equal(D([['assistant', '좌우 따로 제작할까요? 전기는 사용 가능하세요?'], ['user', '네 전기 가능해요']]), undefined, '여러 질문 뒤 "네"는 동의 아님');
  assert.deepEqual(D([['assistant', '좌측만 따로 제작할까요?'], ['user', '네']]), ['좌'], '물은 면만');
  assert.deepEqual(D([['assistant', '좌·우 옆면 현수막도 행사 문구로 따로 제작할까요?'], ['user', '네 해 주세요']]), ['좌', '우']);
  assert.deepEqual(D([['assistant', '좌·우 옆면 현수막도 행사 문구로 따로 제작할까요?'], ['user', '아니요 기본으로요']]), []);
  assert.deepEqual(D([['assistant', 'Would you like custom banners on both sides?'], ['user', 'Yes please']]), ['좌', '우']);
  // 기존 동의 유지·변경·철회
  const both = ['user', '좌우 모두 맞춤 현수막으로 넣어 주세요'];
  assert.deepEqual(D([both, ['assistant', '반영했어요.'], ['user', '좌우 현수막 문구는 OO로 해 주세요']]), ['좌', '우'], '문구 수정은 기존 동의 유지');
  assert.deepEqual(D([both, ['assistant', '반영했어요.'], ['user', '좌측은 빼 주세요']]), ['우'], '한쪽 취소');
  assert.deepEqual(D([both, ['assistant', '반영했어요.'], ['user', '좌측만 따로 제작해 주세요']]), ['좌'], '한쪽만으로 변경');
  assert.deepEqual(D([both, ['assistant', '반영했어요.'], ['user', '좌우 현수막은 따로 제작하지 말아 주세요']]), [], '철회');
});

test('#271 GPT 재검수 7543251256: 고르는 질문의 "네"·"네"+거절/가격/보류·보류 표현은 동의 아님, 동의 뒤 질문은 유지', () => {
  const D = (arr) => sidesDecision(arr.map(([role, t]) => ({ role, text: t })));
  const CHOICE = '좌·우 옆면 현수막을 따로 제작할까요, 아니면 기본 디자인으로 할까요?';
  const SINGLE = '좌·우 옆면 현수막도 행사 문구로 따로 제작할까요?';
  assert.equal(D([['assistant', CHOICE], ['user', '네 기본으로 해 주세요']]), undefined, '고르는 질문 + 기본');
  assert.equal(D([['assistant', CHOICE], ['user', '네']]), undefined, '고르는 질문 + 네(어느 쪽인지 모름)');
  assert.equal(D([['assistant', 'Custom side banners, or the standard design?'], ['user', 'Yes']]), undefined, '영어 고르는 질문');
  assert.deepEqual(D([['assistant', SINGLE], ['user', '네 안 할게요']]), [], '네 + 거절');
  assert.equal(D([['assistant', SINGLE], ['user', '네 가격만 알려 주세요']]), undefined, '네 + 가격 질문');
  assert.equal(D([['assistant', SINGLE], ['user', '네 생각해 볼게요']]), undefined, '네 + 보류');
  assert.deepEqual(D([['assistant', SINGLE], ['user', '네']]), ['좌', '우'], '하나만 물은 제작 질문 + 네는 동의(기존 유지)');
  for (const t of ['좌우 현수막 맞춤 제작은 생각 중이에요', '좌우 맞춤 현수막은 나중에 결정할게요', '좌우 현수막은 맞춤으로 할 수도 있어요', 'Maybe custom side banners later.']) assert.equal(sidesFromText(t), undefined, t);
  const both = ['user', '좌우 모두 맞춤 현수막으로 넣어 주세요'];
  assert.deepEqual(D([both, ['assistant', SINGLE], ['user', '네 가격만 알려 주세요']]), ['좌', '우'], '동의 뒤 가격 질문은 기존 결정 유지');
  assert.deepEqual(D([both, ['assistant', '반영했어요.'], ['user', '좌우 현수막은 얼마예요?']]), ['좌', '우'], '동의 뒤 단순 질문 유지');
});

test('#261 API: 모델이 잘못된 sideBanners를 보내도 동의 없음 → 0원, 고객 견적·상태·보드·Slack 명세 일치', async () => {
  for (const said of ['좌우 현수막은 따로 제작하면 얼마인가요?', '좌우 현수막 문구에 회사 로고를 추가해 주세요.', '좌우 현수막은 따로 제작하지 말아 주세요.', 'How much would custom side banners cost?']) {
    const r = await run([user(`${EVENT} ${said}`)], [calculate({ sideBanners: ['좌', '우'] }), lead(), text('예상 견적이에요.')]);
    assert.ok(r.meta.sidesConsentGuard, said);
    sameEverywhere(r, [], 0);
    assert.equal(r.quote.subtotal, 930000, said);
  }
  // 고르는 질문 + "네", 보류 표현 — 모델이 양쪽을 보내도 0원·접수 명세 일치(GPT 재검수 7543251256)
  for (const h of [[user(EVENT), bot('좌·우 옆면 현수막을 따로 제작할까요, 아니면 기본 디자인으로 할까요?'), user('네')], [user(`${EVENT} 좌우 맞춤 현수막은 나중에 결정할게요.`)]]) {
    const g = await run(h, [calculate({ sideBanners: ['좌', '우'] }), lead(), text('예상 견적이에요.')]);
    sameEverywhere(g, [], 0);
    assert.equal(g.quote.subtotal, 930000);
  }
  // 여러 질문 뒤 다른 질문에 "네"
  const h = [user(EVENT), bot('좌우 현수막도 따로 제작할까요? 전기는 사용 가능하세요?'), user('네 전기 가능해요')];
  const r = await run(h, [calculate({ sideBanners: ['좌', '우'] }), text('예상 견적이에요.')]);
  sameEverywhere(r, [], 0);
});

test('#261 API: 동의한 면만 — 좌측만 동의에 모델이 양쪽이면 좌측만, 다른 옵션 거절과 함께 동의, 영어 동의, 모델 누락 보완', async () => {
  const left = await run([user(`${EVENT} 좌측만 따로 제작해 주세요.`)], [calculate({ sideBanners: ['좌', '우'] }), lead(), text('예상 견적이에요.')]);
  sameEverywhere(left, ['좌'], 20000);
  const gen = await run([user(`${EVENT} 발전기는 필요 없어요. 좌우 현수막은 따로 제작해 주세요.`)], [calculate({ sideBanners: ['좌', '우'] }), lead(), text('예상 견적이에요.')]);
  assert.equal(gen.meta.sidesConsentGuard, undefined, '모델 값 그대로');
  sameEverywhere(gen, ['좌', '우'], 40000);
  const en = await run([user(`Busan Jung-gu, Basic coffee set 180 cups, Dec 24 2pm, power available. Please add custom banners on both sides. ${PHONE}`)], [calculate({ sideBanners: ['좌', '우'] }), text('Here is your estimate.')]);
  sameEverywhere(en, ['좌', '우'], 40000);
  const omit = await run([user(`${EVENT} 좌우 모두 맞춤 현수막으로 넣어 주세요.`)], [calculate(), text('예상 견적이에요.')]);
  sameEverywhere(omit, ['좌', '우'], 40000);
});

test('#261 API 회귀: 기존 동의 유지(문구 수정·시간 변경)·한쪽 취소·철회·비교 견적', async () => {
  const start = user(`${EVENT} 좌우 모두 맞춤 현수막으로 넣어 주세요.`);
  const first = await run([start], [calculate({ sideBanners: ['좌', '우'] }), lead(), text('예상 견적이에요.')]);
  sameEverywhere(first, ['좌', '우'], 40000);
  const h = (u) => [start, bot(first.reply), user(u)];
  // 시간 변경: 모델이 sideBanners를 빠뜨려도 기존 동의 유지
  const time = await run(h('시작을 15시로 바꿔 주세요.'), [calculate({ startTime: '15:00' }), lead({ isUpdate: true }), text('바꿨어요.')], first.state);
  sameEverywhere(time, ['좌', '우'], 40000);
  // 문구만 수정: 모델이 양쪽 그대로 보내면 유지
  const wording = await run(h('좌우 현수막 문구는 "OO 축제"로 해 주세요.'), [calculate({ sideBanners: ['좌', '우'] }), text('문구를 반영했어요.')], first.state);
  assert.deepEqual(wording.state.cond.sides, ['좌', '우'], '문구 수정은 기존 동의 유지'); // 접수 뒤 문구 수정은 재계산 없이 문구만 전달
  assert.doesNotMatch(wording.calls.slack.join('\n'), /좌·?우[^\n]*기본 디자인/);
  // 한쪽 취소: 모델이 양쪽을 보내도 우측만
  const drop = await run(h('좌측은 빼 주세요.'), [calculate({ sideBanners: ['좌', '우'] }), lead({ isUpdate: true }), text('바꿨어요.')], first.state);
  sameEverywhere(drop, ['우'], 20000);
  // 철회: 모델이 양쪽을 보내도 0
  const cancel = await run(h('좌우 현수막은 따로 제작하지 말아 주세요.'), [calculate({ sideBanners: ['좌', '우'] }), lead({ isUpdate: true }), text('바꿨어요.')], first.state);
  sameEverywhere(cancel, [], 0);
  // 비교 견적("…도 보여주세요"): 좌·우 비교 질문은 동의가 아님 — 모델이 넣어도 기존 결정 기준
  const base = await run([user(EVENT)], [calculate({ sideBanners: [] }), lead(), text('예상 견적이에요.')]);
  const cmp = await run([user(EVENT), bot(base.reply), user('좌우 현수막을 따로 제작하면 얼마인지 견적도 보여주세요.')], [calculate({ sideBanners: ['좌', '우'] }), text('비교 견적이에요.')], base.state);
  assert.equal(cmp.calls.slack.length, 0, '비교는 전달 0건');
  assert.equal(sideCost(cmp.quote), 0);
});

// 회귀 확인(수정 전에도 통과): 접수 뒤 문구만 보낸 말은 기존 문구 분리로 행사 조건에서 빠져 따로 제작으로 읽히지 않음
test('#261 회귀: 접수 뒤 "좌우 현수막 문구는 ○○로 해 주세요"는 상태·담당자 알림에 따로 제작으로 남지 않음', async () => {
  const start = user(`${EVENT} 좌우 현수막은 기본 디자인으로 해 주세요.`);
  const first = await run([start], [calculate({ sideBanners: [] }), lead(), text('예상 견적이에요.')]);
  const next = await run([start, bot(first.reply), user('좌우 현수막 문구는 "OO 축제"로 해 주세요.')], [text('문구를 전달할게요.')], first.state);
  assert.deepEqual(next.state.cond.sides || [], [], '상태는 기본 디자인 그대로');
  assert.doesNotMatch(next.calls.slack.join('\n'), /좌·?우[^\n]*(따로|맞춤)\s*제작|좌우현수막/, '담당자 알림에 따로 제작 없음');
});

test('#271 시험장: 좌·우 맞춤이 견적에 없으면 "포함해서 계산" 문장을 빼고, 모델에게도 알림(한국어·영어)', async () => {
  const ko = await run([user(`${EVENT} 좌우 현수막은 따로 제작하면 얼마인가요?`)],
    [calculate({ sideBanners: ['좌', '우'] }), text('좌·우 현수막을 따로 제작하는 금액도 이 조건에 포함해서 계산했어요. 견적을 확인해 주세요.')]);
  assert.equal(sideCost(ko.quote), 0);
  assert.doesNotMatch(ko.reply, /포함해서 계산/);
  assert.equal(ko.meta.sideClaimGuard, true);
  const en = await run([user(`Busan Jung-gu, Basic coffee set 180 cups, Dec 24 2pm, power available. How much would custom side banners cost? ${PHONE}`)],
    [calculate({ sideBanners: ['좌', '우'] }), text('This is the final quote, which will include the custom side banners and the transport fee. Let me know!')]);
  assert.equal(sideCost(en.quote), 0);
  assert.doesNotMatch(en.reply, /include the custom side banners/);
  // 동의했으면 "포함" 문장 그대로
  const ok = await run([user(`${EVENT} 좌우 모두 맞춤 현수막으로 넣어 주세요.`)], [calculate({ sideBanners: ['좌', '우'] }), text('좌·우 맞춤 현수막을 포함해서 계산했어요.')]);
  assert.match(ok.reply, /포함해서 계산/);
});

test('#271 시험장 4cf65f9: 좌·우 맞춤이 없으면 "따로 제작하는 것으로 반영"·조건 목록 "좌·우 현수막: … 따로 제작"도 빼고, 묻는 문장·기본 안내는 둠', async () => {
  const CQ = '좌·우 옆면 현수막을 따로 제작할까요, 아니면 기본 디자인으로 할까요?';
  const r = await run([user(EVENT), bot(CQ), user('네')], [calculate({ sideBanners: ['좌', '우'] }),
    text("좌·우 현수막은 '부산 겨울 축제' 문구로 따로 제작하는 것으로 반영했어요.\n- 좌·우 현수막: '부산 겨울 축제' 문구로 따로 제작\n- 전기: 220V 사용\n좌·우 현수막을 따로 제작할지도 정해 주세요.\n좌·우 현수막을 따로 제작하면 견적에 반영해 드려요.\n좌·우 현수막: 기본 디자인")]);
  assert.equal(sideCost(r.quote), 0);
  assert.doesNotMatch(r.reply, /제작하는 것으로 반영|현수막: '부산 겨울 축제' 문구로 따로 제작/);
  assert.match(r.reply, /전기: 220V 사용/);
  assert.match(r.reply, /따로 제작할지도 정해 주세요/, '묻는 문장은 둠');
  assert.match(r.reply, /따로 제작하면 견적에 반영해 드려요/, '"~하면" 조건 안내는 둠(시험장 3ffad02 참고)');
  assert.equal(r.meta.sideClaimGuard, true);
  // 동의했으면 그대로
  const ok = await run([user(`${EVENT} 좌우 모두 맞춤 현수막으로 넣어 주세요.`)], [calculate({ sideBanners: ['좌', '우'] }), text('좌·우 현수막은 따로 제작하는 것으로 반영했어요.\n- 좌·우 현수막: 맞춤 제작')]);
  assert.equal(sideCost(ok.quote), 40000);
  assert.equal(ok.meta.sideClaimGuard, undefined, '동의했으면 문장을 빼지 않음');
});

test('#271 시험장 R4: "발전기는 필요 없어요"를 전기 없음으로 읽지 않음 — 자가발전기 비용 0', async () => {
  const r = await run([user(`${EVENT} 발전기는 필요 없어요. 좌우 현수막은 따로 제작해 주세요.`)], [calculate({ sideBanners: ['좌', '우'] }), text('예상 견적이에요.')]);
  assert.equal(r.quote.costs.자가발전기, 0);
  assert.equal(sideCost(r.quote), 40000);
  assert.equal(r.quote.subtotal, 970000);
  // 전기 없다고 한 말은 그대로 전기 없음(자가발전기 비용)
  const no = await run([user(`부산 중구 베이직 커피 180잔, 12월 24일 14시, 전기 안 돼요. ${PHONE}`)], [calculate({ powerAvailable: false }), text('예상 견적이에요.')]);
  assert.ok(no.quote.costs.자가발전기 > 0);
});
