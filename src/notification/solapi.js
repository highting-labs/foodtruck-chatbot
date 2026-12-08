// src/notification/solapi.js — 솔라피(SOLAPI) 메시지 발송 공통(HMAC 서명·성공 판정·실패 사유)
const crypto = require('crypto');

function authHeader(apiKey, apiSecret) {
  const date = new Date().toISOString();
  const salt = crypto.randomBytes(32).toString('hex');
  const signature = crypto.createHmac('sha256', apiSecret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

// 응답이 늦어도 접수 응답이 묶이지 않게 8초에서 끊음
async function solapiSend(message, apiKey = process.env.SOLAPI_API_KEY, apiSecret = process.env.SOLAPI_API_SECRET) {
  const r = await fetch('https://api.solapi.com/messages/v4/send', {
    method: 'POST',
    headers: { Authorization: authHeader(apiKey, apiSecret), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await r.json().catch(() => ({}));
  return { httpOk: r.ok, status: r.status, result };
}

function isOk(httpOk, result) {
  if (!httpOk) return false;
  const code = result && (result.statusCode || (result.groupInfo && result.groupInfo.status));
  if (code && !String(code).startsWith('2')) return false;
  return true;
}

// 잔액 부족은 따로 구분(충전하면 풀리는 실패 — 장애 알림에 그대로 적음)
function failReason(result, status) {
  const msg = String((result && (result.errorMessage || result.message || result.statusMessage)) || '');
  if (/잔액|balance|point/i.test(msg)) return 'balance_low';
  return msg ? msg.slice(0, 120) : 'HTTP ' + status;
}

module.exports = { solapiSend, isOk, failReason };
