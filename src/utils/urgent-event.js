const { PHONE_TEXT, COMPANY_PHONE_RE } = require('../config/company-contact.js');
const DAY_MS = 24 * 60 * 60 * 1000;

// UTC 날짜 연산으로 한국 시간의 달력 날짜만 비교한다.
function koreaDay(now = Date.now(), offset = 0) {
  return new Date(now + 9 * 60 * 60 * 1000 + offset * DAY_MS);
}

const dayString = (date) => date.toISOString().slice(0, 10);
const RELATIVE = { 오늘: 0, 내일: 1, 모레: 2, 글피: 3, today: 0, tomorrow: 1, 'the day after tomorrow': 2 };
// 연락·견적서 수신 날짜는 행사 날짜와 구별한다.
const CONTACT_DEADLINE = /^\s*(?:까지|쯤|에|은|는|도|만)?[\s,]*(?:견적서?\s*(?:(?:을|를)?\s*(?:받|보내|주)|먼저|만)|전화|통화|연락|회신|답변|콜백|call\b|send\b|reply\b)/i;
const CONTACT_BEFORE = /(?:견적서?|전화|통화|연락|회신|답변|call|send it|reply|(?:send|receive|get)\s+(?:the\s+)?quote)\s*(?:은|는|을|를)?\s*$/i;

function urgentEventDays(text, now = Date.now()) {
  const today = dayString(koreaDay(now));
  const input = String(text || '');
  const dates = [...input.matchAll(/(?<![가-힣A-Za-z])(?:오늘(?!날)|내일|모레|글피)|\b(?:the day after tomorrow|tomorrow|today)\b|(?<![\d/])(?:(\d{4})[-./])?(\d{1,2})\/(\d{1,2})(?![\d/])|(?<!\d)(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?!\d)|(?<!\d)(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일(?!\d)/gi)];
  for (let i = dates.length - 1; i >= 0; i--) {
    const m = dates[i];
    const before = input.slice(0, m.index).split(/[.!?,\n]/).pop();
    const after = input.slice(m.index + m[0].length, dates[i + 1]?.index);
    if (CONTACT_DEADLINE.test(after) || CONTACT_BEFORE.test(before) || /^\s*(?:(?:은|는|이|가)\s*)?(?:말고|아니)/.test(after)) continue;
    const relative = RELATIVE[m[0].toLowerCase()];
    if (relative !== undefined) return relative <= 2 ? relative : null;
    const year = m[1] || m[4] || m[7];
    const month = m[2] || m[5] || m[8];
    const day = m[3] || m[6] || m[9];
    const monthDay = `${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    let date = `${year || today.slice(0, 4)}-${monthDay}`;
    if (!year && date < today) date = `${Number(today.slice(0, 4)) + 1}-${monthDay}`;
    return [0, 1, 2].find((offset) => dayString(koreaDay(now, offset)) === date) ?? null;
  }
  return null;
}

const PROMPT = '[봇에게] 이번 행사는 한국 시간 기준 오늘·내일·모레에 해당하는 급건이에요. 기존대로 계산 가능한 견적을 안내하고 상담을 접수하세요. 견적이나 차량 여유 조회만으로 일정 가능·불가, 출력물 제작 가능·불가를 확약하지 마세요. 대표번호와 제작 제한 가능성은 서버가 별도로 안내합니다.';
const GUIDANCE = {
  ko: `가까운 일정이라 진행 가능 여부는 대표번호 **${PHONE_TEXT}**로 확인해 주세요. 현수막 등 맞춤 출력물은 제작이 어려울 수 있어요.`,
  en: `For this short-notice event, please call **${PHONE_TEXT}** to check availability. Custom printed materials such as banners may be difficult to produce in time.`,
};

function withUrgentEventGuidance(reply, english) {
  const notice = english ? GUIDANCE.en : GUIDANCE.ko;
  // 안내 문구는 서버가 한 번 붙인다. 일정·제작 확약만 빼고 다른 답과 견적은 보존한다.
  const commitment = /(?:오늘|내일|모레|당일|행사|일정|배정|제작)(?:\s*(?:행사|일정|진행|예약|배정|제작|은|는|이|가|에|도|으로|로|까지|모두|바로))*\s*(?:가능(?:합니다|해요|해\s?드려요|해\s?드릴\s?수\s?있어요)|불가능(?:합니다|해요)|불가(?:입니다|해요)|(?:할|해\s?드릴)\s?수\s?(?:있|없)(?:어요|습니다)|해\s?드릴게요|확정(?:됐어요|입니다))|\b(?:event|date|truck|availability|printing|banners?)\s+(?:is confirmed|is (?:un)?available|can be (?:made|printed)|cannot be (?:made|printed))\b/i;
  const bareCommitment = /^(?:네,?\s*)?(?:(?:불)?가능(?:합니다|해요)|불가입니다)[.!]?$/;
  const clean = reply.split('\n').map((line) => line.split(/(?<=[.?!])\s+/).filter((sentence) => {
    const text = sentence.trim();
    return !COMPANY_PHONE_RE.test(text) && !commitment.test(text) && !bareCommitment.test(text) && (!text || !notice.includes(text));
  }).join(' ')).join('\n').trim();
  return [clean, notice].filter(Boolean).join('\n\n');
}

module.exports = { koreaDay, urgentEventDays, withUrgentEventGuidance, PROMPT };
