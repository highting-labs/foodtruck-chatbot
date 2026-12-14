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

// 사진 유형 구분(실제 모델 시험 #257 P6, GPT 검수): 랩핑 사례 / 브랜딩 위치 / 스탠바이미(영상). 공개 승인된 건 랩핑·실내부스 사례뿐 —
// 브랜딩 위치·스탠바이미 사진은 승인 전(#268)이라 붙이지 않고 담당 매니저 안내. "사진"이라는 말만으로는 랩핑 사례를 붙이지 않음
const LOC_ASK = /위치|자리|어디에\s?(?:붙|들어)|어디\s?(?:붙|들어)/;
const STANBY_ASK = /스탠바이미|영상|모니터|stanbyme/i;
const WRAP_WORD = /랩핑|래핑/;
const CASE_WORD = /사례|레퍼런스|포트폴리오/;
const LOC_NOTE = '브랜딩 위치 참고 사진은 아직 준비 중이에요. 차량에 로고·현수막이 들어가는 위치는 담당 매니저가 안내드려요.';
const STANBY_NOTE = '스탠바이미(영상) 진행 사진은 아직 준비 중이에요. 필요하시면 담당 매니저가 안내드려요.';

// 기업 렌탈 상담: 손님이 랩핑 사례를 보여 달라고 하거나(유형 없이 "사례 보여 주세요"도) 랩핑을 처음 말하면(한 대화에 한 번, 다시 보여 달라고 하면 또).
// 브랜딩 위치·스탠바이미 사진을 물으면 준비 중 안내를 함께(여러 유형을 한 번에 물어도 각각)
function wrapCaseFor({ lastText, prevBot }) {
  const t = String(lastText || '');
  const show = SHOW_CASES.test(t);
  const loc = show && LOC_ASK.test(t), stanby = show && STANBY_ASK.test(t);
  const wrapAsked = show && (WRAP_WORD.test(t) ? (CASE_WORD.test(t) || !loc) : (CASE_WORD.test(t) && !loc && !stanby));
  const wrapFirst = WRAP_WORD.test(t) && !loc && !shown(prevBot, WRAP_CASE_MARK);
  return [wrapAsked || wrapFirst ? WRAP_CASE_BLOCK : '', loc ? LOC_NOTE : '', stanby ? STANBY_NOTE : ''].filter(Boolean).join('\n\n');
}
// 사진을 서버가 답 아래에 붙일 때, 모델이 쓴 "위에 있는 사진"·"앞서 보내 드린 사진" 같은 문장은 실제 위치와 어긋나서 뺌(실제 모델 시험 #257 P3)
function dropPhotoPointers(text) {
  return String(text).split('\n').map((line) => line.split(/(?<=[.?!])\s+/)
    .filter((sen) => !(/사진/.test(sen) && /위에|위쪽|앞서|앞에서|이전에|아까/.test(sen))).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// 케이터링 상담: 실내부스 비용이 들어간 견적을 처음 보여 줄 때(indoorSaid), 손님이 실내 사례·사진을 보여 달라고 할 때
function indoorCaseFor({ lastText, prevBot, indoorSaid }) {
  const asked = /실내|부스|로비|강당/.test(lastText) && SHOW_CASES.test(lastText);
  return asked || (indoorSaid && !shown(prevBot, INDOOR_CASE_MARK)) ? INDOOR_CASE_BLOCK : '';
}

module.exports = { WRAP_CASE_MARK, INDOOR_CASE_MARK, WRAP_CASE_BLOCK, INDOOR_CASE_BLOCK, LOC_NOTE, STANBY_NOTE, stripCasePhotos, wrapCaseFor, indoorCaseFor, dropPhotoPointers };
