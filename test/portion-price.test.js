const test = require('node:test');
const assert = require('node:assert/strict');
const {eaCount,pricePortion,portionRequest,portionRequests,portionUnitInfo} = require('../src/quote/portion-price.js');
const mini = {name:'미니붕어빵(5ea)',price:3500};
const chestnut = {name:'군밤(10ea)',price:3500};
const drink = {name:'베이직세트(커피음료 7종)',price:3500};
const cup = {name:'컵과일(12oz)',price:5000};
const menus = [mini,chestnut,drink,cup,{name:'츄러스(30cm)',price:3000},{name:'컵 닭강정',price:4000}];
test('12-03: 명시 ea 수량 기준으로만 비례 단가 적용',()=>{
  assert.equal(eaCount(mini.name),5);
  assert.equal(eaCount('군밤(10EA)'),10);
  for(const name of ['닭강정(520cc)','츄러스(30cm)','컵과일(9oz)','베이직세트(7종)','호빵','어떡(어묵1+물떡1)']) assert.equal(eaCount(name),null);
  assert.deepEqual(pricePortion(mini,3),{status:'ok',name:'미니붕어빵(3ea)',price:2100,base:5,pieces:3});
  assert.equal(pricePortion(chestnut,5).price,1800);   // 1,750 → 100원 단위 올림(12-16)
  assert.equal(pricePortion(mini,undefined).price,3500);
  for(const n of [0,-1,1.5,6,'ambiguous']) assert.equal(pricePortion(mini,n).status,'manager');
  assert.equal(pricePortion(cup,3).status,'manager');
});
test('12-03: 개수와 인분을 분리하고 명시된 변경을 기존 ea 표기보다 우선',()=>{
  assert.equal(portionRequest('군밤 10개를 5개로 400인분'),5);
  assert.equal(portionRequest('미니붕어빵(5ea) 3개씩 300인분'),3);
  assert.equal(portionRequest('군밤 400인분'),undefined);
  assert.equal(portionRequest('군밤 5~7개씩'),'ambiguous');
  assert.equal(portionRequests(['미니붕어빵 200인분','3개씩 300인분','시간은 14시'],menus).get('미니붕어빵'),3);
  assert.equal(portionRequests(['미니붕어빵 3개씩','미니붕어빵 기본 구성으로'],menus).get('미니붕어빵'),null);
  assert.equal(portionRequests(['군밤 5개씩','미니붕어빵 3개씩'],menus).get('군밤'),5);
  assert.equal(portionRequests(['군밤과 미니붕어빵 3개씩'],menus).get('군밤'),'ambiguous');
  assert.equal(portionRequests(['베이직세트 7종 200잔'],menus).size,0);
  assert.equal(portionRequests(['컵과일 1인분에 3개'],menus).get('컵과일'),'ambiguous');
});

test('#220: 복수 메뉴에서는 지목한 메뉴만 변경·복귀하고 단가 질문은 선택에 반영하지 않음', () => {
  const texts = ['군밤은 5개씩 주세요.', '군밤과 미니붕어빵 중 미니붕어빵(5ea)만 3ea로 해 주세요.'];
  assert.deepEqual([...portionRequests(texts, menus)], [['군밤', 5], ['미니붕어빵', 3]]);
  texts.push('미니붕어빵만 기본 제공 개수로 다시 변경하고 배식 시간도 15시로 바꿔 주세요.');
  texts.push('군밤 4ea면 단가가 얼마예요?', '미니붕어빵(5ea) 320인분으로 바꿔 주세요.');
  assert.deepEqual([...portionRequests(texts, menus)], [['군밤', 5], ['미니붕어빵', null]]);
});

test('#220: ea 단가 문의는 보드의 기본 단가에 비례하고 cc·cm·oz·종에는 적용하지 않음', () => {
  const withCapacity = [...menus, {name:'닭강정(520cc)',price:6000}];
  assert.match(portionUnitInfo(['군밤 5ea면 단가가 얼마예요?'], menus), /군밤\(5ea\).*1,800원.*부가세 별도/);
  assert.match(portionUnitInfo(['군밤 5ea 단가'], menus), /군밤\(5ea\).*1,800원/);
  assert.match(portionUnitInfo(['미니붕어빵을 주문하려고요.', '3개씩이면 1인분 단가가 얼마예요?'], menus), /미니붕어빵\(3ea\).*2,100원/);
  assert.match(portionUnitInfo(['미니붕어빵 6ea는 단가 얼마예요?'], menus), /담당자가 확인/);
  for (const question of ['닭강정 400cc 단가 얼마예요?', '츄러스 20cm로 하면 가격이 얼마예요?', '컵과일 6oz는 단가 얼마예요?', '베이직세트 5종으로 하면 단가가 얼마예요?']) {
    assert.match(portionUnitInfo([question], withCapacity), /담당자가 확인/);
  }
  assert.equal(portionUnitInfo(['군밤 5개씩 400인분이면 얼마예요?'], menus), '');
  assert.equal(portionUnitInfo(['군밤 5개씩 주세요. 단가도 알려 주세요.'], menus), '');
  assert.equal(portionUnitInfo(['군밤 5개씩 부탁드려요. 단가가 궁금해요.'], menus), '');
  assert.equal(portionUnitInfo(['군밤 5ea 단가도 알려 주세요. 출장비는 얼마예요?'], menus), '');
  assert.equal(portionUnitInfo(['컵과일 12oz 단가는 얼마예요?'], menus), '');
});

test('#227 리뷰: 가격 질문과 이어진 제공 개수 변경·복귀를 기록하고 가정은 기록하지 않음', () => {
  const start = ['미니붕어빵 300인분을 4개씩 주세요.'];
  for (const request of ['미니붕어빵 3개씩으로 바꾸고 단가 알려 주세요.', '미니붕어빵 3개씩으로 변경하고 가격도 알려 주세요.',
    '미니붕어빵 3개씩으로 바꿔 주시고 기본 제공 개수로 하면 단가도 얼마인지 알려 주세요.']) {
    assert.equal(portionUnitInfo([...start, request], menus), '', request);
    assert.equal(portionRequests([...start, request, '15시로 시간을 옮겨 주세요.'], menus).get('미니붕어빵'), 3, request);
  }
  const reset = '미니붕어빵 기본 제공 개수로 되돌리고 단가도 알려 주세요.';
  assert.equal(portionUnitInfo([...start, reset], menus), '');
  assert.equal(portionRequests([...start, reset], menus).get('미니붕어빵'), null);
  for (const question of ['미니붕어빵 3개씩이면 얼마인가요?', '미니붕어빵 기본 제공 개수로 되돌리면 단가가 얼마인가요?',
    '미니붕어빵을 3개씩으로 바꾸고 나면 단가가 얼마인가요?']) {
    assert.match(portionUnitInfo([...start, question], menus), /1인분 단가/);
    assert.equal(portionRequests([...start, question], menus).get('미니붕어빵'), 4, question);
  }
  const timeAndQuestion = '배식은 16시 시작으로 바꿔 주세요. 미니붕어빵 3개씩이면 단가가 얼마예요?';
  assert.equal(portionUnitInfo([...start, timeAndQuestion], menus), '');
  assert.equal(portionRequests([...start, timeAndQuestion], menus).get('미니붕어빵'), 4);
});

test('12-03: 견적 엔진·고객/담당자 명세에 조절 개수와 비례 단가 반영',async(t)=>{
  Object.assign(process.env,{SUPABASE_URL:'https://sb.test',SUPABASE_ANON_KEY:'test'});
  const rows = [...require('../src/menu/menu-snapshot.json').rows,
    {name:'미니붕어빵(3ea)',type:'menu',category:'간식류',unit_price:2100},
    {name:'군밤(10ea)',type:'menu',category:'겨울간식',unit_price:3500},
    {name:'군밤(5ea)',type:'menu',category:'겨울간식',unit_price:1750}];
  t.mock.method(globalThis,'fetch',async(url)=>{
    assert.match(String(url),/\/rest\/v1\/site_menus/);
    return {ok:true,json:async()=>rows};
  });
  const {calculateQuote}=require('../src/quote/quote-engine.js');
  const {quoteSpec}=require('../src/notification/quote-spec.js');
  const input = {items:[{name:'미니붕어빵(5ea)',servings:300}],region:'용인',powerAvailable:true};
  const q = await calculateQuote({...input,userTexts:['미니붕어빵 5개를 3개로 줄이고 300인분 용인이요']});
  assert.equal(q.status,'ok');
  assert.deepEqual([q.items[0].name,q.items[0].unitPrice,q.items[0].servings,q.items[0].amount],['미니붕어빵(3ea)',2100,300,630000]);
  assert.equal(q.foodValue,630000);
  assert.match(quoteSpec(q,{customer:true}).join('\n'),/미니붕어빵\(3ea\) 2,100원 × 300인분 — 630,000원/);
  assert.match(quoteSpec(q).join('\n'),/미니붕어빵\(3ea\) 2,100원 × 300인분 = 630,000원/);
  const low=await calculateQuote({...input,items:[{name:'미니붕어빵(5ea)',servings:100}],userTexts:['미니붕어빵 3개씩 100인분']});
  assert.equal(low.status,'below_minimum');
  assert.equal(low.foodValue,210000);
  assert.equal(low.minimum,600000);
  assert.equal(low.short,390000);
  const approved = await calculateQuote({...input,items:[{name:'미니붕어빵(5ea)',servings:100}],userTexts:['미니붕어빵 3개씩 100인분'],topUpAgreed:true});
  assert.equal(approved.status,'ok');
  assert.equal(approved.costs.최소주문맞춤,390000);
  const unchanged=await calculateQuote({...input,items:[{name:'미니붕어빵(5ea)',servings:300,piecesPerServing:3}],userTexts:['미니붕어빵 300인분']});
  assert.equal(unchanged.items[0].unitPrice,3500);
  const both = [{name:'미니붕어빵(5ea)',servings:300},{name:'군밤(10ea)',servings:100}];
  const narrowed = await calculateQuote({...input,items:both,userTexts:['미니붕어빵 300인분과 군밤 100인분','군밤은 그대로 두고 미니붕어빵만 3ea로 줄여 주세요.']});
  assert.deepEqual(narrowed.items.map((i) => [i.name, i.unitPrice]), [['미니붕어빵(3ea)',2100],['군밤(10ea)',3500]]);
  const restored = await calculateQuote({...input,items:[{name:'미니붕어빵(3ea)',servings:300}],userTexts:['미니붕어빵 3개씩','15시 시작으로 변경', '미니붕어빵 기본 제공 개수로 다시 변경해 주세요.']});
  assert.equal(restored.items[0].unitPrice,3500);
  assert.equal(restored.subtotal,1150000);
  // 12-16 확정(축소 가능한 EA 메뉴 모두 비례): 보드의 개수별 줄 이름 그대로 말해도 "5개씩"과 같은 비례 단가(예전 12-03: 추가 요청 메뉴로 담당자 확인)
  const extra = await calculateQuote({...input,items:[{name:'군밤(5ea)',servings:400}],userTexts:['추가 요청 메뉴 군밤(5ea) 400인분']});
  assert.equal(extra.status,'ok');
  assert.equal(extra.items[0].unitPrice,1800);
  const adjust = await calculateQuote({...input,items:[{name:'군밤(5ea)',servings:400}],userTexts:['군밤 10개에서 5개로 줄여 400인분 주문할게요.']});
  assert.equal(adjust.items[0].unitPrice,1800);   // 1,750 → 100원 단위 올림(12-16)
});

test('12-16 사용자 확정: 축소 단가는 100원 단위 올림(모든 축소 가능한 ea 메뉴 공통, 정수 계산)',()=>{
  const fishcake = {name:'어묵(2ea+국물)',price:2500};
  assert.equal(pricePortion(fishcake,1).price,1300);                       // 1,250 → 1,300(실무 예시)
  assert.equal(pricePortion(fishcake,1).name,'어묵(1ea+국물)');
  assert.deepEqual([1,2,3,4,5].map((n)=>pricePortion(mini,n).price),[700,1400,2100,2800,3500]);   // 이미 100원 단위면 그대로
  assert.deepEqual([1,3,7,9].map((n)=>pricePortion(chestnut,n).price),[400,1100,2500,3200]);       // 350·1,050·2,450·3,150 → 올림
  assert.equal(pricePortion({name:'일반붕어빵 (2ea)',price:3000},1).price,1500);
  assert.equal(pricePortion({name:'꿀 가래떡 꼬치(2ea)',price:2500},1).price,1300);
  assert.equal(pricePortion({name:'테스트(3ea)',price:1000},2).price,700);   // 666.67 → 700
  assert.equal(pricePortion({name:'테스트(3ea)',price:300},1).price,100);    // 정확히 100(부동소수점 경계)
  assert.equal(pricePortion({name:'테스트(3ea)',price:301},1).price,200);    // 100.33 → 200
  assert.equal(pricePortion({name:'테스트(10ea)',price:7000},3).price,2100); // 0.1 배수 경계(2,100 정확)
  for(const n of [0,6]) assert.equal(pricePortion(mini,n).status,'manager');   // 증량·0개는 여전히 담당자
  for(const m of [cup,drink,{name:'츄러스(30cm)',price:3000},{name:'닭강정(520cc)',price:4000}]) assert.equal(pricePortion(m,1).status,'manager');   // oz·종·cm·cc 제외
});

test('12-16 사용자 확정: 군고구마·생맥주는 최소 100인분부터 담당자 확인(추가 요청 메뉴, 금액 없음)', async () => {
  const { getMenuData, menuPromptText } = require('../src/menu/menu-source.js');
  const D = await getMenuData();
  const extras = [...D.extras, { name: '군고구마', cat: '기타 메뉴' }, { name: '군고구마(2ea)', cat: '기타 메뉴' }, { name: '생맥주', cat: '기타 메뉴' }];
  assert.match(menuPromptText({ ...D, extras }), /군고구마·생맥주는 최소 100인분부터/);
  // v11 P1-7: 커피 3,000잔을 군고구마·생맥주 인분으로 보지 않게
  assert.match(menuPromptText({ ...D, extras }), /다른 메뉴의 수량\(예: 커피 3,000잔\)을 이 메뉴들의 인분으로 보지 마세요/);
  assert.doesNotMatch(menuPromptText({ ...D, extras: D.extras.filter((m) => !/군고구마|생맥주/.test(m.name)) }), /100인분부터예요/);
});

test('12-16 사용자 확정: 대규모 행사 — 차량 대수·시간당 기준을 만들지 않고 운영 가능 여부는 담당자 확인, 계산은 1대 기준', async () => {
  const k = require('../src/knowledge/knowledge.js');
  const text = typeof k.knowledgeText === "function" ? k.knowledgeText({ menus: [], cats: [], travel: {}, fees: {}, extras: [] }) : k.knowledgeText;
  assert.match(text, /필요한 차량 대수는 메뉴와 사용 집기에 따라 담당자가 확인/);
  assert.match(text, /시간당 기준이나 "몇 대 필요"를 지어내지 않고/);
  const QuoteCalc = require('../src/quote/quote-calc.js');
  const r = QuoteCalc.calc({ items: [{ name: '베이직세트(커피음료 7종)', qty: 3000, price: 3500 }], region: '서울', travel: { '서울·경기남부': 100000 }, loc: '확정', elecOk: true, startH: 10, endH: 16 },
    { gen: 50000, overHour: 30000, print: 20000, sticker: 40000, sector: 50000, monitor: 30000 });
  assert.equal(r.trucks, 1);   // 3,000잔이어도 차량을 자동으로 늘리지 않음
  assert.equal(r.discountable, true);   // 할인은 '담당자 확인' 표시만 — 금액 변화 없음
  assert.equal(r.food, 3000 * 3500);
});

// 12-16 보드 대조(EA 축소 메뉴): 운영 보드의 개수별 줄(미니붕어빵 2·3·4ea, 군밤 5ea)은 금액 없음.
// 손님이 "미니붕어빵(2ea)"·"3ea"·"4개짜리"처럼 말해도 "2개씩"과 같은 비례 단가, 이름에만 개수가 있으면 기준가로 계산하지 않음
test('12-16 EA 표현이 달라도 같은 비례 단가 — 괄호 이름·Nea·N개짜리, 이름에만 개수면 기준가 금지', async () => {
  const SNAP = require('../src/menu/menu-snapshot.json').rows;
  const row = (category, name, unit_price) => ({ category, name, spec: '인', unit_price, type: 'menu', note: '', sort_order: 999 });
  const rows = [...SNAP, row('겨울간식', '군밤(10ea)', 3500), row('겨울간식', '미니붕어빵(2ea)', null), row('겨울간식', '미니붕어빵(3ea)', null), row('겨울간식', '미니붕어빵(4ea)', null), row('겨울간식', '군밤(5ea)', null)];
  const saved = { fetch: global.fetch, env: { ...process.env } };
  Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test' });
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  global.fetch = async () => ({ ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) });
  try {
    const qe = require('../src/quote/quote-engine.js');
    const Q = (name, t) => qe.calculateQuote({ items: [{ name, servings: 500 }], region: '강남구', eventDate: '2026-12-20', startTime: '12:00', powerAvailable: true, userTexts: [t] });
    for (const [name, text, price] of [
      ['미니붕어빵', '미니붕어빵 2개씩 500인분', 1400], ['미니붕어빵(2ea)', '미니붕어빵(2ea) 500인분', 1400],
      ['미니붕어빵(3ea)', '미니붕어빵 3ea 500인분', 2100], ['미니붕어빵(4ea)', '미니붕어빵(4ea) 500인분', 2800],
      ['미니붕어빵', '미니붕어빵 4개짜리 500인분', 2800], ['군밤', '군밤 5개씩 500인분', 1800], ['군밤(5ea)', '군밤(5ea) 500인분', 1800],
      ['어묵(1ea)', '어묵(1ea) 500인분', 1300], ['미니붕어빵(5ea)', '미니붕어빵(5ea) 500인분', 3500]]) {
      const q = await Q(name, text);
      assert.equal(q.status, 'ok', text);
      assert.equal(q.items[0].unitPrice, price, text);
    }
    // 여러 메뉴: 메뉴마다 붙은 개수로 각자 비례 단가, 어느 메뉴인지 모를 개수는 계산하지 않음
    const multi = (t) => qe.calculateQuote({ items: [{ name: '미니붕어빵', servings: 300 }, { name: '어묵', servings: 300 }], region: '강남구', eventDate: '2026-12-20', startTime: '12:00', powerAvailable: true, userTexts: [t] });
    const both = await multi('미니붕어빵 3ea 어묵 1ea 각 300인분');
    assert.deepEqual(both.items.map((i) => i.unitPrice), [2100, 1300]);
    const fixed = await multi('미니붕어빵 300인분 4개짜리 말고 3개짜리로, 어묵 1ea 300인분');
    assert.deepEqual(fixed.items.map((i) => i.unitPrice), [2100, 1300]);
    assert.equal((await multi('미니붕어빵 300인분, 어묵 300인분. 3개짜리로요')).status, 'portion_unconfirmed');
    // 손님은 개수를 말하지 않았는데 넘겨받은 이름에만 다른 개수 → 기준가(3,500)로 계산하지 않고 확인
    const q = await Q('미니붕어빵(4ea)', '미니붕어빵 500인분');
    assert.equal(q.status, 'portion_unconfirmed');
    assert.equal(q.subtotal, undefined);
  } finally {
    global.fetch = saved.fetch;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
    for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k)) delete require.cache[k];
  }
});

// 12-16 #331 검수 지적: 메뉴와 상관없는 "N개짜리"·부정·여러 메뉴
test('12-16 이름표 개수: 메뉴 이름에 붙은 것만 그 메뉴 개수, 떨어진 것은 담당자 확인, 부정은 읽지 않음', () => {
  const m = [{ name: '미니붕어빵(5ea)', price: 3500 }, { name: '어묵(2ea+국물)', price: 2500 }, { name: '타코야끼(10ea)', price: 5000 }, { name: '떡튀 세트(떡볶이, 튀김4ea)', price: 5000 }];
  const r = (...t) => [...portionRequests(t, m)];
  assert.deepEqual(r('미니붕어빵 300인분, 3개짜리 현수막'), []);
  assert.deepEqual(r('미니붕어빵 300인분이에요. 현수막은 3개짜리로 해 주세요, 강남 12월 24일 14시, 전기 있어요'), []);   // 실제 모델 회귀 E14
  assert.deepEqual(r('미니붕어빵 300인분, X배너는 2개짜리로요'), []);
  assert.deepEqual(r('미니붕어빵 300인분이에요 현수막은 3개짜리로 해 주세요'), []);   // 문장 부호 없이 이어 써도 현수막 개수
  assert.deepEqual(r('미니붕어빵 300인분이고 부스 2개짜리로요'), []);
  assert.deepEqual(r('현수막 3개짜리 미니붕어빵 300인분'), []);   // 물건 개수가 메뉴 이름 앞에 와도 메뉴 개수 아님
  assert.deepEqual(r('미니붕어빵 300인분 박스 포장 4개짜리로요'), []);   // 물건과 개수 사이에 다른 말이 껴도 물건 개수
  assert.deepEqual(r('미니붕어빵 300인분 배너는 3ea로요'), []);
  assert.deepEqual(r('현수막 없이 미니붕어빵 3개씩 300인분'), [['미니붕어빵', 3]]);   // 사이에 메뉴 이름이 있으면 메뉴 개수
  assert.deepEqual(r('미니붕어빵 300인분 4개짜리로 해주세요 현수막은 없어요'), [['미니붕어빵', 4]]);
  assert.deepEqual(r('미니붕어빵 세트 4개짜리로요'), [['미니붕어빵', 4]]);
  assert.deepEqual(r('미니붕어빵 300인분이고 행사는 2개짜리 부스 2곳'), []);
  assert.deepEqual(r('미니붕어빵 300인분 4개짜리 아니고 기본으로'), [['미니붕어빵', null]]);   // v11: 기본 복귀로 기록(기준가)
  assert.deepEqual(r('미니붕어빵 2개씩 300인분', '15시 시작이에요 4개짜리 아니고'), [['미니붕어빵', 2]]);
  assert.deepEqual(r('미니붕어빵 300인분, 어묵 300인분. 3개짜리로요'), [['미니붕어빵', 'ambiguous'], ['어묵', 'ambiguous']]);
  assert.deepEqual(r('미니붕어빵 3ea 어묵 1ea 300인분'), [['미니붕어빵', 3], ['어묵', 1]]);
  assert.deepEqual(r('미니붕어빵 300인분, 어묵 1ea 300인분'), [['어묵', 1]]);
  assert.deepEqual(r('4개짜리 미니붕어빵 500인분'), [['미니붕어빵', 4]]);
  assert.deepEqual(r('미니붕어빵 500인분 4개짜리로 해주세요'), [['미니붕어빵', 4]]);
  assert.deepEqual(r('떡튀 세트(떡볶이, 튀김4ea) 100인분'), []);
  assert.deepEqual(r('타코야끼 10ea 300인분'), []);
  assert.deepEqual(r('미니붕어빵(5ea) 320인분'), []);
});

test('12-16 정정 표현: "4개짜리 말고 3개짜리로"는 3, 정정 없는 부정은 앞서 정한 개수 유지', () => {
  const m = [{ name: '미니붕어빵(5ea)', price: 3500 }, { name: '어묵(2ea+국물)', price: 2500 }];
  const r = (...t) => [...portionRequests(t, m)];
  assert.deepEqual(r('미니붕어빵 500인분 4개짜리 말고 3개짜리로요'), [['미니붕어빵', 3]]);
  assert.deepEqual(r('미니붕어빵(4ea) 아니고 2ea로 500인분'), [['미니붕어빵', 2]]);
  assert.deepEqual(r('미니붕어빵 2개씩 300인분', '4개짜리 아니에요'), [['미니붕어빵', 2]]);
  assert.deepEqual(r('미니붕어빵 3ea 300인분, 시간은 바꾸지 않을게요'), [['미니붕어빵', 3]]);   // 개수와 다른 절의 부정
  assert.deepEqual(r('미니붕어빵 3ea 300인분 대신 어묵 1ea 300인분'), [['미니붕어빵', 'ambiguous'], ['어묵', 1]]);   // 바꾸는 말 → 미니붕어빵은 확인
});
