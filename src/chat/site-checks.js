// src/chat/site-checks.js — 실내 행사·트럭 배치 조건(이슈 #134·#136)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 실내 행사·차량 배치 조건(이슈 #134·#136 — 실무 수정 요청 표 기준). 규격은 1톤 트럭 기준 '약' 값이고 차종별 적용은 담당자 확인, 경사 각도·안전 기준은 만들지 않음
const INDOOR_SAID = /실내\s?(에서|로|행사|부스|배식|진행|공간)|건물\s?(안|내부)|로비|강당|지하\s?\d\s?층|지하\s?(공간|행사장|광장)|팝업|pop\s?-?up|실내부스/i;
const SLOPE_SAID = /경사|비탈|언덕|오르막|내리막/;
const ENTRY_SAID = /지하\s?주차장|높이\s?제한|진입\s?(높이|제한|어려|안\s?돼|불가)|층고|천장\s?높이/;
const TRUCK_SPEC = '1톤 트럭 기준 길이 약 5m·폭 약 2m·높이 약 3m, 행사 때 윙(옆면)을 열면 높이 약 5m';
const INDOOR_CHECK = ['행사장에서 트럭 세울 곳(주차장)까지 거리', '엘리베이터·카트(구르마)로 짐을 옮길 수 있는지', '높이 약 3m 탑차가 들어가 주차할 수 있는지(주차 지원 여부)', '실내 220V 전기 사용 가능 여부(실내에서는 발전기 소음·매연 때문에 발전기 사용이 어려움)'];
// 트럭 여러 대 요청(12-02 실무 확정): 대수는 회사 기준에 맞춰 운영 매니저가 정함 — 챗봇은 1대 기준 견적만 내고 매니저 확인으로 넘김
// 손님 말에서 "트럭 3대", "차량 두 대", "푸드트럭 여러 대"를 찾아 대수(여러 대면 0)를 돌려줌. 1대·없으면 null
const KO_N = { 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6 };
function trucksAsked(text) {
  let n = null;
  // 둘째 갈래: 여러 대를 말한 뒤 트럭이라는 말 없이 "1대로 할게요"·"한 대만"으로 줄인 말(발전기·모니터·배너 대수는 제외)
  for (const m of String(text || '').matchAll(/(?:트럭|차량|푸드\s?트럭|커피차)\s?(?:을|를|은|는|도|이|가|로|으로)?\s?(\d{1,2}|두|세|네|다섯|여섯|여러|한)\s?대|(?<!발전기\s?|모니터\s?|배너\s?|\d)(1|한)\s?대\s?(?:만|로|면|짜리|씩|$|[\s,.!?])/g)) {
    if (m[2] && n === null) continue;   // 여러 대 요청이 없으면 상관없음
    const k = m[1] || m[2], v = /^\d+$/.test(k) ? Number(k) : k === '한' ? 1 : KO_N[k] || 0;
    if (v === 1) { n = null; continue; }   // 나중에 "1대로 할게요"라고 줄였으면 요청 없음
    n = v;
  }
  return n;
}
const SITE_MARK = '🚚 트럭 배치:';
const SITE_LINE = `${SITE_MARK} ${TRUCK_SPEC}까지 올라가요. 이 크기가 들어갈 평평한 공간이 필요해요. 경사가 심한 곳에서는 진행할 수 없어요. 경사나 진입 높이 제한(지하 주차장 등)이 있으면 미리 알려 주세요 — 현장 확인 후 안내드려요.`;

// 손님이 경사·진입 조건을 '있다'고 말했는지 — "진입 제한 없어요"·"경사는 없고 평지예요"처럼 없다고 한 마디는 빼고 봄(테스터 #168 통합 확인)
// "있는지 모르겠어요"처럼 확인이 필요한 말은 그대로 언급으로 봄
const SITE_NEG = /없어|없고|없습|없음|없는|없다|없이|없을|아니|아녜|괜찮|평평|평지|상관\s?없|문제\s?없/;
const SITE_UNSURE = /몰라|모르|확인|있는지|있을지|있을\s?수/;
function siteSaid(re, text) {
  return String(text || '').split(/[.?!\n]+|(?<=고|며|는데|지만|,)\s+/).some((c) => re.test(c) && (!SITE_NEG.test(c) || SITE_UNSURE.test(c)));
}

// 손님이 말한 현장 조건 원문(이슈 #233): 실내·지하·주차·진입 높이(2.3m 같은 숫자)·실내부스·경사·엘리베이터를 말한 마디를 그대로 모음.
// 담당자가 "진입 높이·지하 언급"이라는 종류만 보고 2.3m·외부 주차 미정 같은 실제 값을 다시 묻지 않게 — 챗봇이 만들거나 고쳐 쓰지 않고 손님 말만 옮김
// 가스·화기는 늘 옮기고(조리 메뉴 가능 여부), 전기는 "전기 돼요" 같은 흔한 말은 빼고 제한·불가만(테스터 #237 TC-07: "가스 불가"가 빠짐)
const SITE_FACT = /실내|지하|주차(?!장로)|높이|층고|천장|진입|경사|엘리베이터|부스|가스|LPG|화기|불\s?(?:사용|못|안)|(?:전기|전원|콘센트)[^,.?!\n]{0,12}(?:안\s?(?:돼|되|나)|불가|없|부족|약|제한|용량|kw|킬로)|\d(?:\.\d+)?\s?(?:m|미터)(?![a-z])/i;
// 현장 조건이 아닌 말: 주문 수량("김밥 부스 2개 주세요"), 주소("강남구 주차장로 12") — 실내·지하·높이를 함께 말한 마디는 남김
const NOT_FACT = /\d+\s?(?:개|인분|잔|세트|명)\s?(?:주세요|부탁|이요|요)|주소|[가-힣]+(?:로|길)\s?\d+(?:-\d+)?(?!\s?(?:m|미터|층))/;
const CORE_FACT = /실내|지하|높이|층고|천장|진입|경사|엘리베이터|\d(?:\.\d+)?\s?(?:m|미터)(?![a-z])/i;
function siteFacts(texts) {
  const { PHONE_SRC, EMAIL_SRC } = require('../inquiry/contact.js');
  const out = [];
  for (const t of texts || []) {
    if (/^\s*(견적서 받을 곳|연락받을 곳):/.test(String(t))) continue;   // 연락처 카드 제출 말
    const masked = String(t).replace(new RegExp(PHONE_SRC, 'g'), '(번호 생략)').replace(new RegExp(EMAIL_SRC, 'g'), '(이메일 생략)');   // 관리실·다른 사람 연락처가 알림·시트에 섞이지 않게(자르기 전에 — 이메일의 점)
    for (let c of masked.split(/(?<=[?!\n])|(?<=\.)(?!\d)|,\s+/)) {   // "2.3m"의 점, "1,000"의 쉼표에서는 자르지 않음
      c = c.replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '');
      if (!c || !SITE_FACT.test(c) || (NOT_FACT.test(c) && !CORE_FACT.test(c))) continue;
      if (c.length > 60) c = c.slice(0, 60) + '…';
      if (!out.includes(c)) out.push(c);
    }
  }
  return out.slice(-8);
}

module.exports = { CORE_FACT, INDOOR_SAID, SLOPE_SAID, ENTRY_SAID, TRUCK_SPEC, INDOOR_CHECK, SITE_MARK, SITE_LINE, trucksAsked, siteSaid, siteFacts };
