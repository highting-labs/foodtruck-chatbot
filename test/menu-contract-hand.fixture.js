'use strict';
// 손으로 쓴 메뉴 계약 fixture(이슈 #238) — snapshot 역변환이 아님. 이름은 기본 메뉴판 이름, 값은 시험용 가짜. 부작용 없음.
const M = (code, name, category, o = {}) => ({ menu_code: code, group_code: 'G-' + code, name, category, scope: 'basic', price: null, price_status: 'fixed', price_unit: '인', serving: { quantity: 1, unit: '인' }, min_servings: 50, season: 'all', composition: null, aliases: [], sort_order: Number(code.replace(/\D/g, '')) || 0, ...o });
const DRINKS = (n) => Array.from({ length: n }, (_, i) => '음료' + (i + 1)).join('·');
const classic = (n) => ({ type: 'seasonal', summer: DRINKS(n), winter: DRINKS(n) });
function handContract() {
  return {
    schema_version: 1, revision: 21, content_hash: 'hand-1', published_at: '2026-12-15T00:00:00Z',
    menus: [
      M('H01', '간편세트(커피음료 4종)', '커피음료', { price: 3300 }),
      M('H02', '클래식세트(커피음료 15종+)', '커피음료', { price: 4000, composition: classic(15) }),
      M('H03', '츄러스(30cm)', '간식류', { price: 3000 }),
      M('H04', '그릴소세지', '간식류', { price: 3500 }),                                        // 제공 수량 1: 지원
      M('H05', '닭꼬치', '간식류', { price: 4000, serving: { quantity: 2, unit: '개' } }),      // 제공 수량 2: 미지원 → 자동 확약 제외
      M('H06', '후라이드닭꼬치', '간식류', { price: 5000, serving: { quantity: 5, unit: '개' } }), // 제공 수량 5: 미지원 → 자동 확약 제외
      M('H07', '핫바', '간식류', { price: 0 }),                                                // 확정 0원: 정책 없음 → 자동 견적 제외
      M('H08', '떡튀 세트(떡볶이, 튀김4ea)', '분식류', { price: 6000 }),
      M('H09', '떡어 세트(떡볶이, 어묵2ea)', '분식류', { scope: 'request', price: 6000, aliases: ['떡어', '떡어세트'] }),   // 요청 + 가격이 실려 와도 판매 제외
      M('H10', '뷔페 하', '뷔페', { price: 10000, min_servings: 200 }),
      M('H11', '뷔페 우', '뷔페', { price: 15000, min_servings: 200 }),
      M('H12', '시험용 요청메뉴', '식사-기타 및 안주류', { scope: 'request', price_status: 'ask_staff', min_servings: 100 }),
      M('H13', '시험용 비공개', '간식류', { scope: 'internal', price: 1000 }),
      M('H14', '시험용 종료', '간식류', { scope: 'retired', price: 1000 }),
      M('H15', '시험용 구버전', '간식류', { scope: 'legacy', price: 1000 }),
      M('H16', '시험용 미공개', '간식류', { scope: 'draft', price: 1000 }),   // 모르는 scope
    ],
    fees: [
      { fee_code: 'gen', name: '자가발전기 대여', unit: '대', price: 50000, note: '전기 지원 불가능 시' },
      { fee_code: 'overHour', name: '시간추가', unit: '시간', price: 30000, note: null },
      { fee_code: 'print', name: '출력물 추가', unit: '장', price: 20000, note: null },
      { fee_code: 'sticker', name: '스티커 추가', unit: '회', price: 40000, note: null },
      { fee_code: 'monitor', name: '모니터(영상재생) 추가', unit: '대', price: 30000, note: null },
      { fee_code: 'sector', name: '섹터이동', unit: '구역', price: 50000, note: null },
      { fee_code: 'booth', name: '실내부스 pop up 등', unit: '회', price: 150000, note: null },
      { fee_code: 'travel_1', name: '서울·경기남부', unit: '대', price: 100000, note: null },
      { fee_code: 'travel_2', name: '제주·섬지역권', unit: '대', price: null, note: null },
    ],
  };
}

module.exports = { handContract, M, classic };
