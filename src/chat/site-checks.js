// src/chat/site-checks.js — 실내 행사·트럭 배치 조건(이슈 #134·#136)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 실내 행사·차량 배치 조건(이슈 #134·#136 — 실무 수정 요청 표 기준). 규격은 1톤 트럭 기준 '약' 값이고 차종별 적용은 담당자 확인, 경사 각도·안전 기준은 만들지 않음
const INDOOR_SAID = /실내\s?(에서|로|행사|부스|배식|진행|공간)|건물\s?(안|내부)|로비|강당|지하\s?\d\s?층|지하\s?(공간|행사장|광장)|팝업|pop\s?-?up|실내부스/i;
const BOOTH_N = /부스\s?(?:는|은|를|도|가|이)?\s?(\d{1,2})\s?(개|곳|동|대)/;
const SLOPE_SAID = /경사|비탈|언덕|오르막|내리막/;
const ENTRY_SAID = /지하\s?주차장|높이\s?제한|진입\s?(높이|제한|어려|안\s?돼|불가)|층고|천장\s?높이/;
const TRUCK_SPEC = '1톤 트럭 기준 길이 약 5m·폭 약 2m·높이 약 3m, 행사 때 윙(옆면)을 열면 약 5m';
const INDOOR_CHECK = ['행사장에서 트럭 세울 곳(주차장)까지 거리', '엘리베이터·카트(구르마)로 짐을 옮길 수 있는지', '높이 약 3m 탑차가 들어가 주차할 수 있는지(주차 지원 여부)', '실내 220V 전기 사용 가능 여부(실내에서는 발전기 소음·매연 때문에 발전기 사용이 어려움)'];
const SITE_MARK = '🚚 트럭 배치:';
const SITE_LINE = `${SITE_MARK} ${TRUCK_SPEC}이 들어갈 평평한 공간이 필요해요. 경사가 심한 곳에서는 진행할 수 없어요. 경사나 진입 높이 제한(지하 주차장 등)이 있으면 미리 알려 주세요 — 현장 확인 후 안내드려요.`;

module.exports = { INDOOR_SAID, BOOTH_N, SLOPE_SAID, ENTRY_SAID, TRUCK_SPEC, INDOOR_CHECK, SITE_MARK, SITE_LINE };
