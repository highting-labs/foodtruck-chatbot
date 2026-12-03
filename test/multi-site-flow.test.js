const test=require('node:test');
const assert=require('node:assert/strict');
const {readMultiSite,buildMultiSite,staffQuote,customerReply}=require('../src/chat/multi-site-flow.js');
const data={travel:{'서울·경기남부':100000,'경상남도권':300000,'전라남도권':300000},fees:{gen:50000},menus:[{name:'간편세트(커피음료 4종)',cat:'커피음료',price:3300,min:50},{name:'베이직세트(커피음료 7종)',cat:'커피음료',price:3500,min:50}]};
test('35곳 견적: 장소 수와 인분 구분, 경기권 임시 출장비, 발전기 미확정',()=>{
  const c=readMultiSite(['경기권 35곳에 커피차 보내고 싶어요. 대략 견적 얼마인가요?'],data);
  assert.equal(c.siteCount,35);assert.equal(c.servingsPerSite,null);
  const q=buildMultiSite(c,data);
  assert.equal(q.subtotal,24500000);assert.equal(q.generator,0);assert.equal(q.generatorPendingSites,35);
  assert.match(customerReply(c,q),/24,500,000원/);
  assert.match(customerReply(c,q),/장소당 음식값 최소 600,000원/);
  assert.match(customerReply(c,q),/출장비는 경기권 임시/);
  assert.match(staffQuote(c,q),/부가세 포함 26,950,000원/);
});
test('장소별 수량과 확정된 메뉴 가격, 전기 불가가 모든 장소에 해당할 때',()=>{
  const c=readMultiSite(['경기권 35곳 간편세트 각 장소 200잔','모든 장소 전기 사용 불가입니다'],data);
  assert.equal(c.servingsPerSite,200);assert.equal(c.power,'no');
  const q=buildMultiSite(c,data);
  assert.equal(q.food,23100000);assert.equal(q.generator,1750000);assert.equal(q.subtotal,28350000);
  const own=readMultiSite(['경기권 35곳 간편세트 200잔씩','모든 장소 전기 사용 불가입니다','모두 발전기 직접 준비할게요'],data);
  assert.equal(buildMultiSite(own,data).generator,0);
});
test('복수 권역 또는 미정은 출장비를 전체에 곱하지 않고 별도 확인',()=>{
  const c=readMultiSite(['서울과 부산 35곳에 커피차 행사 견적'],data);
  assert.equal(c.mixed,true);assert.equal(c.region,null);
  const q=buildMultiSite(c,data);assert.equal(q.travelPendingSites,35);assert.equal(q.travel,0);
  assert.match(customerReply(c,q),/합계에 포함하지 않았어요/);
});
test('단일 행사, 비교, 35잔, 장소별 미정/총량의 오인 방지',()=>{
  for(const s of ['용인 35잔','행사장 1곳 200잔','서울 부산 2곳 중 하나를 선택할 예정입니다','여러 지역 출장비 알려주세요'])assert.equal(readMultiSite([s],data),null,s);
  assert.equal(readMultiSite(['경기권 35곳 커피차 행사','1곳만 진행할게요'],data),null);
  assert.equal(readMultiSite(['35곳 커피차, 총 7000잔'],data).servingsPerSite,null);
  assert.equal(readMultiSite(['여러 곳 커피차 행사'],data).siteCount,null);
  assert.equal(readMultiSite(['35곳 커피차 행사','지역은 경기권'],data).region,'경기권(임시)');
  assert.equal(readMultiSite(['경기권 35곳 커피차 행사','전기는 일부 장소 불가'],data).power,'unknown');
});

test('일부 장소 가스·전기 제약은 전체 장소 수와 독립적으로 관리',()=>{
  const first='경기권 35곳 커피차 행사';
  const c=readMultiSite([first,'5곳은 가스 사용 불가입니다'],data);
  assert.equal(c.siteCount,35);assert.equal(c.gas,'no');
  assert.equal(buildMultiSite(c,data).subtotal,24500000);
  const p=readMultiSite([first,'1곳만 전기 사용 불가입니다'],data);
  assert.equal(p.siteCount,35);assert.equal(p.power,'unknown');
  assert.equal(buildMultiSite(p,data).generator,0);
  assert.equal(readMultiSite([first,'가스 사용 불가입니다','일부 장소 가스 사용 가능해요'],data).gas,'no');
  assert.equal(readMultiSite([first,'가스 사용 불가입니다','모든 장소 가스 사용 가능해요'],data).gas,'yes');
});

test('다회 행사 전체/부분 숫자를 후보 비교와 구분한다',()=>{
  const first='경기권 35곳 커피차 행사';
  const p=readMultiSite([first,'35곳 중 1곳은 전기 사용 불가입니다'],data);
  assert.equal(p.siteCount,35);
  assert.equal(p.power,'unknown');
  assert.match(p.powerDetail,/1곳 전기 사용 불가/);
  assert.equal(buildMultiSite(p,data).subtotal,24500000);
  const g=readMultiSite([first,'35곳 중 10곳은 가스 사용 불가입니다'],data);
  assert.equal(g.siteCount,35);
  assert.equal(g.gas,'no');
  const combined=readMultiSite(['경기권 35곳 중 1곳은 전기 사용 불가입니다. 커피차 행사 견적 부탁해요.'],data);
  assert.equal(combined.siteCount,35);
  assert.match(combined.powerDetail,/1곳 전기 사용 불가/);
  assert.equal(buildMultiSite(combined,data).subtotal,24500000);
  assert.equal(readMultiSite(['서울 부산 2곳 중 1곳을 선택할 예정입니다'],data),null);
  assert.equal(readMultiSite([first,'1곳만 진행할게요'],data),null);
});
