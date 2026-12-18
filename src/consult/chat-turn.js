// src/consult/chat-turn.js — /api/chat 접수 가능 턴의 요청 계약(M0 §2-2, 10장 C-3·C-4, §2-3-3 가림). M1 C5 1단계
// - 기능 스위치(HOME_QUOTE_V2)가 꺼져 있거나 본문에 sid가 없으면 null → 기존 대화 경로 그대로(옛 경로 유지, C8)
// - sid가 있으면 새 계약: sid·client_key·expected_rev·via·contact_mode 필수, 토큰은 X-Consult-Token 헤더, sessionId = sid
// - 동의 전 가림: 손님 글의 전화·이메일 형식을 입구에서 [연락처 가림]으로 바꿈. 이후 기록·모델·로그·응답은 가린 글만 씀
//   예외는 동의(consent)와 함께 연락처를 교체하는 턴(contact_mode replace)의 마지막 손님 글 — 연락처 카드에서 받은 값
// - body_fp: 손님 원요청(마지막 손님 글·sid·expected_rev·화면 상태)만. 모델 출력·서버 시각 제외(C-3)
const { createHash } = require('node:crypto');
const { readCredential } = require('./http.js');
const { maskFreeText } = require('./snapshot.js');
const { stableJson } = require('./catalog.js');
const { apiOn } = require('./switch.js');
const { buildSnapshot } = require('./snapshot.js');
const { quoteCard, validCard } = require('./card.js');
const { readDraft } = require('./opening.js');

const CONSENT_VERSION = 'privacy-2025-12-04/consent-v1';
const VIA = ['home_chat', 'chatbot_direct', 'unknown'];
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** → null(옛 경로) | {ok:false, status, code, fields?} | {ok:true, turn} */
function readTurn(req) {
  const b = (req && req.body) || {};
  if (!apiOn() || b.sid === undefined) return null;
  const fields = [];
  const bad = (field, reason = 'invalid') => fields.push({ field, reason });
  if (typeof b.sid !== 'string') bad('sid', 'required');
  if (b.sessionId !== undefined && b.sessionId !== b.sid) bad('sessionId', 'must_equal_sid');
  if (b.recover === true) {
    // 조용한 복구 요청({recover:true, sid, state}): 손님 말·접수 없음 → 자격만 확인하고 맡긴 기록만 다시 저장(#292). 회차·접수 키 칸 불필요
    if (fields.length) return { ok: false, status: 400, code: 'invalid', fields };
    const cred = readCredential(req, b.sid);
    if (!cred) return { ok: false, status: 403, code: 'resume_invalid' };
    return { ok: true, turn: { cred, sid: b.sid, recoverOnly: true } };
  }
  if (typeof b.client_key !== 'string' || !KEY_RE.test(b.client_key)) bad('client_key');
  if (!Number.isSafeInteger(b.expected_rev) || b.expected_rev < 0) bad('expected_rev');
  const via = b.via === undefined ? 'unknown' : b.via;
  if (!VIA.includes(via)) bad('via');
  if (!['keep', 'replace'].includes(b.contact_mode)) bad('contact_mode');
  if (b.contact_mode === 'keep' && b.input && b.input.contact) bad('contact', 'not_allowed');
  if (b.draft !== undefined) fields.push(...(readDraft(b.draft).fields || []));   // 간편견적 초안: 개인정보·모르는 칸이면 거부(opening.js)
  if (fields.length) return { ok: false, status: 400, code: 'invalid', fields };
  if (b.consent !== undefined && (!b.consent || b.consent.version !== CONSENT_VERSION)) return { ok: false, status: 400, code: 'consent_version_invalid' };
  if (b.contact_mode === 'replace' && b.input && b.input.contact && !b.consent) return { ok: false, status: 400, code: 'consent_required' };
  const cred = readCredential(req, b.sid);
  if (!cred) return { ok: false, status: 403, code: 'resume_invalid' };
  return { ok: true, turn: {
    cred, sid: b.sid, clientKey: b.client_key, expectedRev: b.expected_rev, via, contactMode: b.contact_mode,
    consent: b.consent ? { version: CONSENT_VERSION } : null, proceed: b.proceed === true,
    contact: b.contact_mode === 'replace' && b.input && b.input.contact ? b.input.contact : null,
  } };
}

/** 입구 가림(제자리). 동의+연락처 교체 턴의 마지막 손님 글만 그대로 둠 → 가린 손님 글 수 */
function maskTurn(messages, turn) {
  if (!Array.isArray(messages)) return 0;
  const lastUser = messages.map((m) => m && m.role).lastIndexOf('user');
  const keepLast = !!(turn && turn.consent && turn.contact);
  let n = 0;
  messages.forEach((m, i) => {
    if (!m || m.role !== 'user' || typeof m.content !== 'string' || (keepLast && i === lastUser)) return;
    const masked = maskFreeText(m.content);
    if (masked !== m.content) { m.content = masked; n++; }
  });
  return n;
}

/** 대화 턴의 body_fp — 같은 client_key 재전송 판별용(모델 출력·서버 시각 제외) */
function turnFp(turn, messages, state) {
  const lastUser = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
  return createHash('sha256').update(stableJson({
    sid: turn.sid, expected_rev: turn.expectedRev, via: turn.via, contact_mode: turn.contactMode,
    consent: turn.consent && turn.consent.version, proceed: turn.proceed, contact: turn.contact,
    text: lastUser ? lastUser.content : '', state: state === undefined ? null : state,
  })).digest('hex');
}

/** 이번 턴의 구조 카드 cards:[{type,v,data}] — 계산 도구 결과(마지막 ok)로만. gate: null(연락처 받음)=open / 'range' / 'ask'(C7, H-D21) */
function cardsFor({ calcs, gate, menuData, quote }) {
  const last = [...(calcs || [])].reverse().find((c) => c && c.status === 'ok');
  if (!last && !quote) return [];
  // quote = 이번 턴에 보드에 넣은 접수 견적(고른 음료 choices 포함) → 접수 카드(preview:false). 없으면 계산 미리보기
  const card = validCard(quoteCard(quote || buildSnapshot(last, menuData || {}), { gate: gate || 'open', preview: !quote }));
  return card ? [card] : [];
}

module.exports = { readTurn, maskTurn, turnFp, cardsFor, CONSENT_VERSION };
