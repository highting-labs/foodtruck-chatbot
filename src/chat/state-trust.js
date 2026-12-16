// src/chat/state-trust.js — 상담 화면이 돌려주는 '전달' 근거를 서버 봉인으로만 인정(GPT 검수 #235 후속)
// 서버가 응답에 실은 전달 근거는 세션에 묶어 봉인하고, 다음 요청에서 봉인이 맞을 때만 쓴다.
//  - followupReceipts: 담당자 후속 요청별 채널 상태(성공/실패/미설정)
//  - snap: 마지막으로 전달에 성공한 정규화 상담 상태
//  - dlv(전달 장부): 이 대화의 접수 결과 — 이번 요청에서 서버가 실제로 보낸 접수 결과(handleLead delivery)로만 갱신
//      lead: 'sent'(담당자 알림까지 감) | 'stored'(기록만 남음, 알림 실패), ever: 알림이 한 번이라도 갔는지,
//      last: 마지막으로 알림이 간 접수의 손님 말 지문(같은 말 재전송 판단용)
// 봉인이 없거나 틀리면(변조·다른 세션·만료·이전 화면) 세 칸을 모두 버림 → 접수 안 된 대화로 보고 다시 접수(누락 대신 중복 쪽).
// 대화 글의 접수 표시 줄은 화면이 보낸 글이라 이전 금액 표시·차수 같은 안내에만 쓰고, 접수 여부 판단에는 쓰지 않는다.
// 한계: 응답이 유실되면 손님 화면은 새 봉인을 못 받아 직전 상태로 다시 보냄 → 중복 전달 가능(공용 저장소 없음)
const { createHash } = require('node:crypto');
const { sealState, openState } = require('../notification/delivery-receipt.js');
const { leadState, sameText } = require('./lead-marks.js');

const SCOPE = 'chat-delivery-state';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;   // 상담 화면 한 대화가 이어지는 기간(7일)
const FIELDS = ['followupReceipts', 'snap', 'dlv'];
const part = (s) => FIELDS.map((k) => (s[k] == null ? null : s[k]));
const has = (s) => FIELDS.some((k) => s[k] != null);

// 같은 말인지 보는 지문: 공백·문장부호 빼고 10자 이상일 때만(짧은 말은 같은 말 재전송으로 보지 않음)
function textKey(t) {
  const s = sameText(t);
  return s.length >= 10 ? createHash('sha256').update(s).digest('hex').slice(0, 32) : null;
}
function cleanLedger(d) {
  if (!d || typeof d !== 'object' || !['sent', 'stored'].includes(d.lead)) return null;
  return { lead: d.lead, ever: d.ever === true, ...(typeof d.last === 'string' && /^[a-f0-9]{32}$/.test(d.last) ? { last: d.last } : {}), ...(d.nb === true ? { nb: true } : {}) };
}
/**
 * 이번 요청의 실제 접수 결과(서버 구조화 결과)로 장부 갱신 — 답 글의 표시 줄은 보지 않음(GPT 재검수 #254)
 * deliveries: 이번 요청에서 handleLead가 돌려준 delivery 목록(같은 말 재전송으로 건너뛴 접수는 빠짐)
 *  - 알림이 모두 갔으면 sent(+이번 손님 말 지문), 기록만이거나 둘 다 실패면 stored(다음 요청에서 다시 보냄)
 *  - 접수가 없는 답: 이번 말이 장부의 지문과 같은 말(같은 말 재전송 처리)일 때만 지문 유지, 그 밖의 답이 끼면 지문을 버림
 *    → 중간에 비교 견적 등 다른 답이 있었으면 같은 문장을 다시 보내도 새 요청으로 보고 다시 전달(애매하면 재전달)
 */
// boardFail: 이번 응답이 상담 기록 저장 실패 안내(leadFailed)인지 — 알림은 갔는데 기록이 없으면 nb(보드 미저장) 표시를 남겨
// 다음 턴에 "접수돼 있어요"라고 하지 않게 함(#290 재검수). 다음 접수가 정상 기록되면 지움
function ledgerFromOutcome(prev, deliveries, lastUserText, boardFail = false) {
  const p = cleanLedger(prev);
  const ds = (deliveries || []).filter((d) => d && typeof d === 'object');
  if (!ds.length) {
    if (!p) return null;
    const keep = p.last && textKey(lastUserText) === p.last;
    return { lead: p.lead, ever: p.ever, ...(keep ? { last: p.last } : {}), ...(p.nb ? { nb: true } : {}) };
  }
  const sent = leadState(ds) === 'delivered';
  const last = sent ? textKey(lastUserText) : null;
  // 이미 보낸 것과 같은 접수(channel already)만 있으면 새로 저장된 기록이 없으므로 앞선 보드 미저장 표시를 그대로 둠(#291 회귀 D1)
  const keepNb = !!(p && p.nb) && ds.every((d) => d.channel === 'already');
  return { lead: sent ? 'sent' : 'stored', ever: sent || !!(p && p.ever), ...(last ? { last } : {}), ...((sent && boardFail) || keepNb ? { nb: true } : {}) };
}
/** 이번 요청 도구 기록(meta.tools)에서 전달 결과(delivery)가 있는 접수만 — 건너뛴 접수(같은 말·물음만)는 lead.js가 delivery 없이 돌려주고,
 *  이미 같은 내용은 channel already. duplicate 표시는 보드 중복 기록 방지용이라 보지 않음(보드 저장 성공 + 알림 재전송 성공도 장부에 남김) */
const deliveriesOf = (tools) => (Array.isArray(tools) ? tools : [])
  .filter((t) => t && t.name === 'submit_lead' && t.delivery && typeof t.delivery === 'object')
  .map((t) => t.delivery);

// 직전 견적 금액 칸(12-16 출시 전 수정, V2 연구 지적): 화면이 돌려준 cond의 항목·단가·금액·합계·출장비 등은 서버가 계산해 내보낸 값일 때만 씀.
// 금액 칸만 세션에 묶어 따로 봉인(cseal)하고, 봉인이 없거나 틀리면(변조·다른 세션·만료·이전 화면) 금액 칸을 버림 → 담당자 알림·재표시에
// 검증되지 않은 금액이 확정 금액으로 들어가지 않음(이번 턴에 서버 계산이 있으면 그 값을 씀). 전기·좌우·시간·날짜 같은 조건 칸은 그대로
const COND_SCOPE = 'chat-cond-quote';
const COND_MONEY = ['items', 'costs', 'sub', 'rg', 'region', 'trucks', 'bannerFree'];
const condMoney = (c) => COND_MONEY.map((k) => (c[k] === undefined ? null : c[k]));
const hasMoney = (c) => !!c && typeof c === 'object' && COND_MONEY.some((k) => c[k] !== undefined);

/** 응답 상태에 봉인 붙이기(전달 근거 칸이 있을 때 dseal, 직전 견적 금액 칸이 있을 때 cseal) */
function sealChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { dseal, cseal, ...rest } = state;
  let out = rest;
  if (hasMoney(rest.cond)) {
    const cs = sealState(COND_SCOPE, String(sessionId || ''), condMoney(rest.cond));
    if (cs) out = { ...out, cseal: cs };
  }
  if (!has(rest)) return out;
  const seal = sealState(SCOPE, String(sessionId || ''), part(rest));
  return seal ? { ...out, dseal: seal } : out;
}

/** 요청 상태 열기 → 봉인이 맞으면 그대로(봉인만 뺌), 안 맞으면 전달 근거 칸·직전 견적 금액 칸을 뺌 */
function openChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { dseal, cseal, ...rest } = state;
  let out = rest;
  if (hasMoney(rest.cond) && !openState(COND_SCOPE, String(sessionId || ''), condMoney(rest.cond), cseal, TTL_MS)) {
    const cond = { ...rest.cond };
    for (const k of COND_MONEY) delete cond[k];
    out = { ...out, cond, condUnverified: true };   // 금액 칸을 버렸다는 표시(접수 판단은 하지 않음 — 기록·시험용)
  }
  if (!has(rest) || openState(SCOPE, String(sessionId || ''), part(rest), dseal, TTL_MS)) return out;
  const { followupReceipts, snap, dlv, ...safe } = out;
  return safe;
}

// 비교로만 보여 준 견적의 계산 입력(#113 v10 TC-04, GPT 재검수): 서버가 실제로 계산한 입력 전체를 세션과 그때 전달돼 있던 견적(snap.quoteKey)에 묶어 따로 봉인.
// 전달 근거 봉인(dseal)과 따로 둬서 기존 봉인과 호환. 봉인이 틀리거나 그 뒤 전달 견적이 바뀌었으면 쓰지 않음(bad → 진행 전달 대신 확인 질문)
const CMP_SCOPE = 'chat-compare-input';
function sealCompare(input, base, sessionId) {
  const seal = sealState(CMP_SCOPE, String(sessionId || ''), [input, base || null]);
  return seal ? { in: input, base: base || null, seal } : null;
}
function openCompare(c, sessionId, base) {
  if (!c) return { input: null, bad: false };
  if (c.bad) return { input: null, bad: true };
  const ok = openState(CMP_SCOPE, String(sessionId || ''), [c.in, c.base || null], c.seal, TTL_MS) && (c.base || null) === (base || null);
  return ok ? { input: c.in, bad: false } : { input: null, bad: true };
}

module.exports = { sealChatState, openChatState, ledgerFromOutcome, deliveriesOf, cleanLedger, textKey, sealCompare, openCompare };
