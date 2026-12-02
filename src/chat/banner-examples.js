// src/chat/banner-examples.js — 현수막 적용 예시 사진(이슈 #88)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 현수막 적용 예시(이슈 #88) — 차량별 예시 4장(9호·12호 × 좌·우만 기본 디자인 / 4곳 모두 고객 행사 디자인). 사용자 정정(12-01): "전체"는 기본 디자인이 아니라 고객이 디자인한 실제 사진
// 원본: 좌우만 기본 = _reports\banner-draft\2026-12-01_기본현수막_레퍼런스\truck0N_sides-only_mockup.jpg, 전체 고객 디자인 = _archive\2026-12-01\바탕화면_기본현수막시안\N호(풀현수막).jpg
// 채팅에는 -chat.jpg(가로 800, 약 80KB), 누르면 -zoom.jpg(가로 1600) — index.html의 크게 보기가 -chat → -zoom으로 바꿔 엶
// 안내 문구는 실무자 확인 내용(별도 요청 없으면 기본 디자인, 샘플 시안 중 랜덤, 차량·디자인은 담당자 확인). 금액 이야기는 넣지 않음(견적 규칙은 그대로)
const BANNER_EX_MARK = '별도 디자인 요청이 없으시면 기본 현수막 디자인으로 준비해 드려요.';
const BANNER_EX_PICS = [
  ['9호 차량 예시 — 좌·우만 기본 디자인(상단·중앙은 행사 디자인)', '/images/banners/banner-ex-t09-sides-chat.jpg'], ['9호 차량 예시 — 4곳 모두 고객 행사 디자인', '/images/banners/banner-ex-t09-custom-chat.jpg'],
  ['12호 차량 예시 — 좌·우만 기본 디자인(상단·중앙은 행사 디자인)', '/images/banners/banner-ex-t12-sides-chat.jpg'], ['12호 차량 예시 — 4곳 모두 고객 행사 디자인', '/images/banners/banner-ex-t12-custom-chat.jpg'],
];
const BANNER_EX_BLOCK = `${BANNER_EX_MARK} 아래는 차량별 예시예요 — 좌·우만 기본 디자인인 경우(상단·중앙은 행사 디자인)와 4곳 모두 행사 디자인으로 따로 제작한 경우예요. 기본 디자인은 샘플 시안 중 랜덤으로 배치되고, 실제 배정 차량과 디자인은 담당자가 확인 후 정해요.\n`
  + `사진 순서: 9호 좌·우 기본 · 9호 전체 행사 디자인 · 12호 좌·우 기본 · 12호 전체 행사 디자인 (누르면 크게 볼 수 있어요)\n`
  + BANNER_EX_PICS.map(([alt, src]) => `![${alt}](${src})`).join(' ');
// 모델이 예시 사진·안내 문구를 직접 쓴 경우 빼냄(서버가 정한 때에만 한 번 붙이려고)
function stripBannerEx(text) {
  return String(text).split('\n').filter((l) => !/\/banner-ex-t\d+-(sides|full|custom)-chat\.jpg/.test(l) && !l.includes(BANNER_EX_MARK) && !/^사진 순서: 9호/.test(l.trim()))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { BANNER_EX_MARK, BANNER_EX_PICS, BANNER_EX_BLOCK, stripBannerEx };
