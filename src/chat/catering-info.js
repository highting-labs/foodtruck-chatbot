const { BUFFET_OVERVIEW } = require('../knowledge/knowledge.js');
const { resolveRegion, travelFee, REGION_KEYWORDS } = require('../quote/quote-engine.js');

const TRAVEL = /출장\s*(?:비용|비|료|요금)|\btravel (?:fee|cost|charge)s?\b/i;
const ALL_REGIONS = /전국|전\s*지역|(?:권역|지역)\s*(?:별|마다|전체)|모든\s*(?:권역|지역)|출장비\s*표|전부|\b(?:nationwide|all regions|by region)\b/i;
const BUFFET = /뷔페|부페|\bbuffet\b/i;
const BUFFET_QUESTION = /구성|종류|메뉴|차이|비교|선택|고를|소개|궁금|알려|보여|뭐|어떻게|\b(?:menu|options|tiers|include)\b/i;
const QUOTE_OR_ORDER = /\d+\s*(?:인분|잔|명|servings?|guests?)|견적(?:서)?\s*(?:을|를|도)?\s*(?:내|받|보내|뽑|계산|해|부탁|신청)|합계|총\s*(?:액|금액|비용)|접수|예약|주문|결제|변경|취소|포함|제외|(?:빼|넣|추가)\s*(?:줘|주세요|주세)|\b(?:book|reserve|total|estimate|quote|order)\b/i;

function isTravelOnly(text, match) {
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length).replace(/\s+/g, '').replace(/[.!?？]+$/, '');
  if (/[?？]|(?:이?랑|하고|와|과|및|그리고|\band)\s|(?:가격|요금|구성)[^,\n]{0,12}[,\n]/i.test(before)) return false;
  // 출장비 뒤에는 짧은 요금 질문 표현만 허용한다. 새로운 항목이 나오면 일반 상담으로 이어 간다.
  return /^(?:표)?[는은를을가도만]?(?:(?:권역|지역)별(?:로)?)?(?:전부|전체)?(?:(?:얼마(?:나|정도)?(?:예요|에요|인가요|인지)?|어떻게(?:되나요|돼요)?)?(?:궁금(?:해요|합니다)?|(?:알려|보여)(?:주세요|주실래요|줘요?))?|요|인가요|please)$/i.test(after);
}

function travelInfo(text, travel, previousRegion, english) {
  const all = ALL_REGIONS.test(text);
  const regions = all ? [...new Set([...Object.keys(REGION_KEYWORDS), ...Object.keys(travel)])] : [resolveRegion(travel, text)];
  if (!regions[0] && /^(?:그럼\s*)?출장\s*비\s*(?:는|가|도|만)?\s*(?:얼마|알려|궁금|어떻|요|\?|$)/.test(text)) regions[0] = previousRegion;
  if (!regions[0]) return english ? 'Which city or county is the event in? Travel fees vary by region.' : '출장비는 권역별로 달라요. 행사 지역의 시·군을 알려 주시면 확인해 드릴게요.';

  const confirmedOnly = english ? 'Our team will confirm the fee.' : '별도 문의 · 담당자가 출장비를 확인해 드려요.';
  const rows = regions.map((region) => {
    const fee = travelFee(travel, region);
    const amount = fee === null ? confirmedOnly : `${fee.toLocaleString('ko-KR')}${english ? ' KRW' : '원'}`;
    const provisional = region === '경기권(임시)' && fee !== null ? (english ? ' (estimate; subject to exact location)' : ' (세부 지역 확인 후 조정)') : '';
    return `- **${region}** — ${amount}${provisional}`;
  });
  return [english ? '**Travel fees per truck**' : '**출장비(차량 1대 기준)**', ...rows].join('\n');
}

// 출장비를 묻던 흐름의 후속 질문 — "출장비"라는 말 없이 지역만 바꿔 물음("광주광역시는 얼마인가요?")(6차 검수 P1-4).
// 직전 답이 출장비 안내(견적 합계 없음)이고, 이번 말이 지역 + 짧은 물음뿐일 때만. 권역 판정은 계산기와 같은 resolveRegion
const FOLLOW_ASK = /얼마|어때요|어떻게\s?(?:돼요|되나요)|요\s*[?？]?$|[?？]$/;
function travelFollowUp(text, travel, prevBot) {
  const prev = String(prevBot || '');
  if (!/출장비/.test(prev) || /\*\*(?:합계|Total)/i.test(prev)) return false;
  const t = String(text || '').trim();
  return t.length <= 40 && FOLLOW_ASK.test(t) && !!resolveRegion(travel, t);
}

// 문의만 답하는 경로. 견적·접수 및 다른 상담 유형은 기존 흐름으로 처리한다.
function cateringInfo({ text, travel, previousRegion, english, prevBot }) {
  if (QUOTE_OR_ORDER.test(text)) return null;
  const named = text.match(TRAVEL), follow = !named && travelFollowUp(text, travel, prevBot);
  const travelAsked = named || follow;
  // 구성 목록은 한국어 상담 지식의 원문을 사용한다.
  const buffetAsked = !english && BUFFET.test(text) && BUFFET_QUESTION.test(text);
  if (!travelAsked && !buffetAsked) return null;

  const blocks = [];
  if (travelAsked) blocks.push(travelInfo(text, travel, previousRegion, english));
  if (buffetAsked) {
    blocks.push(`**출장뷔페 구성**\n${BUFFET_OVERVIEW}`);
    if (/가격|얼마|비용|금액|단가/.test(text.replace(TRAVEL, ''))) blocks.push('출장뷔페 금액은 담당자가 확인해 드려요.');
  }
  return { reply: blocks.join('\n\n'), mixed: Boolean(named && !isTravelOnly(text, named)) };
}

// 출장비와 다른 질문을 함께 받은 답: 서버가 보드 출장비 표를 붙이므로 모델이 직접 쓴 권역별 출장비 줄·제목은 뺌(6차 검수 P2: 전국 출장비 목록이 두 번 나옴)
function withTravelBlock(reply, block, travel) {
  // 모델은 권역 이름을 줄여 쓰기도 함("제주·섬지역", "제주") — 끝의 '권'을 뗀 이름과 '·' 앞 이름도 봄. 목록 줄(-·•·번호·표)이고 금액·별도 안내가 있을 때만 뺌(테스터 #173-6)
  const names = [...new Set(Object.keys(travel || {}).flatMap((n) => [n, n.replace(/권$/, ''), n.split('·')[0]]))].filter((n) => n.length >= 2);
  const row = (l) => /^\s*(?:[-·•*]|\d+[.)]|\|)/.test(l) && names.some((n) => l.includes(n)) && /\d[\d,]*\s*원|별도|담당자|문의|KRW/i.test(l);
  const head = (l) => /^\s*(?:#+\s*)?\**\s*(?:(?:권역|지역)\s*별\s*|전국\s*)?출장비[^\n]{0,24}?\**\s*:?\s*$/.test(l);
  const kept = String(reply || '').split('\n').filter((l) => !row(l) && !head(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return [kept, block].filter(Boolean).join('\n\n');
}

function alignQuotedTravel(reply, calcs, english) {
  if (!/^\s*(?:[-·•]\s*)?\*\*(?:합계|Total)/im.test(reply)) return reply;
  const quoted = calcs.filter((c) => c.status === 'ok');
  if (quoted.length !== 1 || quoted[0]._gate || !quoted[0].regionGroup) return reply;
  const quote = quoted[0];
  const fee = quote.costs.출장비;
  const separate = english ? 'Our team will confirm the travel fee separately. It is excluded from the estimate.' : '출장비는 담당자 확인 후 별도 안내해 드려요. 예상 합계에는 미포함이에요.';
  const lines = reply.split('\n');
  const item = /^\s*(?:[-·•]\s*)?(?:\*\*)?(?:출장비|Travel fees?)(?:\s*\([^)]*\))?(?:\*\*)?\s*[:—–-]/i;
  const index = lines.findIndex((line) => item.test(line));
  const feeLine = english ? `Travel fee (${quote.region}) — ${fee.toLocaleString('ko-KR')} KRW` : `출장비(${quote.region}) — ${fee.toLocaleString('ko-KR')}원`;
  if (index >= 0) {
    const displayed = lines[index].match(/([\d,]+)\s*(?:원|KRW)/i);
    if (quote.travelPending) lines[index] = separate;
    else if (!displayed || Number(displayed[1].replace(/,/g, '')) !== fee) {
      lines[index] = feeLine;
    }
  } else if (quote.travelPending && !/(?:출장비[^\n]*(?:별도|미포함)|travel fee[^\n]*(?:separate|exclud))/i.test(reply)) lines.push('', separate);
  else if (!quote.travelPending && !/출장비|Travel fee/i.test(reply)) {
    const totalIndex = lines.findIndex(line => /^\s*(?:[-·•]\s*)?\*\*(?:합계|Total)/i.test(line));
    if (totalIndex >= 0) lines.splice(totalIndex, 0, feeLine);
  }
  if (quote.travelEstimated && !/세부 지역 확인 후 조정|정확한 행사 지역에 따라 달라|subject to exact location/i.test(lines.join('\n'))) lines.push(english ? 'Travel fee is provisional and subject to exact location.' : '경기권 출장비는 임시 적용한 금액이며 세부 지역 확인 후 조정돼요.');
  return lines.join('\n');
}

module.exports = { cateringInfo, alignQuotedTravel, withTravelBlock };
