const test=require('node:test');
const assert=require('node:assert/strict');
const {readMultiSite,buildMultiSite,staffQuote,customerReply,powerLabel}=require('../src/chat/multi-site-flow.js');
const data={travel:{'서울·경기남부':100000,'경상남도권':300000,'전라남도권':300000},fees:{gen:50000},menus:[{name:'간편세트(커피음료 4종)',cat:'커피음료',price:3300,min:50},{name:'베이직세트(커피음료 7종)',cat:'커피음료',price:3500,min:50}]};
test('35곳 견적: 장소 수와 인분 구분, 경기권 임시 출장비, 발전기 미확정',()=>{
  const c=readMultiSite(['경기권 35곳에 커피차 보내고 싶어요. 대략 견적 얼마인가요?'],data);
  assert.equal(c.siteCount,35);assert.equal(c.servingsPerSite,null);
  const q=buildMultiSite(c,data);
  assert.equal(q.subtotal,24500000);assert.equal(q.generator,0);assert.equal(q.generatorPendingSites,35);
  assert.match(customerReply(c,q),/24,500,000원/);
  assert.match(customerReply(c,q),/장소당 음식값 최소 600,000원/);
  assert.match(customerReply(c,q),/간식 같은 다른 메뉴와 함께 구성하셔서 최소 금액만 맞춰 주시면/,'최소 금액 맞춤 안내(실무 시트 K1202 다회, 전수 검수 REQ-024·025)');
  assert.match(customerReply(c,q,true),/adding other items such as snacks/);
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

test('v9: 발전기 준비 주체는 전기 제한 장소에만 적용하고 범위 변경 시 초기화',()=>{
  const first='경기권 35곳에 커피차 행사 견적 요청합니다';
  const restriction='35곳 중 1곳은 전기 사용이 불가능해요.';
  const own='그곳은 저희가 발전기를 준비할게요.';
  const history=[first,restriction];
  const c=readMultiSite([...history,own],data);
  assert.equal(c.siteCount,35);
  assert.equal(c.power,'unknown');
  assert.equal(c.ownGenerator,undefined);
  assert.deepEqual(c.partialGenerator,{scope:'1곳',own:true});
  assert.equal(buildMultiSite(c,data).subtotal,24500000);
  assert.equal(buildMultiSite(c,data).generator,0);
  assert.deepEqual(readMultiSite([...history,own,own],data).partialGenerator,c.partialGenerator);
  assert.equal(readMultiSite([...history,'그곳은 저희가 발전기를 준비하면 될까요?'],data).partialGenerator,null);
  assert.equal(readMultiSite([...history,own,'그곳은 저희가 발전기를 준비할 수 없어요.'],data).partialGenerator.own,false);
  const release='확인해 보니까 모든 장소에서 전기 사용 가능하대요.';
  assert.equal(readMultiSite([...history,own,release],data).partialGenerator,null);
  assert.equal(readMultiSite([...history,own,release,restriction],data).partialGenerator,null);
  const all=readMultiSite([...history,own,'모든 장소에서 전기 사용이 불가능해요.'],data);
  assert.equal(all.partialGenerator,null);
  assert.equal(buildMultiSite(all,data).generator,1750000);
});
test('v9: 가스도 모든 장소에서 사용할 수 있다는 표현은 제한 해제, 가정 질문은 유지',()=>{
  const h=['경기권 35곳 커피차 행사','35곳 중 10곳은 가스 사용이 안 돼요.','전기는 모든 장소에서 사용 가능해요.'];
  for(const phrase of ['가스도 모든 장소에서 사용할 수 있다고 하네요.','가스는 모든 지점에서 사용 가능해요.']){
    const c=readMultiSite([...h,phrase],data);
    assert.equal(c.gas,'yes',phrase);
    assert.equal(c.gasDetail,null);
    assert.equal(c.power,'yes');
    assert.equal(c.siteCount,35);
    assert.equal(buildMultiSite(c,data).subtotal,24500000);
  }
  assert.equal(readMultiSite([...h,'가스도 모든 장소에서 사용 가능한가요?'],data).gas,'no');
  assert.equal(readMultiSite([...h,'가스도 모든 장소에서 사용할 수 있다고 하네요.',h[1]],data).gas,'no');
});


test('all sites own generators and declining rental does not add rental charge',()=>{
  const h=['경기권 35곳 커피차 행사','모든 장소에서 전기 사용이 불가능해요.'];
  const c=readMultiSite([...h,'모든 장소 발전기는 저희가 직접 준비하니 대여는 필요 없어요.'],data);
  assert.equal(c.ownGenerator,true);
  assert.equal(buildMultiSite(c,data).generator,0);
  const rental=readMultiSite([...h,'모든 장소 발전기는 저희가 준비할 수 없어요. 발전기 대여 부탁드려요.'],data);
  assert.equal(rental.ownGenerator,false);
  assert.equal(buildMultiSite(rental,data).generator,1750000);
});

test('v9 Codex P2(#236): "모든 장소에 발전기를 각각 직접 준비"는 전체 장소 고객 준비 — 대여비 0원, 일부·장소별 준비는 전체 무료 아님',()=>{
  const first='경기권 35곳 간편세트 200잔씩 커피차 행사';
  const each='모든 장소에 발전기를 각각 직접 준비할게요.';
  const noPower='모든 장소에서 전기 사용 불가입니다.';
  for(const turns of [[first,each,noPower],[first,noPower,each]]){
    const c=readMultiSite(turns,data);
    assert.equal(c.power,'no',turns.join(' / '));
    assert.equal(c.ownGenerator,true,turns.join(' / '));
    assert.equal(buildMultiSite(c,data).generator,0,turns.join(' / '));   // 잘못된 1,750,000원 금지
  }
  // 일부 장소만 고객 준비, 장소별로 다름 → 전체 무료 적용 금지(대여비 그대로)
  for(const partial of ['일부 장소만 발전기를 직접 준비할게요.','장소마다 다르게 발전기를 직접 준비할게요.','10곳만 저희가 발전기를 준비할게요.','모든 장소 중 일부만 발전기를 각각 직접 준비할게요.']){
    const c=readMultiSite([first,noPower,partial],data);
    assert.notEqual(c.ownGenerator,true,partial);
    assert.equal(c.siteCount,35,partial);   // "10곳만"이 총 장소 수를 바꾸지 않음
    assert.equal(c.power,'no',partial);     // "발전기"의 전기가 전체 전기 불가를 지우지 않음
    assert.equal(buildMultiSite(c,data).generator,1750000,partial);
    assert.equal(c.partialGenerator?.own,true,partial);
    assert.match(powerLabel(c),/고객 자체 발전기 준비\(대여비 조정 담당자 확인\)/,partial);
  }
});

test('v9 GPT 검수(#236): 전체→일부→전체 발전기 준비 변경과 일부 준비 취소 — 전체 무료 해제·복귀, 35곳·전기 불가 유지, 손님 안내',()=>{
  const f='경기권 35곳 간편세트 200잔씩 커피차 행사', no='모든 장소에서 전기 사용 불가입니다.';
  const all='모든 장소에 발전기를 각각 직접 준비할게요.', ten='10곳만 저희가 발전기를 준비할게요.', cancel='10곳 발전기 준비는 취소할게요.';
  const at=(turns)=>{const c=readMultiSite(turns,data);const q=buildMultiSite(c,data);assert.equal(c.siteCount,35,turns.at(-1));assert.equal(c.power,'no',turns.at(-1));return {c,q};};
  // 전체 고객 준비 → 대여비 0원
  assert.equal(at([f,no,all]).q.generator,0);
  // 전체 → 일부(10곳): 전체 무료 해제, 대여 기준 1,750,000원, 담당자·손님 모두 조정 안내
  const part=at([f,no,all,ten]);
  assert.notEqual(part.c.ownGenerator,true);
  assert.equal(part.q.generator,1750000);
  assert.deepEqual(part.c.partialGenerator,{scope:'10곳',own:true});
  assert.match(powerLabel(part.c),/10곳 고객 자체 발전기 준비\(대여비 조정 담당자 확인\)/);
  const reply=customerReply(part.c,part.q);
  assert.match(reply,/10곳은 고객님이 발전기를 준비하신다고 하셔서, 해당 장소의 대여비는 담당자가 확인해 조정해 드려요/);
  assert.doesNotMatch(reply,/확인된 발전기 대여 비용을 포함했어요/);
  assert.match(customerReply(part.c,part.q,true),/adjust it for the sites where you provide your own generator/);
  // 일부 → 다시 전체: 전체 무료 복귀, 일부 표시 지움
  const back=at([f,no,all,ten,all]);
  assert.equal(back.c.ownGenerator,true);
  assert.equal(back.c.partialGenerator,null);
  assert.equal(back.q.generator,0);
  // 일부 준비 취소: 대여 기준, 일부 표시·손님 조정 안내 없음
  for(const turns of [[f,no,ten,cancel],[f,no,all,ten,cancel]]){
    const x=at(turns);
    assert.equal(x.c.partialGenerator,null);
    assert.equal(x.q.generator,1750000);
    assert.doesNotMatch(customerReply(x.c,x.q),/조정해 드려요/);
  }
});
