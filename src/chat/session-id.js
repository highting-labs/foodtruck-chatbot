// src/chat/session-id.js — 상담 id 서버 계약(보드 #152): 저장·알림·보드 링크에 쓰는 상담 id는 개인정보 없는 불투명 소문자 UUID만
//   대화형 = UUID, 간편 견적 = "quick-" + UUID. 브라우저가 보낸 값이 이 모양이 아니면(예전 화면의 대체 id, 전화번호 같은 글자) 그대로 쓰지 않고
//   서버 비밀값으로 만든 UUID로 바꿈 — 같은 값은 늘 같은 UUID(진행 중 대화·재접속·중복 방지가 이어짐), 원래 글자는 저장·전달하지 않음
const crypto = require('crypto');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const CHAT_SID = new RegExp(`^${UUID}$`);
const QUICK_SID = new RegExp(`^quick-${UUID}$`);
const ANY_SID = new RegExp(`^(quick-)?${UUID}$`);

// 서버 비밀값 기반 UUID(v4 모양). 비밀값을 모르면 원래 글자를 되돌릴 수 없음
function derivedUuid(raw) {
  const h = crypto.createHmac('sha256', 'session-id:v1:' + String(process.env.CHAT_LOG_KEY || '')).update(String(raw)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 대화형 상담 id → UUID(빈 값이면 빈 값 — 기록하지 않음) */
function chatSid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (CHAT_SID.test(s.toLowerCase())) return s.toLowerCase();
  return derivedUuid('chat:' + s.slice(0, 200));
}

/** 간편 견적 상담 id → "quick-" + UUID. 예전에 받던 모양(quick- + 영숫자 6~60)만 받고 그 밖은 빈 값(거절) */
function quickSid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (QUICK_SID.test(s.toLowerCase())) return s.toLowerCase();
  return /^quick-[\w-]{6,60}$/.test(s) ? 'quick-' + derivedUuid('quick:' + s) : '';
}

const isSafeSid = (s) => ANY_SID.test(String(s || ''));

module.exports = { chatSid, quickSid, isSafeSid, derivedUuid };
