// src/chat/state-trust.js — 상담 화면이 돌려주는 '전달 성공' 근거를 서버 봉인으로만 인정(GPT 검수 #235 후속)
// 전달 기록(followupReceipts: 채널별 성공/실패/미설정)과 마지막 전달 상태(snap)는 서버가 응답에 실을 때 세션에 묶어 봉인하고,
// 다음 요청에서 봉인이 맞을 때만 쓴다. 봉인이 없거나 틀리면(변조·다른 세션·만료·이전 화면) 두 칸을 버려 다시 전달하는 쪽으로.
// 한계: 응답이 유실되면 손님 화면은 새 봉인을 못 받아 직전 상태로 다시 보냄 → 중복 전달 가능(공용 저장소 없음)
const { sealState, openState } = require('../notification/delivery-receipt.js');

const SCOPE = 'chat-delivery-state';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;   // 상담 화면 한 대화가 이어지는 기간(7일)
const part = (s) => [s.followupReceipts == null ? null : s.followupReceipts, s.snap == null ? null : s.snap];
const has = (s) => s.followupReceipts != null || s.snap != null;

/** 응답 상태에 봉인 붙이기(전달 근거 칸이 있을 때만) */
function sealChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const { dseal, ...rest } = state;
  if (!has(rest)) return rest;
  const seal = sealState(SCOPE, String(sessionId || ''), part(rest));
  return seal ? { ...rest, dseal: seal } : rest;
}

/** 요청 상태 열기 → { state(봉인 안 맞으면 전달 근거 칸 뺌), trusted(서버가 낸 전달 기록이 있음) } */
function openChatState(state, sessionId) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { state, trusted: false };
  const { dseal, ...rest } = state;
  if (!has(rest)) return { state: rest, trusted: false };
  if (openState(SCOPE, String(sessionId || ''), part(rest), dseal, TTL_MS)) return { state: rest, trusted: rest.snap != null || rest.followupReceipts != null };
  const { followupReceipts, snap, ...safe } = rest;
  return { state: safe, trusted: false };
}

module.exports = { sealChatState, openChatState };
