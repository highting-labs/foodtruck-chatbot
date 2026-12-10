// src/chat/session-id.js — 상담 id 계약 v2(#279, 보드 #152): 상담 id는 서버만 만든다
//  - 저장·알림·보드 링크에 쓰는 상담 id = 서버가 무작위로 만든 소문자 UUID(대화형) / "quick-" + UUID(간편 견적). 형식은 v1과 같음(보드 규칙 그대로)
//  - 브라우저는 서버가 서명한 표(token = id + "." + 서명)만 들고 다님. 서명이 맞을 때만 그 id를 씀 — 브라우저가 고른 글자는 저장하지 않음
//  - 서명 없는 값(배포 전 화면·저장된 예전 대화): 서버 비밀값으로 만든 UUID로 바꿈(같은 값 → 같은 UUID, 원래 글자를 되돌릴 수 없음).
//    단, 예전 서버가 봉인·영수증을 내준 값(= 배포 전에 이미 저장된 상담)은 그대로 이어 씀 → 기존 기록·?chat= 링크·문자 선점 키가 끊기지 않음
//  - 비밀값(CHAT_LOG_KEY)이 없으면 id를 만들지 않음(빈 값 → 저장·문자 선점 없음). 고정 문자열로 바꾸지 않음
//  - 열쇠를 바꾸면 진행 중 화면의 표만 무효(새 id로 이어짐). 이미 저장된 id는 무작위 값이라 영향 없음
const crypto = require('crypto');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SHAPE = { chat: new RegExp(`^${UUID}$`), quick: new RegExp(`^quick-${UUID}$`) };
// 표: id + "." + 서명(서버가 만든 id) / id + ".c" + 서명(배포 전 id를 이어받음 — 출처까지 서명, 바꿔 끼울 수 없음)
const TOKEN = { chat: new RegExp(`^(${UUID})\\.(c)?([A-Za-z0-9_-]{22})$`), quick: new RegExp(`^(quick-${UUID})\\.(c)?([A-Za-z0-9_-]{22})$`) };
const ANY_SID = new RegExp(`^(quick-)?${UUID}$`);
const MAX_RAW = 100;   // 표·예전 id 모두 이보다 짧음 — 긴 값은 자르지 않고 버림(잘라서 다른 값이 같은 id가 되지 않게)

function sidKey() {
  const s = process.env.CHAT_LOG_KEY;
  return s ? crypto.createHash('sha256').update('foodtruck-session-id-v2|' + s).digest() : null;
}
const kindOf = (kind) => (kind === 'quick' ? 'quick' : 'chat');
// 상담 id 출처(보드 #152 홈페이지 공개 기준): 'server' = v2 서버가 무작위·비밀값으로 만든 id(개인정보 없음 보장),
// 'carried' = 배포 전 서버가 받은 id를 이어 씀(존재 증명뿐). 상담 기록 meta.sidSource로 남김
const sign = (k, sid, src) => crypto.createHmac('sha256', k).update((src === 'carried' ? 'sid:v2:c:' : 'sid:v2:') + sid).digest('base64url').slice(0, 22);
const tokenOf = (k, sid, src) => `${sid}.${src === 'carried' ? 'c' : ''}${sign(k, sid, src)}`;
const asUuid = (h) => `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`;

/** 서명된 표 → { sid, src }(서명이 틀리거나 종류가 다르면 null) */
function openToken(raw, kind) {
  const k = sidKey(), m = typeof raw === 'string' && TOKEN[kindOf(kind)].exec(raw);
  if (!k || !m) return null;
  const src = m[2] ? 'carried' : 'server';
  const a = Buffer.from(sign(k, m[1], src)), b = Buffer.from(m[3]);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { sid: m[1], src } : null;
}
const readToken = (raw, kind) => { const t = openToken(raw, kind); return t ? t.sid : ''; };

/**
 * 손님 화면이 보낸 상담 id(표·예전 값·빈 값) → { sid, token, how }
 *  how: 'signed'(서버 표) | 'new'(빈 값 → 새로 발급) | 'legacy'(예전 서버가 증명한 값 이어 씀) | 'derived'(서명 없는 값 → 비밀값 UUID) | 'no_key'
 *  proves(raw): 예전 서버가 이 값으로 봉인·영수증을 내줬는지(배포 전에 저장된 상담인지) — 호출한 쪽이 확인
 *  known: 서버가 앞 응답에 봉인해 둔 { id, src }(대화형 상태 sk) — 표가 없거나(배포 전 화면) 상담 id 열쇠를 바꿔 표가 안 맞아도 같은 상담으로
 *  열쇠 교체(서명이 안 맞는 표): 표 앞부분 id는 known·proves(영수증 등 다른 열쇠의 증명)가 있을 때만 이어 씀, 없으면 비밀값 UUID
 */
function resolveSid(raw, kind, { proves, known } = {}) {
  const k = sidKey(), kd = kindOf(kind);
  if (!k) return { sid: '', token: '', how: 'no_key', src: '' };
  let s = typeof raw === 'string' ? raw.trim() : '';
  if (s.length > MAX_RAW) s = '';
  const out = (sid, how, src = 'server') => ({ sid, token: tokenOf(k, sid, src), how, src });
  if (!s) return out((kd === 'quick' ? 'quick-' : '') + crypto.randomUUID(), 'new');
  const t = openToken(s, kd);
  if (t) return out(t.sid, 'signed', t.src);
  if (known && typeof known.id === 'string' && SHAPE[kd].test(known.id)) return out(known.id, 'sealed', known.src === 'carried' ? 'carried' : 'server');
  const m = TOKEN[kd].exec(s), cand = m ? m[1] : s;
  // 표 앞부분 id가 증명되면: 서명이 안 맞는 표(열쇠 교체)는 출처를 알 수 없어 'carried'(공개 쪽으로 넓히지 않음)
  if (SHAPE[kd].test(cand) && typeof proves === 'function' && proves(cand)) return out(cand, 'legacy', 'carried');
  const h = crypto.createHmac('sha256', k).update(`legacy:${kd}:${s}`).digest('hex');
  return out((kd === 'quick' ? 'quick-' : '') + asUuid(h), 'derived');
}

const isSafeSid = (s) => ANY_SID.test(String(s || ''));

module.exports = { resolveSid, readToken, isSafeSid, MAX_RAW };
