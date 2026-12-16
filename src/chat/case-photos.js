// src/chat/case-photos.js — 진행 사례 사진(이슈 #134 실내부스, #135 랩핑 차량)
// 원본은 실무자가 준 사진 4장(12-08). 고객사 이름이 든 파일명은 쓰지 않고, 얼굴은 흐리게, 광고 모델 입간판은 잘라냄, 촬영 정보(EXIF)는 지움
// 채팅에는 -chat.jpg(가로 800), 누르면 -zoom.jpg(가로 1600) — index.html의 크게 보기가 -chat → -zoom으로 바꿔 엶
// 브랜딩 위치(#268): 위치 안내 그림(banner-guide, 기존 공개 이미지 재사용) + 실제 행사 사진 1장(branding-01, 브랜드 프로모션 행사). 얼굴·QR·촬영 정보 지움. AI 생성 이미지는 실제 사례로 오인될 수 있어 쓰지 않음
// 스탠바이미 사진 2장(#268): 12-08 실무 자료 엑셀 첨부 예시 — 얼굴·차량 번호판·가게 전화번호·QR·촬영 정보 지움(standby-01은 원본이 가로 998이라 확대용도 998)
// 서버가 붙이는 때를 정함(모델이 사진 주소를 직접 쓰면 뺌). 한국어 손님만(현수막 예시와 같게)
// 공개 승인된 사진(2026-12-15 사용자 승인, #257 — 7종 전체 공개, 가공 상태 그대로). images/cases에는 이 목록의 -chat·-zoom만 둠:
// 목록에 없는 파일이 저장소에 있으면 시험이 실패함(test/case-photos.test.js) — 보류·제외 사진이 직접 주소로도 배포되지 않게
const APPROVED_PHOTOS = ['indoor-01', 'indoor-02', 'wrap-01', 'wrap-02', 'branding-01', 'standby-01', 'standby-02'];
const WRAP_CASE_MARK = '랩핑 차량 진행 사례예요';
const INDOOR_CASE_MARK = '실내부스 진행 사례예요';
const BRANDING_CASE_MARK = '브랜딩 위치 안내예요';
const BRANDING_EX_MARK = '실제 행사 예시예요';
const STANBY_CASE_MARK = '스탠바이미 진행 예시예요';
const pics = (list) => list.map(([alt, src]) => `![${alt}](${src})`).join(' ');
const WRAP_CASE_BLOCK = `${WRAP_CASE_MARK} — 브랜드 디자인으로 랩핑한 차량으로 프로모션을 진행한 모습이에요. (누르면 크게 볼 수 있어요)\n`
  + pics([['랩핑 차량 사례 1', '/images/cases/wrap-01-chat.jpg'], ['랩핑 차량 사례 2', '/images/cases/wrap-02-chat.jpg']]);
const INDOOR_CASE_BLOCK = `${INDOOR_CASE_MARK} — 건물 로비에 부스를 차려 배식한 모습이에요. 실내 진행 가능 여부는 행사장 조건을 보고 담당자가 확인해요. (누르면 크게 볼 수 있어요)\n`
  + pics([['실내부스 사례 1', '/images/cases/indoor-01-chat.jpg'], ['실내부스 사례 2', '/images/cases/indoor-02-chat.jpg']]);
const BRANDING_GUIDE_SRC = '/images/banners/banner-guide-chat.jpg';   // 이미 공개돼 케이터링 답에 쓰는 위치별 안내 그림 — 새 파일을 만들지 않고 재사용
const BRANDING_CASE_BLOCK = `${BRANDING_CASE_MARK} — 차량 상단·좌측·우측·행사 메뉴판·X배너가 들어가는 위치를 표시한 그림이에요. 실제 위치·규격은 담당 매니저가 안내드려요. (누르면 크게 볼 수 있어요)\n`
  + pics([['푸드트럭 현수막 위치 안내', BRANDING_GUIDE_SRC]]) + `\n\n${BRANDING_EX_MARK} — 브랜드 로고와 디자인을 차량에 적용해 진행한 모습이에요.\n`
  + pics([['브랜딩 실제 행사 예시', '/images/cases/branding-01-chat.jpg']]);
const STANBY_CASE_BLOCK = `${STANBY_CASE_MARK} — 스탠바이미(영상 출력 모니터)와 현수막 브랜딩을 함께 진행한 모습이에요. 비용 등 조건은 담당 매니저가 안내드려요. (누르면 크게 볼 수 있어요)\n`
  + pics([['스탠바이미 예시 1', '/images/cases/standby-01-chat.jpg'], ['스탠바이미 예시 2', '/images/cases/standby-02-chat.jpg']]);
const CASE_MARKS = [WRAP_CASE_MARK, INDOOR_CASE_MARK, BRANDING_CASE_MARK, BRANDING_EX_MARK, STANBY_CASE_MARK];

// 손님이 사례·사진을 보여 달라는 말
const SHOW_CASES = /사례|사진|예시|레퍼런스|포트폴리오|보여\s?(?:주|줄|줘|드)|볼\s?수|모습|어떻게\s?생/;

// 모델이 사례 사진·안내 문구를 직접 쓴 경우 빼냄
function stripCasePhotos(text) {
  return String(text).split('\n').filter((l) => !/\/images\/cases\//.test(l) && !CASE_MARKS.some((m) => l.includes(m)))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const shown = (prevBot, mark) => prevBot.some((t) => String(t || '').includes(mark));

// 사진 유형 구분(실제 모델 시험 #257 P6, GPT 검수): 랩핑 사례 / 브랜딩 위치 / 스탠바이미(영상). "사진"이라는 말만으로는 랩핑 사례를 붙이지 않음.
// 브랜딩 위치 사진은 위치를 묻는 말에 브랜딩 말(로고·현수막·브랜딩·랩핑…)이 함께 있을 때만 — "행사장 위치 사진 있어요?"처럼 장소 위치를 묻는 말에는 아무 사진도 붙이지 않음(#257 P6 재확인)
const BRAND_WORD = /브랜딩|브랜드|로고|현수막|배너|랩핑|래핑|문구|디자인/;
const LOC_ASK = /위치|자리|부분|어디에?\s?(?:붙|들어|부착)/;
// 브랜딩 위치 질문: 로고·현수막·브랜딩 + 어디에·위치 — 사진이라는 말이 없어도 물음이면 봄(#257 시험 B2). 서술("로고 위치는 좌측으로 해 주세요")은 제외
const ASK_LIKE = new RegExp(SHOW_CASES.source + '|\\?|어디|어떻|알려|궁금|있나|있어|있을|가능|되나');
const BRAND_LOC = (t) => (/어디에?\s?(?:붙|들어|부착)/.test(t) || (/위치|자리|부분|어디/.test(t) && BRAND_WORD.test(t))) && ASK_LIKE.test(t);
// 랩핑을 따로 나열("랩핑이랑 브랜딩 위치, …")하면 브랜딩 위치 말과 함께 나와도 랩핑 사례도 붙임(#257 시험 B5)
const WRAP_LISTED = /(?:랩핑|래핑)(?:\s?(?:사례|사진))?\s*(?:이랑|랑|와|과|하고|및|,)|(?:이랑|랑|와|과|하고|및|,)\s*(?:랩핑|래핑)/;
// 스탠바이미 = 우리 영상 출력 모니터 상품. "영상 촬영"·CCTV 모니터 같은 다른 뜻은 제외(#257 GPT 4문장 점검)
const STANBY_ASK = /스탠바이미|stanbyme|영상\s?(?:출력|송출|재생|상영|틀|튼|모니터)|(?:홍보|광고)\s?(?:영상\s?)?모니터|모니터\s?(?:를\s?)?설치/i;
const STANBY_OTHER = /CCTV|씨씨티비|촬영/i;
// 사진을 안 보여 줘도 된다는 말(거절·부정)이면 어떤 사진도 붙이지 않음
const NO_PHOTO = /필요\s?(?:없|하지\s?않)|안\s?(?:보여|봐도|보내)|괜찮아요|괜찮습니다|됐어요|됐습니다|않아도|싫어/;
// 장소 위치를 묻는 말(P6와 같은 원리) — 실내부스 사례 요청에서도 제외
const PLACE_LOC = /위치|자리|어디/;
const WRAP_WORD = /랩핑|래핑/;
const CASE_WORD = /사례|레퍼런스|포트폴리오/;

// 기업 렌탈 상담: 손님이 랩핑 사례를 보여 달라고 하거나(유형 없이 "사례 보여 주세요"도) 랩핑을 처음 말하면(한 대화에 한 번, 다시 보여 달라고 하면 또).
// 브랜딩 위치·스탠바이미 사진을 물으면 해당 사진(여러 유형을 한 번에 물어도 각각, 다시 물으면 또)
function wrapCaseFor({ lastText, prevBot }) {
  const t = String(lastText || '');
  if (NO_PHOTO.test(t)) return '';
  const show = SHOW_CASES.test(t);
  const loc = BRAND_LOC(t), stanby = show && STANBY_ASK.test(t) && !STANBY_OTHER.test(t);
  const wrapAsked = show && (WRAP_WORD.test(t) ? (CASE_WORD.test(t) || !loc || WRAP_LISTED.test(t)) : (CASE_WORD.test(t) && !loc && !stanby && !LOC_ASK.test(t) && !STANBY_OTHER.test(t)));   // 영상 촬영·CCTV처럼 다른 유형 사례는 우리에게 사진이 없으니 랩핑으로 대신하지 않음
  const wrapFirst = WRAP_WORD.test(t) && !loc && !LOC_ASK.test(t) && !shown(prevBot, WRAP_CASE_MARK);
  return [wrapAsked || wrapFirst ? WRAP_CASE_BLOCK : '', loc ? BRANDING_CASE_BLOCK : '', stanby ? STANBY_CASE_BLOCK : ''].filter(Boolean).join('\n\n');
}
// 케이터링 상담에서 렌탈 말 없이 단독으로 브랜딩 위치·스탠바이미·랩핑 사례를 물을 때(#257 GPT HOLD S3·S4) — 렌탈 흐름과 같은 사진. 랩핑 첫 언급만으로는 붙이지 않음(렌탈 상담에서만)
function brandCaseFor({ lastText }) {
  const t = String(lastText || '');
  if (NO_PHOTO.test(t)) return '';
  const loc = BRAND_LOC(t), stanby = SHOW_CASES.test(t) && STANBY_ASK.test(t) && !STANBY_OTHER.test(t);
  // 랩핑 사례·사진을 직접 보여 달라고 하면 케이터링 상담에서도 같은 사진(12-16 통합 시험: "기업 행사 브랜딩 랩핑 사례 사진 있어요?"에 블로그 링크만 나옴 — #135 범위)
  const wrap = SHOW_CASES.test(t) && WRAP_WORD.test(t) && (CASE_WORD.test(t) || /사진|보여|볼\s?수/.test(t)) && (!loc || WRAP_LISTED.test(t) || CASE_WORD.test(t));
  return [wrap ? WRAP_CASE_BLOCK : '', loc ? BRANDING_CASE_BLOCK : '', stanby ? STANBY_CASE_BLOCK : ''].filter(Boolean).join('\n\n');
}
// 붙인 사진을 보내기 어렵다는 말과 블로그로 대신 안내하는 문장을 뺌. 추가 사례·다른 종류의 사진·비용·설치 조건 안내는 남김.
const PHOTO_SUBJECT = /사진|이미지|자료|예시|사례/;
const NO_PHOTO_SAID = /(?:사진|이미지|자료|예시|사례)(?:[은는이가에을를]|도|만)?\s*(?:(?:별도로|따로|아직|현재|지금은?|직접|저희가|보내\s*드릴\s*수\s*있는|보여\s*드릴\s*수\s*있는|자료[가는에]?|보유한)\s+)*(?:없(?:어요|습니다|네요|어서|는\s?상태)|(?:(?:보내|보여)\s*)?(?:드리기\s*어려|드릴\s*수\s*없)|못\s*보여)/;
const BLOG_INSTEAD = /블로그.*(?:확인|참고|보실|볼\s*수|봐\s*주)|^\s*(?:[-*]\s+)?\[[^\]]*블로그[^\]]*\]\(https?:\/\/[^)]+\)\s*$/;
const EXTRA_CASES = /더\s*(?:많|다양)|추가\s*(?:사진|이미지|사례|예시)|다른\s*(?:사진|이미지|사례|예시)/;
const PHOTO_KINDS = {
  '/images/cases/indoor-': /실내|부스|로비/,
  '/images/cases/wrap-': /랩핑|래핑/,
  '/images/cases/branding-': /브랜딩|위치|로고/,
  '/images/cases/standby-': /스탠바이|모니터|영상/,
  '/images/banners/banner-ex-': /현수막|배너|디자인\s*(?:예시|사진|이미지)/,
};
function dropNoMaterial(text, attached) {
  const has = Object.keys(PHOTO_KINDS).filter((k) => String(attached || '').includes(k));
  if (!has.length) return String(text);
  const other = Object.keys(PHOTO_KINDS).filter((k) => !has.includes(k));
  const contradicts = (sen) => !/소개서|비용|금액|요금|가능\s*여부|\d\s?(?:원|만)|옵션|크기|규격|제한/.test(sen)
    && (NO_PHOTO_SAID.test(sen) || (BLOG_INSTEAD.test(sen) && !EXTRA_CASES.test(sen) && (PHOTO_SUBJECT.test(sen) || /푸드트럭하우스\s*블로그|^\s*블로그에서/.test(sen))))
    && (has.some((k) => PHOTO_KINDS[k].test(sen)) || !other.some((k) => PHOTO_KINDS[k].test(sen)));   // 붙인 종류를 말하거나 종류를 말하지 않은 문장만
  return String(text).split('\n').map((line) => line.split(/(?<=[.?!])\s+/).filter((sen) => !contradicts(sen)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// 사진을 서버가 답 아래에 붙일 때, 모델이 쓴 "위에 있는 사진"·"앞서 보내 드린 사진" 같은 문장은 실제 위치와 어긋나서 뺌(실제 모델 시험 #257 P3)
// promises: 기업 렌탈 답에서 서버가 사진을 붙이지 않았는데 모델이 "사진을 함께 보내 드릴게요"·"설치 예시예요"라고 쓴 문장도 뺌(글과 화면이 어긋남, #257 시험 B3)
const PHOTO_PROMISE = /(?:사진|예시|그림)[^.?!\n]{0,12}(?:보내\s?드|보여\s?드|첨부)|(?:설치|진행|위치|브랜딩)\s?(?:참고\s?)?예시예요/;
// 부정어가 든 문장("사진은 보내 드리기 어려워요" 같은 거절·안내)은 약속이 아니라서 남김
const NEGATED = /어렵|어려워|없[어습으]|없$|못|안\s?[돼되]|불가|않|아직/;
function dropPhotoPointers(text, promises) {
  return String(text).split('\n').map((line) => line.split(/(?<=[.?!])\s+/)
    .filter((sen) => !(/사진/.test(sen) && /위에|위쪽|앞서|앞에서|이전에|아까/.test(sen)) && !(promises && PHOTO_PROMISE.test(sen) && !NEGATED.test(sen))).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// 케이터링 상담: 실내부스 비용이 들어간 견적을 처음 보여 줄 때(indoorSaid), 손님이 실내 사례·사진을 보여 달라고 할 때
function indoorCaseFor({ lastText, prevBot, indoorSaid }) {
  const asked = /실내|부스|로비|강당/.test(lastText) && SHOW_CASES.test(lastText) && !PLACE_LOC.test(lastText) && !NO_PHOTO.test(lastText);
  return asked || (indoorSaid && !shown(prevBot, INDOOR_CASE_MARK)) ? INDOOR_CASE_BLOCK : '';
}

module.exports = { APPROVED_PHOTOS, WRAP_CASE_MARK, INDOOR_CASE_MARK, WRAP_CASE_BLOCK, INDOOR_CASE_BLOCK, BRANDING_CASE_MARK, BRANDING_EX_MARK, BRANDING_GUIDE_SRC, STANBY_CASE_MARK, BRANDING_CASE_BLOCK, STANBY_CASE_BLOCK, stripCasePhotos, wrapCaseFor, indoorCaseFor, brandCaseFor, dropNoMaterial, dropPhotoPointers };
