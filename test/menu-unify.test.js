// test/menu-unify.test.js — 이슈 #238 메뉴 통일: 신규 고객 메뉴판 7장(2026-12-04 승인)과 챗봇·간편 견적의 메뉴·가격 일치 회귀 시험
// 공통 기준: foodtruck-board#88. 메뉴·가격의 원본은 보드 DB 하나 — 아래 PUBLIC_BOARD는 원본이 아니라 "고객 메뉴판에 찍힌 공개 가격"을 확인하는 기대값.
// 지금 통과해야 하는 것은 회귀 방지, 아직 안 되는 것은 todo(공개 데이터 계약 확정·사용자 결정 뒤 구현 — 이유를 todo 문구에 적음).
// 바깥 서비스는 전부 가짜. 운영 DB에는 아무것도 가지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test' });

// 신규 고객 메뉴판 7장의 공개 가격(원) — 메뉴판 글자 그대로, 12-04 실무 정정(최신 메뉴판 2장·review_r2) 우선. 원가·내부 단가 없음
const PUBLIC_BOARD = {
  coffee: { '클래식세트': 4000, '실속세트': 3000, '간편세트': 3300, '베이직세트': 3500 },
  snack: { '츄러스(30cm)': 3000, '핫바': 3500, '소떡소떡': 3500, '그릴소세지': 3500, '옛날핫도그': 3500, '미니붕어빵(5ea)': 3500, '회오리감자': 4000,
    '페스츄리핫도그': 4500, '감자핫도그': 4500, '후라이드닭꼬치': 4500, '닭꼬치': 5000, '타코야끼': 5000, '컵닭강정': 6000 },
  bunsik: { '떡볶이': 4000, '튀김': 3500, '순대': 3500, '어묵(2ea)': 2500, '어떡': 3000, '분식2종': 6000, '분식3종': 8000, '분식4종': 10000 },
  dessert: { '쿠키': 2000, '휘낭시에': 3500, '마들렌': 3500, '마카롱': 3500, '대만샌드위치': 3500, '컵솜사탕': 3500, '스쿱아이스크림': 3500,
    '젤라또아이스크림': 4500, '컵과일(9oz)': 5000, '컵과일(12oz)': 6000, '뉴욕식 핫도그': 5000, '크로와상샌드위치': 5000, '클럽샌드위치': 6000 },
  winter: { '씨앗호떡': 2500, '옛날 꿀 호떡': 2500, '호빵': 2500, '군밤': 3500, '일반붕어빵': 3000, '꿀 가래떡 꼬치(2ea)': 2500, '뱅쇼': 6000 },
  summer: { '음료 3종': 3300, '토핑 스쿱아이스크림': 5000, '토핑 젤라또아이스크림': 6000, '아츄': 6000,
    '수박화채': 5000, '수박주스': 5500, '팥빙수': 5000, '망고빙수': 6000, '베리빙수': 6000, '아이스크림빙수': 7000 },
  meal: { '제육 덮밥': 8000, '간장제육 덮밥': 8000, '치킨마요 덮밥': 8000, '스팸마요 덮밥': 8000, '돈까스마요 덮밥': 9000, '짜장군만두 덮밥': 9000,
    '돈까스카레 덮밥': 10000, '닭갈비 덮밥': 10000, '간장닭갈비 덮밥': 10000, '불닭 덮밥': 10000, '흑돼지 덮밥': 10000, '규동': 10000, '소불고기덮밥': 10000,
    '돈토로동': 12000, '스테이크 덮밥': 13000, '잔치국수': 7500, '어묵우동': 8000, '비빔국수': 9000, '볶음우동': 9000, '냉우동': 9000, '짜장면': 9000, '야끼소바': 10000,
    '떡국': 8500, '비빔밥': 11000, '닭강정': 12000, '오코노미야끼': 10000, '닭목살구이': 14000, '소세지플래터': 14000, '치킨윙봉': 15000, '목살 플래터': 15000,
    '감바스알하이오': 15000, '부채살 큐브스테이크': 18000 },
  buffet: { '뷔페 1만원': 10000, '뷔페 1.5만원': 15000 },
};
const ALL_BOARD = Object.assign({}, ...Object.values(PUBLIC_BOARD));

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const SNAP = require('../src/menu/menu-snapshot.json').rows;
// 운영 공개 보기(site_menus)의 12-04 실제 이름 모양 — 분식 세트가 "떡튀 세트(떡볶이, 튀김4ea)"처럼 바뀌었고, 실무에서 들어온 요청 메뉴는 가격이 비어 있음(NULL)
const LIVE_LIKE = [
  ...SNAP.filter((r) => !/^(어떡\(|분식 [234]종|떡튀순어$)/.test(r.name)),
  { category: '분식류', name: '어떡 세트(어묵1ea, 물떡1ea)', spec: '인', unit_price: 3000, type: 'menu', note: '', sort_order: 400 },
  { category: '분식류', name: '떡튀순어 세트(떡볶이, 튀김4ea, 순대, 어묵2ea)', spec: '인', unit_price: 10000, type: 'menu', note: '', sort_order: 430 },
  { category: '분식류', name: '떡튀순 세트(떡볶이, 튀김4ea, 순대)', spec: '인', unit_price: 8000, type: 'menu', note: '', sort_order: 431 },
  { category: '분식류', name: '떡튀 세트(떡볶이, 튀김4ea)', spec: '인', unit_price: 6000, type: 'menu', note: '', sort_order: 435 },
  { category: '분식류', name: '떡순 세트(떡볶이, 순대)', spec: '인', unit_price: 6000, type: 'menu', note: '', sort_order: 434 },
  { category: '뷔페', name: '뷔페 하', spec: '인', unit_price: 10000, type: 'menu', note: '', sort_order: 900 },
  { category: '뷔페', name: '뷔페 우', spec: '인', unit_price: 15000, type: 'menu', note: '', sort_order: 901 },
  { category: '뷔페', name: '뷔페 스', spec: '인', unit_price: 20000, type: 'menu', note: '', sort_order: 902 },
  { category: '기타 메뉴', name: '회오리감자(소)', spec: '인', unit_price: null, type: 'menu', note: '', sort_order: 2000 },
  { category: '기타 메뉴', name: '팟타이', spec: '인', unit_price: null, type: 'menu', note: '', sort_order: 2010 },
];

// 메뉴 모듈은 5분 캐시를 들고 있어, 장면마다 새로 읽음
function load(rows) {
  for (const k of Object.keys(require.cache)) if (/[\\/]src[\\/](menu|quote)[\\/]/.test(k) || /[\\/]api[\\/]menu\.js$/.test(k)) delete require.cache[k];
  global.fetch = async (url) => {
    if (String(url).startsWith('https://sb.test/rest/v1/site_menus')) return json(200, rows);
    throw new Error('시험이 모르는 주소로 나감: ' + url);
  };
  return { ms: require('../src/menu/menu-source.js'), qe: require('../src/quote/quote-engine.js'), photos: require('../src/menu/food-photos.js'), menuApi: require('../api/menu.js') };
}
const realFetch = global.fetch;
test.after(() => { global.fetch = realFetch; });
const findPrice = (ms, d, name) => { const m = ms.findMenu(d, name) || ms.findMenu(d, name.replace(/\s*\(.*$/, '')); return m ? m.price : undefined; };

// ───────── 지금 지켜야 하는 것(회귀) ─────────
test('신규 메뉴판: 챗봇이 기본 메뉴로 찾는 메뉴는 메뉴판 공개 가격과 같음(스팸마요 8,000 포함)', async () => {
  const { ms } = load(SNAP); const d = await ms.getMenuData();
  const diff = Object.entries(ALL_BOARD).map(([n, p]) => [n, p, findPrice(ms, d, n)]).filter(([, p, got]) => got !== undefined && got !== p);
  assert.deepEqual(diff, []);
  assert.equal(findPrice(ms, d, '스팸마요 덮밥'), 8000);
});

test('챗봇·간편 견적 일치: 간편 견적 API(/api/menu)와 챗봇 견적이 같은 메뉴·가격을 씀', async () => {
  const { ms, menuApi, qe } = load(SNAP); const d = await ms.getMenuData();
  const res = { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(o) { this.body = o; return this; } };
  await menuApi({ method: 'GET' }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.menus.map((m) => [m.n, m.p]), d.menus.map((m) => [m.name, m.price]));
  let checked = 0;
  for (const m of res.body.menus) {
    const q = await qe.calculateQuote({ items: [{ name: m.n, servings: 300 }], region: '강남구' });
    if (q.status === 'ok') { assert.equal(q.items[0].unitPrice, m.p, m.n); checked++; }
  }
  assert.ok(checked >= res.body.menus.length * 0.8, `견적이 나온 메뉴 ${checked}/${res.body.menus.length}`);   // 비교가 실제로 돌았는지
});

test('요청 메뉴(가격 있음): 기본 메뉴판 밖이면 금액·자동 견적 없이 담당자 확인', async () => {
  const { qe } = load(LIVE_LIKE);
  const q = await qe.calculateQuote({ items: [{ name: '뷔페 스', servings: 300 }], region: '강남구' });
  assert.equal(q.status, 'extra_menu');
  assert.equal(q.subtotal, undefined);
});

test('사진: 컵닭강정·닭강정 구분, 숯불치킨 사진 없음, 사진 파일이 다 있음', () => {
  const { photos } = load(SNAP);
  assert.deepEqual(photos.foodPhotosFor('컵닭강정 200개').map((p) => p.name), ['컵 닭강정']);
  assert.deepEqual(photos.foodPhotosFor('닭강정 100인분').map((p) => p.name), ['닭강정']);
  assert.deepEqual(photos.foodPhotosFor('숯불치킨'), []);
  const fs = require('fs');
  assert.deepEqual(photos.FOOD_PHOTOS.filter(([id]) => !fs.existsSync(path.join(__dirname, '..', 'images', 'foods', id + '.webp'))).map(([id]) => id), []);
});

// ───────── 계약 확정·결정 뒤 구현할 것(todo) ─────────
test('운영 분식 세트 새 이름에서도 떡튀·떡튀순·분식 4종·어떡을 기본 메뉴로 찾음', { todo: '운영 DB 이름이 "떡튀 세트(떡볶이, 튀김4ea)" 모양으로 바뀌어 지금 운영에서 못 찾음 — 별칭 보강(긴급 수정 여부 사용자 결정) 또는 계약의 메뉴 코드' }, async () => {
  const { ms } = load(LIVE_LIKE); const d = await ms.getMenuData();
  assert.equal(findPrice(ms, d, '떡튀'), 6000);
  assert.equal(findPrice(ms, d, '분식 2종'), 6000);
  assert.equal(findPrice(ms, d, '떡튀순'), 8000);
  assert.equal(findPrice(ms, d, '분식 4종'), 10000);
  assert.equal(findPrice(ms, d, '떡튀순어'), 10000);
  assert.equal(findPrice(ms, d, '어떡'), 3000);
});

test('신규 메뉴판의 모든 메뉴를 기본 메뉴로 찾음(여름 신규 3종·뷔페·군밤·뱅쇼·일반붕어빵 포함)', { todo: '보드 계약(노출 분류 basic)·신규 3종 등록 뒤 — 지금은 사본에 없거나 BASIC_MENU 밖' }, async () => {
  const { ms } = load(LIVE_LIKE); const d = await ms.getMenuData();
  const miss = Object.keys(ALL_BOARD).filter((n) => findPrice(ms, d, n) === undefined);
  assert.deepEqual(miss, []);
});

test('뷔페: 1만원(메인1)·1.5만원(메인2)은 최소 200인분 기본 메뉴, 2만원은 신규 판매 제외', { todo: '뷔페는 지금 BASIC_MENU 밖(추가 요청 메뉴) — 계약의 노출 분류·최소 인분으로' }, async () => {
  const { ms, qe } = load(LIVE_LIKE); const d = await ms.getMenuData();
  const b1 = ms.findMenu(d, '뷔페 하'), b2 = ms.findMenu(d, '뷔페 우');
  assert.ok(b1 && b2);
  assert.equal(b1.price, 10000); assert.equal(b2.price, 15000);
  assert.equal(b1.min, 200); assert.equal(b2.min, 200);
  assert.equal(ms.findMenu(d, '뷔페 스'), null);
  const q = await qe.calculateQuote({ items: [{ name: '뷔페 하', servings: 150 }], region: '강남구' });
  assert.notEqual(q.status, 'ok');   // 200인분 미만은 그대로 견적하지 않음
});

test('요청 메뉴(가격 NULL)도 이름은 알아보고 담당자 확인으로 — 0원·"모르는 메뉴" 금지', { todo: '지금은 unit_price NULL 행을 통째로 버려 이름도 모름(운영 NULL 41행) — 계약의 노출 분류로 이름만 받기' }, async () => {
  const { ms, qe } = load(LIVE_LIKE); const d = await ms.getMenuData();
  assert.ok(ms.findExtra(d, '팟타이'));
  const q = await qe.calculateQuote({ items: [{ name: '팟타이', servings: 200 }], region: '강남구' });
  assert.equal(q.status, 'extra_menu');
  const v = await qe.calculateQuote({ items: [{ name: '회오리감자(소)', servings: 200 }], region: '강남구' });
  assert.equal(v.status, 'extra_menu');   // 기본 "회오리감자" 4,000으로 잡히면 안 됨
});

test('숯불치킨은 기본 메뉴판에서 빠져 요청 메뉴로', { todo: 'BASIC_MENU에 남아 있음 — 계약 노출 분류(request) 확정 뒤 제거' }, async () => {
  const { ms } = load(SNAP); const d = await ms.getMenuData();
  assert.equal(ms.findMenu(d, '숯불치킨'), null);
});

test('클래식세트 구성: 25종 중 15종 선택(12-04 정정: 꿀고구마라떼 제외)(고정 15종 목록 아님)', { todo: 'SET_NOTES 하드코딩 — 계약의 공개 구성으로 옮길 때' }, async () => {
  const { ms } = load(SNAP); const d = await ms.getMenuData();
  assert.match(ms.findMenu(d, '클래식세트').note, /25종 중 15종/);
});

test('사진: 큰컵 닭강정은 식사 닭강정, 젤라또 아츄는 젤라또 사진, 떡튀·떡튀순은 분식 세트 사진', { todo: '사진 찾는 말 보강(food-photos.js) — 분식 별칭과 함께' }, () => {
  const { photos } = load(SNAP);
  assert.deepEqual(photos.foodPhotosFor('큰컵 닭강정').map((p) => p.name), ['닭강정']);
  assert.deepEqual(photos.foodPhotosFor('젤라또 아츄').map((p) => p.name), ['아츄(젤라또)']);
  assert.deepEqual(photos.foodPhotosFor('떡튀').map((p) => p.name), ['분식 2종(떡튀)']);
  assert.deepEqual(photos.foodPhotosFor('떡튀순').map((p) => p.name), ['분식 3종(떡튀순)']);
});

test('뷔페 안내 문구가 신규 메뉴판과 같음: 1만원 메인1·1.5만원 메인2, 둘 다 반찬 3, 2만원 구성 노출 안 함', { todo: 'knowledge.js BUFFET_OVERVIEW·catering-info.js가 옛 구성(우 반찬4·스 메인3, 국·메인·반찬 목록 다름, 금액은 "담당자 확인") — 계약의 공개 구성으로' }, () => {
  const { BUFFET_OVERVIEW } = require('../src/knowledge/knowledge.js');
  assert.doesNotMatch(BUFFET_OVERVIEW, /반찬 4|메인 3|제철과일/);
  assert.match(BUFFET_OVERVIEW, /잡곡밥/);
  for (const s of ['미역국', '순두부국', '육개장', '뭇국', '찜닭', '함박스테이크', '미니떡갈비', '양배추 샐러드', '단무지']) assert.ok(BUFFET_OVERVIEW.includes(s), s);
});

test('닭강정 규격: 컵닭강정 520cc·8알, 식사 닭강정 750cc·14~15알(떡 제외)을 안내할 수 있음', { todo: 'knowledge.js가 "한 컵에 든 양(개수·g)은 만들지 않음"으로 막고 있음 — 계약의 공개 규격 필드로 풀기' }, async () => {
  const { knowledgeText } = require('../src/knowledge/knowledge.js');
  const t = String(typeof knowledgeText === 'function' ? await knowledgeText() : knowledgeText);
  assert.match(t, /8알/);
  assert.match(t, /14~15알/);
});
