const { BUFFET_OVERVIEW } = require('../knowledge/knowledge.js');
const { resolveRegion, REGION_KEYWORDS } = require('../quote/quote-engine.js');

const ISLANDS = '제주·섬지역권';
const TRAVEL = /출장\s*(?:비용|비|료|요금)|\btravel (?:fee|cost|charge)s?\b/i;
const ALL_REGIONS = /전국|전\s*지역|(?:권역|지역)\s*(?:별|마다|전체)|모든\s*(?:권역|지역)|출장비\s*표|전부|\b(?:nationwide|all regions|by region)\b/i;
const BUFFET = /뷔페|부페|\bbuffet\b/i;
const BUFFET_QUESTION = /구성|종류|메뉴|차이|비교|선택|고를|소개|궁금|알려|보여|뭐|어떻게|\b(?:menu|options|tiers|include)\b/i;
const QUOTE_OR_ORDER = /\d+\s*(?:인분|잔|명|servings?|guests?)|견적(?:서)?\s*(?:을|를|도)?\s*(?:내|받|보내|뽑|계산|해|부탁|신청)|합계|총\s*(?:액|금액|비용)|접수|예약|주문|결제|변경|취소|포함|제외|(?:빼|넣|추가)\s*(?:줘|주세요|주세)|\b(?:book|reserve|total|estimate|quote|order)\b/i;

function travelRegion(text, travel) {
  // 해상 이동이 필요한 문의는 인근 육지 권역보다 별도 확인을 우선한다.
  if (REGION_KEYWORDS[ISLANDS].some((keyword) => keyword !== '섬' && text.includes(keyword)) || /(?:^|[^가-힣])섬(?:\s|지역|에서|으로|에|은|도|이요|출장|$)/.test(text)) return ISLANDS;
  // 보드 권역 이름 그대로와 등록된 행사장 이름은 기존 매핑을 먼저 적용한다.
  if (Object.hasOwn(travel, text)) return resolveRegion(travel, text);
  // '부산 중구'처럼 여러 시·도에 있는 구 이름이 도시보다 우선되지 않게 한다.
  for (const word of text.split(/[^가-힣·]+/)) {
    const region = resolveRegion(travel, word);
    if (region && region !== ISLANDS) return region;
  }
  return null;
}

function travelInfo(text, travel, previousRegion, english) {
  const all = ALL_REGIONS.test(text);
  const regions = all ? [...new Set([...Object.keys(REGION_KEYWORDS), ...Object.keys(travel)])] : [travelRegion(text, travel)];
  if (!regions[0] && /^(?:그럼\s*)?출장\s*비\s*(?:는|가|도|만)?\s*(?:얼마|알려|궁금|어떻|요|\?|$)/.test(text)) regions[0] = previousRegion;
  if (!regions[0]) return english ? 'Which city or county is the event in? Travel fees vary by region.' : '출장비는 권역별로 달라요. 행사 지역의 시·군을 알려 주시면 확인해 드릴게요.';

  const confirmedOnly = english ? 'Our team will confirm the fee.' : '별도 문의 · 담당자가 출장비를 확인해 드려요.';
  const rows = regions.map((region) => {
    const fee = travel[region];
    const amount = region !== ISLANDS && Number.isSafeInteger(fee) && fee >= 0
      ? `${fee.toLocaleString('ko-KR')}${english ? ' KRW' : '원'}` : confirmedOnly;
    return `- **${region}** — ${amount}`;
  });
  return [english ? '**Travel fees per truck**' : '**출장비(차량 1대 기준)**', ...rows].join('\n');
}

// 문의만 답하는 경로. 견적·접수 및 다른 상담 유형은 기존 흐름으로 처리한다.
function cateringInfo({ text, travel, previousRegion, english }) {
  if (QUOTE_OR_ORDER.test(text)) return null;
  const travelAsked = TRAVEL.test(text);
  // 구성 목록은 한국어 상담 지식의 원문을 사용한다.
  const buffetAsked = !english && BUFFET.test(text) && BUFFET_QUESTION.test(text);
  if (!travelAsked && !buffetAsked) return null;

  const blocks = [];
  if (travelAsked) blocks.push(travelInfo(text, travel, previousRegion, english));
  if (buffetAsked) {
    blocks.push(`**출장뷔페 구성**\n${BUFFET_OVERVIEW}`);
    if (/가격|얼마|비용|금액|단가/.test(text.replace(TRAVEL, ''))) blocks.push('출장뷔페 금액은 담당자가 확인해 드려요.');
  }
  return blocks.join('\n\n');
}

module.exports = { cateringInfo };
