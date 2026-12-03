const test = require('node:test');
const assert = require('node:assert/strict');
const {parseMultiSite, estimateMultiSite} = require('../src/quote/multi-site-estimate.js');
const {RULES} = require('../src/quote/quote-calc.js');

test('35곳은 장소 수이며 35인분이 아니다', () => {
  assert.deepEqual(parseMultiSite('경기권 35곳에 커피차 보내고 싶은데 대략 견적 얼마예요?'),{siteCount:35,servingsPerSite:null,servingUnit:null,priority:'important'});
  assert.equal(parseMultiSite('커피 35잔, 트럭 2대'),null);
  assert.equal(parseMultiSite('행사장 1곳 200잔'),null);
  assert.equal(parseMultiSite('35곳 총 7000잔').servingsPerSite,null);
  assert.equal(parseMultiSite('35곳, 각 장소 200잔').servingsPerSite,200);
  assert.equal(parseMultiSite('35곳, 장소마다 100인분').servingUnit,'인분');
  assert.equal(parseMultiSite('35곳, 각 장소 약 200잔').servingsPerSite,null);
  for(const t of ['30~35곳','약 35곳','35곳 정도','35곳 또는 40곳','여러 곳','10001곳','0곳']) {
    assert.equal(parseMultiSite(t).siteCount,null,t);
  }
});
test('35곳 경기권: 전기 미정은 발전기를 합산하지 않음', () => {
  const q = estimateMultiSite({groups:[{count:35,travelPerSite:100000,travelEstimated:true,power:'unknown'}],generatorFee:50000});
  assert.equal(q.status,'estimate');
  assert.equal(q.siteCount,35);
  assert.equal(q.food,35*RULES.MIN_FOOD);
  assert.equal(q.travel,3500000);
  assert.equal(q.generator,0);
  assert.equal(q.subtotal,24500000);
  assert.equal(q.vat,2450000);
  assert.equal(q.total,26950000);
  assert.equal(q.generatorPendingSites,35);
  assert.equal(q.provisionalSites,35);
  assert.equal(q.confirmed,false);
  assert.equal(q.priority,'important');
});
test('발전기가 필요한 곳만 과금, 자체 발전기 사용 시 제외, 별도 출장비는 미포함 표시', () => {
  const q = estimateMultiSite({generatorFee:50000,groups:[
    {count:2,foodPerSite:500000,travelPerSite:100000,power:'no',ownGenerator:false},
    {count:1,foodPerSite:900000,travelPerSite:120000,power:'no',ownGenerator:true},
    {count:1,travelPerSite:null,power:'no'},
    {count:1,travelPerSite:0,power:'yes'}
  ]});
  assert.equal(q.siteCount,5);
  assert.equal(q.food,3300000);
  assert.equal(q.travel,320000);
  assert.equal(q.generator,100000);
  assert.equal(q.subtotal,3720000);
  assert.equal(q.foodPendingSites,4);
  assert.equal(q.generatorPendingSites,1);
  assert.equal(q.travelPendingSites,1);
});
test('모든 장소 발전기가 필요하면 2,625만원 공급가액', () => {
  const q = estimateMultiSite({groups:[{count:35,travelPerSite:100000,power:'no',ownGenerator:false}],generatorFee:50000});
  assert.equal(q.subtotal,26250000);
  assert.equal(q.total,28875000);
  assert.equal(q.generatorPendingSites,0);
});
test('비정상 수량·금액·합계 범위는 견적 생성하지 않음', () => {
  for (const count of [0,-1,1,1.5,NaN,10001,'35']) assert.equal(estimateMultiSite({groups:[{count}]}).status,'needs_details');
  for (const travelPerSite of [-1,Infinity,'100000']) assert.equal(estimateMultiSite({groups:[{count:2,travelPerSite}]}).status,'needs_details');
  assert.equal(estimateMultiSite({groups:[{count:10000}]}).status,'needs_details');
  assert.equal(estimateMultiSite({groups:[{count:2,power:'no',ownGenerator:false}]}).generatorPendingSites,2);
});
