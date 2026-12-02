// src/chat/contact-card.js — 연락처 카드 문구·조건 묻기·건너뛰기 판정·대략 금액
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 연락처 카드(금액 직전에 번호·이메일 받기) — 판단은 대화 기록만으로(서버는 상태를 따로 갖지 않음)
// 카드 문장·건너뛰기 말·제출 말은 화면과 같은 글자(바꾸면 index.html도 같이)
const CARD_LINE = { ko: '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.', en: 'Leave a phone number or email below and I will show the itemized quote right away. You can also just see a rough total without it.' };
const RANGE_LINE = { ko: '항목별 금액과 견적서는 아래 [견적서 받기]로 번호나 이메일을 남겨 주시면 바로 보여 드릴게요.', en: 'For the itemized quote, tap [Get quote] below and leave a phone number or email.' };
// 행사 조건(이슈 #121): 손님 말에서 그 조건을 가리키는 말(COND_KW), 챗봇이 그 조건을 물은 말(COND_ASKED) — 이름은 상태 asked 목록과 같은 글자
const COND_KW = { '행사 날짜': /날짜|일자|며칠|언제|요일/, '행사 장소 정확한 주소': /장소|주소|지역|어디|위치/, '배식 시작 시각(기본 제공 3시간)': /시간|시각|몇\s?시|배식/, '전기(220V) 연결 가능 여부': /전기|220\s?V|콘센트/i };
const COND_ASKED = { '행사 날짜': /날짜|일자|며칠/, '행사 장소 정확한 주소': /주소|장소/, '배식 시작 시각(기본 제공 3시간)': /시작\s?시각|배식\s?시간|몇\s?시|시간/, '전기(220V) 연결 가능 여부': /전기|220V|콘센트/ };
// 미정으로 넘긴 조건을 다시 묻는 부분을 답에서 뺌: 그 조건의 목록 줄, 그 조건을 묻는 문장, "아래 N가지"·"아는 것부터" 같은 머리말
function stripCondAsk(text, conds) {
  const ASKQ = /알려|말씀해|주세요|주시겠|주시면|\?|가능한지|어떻게\s?되/;
  const hit = (s) => conds.some((a) => COND_KW[a].test(s));
  const out = String(text).split('\n').map((l) => (/^\s*([-·•*]|\d+\.)\s/.test(l) && hit(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !(hit(sn) && ASKQ.test(sn)) && !/(아래|다음)\s?\d*\s?가지|아는\s?것부터|모르시면\s?비워/.test(sn)).join(' ').trim() || null))
    .filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out || text;
}
const SKIP_TEXT = /^\s*(번호 없이 대략 금액만 보기|나중에 할게요, 대략 금액만 볼게요|See a rough range without contact|Maybe later, just show me a rough range)\s*$/;
// 카드 버튼 대신 손님이 직접 "번호 남기기 싫어요, 금액만" 같이 쳐도 건너뛴 것으로 봄(같은 카드를 두 번 띄우지 않게)
const SKIP_SAID = /번호.{0,8}(싫|안\s?남|못\s?남|나중에|다음에|이따|있다가|말고|부담)|남기기\s?(싫|어렵|부담)|연락처\s?(없이|는\s?싫|싫|안\s?남|못\s?남)|(그냥|일단|대략)\s?(금액|가격)|(금액|가격)만\s?(알려|보여|볼게|궁금)|no (phone|contact)|without (my )?(phone|contact)|just (the )?(price|range)/i;
const man = (n, up) => (up ? Math.ceil(n / 10000) : Math.floor(n / 10000)) * 10000;   // 만 원 단위로
// 건너뛴 손님에게 보여 줄 대략 금액: 합계를 만 원 단위로 올린 한 금액(범위는 쓰지 않음 — 대표 결정 11-26). 항목별 금액은 연락처를 남긴 뒤에
const roughAmount = (c) => [man(c.subtotal, true)];

module.exports = { CARD_LINE, RANGE_LINE, COND_KW, COND_ASKED, stripCondAsk, SKIP_TEXT, SKIP_SAID, man, roughAmount };
