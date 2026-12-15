// src/chat/reply-guards.js — 최종 답 조립·보정(도구 전 글 합치기, 지어낸 금액·연락처 재요청·중복 문장 빼기, 배식 시간·세트 메뉴판·희망 구성 줄 보장 등)
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { amounts } = require('../notification/quote-spec.js');
const { RULES: QUOTE_RULES } = require('../quote/quote-calc.js');
const { getMenuData, seasonNote } = require('../menu/menu-source.js');
const { milkQuestion, milkWish } = require('./request-parsers.js');
const { foodPhotosFor } = require('../menu/food-photos.js');
const { COMPANY_PHONE_RE } = require('../config/company-contact.js');
// 접수 직전 마지막 멘트·번호 다시 받기 문장(12-15 실무 요청, 문장은 실무 요청 그대로 — 성함 없이 번호만 받아도 접수는 함)
const CONTACT_CLOSING = '상호명(성함) 및 연락처를 남겨 주시면 견적 담당자를 통해 견적서를 보내 드리겠습니다.';
const PHONE_RECHECK = '남겨 주신 연락처를 다시 한 번 확인해 주시겠어요? 휴대폰은 010으로 시작하는 11자리, 회사번호는 지역번호부터 적어 주세요.';

// 여러 지역·여러 곳 행사(12-02 챗봇 강화 확정 정책: 직영 차량 13대, 지역별 현장 일정·소통은 담당자가 조율, 특정 날짜 배정은 약속 안 함)
const DIRECT_TRUCKS = 13;
const MULTI_SITE_MARK = `직영 차량 ${DIRECT_TRUCKS}대로 운영해서`;
const MULTI_SITE_LINE = `${MULTI_SITE_MARK} 여러 지역 일정이 같은 날 겹쳐도 대응할 수 있는 구조예요. 지역별 현장 일정과 소통은 담당자가 직접 조율해 드리고, 날짜별 차량 배정은 담당자가 확인해서 안내드려요.`;
const MULTI_SITE = /여러\s?(?:지역|곳|장소|지점|군데|현장|매장|캠퍼스)|(?:[2-9]|[1-9]\d+)\s?(?:곳|군데|개\s?(?:지역|지점|장소|현장|매장)|지점|개소)|지역별|지점별|장소별|동시에\s?(?:여러|다른|\d)|같은\s?날.{0,12}(?:여러|다른\s?(?:지역|곳|장소))|전국\s?(?:각지|곳곳|\d)/;
const CANT_SAY = /(?:가능\s?여부|진행\s?여부|가능한지).{0,12}(?:말씀|안내|확답|답변)\S*\s?(?:드리기|드릴\s?수)\s?(?:어려|없)/;
const shownBeforeText = (messages, s) => messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes(s));

// 모델의 마지막 답(data)과 도구 전에 쓴 글(preTexts)을 합쳐 손님에게 보낼 답 글(reply)을 만들고, 서버 보정을 차례로 건다.
// 걸린 보정은 meta에 표시(상담 기록에서 찾을 수 있게). 바깥으로 보내는 것은 없음(메뉴판 읽기만).
// 출장뷔페 메뉴판 이름("뷔페 하·우")은 내부 이름 — 손님 답에는 "메인 1개·2개 구성"으로(테스터 #240 ②: "메인 1개 구성(뷔페 하)"가 2/4 노출)
const BUFFET_LABEL = { 하: '메인 1개 구성', 우: '메인 2개 구성' };
function buffetDisplayNames(text) {
  return String(text || '')
    .replace(/\s?\(\s?뷔페\s?[하우]\s?\)/g, '')                        // "메인 1개 구성(뷔페 하)"
    .replace(/,\s?뷔페\s?[하우](?=\s?\))/g, '')                         // "(메인 1개 구성, 뷔페 하)"
    .replace(/\(\s?뷔페\s?[하우]\s?,\s?/g, '(')                         // "(뷔페 하, 메인 1개 구성)"
    .replace(/(?:출장)?뷔페\s?([하우])(?![가-힣])(?:\s?구성)?(?:\s?\(\s?메인\s?[12]\s?개\s?구성\s?\))?/g, (_, k) => `출장뷔페(${BUFFET_LABEL[k]})`);
  // ↑ 홀로 쓴 "뷔페 하" — 뒤에 붙은 "(메인 1개 구성)"까지 한 번에 바꿈(테스터 #240 재검: 같은 말이 두 번 붙음)
}

// 조합 없이 "분식 2종·3종"만 말한 손님: 모델이 조합을 묻지 않았으면 정해진 조합 질문 한 줄(테스터 #240 ①: 낱개 메뉴 2가지를 묻고 도구를 안 부름)
const BUNSIK_COMBOS = { 2: '떡튀(떡볶이+튀김)·떡순(떡볶이+순대)', 3: '떡튀순·떡튀어·떡순어' };
// 간식 주문 방식 질문(이슈 #265): 간식·분식 이야기 + "현장에서 골라 먹나요"·"메뉴별로 몇 인분씩"·"나눠서/섞어서 N인분" 같은 방식·배분 질문
const SNACK_WORD = /간식|분식|떡볶이|츄러스|핫바|소떡|어묵|튀김|순대|호떡|붕어빵|snack/i;
const SNACK_HOW = /(?:현장|그\s?자리|당일)에서.{0,12}(?:골라|고르|선택|가져|드시|먹)|자유롭게|골라\s?(?:먹|드시|가)|(?:메뉴|간식|분식)\s?(?:별로|마다)|(?:몇\s?인분|인분)\s?씩|(?:간식|분식).{0,10}(?:어떻게|방식)\s?(?:준비|제공|나가|운영|진행|주문)?|pick\s+(?:freely|on\s+site)|per\s+menu/i;
// 나눠·섞어는 전체 인분 숫자가 같이 있을 때만 — "떡볶이랑 츄러스 섞어서 주문 돼요?" 같은 혼합 가능 문의는 #85대로(GPT 검수 #285)
const SNACK_SPLIT = /나눠|나누|섞어|배분|split|divide/i;
const SERVINGS_NUM = /\d+\s?(?:인분|명|servings|portions)/i;
// 앞 답에서 간식 주문 방식을 설명했으면 이어지는 간식·배분 질문도 같은 문맥(여러 턴, GPT 검수 #285)
const SNACK_EXPLAINED = /골라\s?드시는\s?방식이\s?아니|메뉴별\s?인분\s?수|not\s+(?:a\s+)?(?:free|pick)/i;
function snackOrderQuestion(text, prevBot = '') {
  const t = String(text || '');
  if (SNACK_WORD.test(t) && (SNACK_HOW.test(t) || (SNACK_SPLIT.test(t) && SERVINGS_NUM.test(t)))) return true;
  return SNACK_EXPLAINED.test(String(prevBot || '')) && (SNACK_WORD.test(t) || SNACK_SPLIT.test(t) || /인분|구성/.test(t));
}

function bunsikComboAsk(reply, lastUserText, english) {
  const m = String(lastUserText || '').match(/분식\s?([23])\s?(?:종|가지)/);
  // 손님이 조합을 풀어 말했거나("떡볶이랑 튀김") 이미 접수한 답이면 묻지 않음(리뷰 #240 3번)
  if (english || !m || /떡[튀순어]|떡볶이|튀김|순대|어묵/.test(lastUserText) || /떡[튀순어]{1,3}/.test(reply) || /상담 접수 완료/.test(reply)) return reply;
  return `${reply}\n\n분식 ${m[1]}종은 ${BUNSIK_COMBOS[m[1]]} 중에서 골라 주세요.`;
}

async function polishReply({ calcs, convo, data, english, gate, inState, menuText, knowledge, messages, meta, own, powerUnknownSaid, preTexts }) {
  // 도구 없이 바로 답한 경우 → 최종 답변 반환
  // 도구 전에 쓴 글 중 마지막 답에 이미 같은 말이 있는 문장은 뺌(같은 합계·"접수됐어요"가 두 번 보이던 문제)
  const finalText = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const key = (s) => s.replace(/[\s*#😊🙂🎉😅📞👍✅!.,~?]/g, '');
  const finalKey = key(finalText);
  // 같은 내용을 다른 말로 두 번 쓴 문단 거르기: 두 글자 묶음 겹침 비율(같은 뜻 중복 0.7~0.8 / 다른 내용 0~0.1, 시험 대화로 잼)
  const grams = (s) => { const k = key(s), g = new Set(); for (let j = 0; j < k.length - 1; j++) g.add(k.slice(j, j + 2)); return g; };
  const finalGrams = finalText.split('\n').filter((l) => key(l).length >= 10).map(grams);
  const nearDup = (l) => { const A = grams(l); if (A.size < 9) return false; return finalGrams.some((B) => { let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.min(A.size, B.size) >= 0.6; }); };
  const ANNOUNCE = /접수|견적.{0,4}(나왔|뽑아|내\s*드릴)|계산해|확인해 드릴게요|정리해 드릴게요|감사해요!?$|감사합니다!?$/;
  const keptPre = preTexts.map((p) => p.split('\n').filter((l) => {
    const k = key(l); if (!k) return true;
    // "접수할게요" 같은 알림 줄은 빼되, "네, 카드 결제 가능해요! 접수할게요"처럼 질문 답이 섞인 줄은 남김
    if (ANNOUNCE.test(l.trim()) && l.trim().length < 60 && !/가능|돼요|됩니다|어려|안\s*돼|있어요|없어요/.test(l)) return false;
    if (k.length >= 6 && finalKey.includes(k)) return false;
    return !nearDup(l);   // 도구 전 글과 최종 글이 같은 내용이면 최종 글만
  }).join('\n').trim()).filter(Boolean);
  let reply = [...keptPre, finalText]
    .join('\n\n')
    .replace(/<br\s*\/?>/gi, '\n')                   // 답에 <br>이 글자 그대로 보이던 것
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, '')   // 채팅창에 그대로 보이는 구분선 줄 제거
    .replace(/^\s*>\s?/gm, '')                       // 인용 기호(>)도 그대로 보여서 제거
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // 계산기 없이 지어낸 금액 막기(절대 규칙): 10만 원 이상 금액이 이번 계산 결과·앞선 답·손님 말·메뉴판·매뉴얼 어디에도 없으면 그 문장을 뺌
  // (11-23 실무자 시험: "츄러스+회오리감자 100인분이면 약 40만 원 안팎" — 계산기 없이 어림한 틀린 금액)
  {
    const known = new Set();
    const addNums = (s) => amounts(s).forEach((n) => [1, 0.1].forEach((k) => known.add(Math.round(n * k))));
    // 연락처 카드 전(ask)에는 이번 계산 금액을 아무것도 인정하지 않고, 건너뛴 손님(range)에는 대략 금액 한 숫자만 — 항목 금액이 새지 않게
    calcs.forEach((c) => (c._min ? [c.minimum, c.short] : c._gate === 'ask' ? [] : c._gate === 'range' ? c._rough : [c.subtotal, c.foodValue, c.minimum, c.short,
      ...Object.values(c.costs || {}), ...(c.items || []).map((i) => i.amount)]).forEach((n) => {
      if (Number(n) > 0) [1, 0.1].forEach((k) => known.add(Math.round(Number(n) * k)));   // 부가세 액수(10%)까지만 — 부가세 포함 금액은 손님에게 말하지 않음(대표 결정 11-25)
    }));
    messages.forEach((m) => addNums(typeof m.content === 'string' ? m.content : ''));
    // 같은 상담 턴에 모델에게 전달한 지식과 메뉴판을 금액 검증에도 사용한다(#155).
    // 수량을 곱한 금액("츄러스 50인분이면 15만 원")은 이번 계산·앞선 대화·최소 주문 기준 금액에 있을 때만 인정 —
    // 메뉴판·지식의 다른 금액(출장비 150,000원 등)과 숫자가 우연히 같아 통과하던 일(실제 모델 시험 #285 S5a, GPT 검수)
    const convoKnown = new Set(known);
    [QUOTE_RULES.MIN_FOOD, QUOTE_RULES.SIDE_FREE].forEach((n) => convoKnown.add(n));
    addNums(menuText); addNums(knowledge);
    const QTY_SAID = /\d[\d,]*\s?(?:인분|잔|개|명분|servings|cups|portions)/i;
    const badAmount = (sen) => amounts(sen).some((n) => n >= 100000 && !(QTY_SAID.test(sen) ? convoKnown : known).has(Math.round(n)));
    let dropped = false;
    const cleaned = reply.split('\n').map((line) => {
      if (!line.split(/(?<=[.?!。])\s+/).some(badAmount)) return line;
      const keep = line.split(/(?<=[.?!。])\s+/).filter((sen) => !badAmount(sen));
      dropped = true;
      return keep.length ? keep.join(' ') : null;
    }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (dropped && calcs.some((c) => c._gate)) {
      reply = cleaned;   // 카드 문장·대략 금액 안내가 뒤에 붙으므로 "계산해 드릴게요" 문장은 붙이지 않음
      meta.amountGuard = true;
    } else if (dropped) {
      // 부가세 포함 금액을 물은 답에서 빠진 것이면 부가세 안내 문장으로(계산해 드린다는 말은 맞지 않음)
      const vatAsk = /부가세|vat|tax/i.test(String((messages[messages.length - 1] || {}).content || ''));
      reply = (cleaned ? cleaned + '\n\n' : '') + (vatAsk ? (english ? 'All amounts exclude VAT. The 10% VAT is listed separately on the written quote.' : '안내 금액은 모두 부가세 별도예요. 부가세 10%는 견적서에 따로 적어 드려요.') : english ? 'Once the menu and quantity are set, I will calculate the exact amount right away.' : '메뉴와 인분을 정해 주시면 정확한 금액은 계산기로 바로 계산해 드릴게요.');
      meta.amountGuard = true;   // 상담 기록에서 이 장치가 걸린 답을 찾을 수 있게
    }
  }
  // 조율·확인이 필요한 답은 접수로 이어지게(전화로 넘기지 않음): 아직 번호를 안 받았고 이번 대화에서 연락처를 물은 적도 없으면 한 줄 붙임
  // (규칙 글만으로는 "인원·지역 알려 주세요"로 끝나는 경우가 있어 서버에서 보장)
  const userTexts = convo.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content).join(' ');
  const hasPhone = own.phones.length > 0 || own.emails.length > 0 || meta.lead;   // 이메일·회사 유선도 연락처로 봄
  const askedBefore = messages.some((m) => m.role === 'assistant' && (/연락처/.test(String(m.content || '')) || COMPANY_PHONE_RE.test(String(m.content || ''))));
  // "담당자 확인" 말이 목록 줄(- · •)에만 있으면 원칙 설명 같은 글이라 붙이지 않음(내부 지침 질문 답 끝에 연락처 요청이 붙던 일)
  const consultLine = reply.split('\n').some((l) => /담당자.{0,20}(확인|조율)/.test(l) && !/^\s*([-·•*]|\d+\.)\s/.test(l));
  // 견적이 한 번이라도 나온 대화에서만 붙임 — "노란색 차 있어요?" 같은 가벼운 문의에 곧바로 연락처를 묻던 일(11-23 실무자 시험)
  const quoteShown = /합계/.test(reply) || messages.some((m) => m.role === 'assistant' && /합계/.test(String(m.content || '')));
  if (!hasPhone && !gate && !askedBefore && consultLine && quoteShown && !/연락처/.test(reply) && !COMPANY_PHONE_RE.test(reply)) {
    reply += '\n\n담당자가 확인해서 연락드릴 수 있게, 성함(회사명)과 연락처를 남겨 주시겠어요?';
  }
  // 연락처 요청은 한 대화에 한 번만: 앞 답에서 이미 물었고 아직 번호가 없으면 이번 답의 연락처 요청 줄을 뺌
  // (매뉴얼에 "한 번만"이 있어도 다시 계산할 때마다 또 묻던 일 — 손님이 진행 의사를 밝힌 답은 예외)
  // 모델이 "연락처만 남겨 주시겠어요?", 목록 줄 "- 연락처(휴대폰 번호)"처럼 모양을 바꿔 다시 묻던 일 → 연락처를 말하는 문장이면 모양과 상관없이 봄
  // "남겨 주시면 접수해 드릴게요"처럼 '연락처' 없이 번호를 다시 조르던 말도 포함(실제 상담 시험 55·70)
  const CONTACT = /연락처|휴대폰\s?번호|핸드폰\s?번호|전화\s?번호|번호를?\s?남겨|남겨\s?주신\s?번호|남겨\s?주(시면|세요|시겠).{0,12}(접수|연락)|contact (info|information|details|number)|phone number/i;   // 영어 손님 답도(연락처 카드 시험 CC-09)
  const askedContact = messages.some((m) => m.role === 'assistant' && CONTACT.test(String(m.content || '')));
  // 손님 마지막 말(글자). 바깥 lastUser(메시지 객체)와 이름이 같아 상담 기록에 손님 말이 빠지던 일(11-19~11-23) → 이름 분리
  const lastUserText = String((convo.filter((m) => m.role === 'user' && typeof m.content === 'string').pop() || {}).content || '');
  // 앞 답이 진행 질문(NEXT_STEP)으로 끝났고 손님이 "네/그걸로" 등으로 받았으면 진행 의사로 봄
  const NEXT_STEP = '이 구성으로 진행하실까요? 메뉴나 인원을 바꾸시려면 말씀해 주세요.';
  const prevBot = String((messages.filter((m) => m.role === 'assistant').pop() || {}).content || '');
  // "진행하게 되면 연락드리겠습니다"·"문의드리려고 연락드렸습니다" 같은 말은 진행 의사가 아님 → 분명한 말만
  const wantsGo = /(진행|예약|계약)\s?(할게|할께|하겠|해\s?주|해\s?줘|부탁|하고\s?싶|원해|할래|합시다)|예약할|확정\s?(할게|할께|하겠|해\s?주|이죠|인가요|으로\s?할)|접수\s?(해|부탁)|그걸로\s?할|이걸로\s?할/.test(lastUserText)
    || (prevBot.includes(NEXT_STEP) && /^\s*(네|넵|예|응|ㅇㅇ|ㅇㅋ|오케이|좋|그걸로|이걸로|그렇게|그래)/.test(lastUserText));
  // 챗봇이 "진행을 위해 아래 두 가지만 알려 주세요"처럼 진행 절차로 묻는 답이면 손님이 진행 의사를 보인 것 → 지우지 않음
  // (운영 시험 11-23: 연락처 줄만 지워져 "두 가지" 뒤에 성함 한 줄만 남음)
  const proceedAsk = /(진행|접수|예약|확정)(을|를)?\s?위해|진행하시려면|접수하시려면|진행해\s?드릴\s?수\s?있게/.test(reply);
  // 견적이 아직 없는 가벼운 문의("노란색 차 있어요?")에 모델이 바로 연락처를 묻는 것도 뺌 — 손님이 전화·연락을 원한 경우는 빼지 않음(11-23 실무자 시험)
  const casualAsk = !quoteShown && !/전화|통화|연락\s?(주|달|부탁|해)/.test(lastUserText);
  // 연락처 카드 대화(gate)에서는 모델이 쓴 연락처 요청 문장을 늘 뺌 — 카드가 받고, 건너뛴 손님에게는 다시 조르지 않음
  if (!hasPhone && (askedContact || casualAsk || gate) && !wantsGo && !proceedAsk) {
    // 연락처를 말하는 목록 줄은 통째로, 일반 줄은 그 문장만 빼고 나머지 문장은 남김
    reply = reply.split('\n').map((l) => {
      if (!CONTACT.test(l)) return l;
      if (/^\s*([-·•*]|\d+\.)\s/.test(l)) return null;
      const rest = l.split(/(?<=[.?!])\s+/).filter((s) => !CONTACT.test(s)).join(' ').trim();
      return rest || null;
    }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // 연락처를 다시 묻지 않는 대신, 견적만 보여 주고 끝나 손님이 다음에 뭘 할지 모르는 일이 없게 진행 질문으로 마무리
    // 모델이 같은 진행 질문을 이미 썼으면(마침표로 끝나 '?' 판정에 안 걸림) 다시 붙이지 않음
    if (/합계/.test(reply) && !/[?？]\s*$/.test(reply) && !/진행하실(까요|지|래요)|진행할까요|진행하시겠어요/.test(reply) && !/(알려|말씀해)\s?주세요[.!]?\s*$/.test(reply)) reply += '\n\n' + NEXT_STEP;   // "어느 쪽으로 할지 알려 주세요."로 끝난 답에도 또 붙던 일(11-23)   // "진행하실지 알려 주세요"로 이미 물었는데 또 붙던 일(HKM-FS-09)
  }
  // 견적을 보여 준 답에 배식 시간 범위(시작~끝)가 없으면 합계 줄 아래에 한 줄 붙임 — 시작 시각만 안내하고 끝 시각이 빠지던 일(이슈 #86)
  {
    const sc = calcs.filter((c) => c && c.status === 'ok' && c.serveTime && !c._gate).pop();
    if (sc && /\*\*(합계|Total)/i.test(reply)) {
      const end = sc.serveTime.split('~')[1], eh = Number(end.slice(0, 2)), em = end.slice(3);
      const endShown = reply.includes(end) || (em === '00' && new RegExp('(^|\\D)' + eh + '\\s?시|[~\\-–]\\s?' + eh + '(\\D|$)').test(reply));
      if (!endShown) {
        const line = english ? `Serving time: ${sc.serveTime} (${sc.serveHoursDefault ? 'standard 3 hours' : sc.serveHours + ' hours'})` : `배식 ${sc.serveTime} (${sc.serveHoursDefault ? '기본 제공 3시간' : sc.serveHours + '시간'})`;
        const ls = reply.split('\n'); let at = -1; ls.forEach((l, k) => { if (/\*\*(합계|Total)/i.test(l)) at = k; });
        ls.splice(at + 1, 0, line); reply = ls.join('\n'); meta.serveTimeGuard = true;
      }
    }
  }
  // 메뉴별 최소 수량("각 50인분부터 주문 가능")을 먼저 꺼낸 문장은 뺌 — 여러 메뉴를 조금씩 시켜도 되는 것으로 오해(이슈 #85).
  // 손님이 최소를 물었거나, 이번 계산이 메뉴별 최소 미달(below_min_servings)이면 그대로 둠(내부 검증·실제 주문 기준은 그대로)
  // 계산 전이라도 손님이 50보다 적은 수량을 말했고(예: "츄러스 30인분") 답이 최소 인분으로 계산할지 묻는 경우도 그대로 — 이유 문장만 빠져 "50인분으로 계산해 볼까요?"만 남던 일(사용자 검수 12-02)
  const fewSaid = [...String(lastUserText || '').matchAll(/(?<![\d,])(\d{1,2})\s?(?:인분|잔|개|명|인)(?![가-힣]*\s?(?:이상|넘))/g)].some((m) => Number(m[1]) < 50);
  const minProposal = /(?:50|100|200)\s?(?:인분|잔|개)\s?(?:으로|로)\s?(?:계산|늘|맞|진행|바꿔|주문)/.test(reply);
  // 간식 주문 방식(현장에서 골라 먹는지, 메뉴별로 몇 인분씩 나누는지)을 물으면 메뉴별 최소 50인분까지 설명하는 게 정책(12-14 확정, 이슈 #265)
  // — "커피랑 분식 같이 되나요?" 같은 일반 혼합 문의·메뉴 소개는 해당 없음(#85 유지)
  const snackPrevBot = ([...(messages || [])].reverse().find((m) => m.role === 'assistant' && typeof m.content === 'string') || {}).content || '';
  const snackOrderAsk = snackOrderQuestion(lastUserText, snackPrevBot);
  if (snackOrderAsk) meta.snackOrderAsk = true;
  if (!snackOrderAsk && !/최소|몇\s?(인분|잔|개)\s?(부터|이상)|minimum/i.test(lastUserText) && !calcs.some((c) => c && c.status === 'below_min_servings') && !(fewSaid && minProposal)) {
    const PER_MENU_MIN_ONLY = /(?:50|100|200)\s?(?:인분|잔|개|명)\s?(?:부터|이상(?:부터|이어야|\s?주문)|\s?단위)|(?:from|minimum(?: of)?|at least)\s?(?:50|100|200)\s?(?:servings|cups|portions)/i;
    // 간식 주문 방식의 배분 예시("150인분이면 떡볶이 50인분, 츄러스 50인분…")도 메뉴별 50인분 단위를 먼저 보여 주는 셈 — 주문 방식 질문이 아니고
    // 손님이 수량을 말하지 않았으면 뺌(실제 모델 시험 #285 S3b, GPT 검수). 손님이 말한 수량을 되짚는 문장·계산 결과는 그대로
    const ALLOC_EX = /\d+\s?인분이면.{0,40}(?:50|100)\s?인분|(?:50|100)\s?인분\s?[,·+와과]\s?[^.?!\n]{0,20}(?:50|100)\s?인분/;
    const qtyByUser = /\d+\s?(?:인분|잔|개|명)/.test(String(lastUserText || '')) || calcs.length > 0;
    const PER_MENU_MIN = { test: (s) => PER_MENU_MIN_ONLY.test(s) || (!qtyByUser && ALLOC_EX.test(s)) };
    const cut = reply.split('\n').map((l) => {
      if (!PER_MENU_MIN.test(l) || /\*\*(합계|Total)|×/.test(l)) return l;
      // 괄호 속 예시("(예: 떡볶이 50인분, 츄러스 50인분)")만 걸리면 괄호만 뺌 — 번호 목록 질문 줄이 "4."만 남던 일(재시험 #285 S3b)
      const noEx = l.replace(/\s*\((?:예|예를\s?들어|e\.g\.)[^)]*\)/gi, (m) => (PER_MENU_MIN.test(m) ? '' : m));
      if (!PER_MENU_MIN.test(noEx)) return noEx;
      return noEx.split(/(?<=[.?!])\s+/).filter((sn) => !PER_MENU_MIN.test(sn)).join(' ').trim() || null;
    }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (cut && cut !== reply) { reply = cut; meta.perMenuMinGuard = true; }
  }
  // 대략 금액 답(카드 건너뜀) 보정(12-03 테스터 재현):
  // ① 서버가 정한 "대략 95만 원(확정 전)"을 "95만 원 안팎"처럼 범위로 바꿔 쓰면 정해진 표기로 되돌리고, 뒤에 덧붙인 "(확정 전 예상…)"는 뺌
  // ② 바로 앞 답에서 이미 안내한 배식 시간을 다시 적은 문장은 뺌(조건 확인 답 → 대략 금액 답에서 "배식 시간은 14:00~17:00로 잡았어요" 반복)
  {
    const rc = calcs.find((c) => c && c._gate === 'range' && c._rough);
    if (rc && !english) {
      const n = rc._rough[0] / 10000;
      // 앞에 다른 숫자가 붙은 금액("15만 원 정도"·"110만 원")은 건드리지 않음(리뷰 #231)
      const fx = reply.replace(new RegExp(`(?:대략\\s?)?(?<![\\d.,])${String(n).replace('.', '\\.')}만\\s?원\\s?(?:안팎|정도|내외|가량|전후)`, 'g'), `대략 ${n}만 원(확정 전)`)
        .replace(/(대략 \d+만 원\(확정 전\)\**(?:이에요|입니다|예요)?)\s?\(확정\s?전[^)\n]*\)/g, '$1')
        .replace(/(대략 \d+만 원\(확정 전\)\**)예요/g, '$1이에요');   // "정도예요"를 바꾼 자리의 조사
      if (fx !== reply) { reply = fx; meta.approxWording = true; }
      const prevBot = [...messages].reverse().find((m) => m.role === 'assistant' && typeof m.content === 'string');
      const times = prevBot ? prevBot.content.match(/\d{1,2}:\d{2}\s?~\s?\d{1,2}:\d{2}/g) || [] : [];
      if (times.length) {
        const k = (s) => s.replace(/\s/g, '');
        // 금액이 같이 든 문장("배식 14:00~17:00 기준으로 대략 80만 원이에요")은 남김(리뷰 #231)
        const same = (sn) => /배식/.test(sn) && times.some((t) => k(sn).includes(k(t))) && !/\?|바꾸|변경|연장|\d\s?만\s?원|\d[\d,]*\s?원|합계|대략/.test(sn);
        const sents = (l) => l.split(/(?<=[.!?])\s+/);
        const cut = reply.split('\n').map((l) => (!sents(l).some(same) ? l : sents(l).filter((sn) => !same(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cut && cut !== reply) { reply = cut; meta.serveTimeRepeat = true; }
      }
    }
  }
  // 대략 금액만 보여 주는 답(연락처 카드를 건너뜀)에서 모델이 따로 쓴 "금액은 부가세 별도예요" 문장도 뺌 — 손님이 부가세를 물었을 때는 그대로(테스터 G06-102SKIP)
  if (calcs.some((c) => c && c._gate === 'range') && !/부가세|vat|tax/i.test(lastUserText)) {
    const cut = reply.split('\n').map((l) => { if (!/부가세\s?별도|VAT\s?(excluded|not included)/i.test(l) || /대략|합계|Total|about [\d,]+ KRW/i.test(l)) return l; return l.split(/(?<=[.?!])\s+/).filter((sn) => !/부가세\s?별도|VAT\s?(excluded|not included)/i.test(sn)).join(' ').trim() || null; }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (cut) reply = cut;
  }
  // 전기를 모른다고 한 손님에게 "전기는 가능한 것으로 보고"라고 하지 않음 — 계산은 가능 기준이지만 확정이 아님을 말함
  if (powerUnknownSaid) { const fixedP = reply.replace(/전기(는|도)?\s?(연결\s?|사용\s?)?가능한?\s?것으로\s?(보고|잡고|가정하고|두고)/g, '전기는 확인 전이라 연결 가능 기준으로')
    // "전기는 모르셔도 괜찮아요. 가능한 것으로 보고 계산해 둔 상태라…"처럼 전기라는 말이 앞 문장에 있는 경우도(이슈 #113 재현)
    .split('\n').map((l) => (/전기/.test(l) ? l.replace(/(^|[.!?]\s+)가능한?\s?것으로\s?(보고|잡고|가정하고|두고)/g, '$1연결 가능 기준으로') : l)).join('\n');
    if (fixedP !== reply) { reply = fixedP; meta.powerWordingGuard = true; } }
  // 한 답 안에서 같은 문장이 두 번 나오면 뒤의 것을 뺌(2차 실무 검수: "아래 4가지만 알려 주세요."가 한 줄에 두 번)
  { const seen = new Set(); let dup = false; reply = reply.split('\n').map((l) => { if (/^\s*([-·•*└]|\d+\.)/.test(l) || /\*\*/.test(l)) return l; const out = l.split(/(?<=[.?!])\s+/).filter((sn) => { const k = sn.replace(/[\s.!?~,]/g, ''); if (k.length < 8) return true; if (seen.has(k) || [...seen].some((p) => p.length > k.length && p.endsWith(k))) { dup = true; return false; } seen.add(k); return true; }).join(' '); return out; }).join('\n').replace(/\n{3,}/g, '\n\n').trim(); if (dup) meta.dupSentenceGuard = true; }
  // "제가 임의로 말씀드릴 수 없어요"처럼 챗봇 사정을 말한 문장은 뺌(2차 실무 검수) — 서비스 조건 설명은 안내문에 맡김
  // 좌·우 맞춤이 견적에 없는데(손님 미동의 — #261) "좌·우 따로 제작을 포함한 금액"처럼 말한 문장은 뺌(시험장 #271: 가격 질문에 "포함해서 계산")
  { const lastQ = calcs.filter((c) => c && c.status === 'ok').pop();
    const sides = lastQ ? (lastQ._input && lastQ._input.sideBanners) || [] : (inState && inState.cond && inState.cond.sides) || [];
    // "포함"뿐 아니라 "따로 제작하는 것으로 반영했어요"·조건 목록 "좌·우 현수막: … 따로 제작"처럼 확정으로 말한 것도(시험장 #271 4cf65f9). 묻는 문장은 그대로 둠
    const ASKING = /\?|까요|할지|하실지|하시면|하면|한다면|원하시|원하면|시겠|정해|알려|고르|선택/;   // "~하면 반영해 드려요" 같은 조건 안내도 둠
    const CLAIM = (sn) => ((/좌\s?·?\s?우|옆면|좌측|우측/.test(sn) && /따로|맞춤|제작/.test(sn) && (/포함|반영|으로\s?계산|넣었|하는\s?것으로|하기로/.test(sn) || /[:：][^:：]*(?:따로|맞춤)/.test(sn)) && !ASKING.test(sn) && !/없|않|제외|빠져|빼고|별도로?\s?추가|추가돼|추가될|추가\s?(?:비용|금액|요금)|기본/.test(sn))
      || (/side\s+banners?/i.test(sn) && /includ/i.test(sn) && !/not|n't|exclud|without/i.test(sn)));
    // 문장 단위로 판정(답 전체에 질문·"기본"이 있어도 확정 문장은 뺌)
    const SN = (l) => l.split(/(?<=[.?!])\s+/);
    const hit = (l) => SN(l).some(CLAIM);
    if (!sides.length && reply.split('\n').some(hit)) { const cut = reply.split('\n').map((l) => (!hit(l) ? l : SN(l).filter((sn) => !CLAIM(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim(); if (cut && cut !== reply) { reply = cut; meta.sideClaimGuard = true; } } }
  { const SYS = /제가\s?임의로|임의로\s?(말씀|안내|정해|드리)|정해진\s?기준이\s?없어/; if (SYS.test(reply)) { const cut = reply.split('\n').map((l) => (!SYS.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SYS.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim(); if (cut) { reply = cut; meta.sysWordingGuard = true; } } }
  // 합계 줄에 모델이 습관으로 붙인 "부가세 별도"를 뺌(사용자 결정 12-01 — 합계를 다시 안내할 때 되살아나던 일)
  reply = reply.split('\n').map((l) => (/\*\*\s?(합계|Total)|대략\s*\**\s*\d|about [\d,]+ KRW/i.test(l) ? l.replace(/\(\s*(부가세|VAT)\s?(별도|excluded|not included)\s*\)/gi, '').replace(/(부가세|VAT)\s?(별도|excluded|not included)\s*[,·]\s*/gi, '').replace(/\s*[,·]\s*(부가세|VAT)\s?(별도|excluded|not included)/gi, '').replace(/\s+$/, '') : l)).join('\n');
  // 할인·가격 문의에 메뉴·인원을 줄이자고 먼저 권한 문장은 뺌(이슈 #83 실무 검수) — 손님이 줄이는 방법을 물었을 때는 그대로
  if (/할인|깎|비싸|비쌉|저렴|싸게|네고|DC|discount|cheaper|expensive/i.test(lastUserText) && !/줄이|줄여|빼면|빼고|적게|낮추|다른\s?(메뉴|세트)|reduce|fewer|smaller/i.test(lastUserText)) {
    const DOWNSELL = /(인원|인분|수량|잔\s?수|메뉴|옵션|세트)[^.?!\n]{0,24}(줄이|줄여|낮추|빼시|빼면|조정하시면|조절하시면)|(실속|간편)\s?세트[^.?!\n]{0,16}(바꾸|변경|낮추)[^.?!\n]{0,10}(면|시면)|더\s?저렴한\s?(메뉴|세트|구성)|reduc(e|ing) (the )?(headcount|servings|menu)/i;
    const cut = reply.split('\n').map((l) => {
      if (!DOWNSELL.test(l) || /\*\*(합계|Total)|×/.test(l)) return l;
      return l.split(/(?<=[.?!])\s+/).filter((sn) => !DOWNSELL.test(sn)).join(' ').trim() || null;
    }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (cut && cut !== reply) { reply = cut; meta.downsellGuard = true; }
  }
  // 최소 수량·최소 주문 금액 미달을 "계산이 어렵다"고 돌려 말하면 진행 자체가 안 되는 조건임이 전해지지 않음 → "진행이 어려워요"로(이슈 #85 실무 검수)
  if (calcs.some((c) => c && (c.status === 'below_min_servings' || c.status === 'below_minimum'))) {
    const fixed = reply.replace(/(계산|견적)(이|을|은|도|해)?\s?(내기|드리기|내\s?드리기)?(가|는)?\s?(어려워요|어렵습니다|어려울 것 같아요|힘들어요|안 돼요)/g, '진행이 어려워요');
    if (fixed !== reply) { reply = fixed; meta.minWordingGuard = true; }
  }
  // 비표준 음료 구성 견적: 손님 희망 구성과 임시 기준 세트를 구분하는 줄이 없으면 합계 줄 위에 한 줄 넣음(이슈 #87 실무 검수)
  {
    const dc = calcs.filter((c) => c && c.status === 'ok' && c.drinkWish && !c._gate).pop();
    if (dc) {
      const key = dc.drinkBasis.replace(/\(.*$/, '');   // 예: 간편세트
      const item = (dc.items || []).find((i) => i.name.startsWith(key));
      const ls = reply.split('\n'), at = ls.findIndex((l) => l.includes(key) && /×|원/.test(l));
      if (item && item.contents && at >= 0 && /^\s*└/.test(ls[at + 1] || '') && !/희망 구성/.test(ls[at + 1]) && ls[at + 1].replace(/\s/g, '') !== ('└' + item.contents).replace(/\s/g, '')) {
        ls[at + 1] = '└ 기본 구성: ' + item.contents; reply = ls.join('\n'); meta.drinkContentsGuard = true;
      }
    }
    const wishLine = dc ? `희망 구성: ${dc.drinkWish} (${dc.drinkBasis} 기준 임시 견적 · 담당자 확인 후 확정)` : '';
    if (dc && /희망\s?구성/.test(reply)) {
      const before = reply;
      reply = reply.split('\n').map((l) => (/희망\s?구성/.test(l) ? (l.match(/^\s*([-·•*└]\s*)?/)[0] + wishLine) : l)).join('\n');
      if (reply !== before) meta.drinkWishFixGuard = true;
    } else if (dc && /\*\*(합계|Total)/i.test(reply) && !/임시 견적|임시 계산/.test(reply)) {
      const ls = reply.split('\n'), at = ls.findIndex((l) => /\*\*(합계|Total)/i.test(l));
      ls.splice(at, 0, wishLine);
      reply = ls.join('\n'); meta.drinkWishGuard = true;
    }
  }
  // 우유 음료 변경 견적: 세트 구성 줄 아래에 손님이 원한 우유 음료를 한 줄로(테스터 G25 — 구성 줄에 기본 구성만 보여 손님 요청이 빠진 것처럼 보임)
  {
    const mc = calcs.filter((c) => c && c.status === 'ok' && !c._gate && (c.milkUpgrade || c.milkCheck)).pop();
    if (mc && !english) for (const u of [...(mc.milkUpgrade || []), ...(mc.milkCheck || [])]) {
      const has = (l) => /^\s*└\s*바꿀 음료:/.test(l) && u.drinks.every((d) => l.replace(/\s/g, '').includes(d));
      let ls = reply.split('\n'); const key = u.set.replace(/\(.*$/, '');
      { // 같은 '바꿀 음료' 줄이 품목 줄 아래(세 줄 안)가 아닌 곳에 있으면 지움 — 제자리에 없으면 아래에서 한 번 넣음
        const i0 = ls.findIndex((l) => l.includes(key) && /×|원/.test(l));
        if (i0 >= 0) { const keep = ls.slice(i0, i0 + 3).findIndex(has); const n0 = ls.length; ls = ls.filter((l, i) => !has(l) || (keep >= 0 && i === i0 + keep)); if (ls.length !== n0) { reply = ls.join('\n'); meta.milkWishLineGuard = true; } } }
      let at = ls.findIndex((l) => l.includes(key) && /×|원/.test(l));
      if (at < 0 || u.drinks.every((d) => ls.slice(at, at + 3).join(' ').replace(/\s/g, '').includes(d))) continue;
      if (/^\s*└/.test(ls[at + 1] || '')) at++;
      ls.splice(at + 1, 0, `└ 바꿀 음료: ${u.drinks.join(', ')} (담당자 확인 후 확정)`);
      reply = ls.join('\n'); meta.milkWishLineGuard = true;
    }
  }
  // 우유 음료를 묻기만 한 턴(12-02 사용자 결정): 추가 금액이 붙는 세트를 한 줄로 — 모델이 빠뜨려도
  {
    const lu = String((messages.filter((m) => m.role === 'user').pop() || {}).content || '');
    if (!english && milkQuestion(lu) && !reply.includes('실속세트 → 간편세트 가격')) {
      const ms = ((md) => (md.commitBlocked ? [] : md.menus || []))(await getMenuData()), p = (k) => { const m = ms.find((x) => x.name.startsWith(k + '세트')); return m ? ` 1잔 ${Number(m.price).toLocaleString('ko-KR')}원` : ''; };
      reply = reply.replace(/\s*$/, '') + `\n\n기본 구성에 없는 우유 들어간 음료로 바꾸시면 한 단계 위 세트 가격이 적용돼요: 실속세트 → 간편세트 가격(${p('간편').trim() || '메뉴판 가격'}), 간편세트 → 베이직세트 가격(${p('베이직').trim() || '메뉴판 가격'}). 베이직·클래식 세트는 운영 매니저가 확인해서 안내드려요.`;
      meta.milkPriceLineGuard = true;
    }
  }
  {
    const lu2 = String((messages.filter((m) => m.role === 'user').pop() || {}).content || '');
    if (!english && (milkQuestion(lu2) || milkWish([lu2]).length)) {
      const SWITCH_SET = /(실속|간편|베이직|클래식)\s?세트(?:\s?\([^)]*\))?\s?(?:으로|로)\s?(?:바꾸|바꿔|변경|올리|올려|업그레이드|하시는\s?방법)|(?:세트를|세트도)\s?(?:바꾸|바꿔|변경)/;
      const out = reply.split('\n').map((l) => (SWITCH_SET.test(l) && !/^\s*[-└*]|×|합계/.test(l) ? l.split(/(?<=[.?!])\s+/).filter((sn) => !SWITCH_SET.test(sn)).join(' ').trim() : l)).join('\n').replace(/\n{3,}/g, '\n\n');
      if (out !== reply) { reply = out; meta.milkSetSwitchGuard = true; }
    }
  }
  // 출력물·현수막·배너 문의면 "상단·중앙은 기본(서비스)"을 답 첫머리에 보장(11-23 사용자 의견 — 매뉴얼만으로는 8번 중 2번 빠짐)
  if (/출력물|인쇄물|현수막|배너/.test(lastUserText) && !english && !/상단·?\s?중앙/.test(reply.split('\n').filter((l) => l.trim()).slice(0, 3).join('\n'))) reply = '상단·중앙 현수막은 기본으로 들어가요(서비스).\n\n' + reply;   // 첫 세 줄 안에 없으면(아래쪽에만 있어도) 맨 앞에
  // 커피 세트를 고르라고 나열한 답에 세트 메뉴판 사진 보장(11-27 사용자 대화 — 매뉴얼만으로는 6번 중 1번만 붙음). 한 대화에서 한 번만
  if (!english && (reply.match(/실속\s?세트|간편\s?세트|베이직\s?세트|클래식\s?세트/g) || []).filter((v, i, a) => a.indexOf(v) === i).length >= 2
    && !/menu-coffee-(set|classic)-chat\.jpg/.test(reply) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-coffee-set-chat\.jpg/.test(m.content))) {
    reply += '\n\n![커피·음료 세트 메뉴판](/images/menus/menu-coffee-set-chat.jpg)';
  }
  // 커피 세트를 소개하는 답(간편·베이직·클래식을 나열, 아직 견적 전)에서 실속(2종)이 빠지면 메뉴판 값으로 채우고, 간식도 함께 주문할 수 있다는 안내와 간식 메뉴판을 한 대화에 한 번 붙임(이슈 #84)
  // 세트를 이미 정해 견적을 받은 답에는 붙이지 않음(선택 질문을 반복하지 않게). 간식은 권하기만 하고 견적에 넣지 않음
  if (!english && /간편/.test(reply) && /베이직/.test(reply) && /클래식/.test(reply) && !calcs.some((c) => c && c.status === 'ok') && !milkQuestion(String((messages.filter((m) => m.role === 'user').pop() || {}).content || ''))) {
    if (!/실속/.test(reply)) {
      const vs = ((md) => (md.commitBlocked ? [] : md.menus || []))(await getMenuData()).find((m) => /^실속세트/.test(m.name));
      const ls = reply.split('\n'), at = ls.findIndex((l) => /간편/.test(l));
      if (vs && at >= 0) {
        const bullet = (ls[at].match(/^\s*(?:[-·•*]|\d+\.)\s+/) || [''])[0].replace(/\d+\./, '-');
        ls.splice(at, 0, `${bullet}실속세트(2종) — 1잔 ${Number(vs.price).toLocaleString('ko-KR')}원${vs.note ? ` (${seasonNote(vs.note)})` : ''}`);
        reply = ls.join('\n'); meta.valueSetGuard = true;
      }
    }
    const snackShown = /menu-snack-chat\.jpg/.test(reply) || messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-snack-chat\.jpg/.test(m.content));
    if (!snackShown) {
      reply += (/간식/.test(reply) ? '' : '\n\n커피와 함께 간식도 같이 주문하실 수 있어요. 커피에는 츄러스를 곁들이는 조합을 추천드려요(다른 간식으로 고르셔도 돼요).') + '\n\n![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)';
      meta.snackSuggest = true;
    }
    // 클래식 15종 메뉴판도 함께(12-01 실무 검수) — 한 대화에 한 번
    if (!/menu-coffee-classic-chat\.jpg/.test(reply) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-coffee-classic-chat\.jpg/.test(m.content))) {
      const img = '![커피·음료 15종 메뉴판](/images/menus/menu-coffee-classic-chat.jpg)';
      reply = /menu-coffee-set-chat\.jpg\)/.test(reply) ? reply.replace(/(!\[[^\]]*\]\((?:\/images\/menus)?\/menu-coffee-set-chat\.jpg\))/, '$1\n\n' + img) : reply + '\n\n' + img;
    }
  }
  // 여러 지역·여러 곳 행사 문의: "지금 가능 여부 말씀드리기 어려워요"를 빼고 직영 운영 구조를 한 대화에 한 번 안내(12-02 챗봇 강화 확정 정책).
  // 운영 구조만 말하고 특정 날짜 차량 배정·진행 가능은 약속하지 않음(배정은 담당자 확인)
  if (!english && MULTI_SITE.test(lastUserText)) {
    const out = reply.split('\n').map((l) => l.split(/(?<=[.!?])\s+/).filter((s) => !CANT_SAY.test(s)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (out !== reply && out) { reply = out; meta.multiSiteCantSay = true; }
    if (!reply.includes(MULTI_SITE_MARK) && !shownBeforeText(messages, MULTI_SITE_MARK)) { reply += '\n\n' + MULTI_SITE_LINE; meta.multiSiteLine = true; }
  }
  // 커피차 문의인데 간식 메뉴판만 붙은 답 — 커피 세트 메뉴판을 함께(한 대화에 한 번). 12-02 챗봇 강화 요청: "커피차 말씀드렸는데 디저트 메뉴판만 나옴"
  const shownBefore = (re) => messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && re.test(m.content));
  if (!english && /\/menu-snack-chat\.jpg\)/.test(reply) && !/menu-coffee-set-chat\.jpg/.test(reply) && !shownBefore(/menu-coffee-set-chat\.jpg/)
    && convo.some((m) => m.role === 'user' && typeof m.content === 'string' && /커피|음료|카페|라떼|아메리카노/.test(m.content))) {
    reply += '\n\n![커피·음료 세트 메뉴판](/images/menus/menu-coffee-set-chat.jpg)';
    meta.coffeeMenuFirst = true;
  }
  // 메뉴판 사진 사이에 낀 글은 첫 사진 위로 올림 — 사진 사이 문장(간식 추천 등)은 손님이 모르고 지나감(사용자 검수 12-02).
  // 사진은 커피 세트 → 클래식 → 간식 → 식사 순서로(12-02 챗봇 강화 — 커피차 문의에 간식 메뉴판이 먼저 보이던 일)
  {
    const MENU_IMG = /^!\[[^\]]*\]\([^)]*\/menus\/[^)]+\)$/;
    const isImg = (p) => p.trim().split(/\n|(?<=\))\s+(?=!\[)/).every((l) => MENU_IMG.test(l.trim()));
    const RANK = ['menu-coffee-set', 'menu-coffee-classic', 'menu-snack', 'menu-meal', 'menu-winter'];
    const rank = (l) => { const k = RANK.findIndex((r) => l.includes('/' + r + '-')); return k < 0 ? RANK.length : k; };
    const paras = reply.split(/\n{2,}/);
    const first = paras.findIndex(isImg), last = paras.length - 1 - [...paras].reverse().findIndex(isImg);
    if (first >= 0) {
      const mid = paras.slice(first, last + 1);
      const imgs = mid.filter(isImg).flatMap((p) => p.trim().split(/\n|(?<=\))\s+(?=!\[)/).map((l) => l.trim()));
      const sorted = imgs.map((l, i) => [l, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
      const moved = mid.some((p) => !isImg(p)), reordered = sorted.some((l, i) => l !== imgs[i]);
      if (moved || reordered) {
        reply = [...paras.slice(0, first), ...mid.filter((p) => !isImg(p)), ...sorted, ...paras.slice(last + 1)].join('\n\n');
        if (moved) meta.menuTextAboveImages = true;
        if (reordered) meta.menuImageOrder = true;
      }
    }
  }
  // 메뉴판 사진 중복 막기(12-03 겨울간식 메뉴판 연동): 한 답 안의 같은 메뉴판은 한 번만, 앞 답에서 이미 보여 준 메뉴판은
  // 손님이 사진·메뉴판을 다시 보여 달라고 할 때만 다시 붙임(지식 5장 "같은 사진은 한 대화에서 한 번만", 사진 요청이면 다시)
  {
    // 특정 메뉴의 음식 사진을 물은 말("떡볶이 사진 다시")은 음식 사진만 다시 — 이미 본 메뉴판은 메뉴판·가격표를 다시 달라고 할 때만(v8 TC-07)
    const again = /메뉴판|가격표|menu\s?board/i.test(lastUserText)
      || (/사진|보여|생겼|이미지|picture|photo/i.test(lastUserText) && !foodPhotosFor(lastUserText).length);
    const seen = new Set(); let cut = false;
    const out = reply.replace(/!\[[^\]]*\]\([^)]*\/menus\/(menu-[a-z-]+)-chat\.jpg\)/g, (full, k) => {
      if (seen.has(k) || (!again && shownBefore(new RegExp('/' + k + '-chat\\.jpg')))) { cut = true; return ''; }
      seen.add(k); return full;
    });
    if (cut) {
      // 사진이 번호·글머리 목록 안에 있었으면 표시만 남은 빈 줄("2."·"-")도 지움(12-03 테스터: "호빵도 추가" 답에 빈 "2.")
      const tidy = out.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => !/^\s*(?:\d+[.)]|[-·•*])$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (tidy) { reply = tidy; meta.menuImageDedup = true; }
    }
  }
  // 메뉴 음식 사진(12-03 사용자 결정 A안): 손님이 특정 메뉴를 묻거나 고르면 그 메뉴 사진 1~3장을 메뉴판보다 앞에 붙임.
  // 한 대화에서 한 번만(사진을 다시 보여 달라고 하면 다시). 참고용·가격은 메뉴판 기준이라는 한 줄, 예시 이미지면 한 줄 더.
  // 견적을 계산한 답(최소 주문 미달 안내 포함 — 12-03 테스터)에는 붙이지 않음(견적 명세·선택지가 사진에 묻히지 않게 — 손님이 메뉴를 묻는 단계에서 보여 줌)
  // 모델이 계산 도구 없이 "50인분부터 가능해요"라고 답해도 견적 문의(수량·"견적")면 붙이지 않음 — 사진을 직접 물은 말은 그대로(이슈 #221)
  const photoAsk = /사진|보여|생겼|이미지|어떻게\s?나와|picture|photo/i.test(lastUserText);
  const quoteAsk = /\d+\s?(?:인분|명|분|인|개|잔|그릇|컵|ea|servings?|people|cups?)|견적|quote/i.test(lastUserText);
  if (!calcs.some((c) => c && ['ok', 'below_minimum', 'below_min_servings'].includes(c.status)) && (photoAsk || !quoteAsk)) {
    const again = /사진|보여|생겼|이미지|picture|photo/i.test(lastUserText);
    const pics = foodPhotosFor(lastUserText).filter((p) => !reply.includes(p.src) && (again || !shownBefore(new RegExp(p.src.replace(/[.]/g, '\\.')))));
    if (pics.length) {
      const block = pics.map((p) => `![${p.name}${p.ex ? ' (예시 이미지)' : ''}](${p.src})`).join('\n');
      const ex = pics.some((p) => p.ex);
      const note = english
        ? `Photos are for reference only; prices follow the menu board.${ex ? ' Photos marked "예시 이미지" are sample images and may differ from the actual dish.' : ''}`
        : `※ 음식 사진은 참고용 이미지예요. 가격은 메뉴판·견적 기준이에요.${ex ? ' "예시 이미지" 표시가 있는 사진은 실제 사진이 없는 메뉴라 실제 구성·용기와 다를 수 있어요.' : ''}`;
      // 참고용 줄은 음식 사진 바로 아래(메뉴판 뒤 답 맨 끝에 붙어 어느 사진 이야기인지 흐려지던 일 — #218 테스터)
      const paras = reply.split(/\n{2,}/), bi = paras.findIndex((p) => /^!\[[^\]]*\]\([^)]*\/menus\//.test(p.trim()));
      if (bi >= 0) paras.splice(bi, 0, block, note); else paras.push(block, note);
      reply = paras.join('\n\n'); meta.foodPhotos = pics.map((p) => p.id);
    }
    // 음식 사진을 물었는데 "메뉴판 사진으로 보여 드릴게요"·"실제 사진은 없어요"처럼 쓴 문장은 뺌(v8 TC-07) — 음식 사진은 서버가 붙임
    if (foodPhotosFor(lastUserText).length && /사진|보여|생겼|이미지|어떻게\s?나와|picture|photo/i.test(lastUserText)) {
      // "떡볶이 참고 이미지는 아래에 붙어요"처럼 사진이 붙는다고 직접 말한 문장도 뺌(12-03 테스터 — 사진은 서버가 붙이고 참고용 줄이 따라옴)
      const BAD = /메뉴판\s?(?:사진|이미지)?\s?(?:을|를|으로|로)?\s?(?:보내|보여|붙여|대신|확인)|(?:실제|음식)\s?사진(?:은|이)?\s?(?:없|준비되어\s?있지|따로\s?없)|사진을?\s?(?:붙였|첨부했|보내드렸)|(?:사진|이미지)(?:은|는|이|가|도)?\s?(?:아래|밑)(?:에|쪽에|로)?\s?(?:붙|첨부|보여|있어|드려|넣어|나와)|(?:아래|밑)\s?(?:사진|이미지)(?:을|를)?\s?(?:참고|확인|봐|보시)/;
      const out = reply.split('\n').map((l) => (/^(!\[|※)/.test(l.trim()) || !BAD.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !BAD.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (out && out !== reply) { reply = out; meta.foodPhotoWording = true; }
    }
  }
  // 동그라미 번호 선택지가 겹치면(①②② — 12-03 테스터: 최소 주문 안내에 모델이 선택지를 하나 더 붙이며 번호를 되풀이) 순서대로 다시 매김.
  // 줄 맨 앞 목록은 글 줄이 끼면 다른 목록으로 보고 따로, 한 줄 안에 나열한 것도 따로. 겹침이 없으면 건드리지 않음
  // 번호 바로 뒤에 조사가 붙은 지칭("②로 하시면"·"'①'이라고"·"②번")은 선택지가 아니라 가리키는 말이라 세지도 바꾸지도 않음(12-03 테스터: "②로 하시면"이 "③로"로 바뀜)
  {
    const C = '①②③④⑤⑥⑦⑧⑨';
    const REF = /^[①-⑨]['"’”」』]?(?:\s?번|으로|로|를|을|이라고|이요|이에요|이|가|은|는|만|에|와|과|도)/;
    const isRef = (s) => REF.test(s);
    const renum = (marks) => { if (new Set(marks).size === marks.length) return null; const s = Math.max(0, C.indexOf(marks[0])); return marks.map((_, k) => C[Math.min(s + k, C.length - 1)]); };
    const ls = reply.split('\n'); let fixed = false, group = [];
    const flush = () => { const nm = renum(group.map((i) => ls[i].trim()[0])); if (nm) { group.forEach((i, k) => { ls[i] = ls[i].replace(/^(\s*)[①-⑨]/, '$1' + nm[k]); }); fixed = true; } group = []; };
    ls.forEach((l, i) => { const t = l.trim(); if (t && C.includes(t[0]) && !isRef(t)) group.push(i); else if (t) flush(); });
    flush();
    ls.forEach((l, i) => {
      const at = [...l.matchAll(/[①-⑨]/g)].filter((m) => !isRef(l.slice(m.index)));   // 지칭은 빼고 나열된 번호만
      if (at.length < 2) return; const nm = renum(at.map((m) => m[0])); if (!nm) return;
      let out = l; for (let k = at.length - 1; k >= 0; k--) out = out.slice(0, at[k].index) + nm[k] + out.slice(at[k].index + 1);
      ls[i] = out; fixed = true;
    });
    if (fixed) { reply = ls.join('\n'); meta.circledRenumber = true; }
  }
  // 대표번호는 손님이 전화·통화를 원하거나, 연락이 안 온다·급하다고 하거나, 번호를 안 남기겠다·삭제해 달라고 할 때만
  // (실제 상담 시험: 작별 인사·진행 상황 질문·이탈 손님 답 끝에 "대표번호로도 문의하실 수 있어요"가 습관처럼 붙던 일)
  const PHONE_OK = /전화|통화|연락\s?(이|을|도)?\s?(안|없|못|주)|급(해|하|한|히)|번호.{0,8}(싫|안\s?남|못\s?남|말고|부담)|남기기\s?(싫|어렵|부담)|삭제|지워|대표\s?번호|사무실\s?번호|고객\s?센터|(연락처|번호)\s?(좀|뭐|알려|어떻게|있)/;
  if (COMPANY_PHONE_RE.test(reply) && !PHONE_OK.test(lastUserText) && !require('./contact-card.js').PHONE_ALLOWED(lastUserText)) {   // 영어 번호 요청도(#247 GPT 검수)
    reply = reply.split('\n').map((l) => {
      if (!COMPANY_PHONE_RE.test(l)) return l;
      const rest = l.split(/(?<=[.?!])\s+/).filter((s) => !COMPANY_PHONE_RE.test(s)).join(' ').trim();
      return rest || null;
    }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
  }
  // 지시문을 그대로 옮긴 3인칭 설명 문장은 뺌("손님이 먼저 전화를 원하셨으니 대표번호를 알려 드릴게요." — 12-03 테스터 확인)
  const THIRD_PERSON = /^손님(이|께서)\s?(먼저\s?)?[^.?!\n]{0,30}(원하셨|요청하셨|말씀하셨|물으셨|문의하셨|찾으셨)[^.?!\n]{0,6}(으니|니까|으므로|어서|셔서)[^.?!\n]*[.?!]?$/;
  if (/손님(이|께서)/.test(reply)) {
    const cut = reply.split('\n').map((l) => l.split(/(?<=[.?!])\s+/).filter((s) => !THIRD_PERSON.test(s.trim())).join(' ')).join('\n').replace(/^\s+/, '').replace(/\n{3,}/g, '\n\n');
    if (cut.trim()) reply = cut;
  }
  reply = buffetDisplayNames(reply);
  reply = bunsikComboAsk(reply, lastUserText, english);
  return { reply, hasPhone, CONTACT, lastUserText, prevBot, wantsGo, proceedAsk };
}

module.exports = { polishReply, buffetDisplayNames, bunsikComboAsk, snackOrderQuestion, CONTACT_CLOSING, PHONE_RECHECK };
