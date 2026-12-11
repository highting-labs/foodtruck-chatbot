// src/chat/case-photos.js — 진행 사례 사진(이슈 #134 실내부스, #135 랩핑 차량)
// 원본은 실무자가 준 사진 4장(12-08). 고객사 이름이 든 파일명은 쓰지 않고, 얼굴은 흐리게, 광고 모델 입간판은 잘라냄, 촬영 정보(EXIF)는 지움
// 채팅에는 -chat.jpg(가로 800), 누르면 -zoom.jpg(가로 1600) — index.html의 크게 보기가 -chat → -zoom으로 바꿔 엶
// 서버가 붙이는 때를 정함(모델이 사진 주소를 직접 쓰면 뺌). 한국어 손님만(현수막 예시와 같게)
const WRAP_CASE_MARK = '랩핑 차량 진행 사례예요';
const INDOOR_CASE_MARK = '실내부스 진행 사례예요';
const pics = (list) => list.map(([alt, src]) => `![${alt}](${src})`).join(' ');
const WRAP_CASE_BLOCK = `${WRAP_CASE_MARK} — 브랜드 디자인으로 랩핑한 차량으로 프로모션을 진행한 모습이에요. (누르면 크게 볼 수 있어요)\n`
  + pics([['랩핑 차량 사례 1', '/images/cases/wrap-01-chat.jpg'], ['랩핑 차량 사례 2', '/images/cases/wrap-02-chat.jpg']]);
const INDOOR_CASE_BLOCK = `${INDOOR_CASE_MARK} — 건물 로비에 부스를 차려 배식한 모습이에요. 실내 진행 가능 여부는 행사장 조건을 보고 담당자가 확인해요. (누르면 크게 볼 수 있어요)\n`
  + pics([['실내부스 사례 1', '/images/cases/indoor-01-chat.jpg'], ['실내부스 사례 2', '/images/cases/indoor-02-chat.jpg']]);

// 손님이 사례·사진을 보여 달라는 말
const SHOW_CASES = /사례|사진|예시|레퍼런스|포트폴리오|보여\s?(?:주|줄|줘|드)|볼\s?수/;

// 모델이 사례 사진·안내 문구를 직접 쓴 경우 빼냄
function stripCasePhotos(text) {
  return String(text).split('\n').filter((l) => !/\/images\/cases\//.test(l) && !l.includes(WRAP_CASE_MARK) && !l.includes(INDOOR_CASE_MARK))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const shown = (prevBot, mark) => prevBot.some((t) => String(t || '').includes(mark));

// 기업 렌탈 상담: 손님이 사례·사진을 보고 싶어 하거나 랩핑을 처음 말하면(한 대화에 한 번, 다시 보여 달라고 하면 또)
function wrapCaseFor({ lastText, prevBot }) {
  const asked = SHOW_CASES.test(lastText);
  return asked || (/랩핑|래핑/.test(lastText) && !shown(prevBot, WRAP_CASE_MARK)) ? WRAP_CASE_BLOCK : '';
}
// 케이터링 상담: 실내부스 비용이 들어간 견적을 처음 보여 줄 때(indoorSaid), 손님이 실내 사례·사진을 보여 달라고 할 때
function indoorCaseFor({ lastText, prevBot, indoorSaid }) {
  const asked = /실내|부스|로비|강당/.test(lastText) && SHOW_CASES.test(lastText);
  return asked || (indoorSaid && !shown(prevBot, INDOOR_CASE_MARK)) ? INDOOR_CASE_BLOCK : '';
}

module.exports = { WRAP_CASE_MARK, INDOOR_CASE_MARK, WRAP_CASE_BLOCK, INDOOR_CASE_BLOCK, stripCasePhotos, wrapCaseFor, indoorCaseFor };
