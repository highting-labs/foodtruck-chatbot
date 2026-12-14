// src/notification/solapi.js — 솔라피(SOLAPI) 메시지 발송 공통(HMAC 서명·결과 판정·상태 조회)
// 상태 코드(https://solapi.com/developers/api/msgstatus): 2000 정상 접수, 3000 이통사 접수(리포트 대기), 4000 수신 완료,
// 그 밖의 1xxx·2xxx·3xxx는 실패(1030·2230 잔액 부족). 2000은 "보냄"이지 "받음"이 아님 → 최종 결과는 lookupStatus로 확인
const crypto = require('crypto');

const API = 'https://api.solapi.com';

// 중계 서버(ops/sms-relay): 솔라피 발송 키는 허용 IP가 필수(2026-11-11~)인데 Vercel은 고정 IP가 없음 → 고정 IP 소형 서버를 거쳐 보냄.
// SMS_RELAY_URL(https)·SMS_RELAY_TOKEN이 있으면 중계 모드 — 이때 솔라피 키·담당자 번호는 중계 서버에만 있고 수신자도 서버가 정함
function relay() {
  const url = String(process.env.SMS_RELAY_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.SMS_RELAY_TOKEN || '');
  return /^https:\/\//.test(url) && token ? { url, token } : null;
}
// 보낼 준비가 됐는지(중계 서버 또는 솔라피 키)
const solapiConfigured = () => !!relay() || !!(process.env.SOLAPI_API_KEY && process.env.SOLAPI_API_SECRET);

function authHeader(apiKey, apiSecret) {
  const date = new Date().toISOString();
  const salt = crypto.randomBytes(32).toString('hex');
  const signature = crypto.createHmac('sha256', apiSecret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

// 응답이 늦어도 접수 응답이 묶이지 않게 8초에서 끊음
async function solapiSend(message, apiKey = process.env.SOLAPI_API_KEY, apiSecret = process.env.SOLAPI_API_SECRET) {
  const rl = relay();
  // 중계 서버는 솔라피 응답 모양을 그대로 돌려줌 → 아래 classify를 그대로 씀
  const r = rl
    ? await fetch(rl.url + '/v1/send', { method: 'POST', headers: { Authorization: 'Bearer ' + rl.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ message }), signal: AbortSignal.timeout(10000) })
    : await fetch(API + '/messages/v4/send', {
    method: 'POST',
    headers: { Authorization: authHeader(apiKey, apiSecret), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await r.json().catch(() => null);
  return { httpOk: r.ok, status: r.status, result };
}

// 예전 발송 경로(LEAD_SMS_ENABLED)용 — 그대로 둠
function isOk(httpOk, result) {
  if (!httpOk) return false;
  const code = result && (result.statusCode || (result.groupInfo && result.groupInfo.status));
  if (code && !String(code).startsWith('2')) return false;
  return true;
}

const BALANCE = /^(1030|2230)$|잔액|balance|NotEnoughBalance/i;
const ACCEPTED = new Set(['2000', '3000', '4000']);

/**
 * 단건 발송 결과 → { state:'accepted'|'failed'|'unknown', messageId?, code?, reason }
 * - accepted: 솔라피가 메시지 id와 정상 상태 코드(2000·3000·4000)로 받음
 * - failed: 거절이 확실(오류 코드·다른 상태 코드) — 잔액 부족은 balance_low
 * - unknown: 응답이 없거나 해석할 수 없음(시간 초과·서버 오류·빈 응답) — 실제로 나갔을 수 있으므로 자동으로 다시 보내지 않음
 */
function classify(sent) {
  if (!sent || sent.error) return { state: 'unknown', reason: sent && sent.error ? 'no_response' : 'no_response' };
  const { httpOk, status, result } = sent;
  if (status >= 500 || !result || typeof result !== 'object') return { state: 'unknown', reason: 'HTTP ' + status };
  const code = String(result.statusCode || result.errorCode || '');
  const msg = String(result.statusMessage || result.errorMessage || result.message || '');
  if (httpOk && ACCEPTED.has(code) && result.messageId) return { state: 'accepted', messageId: String(result.messageId), code };
  // 정상 응답인데 결과 코드나 메시지 id가 없음 — 나갔는지 알 수 없으니 다시 보내지 않음(GPT 검수 P0-3)
  if (httpOk && (!code || (ACCEPTED.has(code) && !result.messageId))) return { state: 'unknown', ...(code ? { code } : {}), reason: 'unparsed_response' };
  if (BALANCE.test(code) || BALANCE.test(msg)) return { state: 'failed', code, reason: 'balance_low' };
  return { state: 'failed', code, reason: (code ? code + ' ' : '') + (msg ? msg.slice(0, 100) : 'HTTP ' + status) };
}

async function sendOne(message) {
  try { return classify(await solapiSend(message)); }
  catch (e) { return { state: 'unknown', reason: String((e && e.name) || 'error') }; }
}

/**
 * 보낸 메시지의 최종 결과 조회(GET /messages/v4/list) → { ok, list: { [messageId]: { state:'delivered'|'pending'|'failed', code, reason, replaced, replacedType } } }
 * 조회 실패(HTTP 오류·해석 불가·시간 초과)면 ok:false — 부르는 쪽이 실패로 다룸(0건 성공으로 숨기지 않음, GPT 검수 P0-3)
 * replaced: 알림톡 실패로 솔라피가 문자로 대신 보냈는지(보존용 — 지금은 문자 전용)
 */
async function lookupStatus(messageIds) {
  const ids = (messageIds || []).filter(Boolean).slice(0, 100);
  if (!ids.length) return { ok: true, list: {} };
  try {
    // messageIds[]=a&messageIds[]=b 형식만 걸러짐 — JSON 문자열(messageIds=["a"])은 0건이 돌아와 최종 결과를 못 찾았음(12-09 실발송 시험)
    const q = new URLSearchParams([...ids.map((id) => ['messageIds[]', id]), ['limit', String(ids.length)]]);
    const rl = relay();
    const r = rl
      ? await fetch(`${rl.url}/v1/list?${q}`, { headers: { Authorization: 'Bearer ' + rl.token }, signal: AbortSignal.timeout(10000) })
      : await fetch(`${API}/messages/v4/list?${q}`, { headers: { Authorization: authHeader(process.env.SOLAPI_API_KEY, process.env.SOLAPI_API_SECRET) }, signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (!j || typeof j !== 'object') return { ok: false, list: {}, reason: 'HTTP ' + r.status };
    // 목록이 없거나 객체가 아니면 조회 실패(0건 성공으로 보지 않음, GPT 검수 7543023799)
    const list = j.messageList;
    if (!list || typeof list !== 'object' || Array.isArray(list)) return { ok: false, list: {}, reason: 'bad_message_list' };
    const out = {};
    for (const [id, m] of Object.entries(list)) {
      const c = String((m && m.statusCode) || '');
      // 상태 코드가 없는 행은 결과를 모름 → 불명(실패로 단정하지 않음)
      if (!c) { out[id] = { state: 'unknown', code: '', reason: 'no_status_code', replaced: false }; continue; }
      // 중계 서버는 replacements를 개수(숫자)로 돌려줌
      const replaced = !!(m && (m.replacement === true || (Array.isArray(m.replacements) && m.replacements.length) || Number(m.replacements) > 0));
      out[id] = { state: c === '4000' ? 'delivered' : c === '2000' || c === '3000' ? 'pending' : 'failed', code: c,
        ...(c !== '4000' && c !== '2000' && c !== '3000' ? { reason: (BALANCE.test(c) ? 'balance_low' : String((m && m.reason) || c).slice(0, 120)) } : {}),
        replaced, ...(replaced && m.type ? { replacedType: String(m.type) } : {}) };
    }
    return { ok: true, list: out };
  } catch (e) { return { ok: false, list: {}, reason: String((e && e.name) || 'error') }; }
}

module.exports = { solapiSend, isOk, classify, sendOne, lookupStatus, relay, solapiConfigured };
