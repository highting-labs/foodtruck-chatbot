// src/notification/delivery-receipt.js — 서버가 확인한 '전달 성공' 영수증(GPT 검수 #235 후속·#252 공통)
// 브라우저가 돌려준 성공 표시는 믿지 않는다. 서버가 실제로 성공한 채널만 서명해 내주고,
// 다음 요청에서 서명·범위(scope)·묶음(bind: 세션·요청 키 등)·유효기간이 모두 맞을 때만 그 채널을 '이미 전달됨'으로 본다.
// 서명이 없거나 틀리면 아무 채널도 전달된 것으로 보지 않음(중복 전달 쪽으로 안전하게).
// 한계: 서버 공용 저장소가 없어 응답이 유실되면(영수증을 못 받으면) 다시 보낼 때 중복 전달이 생길 수 있음.
const crypto = require('crypto');

// 서명 열쇠: RECEIPT_SECRET이 있으면 그것, 없으면 서버에만 있는 기존 비밀값에서 파생(값 자체는 내보내지 않음). 둘 다 없으면 영수증 없음
// 운영: 전용 RECEIPT_SECRET(32바이트 이상 무작위)을 Production·Preview에 서로 다른 값으로 등록하는 것이 원칙이고, 파생 열쇠는 등록 전 임시 호환용.
// 열쇠를 바꾸면(회전) 앞서 낸 영수증·봉인은 모두 무효 → 다음 요청은 다시 전달(누락 없음, 그 한 번 중복 가능). 값은 저장소·대화에 적지 않음
function key() {
  const s = process.env.RECEIPT_SECRET || process.env.ANTHROPIC_API_KEY || process.env.CHAT_LOG_KEY;
  return s ? crypto.createHash('sha256').update('foodtruck-delivery-receipt-v1|' + s).digest() : null;
}
const CHANNELS = ['alert', 'slack', 'sms', 'sheet', 'board'];
const okOnly = (ch) => Object.fromEntries(CHANNELS.filter((c) => ch && ch[c] === 'ok').map((c) => [c, 'ok']));
const mac = (k, scope, bind, body, at) => crypto.createHmac('sha256', k).update(JSON.stringify([scope, String(bind), body, at])).digest('hex');
const sameMac = (a, b) => { const x = Buffer.from(a, 'hex'), y = Buffer.from(String(b), 'hex'); return x.length === 32 && x.length === y.length && crypto.timingSafeEqual(x, y); };
const fresh = (at, ttlMs, now) => Number.isInteger(at) && now - at * 1000 >= -60000 && now - at * 1000 <= ttlMs;   // 미래 시각 1분 오차 허용·만료

/** 실제 성공한 채널만 담은 영수증. 열쇠가 없거나 성공 채널이 없으면 null */
function issueReceipt(scope, bind, channels, now = Date.now()) {
  const k = key(), ch = okOnly(channels);
  if (!k || !bind || !Object.keys(ch).length) return null;
  const at = Math.floor(now / 1000);
  return { v: 1, at, ch, sig: mac(k, scope, bind, ch, at) };
}

/** 영수증 확인 → 서버가 앞서 성공을 확인한 채널 { 채널: 'ok' }. 틀리면 빈 객체 */
function verifyReceipt(scope, bind, r, ttlMs, now = Date.now()) {
  const k = key();
  if (!k || !bind || !r || typeof r !== 'object' || r.v !== 1 || typeof r.sig !== 'string' || !fresh(r.at, ttlMs, now)) return {};
  const ch = okOnly(r.ch);
  if (Object.keys(ch).length !== Object.keys(r.ch || {}).length) return {};   // ok 외 값이 섞이면 거절
  return sameMac(mac(k, scope, bind, ch, r.at), r.sig) ? ch : {};
}

/** 서버가 내준 상태 묶음(예: 상담 전달 기록) 봉인 — 값 그대로(JSON) 서명. 열쇠 없으면 null */
function sealState(scope, bind, body, now = Date.now()) {
  const k = key();
  if (!k || !bind) return null;
  const at = Math.floor(now / 1000);
  return { v: 1, at, sig: mac(k, scope, bind, body, at) };
}

/** 봉인 확인: 같은 범위·묶음·값·기간이면 true */
function openState(scope, bind, body, seal, ttlMs, now = Date.now()) {
  const k = key();
  if (!k || !bind || !seal || typeof seal !== 'object' || seal.v !== 1 || typeof seal.sig !== 'string' || !fresh(seal.at, ttlMs, now)) return false;
  return sameMac(mac(k, scope, bind, body, seal.at), seal.sig);
}

module.exports = { issueReceipt, verifyReceipt, sealState, openState };
