// src/chat/reply-finish.js — 답 마무리 보정(접수 표시 줄·전달 상태, 성함 한 번만, 음료 가짓수 확인, 요일·주소 예시, 금액 변동·전기 기준·장소 고지·트럭 배치 줄, 현수막 예시 사진)
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { VENUE_NOTICE_EN_FULL, VENUE_NOTICE_EN_SHORT } = require('../knowledge/knowledge.js');
const { VENUE_NOTICE_FULL, VENUE_NOTICE_SHORT } = require('../quote/quote-calc.js');
const { withUrgentEventGuidance } = require('../utils/urgent-event.js');
const { LEAD_MARK_ANY, LEAD_MARKS, leadState, fixDeliveredClaim, leadMark, DELIVERED_CLAIM, endsWithLeadMark, URGENT_CONTACT, fixNoLeadReply, staffFollowup } = require('./lead-marks.js');
const { drinkRequest } = require('./request-parsers.js');
const { cleanLeadValue, fixWeekdays, fixHanjaGlitch } = require('./text-fixes.js');
const { amounts } = require('../notification/quote-spec.js');
const { getMenuData } = require('../menu/menu-source.js');
const { SITE_MARK, SITE_LINE } = require('./site-checks.js');
const { BANNER_EX_MARK, stripBannerEx, BANNER_EX_BLOCK, bannerGuide, sideFreeFrom } = require('./banner-examples.js');
const { stripCasePhotos, indoorCaseFor, brandCaseFor, dropNoMaterial, dropPhotoPointers, BRANDING_CASE_MARK, STANBY_CASE_MARK, WRAP_CASE_MARK } = require('./case-photos.js');
const { withQuoteDetails, quoteRedisplay } = require('./quote-reply.js');
const { withGasNotice } = require('./gas-policy.js');
const { CARD_LINE, RANGE_LINE } = require('./contact-card.js');
const DATE_GATED = new RegExp([
  /(?:날짜|일정|시간|시각)[^.!?\n]{0,30}(?:정해지면|정해지시면|알려\s?주시면|알아야|나오면)[^.!?\n]{0,20}(?:견적(?:을|은|\s?금액)|금액(?:을|은|도)?)[^.!?\n]{0,25}(?:정리|안내|계산|알려|드릴|수\s?있)/.source,
  /(?:견적\s?금액|금액(?:\s?안내)?)(?:은|는|도)?[^.!?\n]{0,30}(?:날짜|일정|시간|시각)[^.!?\n]{0,30}(?:정해지면|정해지시면|알려\s?주시면|알려\s?주셔야|알아야|나오면)[^.!?\n]{0,20}(?:정리|안내|계산|확정|알려|드릴|수\s?있)/.source].join('|'));
const ASK_TOPICS = /목적|장소|위치|제품|설비|집기|브랜드|일정|일자|날짜|기간|purpose|venue|product|equipment/gi;
const ASKING = /[?？]|주시겠어요|주세요|주시면|알려|말씀/;
function askTopics(sen) { return new Set((String(sen).match(ASK_TOPICS) || []).map((t) => t.toLowerCase())); }
// 직전 봇 답들(최근 3개)에서 물은 주제를 2개 이상 다시 묻는 질문 덩어리는 뺌(한 번 물었으면 손님이 답할 때까지 다시 묻지 않음).
// 번호 목록("1. 브랜드명 2. 홍보하실 제품")은 문단 단위로 봄 — 실제 모델 재회귀 D에서 문장 단위로는 목록 질문이 걸리지 않음. 금액 안내가 든 문단은 남김
function dropRepeatedAsk(text, messages) {
  const prevs = [...(messages || [])].filter((m) => m && m.role === 'assistant' && typeof m.content === 'string').slice(-3);
  if (!prevs.length) return text;
  const paras = (t) => String(t).split(/\n\s*\n/);
  const prevAsk = new Set();
  prevs.forEach((m) => paras(m.content).filter((p) => ASKING.test(p)).forEach((p) => askTopics(p).forEach((t) => prevAsk.add(t))));
  if (prevAsk.size < 2) return text;
  const repeat = (chunk) => { const tp = [...askTopics(chunk)]; return ASKING.test(chunk) && !/\d[\d,]*\s?(?:원|만\s?원)/.test(chunk) && tp.filter((t) => prevAsk.has(t)).length >= 2 && tp.every((t) => prevAsk.has(t)); };
  // 문단 통째 판정은 번호·글머리 목록 질문 묶음에만(문장으로 이어진 문단은 문장 단위 — 같은 문단의 새 질문 "전기는 되나요?"가 지워지던 일, 독립 검수)
  const listy = (p) => /^\s*(?:\d+[.)]|[-•·])\s*\S/m.test(p);
  const out = paras(text).filter((p) => !(listy(p) && repeat(p))).map((p) => p.split('\n').map((line) => line.split(/(?<=[.!?？])\s+/).filter((sen) => !repeat(sen)).join(' ')).join('\n').trim()).filter(Boolean);
  return out.join('\n\n').trim() || text;
}
function dropDateGatedQuote(text) {
  return String(text).split('\n').map((line) => line.split(/(?<=[.!?])\s+/).filter((sen) => !DATE_GATED.test(sen)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 접수·자동 전달까지 끝난 뒤 손님에게 보낼 답(reply)을 마지막으로 다듬고, 접수했으면 실제 전달 상태(lstate)대로 표시 줄을 붙인다.
// 걸린 보정은 meta에 표시. 바깥으로 보내는 것은 없음(메뉴판 읽기만).
async function finishReply({ allUserTexts, calcs, english, followup, hasPhone, inqType, lastUser, lastUserText, leadDeliveries, leadKind, messages, meta, powerUnknownSaid, reply, urgentDays, previousQuote }) {
  const currentFollowup = followup && !followup.retry && (leadKind || followup.receipt);
  const call = currentFollowup && followup.call && cleanLeadValue(followup.call, 2000);
  const requestOnly = currentFollowup && !staffFollowup(lastUserText).eventText;
  if (requestOnly) {
    const range = previousQuote?.range;
    reply = english ? [
      call && `I noted your callback request (“${call}”).`,
      call && range && `Your serving time is still ${range}.`,
      followup.banner && 'I noted your requested banner wording.',
    ].filter(Boolean).join('\n') : [
      call && `통화 요청을 확인했어요. “${call}”라고 남겨 주셨어요.`,
      call && range && `기존 배식 시간은 ${range} 그대로예요.`,
      followup.banner && (followup.bannerChange ? '현수막 문구 변경 요청을 확인했어요.'
        : leadKind && leadState(leadDeliveries) === 'delivered' ? '현수막 문구를 담당자에게 전달했어요.' : '현수막 문구를 확인했어요.'),
      followup.banner && previousQuote?.sub && '기존 견적 금액은 그대로예요.',
    ].filter(Boolean).join('\n');
  } else if (call) {
    const serving = calcs.at(-1)?.serveTime || previousQuote?.range;
    if (serving) reply = reply.replace(/((?:배식|serving)[^.!?\n]{0,24}?)(\d{1,2}:\d{2}\s*[~～–-]\s*\d{1,2}:\d{2})/gi, (_line, label) => label + serving);
    if (!reply.includes(call)) reply += english ? `\n\nI noted your callback request (“${call}”).` : `\n\n통화 요청도 확인했어요. “${call}”라고 남겨 주셨어요.`;
  }
  // 접수 뒤 시작 시각만 바꾼 변경: 손님 답에도 바뀐 배식 시간 범위(기본 3시간 기준)를 한 줄로 알림 — 끝 시각이 이미 보이면 덧붙이지 않음
  {
    const lt = meta.tools.findLast((t) => t.name === 'submit_lead' && !t.duplicate && /~/.test(t.input?.serveTime || '')
      && (t.input.serveTimeBasis === 'default3h' || t.input.isUpdate && previousQuote?.range && t.input.serveTime !== previousQuote.range));
    if (lt) {
      const range = lt.input.serveTime;
      if (!reply.includes(range)) {
        const defaults = lt.input.serveTimeBasis === 'default3h';
        reply += '\n\n' + (english ? `Requested serving time: ${range}${defaults ? ' (end time based on the standard 3 hours — tell us if it differs)' : ''}.`
          : defaults ? `변경 요청하신 배식 시간: ${range} (끝 시각은 기본 제공 3시간 기준이에요. 다르면 말씀해 주세요.)` : `변경 요청하신 배식 시간은 ${range}예요.`);
        meta.changeTimeGuard = true;
      }
    }
  }
  // 한국어로 돌아온 손님에게 앞 턴의 영어 장소 안내를 그대로 다시 쓰는 일(Haiku 회귀 1턴) → 정해 둔 한국어 원문으로 바꿈
  if (!english) reply = fixHanjaGlitch(reply);   // 모델 출력의 '金액'·'금額'만 '금액'으로(#306)
  if (!english) reply = reply.split(VENUE_NOTICE_EN_FULL).join(VENUE_NOTICE_FULL).split(VENUE_NOTICE_EN_SHORT).join(VENUE_NOTICE_SHORT);
  // v11: 날짜·시간을 몰라도 예상 금액은 나옴 — "날짜와 시간이 정해지면 견적을 정리해 드릴게요"처럼 금액이 조건에 달린 것처럼 말한 문장은 뺌(지시만으로는 실제 모델 회귀 V5에서 남음)
  if (!english && inqType !== 'rental_event') reply = dropDateGatedQuote(reply);   // 렌탈은 월별 단가가 있어 날짜에 따라 금액이 달라지는 안내가 맞음(독립 검수)
  // v11 D: 행사·기업 렌탈 상담에서 앞 답에 이미 물은 '목적·장소·제품·설비' 질문 묶음을 매 답마다 다시 붙이던 일 — 지시만으로는 실제 모델에서 반복됨
  if (inqType === 'rental_event') reply = dropRepeatedAsk(reply, messages);
  const redisplay = !calcs.length && inqType === 'catering' && quoteRedisplay(reply, previousQuote, messages, lastUserText);
  reply = withQuoteDetails(reply, redisplay ? [redisplay] : calcs, english, lastUserText);
  if (redisplay) reply = (english ? 'Based on the previous calculation.' : '아래는 직전 계산 기준이에요.') + '\n\n' + reply;
  if (urgentDays !== null) reply = withUrgentEventGuidance(reply, english);
  // 이번 요청에서 접수했으면 답 끝에 정해진 접수 표시 줄(다음 턴의 '이미 접수됨' 판단 근거 + 손님에게도 분명히)
  reply = reply.replace(LEAD_MARK_ANY, '').replace(/\n{3,}/g, '\n\n').trim();   // 표시 줄은 서버만 붙임
  // 모델이 쓴 "✅ 접수가 완료됐어요" 같은 줄은 ✅만 빼고 글은 남김 — 접수 표시(✅)는 서버 줄 하나만(운영 시험 11-23: ✅ 줄 두 개)
  reply = reply.replace(/^([ \t]*)✅\s*/gm, '$1');
  // 모델이 접수 표시 문장을 그대로 썼으면(✅만 빠진 같은 문장) 줄째 뺌 — 서버 줄과 같은 문장이 두 번 보이던 일(FC-FS-05)
  const markTexts = LEAD_MARKS.map((t) => t.replace(/^✅\s*/, ''));
  // 모델이 표시 줄을 흉내 낸 줄("변경 요청 접수 완료 — 담당자에게 전달됐어요")도 뺌 — 서버 줄과 같은 뜻이 두 줄로 보이던 일(12-01 테스터)
  reply = reply.split('\n').filter((l) => { const b = l.replace(/^[\s*_\-•·>✅]+/, '').replace(/[\s*_]+$/, ''); return !markTexts.includes(b) && !/^[^.?!\n]{0,20}(접수|전달)\s?완료\s*[—–·-]/.test(b); /* "견적 변경 접수 완료 — …"처럼 모양이 조금 다른 흉내 줄도(4차 검수 TC-03: 완료 표시 2개) */ }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // 접수 표시 줄이 붙는 답이면 "상담 신청이 접수되었습니다." 같은 접수 확인 한 줄도 뺌 — 같은 뜻이 두 줄로 보이던 일(테스터 G10-107-PWR)
  if (leadKind) reply = reply.split('\n').filter((l) => !/^\s*((상담|견적)\s?(신청|요청|문의)?\s?(이|가)?\s?)?(접수|전달)(가|이)?\s?(완료\s?)?(되었습니다|됐습니다|됐어요|되었어요|했습니다|했어요)[.!]?\s*$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // 접수 표시는 실제 상태대로: 알림이 갔으면 "전달됐어요", 알림은 실패했지만 시트에 남았으면 "확인 후 연락", 시트도 안 됐으면 아래에서 상담 기록 저장 결과로 정함
  const lstate = leadKind ? leadState(leadDeliveries) : null;
  // 위 장치들이 문장을 빼다 답이 통째로 비는 일 막기(예: 모델 답이 연락처 요청 한 문장뿐 — 11-27 시험에서 빈 답이 나감)
  if (!reply.trim()) {
    reply = hasPhone ? (english ? 'Got it. Is there anything else you would like to add or change?' : '확인했어요. 더 알려 주실 내용이나 바꿀 부분이 있으면 말씀해 주세요.')
      : (english ? 'Got it. Please leave a phone number or email where we can send the quote.' : '확인했어요. 견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 남겨 주시겠어요?');
    meta.emptyReplyGuard = true;
  }
  if (leadKind && meta.tools.some((t) => t.name === 'submit_lead' && /^(submitted|received)$/.test(t.status) && !t.duplicate)) {
    const REASK = /(번호|연락처|이메일)[^.?!\n]{0,40}(빠진|틀린|맞지\s?않|다시\s?(한\s?번\s?)?(알려|확인|적어|남겨)|확인해\s?주시)|한\s?자리[^.?!\n]{0,10}빠진/;
    // 재요청 문장 바로 뒤의 "다시 알려 주시겠어요?"처럼 번호라는 말 없이 다시 묻는 질문도 함께 뺌
    const AGAIN = /다시\s?(한\s?번\s?)?(알려|확인|적어|남겨)|확인\s?부탁/;
    const cut = reply.split('\n').map((l) => { if (!REASK.test(l)) return l; let drop = false; return l.split(/(?<=[.?!])\s+/).filter((sn) => { if (REASK.test(sn)) { drop = true; return false; } if (drop && AGAIN.test(sn)) return false; drop = false; return true; }).join(' ').trim() || null; }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (cut !== reply) { reply = cut || reply; meta.reaskAfterLeadGuard = true; }
  }
  // 성함·회사명은 한 대화에 한 번만 물음 — 이미 물었으면(손님이 답하지 않았어도) 다시 묻는 문장을 뺌(3차 검수 #113·#87: 접수·변경 뒤마다 반복)
  {
    const NAME_ASK = /(성함|회사명|담당자\s?(분\s?)?(이름|성함)|이름\s?\(|이름을?\s?(알려|남겨))[^.?!\n]{0,60}(남겨|알려|주시|주세요|부탁|적어)/;
    const askedName = messages.some((m) => m.role === 'assistant' && NAME_ASK.test(String(m.content || '')));
    if (askedName && NAME_ASK.test(reply)) {
      const cutN = reply.split('\n').map((l) => (!NAME_ASK.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !NAME_ASK.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (cutN) { reply = cutN; meta.nameAskOnce = true; }
    }
  }
  // 이번 말에서 가짓수와 적은 음료 수가 어긋나면 손님에게 한 번 확인(이슈 #87 완료 기준 "불명확하면 확인 질문" — 테스터 G10-112E: 알림에만 표시되고 손님에게는 묻지 않음)
  {
    const dq = drinkRequest(allUserTexts);
    if (!english && dq && dq.mismatch && dq.said === String((lastUser && lastUser.content) || '') && !/(가짓수|몇\s?(가지|종))[^.?!\n]{0,40}\?|\d+\s?(가지|종)[^.?!\n]{0,30}(맞으|할까요|확인해\s?주)/.test(reply)) {   // "가짓수라 금액을…"처럼 묻지 않고 말만 한 답은 건너뛰지 않음(테스터 G12-112E)
      reply += `\n\n음료를 ${dq.count}종으로 말씀하셨는데 적어 주신 음료는 ${dq.names.length}가지(${dq.names.join(', ')})예요. ${dq.count > dq.names.length ? '나머지 음료도 알려 주시겠어요, 아니면 이 ' + dq.names.length + '가지로 할까요?' : '어떤 ' + dq.count + '가지로 할지 알려 주시겠어요?'}`;
      meta.drinkMismatchAsk = true;
    }
  }
  { const fixedW = fixWeekdays(reply); if (fixedW !== reply) { reply = fixedW; meta.weekdayGuard = true; } }
  // 대략 금액(approx)에 이미 "대략"이 있어 "대략 금액은 **대략 95만 원**"으로 겹치던 일(12-03 테스터) — 앞의 "대략"만 뺌
  { const fx = reply.replace(/대략(?:적인)?\s?(금액|가격|견적)(은|는)\s?(\**)(?=대략\s?\d)/g, '$1$2 $3'); if (fx !== reply) { reply = fx; meta.approxDup = true; } }
  // 주소를 묻는 예시에 손님 장소 이름과 글자만 비슷한 다른 지역을 쓰면 예시를 뺌(5차 검수: 강남대학교 손님에게 "예: 서울 강남구 …")
  {
    const ua = allUserTexts.join(' ');
    const fixedA = reply.split('\n').map((l) => (!/주소|위치/.test(l) ? l : l.replace(/\s?\((?:예|예시)\s?[:：)]?\s?([^)\n]{2,60})\)/g, (all, ex) => {
      const bad = [...ex.matchAll(/([가-힣]{2,4})(구|시|군|동)(?![가-힣])/g)].some((m) => !ua.includes(m[0]) && new RegExp(m[1] + '(?!' + m[2] + ')[가-힣]').test(ua));
      return bad ? '' : all;
    }))).join('\n');
    if (fixedA !== reply) { reply = fixedA; meta.addrExampleGuard = true; }
  }
  // 고객 안내 문구(4차 검수 P2)
  {
    const okLast = [...calcs].reverse().find((c) => c && c.status === 'ok');
    // ① 금액이 바뀌었는데 "견적은 그대로"라고 한 문장 → 실제 바뀐 금액으로(TC-04: 좌우 맞춤 취소로 1,460,000 → 1,420,000인데 '그대로')
    const prevTotals = []; for (const m of messages) if (m.role === 'assistant') for (const l of String(m.content || '').split('\n')) if (/\*\*(합계|Total)/.test(l)) prevTotals.push(amounts(l.replace(/\(.*$/, ''))[0]);
    const prevT = prevTotals.filter(Boolean).pop();
    if (okLast && prevT && okLast.subtotal !== prevT && !okLast._gate) {
      const SAME = /(금액|견적|합계)[^.?!\n]{0,20}(그대로|변동\s?없|변함\s?없|바뀌지\s?않)/;
      if (SAME.test(reply)) {
        const won = (n) => Math.round(n).toLocaleString('ko-KR');
        reply = reply.split('\n').map((l) => (!SAME.test(l) ? l : l.split(/(?<=[.?!])\s+/).map((sn) => (SAME.test(sn) ? `합계가 ${won(prevT)}원에서 ${won(okLast.subtotal)}원으로 바뀌었어요.` : sn)).join(' '))).join('\n');
        meta.amountSameGuard = true;
      }
    }
    // ② 전기 미정이면 계산 기준을 한 번 밝힘(TC-04: '전기 사용 가능 기준' 표현이 불분명)
    const genFee = ((await getMenuData()).fees || {}).gen;
    if (okLast && powerUnknownSaid && !okLast._gate && /\*\*(합계|Total)/.test(reply) && !/확인 전이라|연결 가능 기준/.test(reply)
      && !messages.some((m) => m.role === 'assistant' && /전기는 확인 전이라/.test(String(m.content || '')))) {
      reply += `\n\n※ 전기는 확인 전이라 220V 연결 가능 기준으로 계산했어요.${genFee ? ` 연결이 안 되면 자가발전기 ${Math.round(genFee).toLocaleString('ko-KR')}원이 더해져요.` : ''}`;
      meta.powerBasisNote = true;
    }
    // ③ 짧은 장소 고지는 한 대화에 한 번만(필수 고지인 장소 미정·허가 필요의 긴 고지는 그대로) — TC-04 반복 고지
    const VN1 = VENUE_NOTICE_SHORT.split('.')[0];   // 첫 문장으로 봄(모델이 고지를 잘라 쓰는 경우도)
    if (reply.includes(VN1) && messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(VN1))) {
      reply = reply.split('\n').filter((l) => !l.includes(VN1)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      meta.venueOnce = true;
    }
    // ④ 트럭 배치 조건(이슈 #136): 첫 항목별 견적에 한 번 — 규격(약)·평평한 공간·경사·진입 높이 확인. 실내 행사는 실내 체크리스트를 모델이 물음
    if (!english && /\*\*(합계|Total)/.test(reply) && !reply.includes(SITE_MARK) && !messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(SITE_MARK))) {
      reply += '\n\n' + SITE_LINE; meta.siteLine = true;
    }
  }
  let brandBlock = '';   // 렌탈 말 없이 단독으로 물은 브랜딩 위치·스탠바이미 사진 — 현수막 안내 글 뒤에 붙임(#257 GPT 검수 57376f8: 위치 사진과 현수막 안내 분리)
  // 실내부스 진행 사례 사진(이슈 #134): 실내부스 비용이 들어간 견적을 처음 보여 줄 때 한 번, 손님이 실내 사례·사진을 보여 달라고 할 때. 모델이 쓴 사진 줄은 뺌
  {
    const stripped = stripCasePhotos(reply);
    if (stripped !== reply) { reply = stripped; meta.casePhotoStrip = true; }
    const ok = (calcs || []).filter((c) => c && c.status === 'ok').pop();
    const booth = !!(ok && Number((ok.costs || {}).실내부스) > 0);
    const prevBot = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));
    const block = inqType === 'catering' && !english ? indoorCaseFor({ lastText: lastUserText, prevBot, indoorSaid: booth }) : '';
    // 사진을 붙이면 '위에 있는 사진'(#257 P3)과, 붙인 사진과 어긋나는 '사진이 없어요'만 뺌(그 밖의 안내는 그대로)
    if (block) { reply = dropNoMaterial(dropPhotoPointers(reply), block) + '\n\n' + block; meta.indoorCase = true; }
    // 렌탈 말 없이 단독으로 브랜딩 위치·스탠바이미 사진을 물어도 같은 사진(#257 GPT HOLD S3·S4)
    brandBlock = inqType === 'catering' && !english ? brandCaseFor({ lastText: lastUserText }) : '';
    if (brandBlock) {
      reply = reply.replace(/\n*!\[[^\]]*\]\((?:\/images\/banners)?\/banner-guide-chat\.jpg\)/g, '').trim();   // 위치 안내 그림은 블록에 들어가니 한 번만
      reply = dropNoMaterial(dropPhotoPointers(reply, true), brandBlock);
      if (brandBlock.includes(BRANDING_CASE_MARK)) meta.brandingCase = true;
      if (brandBlock.includes(STANBY_CASE_MARK)) meta.standbyCase = true;
      if (brandBlock.includes(WRAP_CASE_MARK)) meta.wrapCase = true;
    }
  }
  const brandLoc = brandBlock.includes(BRANDING_CASE_MARK);
  // 현수막 적용 예시 사진(이슈 #88): 서버가 붙이는 시점을 정함 — 처음 항목별 견적을 보여 줄 때 한 번, 손님이 현수막 디자인·종류를 물을 때.
  // 이미 보여 준 대화에서 수량·시간만 바꾸면 다시 붙이지 않음(모델이 붙였어도 뺌). 케이터링 상담만, 한국어 손님만
  {
    const hadEx = messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(BANNER_EX_MARK));
    // 손님이 예시·디자인을 보여 달라거나 묻는 말일 때만(3차 검수: "좌우는 기본 디자인으로 할게요"·"맞춤 현수막 취소" 같은 선택하는 말에도 사진 4장이 다시 붙음)
    const SHOW = /보여|볼\s?수|예시|샘플|사진|시안|어떻게\s?(생|나와|붙|보여)|어떤\s?(거|것|모양|디자인|느낌)|무슨\s?디자인|디자인[은는이가]?\s?(뭐|어떤|어때)|종류[는가]?\s?(뭐|어떤|있)|\?/;
    const CHOICE = /(으로|로)\s?(할게|해\s?주|갈게|하겠|부탁|진행|바꿔|변경)|빼\s?(주|줘|고|요)|취소|안\s?(해|할|만들)|필요\s?없|괜찮아요|됐어요/;
    const asked = /현수막|배너|banner/i.test(lastUserText) && SHOW.test(lastUserText) && !CHOICE.test(lastUserText);
    const firstQuote = /\*\*(합계|Total)/.test(reply) && !messages.some((m) => m.role === 'assistant' && /\*\*(합계|Total)/.test(String(m.content || '')));
    const stripped = stripBannerEx(reply);
    if (stripped !== reply) { reply = stripped; meta.bannerExStrip = true; }
    if (inqType === 'catering' && !english && (asked || (firstQuote && !hadEx))) {
      reply = reply.replace(/\n*!\[[^\]]*\]\((?:\/images\/banners)?\/banner-guide-chat\.jpg\)/g, '');   // 처음 견적에는 위치 그림 대신 적용 예시(겹쳐 보이지 않게)
      // 손님이 현수막을 물으면 무료 제공 / 추가 제작 / 견적서 발행 정보로 나눈 안내를 사진 위에(12-02 챗봇 강화). 무료 여부는 실제 견적 결과대로 — 브랜딩 위치 사진을 붙일 때도 그대로
      if (asked) {
        const free = sideFreeFrom(calcs, messages);
        reply = reply.split('\n').filter((l) => !/^상단·중앙 현수막은 기본으로 들어가요\(서비스\)\.?$/.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        reply += '\n\n' + bannerGuide({ print: ((await getMenuData()).fees || {}).print, free, askInfo: !leadKind && !/연락처|성함/.test(reply) });   // 이미 연락처를 묻는 답(연락처 카드 단계)이면 발행 정보 칸은 빼서 두 번 묻지 않게
        meta.bannerGuide = free === null ? 'no_quote' : free ? 'free' : 'paid';
      }
      // 위치 사진을 붙이는 답에는 디자인 예시 사진(4장)만 생략 — 위치 그림과 겹쳐 보이지 않게(GPT 검수 57376f8). 처음 견적이면 다음 견적 때 예시가 나감
      if (!brandLoc) { reply = dropNoMaterial(dropPhotoPointers(reply), BANNER_EX_BLOCK) + '\n\n' + BANNER_EX_BLOCK; meta.bannerEx = asked ? 'asked' : 'first_quote'; }
    }
  }
  if (brandBlock) reply = reply + '\n\n' + brandBlock;
  if (leadKind && lstate !== 'delivered' && !english) { const fx = fixDeliveredClaim(reply); if (fx !== reply) { reply = fx; meta.deliveredClaimGuard = true; } }   // 알림이 안 갔는데 모델이 '담당자에게 전달했어요'라고 쓴 문장(5차 검수: 실제 전달 여부와 손님 답 일치)
  // 이번 답에서 접수(알림)를 하지 않았는데 모델이 "담당자에게 전달했어요"라고 씀 — 실제로 간 알림이 없으므로 그 문장을 뺌(6차 검수: 급건 현수막 문의에 '전달했어요'만 있고 알림 없음)
  if (!leadKind && !english && new RegExp(DELIVERED_CLAIM.source).test(reply)) {
    const claim = new RegExp(DELIVERED_CLAIM.source);
    reply = reply.split('\n').map((l) => l.split(/(?<=[.!?])\s+/).filter((s) => !claim.test(s) && !/^(?:담당자가\s?)?확인\s?(?:후|하고|해서)\s?연락/.test(s.trim())).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    meta.deliveredClaimGuard = 'no_lead';
  }
  // 접수가 한 번도 없는 대화: 미래형·다른 표현의 전달·접수·기록 약속도 빼고, 급한 연락 요청이면 대표번호·연락처 안내를 꼭 붙임(12-03 테스터)
  if (!leadKind && !english && !messages.some((m) => m.role === 'assistant' && endsWithLeadMark(m.content))) {
    const fx = fixNoLeadReply(reply, { urgent: URGENT_CONTACT.test(lastUserText), hasContact: hasPhone });
    if (fx.changed) { reply = fx.reply; meta.deliveredClaimGuard = 'no_lead_promise'; }
  }
  reply = withGasNotice(reply, allUserTexts, english, [CARD_LINE, RANGE_LINE].map(x=>english?x.en:x.ko).find(t=>reply.endsWith(t)) || '');
  if (leadKind) reply += '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
  if (lstate) meta.leadState = lstate;
  return { lstate, reply };
}

module.exports = { finishReply, dropDateGatedQuote, dropRepeatedAsk };
