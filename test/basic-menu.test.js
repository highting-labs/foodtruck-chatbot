// test/basic-menu.test.js — 기본 응대 메뉴(사무실 확정 엑셀) vs 보드에만 있는 추가 요청 메뉴(사용자 결정 12-01)
// 기본 메뉴만 소개·견적, 추가 요청 메뉴는 금액 없이 담당자 확인으로 넘기고 접수 알림에 표시. 바깥 서비스는 전부 가짜.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
// 보드 메뉴판: 사본에 지금 보드에만 있는 메뉴(고구마라떼·뿌링클호떡 — 떡어 세트 줄도 넣어 두되 챗봇은 무시)를 더한 것
const rows = [...require('../src/menu/menu-snapshot.json').rows,
  { category: '커피음료', name: '고구마라떼', spec: '인', unit_price: 4000, type: 'menu', note: '', sort_order: 15 },
  { category: '분식류', name: '떡어 세트', spec: '인', unit_price: 6000, type: 'menu', note: '', sort_order: 999 },
  { category: '겨울간식', name: '뿌링클호떡', spec: '인', unit_price: 3000, type: 'menu', note: '', sort_order: 999 }];

const handler = require('../api/chat.js');
const { extrasSaid } = handler;
const { calculateQuote } = require('../src/quote/quote-engine.js');
const { getMenuData, menuPromptText } = require('../src/menu/menu-source.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'b' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const realFetch = global.fetch;
let queue = [], sms = [], sheet = [];
test.before(() => {
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return json(200, rows);
    if (u.startsWith('https://api.anthropic.com/')) return json(200, queue.shift());
    if (u.startsWith('https://api.solapi.com/')) { sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
    if (u === 'https://sheet.test/hook') { sheet.push(body); return json(200, {}); }
    if (u.startsWith('https://sb.test/') || u.startsWith('https://slack.test/')) return json(200, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
});
test.after(() => { global.fetch = realFetch; });

test('메뉴판 글: 기본 메뉴만 가격과 함께, 보드에만 있는 메뉴는 이름만 "추가 요청 메뉴"로', async () => {
  const d = await getMenuData();
  const names = d.extras.map((x) => x.name);
  for (const n of ['고구마라떼', '팝콘(소)', '버터떡', '소프트아이스크림', '아츄(젤라또)', '냉소바', '뿌링클호떡']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('떡어 세트') && !d.menus.some((m) => /^떡어/.test(m.name)));   // 떡어 세트는 판매 제외(12-14) — 보드에 줄이 남아 있어도 추가 요청 메뉴로도 안 올림
  assert.ok(!d.menus.some((m) => names.includes(m.name)));
  assert.ok(d.menus.some((m) => m.name === '아츄(스쿱)') && d.menus.some((m) => m.name === '스팸마요 덮밥'));
  const t = menuPromptText(d);
  assert.doesNotMatch(t, /팝콘\(소\) 3,500/);
  assert.match(t, /# 추가 요청 메뉴 \(기본 메뉴판 밖 — 담당자 확인\)\n[^\n]*팝콘\(소\)/);
});

test('견적: 추가 요청 메뉴만이면 계산하지 않고, 기본 메뉴와 섞이면 기본 메뉴만 계산', async () => {
  const only = await calculateQuote({ items: [{ name: '팝콘', servings: 200 }], region: '강남구' });
  assert.equal(only.status, 'extra_menu');
  assert.deepEqual(only.extraMenus, ['팝콘(소)']);
  assert.equal(only.subtotal, undefined);
  const mix = await calculateQuote({ items: [{ name: '츄러스(30cm)', servings: 200 }, { name: '버터떡', servings: 200 }], region: '강남구' });
  assert.equal(mix.status, 'ok');
  assert.deepEqual(mix.extraMenus, ['버터떡']);
  assert.deepEqual(mix.items.map((i) => i.name), ['츄러스(30cm)']);
  assert.ok(mix.notes.some((n) => /추가 요청 메뉴/.test(n)));
  // 기본 메뉴의 아츄는 그대로 계산, 아츄(젤라또)는 추가 요청
  assert.equal((await calculateQuote({ items: [{ name: '아츄', servings: 200 }], region: '강남구' })).status, 'ok');
  assert.equal((await calculateQuote({ items: [{ name: '아츄(젤라또)', servings: 200 }], region: '강남구' })).status, 'extra_menu');
});

test('손님 말에서 추가 요청 메뉴 찾기: 다른 말의 일부·기본 메뉴와 겹치는 이름은 잘못 잡지 않음', async () => {
  const { extras } = await getMenuData();
  assert.deepEqual(extrasSaid(extras, ['팝콘도 같이 되나요?']), ['팝콘(소)']);
  assert.deepEqual(extrasSaid(extras, ['클래식에 꿀고구마라떼 넣어 주세요']), []);
  assert.deepEqual(extrasSaid(extras, ['고구마라떼 200잔']), ['고구마라떼']);
  assert.deepEqual(extrasSaid(extras, ['아츄 200개요']), []);
  assert.deepEqual(extrasSaid(extras, ['아츄 젤라또로 할게요']), ['아츄(젤라또)']);
  // 12-04 신규 메뉴판: 메인 1개·2개 구성(뷔페 하·우)은 기본 메뉴 — 예전 2만 원 구성만 추가 요청
  assert.deepEqual(extrasSaid(extras, ['출장뷔페도 하시나요?']), []);
  assert.deepEqual(extrasSaid(extras, ['1만원 뷔페 2번으로 300인분이요']), []);
  assert.deepEqual(extrasSaid(extras, ['2만원 뷔페도 되나요?']), ['출장뷔페(예전 2만 원 구성)']);
  assert.deepEqual(extrasSaid(extras, ['뷔페 스로 할게요']), ['출장뷔페(예전 2만 원 구성)']);
  // 다른 금액 안의 "20000"·"2만원"은 2만 원 구성이 아님(리뷰 #240 1번)
  for (const s of ['뷔페 예산 200000원 정도예요', '뷔페 12만원어치', '120,000원 뷔페 되나요?']) assert.deepEqual(extrasSaid(extras, [s]), [], s);
  assert.deepEqual(extrasSaid(extras, ['뷔페 20,000원짜리요']), ['출장뷔페(예전 2만 원 구성)']);
});

test('접수 알림: 손님이 추가 요청 메뉴를 말했으면 맨 위 경고·상태 표시·시트 메모(모델이 메모를 빠뜨려도)', async () => {
  sms = []; sheet = [];
  queue = [tool('calculate_quote', { items: [{ name: '츄러스(30cm)', servings: 200 }, { name: '버터떡', servings: 200 }], region: '강남구', eventDate: '2026-12-20', startTime: '12:00', powerAvailable: true, sideBanners: [] }),
    tool('submit_lead', { contactName: '미기재', phone: '010-5555-0199', menu: '츄러스 200' }), text('**합계 700,000원** (확정 전 예상 금액)')];
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  await handler({ method: 'POST', body: { messages: [{ role: 'user', content: '츄러스 200개랑 버터떡 200개, 12월 20일 강남구 12시, 전기 돼요, 현수막은 기본만. 010-5555-0199' }], sessionId: 'basic-menu-0001', page: 'test' }, headers: {} }, res);
  assert.equal(sms.length, 1);
  assert.match(sms[0], /상태: [^\n]*추가 요청 메뉴 — 담당자 확인/);
  assert.match(sms[0], /⚠ 추가 요청 메뉴 문의: 버터떡 — 기본 메뉴판 밖이라 챗봇은 금액을 안내하지 않음, 가능 여부·금액 담당자 확인/);
  assert.match(String(sheet[0].note), /\[추가 요청 메뉴\] 버터떡/);
});

test('엑셀과 보드 가격이 다른 스팸마요 덮밥은 챗봇에서만 엑셀 가격 8,000원(보드 9,000원이어도)', async () => {
  const d = await getMenuData();
  assert.equal(d.menus.find((m) => m.name === '스팸마요 덮밥').price, 8000);
  const q = await calculateQuote({ items: [{ name: '스팸마요 덮밥', servings: 100 }], region: '강남구' });
  assert.equal(q.items[0].unitPrice, 8000);
  assert.equal(q.items[0].amount, 800000);
});
