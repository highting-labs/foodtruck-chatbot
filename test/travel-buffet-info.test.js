const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
  SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});

const handler = require('../api/chat.js');
const snapshot = require('../src/menu/menu-snapshot.json');
const busanFee = 432123;   // 가상 보드 응답 값. 저장소 사본의 값과 다름을 검증한다.
const rows = snapshot.rows.filter((r) => r.name !== '강원도권').map((r) => {
  const fees = { '경상남도권': busanFee, '전라북도권': -1, '전라남도권': null, '제주·섬지역권': 567890 };
  return r.category === '출장비' && Object.hasOwn(fees, r.name) ? { ...r, unit_price: fees[r.name] } : r;
});
const modelText = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
const user = (content) => ({ role: 'user', content });
const won = (n) => n.toLocaleString('ko-KR') + '원';

async function run(t, messages, { state, script = [modelText('담당자에게 문의해 주세요.')] } = {}) {
  const calls = { model: [], logs: [], leads: [] };
  const json = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.startsWith('https://sb.test/rest/v1/site_menus?')) return json(rows);
    if (url === 'https://api.anthropic.com/v1/messages') { calls.model.push(body); assert.ok(script.length); return json(script.shift()); }
    if (url === 'https://sb.test/rest/v1/rpc/chat_log_add') { calls.logs.push(body); return json({}); }
    if (url === 'https://slack.test/lead' || url === 'https://sheet.test/lead') { calls.leads.push(body); return json({}); }
    throw new Error(`예상하지 않은 외부 호출: ${url}`);
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  await handler({ method: 'POST', headers: {}, body: { messages, state, page: 'test', sessionId: 'test-travel-buffet' } }, res);
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}

test('전국 출장비는 전 권역을 한 답에 표시하고 보드 금액이 유효한 경우에만 숫자를 안내', async (t) => {
  const r = await run(t, [user('전국 출장비를 권역별로 전부 알려 주세요')]);
  for (const row of snapshot.rows.filter((r) => r.category === '출장비')) {
    const line = r.reply.split('\n').find((l) => l.includes(row.name));
    assert.ok(line, row.name);
    const live = rows.find((x) => x.category === '출장비' && x.name === row.name);
    if (live?.unit_price >= 0 && live.unit_price !== null && !row.name.includes('제주')) assert.ok(line.includes(won(live.unit_price)), line);
    else { assert.match(line, /담당자.*확인/); assert.doesNotMatch(line, /\d+원/); }
  }
  assert.match(r.reply, /차량 1대/);
  assert.equal(r.calls.model.length, 0);
  assert.equal(r.calls.leads.length, 0);
});

test('부산과 지방 행사에는 해당 권역의 보드 금액만 안내', async (t) => {
  for (const [place, group] of [['부산 중구', '경상남도권'], ['울산', '경상남도권'], ['대구', '경상북도권']]) {
    await t.test(place, async (st) => {
      const r = await run(st, [user(`${place} 행사 출장비는 얼마인가요?`)]);
      assert.ok(r.reply.includes(group));
      assert.ok(r.reply.includes(won(rows.find((x) => x.name === group).unit_price)));
      assert.doesNotMatch(r.reply, /서울·경기남부|연락처|메뉴.*인분/);
      assert.equal(r.calls.model.length, 0);
    });
  }
});

test('제주·섬은 다른 권역 키워드와 섞여도 별도 확인, 금액이 비어 있는 내륙 권역도 별도 확인', async (t) => {
  for (const [message, group] of [['제주 출장비 알려 주세요', '제주·섬지역권'], ['목포 인근 섬 행사 출장비는요?', '제주·섬지역권'], ['강릉 출장비 얼마예요?', '강원도권']]) {
    await t.test(message, async (st) => {
      const r = await run(st, [user(message)]);
      assert.ok(r.reply.includes(group));
      assert.match(r.reply, /담당자.*확인/);
      assert.doesNotMatch(r.reply, /\d[\d,]*원/);
    });
  }
});

test('출장뷔페 구성 질문 한 번에 하·우·스와 밥·국·메인·반찬을 빠짐없이 안내', async (t) => {
  const r = await run(t, [user('출장뷔페 하·우·스 구성과 고를 수 있는 메뉴를 한 번에 알려 주세요')]);
  for (const item of ['메인 1개', '메인 2개', '메인 3개', '반찬 3개', '반찬 4개', '제철과일', '흑미', '백미',
    '김치콩나물국', '미역국', '어묵탕', '계란국', '우거지 된장국', '제육볶음', '간장제육볶음', '닭갈비', '돼지두루치기', '돈까스',
    '소세지야채볶음', '미니돈까스', '동그랑땡', '메추리알장조림', '김치', '무말랭이', '멸치볶음', '깻잎장아찌', '김자반', '어묵볶음', '콩나물무침']) assert.ok(r.reply.includes(item), item);
  assert.match(r.reply, /하[^\n]*백미만/);
  assert.doesNotMatch(r.reply, /연락처|몇 인분|\d[\d,]*원|\?/);
  assert.equal(r.calls.model.length, 0);
  assert.equal(r.calls.logs.length, 1);
});

test('메뉴·수량을 명시한 견적은 기존 모델 도구 흐름으로 보냄', async (t) => {
  const quote = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '부산', startTime: '14:00', powerAvailable: true };
  const result = { content: [{ type: 'tool_use', id: 'quote-test', name: 'calculate_quote', input: quote }], stop_reason: 'tool_use' };
  const r = await run(t, [user('부산에서 베이직세트 200잔 견적을 출장비 포함해서 내 주세요')], { script: [result, modelText('기존 견적 흐름을 이어갈게요.')] });
  assert.equal(r.calls.model.length, 2);
  assert.ok(r.calls.model[0].tools.some((tool) => tool.name === 'calculate_quote'));
  const logged = r.calls.logs[0].p_rows.find((row) => row.role === 'assistant');
  assert.equal(logged.meta.tools.find((tool) => tool.name === 'calculate_quote').costs.출장비, busanFee);
  assert.match(r.reply, /기존 견적 흐름/);
});

test('렌탈 상담 중 출장비를 물으면 기존 렌탈 도구와 안내를 유지', async (t) => {
  const r = await run(t, [user('부산 출장비는 얼마인가요?')], { state: { type: 'rental_event' }, script: [modelText('렌탈 출장비는 담당자가 확인해 드려요.')] });
  assert.equal(r.state.type, 'rental_event');
  assert.ok(r.calls.model[0].tools.some((tool) => tool.name === 'note_inquiry'));
  assert.match(r.reply, /렌탈 출장비는 담당자가 확인/);
  assert.ok(!r.reply.includes(won(busanFee)));
});
