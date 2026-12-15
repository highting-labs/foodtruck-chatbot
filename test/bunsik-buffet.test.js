// test/bunsik-buffet.test.js — 긴급 수정(이슈 #238 관련): 운영 보드 DB의 분식 세트 새 이름 견적, 출장뷔페 신규 메뉴판(메인 1개·2개, 200인분) 견적·안내
// 운영 이름 모양(12-04 site_menus)과 저장소 사본(snapshot) 두 경우를 모두 봄. 바깥 서비스는 전부 가짜 — 운영 DB·문자·시트에는 아무것도 가지 않음.
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'true', SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;

const SNAP = require('../src/menu/menu-snapshot.json').rows;
const row = (category, name, unit_price, sort_order) => ({ category, name, spec: '인', unit_price, type: 'menu', note: '', sort_order });
// 운영 공개 보기(site_menus) 12-04 모양: 분식 묶음 줄 대신 조합별 세트 줄, 실무에서 들어온 비슷한 이름(어떡 2ea·어묵 1ea)은 기본 메뉴판 밖
const LIVE = [
  ...SNAP.filter((r) => !/^(어떡\(|분식 [234]종|떡튀순어$)/.test(r.name)),
  row('분식류', '어떡 세트(어묵1ea, 물떡1ea)', 3000, 400),
  row('분식류', '떡튀순어 세트(떡볶이, 튀김4ea, 순대, 어묵2ea)', 10000, 430),
  row('분식류', '떡튀순 세트(떡볶이, 튀김4ea, 순대)', 8000, 431),
  row('분식류', '떡튀어 세트(떡볶이, 튀김4ea, 어묵2ea)', 8000, 432),
  row('분식류', '떡순어 세트(떡볶이, 순대, 어묵2ea)', 8000, 433),
  row('분식류', '떡순 세트(떡볶이, 순대)', 6000, 434),
  row('분식류', '떡튀 세트(떡볶이, 튀김4ea)', 6000, 435),
  row('분식류', '떡어 세트(떡볶이, 어묵2ea)', 6000, 436),
  row('분식류', '어묵(1ea)', 1300, 446),
  row('분식류', '어떡 세트(어묵2ea, 물떡1ea)', 4000, 456),
];
const SOURCES = { '운영 이름': LIVE, '사본(snapshot)': SNAP };

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const calls = { sms: [], sheet: [] };
let queue = [];
// 메뉴 모듈은 5분 캐시를 들고 있어 데이터마다 새로 읽음
function load(rows) {
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return rows ? json(200, rows) : json(500, {});
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) { calls.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(body); return json(200, {}); }
    if (u.startsWith('https://sb.test/') || u.startsWith('https://slack.test/')) return json(200, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  return {
    ms: require('../src/menu/menu-source.js'), qe: require('../src/quote/quote-engine.js'),
    menuApi: require('../api/menu.js'), chat: require('../api/chat.js'),
  };
}
const realFetch = global.fetch;
test.after(() => { global.fetch = realFetch; });
const Q = (items) => ({ items, region: '강남구', eventDate: '2026-12-20', startTime: '12:00', powerAvailable: true });

// ───────── 분식 세트 ─────────
const COMBOS = { 떡튀: 6000, 떡순: 6000, 떡튀순: 8000, 떡튀어: 8000, 떡순어: 8000, 떡튀순어: 10000, 어떡: 3000, '분식 4종': 10000, '분식 2종(떡튀)': 6000, '떡+튀+순': 8000 };
for (const [label, rows] of Object.entries(SOURCES)) {
  test(`분식 세트(${label}): 떡튀·떡순 6,000 / 떡튀순·떡튀어·떡순어 8,000 / 떡튀순어·분식 4종 10,000 / 어떡 3,000 견적`, async () => {
    const { qe } = load(rows);
    for (const [name, price] of Object.entries(COMBOS)) {
      const q = await qe.calculateQuote(Q([{ name, servings: 200 }]));
      assert.equal(q.status, 'ok', `${name}: ${q.status}`);
      assert.equal(q.items[0].unitPrice, price, name);
      assert.equal(q.items[0].amount, price * 200, name);
    }
  });

  test(`분식 세트(${label}): 떡어(떡볶이+어묵)는 판매 제외(12-14) — 보드에 줄이 있어도 견적·후보에 안 나오고 없는 메뉴로 처리`, async () => {
    const { qe, ms } = load(rows);
    const d = await ms.getMenuData();
    assert.ok(!d.menus.some((m) => /^떡어\s?세트/.test(m.name)) && !d.extras.some((m) => /^떡어\s?세트/.test(m.name)));
    for (const name of ['떡어', '떡어 세트', '떡어세트', '떡+어']) {
      const q = await qe.calculateQuote(Q([{ name, servings: 200 }]));
      assert.notEqual(q.status, 'ok', name);
      assert.equal(q.subtotal, undefined, name);
      assert.ok(!JSON.stringify(q).includes('떡어 세트('), name);   // 보드 메뉴 이름이 후보로 나오지 않음
    }
    assert.ok(!ms.menuPromptText(d).includes('떡어 세트'));
    const open = await qe.calculateQuote(Q([{ name: '분식 2종', servings: 200 }]));
    assert.ok(open.unknown[0].candidates.length >= 1 && open.unknown[0].candidates.every((c) => /떡튀|떡순/.test(c) && !/떡어/.test(c)), String(open.unknown[0].candidates));
  });

  test(`분식 세트(${label}): 조합을 안 정한 "분식 2종·3종"은 하나를 고르지 않고 후보를 보여 주며 확인`, async () => {
    const { qe } = load(rows);
    const two = /^(?:떡(?:튀|순|어) 세트\(|분식 2종\()/, three = /^(?:떡(?:튀순|튀어|순어) 세트\(|분식 3종\()/;
    for (const [name, combos] of [['분식 2종', two], ['분식 3종', three], ['분식 2종 세트', two]]) {
      const q = await qe.calculateQuote(Q([{ name, servings: 200 }]));
      assert.equal(q.status, 'unknown_menu', name);
      assert.equal(q.subtotal, undefined, name);
      assert.ok(q.unknown[0].candidates.length >= 1 && q.unknown[0].candidates.every((c) => combos.test(c)), `${name}: ${q.unknown[0].candidates}`);
    }
  });

  test(`간편 견적(${label}): /api/menu에 분식 세트·출장뷔페(최소 200) 포함, 예전 2만 원 뷔페 없음, 챗봇 견적과 같은 가격`, async () => {
    const { menuApi, ms } = load(rows);
    const res = { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
    await menuApi({ method: 'GET' }, res);
    assert.equal(res.code, 200);
    const names = res.body.menus.map((m) => m.n);
    for (const c of ['떡튀', '떡튀순', '떡튀순어', '어떡']) {
      const m = ms.findMenu(await ms.getMenuData(), c);
      assert.ok(m && names.includes(m.name), c);
      assert.equal(res.body.menus.find((x) => x.n === m.name).p, m.price, c);
    }
    assert.equal(res.body.menus.find((m) => m.n === '뷔페 하').p, 10000);
    assert.equal(res.body.menus.find((m) => m.n === '뷔페 우').p, 15000);
    assert.ok(!names.includes('뷔페 스'));
    assert.equal(res.body.cats.find((c) => c.c === '뷔페').min, 200);
  });
}

test('분식 세트 이름의 "튀김4ea"는 구성품 개수 — "튀김 2개씩"이어도 세트값을 개수 비례로 깎지 않음', async () => {
  const { eaCount, pricePortion } = require('../src/quote/portion-price.js');
  for (const n of ['떡튀 세트(떡볶이, 튀김4ea)', '떡어 세트(떡볶이, 어묵2ea)', '떡튀순어 세트(떡볶이, 튀김4ea, 순대, 어묵2ea)']) assert.equal(eaCount(n), null, n);
  assert.equal(pricePortion({ name: '떡튀 세트(떡볶이, 튀김4ea)', price: 6000 }, 2).status, 'manager');
  assert.equal(eaCount('미니붕어빵(5ea)'), 5);   // 한 가지 음식 ea는 그대로
  const { qe } = load(LIVE);
  const q = await qe.calculateQuote(Q([{ name: '떡튀', servings: 200 }]));
  assert.equal(q.items[0].unitPrice, 6000);
});

test('분식(운영 이름): 기본 메뉴판 밖의 비슷한 실무 메뉴(어떡 2ea·어묵 1ea)는 계속 담당자 확인, 기본 "어묵"은 2ea 2,500', async () => {
  const { qe } = load(LIVE);
  assert.equal((await qe.calculateQuote(Q([{ name: '어떡 세트(어묵2ea, 물떡1ea)', servings: 200 }]))).status, 'extra_menu');
  assert.equal((await qe.calculateQuote(Q([{ name: '어묵(1ea)', servings: 200 }]))).status, 'extra_menu');
  const q = await qe.calculateQuote(Q([{ name: '어묵', servings: 300 }]));
  assert.equal(q.status, 'ok'); assert.equal(q.items[0].unitPrice, 2500);
});

test('닭강정 큰컵(750cc) = 기본 메뉴 식사용 닭강정 12,000(요청 메뉴로 잘못 분류하지 않음), 중간컵 = 컵 닭강정 6,000', async () => {
  for (const rows of Object.values(SOURCES)) {
    const { qe } = load(rows);
    for (const name of ['닭강정(큰컵)', '큰컵 닭강정']) {
      const q = await qe.calculateQuote(Q([{ name, servings: 200 }]));
      assert.equal(q.status, 'ok', name); assert.equal(q.items[0].name, '닭강정'); assert.equal(q.items[0].unitPrice, 12000);
    }
    const c = await qe.calculateQuote(Q([{ name: '중간컵 닭강정', servings: 200 }]));
    assert.equal(c.items[0].name, '컵 닭강정'); assert.equal(c.items[0].unitPrice, 6000);
  }
});

// ───────── 출장뷔페 ─────────
test('뷔페 가격: 운영 메뉴판과 사본이 같은 값(하 10,000·우 15,000) — 사본으로 돌아가도 견적이 바뀌지 않음', () => {
  const p = (rows, n) => rows.find((r) => r.name === n).unit_price;
  for (const n of ['뷔페 하', '뷔페 우']) assert.equal(p(SNAP, n), p(LIVE, n));
  assert.equal(p(SNAP, '뷔페 하'), 10000); assert.equal(p(SNAP, '뷔페 우'), 15000);
});

for (const [label, rows] of Object.entries(SOURCES)) {
  test(`뷔페 견적(${label}): 메인 1개 10,000·메인 2개 15,000, 199인분은 최소 미달로 되묻고 200인분부터 계산, 2만 원 구성은 담당자 확인`, async () => {
    const { qe } = load(rows);
    const below = await qe.calculateQuote(Q([{ name: '뷔페 하', servings: 199 }]));
    assert.equal(below.status, 'below_min_servings');
    assert.equal(below.items[0].min, 200);
    assert.equal(below.subtotal, undefined);
    const ok = await qe.calculateQuote(Q([{ name: '1만원 뷔페', servings: 200 }]));
    assert.equal(ok.status, 'ok'); assert.equal(ok.items[0].name, '뷔페 하'); assert.equal(ok.items[0].amount, 2000000);
    const two = await qe.calculateQuote(Q([{ name: '뷔페 우', servings: 200 }]));
    assert.equal(two.status, 'ok'); assert.equal(two.items[0].unitPrice, 15000);
    const old = await qe.calculateQuote(Q([{ name: '뷔페 스', servings: 200 }]));
    assert.equal(old.status, 'extra_menu'); assert.equal(old.subtotal, undefined);
  });
}

test('뷔페 견적 → 담당자 전달: 견적 계산 뒤 접수하면 문자·시트에 뷔페 구성과 금액, "추가 요청 메뉴" 경고 없음', async () => {
  const { chat } = load(LIVE);
  calls.sms = []; calls.sheet = [];
  let id = 0;
  const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'bb' + ++id, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
  const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  queue = [tool('calculate_quote', Q([{ name: '뷔페 하', servings: 250 }])),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '뷔페 하 250', note: '메인 1개 1번(닭갈비/미역국/어묵볶음·콩나물무침·김치)' }),
    text('담당자에게 전달했어요.')];
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  await chat({ method: 'POST', headers: {}, body: { messages: [{ role: 'user', content: '1만원 뷔페 1번으로 250인분, 12월 20일 강남구 12시, 전기 돼요. 010-5555-0199' }], sessionId: 'bunsik-buffet-0001', page: 'test' } }, res);
  assert.equal(calls.sms.length, 1);
  assert.match(calls.sms[0], /뷔페 하/);
  assert.match(calls.sms[0], /2,500,000/);
  assert.doesNotMatch(calls.sms[0], /추가 요청 메뉴/);
  assert.equal(calls.sheet.length, 1);
  assert.match(JSON.stringify(calls.sheet[0]), /메인 1개 1번/);
});

// ───────── 테스터 #240 검수 반영 ─────────
test('답 다듬기: 뷔페 내부 이름(뷔페 하·우)은 "메인 1개·2개 구성"으로, "뷔페 하나·하고" 같은 말은 그대로', () => {
  const { buffetDisplayNames: f } = require('../src/chat/reply-guards.js');
  assert.equal(f('메인 1개 구성(뷔페 하)으로 계산했어요'), '메인 1개 구성으로 계산했어요');
  assert.equal(f('1만원 2번(메인 1개 구성, 뷔페 하) 300인분'), '1만원 2번(메인 1개 구성) 300인분');
  assert.equal(f('- 뷔페 우 200인분 × 15,000원'), '- 출장뷔페(메인 2개 구성) 200인분 × 15,000원');
  assert.equal(f('출장뷔페 하 구성으로'), '출장뷔페(메인 1개 구성)으로');
  assert.equal(f('출장뷔페 하 (메인 1개 구성) 300인분'), '출장뷔페(메인 1개 구성) 300인분');
  assert.equal(f('뷔페 우(메인 2개 구성)로 할게요'), '출장뷔페(메인 2개 구성)로 할게요');
  for (const s of ['뷔페 하나만 할게요', '뷔페 하고 커피도요']) assert.equal(f(s), s);
});

test('답 다듬기: 조합 없이 "분식 2종·3종"만 말했고 답이 조합을 묻지 않으면 정해진 조합 질문 한 줄', () => {
  const { bunsikComboAsk: f } = require('../src/chat/reply-guards.js');
  assert.match(f('분식 중 어떤 메뉴 2가지로 하실까요?', '분식 2종 200인분이요'), /분식 2종은 떡튀\(떡볶이\+튀김\)·떡순\(떡볶이\+순대\) 중에서 골라 주세요\.$/);
  assert.match(f('어떤 걸로 하실까요?', '분식 3종으로요'), /떡튀순·떡튀어·떡순어 중에서/);
  assert.equal(f('떡튀·떡순 중 어떤 걸로 하실까요?', '분식 2종 200인분'), '떡튀·떡순 중 어떤 걸로 하실까요?');   // 모델이 이미 물음
  assert.equal(f('계산했어요.', '분식 2종 떡순으로 200인분'), '계산했어요.');   // 조합을 정함
  assert.equal(f('Which ones?', '분식 2종', true), 'Which ones?');
  // 조합을 풀어 말했거나 이미 접수한 답이면 묻지 않음(리뷰 #240 3번)
  assert.equal(f('200인분으로 계산했어요.', '분식 2종 떡볶이랑 튀김으로 200인분'), '200인분으로 계산했어요.');
  assert.equal(f('담당자에게 전달했어요.\n\n✅ 상담 접수 완료 — 담당자에게 전달됐어요', '분식 3종으로 해 주세요'), '담당자에게 전달했어요.\n\n✅ 상담 접수 완료 — 담당자에게 전달됐어요');
});

test('대화 끝까지: "분식 2종 200인분"에 모델이 낱개 메뉴를 물어도 답에 조합 질문이 붙음', async () => {
  const { chat } = load(LIVE);
  queue = [{ content: [{ type: 'text', text: '분식 중 어떤 메뉴 2가지로 하실지 알려 주세요.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }];
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  await chat({ method: 'POST', headers: {}, body: { messages: [{ role: 'user', content: '분식 2종 200인분이요' }], sessionId: 'bunsik-buffet-0002', page: 'test' } }, res);
  assert.match(res.body.reply, /떡튀\(떡볶이\+튀김\)·떡순\(떡볶이\+순대\) 중에서 골라 주세요/);
});
