// src/menu/food-photos.js — 메뉴 음식 사진(12-03 AI 재생성·사용자 승인본, 챗봇용 480px)
// 손님이 특정 메뉴를 묻거나 고르면 그 메뉴 사진 1~3장을 붙임(12-03 사용자 결정: persona-test A안).
// 사진에 메뉴 이름이 박혀 있고, 실제 사진이 없는 메뉴(세 번째 값 1)는 "예시 이미지 · 실제와 다를 수 있어요" 표시가 박혀 있음.
// 12-04: 바탕화면 "메뉴사진_확정_2026-12-04"(800px 원본, 글자 없음)로 전부 교체 — 480px로 줄이고 이름 띠·예시 표시는 같은 모양으로 다시 입힘
// 숯불치킨은 검수 폐기라 넣지 않음. 가격은 사진에 없음(메뉴판·calculate_quote만).
const FOOD_PHOTOS = [
  ['ganjang_dakgalbi', '간장닭갈비덮밥'],
  ['ganjang_jeyuk', '간장제육 덮밥', 1],
  ['gambas', '감바스알하이오'],
  ['potato_hotdog', '감자핫도그'],
  ['gyudon', '규동'],
  ['grilled_sausage', '그릴소세지'],
  ['garaetteok_skewer', '꿀 가래떡 꼬치(2ea)'],
  ['naeng_soba', '냉소바', 1],
  ['naeng_udon', '냉우동', 1],
  ['ny_hotdog', '뉴욕식 핫도그'],
  ['dakgalbi', '닭갈비덮밥'],
  ['dakgangjeong', '닭강정'],
  ['chicken_skewer', '닭꼬치'],
  ['chicken_neck', '닭목살구이'],
  ['taiwan_sandwich', '대만샌드위치'],
  ['donkatsu_mayo', '돈까스마요덮밥'],
  ['donkatsu_curry', '돈까스카레 덮밥', 1],
  ['dontoro', '돈토로동', 1],
  ['strawberry_latte', '딸기라떼(아이스)'],
  ['tteokguk', '떡국'],
  ['tteokbokki', '떡볶이'],
  ['set_4', '떡튀순어(분식4종)'],
  ['lemon_ade', '레몬에이드'],
  ['madeleine', '마들렌'],
  ['macaron', '마카롱'],
  ['matcha_latte', '말차라떼(아이스)'],
  ['mango_bingsu', '망고빙수'],
  ['pork_platter', '목살 플래터'],
  ['mini_taiyaki', '미니붕어빵(5ea)'],
  ['butter_tteok', '버터떡', 1],
  ['berry_bingsu', '베리빙수'],
  ['peach_iced_tea', '복숭아아이스티'],
  ['bokkeum_udon', '볶음우동', 1],
  ['chuck_steak_cube', '부채살 큐브스테이크'],
  ['set_2', '분식 2종(떡튀)'],
  ['set_3', '분식 3종(떡튀순)'],
  ['bulldak', '불닭덮밥'],
  ['bibim_guksu', '비빔국수', 1],
  ['bibimbap', '비빔밥', 1],
  ['sotteok', '소떡소떡'],
  ['sobulgogi', '소불고기덮밥'],
  ['sausage_platter', '소세지플래터', 1],
  ['soft_icecream', '소프트아이스크림'],
  ['watermelon_juice', '수박주스'],
  ['watermelon_hwachae', '수박화채'],
  ['sundae', '순대'],
  ['scoop_icecream', '스쿱 아이스크림'],
  ['steak_bowl', '스테이크덮밥'],
  ['spam_mayo', '스팸마요 덮밥', 1],
  ['ssiat_hotteok', '씨앗호떡'],
  ['americano', '아메리카노(아이스)'],
  ['icecream_bingsu', '아이스크림빙수'],
  ['achu_scoop', '아츄(스쿱)'],
  ['achu_gelato', '아츄(젤라또)'],
  ['apple_cinnamon_tea', '애플시나몬티(핫)'],
  ['apple_chamomile', '애플캐모마일', 1],
  ['yakisoba', '야끼소바'],
  ['eotteok', '어떡(어묵1+물떡1)'],
  ['eomuk', '어묵(2ea+국물)'],
  ['fishcake_udon', '어묵우동'],
  ['earl_grey_milk_tea', '얼그레이 밀크티(아이스)'],
  ['honey_hotteok', '옛날꿀호떡'],
  ['old_corndog', '옛날핫도그'],
  ['okonomiyaki', '오코노미야끼'],
  ['yuzu_tea', '유자차', 1],
  ['grapefruit_ade', '자몽에이드'],
  ['janchi_guksu', '잔치국수', 1],
  ['jeyuk', '제육덮밥'],
  ['gelato', '젤라또 아이스크림'],
  ['jjajang_mandu', '짜장군만두 덮밥', 1],
  ['jjajangmyeon', '짜장면'],
  ['green_grape_ade', '청포도에이드'],
  ['churros', '츄러스(30cm)'],
  ['chicken_mayo', '치킨마요덮밥'],
  ['chicken_wingbong', '치킨윙봉'],
  ['cafe_latte', '카페라떼(아이스)'],
  ['cup_dakgangjeong', '컵 닭강정'],
  ['cotton_candy_cup', '컵 솜사탕'],
  ['fruit_cup_12oz', '컵과일(12oz)'],
  ['fruit_cup_9oz', '컵과일(9oz)'],
  ['cookie', '쿠키'],
  ['croissant_sandwich', '크로와상 샌드위치'],
  ['club_sandwich', '클럽 샌드위치'],
  ['takoyaki', '타코야끼(10ea)'],
  ['twigim', '튀김', 1],
  ['popcorn', '팝콘(소)', 1],
  ['patbingsu', '팥빙수'],
  ['pastry_hotdog', '페스츄리핫도그'],
  ['hot_bar', '핫바'],
  ['hot_chocolate', '핫초코', 1],
  ['hoppang', '호빵'],
  ['tornado_potato', '회오리감자'],
  ['fried_chicken_skewer', '후라이드닭꼬치'],
  ['financier', '휘낭시에'],
  ['heukdwaeji', '흑돼지덮밥'],
  // 12-04 확정 메뉴 사진에 새로 들어온 16종(모두 실제 사진 — 사용자 확인)
  ['gunbam', '군밤(10ea)'],
  ['vin_chaud', '뱅쇼'],
  ['taiyaki', '일반붕어빵(2ea)'],
  ['bburinkle_hotteok', '뿌링클호떡'],
  ['injeolmi_tteokgui', '인절미떡구이'],
  ['cup_fishcake_udon', '컵어묵우동'],
  ['baby_potato', '통알감자(5ea)'],
  ['vanilla_latte', '바닐라라떼(아이스)'],
  ['ashotchu', '아샷추(아이스)'],
  ['caramel_macchiato', '카라멜마끼야또(아이스)'],
  ['cafe_mocha', '카페모카(아이스)'],
  ['hazelnut_latte', '헤이즐넛라떼(아이스)'],
  ['hazelnut_americano', '헤이즐넛아메리카노(아이스)'],
  ['choco_latte', '초코라떼(아이스)'],
  ['apple_mango_ade', '애플망고에이드'],
  ['grapefruit_honey_black_tea', '자몽허니블랙티(아이스)'],
];

// 이름에서 괄호·띄어쓰기를 뺀 것을 찾는 말로. "○○덮밥"은 "○○"만 말해도 찾음.
// 흔한 말과 겹치는 이름(어떡 → "어떡해요")은 찾지 않음
const SKIP = new Set(['어떡']);
const norm = (s) => String(s).replace(/\s+/g, '');
const KEYS = [];
for (const [id, name, ex] of FOOD_PHOTOS) {
  const base = norm(name.replace(/\([^)]*\)/g, ''));
  const keys = new Set([base]);
  const m = base.match(/^(.{2,})덮밥$/); if (m) keys.add(m[1]);
  for (const k of keys) if (!SKIP.has(k)) KEYS.push({ k, id, name, ex: !!ex });
}
KEYS.sort((a, b) => b.k.length - a.k.length);

// 손님 말에 나온 메뉴 사진(말한 순서, 최대 max장). 긴 이름부터 찾아 짧은 이름이 겹쳐 잡히지 않게(컵 닭강정 ≠ 닭강정)
function foodPhotosFor(text, max = 3) {
  let s = norm(text); const hits = [];
  for (const e of KEYS) {
    let at;
    while ((at = s.indexOf(e.k)) >= 0) {
      if (!hits.some((h) => h.id === e.id)) hits.push({ at, id: e.id, name: e.name, ex: e.ex });
      s = s.slice(0, at) + '\u0000'.repeat(e.k.length) + s.slice(at + e.k.length);
    }
  }
  return hits.sort((a, b) => a.at - b.at).slice(0, max).map(({ id, name, ex }) => ({ id, name, ex, src: `/images/foods/${id}.webp` }));
}

module.exports = { FOOD_PHOTOS, foodPhotosFor };
