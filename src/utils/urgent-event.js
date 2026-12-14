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

// 손님 말의 행사 날짜(YYYY-MM-DD, 말한 순서). 연락·견적서 수신 날짜와 "○일 말고"는 뺌. 달력에 없는 날짜도 그대로(쓰는 쪽에서 거름)
function eventDates(text, now = Date.now()) {
  const today = dayString(koreaDay(now));
  const input = String(text || '');
  const out = [];
  const dates = [...input.matchAll(/(?<![가-힣A-Za-z])(?:오늘(?!날)|내일|모레|글피)|\b(?:the day after tomorrow|tomorrow|today)\b|(?<![\d/])(?:(\d{4})[-./])?(\d{1,2})\/(\d{1,2})(?![\d/])|(?<!\d)(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?!\d)|(?<!\d)(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일(?!\d)/gi)];
  for (let i = 0; i < dates.length; i++) {
    const m = dates[i];
    const before = input.slice(0, m.index).split(/[.!?,\n]/).pop();
    const after = input.slice(m.index + m[0].length, dates[i + 1]?.index);
    if (CONTACT_DEADLINE.test(after) || CONTACT_BEFORE.test(before) || /^\s*(?:(?:은|는|이|가)\s*)?(?:말고|아니)/.test(after)) continue;
    const relative = RELATIVE[m[0].toLowerCase()];
    if (relative !== undefined) { out.push(dayString(koreaDay(now, relative))); continue; }
    const year = m[1] || m[4] || m[7];
    const month = m[2] || m[5] || m[8];
    const day = m[3] || m[6] || m[9];
    const monthDay = `${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    let date = `${year || today.slice(0, 4)}-${monthDay}`;
    if (!year && date < today) date = `${Number(today.slice(0, 4)) + 1}-${monthDay}`;
    out.push(date);
  }
  return out;
}

// 마지막으로 말한 행사 날짜가 오늘·내일·모레면 그 날수(0~2), 아니면 null
function urgentEventDays(text, now = Date.now()) {
  const date = eventDates(text, now).at(-1);
  if (!date) return null;
  return [0, 1, 2].find((offset) => dayString(koreaDay(now, offset)) === date) ?? null;
}

const PROMPT = '[봇에게] 이번 행사는 한국 시간 기준 오늘·내일·모레에 해당하는 급건이에요. 기존대로 계산 가능한 견적을 안내하고 상담을 접수하세요. 견적이나 차량 여유 조회만으로 일정 가능·불가, 출력물 제작 가능·불가를 확약하지 마세요. 대표번호와 제작 제한 가능성은 서버가 별도로 안내합니다.';
const GUIDANCE = {
  ko: `가까운 일정이라 진행 가능 여부는 대표번호 **${PHONE_TEXT}**로 확인해 주세요. 현수막 등 맞춤 출력물은 제작이 어려울 수 있어요.`,
  en: `For this short-notice event, please call **${PHONE_TEXT}** to check availability. Custom printed materials such as banners may be difficult to produce in time.`,
};

// 답이 현수막·랩핑 같은 맞춤 출력물을 다루면 "담당자 확인"과 "대표번호 확인"이 두 갈래로 나오지 않게 한 안내로(실제 모델 시험 #286 R3, GPT 검수).
// 대표번호 연락이라는 급건 안전장치는 그대로, 제작 가능 여부는 약속하지 않음
const PRINT_GUIDANCE = {
  ko: `가까운 일정이라 현수막 등 맞춤 출력물의 제작 가능 여부와 진행 가능 여부는 대표번호 **${PHONE_TEXT}**로 연락 주시면 담당자가 바로 확인해 드려요. 일정상 제작을 미리 약속드릴 수는 없어요.`,
  en: `For this short-notice event, please call **${PHONE_TEXT}** and our staff will check right away whether the banner or other custom prints and the event itself can be arranged in time. We can't promise production in advance.`,
};
const PRINT_WORD = /현수막|출력물|배너|랩핑|래핑|banner|wrap|print/i;
// 모델이 따로 쓴 "제작 가능 여부는 담당자가 확인해서 안내드릴게요" — 위 한 안내와 겹침
const STAFF_CHECK = /(?:가능\s?여부|가능한지|되는지).{0,30}담당(?:자|\s?매니저).{0,20}(?:확인|안내)|담당(?:자|\s?매니저).{0,20}(?:확인|안내).{0,20}(?:제작|가능\s?여부)|(?:staff|manager|team).{0,30}(?:check|confirm).{0,30}(?:production|print|banner|availability)/i;

function withUrgentEventGuidance(reply, english) {
  const print = PRINT_WORD.test(String(reply || '')) && STAFF_CHECK.test(String(reply || ''));   // 모델이 따로 담당자 확인을 말해 두 갈래가 될 때만(그 밖의 급건 안내는 기존 문구)
  const notice = (print ? PRINT_GUIDANCE : GUIDANCE)[english ? 'en' : 'ko'];
  // 안내 문구는 서버가 한 번 붙인다. 일정·제작 확약만 빼고 다른 답과 견적은 보존한다("대부분 진행 가능해요"·"문제없이 진행하실 수 있어요"도 확약 — 실무 캡처, 전수 검수 REQ-092).
  const commitment = /(?:오늘|내일|모레|당일|행사|일정|배정|제작)(?:\s*(?:행사|일정|진행|예약|배정|제작|은|는|이|가|에|도|으로|로|까지|모두|바로|대부분|거의|충분히|문제\s?없이|무리\s?없이))*\s*(?:가능(?:합니다|해요|해\s?드려요|해\s?드릴\s?수\s?있어요)|불가능(?:합니다|해요)|불가(?:입니다|해요)|(?:할|하실|해\s?드릴)\s?수\s?(?:있|없)(?:어요|습니다)|해\s?드릴게요|확정(?:됐어요|입니다))|\b(?:event|date|truck|availability|printing|banners?)\s+(?:is confirmed|is (?:un)?available|can be (?:made|printed)|cannot be (?:made|printed))\b/i;
  const bareCommitment = /^(?:네,?\s*)?(?:(?:불)?가능(?:합니다|해요)|불가입니다)[.!]?$/;
  // 평소 제작 기한("현수막은 행사 2일 전까지 제작 가능")은 오늘~모레 행사에 맞지 않아 첫 문장으로 나오면 앞뒤가 어긋남(#289 회귀 관찰 1)
  const usualLeadTime = /\d+\s*일\s*전까지(?:도|는)?\s*(?:제작|출력)/;
  const clean = reply.split('\n').map((line) => line.split(/(?<=[.?!])\s+/).filter((sentence) => {
    const text = sentence.trim();
    return !COMPANY_PHONE_RE.test(text) && !commitment.test(text) && !bareCommitment.test(text) && !usualLeadTime.test(text) && (!text || !notice.includes(text)) && !(print && STAFF_CHECK.test(text));
  }).join(' ')).join('\n').trim();
  return [clean, notice].filter(Boolean).join('\n\n');
}

module.exports = { koreaDay, eventDates, urgentEventDays, withUrgentEventGuidance, PROMPT };
