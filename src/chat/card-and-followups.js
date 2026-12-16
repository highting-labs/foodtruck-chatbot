// src/chat/card-and-followups.js — 답 뒤 처리 — 연락처 카드·최소 주문 미달 안내, 접수된 대화의 견적·내용·전기 변경 자동 전달, 연락처를 받았는데 빠진 접수 대신하기
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { stripCondAsk, CARD_LINE, COND_ASKED, COND_KW, RANGE_LINE, managerCheckAsked, managerLine, PHONE_ASKED } = require('./contact-card.js');
const { gasChanged } = require('./gas-policy.js');
const { endsWithLeadMark, looksLikeChange, optionDecided, quoteInquiry, proceedIntent, cancellationRequested, receiptOk } = require('./lead-marks.js');
const { baseName, eaCount, isPortionPriceQuestion, portionRequest } = require('../quote/portion-price.js');
const { cleanLeadValue } = require('./text-fixes.js');
const { handleLead } = require('../notification/lead.js');
const { bannerSelection, quoteKey, snapshotQuoteChanged } = require('../notification/quote-spec.js');
const inquiry = require('../inquiry/inquiry.js');
const { milkAskPending } = require('./request-parsers.js');
const { badPhonesIn } = require('../inquiry/contact.js');
const { CONTACT_CLOSING, PHONE_RECHECK } = require('./reply-guards.js');

// 모델 답을 다듬은 뒤: 연락처 카드를 띄울지(card)·최소 미달 상태(minBlock)를 정하고 그에 맞게 답을 고치며,
// 모델이 빠뜨린 접수·변경 전달을 서버가 대신 보낸다(handleLead). 답(reply)과 접수 종류(leadKind)는 고친 값을 돌려준다.
// 담당자 카드 답에서 뺄 "연락처 문장의 꼬리": 이어 주는 말로 시작해 무엇을 알려 달라는 문장, 연락 수단 하나만 남겨도 된다는 문장
const CONTACT_TAIL = /^(?:함께|같이|그리고|또는|아니면|혹은)\s[^.?!]*(?:알려|남겨|보내)\s?주|^(?:이메일|번호|휴대폰|전화번호|연락처)(?:만|으로만|로만)\s?(?:남기|알려|주셔|보내)/;

// #310 후속: 사진·일반 정보 문의가 아니라 실제 금액 산정/견적 인계인 경우만 마지막 멘트.
const MANUAL_PRICE = new Set(['drink_basis_unconfirmed', 'portion_unconfirmed', 'extra_menu']);
function shouldCloseForQuote({ lastUserText, reply, calcs = [], tools = [], waiting = false }) {
  const t = String(lastUserText || '');
  const sentences = String(reply || '').split(/\n+|(?<=[.!?？])\s+/);
  const lastTool = [...tools].reverse().find((x) => x && x.name === 'calculate_quote');
  // 실제 계산 결과와 기존 조건 대기 상태가 모델 문구보다 우선한다.
  if (waiting || calcs.some((c) => c && (c._wait || c.status === 'ok')) ||
      (lastTool && (lastTool.waitConditions?.length || ['unknown_menu', 'below_minimum', 'below_min_servings', 'need_conditions', 'ok'].includes(lastTool.status)))) return false;
  const field = /메뉴|수량|인원|인분|잔수|날짜|일정|장소|주소|지역|시각|시간|전기|220V|배식/;
  const ask = /알려\s*주|말씀해\s*주|정해\s*주|선택해\s*주|여쭤|원하시|어디|언제|몇\s*(?:명|인분|잔|시|일|개)|어떤|가능하신가|가능한가/;
  if (sentences.some((s) => field.test(s) && ask.test(s))) return false;
  // #320: 질문 머리말 뒤에 조건 항목을 목록으로 나열하는 경우도 조건 수집이 우선.
  // 질문과 바로 이어진 목록만 묶으며 일반 견적 요약 목록까지 질문으로 보지 않는다.
  const lines = String(reply || '').split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const listItem = /^(?:[-·•*]|\d+[.)])\s+/;
  const normalizeListLine = (line) => line.replace(/^(?:\*\*|__)(?=\d+[.)]\s|[-·•*]\s)/, '');
  const isListItem = (line) => listItem.test(normalizeListLine(line));
  const listAsk = /(?:아래|다음|항목|내용|사항|정보)/;
  const explicitAsk = /(?:알려|말씀해|정해|선택해|골라)\s*주|확인\s*부탁/;
  const standaloneAsk = /^확인\s*부탁(?:드립니다|드려요|해\s*요|해\s*주세요)?[.!?:：\s]*$/;
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].replace(/^\*\*|\*\*$/g, '').trim();
    if (isListItem(lines[i]) || !((listAsk.test(heading) && explicitAsk.test(heading)) || standaloneAsk.test(heading))) continue;
    for (let j = i + 1; j < lines.length && isListItem(lines[j]); j++) {
      if (field.test(lines[j]) || /세트\s*종류/.test(lines[j])) return false;
    }
  }
  if (sentences.some((s) => /(?:합계|총액|총\s*금액|총\s*견적)[^.!?\n]{0,25}\d[\d,]*(?:\s*만)?\s*원/.test(s))) return false;
  // 목록의 번호 뒤에서 문장이 분리되기 전에 목록 줄을 제외한다(#313 독립 검수).
  const prose = String(reply || '').split(/\n+/).filter((line) => !/^\s*(?:[-·•*]|\d+[.)])\s/.test(line)).flatMap((line) => line.split(/(?<=[.!?？])\s+/));
  const handoff = prose.some((s) =>
    /담당(?:자|(?:\s*매니저))[^.!?\n]{0,24}(?:확인|조율)/.test(s) &&
    /금액|견적|가격|비용|단가|요금|추가금/.test(s));
  if (!handoff) return false;
  // 명시적 금액 요청 또는 실제 행사 견적에 해당하는 메뉴/수량. 사진 요청 자체를 견적으로 보지 않는다.
  const amount = /얼마|(?:금액|가격(?!표)|단가|비용|요금|추가금|출장비)[^.!?\n]{0,24}(?:알려|궁금|문의|부탁|어떻|어느\s*정도|[?？])|(?:금액|가격(?!표)|단가|비용|요금|추가금|출장비)\s*$/.test(t.trim());
  const quoteAsk = /견적(?:서)?\s*(?:을|를|도|이|은)?\s*(?:문의|부탁|요청|알려|내|뽑|계산|받|보여)/.test(t);
  const infoAsk = /사진|사례|이미지|모습|촬영|디자인\s*예시|가격표/.test(t);
  if (infoAsk && !amount && !quoteAsk) return false;
  const concrete = /\d[\d,]*(?:\s*[-~～]\s*\d[\d,]*)?\s*(?:명|인분|잔|개|대|세트)/.test(t) &&
    /커피|음료|간식|메뉴|행사|렌탈|대여|트럭|케이터링|뷔페|주문|배식/.test(t);
  return Boolean(amount || quoteAsk || concrete || (lastTool && MANUAL_PRICE.has(lastTool.status)) ||
    calcs.some((c) => c && MANUAL_PRICE.has(c.status)));
}

async function cardAndFollowups({ CONTACT, alertPending, allUserTexts, calcs, cardShown, cardSkipped, condUnknown, english, followup, gate, inState, lastUser, lastUserText, leadBefore, leadDeliveries, leadKind, messages, meta, own, ownGenSaid, powerState, preTexts, proceedAsk, reply, req, resent, retryAsNew, sessionId, sidesSaid, timeState, wantsGo }) {
  // 연락처 카드: 이번에 금액을 막았으면(ask) 정해진 카드 문장 + 화면에 카드, 건너뛴 손님(range)은 처음 한 번만 안내 문장 + '견적서 받기' 버튼
  // (카드 문장에 '연락처'가 있어 다음 답부터는 연락처 재요청이 빠짐 — 한 번만 묻기와 같은 장치)
  let card = null, minBlock = false;
  // ── 최소 주문 미달이 아직 풀리지 않은 상태(이슈 #85) ──
  // 이번 계산이 미달이거나(뒤에 정상 계산 없음), 이번에 계산이 없고 직전 상태·답이 미달이면: 카드·견적서 받기·대략 금액 버튼·연락처 요청 없이 미달 안내만
  const okNow = calcs.some((c) => c && c.status === 'ok');
  const minNow = calcs.some((c) => c && (c.status === 'below_minimum' || c.status === 'below_min_servings'));
  const lastBotMin = String(([...messages].reverse().find((m) => m.role === 'assistant') || {}).content || '');
  const minBefore = ['below_minimum', 'below_min_servings'].includes(inState.quote) || (!inState.quote && /최소\s?주문[^\n]{0,80}(모자라|부족|못\s?미치)|최소\s?\d+\s?(인분|잔)부터/.test(lastBotMin) && !/\*\*(합계|Total)/.test(lastBotMin));
  minBlock = !meta.lead && !okNow && (minNow || (minBefore && !calcs.length));
  if (minBlock) {
    meta.minBlock = true;
    // 모델이 쓴 연락처·견적서 받기·담당자 연결 유도 문장은 뺌(미달 안내와 진행 방법은 남김)
    const NUDGE = /(연락처|전화번호|휴대폰|번호|이메일)[^.?!\n]{0,30}(남겨|알려|주시|주세요|부탁)|견적서\s?받기|대략\s?금액만|대략\s?금액을?[^.?!\n]{0,20}(보여|알려|안내)|담당자(가|에게|와)[^.?!\n]{0,20}(연결|연락|확인해\s?(드|안내))/;
    reply = reply.split('\n').map((l) => (!NUDGE.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !NUDGE.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
  } else if (gate && !meta.lead) {
    const askNow = calcs.some((c) => c._gate === 'ask' && !c._wait), rangeNow = calcs.some((c) => c._gate === 'range');
    // 조건을 먼저 묻는 답(카드 전): 모델이 쓴 연락처 요청 문장은 뺌 — 조건이 모인 뒤 카드가 받음
    if (gate === 'ask' && !askNow && !cardShown && calcs.some((c) => c._wait)) {
      reply = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
    }
    // 조건을 물은 답(카드 전) 다음 턴에 모델이 계산을 다시 부르지 않았어도 카드를 띄움 — 손님이 "몰라요"라고 한 뒤 견적 흐름이 멈추던 일(2차 실무 검수 TC-02)
    const lastBotTxt = String(([...messages].reverse().find((m) => m.role === 'assistant') || {}).content || '');
    // 조건을 물은 다음 턴에 모델이 견적을 다시 계산하지 않아도 카드를 띄우는 것은, 서버 상태로 확인된 유효한 견적(최근 계산 ok·최소 주문 통과)이 있을 때만(리뷰 #107-2)
    // 상태가 없는 화면, 최소 미달·메뉴 미정·계산 전, 손님이 거절·취소한 말에는 띄우지 않음
    // 기다리던 조건마다 손님이 "모른다·미정"이라고 답했을 때만(물어본 것만으로는 안 됨 — 이슈 #121). 값을 말했으면 다음 계산에서 판단
    const waitedBefore = (inState.quote === 'ok' || inState.quote === 'wait') && Array.isArray(inState.asked) && inState.asked.length > 0 && !calcs.length && !cardShown
      && inState.asked.every((a) => condUnknown.has(a) || ((inState.askN || {})[a] || 0) >= 2)   // 2번 물어도 답이 없으면 미정으로 넘김
      && !/안\s?할|취소|그만|다음에|됐어요|안\s?하겠|보류|다시\s?생각/.test(lastUserText);
    if (gate === 'ask' && waitedBefore) {
      // 2번 물어도 답이 없어 미정으로 넘긴 조건은 이번 답에서 다시 묻지 않음(목록 줄·"알려 주세요" 문장·"아래 N가지" 머리말)
      const gaveUpN = inState.asked.filter((a) => !condUnknown.has(a));
      if (gaveUpN.length) { reply = stripCondAsk(reply, gaveUpN); meta.condGaveUp = gaveUpN; }
      reply = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      reply = (reply ? reply + '\n\n' : '') + (english ? CARD_LINE.en : CARD_LINE.ko); card = 'ask'; meta.cardAfterWait = true;
    } else if (gate === 'ask' && !calcs.length && !cardShown && inState.quote === 'wait') {
      // 행사 조건을 아직 기다리는 중인데 계산 없이 답한 턴: 모델이 직접 쓴 연락처 요청도 뺌(카드·본문 요청 모두 같은 기준 — 이슈 #121)
      const cut = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (cut && cut !== reply) { reply = cut; meta.contactHeldForConditions = true; }
      // 기다리는 조건(아직 2번 안 물었고 답도 없는 것)을 모델이 다시 묻지 않았으면 서버가 한 줄로 물음 — 실제 모델이 엉뚱한 것(이미 받은 주소)만 되물어 흐름이 멈추던 일
      const waitingN = (inState.asked || []).filter((a) => !condUnknown.has(a) && ((inState.askN || {})[a] || 0) < 2 && COND_ASKED[a]);
      const notAsked = waitingN.filter((a) => !COND_ASKED[a].test(reply));
      if (notAsked.length && !english) {
        const L = { '행사 날짜': '행사 날짜', '행사 장소 정확한 주소': '행사 장소(시·구)', '배식 시작 시각(기본 제공 3시간)': '배식 시작 시각', '전기(220V) 연결 가능 여부': '220V 전기 연결 가능 여부' };
        reply = (reply ? reply + '\n\n' : '') + `견적을 마무리하려면 ${notAsked.map((a) => L[a]).join('·')}도 알려 주시겠어요? (모르시면 비워 두셔도 돼요)`;
        meta.condReask = notAsked;
      }
    } else if (gate === 'ask' && (askNow || cardShown)) {
      // 2번 물어 미정으로 넘긴 조건은 카드를 띄운 뒤에도 다시 묻지 않음
      const gaveUpC = Object.keys(inState.askN || {}).filter((a) => inState.askN[a] >= 2 && !condUnknown.has(a) && COND_KW[a]);
      if (gaveUpC.length) { const s = stripCondAsk(reply, gaveUpC); if (s && s !== reply) { reply = s; meta.condGaveUpStrip = true; } }
      // 카드를 이미 본 손님이 답하지 않고 질문을 이어 가면 큰 카드를 다시 띄우지 않고 작은 버튼 두 개만(시험 세션: 카드 반복 31/35)
      // 단, 손님이 진행하겠다고 하면 큰 카드를 다시 띄우고 모델의 연락처 요청 글은 그대로 둠
      // (그 글에서 연락처 줄만 빼면 "아래 두 가지만" 뒤에 한 줄만 남음 — 11-23과 같은 모양, CC3-01)
      const goNow = wantsGo || proceedAsk;
      card = cardShown && !goNow ? 'mini' : 'ask';
      // 그 밖에는 카드가 받으니 모델이 쓴 연락처 요청 문장을 뺌(카드와 이중 요청 — FC-FS-08)
      if (!goNow) reply = reply.split('\n').map((l) => {
        if (!CONTACT.test(l)) return l;
        if (/^\s*([-·•*]|\d+\.)\s/.test(l)) return null;
        return l.split(/(?<=[.?!])\s+/).filter((s) => !CONTACT.test(s)).join(' ').trim() || null;
      }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (askNow && !cardShown) reply = (reply ? reply + '\n\n' : '') + (english ? CARD_LINE.en : CARD_LINE.ko);
    } else if (gate === 'range') {
      card = 'reopen';
      const rangeLineBefore = messages.some((m) => m.role === 'assistant' && (m.content.includes(RANGE_LINE.ko) || m.content.includes(RANGE_LINE.en)));
      if (rangeNow && !rangeLineBefore && !/\[견적서 받기\]|\[Get quote\]/.test(reply)) {
        // 모델이 같은 뜻("항목별 금액은 번호나 이메일을 남겨 주시면…")을 먼저 썼으면 그 문장은 빼고 서버 문장 하나만(테스터 G06·G07-102SKIP)
        const SAME = /(항목별|자세한|정확한)\s?(금액|견적)[^.?!\n]{0,40}(번호|이메일|연락처|견적서\s?받기)|(번호|이메일|연락처)[^.?!\n]{0,30}(남겨|알려)[^.?!\n]{0,20}(항목별|바로\s?보여)/;
        reply = reply.split('\n').map((l) => (!SAME.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SAME.test(sn) && !/나중에\s?남기셔도/.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        reply = (reply ? reply + '\n\n' : '') + (english ? RANGE_LINE.en : RANGE_LINE.ko);
      }
    }
  }
  // 담당자 확인 요청(이슈 #233 — v9 TC-07 실내·지하주차장·높이 2.3m·가스 불가 뒤 "담당자에게 확인 부탁드릴게요"에 연락처 카드가 안 뜸):
  // 견적·행사 조건이 덜 모였어도 손님이 담당자 확인을 분명히 청하면 담당자 연락용 카드(연락받을 곳 — 대략 금액 건너뛰기 없음)와 대표번호 길을 함께.
  // 연락처를 이미 받았으면(gate 없음) 카드 없이 기존 접수 흐름(중복 접수 막기 그대로), 최소 주문 미달 안내 중이면 그 정책(#85) 그대로,
  // 이번 답에서 막 금액을 막고 견적 카드가 뜬 경우는 그 카드 그대로. 미확정 견적·배차는 만들지 않음(모델 답 그대로, 안내 한 줄만 더함)
  if (!minBlock && !meta.lead && (gate === 'ask' || gate === 'range') && managerCheckAsked(lastUserText)
    && !(card === 'ask' && calcs.some((c) => c._gate === 'ask' && !c._wait))) {
    const cut = reply.split('\n').filter((l) => ![CARD_LINE.ko, CARD_LINE.en, RANGE_LINE.ko, RANGE_LINE.en].includes(l.trim()))
      .map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null))
      .filter((l) => l !== null)
      // 연락처 문장을 지운 뒤 남은 꼬리("남겨 주시면 지금까지 …")는 문장 중간이라 같이 뺌(테스터 #237 참고 ①)
      .filter((l) => !/^\s*(?:를|을)?\s*(?:남겨|알려)\s?주(?:시면|세요|실)/.test(l))
      // 연락처 문장에 이어지던 말("함께 행사 날짜…도 알려 주시면 …", "이메일만 남기셔도 괜찮아요")은 앞말이 빠져 어색 — 문장 단위로 뺌(테스터 #237 재검)
      .map((l) => l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT_TAIL.test(sn.trim())).join(' ').trim()).filter(Boolean)
      .join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const site = require('./site-checks.js').siteFacts(allUserTexts).length > 0;
    const { PHONE_TEXT, COMPANY_PHONE_RE } = require('../config/company-contact.js');
    // 대표번호는 손님이 원하거나 급할 때만, 모델 답에 이미 있으면 다시 붙이지 않음(#246 후속)
    reply = (cut ? cut + '\n\n' : '') + managerLine(english, PHONE_ASKED(lastUserText) && !COMPANY_PHONE_RE.test(cut) ? PHONE_TEXT : '', site);
    card = 'ask'; meta.managerCard = true;   // 화면에는 cardKind 'inquiry'(연락받을 곳)로 — api/chat.js 응답
  }
  // 이미 접수한 대화에서 메뉴·수량을 바꿔 다시 계산했는데 모델이 추가 접수를 안 했으면, 담당자 문자에 옛 견적이 남지 않게 서버가 대신 보냄
  // (실제 상담 시험: 120개로 접수 → "140개로 견적 부탁"에 다시 계산만 하고 접수 갱신 없음)
  const lastCalc = calcs.at(-1)?.status === 'ok' ? calcs.at(-1) : null;
  // 부가세만 묻는 등 같은 금액으로 다시 계산한 경우는 보내지 않음(앞서 안내한 합계 줄 중 숫자가 같은 게 있으면)
  const digits = (s) => String(s || '').replace(/[^\d~]/g, '');
  // 비교 대상은 '담당자에게 마지막으로 전달된 견적' — 합계가 있는 접수 표시 답 중 마지막 것. 첫 접수 답에 합계가 없으면 그 전에 보여 준 합계
  // (합계 없이 전달된 추가 정보(이름 등) 답은 건너뜀 — 그 사이에 보여 주기만 한 비교 금액을 전달된 견적으로 잡지 않게)
  // (전에는 대화 앞부분 아무 합계와 비교해, 옵션을 뺐다가·수량을 되돌려 예전 금액으로 돌아가면 전달되지 않았음 — 12-01 테스터)
  const botMsgs = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));
  let prevSums = [], shownSums = [], anyLead = false;
  for (const t of botMsgs) {
    const sums = t.match(/(합계|Total)[^\n]*/g) || [];   // 영어 답은 "Total"
    if (endsWithLeadMark(t)) { if (sums.length) prevSums = sums; else if (!anyLead) prevSums = shownSums; anyLead = true; }
    if (sums.length) shownSums = sums;
  }
  const sameQuote = lastCalc && prevSums.some((l) => digits(l) === digits(lastCalc.summaryLine));
  // 같은 답에서 서로 다른 견적을 여럿 계산했으면 손님이 고르기 전의 비교(예: 발전기·현수막을 넣으면 얼마) → 자동 전달 안 함(HKM-FS-14)
  const shownOptions = new Set(calcs.filter((c) => c && c.status === 'ok').map((c) => quoteKey(c) + ':' + bannerSelection(c._input?.sideBanners))).size;
  // 메뉴·인분이 앞서 보여 준 그대로면(현수막·발전기 같은 옵션만 넣어 본 계산) 손님이 바꾼 게 아님 → 자동 전달 안 함
  const prevBotText = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || '')).join('\n');
  const sameItems = lastCalc && (lastCalc.items || []).length > 0 && (lastCalc.items || []).every((i) => new RegExp(`${i.servings}\\s?(인분|잔|개|명|servings?|cups?|portions?)`, 'i').test(prevBotText));
  const portionChanged = leadBefore && !isPortionPriceQuestion(lastUserText) && portionRequest(lastUserText) !== undefined
    && lastCalc?.items.some(({ name }) => eaCount(name) && inState.cond?.items?.some((prev) =>
      baseName(prev.name) === baseName(name) && eaCount(prev.name) && eaCount(prev.name) !== eaCount(name)));
  const comparing = quoteInquiry(lastUserText) && !portionChanged;
  const sent = inState.snap?.type === 'catering' ? inState.snap : null;
  const pickedSides = bannerSelection(sidesSaid);
  const sidesChanged = sent && pickedSides && pickedSides !== sent.sides;
  const changeSaid = leadBefore && (cancellationRequested(lastUserText) || (!comparing && (looksLikeChange(lastUserText) || portionChanged || sidesChanged)) || gasChanged(allUserTexts));
  const progressSaid = leadBefore && !minBlock && (lastCalc || (!calcs.length && inState.quote === 'ok')) && proceedIntent(lastUserText);
  const regionAdded = inState.cond?.noRegion && !inState.cond.rg && lastCalc?.regionGroup && !lastCalc.travelPending && !/얼마|비교|라면|이면/.test(lastUserText);
  // 단, 손님이 옵션을 넣거나 빼 달라고 정했으면("좌우 현수막도 추가해 주세요") 메뉴·인분이 같아도 전달 — 담당자 견적이 손님이 본 금액과 달라지던 일(12-01 테스터)
  const changedQuote = sent ? snapshotQuoteChanged(sent, lastCalc) : !sameQuote || portionChanged;
  if (leadBefore && !followup && !meta.lead && !resent && lastCalc && !comparing && changedQuote && shownOptions <= 1 && (!sameItems || changeSaid || regionAdded || optionDecided(lastUserText) || progressSaid)) {
    const phones = own.phones;   // 남의 번호로 말한 것은 빼고
    const input = {
      contactName: '(앞 접수와 같은 손님)',
      phone: phones.length ? phones[phones.length - 1] : '',
      email: own.emails[0] || '',   // 이메일만 준 손님(번호 없음)
      menu: (lastCalc.items || []).map((i) => `${i.name} ${i.servings}`).join(', '),
      region: lastCalc.region || '',
      note: '손님이 접수 뒤 견적을 바꿈(챗봇이 바뀐 견적으로 자동 전달)',
      isUpdate: true,
      ...(changeSaid ? { changes: cleanLeadValue(`손님 말 그대로: ${lastUserText}`, 200) } : {}),
    };
    const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs, history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
    leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
    meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields, ...(out.sameAsSent ? { duplicate: true } : {}) });
    meta.lead = true;
    if (out.delivery && !out.sameAsSent) leadKind = leadKind || out.kind || (changeSaid ? 'change' : 'update');
  }
  // 접수 뒤 손님이 시간·날짜·장소 등을 바꿔 달라고 했는데(금액은 그대로) 모델이 다시 전달하지 않았으면 서버가 손님 말 그대로 전달 — 담당자가 변경을 모르는 일 막기(12-01)
  const sendFollowup = followup && (own.phones.length || own.emails.length);
  if (!meta.lead && (sendFollowup || (!resent && (changeSaid || progressSaid)))) {
    const input = {
      contactName: followup && (!leadBefore || retryAsNew) ? '미기재' : '(앞 접수와 같은 손님)',
      phone: own.phones.length ? own.phones[own.phones.length - 1] : '',
      email: own.emails[0] || '',
      ...(changeSaid ? { changes: cleanLeadValue(`손님 말 그대로: ${lastUserText}`, 200) } : {}),
      isUpdate: followup ? leadBefore && !retryAsNew : true,
    };
    const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: comparing ? [] : calcs, history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inState.snap, lastUserText, alertPending, followup, previousQuoteStatus: inState.quote });
    if (out.delivery) leadDeliveries.push(out.delivery);
    if (out.snap) meta.leadSnap = out.snap;
    if (out.followupReceipt) meta.followupReceipt = out.followupReceipt;
    const boardHasFollowup = receiptOk(followup?.receipt?.board);
    meta.tools.push({ name: 'submit_lead', input: boardHasFollowup ? {} : input, status: out.status, auto: true, delivery: out.delivery, fields: boardHasFollowup ? null : out.fields, ...(out.sameAsSent || boardHasFollowup ? { duplicate: true } : {}) });
    meta.lead = true;
    if (out.delivery && !out.sameAsSent) leadKind = leadKind || out.kind || (changeSaid ? 'change' : 'update');
  }
  // 접수 뒤 손님이 우유 음료를 묻기만 하고(앞 말) 이번 말에서 바꾸겠다·말겠다가 없으면 문의로 한 번 전달(12-02 사용자 결정 — 별말 없으면 담당자에게)
  { const ma = leadBefore && !meta.lead && !resent ? milkAskPending(allUserTexts) : null;
    if (ma && ma.next) {
      const input = {
        contactName: '(앞 접수와 같은 손님)',
        phone: own.phones.length ? own.phones[own.phones.length - 1] : '',
        email: own.emails[0] || '',
        note: `손님이 우유 음료(${ma.word})를 물었고 그 뒤 바꿀지 말하지 않음 — 담당자 확인(실속→간편, 간편→베이직 가격, 베이직·클래식은 운영 매니저 확인)`,
        isUpdate: true,
      };
      const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
      const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
      leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
      meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
      meta.lead = true; meta.milkAskLead = true;
      leadKind = leadKind || 'update';
    } }
  // 접수 뒤 손님의 전기 답이 바뀌었는데(있음 → 모름 등) 전달이 없으면 서버가 바뀐 값으로 전달(이슈 #113: "전기 아직 모르겠어요"에 변경 알림이 없던 일)
  const prevPower = inState.cond && inState.cond.power;
  if (leadBefore && !meta.lead && !resent && prevPower && powerState && powerState !== prevPower && /전기|220\s?V|콘센트/.test(lastUserText)) {
    const PL = { yes: '있음', no: '없음(자가발전기 필요)', unknown: '미정(손님 확인 중)' };
    const input = {
      contactName: '(앞 접수와 같은 손님)',
      phone: own.phones.length ? own.phones[own.phones.length - 1] : '',
      email: own.emails[0] || '',
      changes: `전기: ${PL[prevPower]} → ${PL[powerState]}`,
      note: powerState === 'no' ? '전기 없음이면 자가발전기 비용이 붙어 견적이 달라질 수 있음 — 담당자 확인' : '',
      isUpdate: true,
    };
    const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
    leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
    meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
    meta.lead = true; meta.powerChangeLead = true;
    leadKind = leadKind || 'change';
  }
  // 손님이 번호·이메일을 줬는데 모델이 접수(submit_lead)를 빠뜨렸으면 서버가 대신 접수 — 접수 손실 막기
  // (회귀 재생 11-26: 번호를 받고 견적만 보여 준 뒤, 다음 답에서 도구 없이 "접수해 두었어요"라고 함)
  // 남의 번호로 말한 것만 있으면 대신 접수하지 않음(손님 연락처가 아님 — 11-27)
  // 앞 접수의 담당자 알림이 실패했는데 이번에도 아무 접수가 없으면 서버가 다시 보냄(테스터 G18)
  if ((!leadBefore || alertPending) && !meta.lead && (own.phones.length || own.emails.length) && !(minBlock && !/전화|통화|연락\s?(주|부탁|해\s?주|바랍)|콜\s?(백|주)/.test(lastUserText))) {   // 최소 미달이 풀리기 전에는 서버가 대신 접수하지 않음(이슈 #85), 손님이 연락을 분명히 요청하면 예외
    const phones = own.phones;
    const input = {
      contactName: '미기재',
      phone: phones.length ? phones[phones.length - 1] : '',
      email: own.emails[0] || '',
      menu: lastCalc ? (lastCalc.items || []).map((i) => `${i.name} ${i.servings}`).join(', ') : '',
      region: lastCalc ? lastCalc.region || '' : '',
      note: alertPending ? '앞 접수 때 담당자 알림 전달이 실패해 서버가 다시 보냄 — 성함·세부 내용은 상담 기록에서 확인' : '챗봇이 접수를 빠뜨려 서버가 대신 접수함 — 성함·세부 내용은 상담 기록에서 확인',
      isUpdate: alertPending && !retryAsNew,
    };
    if (alertPending) meta.alertRetry = true;
    const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: comparing ? [] : calcs, history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText, alertPending, card: { shown: cardShown || cardSkipped, skipped: cardSkipped } });
    leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
    meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
    meta.lead = true;
    if (out.delivery && !out.sameAsSent) leadKind = leadKind || out.kind || (input.isUpdate ? 'update' : 'new');
  }
  // 12-15 실무 요청 — 카드·연락처 정리 처리가 끝난 뒤에 붙임(앞 단계가 연락처 문장을 지우므로)
  // ① 접수 직전 마지막 멘트: 실제 금액·견적을 담당자 확인으로 넘기는 답이면 조건 추가 질문이 없을 때 그 자리에서 이 문장으로 연락처를 받음(한 대화에 한 번, 카드가 뜨는 답·최소 미달 안내 중 제외)
  //   실무 캡처: "담당자가 확인해서 금액과 함께 안내드릴게요" 뒤에 연락처 요청이 지워져 "얼마예요"가 두 번 더 오감. 성함 없이 번호만 받아도 접수는 그대로
  const noContact = !meta.lead && !own.phones.length && !own.emails.length;
  const badNow = noContact && !english && badPhonesIn(lastUserText).length > 0;   // 이번 말에 검사에 걸린 번호 — 마지막 멘트 대신 다시 받기 한 문장만(PR #310 검수: 두 요청이 한 답에 겹침)
  const handoff = shouldCloseForQuote({ lastUserText, reply, calcs, tools: meta.tools,
    waiting: Boolean(meta.condReask?.length || (inState.quote === 'wait' && !okNow)) });
  const closingSaid = messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(CONTACT_CLOSING));
  if (!english && noContact && !leadBefore && !badNow && !card && !cardSkipped && !minBlock && handoff && !closingSaid) {
    reply = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn) && !/성함|회사명|상호/.test(sn)).join(' ').trim() || null))
      .filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    reply += '\n\n' + CONTACT_CLOSING;
    meta.contactClosing = true;
  }
  // ② 손님이 남긴 번호가 1차 검사(자릿수·같은 숫자 반복·연속 숫자)에 걸렸으면 접수하지 않고 다시 받음
  if (badNow && !/(연락처|번호)[^.?!\n]{0,20}다시|다시[^.?!\n]{0,20}(연락처|번호)/.test(reply)) {   // 모델이 이미 번호를 다시 물었을 때만 생략('담당자가 다시 확인'은 해당 없음)
    reply += '\n\n' + PHONE_RECHECK;
    meta.phoneRecheck = true;
  }
  return { card, reply, leadKind };
}

module.exports = { cardAndFollowups, shouldCloseForQuote };
