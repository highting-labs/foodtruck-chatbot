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

// 현수막 안내(12-02 챗봇 강화): 무료 제공 / 추가 제작 / 견적서 발행 정보로 나눠 보여 줌(엑셀 2-1·2-2 문구 기준).
// 좌·우 맞춤 무료 여부는 계산기 기준(RULES.SIDE_FREE — 좌·우 맞춤 비용 자체와 부가세를 뺀 공급가액)과 실제 견적 결과로만 정함. 기준이 계산기에 없으면 유료로 안내(계산기와 같게)
// free: true(기준 이상) / false(기준 미만) / null(견적 전 — 기준을 함께 안내)
const { RULES } = require('../quote/quote-calc.js');
const BANNER_GUIDE_MARK = '🎨 현수막 디자인 안내';
const won = (n) => Math.round(n).toLocaleString('ko-KR');
function bannerGuide({ print, free, askInfo = true }) {
  const fee = print ? `1장당 ${won(print)}원` : '1장당 출력물 가격';
  const th = RULES.SIDE_FREE;
  const L = [`**${BANNER_GUIDE_MARK}**`];
  if (free === true && th) {
    L.push(`🎁 기본 제공 (무료) — 견적 ${won(th / 10000)}만 원 이상 혜택`, '· 상단·중앙 + 좌·우 옆면 현수막 — 모두 행사 문구로 제작해 드려요');
    L.push('➕ 추가 제작 (선택)', `· X배너 — ${fee}`);
  } else {
    L.push('🎁 기본 제공 (무료)', '· 상단·중앙 현수막 — 행사 문구로 제작해 드려요', '· 좌·우 옆면 — 따로 요청이 없으면 기본 디자인으로 나가요');
    L.push('➕ 추가 제작 (선택)', `· 좌·우 옆면 맞춤 현수막 / X배너 — ${fee}`);
    if (th && free === null) L.push(`· 견적(부가세·좌·우 맞춤 비용 제외)이 ${won(th / 10000)}만 원 이상이면 좌·우 맞춤 현수막은 무료예요`);
  }
  if (askInfo) L.push('📝 견적서 발행 정보', '· 받으실 분 성함 (또는 회사명)', '· 정확한 행사 장소 주소', '→ 남겨 주시면 담당자가 확인 후 견적서를 보내 드려요');
  return L.join('\n');
}
// 좌·우 맞춤 무료 여부: 이번 계산 결과 → 없으면 앞선 답의 합계(좌·우 현수막 금액 뺌) → 없으면 null
function sideFreeFrom(calcs, messages) {
  const th = RULES.SIDE_FREE;
  const ok = (calcs || []).filter((c) => c && c.status === 'ok').pop();
  if (ok) {
    if (typeof ok.bannerFree === 'boolean') return ok.bannerFree;
    return th ? Number(ok.subtotal) - Number((ok.costs || {}).좌우현수막 || 0) >= th : false;
  }
  const prev = (messages || []).filter((m) => m.role === 'assistant' && typeof m.content === 'string' && /\*\*합계\s?[\d,]+원/.test(m.content)).pop();
  if (!prev) return null;
  if (!th) return false;
  const num = (s) => Number(String(s).replace(/,/g, ''));
  const total = num(prev.content.match(/\*\*합계\s?([\d,]+)원/)[1]);
  const side = prev.content.match(/(?:좌·우|좌측|우측)\s?현수막[^\n—]*—\s?([\d,]+)원/);
  return total - (side ? num(side[1]) : 0) >= th;
}

module.exports = { BANNER_EX_MARK, BANNER_EX_PICS, BANNER_EX_BLOCK, stripBannerEx, BANNER_GUIDE_MARK, bannerGuide, sideFreeFrom };
