const test = require('node:test');
const assert = require('node:assert/strict');
const {eaCount,pricePortion,portionRequest,portionRequests} = require('../src/quote/portion-price.js');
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
  assert.equal(pricePortion(chestnut,5).price,1750);
  assert.equal(pricePortion(mini,undefined).price,3500);
  for(const n of [0,-1,1.5,6,'ambiguous']) assert.equal(pricePortion(mini,n).status,'manager');
  assert.equal(pricePortion(cup,3).status,'manager');
  assert.equal(pricePortion({name:'테스트(3ea)',price:1000},2).status,'manager');
});
test('12-03: 개수와 인분을 분리하고 명시된 변경을 기존 ea 표기보다 우선',()=>{
  assert.equal(portionRequest('군밤 10개를 5개로 400인분'),5);
  assert.equal(portionRequest('미니붕어빵(5ea) 3개씩 300인분'),3);
  assert.equal(portionRequest('군밤 400인분'),undefined);
  assert.equal(portionRequest('군밤 5~7개씩'),'ambiguous');
  assert.equal(portionRequests(['미니붕어빵 200인분','3개씩 300인분','시간은 14시'],menus).get('미니붕어빵'),3);
  assert.equal(portionRequests(['미니붕어빵 3개씩','미니붕어빵 기본 구성으로'],menus).has('미니붕어빵'),false);
  assert.equal(portionRequests(['군밤 5개씩','미니붕어빵 3개씩'],menus).get('군밤'),5);
  assert.equal(portionRequests(['군밤과 미니붕어빵 3개씩'],menus).get('군밤'),'ambiguous');
  assert.equal(portionRequests(['베이직세트 7종 200잔'],menus).size,0);
  assert.equal(portionRequests(['컵과일 1인분에 3개'],menus).get('컵과일'),'ambiguous');
});

test('12-03: 견적 엔진·고객/담당자 명세에 조절 개수와 비례 단가 반영',async(t)=>{
  Object.assign(process.env,{SUPABASE_URL:'https://sb.test',SUPABASE_ANON_KEY:'test'});
  const rows = require('../src/menu/menu-snapshot.json').rows;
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
  const unchanged=await calculateQuote({...input,items:[{name:'미니붕어빵(5ea)',servings:300,piecesPerServing:3}],userTexts:['미니붕어빵 300인분']});
  assert.equal(unchanged.items[0].unitPrice,3500);
});
