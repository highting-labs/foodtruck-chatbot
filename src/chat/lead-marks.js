// src/chat/lead-marks.js — 접수 표시 문구·전달 상태·변경 요청 판정
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)
const { PHONE_TEXT, COMPANY_PHONE_RE } = require('../config/company-contact.js');
const { createHash } = require('node:crypto');

// 접수가 실제로 된 답 끝에 서버가 붙이는 정해진 한 줄 — 화면이 답 글을 그대로 다시 보내므로 다음 턴에 이 줄로 '이미 접수됨'을 안다
// (서버는 이전 턴의 도구 호출을 받지 못함. 모델이 "접수 안 됐다"고 단정하던 일 막기)
const LEAD_MARK = { ko: '✅ 상담 접수 완료 — 담당자에게 전달됐어요', koUpdate: '✅ 추가 정보 전달 완료 — 담당자에게 전달됐어요', koChange: '✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요', en: '✅ Your request has been sent to our staff.' };
// 담당자 알림(문자·슬랙)은 실패했지만 기록(구글 시트·보드 상담 기록)에는 남은 접수 — "전달됐어요"라고 하지 않음(11-27)
const LEAD_MARK_STORED = { ko: '✅ 상담 접수 완료 — 담당자가 확인 후 연락드려요', koUpdate: '✅ 추가 정보 접수 완료 — 담당자가 확인 후 연락드려요', koChange: '✅ 변경 요청 접수 완료 — 담당자가 확인 후 연락드려요', en: '✅ Your request has been received. Our staff will check and contact you.' };
// 알림도 기록도 모두 실패 — 접수됐다고 하지 않고 다시 보내 달라고 안내(다음 턴에 다시 접수할 수 있게 ✅ 표시를 붙이지 않음)
const LEAD_FAIL = { ko: `죄송해요, 지금 상담 신청이 담당자에게 전달되지 않았어요. 잠시 후 다시 보내 주시거나 대표번호 ${PHONE_TEXT}로 연락 주세요.`, en: `Sorry, your request could not be delivered just now. Please send it again in a moment or call us at ${PHONE_TEXT}.` };
// 직원 알림은 접수(또는 접수 여부 불명)됐는데 상담 기록 저장만 실패 — "전달 안 됨·다시 보내 달라"고 하면 사실과 다르고 손님이 다시 보내도 문자는 다시 안 나감(#290).
// 직원 문자는 보드 바로가기만 담고 운영엔 시트 기록이 없어, 이 접수의 연락처는 담당자가 못 볼 수 있음 → 나중에 저장된다고 약속하지 않고 대표번호 연락을 부탁.
// 담당자가 받았다고 하지 않고(문자는 사업자 접수까지만 앎), 불명이면 알림이 갔다고도 하지 않음. 접수 표시 줄도 붙이지 않음
const LEAD_SAVE_FAIL = {
  ko: `상담 신청 알림은 접수됐지만, 상담 내용을 저장하지 못해 담당자가 연락처를 확인하지 못할 수 있어요. 번거로우시겠지만 대표번호 ${PHONE_TEXT}로 연락 주세요.`,
  en: `Your request notice was accepted, but we could not save your request, so our staff may not see your contact details. Please call us at ${PHONE_TEXT}.`,
  koUnknown: `상담 신청 알림 전송 결과를 확인하지 못했고 상담 내용도 저장하지 못해, 담당자가 연락처를 확인하지 못할 수 있어요. 번거로우시겠지만 대표번호 ${PHONE_TEXT}로 연락 주세요.`,
  enUnknown: `We could not confirm that your request notice was sent, and we could not save your request, so our staff may not see your contact details. Please call us at ${PHONE_TEXT}.`,
};
// 앞선 접수의 상담 기록이 아직 저장되지 않은(장부 nb) 대화의 다음 답들: 모델이 대표번호 안내를 빠뜨려도 서버가 붙임(#291 회귀 D1)
const LEAD_SAVE_PENDING = {
  ko: `앞서 남기신 상담 내용을 아직 저장하지 못해 담당자가 연락처를 확인하지 못할 수 있어요. 번거로우시겠지만 대표번호 ${PHONE_TEXT}로 연락 주세요.`,
  en: `We have not been able to save your earlier request yet, so our staff may not see your contact details. Please call us at ${PHONE_TEXT}.`,
};
/** 상담 기록 저장 실패 때 손님 안내: 직원 알림이 접수(불명 포함)됐으면 저장 실패·대표번호 안내, 아니면 전달 실패 안내. ds = 이번 요청의 접수 결과 목록 */
const leadFailReply = (lstate, english, ds = []) => {
  if (lstate !== 'delivered') return LEAD_FAIL[english ? 'en' : 'ko'];
  const unknown = ds.some((d) => d && d.alert === 'unknown');
  return LEAD_SAVE_FAIL[(english ? 'en' : 'ko') + (unknown ? 'Unknown' : '')];
};
/** 장애 알림 사유(장소 이름은 ops-alert 코드표와 맞물려 바꾸지 않음) */
const leadFailReason = (lstate) => (lstate === 'delivered' ? '직원 알림은 접수(또는 불명), 상담 기록 저장 실패 — 손님에게 대표번호 연락 안내' : '손님에게 접수 실패를 안내함');
// 직원 문자 모드는 솔라피 '발송 요청 접수'까지만 알아 "전달됐어요" 표시를 쓰지 않음 — 보드 저장 확인 뒤 "접수 완료" 표시(GPT 검수 P0-2)
const leadMark = (state, kind, english) => { const M = state === 'stored' || require('../notification/staff-notice.js').staffNoticeMode() ? LEAD_MARK_STORED : LEAD_MARK; return english ? M.en : kind === 'change' ? M.koChange : kind === 'update' ? M.koUpdate : M.ko; };
// 이번 요청의 접수들이 어디까지 갔는지: delivered(모두 알림 감) / stored(알림은 실패, 시트에는 남음) / pending(시트도 안 됨 — 상담 기록 저장 결과로 정함)
// 담당자 알림 'unknown'(솔라피 접수 여부 불명)은 다시 보내지 않도록 보낸 것으로 셈 — 보드 기록에는 unknown 그대로 남음(#264)
const leadState = (ds) => (!ds.length ? null : ds.every((d) => d.alert === 'ok' || d.alert === 'unknown') ? 'delivered' : ds.every((d) => d.alert === 'ok' || d.alert === 'unknown' || d.sheet === 'ok') ? 'stored' : 'pending');
// 판단은 챗봇 답의 '마지막 줄'이 표시 줄과 정확히 같을 때만 — 모델이 문장 안에서 인용하거나 손님이 붙여 넣은 문구로 잘못 판단하지 않게
// (예전의 "접수됐어요" 같은 문장 판단은 모델이 접수 없이 말해도 걸려서 쓰지 않음)
const LEAD_MARKS = [...Object.values(LEAD_MARK), ...Object.values(LEAD_MARK_STORED)];
const endsWithLeadMark = (s) => { const ls = String(s || '').trim().split('\n'); return LEAD_MARKS.includes(ls[ls.length - 1].trim()); };
// 담당자 알림까지 간 접수 표시만(알림은 실패하고 기록에만 남은 'stored' 표시는 아님) — 실패 뒤 재전송을 막지 않으려고(테스터 G18)
const endsWithSentMark = (s) => { const ls = String(s || '').trim().split('\n'); return Object.values(LEAD_MARK).includes(ls[ls.length - 1].trim()); };
const LEAD_MARK_ANY = /✅\s*(?=상담 접수 완료|추가 정보 전달 완료|추가 정보 접수 완료|변경 요청 전달 완료|변경 요청 접수 완료|Your request has been sent|Your request has been received\. Our staff will check)/g;   // 모델이 직접 쓴 표시 문구는 ✅만 뗌(문장은 살리고, 표시 줄로는 못 보이게 — 서버만 붙임)

// 담당자 알림이 실제로 가지 않았는데 모델이 "담당자에게 전달했어요"라고 쓴 부분 → 기록에 남은 사실대로(5차 검수: 실제 전달 여부와 손님 답 일치)
const DELIVERED_CLAIM = /담당자(?:님)?(?:에게|께|한테)\s?(?:바로\s?|잘\s?|모두\s?)?(?:전달|전송)(?:했|됐|드렸|되었|해\s?드렸|해\s?두었|해\s?뒀)(?:어요|습니다|어|다)?/g;
const fixDeliveredClaim = (s) => String(s).replace(DELIVERED_CLAIM, '담당자가 확인할 수 있게 접수해 두었어요');
// 접수가 한 번도 없는 대화에서 "담당자에게 전달해 드릴게요/접수해서 연락드리게 하겠습니다/전달되도록 기록해 두겠습니다/전달돼 있으니" 같은
// 전달·접수·기록 약속 — 실제로 가는 것이 없으므로 그 문장을 뺌. "연락처를 남겨 주시면 접수해 드릴게요"처럼 조건이 붙은 문장은 남김.
// (6차 검수: 과거형만 잡음 → 12-03 테스터: 급한 연락 요청에 표현을 바꿔 가며 약속, 문의 경로엔 장치가 없었음)
// "알려 드릴게요"는 가격·메뉴 안내에도 흔해 담당자에게 알리는 말일 때만
const RELAY_PROMISE = /(?:전달|전송|접수|기록|공유|확인\s?요청|담당자(?:님)?(?:에게|께|한테)\s?(?:바로\s?|우선\s?)?알려)[^.?!\n]{0,16}?(?:드릴게요|할게요|하겠습니다|겠습니다|두겠|둘게요|해\s?두었|해\s?뒀|되도록|되게|돼\s?있|되어\s?있|됐어요|됐습니다|되었습니다|했어요|했습니다|드렸어요|드렸습니다)|연락드리게\s?하겠/;
const RELAY_IF = /주시면|주신다면|남기시면|주세요|해\s?주시겠어요/;   // 연락처를 받는 조건·요청 문장은 약속이 아님
const isRelayPromise = (x) => RELAY_PROMISE.test(x) && !RELAY_IF.test(x);
const dropRelayPromise = (s) => String(s || '').split('\n').map((l) => l.split(/(?<=[.!?])\s+/).filter((x) => !isRelayPromise(x)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const RELAY_ASK = { ko: '연락처를 남겨 주시면 담당자가 확인해서 연락드릴게요.' };
// 급한 연락 요청("급해요", "담당자 연락이 안 와요") — 접수 없는 대화면 대표번호와 연락처 안내를 서버가 꼭 붙임
// "급하게 100인분 견적"처럼 견적만 급한 말은 아님 — 담당자·연락·전화 이야기가 같이 있을 때만
const URGENT_CONTACT = { test: (t) => { t = String(t || ''); return /연락\s?(?:이|을|도)?\s?(?:안|없|못)\s?(?:와|오|옴|받|줘|주)|아직\s?(?:연락|전화)\s?(?:이|을)?\s?(?:없|안)|빨리\s?(?:연락|전화)/.test(t) || (/급(?:해|하|한|히|합)/.test(t) && /담당|연락|전화|통화/.test(t)); } };
/**
 * 접수가 없는 대화의 답 정리: 전달 약속 문장을 빼고, 급한 연락 요청이면 대표번호를, 연락처가 없으면 연락처 안내를 붙인다.
 * @param {string} reply @param {{urgent:boolean, hasContact:boolean, tail?:string}} o  tail = 답 맨 끝에 그대로 둘 안내(연락처 칸 문구)
 */
function fixNoLeadReply(reply, { urgent, hasContact, tail = '' }) {
  let body = String(reply || ''), end = '';
  if (tail && body.endsWith(tail)) { end = tail; body = body.slice(0, -tail.length).trim(); }
  const before = body;
  body = dropRelayPromise(body);
  const add = [];
  if (urgent && !COMPANY_PHONE_RE.test(body + end)) add.push(`급하시면 대표번호 **${PHONE_TEXT}**로 전화 주세요.`);
  // 견적 조건(메뉴·세트·날짜 등)을 아직 묻는 답이면 연락처 안내를 붙이지 않음 — "아래를 알려 주세요" 뒤에 "연락처를 남겨 주시면"이 붙어 모순(v11)
  const collecting = !urgent && /(?:알려|골라)\s?주(?:세요|시겠어요|시면)/.test(body) && /\n\s*\d+[.)]|아래|[?？]/.test(body);
  if ((urgent || body !== before) && !hasContact && !collecting && !/연락처/.test(body + end)) add.push(RELAY_ASK.ko);
  const out = [body, add.join(' '), end].filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return { reply: out, changed: out !== String(reply || '').trim() };
}

// 접수 뒤 손님이 이미 말한 내용을 바꿔 달라는 말인지(시간·날짜·장소·메뉴·수량) — 모델이 다시 전달하지 않았을 때 서버가 대신 전달하는 판단에만 씀
const CHANGE_VERB = /변경|바꿔|바꾸|바꿀|바뀌|바뀔|수정|옮겨|옮기|옮길|미뤄|미루|미룰|당겨|당길|앞당|늦춰|늦출|로\s*해\s*주세요|으로\s*해\s*주세요/;
const CHANGE_FIELD = /시간|시각|\d{1,2}\s*시|오전|오후|날짜|일정|\d{1,2}\s*월|\d{1,2}\s*일|요일|장소|주소|위치|메뉴|음료|\d{1,2}\s*종|수량|인분|인원|\d+\s*(명|잔|개)/;
const CHANGE_EN = /\b(change|reschedul\w*|move|switch|instead|postpone|push back|bring forward)\b/i;
const FIELD_EN = /\b(time|date|day|venue|address|location|place|menu|servings?|people|guests?|cups?|\d{1,2}\s?(am|pm)|\d{1,2}:\d{2})\b/i;
// 묻기만 하는 말("메뉴 바꿀 수 있나요?", "날짜 변경도 가능한가요?", "시간 변경하면 추가 비용 있나요?")은 변경 요청이 아님 — 바꿀 값(숫자·"○○(으)로")이 없는 질문은 뺌
// ("14시에서 17시로 변경 가능할까요?"처럼 바꿀 값이 있으면 질문 모양이어도 변경 요청)
const isQuestion = (s) => /[?？]\s*$|(나요|가요|까요|ㄹ까요|을까요|는지요?|can i|could i|is it possible|how much)[\s.!~]*$/i.test(String(s || '').trim());
const hasNewValue = (s) => /\d|[가-힣]\s?(으로|로)\s/.test(String(s || ''));
// 접수 여부·연락 시점만 묻는 말(새 값 없음): 모델이 변경 접수를 다시 불러도 내용 없는 변경 문자를 보내지 않음(#298 재확인 D1-a)
// 짧은 확인 물음만(다른 정보·요청이 섞인 말은 제외 — "장소가 ○○인데 접수됐나요?"·"이메일 ○○도 전달됐나요?"는 그대로 접수, #298 재검수)
const RECEIPT_OTHER = /@|장소|주소|위치|이메일|메일|담당|이름|성함|메뉴|추가|현수막|배너|스티커|발전기|전기|인원|수량|변경|바꾸|바꿔|넣|빼|\badd\b|change|email|address/i;
const receiptQuestion = (s = '') => { s = String(s); return isQuestion(s) && !hasNewValue(s) && /접수|전달|연락|received|submitted/i.test(s) && !RECEIPT_OTHER.test(s) && s.replace(/\s/g, '').length <= 20; };
const looksLikeChange = (s) => { s = String(s || ''); if (isQuestion(s) && !hasNewValue(s)) return false; return (CHANGE_VERB.test(s) && CHANGE_FIELD.test(s)) || (CHANGE_EN.test(s) && FIELD_EN.test(s)); };
// 접수 뒤 옵션(좌·우 현수막·X배너·발전기 등)을 넣거나 빼 달라고 정한 말 — "넣으면 얼마예요?" 같은 비교 질문과 구분
const optionDecided = (s) => { s = String(s || ''); return !isQuestion(s) && /추가|넣어|빼\s?(주|줘|고)|제외|포함|할게요|해\s?주세요|\b(add|remove|include|without)\b/i.test(s); };
const DECISION = /(?:바꾸고|변경하고|추가하고|되돌리고|빼고)\s*(?:단가|가격|비용)|(?:바꿔|변경해|추가해|빼|옮겨|줄여|늘려|진행해|취소해)\s*주(?:세요|실|시고)|(?:진행|변경|추가|취소)할게요/;
const priceComparison = (s = '') => (isQuestion(s) || /얼마|알려\s*주/.test(s))
  && /얼마|단가|가격|비용|추가금|요금|부가세|\b(?:price|cost|VAT|how much)\b/i.test(s)
  && !DECISION.test(s);
const quoteInquiry = (s = '') => !DECISION.test(s) && (priceComparison(s)
  || /비교\s*(?:해|하면|할|견적)|차이[^.!?\n]*(?:얼마|무엇|뭐|알려|있나)/.test(s)
  || /견적도\s*(?:한\s*번\s*)?(?:보여|알려|뽑아|계산해)/.test(s)   // "300잔으로 계산한 견적도 보여주세요" — 기존 견적 옆에 하나 더 보는 비교(#113 v10 TC-04)
  || (isQuestion(s) && /현수막|배너/.test(s) && !/해\s*주실|변경\s*가능/.test(s)));
const cancellationRequested = (s = '') => /취소\s*(?:해\s*(?:주세|줘|주실|주시기)|부탁|요청\s*(?:드|합)|할게)|\b(?:please cancel|cancel (?:my|our|the) (?:booking|event))\b/i.test(s)
  && !/취소[^.!?\n]*(?:하지\s*말|안\s*해|하면|한다면|할\s*경우|수수료만|방법만)|(?:don't|do not) cancel/i.test(s);
const staffRequest = (s = '') => !isQuestion(s) && !/(?:여부|가능한지|알려\s*주|설명해|안내해)/.test(s)
  && /주세(?:요)?|부탁(?:해|드|합)|주시면\s*감사|\bplease\b/i.test(s);
// 통화 희망 시간과 현수막에 인쇄할 문구는 행사 일정이나 출력물 수량이 아니다.
function staffFollowup(text = '') {
  const parts = [];
  let start = 0;
  for (const m of text.matchAll(/“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]*'|[,;](?!\d)|\n|[.!?](?=\s|$)|(?<=주시고|이고|이고요)\s+/g)) {
    if (/^[“‘"']/.test(m[0])) continue;
    parts.push(text.slice(start, m.index + (/[.!?]/.test(m[0]) ? 1 : 0)).trim());
    start = m.index + m[0].length;
  }
  parts.push(text.slice(start).trim());
  const calls = [], banners = [], event = [];
  for (const part of parts.filter(Boolean)) {
    // "담당자에게 전화 받고 싶어요"·"통화 원해요"도 통화 요청(#113 v10 TC-03 — 통화 시각이 배식 일정으로 바뀌던 일)
    if (/(?:전화|통화|연락)(?:\s*(?:를|을|은|는|로|한\s*번|해|드려|가능하면))*\s*(?:주(?:세|실|시|시면)|줘|부탁|받고\s*싶|받았으면|받을\s*수\s*있|원(?:해|합))|\b(?:please (?:call|phone)|(?:can|could) you call)\b/i.test(part)
        && !/(?:전화|통화|연락)[^.!?]{0,12}(?:하지\s*말|주시지\s*말|주지\s*말)|\b(?:don't|do not) call\b/i.test(part)) calls.push(part);
    else if (/현수막|배너|출력물|\bbanner\b/i.test(part)
      && /문구|글자|글귀|텍스트|카피|\b(?:text|wording|copy)\b/i.test(part)
      && (staffRequest(part) || /(?:수정|변경|교체|바꿔)\s*(?:부탁|해\s*주실|해?\s*줘)|(?:으?로)\s*부탁[.!]?$/.test(part))) banners.push(part);
    else event.push(part);
  }
  if (!calls.length && !banners.length) return { eventText: text };
  return { eventText: event.join(' '), call: calls.join(' / '), banner: banners.join(' / ') };
}

function resolveStaffFollowup(texts, receipts = [], newContact = false) {
  const read = (text) => {
    const { call, banner, eventText } = staffFollowup(text);
    if (!call && !banner) return null;
    const normalize = (s) => s.replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();
    const key = createHash('sha256').update(JSON.stringify([normalize(call), normalize(banner), normalize(eventText)])).digest('hex').slice(0, 32);
    const bannerChange = /변경|수정|바꿔|바꾸|교체|change|replace|update/i.test(banner.replace(/“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'/g, ''));
    // 같은 요청인지는 가장 최근 전달 기록과만 비교 — A→B→A처럼 중간에 바뀐 뒤 돌아온 요청은 새 변경으로 전달(GPT 검수 #235)
    const latest = receipts.at(-1);
    return { key, call, banner, bannerChange, receipt: latest && latest.key === key ? latest : undefined };
  };
  const current = read(texts.at(-1));
  if (current) return current;
  const lastText = texts.at(-1) || '';
  if (cancellationRequested(lastText) || looksLikeChange(lastText) || proceedIntent(lastText)
    || (optionDecided(lastText) && /현수막|배너|전기|발전기|가스/.test(lastText))) return null;
  // 재시도는 가장 최근 요청만(그보다 앞선 요청은 이미 바뀐 것)
  const last = texts.slice(0, -1).map(read).findLast(Boolean);
  const pending = last && (last.receipt ? !receiptDone(last.receipt) : newContact) ? last : null;
  return pending && { ...pending, retry: true };
}
// 전달 기록의 채널 상태: 'ok'(실제 저장 성공) / 'fail'(실패) / 'skip'(설정 없음·건너뜀). 예전 기록의 true·false도 읽음
const receiptOk = (v) => v === true || v === 'ok';
// 끝난 전달: 필수 채널(담당자 알림·보드 상담 기록)은 실제 성공만, 선택 채널(시트)은 성공이거나 설정 없음.
// 필수 채널이 설정 없음이면 끝난 것으로 보지 않음 — 설정을 고친 뒤 다음 턴에 그 채널만 다시 보냄
// 담당자 알림 'unknown'(접수 여부 불명)도 다시 보내지 않음 — 중복 발송 방지(#264 검수)
const alertDone = (v) => receiptOk(v) || v === 'unknown';
// 이번 접수가 보드 저장까지 확인돼야 하는지: 알림·시트 모두 실패(pending)했거나, 직원 알림 모드(짧은 알림이라 상세는 보드에만 있음)면 접수가 있을 때 항상(#264)
const boardRequired = (lstate) => lstate === 'pending' || (!!lstate && require('../notification/staff-notice.js').staffNoticeMode());
const receiptDone = (r) => !!r && alertDone(r.alert) && receiptOk(r.board) && (receiptOk(r.sheet) || r.sheet === 'skip');
const channelState = (ok, skipped) => (ok ? 'ok' : skipped ? 'skip' : 'fail');
const proceedIntent = (s = '') => !isQuestion(s) && !/안\s*(?:할|해)|않|보류|취소|(?:라|이|하)면/.test(s)
  && /진행\s*(?:해\s*(?:주|줘)|부탁|할게|하겠)|예약\s*(?:해\s*(?:주|줘)|부탁|할게|하겠)|\b(?:please proceed|go ahead with)\b/i.test(s);
// 같은 말인지 비교용 정규화(공백·문장부호 제거). 같은 말 재전송 판단은 서버 전달 장부로(src/chat/state-trust.js, #235 후속)
const sameText = (s) => String(s || '').replace(/[\s.,!?~…·]/g, '');

module.exports = { LEAD_MARK, LEAD_MARK_STORED, LEAD_FAIL, LEAD_SAVE_FAIL, LEAD_SAVE_PENDING, leadFailReply, leadFailReason, leadMark, leadState, LEAD_MARKS, endsWithLeadMark, endsWithSentMark, LEAD_MARK_ANY, DELIVERED_CLAIM, fixDeliveredClaim, RELAY_PROMISE, dropRelayPromise, RELAY_ASK, URGENT_CONTACT, fixNoLeadReply, CHANGE_VERB, CHANGE_FIELD, CHANGE_EN, FIELD_EN, isQuestion, hasNewValue, receiptQuestion, looksLikeChange, optionDecided, priceComparison, quoteInquiry, proceedIntent, sameText };
module.exports.cancellationRequested = cancellationRequested;
module.exports.staffRequest = staffRequest;
module.exports.staffFollowup = staffFollowup;
module.exports.resolveStaffFollowup = resolveStaffFollowup;
module.exports.receiptOk = receiptOk;
module.exports.receiptDone = receiptDone;
module.exports.alertDone = alertDone;
module.exports.boardRequired = boardRequired;
module.exports.channelState = channelState;
