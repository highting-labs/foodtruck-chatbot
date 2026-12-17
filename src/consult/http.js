// src/consult/http.js — 견적 통합 개편 고객 API 공통(M0 §1-1·§1-5·§2-1)
// - 기능 스위치: HOME_QUOTE_V2=1일 때만 열림(끄면 404 — 운영·미리보기에서 숨김). 판정은 src/consult/switch.js
// - 출처: HTTPS 정규 주소만. Origin이 있는데 목록 밖이면 403 origin_denied. http·www는 허용하지 않음
// - 자격·snapshot 응답은 Cache-Control: no-store. 토큰은 X-Consult-Token 헤더로만(주소·로그에 남기지 않음)
const { apiOn } = require('./switch.js');
const crypto = require('crypto');

const DEFAULT_ORIGINS = ['https://foodtruckhouse.com', 'https://foodtruck-quote.vercel.app'];
function allowedOrigins() {
  const v = String(process.env.HOME_QUOTE_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return (v.length ? v : DEFAULT_ORIGINS).filter((o) => o.startsWith('https://'));
}

const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;   // 32바이트 base64url

const newSid = () => crypto.randomUUID();
const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function send(res, status, body) { return res.status(status).json(body); }
const fail = (res, status, code, extra) => send(res, status, { ok: false, code, ...(extra || {}) });

/** 공통 입구. 통과하면 true, 아니면 응답을 보내고 false */
function guard(req, res, methods) {
  if (!apiOn()) { fail(res, 404, 'not_found'); return false; }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers && req.headers.origin;
  if (origin) {
    if (!allowedOrigins().includes(origin)) { fail(res, 403, 'origin_denied'); return false; }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Consult-Token');
    res.setHeader('Access-Control-Allow-Methods', methods.concat('OPTIONS').join(', '));
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return false; }
  if (!methods.includes(req.method)) { fail(res, 405, 'method_not_allowed'); return false; }
  const size = req.body ? Buffer.byteLength(typeof req.body === 'string' ? req.body : JSON.stringify(req.body)) : 0;
  if (size > 64 * 1024) { fail(res, 400, 'invalid', { fields: [{ field: 'body', reason: 'too_large' }] }); return false; }
  return true;
}

/** sid·토큰 읽기. 형식이 틀리면 null(존재 여부를 알리지 않도록 부르는 쪽이 403 resume_invalid로 답함) */
function readCredential(req, sid) {
  const token = String((req.headers && req.headers['x-consult-token']) || '');
  if (!SID_RE.test(String(sid || '')) || !TOKEN_RE.test(token)) return null;
  return { sid, tokenHash: hashToken(token) };
}

module.exports = { guard, send, fail, readCredential, newSid, newToken, hashToken, allowedOrigins, SID_RE, TOKEN_RE };
