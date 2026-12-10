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
  return { lead: d.lead, ever: d.ever === true, ...(typeof d.last === 'string' && /^[a-f0-9]{32}$/.test(d.last) ? { last: d.last } : {}) };
}
/**
 * 이번 요청의 실제 접수 결과(서버 구조화 결과)로 장부 갱신 — 답 글의 표시 줄은 보지 않음(GPT 재검수 #254)
 * deliveries: 이번 요청에서 handleLead가 돌려준 delivery 목록(같은 말 재전송으로 건너뛴 접수는 빠짐)
 *  - 알림이 모두 갔으면 sent(+이번 손님 말 지문), 기록만이거나 둘 다 실패면 stored(다음 요청에서 다시 보냄)
 *  - 접수가 없는 답: 이번 말이 장부의 지문과 같은 말(같은 말 재전송 처리)일 때만 지문 유지, 그 밖의 답이 끼면 지문을 버림
 *    → 중간에 비교 견적 등 다른 답이 있었으면 같은 문장을 다시 보내도 새 요청으로 보고 다시 전달(애매하면 재전달)
 */
function ledgerFromOutcome(prev, deliveries, lastUserText) {
  const p = cleanLedger(prev);
  const ds = (deliveries || []).filter((d) => d && typeof d === 'object');
  if (!ds.length) {
    if (!p) return null;
    const keep = p.last && textKey(lastUserText) === p.last;
    return { lead: p.lead, ever: p.ever, ...(keep ? { last: p.last } : {}) };
  }
  const sent = leadState(ds) === 'delivered';
  const last = sent ? textKey(lastUserText) : null;
  return { lead: sent ? 'sent' : 'stored', ever: sent || !!(p && p.ever), ...(last ? { last } : {}) };
}
/** 이번 요청 도구 기록(meta.tools)에서 전달 결과(delivery)가 있는 접수만 — 건너뛴 접수(같은 말·물음만)는 lead.js가 delivery 없이 돌려주고,
 *  이미 같은 내용은 channel already. duplicate 표시는 보드 중복 기록 방지용이라 보지 않음(보드 저장 성공 + 알림 재전송 성공도 장부에 남김) */
const deliveriesOf = (tools) => (Array.isArray(tools) ? tools : [])
  .filter((t) => t && t.name === 'submit_lead' && t.delivery && typeof t.delivery === 'object')
  .map((t) => t.delivery);

/** 응답 상태에 봉인 붙이기(전달 근거 칸이 있을 때만) */
function sealChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { dseal, ...rest } = state;
  if (!has(rest)) return rest;
  const seal = sealState(SCOPE, String(sessionId || ''), part(rest));
  return seal ? { ...rest, dseal: seal } : rest;
}

/** 요청 상태 열기 → 봉인이 맞으면 그대로(dseal만 뺌), 안 맞으면 전달 근거 칸을 모두 뺌 */
function openChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { dseal, ...rest } = state;
  if (!has(rest) || openState(SCOPE, String(sessionId || ''), part(rest), dseal, TTL_MS)) return rest;
  const { followupReceipts, snap, dlv, ...safe } = rest;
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

/** 이 묶음(bind)으로 서버가 봉인한 상태인지 — 상담 id 계약 v2(#279)에서 봉인 묶음 판별·예전 서버 봉인 확인용 */
function sealedBy(state, bind) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const { dseal, ...rest } = state;
  const c = rest.cmp;
  return (has(rest) && openState(SCOPE, String(bind || ''), part(rest), dseal, TTL_MS))
    || !!(c && typeof c === 'object' && !c.bad && openState(CMP_SCOPE, String(bind || ''), [c.in, c.base || null], c.seal, TTL_MS));
}

// 상담 id 봉인(sk, #279 재검수): 서버가 정한 상담 id를 그 응답의 봉인 묶음에 묶어 상태에 실어 둠.
// 표가 없는 화면(배포 전 화면이 열린 채로 계속 상담)·상담 id 열쇠 교체 뒤에도 다음 요청에서 같은 상담 id로 이어지게 함
const SID_SCOPE = 'chat-session-id';
// src: 상담 id 출처('server' | 'carried') — id와 함께 봉인(바꿔 끼울 수 없음)
function sealSid(sid, src, bind) {
  const seal = sid ? sealState(SID_SCOPE, String(bind || ''), [sid, src || 'server']) : null;
  return seal ? { id: sid, src: src || 'server', seal } : null;
}
function openSid(state, bind) {
  const k = state && typeof state === 'object' && !Array.isArray(state) ? state.sk : null;
  return k && typeof k === 'object' && typeof k.id === 'string' && openState(SID_SCOPE, String(bind || ''), [k.id, k.src || 'server'], k.seal, TTL_MS) ? { id: k.id, src: k.src || 'server' } : null;
}

module.exports = { sealChatState, openChatState, ledgerFromOutcome, deliveriesOf, cleanLedger, textKey, sealCompare, openCompare, sealedBy, sealSid, openSid };
