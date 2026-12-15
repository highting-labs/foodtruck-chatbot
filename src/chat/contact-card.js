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
// 담당자 확인 요청(이슈 #233 — v9 TC-07): 견적·행사 조건이 덜 모였어도 손님이 담당자 확인·상담을 분명히 청하면 연락처 카드(담당자 연락용)를 띄움.
// "담당자에게 확인 부탁드릴게요"·"현장 확인 요청할게요"처럼 청하는 말만 — "담당자가 확인해 주나요?" 같은 절차 질문, "통화는 필요 없어요" 같은 거절은 아님
const MANAGER_CHECK = new RegExp([
  '(?:담당자|매니저|실장|직원|상담원|사장님|사람)(?:님)?\\s?(?:께|에게|한테|이|가|와|랑|분)?[^.?!\\n]{0,20}?(?:확인|검토|상담|연락|연결|통화|전화|얘기|이야기|여쭤|바꿔)\\s?(?:을|를)?\\s?(?:좀\\s?)?(?:부탁|요청|해\\s?(?:봐\\s?)?주|해줘|봐\\s?주|받고\\s?싶|받을게|할게|하고\\s?싶|드릴게|원해|주세요|바랍니다)',
  '(?:담당자|매니저|실장|상담원)(?:님|분)?\\s?(?:께|에게|한테)\\s?(?:직접\\s?)?(?:받을게|받고\\s?싶|여쭤)',
  '(?:현장|직접)\\s?(?:확인|답사|상담)\\s?(?:을|를)?\\s?(?:좀\\s?)?(?:부탁|요청|해\\s?주|와\\s?주|받고\\s?싶|원해)',
  '\\b(?:manager|staff|real person|human)\\b[^.?!\\n]{0,30}\\b(?:check|call|contact|connect|review)|\\b(?:talk|speak)\\s(?:to|with)\\s(?:a|your|the)\\s(?:manager|person|human|staff)',
].join('|'), 'i');
// 상담 거절(#237 Codex 리뷰·GPT 재현): 부정은 요청 말에 붙은 같은 절에서만 봄 — 쉼표·접속어 뒤의 다른 행사 조건 부정
// ("담당자 확인 부탁드려요, 아직 날짜는 확정하지 않았어요", "I don't know the date yet, please have a manager check")은 거절이 아님
const MANAGER_NOT = /필요\s?없|필요하지(?:는|도)?\s?않|싶지(?:는|도)?\s?않|원하지(?:는|도)?\s?않|하지(?:는|도)?\s?않|안\s?(?:해도|할|하겠|하려|해요|받|하고\s?싶)|않을게|않겠|하지\s?마|싫어|취소|말고|괜찮아요|됐어요|\b(?:don'?t|not|no need|no thanks)\b/i;
const MANAGER_ASKQ = /주나요|하나요|되나요|해\s?주시나요|오나요|누가|언제쯤?\s?(?:연락|확인)/;   // 절차 질문("담당자가 확인해 주나요?")
// 쉼표 없이 연결어미로 이어진 다른 절("상담 받고 싶은데 예산은 …", "받고 싶고 날짜는 …")도 끊음 — "-고 싶지는 않아요"는 끊지 않음
const CLAUSE_END = /[,，;]|\s(?:아직|근데|그런데|다만|하지만|그리고|그래도|but|and|though|since|because)\s|(?<=은데|는데|인데|지만)\s|(?<=[가-힣]고)\s(?=(?!싶)[가-힣]+[은는이가]\s)|\s(?=(?:아니요|아니오|아뇨|아니)\s)/i;
const EN_ASK = /^\s*(?:does|do|will|is|are|who|when)\b/i;   // 영어 절차 질문("Does a manager check this?")
// 영어 거절은 요청 말 바로 앞에 옴("I don't want to talk to a manager", "I do not need a manager to call")
const EN_NOT = /\b(?:don'?t|do not|won'?t|will not|never|no need to|rather not|prefer not)\s+(?:(?:really|want|need|wish|like|to|have|let|a|the|your|any)\s+){0,4}$/i;
// 행사 조건·연락 수단을 말하는 절의 부정("날짜는 확정하지 않았어요", "통화는 필요 없어요")은 상담 거절이 아님
const COND_NOUN = /날짜|일정|일자|장소|주소|위치|지역|예산|메뉴|인원|인분|수량|시간|시각|전기|가스|주차|높이|트럭|차량|통화|전화|문자|\b(?:date|venue|place|location|budget|menu|time|headcount|guests?)\b/i;
// 판정은 절 단위로 차례대로 보고 마지막 의사를 따름(#242 GPT 검수):
// - 요청 말이 든 절: 그 절 안에서 요청 말 뒤가 부정이거나 절차 질문("담당자가 확인해 주나요?")이면 거절·질문, 아니면 요청
// - 요청 말이 없는 절: 앞에 요청이 있었고, 부정이면서 행사 조건·연락 수단 말이 없으면 상담 자체의 거절·정정("…, 안 할게요", "아니요 상담은 하지 않겠어요")
// - 그 밖의 절("언제쯤 연락이 오나요?", "괜찮아요,")은 판정을 바꾸지 않음
const managerCheckAsked = (text) => {
  let asked = false;
  for (const s of String(text || '').split(/(?<=[.?!\n])/)) {
    for (const c of s.split(CLAUSE_END)) {
      if (!c || !c.trim()) continue;
      const m = MANAGER_CHECK.exec(c);
      if (m) asked = !MANAGER_NOT.test(c.slice(m.index)) && !MANAGER_ASKQ.test(c.slice(m.index)) && !EN_NOT.test(c.slice(0, m.index)) && !EN_ASK.test(c);
      else if (asked && MANAGER_NOT.test(c) && !COND_NOUN.test(c)) asked = false;
    }
  }
  return asked;
};
// 담당자 연락용 카드와 함께 붙이는 안내(견적 금액 약속 없이 — 견적이 덜 됐을 수 있음)
// 대표번호는 기본으로 붙이지 않음(#246 후속 — AI 상담·연락처 접수 우선). 손님이 회사 번호·통화를 직접 원하거나 급한 연락일 때만 phone을 넘김(PHONE_ASKED)
// site: 손님이 현장 조건을 말했을 때만 "현장 조건을" — 없으면 일반 문구(테스터 #237 참고 ②). 화면 복원(index.html)은 두 문구에 같은 "확인해 연락드릴 수 있게 아래에 연락처"로 찾음
// 회사 번호를 실제로 청하는 말만(GPT 검수 #247): "제 전화번호는 …", "전화번호 남길게요", "통화 가능한 시간은 오후예요"처럼 번호를 말하거나 주는 말은 아님
const PHONE_REQ_KO = /(?:(?:전화|대표|회사|사무실|연락)\s?)?번호[^.?!\n]{0,12}?(?:알려|뭐|어떻게|무엇|궁금|있(?:나요|어요\?|을까요|으세요))|고객\s?센터|(?:전화|통화)\s?(?:로\s?)?(?:(?:상담|문의)(?:은|도|로)?\s?)?(?:하고\s?싶|할\s?수\s?있|하려면|드려도|드릴게|하면\s?되|해도\s?되|가능(?:할까|한가|하나|해요\?)|되나요)/;
// 한 마디로 번호만 청하는 말("대표번호요", "대표번호?", "회사 번호", "연락처요") — 말 한 토막이 이것뿐일 때만("대표번호로 연락드릴게요"·"대표 메뉴" 같은 말은 아님)
const PHONE_REQ_SHORT = /^\s*(?:(?:전화|대표|회사|사무실)\s?)?(?:번호|전화번호|연락처)\s?(?:요|를요|이요|가요|는요|좀요?)?\s*[?!.~]*\s*$/;
const PHONE_REQ_EN = /\b(?:what(?:'s| is)|give|share|send|tell)\b[^.?!\n]{0,25}\b(?:phone|contact|main)\s?number\b|\b(?:can|could|may)\s+i\s+(?:call|phone)\b|\b(?:want|like|prefer)\s+to\s+(?:call|talk\s+(?:on|over)\s+the\s+phone)\b|\byour\s+(?:phone|main|contact)\s+number\b/i;
const URGENT_EN = /\burgent\b[^.?!\n]{0,40}\b(?:call|phone)\b/i;   // 쉼표를 넘어 한 문장 안에서
const PHONE_NO = /필요\s?없|필요하지\s?않|안\s?(?:알려|주셔도|해도)|않아도|싫|말고|괜찮아요|알려\s?드[리릴립]|\b(?:don'?t|do not|no need|not necessary|no thanks)\b/i;
const PHONE_ASKED = (t) => String(t || '').split(/(?<=[.?!\n,])/).some((c) => (PHONE_REQ_KO.test(c) || PHONE_REQ_SHORT.test(c) || PHONE_REQ_EN.test(c)) && !PHONE_NO.test(c)) || URGENT_EN.test(String(t || '')) || require('./lead-marks.js').URGENT_CONTACT.test(t);
// 서버가 대표번호를 안내해도 되는 말: 번호·통화 요청, 급한 연락, 번호를 남기기 싫다·지워 달라(knowledge.js 기존 승인 정책)
const PHONE_ALLOWED = (t) => PHONE_ASKED(t) || /번호.{0,8}(?:싫|안\s?남|못\s?남|말고|부담)|남기기\s?(?:싫|어렵|부담)|삭제|지워/.test(String(t || ''));
const managerLine = (english, phone = '', site = true) => (english
  ? `Leave a phone number or email below and our manager will check ${site ? 'the site conditions' : 'the details'} and contact you.${phone ? ' ' + require('../config/company-contact.js').phoneLine(true, phone) : ''}`
  : `담당자가 ${site ? '현장 조건을' : '내용을'} 확인해 연락드릴 수 있게 아래에 연락처(휴대폰·회사번호 또는 이메일)를 남겨 주세요.${phone ? ' ' + require('../config/company-contact.js').phoneLine(false, phone) : ''}`);
const man = (n, up) => (up ? Math.ceil(n / 10000) : Math.floor(n / 10000)) * 10000;   // 만 원 단위로
// 건너뛴 손님에게 보여 줄 대략 금액: 합계를 만 원 단위로 올린 한 금액(범위는 쓰지 않음 — 대표 결정 11-26). 항목별 금액은 연락처를 남긴 뒤에
const roughAmount = (c) => [man(c.subtotal, true)];

module.exports = { CARD_LINE, RANGE_LINE, COND_KW, COND_ASKED, stripCondAsk, SKIP_TEXT, SKIP_SAID, man, roughAmount, managerCheckAsked, managerLine, PHONE_ASKED, PHONE_ALLOWED };
