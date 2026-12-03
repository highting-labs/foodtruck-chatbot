const test = require('node:test');
const assert = require('node:assert/strict');
const { calc, RULES } = require('../src/quote/quote-calc.js');
const { resolveRegion, travelFee } = require('../src/quote/quote-engine.js');
const { cateringInfo } = require('../src/chat/catering-info.js');
const { withQuoteDetails } = require('../src/chat/quote-reply.js');

test('12-02: free custom side banners threshold uses pre-VAT subtotal excluding side banner fees', () => {
  const fees = { print: 20000 };
  const quote = (food, xbannerQty = 0) => calc({ items: [{ name: '테스트', price: food, qty: 1 }], hours: 3, region: '서울·경기남부', travel: { '서울·경기남부': 100000 }, sides: { 좌: true, 우: true }, xbannerQty }, fees);
  const below = quote(899999);
  assert.equal(below.bannerCost, 40000);
  assert.equal(below.subtotal, 1039999);
  const equal = quote(900000);
  assert.equal(equal.bannerCost, 0);
  assert.equal(equal.subtotal, RULES.SIDE_FREE);
  assert.ok(equal.bannerRows.every(b => b.free));
  const xbanner = quote(880000, 1);
  assert.equal(xbanner.bannerCost, 0);
  assert.equal(xbanner.xb, 20000);
  assert.equal(xbanner.subtotal, 1000000);
  assert.equal(xbanner.total, 1100000);
});
test('12-02: known province works without detailed address, explicit city takes precedence', () => {
  const travel = { '전라남도권': 300000, '전라북도권': 200000, '경상남도권': 300000, '경상북도권': 200000, '충청도권': 150000, '천안·아산': 120000, '서울·경기남부': 100000, '경기북부·외곽': 120000 };
  for (const [place, group] of [['전라남도 주소 미정','전라남도권'],['전라북도','전라북도권'],['경상남도','경상남도권'],['경상북도','경상북도권'],['충청남도 천안','천안·아산'],['경기도 고양시','경기북부·외곽'],['경기권','경기권(임시)'],['경기권은 아직 주소가 미정','경기권(임시)']]) assert.equal(resolveRegion(travel, place), group, place);
  assert.equal(travelFee(travel, '경기권(임시)'), 100000);
  assert.equal(travelFee(travel, '제주·섬지역권'), null);
  assert.equal(travelFee({}, '경기권(임시)'), null);
  const r = cateringInfo({text:'경기권 출장비 알려주세요', travel, english:false});
  assert.match(r.reply, /경기권\(임시\).*100,000원/);
});

test('12-02: customer itemized estimate retains known travel fee and provisional notice', () => {
  const quote = { status:'ok', region:'경기권', regionGroup:'경기권(임시)', travelEstimated:true, costs:{출장비:100000}, subtotal:800000, items:[{name:'테스트',unitPrice:3500,servings:200,amount:700000}] };
  const reply = withQuoteDetails('음식값 700,000원\n**합계 800,000원** (확정 전 예상 금액)', [quote], false);
  assert.match(reply, /출장비\(경기권\(임시\)\) — 100,000원/);
  assert.match(reply, /세부 지역 확인 후 조정/);
  assert.equal(withQuoteDetails('**합계 800,000원**', [{...quote, _gate:'ask'}], false), '**합계 800,000원**');
});

test('12-02: staff specification marks provisional travel and selected free banners explicitly', () => {
  const { quoteSpec } = require('../src/notification/quote-spec.js');
  const q = { regionGroup:'경기권(임시)', subtotal:1000000, costs:{출장비:100000, 좌우현수막:0}, items:[{name:'테스트',unitPrice:900000,servings:1,amount:900000}], bannerFree:true, _input:{sideBanners:['좌','우']} };
  const lines = quoteSpec(q).join('\n');
  assert.match(lines, /출장비\(경기권\(임시\)\): 100,000원 \(세부 지역 확인 후 조정\)/);
  assert.match(lines, /좌·우 현수막 따로 제작 2장: 무료\(0원\)/);
  assert.doesNotMatch(quoteSpec({...q, bannerFree:undefined}).join('\n'), /무료\(0원\)/);
});
