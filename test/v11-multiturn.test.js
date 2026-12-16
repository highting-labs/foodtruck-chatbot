// v11 실무 수동 테스트(12-16, 운영 fa13c47)의 손님 입력 순서를 그대로 엔진에 넣어 보는 회귀
// 모델은 운영 기록 그대로 기본 메뉴 이름("미니붕어빵(5ea)", "어묵(2ea+국물)")을 넘긴다고 가정
const test = require('node:test');
const assert = require('node:assert/strict');

async function withEngine(fn) {
  const SNAP = require('../src/menu/menu-snapshot.json').rows;
  const row = (category, name, unit_price) => ({ category, name, spec: '인', unit_price, type: 'menu', note: '', sort_order: 999 });
  // 운영과 같이 개수별 줄은 금액 없는 줄(직원 문의)
  const rows = [...SNAP, row('겨울간식', '미니붕어빵(2ea)', null), row('겨울간식', '미니붕어빵(3ea)', null), row('겨울간식', '미니붕어빵(4ea)', null), row('겨울간식', '군밤(5ea)', null)];
  const saved = { fetch: global.fetch, env: { ...process.env } };
  Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test' });
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  global.fetch = async () => ({ ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) });
  try { await fn(require('../src/quote/quote-engine.js')); } finally {
    global.fetch = saved.fetch; process.env = saved.env;
    for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  }
}
const prices = (q) => q.items.map((i) => [i.name, i.unitPrice]);

test('v11 P0-1: 4개짜리 뒤 "그냥 기본으로 해주세요" → 기본 5ea 3,500원, 합계 1,850,000원', () => withEngine(async (qe) => {
  const texts = ['용인에서 미니붕어빵 500인분 주문하고 싶어요. 전기 사용 가능해요.', '미니붕어빵(2ea)로 하면 얼마예요?', '3ea로 바꿔주세요.', '4개짜리로 하면요?', '1개씩만 주면 얼마인가요?', '그냥 기본으로 해주세요.'];
  const input = { items: [{ name: '미니붕어빵(5ea)', servings: 500 }], region: '용인', powerAvailable: true };
  // 중간 단계도 순서대로: 3ea → 2,100 / 4개짜리 → 2,800
  assert.deepEqual(prices(await qe.calculateQuote({ ...input, userTexts: texts.slice(0, 3) })), [['미니붕어빵(3ea)', 2100]]);
  assert.deepEqual(prices(await qe.calculateQuote({ ...input, userTexts: texts.slice(0, 4) })), [['미니붕어빵(4ea)', 2800]]);
  const q = await qe.calculateQuote({ ...input, userTexts: texts });
  assert.equal(q.status, 'ok');
  assert.deepEqual(prices(q), [['미니붕어빵(5ea)', 3500]]);
  assert.equal(q.subtotal, 1850000);
  // 연락처 제출 턴(손님 말이 하나 더 붙어도) 그대로
  const lead = await qe.calculateQuote({ ...input, userTexts: [...texts, '견적서 받을 곳: 010-0000-0101'] });
  assert.equal(lead.subtotal, 1850000);
  for (const reset of ['기본으로요', '원래대로 해 주세요', '그냥 처음 거로 할게요', '5개짜리로 할게요', '미니붕어빵 기본으로 해 주세요'])
    assert.deepEqual(prices(await qe.calculateQuote({ ...input, userTexts: [...texts.slice(0, 4), reset] })), [['미니붕어빵(5ea)', 3500]], reset);
  // 되돌리려는 말을 다 읽지 못하면 앞서 정한 4ea 금액을 현재 견적으로 쓰지 않음(담당자 확인)
  const unsure = await qe.calculateQuote({ ...input, userTexts: [...texts.slice(0, 4), '기본 5개로 해주세요'] });
  assert.equal(unsure.status, 'portion_unconfirmed');
  // 다른 조건의 "기본"은 개수 복귀가 아님
  assert.deepEqual(prices(await qe.calculateQuote({ ...input, userTexts: [...texts.slice(0, 4), '현수막은 기본으로 해주세요'] })), [['미니붕어빵(4ea)', 2800]]);
}));

test('v11 P0-2·3: 미니붕어빵 3ea·어묵 1ea 각 300인분 → 정정·현수막·박스가 이어져도 2,100/1,300, 합계 1,120,000원', () => withEngine(async (qe) => {
  const texts = ['용인에서 미니붕어빵 3ea, 어묵 1ea 각 300인분 주문하려고요. 전기 가능해요.', '붕어빵은 4개짜리 말고 3개짜리로 해주세요.', '현수막은 3개짜리로 해주세요.', '박스 포장은 4개짜리로요.'];
  const input = { items: [{ name: '미니붕어빵(5ea)', servings: 300 }, { name: '어묵(2ea+국물)', servings: 300 }], region: '용인', powerAvailable: true };
  for (let n = 1; n <= texts.length; n++) {
    const q = await qe.calculateQuote({ ...input, userTexts: texts.slice(0, n) });
    assert.equal(q.status, 'ok', texts[n - 1]);
    assert.deepEqual(prices(q), [['미니붕어빵(3ea)', 2100], ['어묵(1ea+국물)', 1300]], texts[n - 1]);
    assert.equal(q.subtotal, 1120000, texts[n - 1]);
  }
}));

test('v11 P1-8: 견적 조건을 묻는 답에는 서버가 연락처 안내를 붙이지 않음(급한 연락 요청은 그대로)', () => {
  const { fixNoLeadReply } = require('../src/chat/lead-marks.js');
  const ask = '메뉴와 인분 수를 알려 주시면 바로 견적을 계산해 드릴게요. 아래 2가지만 알려 주세요.\n1. 메뉴와 인분 수\n2. 전기 지원 가능 여부\n담당자에게 전달해 드릴게요.';
  assert.doesNotMatch(fixNoLeadReply(ask, { urgent: false, hasContact: false }).reply, /연락처를 남겨 주시면/);
  assert.match(fixNoLeadReply('견적은 이래요. 담당자에게 전달해 드릴게요.', { urgent: false, hasContact: false }).reply, /연락처를 남겨 주시면/);
  assert.match(fixNoLeadReply(ask, { urgent: true, hasContact: false }).reply, /연락처를 남겨 주시면/);
});

test('v11 P1-8: 조건을 묻는 단계 지시에 "날짜가 정해지면 금액" 금지가 들어 있음', () => {
  const src = require('fs').readFileSync(require.resolve('../src/chat/quote-tool.js'), 'utf8');
  assert.match(src, /금액이 조건에 달린 것처럼 말하지 마세요\(v11\)/);
});

test('v11 독립 검수: 띄어 쓴 다른 메뉴 이름·질문형 되돌리기·다른 조건의 "기본/처음"', () => {
  const { portionRequests } = require('../src/quote/portion-price.js');
  const menus = require('../src/menu/menu-snapshot.json').rows.filter((r) => r.unit_price).map((r) => ({ name: r.name, price: r.unit_price }));
  const r = (t) => Object.fromEntries(portionRequests(['미니붕어빵 300인분 3개씩', t], menus));
  assert.deepEqual(r('일반 붕어빵 1개짜리로 할게요'), { 미니붕어빵: 3, 일반붕어빵: 1 });   // 미니붕어빵 단가를 내리지 않음
  assert.deepEqual(r('붕어빵은 2개짜리로요'), { 미니붕어빵: 2 });
  for (const t of ['처음 문의드려요', '기본 전기 사용 가능해요', '주소는 기본으로 용인이에요', '기본 옵션으로 해주세요', '기본으로 하면 얼마예요?']) assert.deepEqual(r(t), { 미니붕어빵: 3 }, t);
  for (const t of ['기본 5개로 해주세요', '기본으로 가면 되나요?']) assert.deepEqual(r(t), { 미니붕어빵: 'ambiguous' }, t);
  assert.deepEqual(r('그냥 기본으로 해주세요'), { 미니붕어빵: null });
  const { fixNoLeadReply } = require('../src/chat/lead-marks.js');
  assert.match(fixNoLeadReply('담당자에게 전달해 드릴게요. 궁금한 점은 알려 주세요', { urgent: false, hasContact: false }).reply, /연락처를 남겨 주시면/);
});

test('v11 V5 실제 모델: "날짜와 시간이 정해지면 견적을 정리해 드릴게요"류 문장은 빼고 조건 질문은 남김', () => {
  const { dropDateGatedQuote } = require('../src/chat/reply-finish.js');
  for (const s of ['날짜와 시간이 정해지면 바로 견적을 정리해 드릴게요.', '견적 금액은 행사 날짜와 배식 시작 시각을 알아야 정리할 수 있어요.', '금액 안내는 행사 날짜와 배식 시작 시각을 알려 주시면 바로 정리해 드릴게요.', '금액은 날짜와 시간이 정해지면 바로 안내해 드릴게요.'])
    assert.equal(dropDateGatedQuote('간편세트 300잔으로 변경했어요. ' + s + '\n\n1. 행사 날짜\n2. 배식 시작 시각 (모르시면 비워 두셔도 돼요)'), '간편세트 300잔으로 변경했어요.\n\n1. 행사 날짜\n2. 배식 시작 시각 (모르시면 비워 두셔도 돼요)', s);
  const keep = '행사 날짜를 알려 주시면 견적서에 함께 적어 드릴게요. 날짜를 주시면 바로 금액을 계산해 드릴게요?';
  assert.match(dropDateGatedQuote(keep), /견적서에 함께 적어/);
});

test('v11 V2 실제 모델: 물건 개수를 메뉴 개수로 말하지 말라는 지침', () => {
  const src = require('fs').readFileSync(require.resolve('../src/knowledge/knowledge.js'), 'utf8');
  assert.match(src, /물건의 개수\("현수막은 3개짜리로"/);
});
