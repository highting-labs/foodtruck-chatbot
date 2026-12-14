// src/notification/slack-alert.js
// 예전 Slack 접수 알림(postLead)만 남음 — 직원 문자 모드가 꺼졌을 때(STAFF_NOTIFY=off)의 예전 경로. 장애 알림은 ops-alert.js(#287)
// 접수 알림(postLead): 환경변수 SLACK_WEBHOOK_LEAD가 있으면 담당자 문자와 같은 내용을 담당자 채널로 보냄(연락처 포함 — 담당자만 있는 채널에 연결할 것). 없으면 건너뜀.

// 슬랙은 & < > 를 특수 표기로 읽음 — 오류 문구가 <!channel> 전체 호출·가짜 링크가 되지 않게 바꿈
const slackSafe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function postAlert(text, url, max = 1500) {
  if (!url) return { ok: false, skipped: true };
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: slackSafe(String(text).slice(0, max)) }),   // 자른 뒤 바꿔야 &amp; 같은 표기가 중간에 안 잘림
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) console.warn('slack alert failed: HTTP', r.status);   // 주소는 남기지 않음
    return { ok: r.ok };
  } catch (e) {
    console.warn('slack alert failed:', (e && e.name) || 'error');
    // 시간 초과는 실제로 갔는지 모름 — 성공으로도 실패로도 단정하지 않게 표시(#248)
    return { ok: false, ...(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? { timeout: true } : {}) };
  }
}

const smsEnabled = () => process.env.LEAD_SMS_ENABLED === 'true';
// 장애 알림(#287): Slack을 쓰지 않음(SLACK_WEBHOOK_QUOTE와 무관). 개발자용 장애 기록·문자(ops-alert.js)로만 — 손님 접수 문자와 다른 번호
// kind: 'error'(손님에게 오류 답) | 'store'(상담 저장 실패) | 'sms'(접수 알림 실패 — 즉시 보내지 않고 정기 점검이 건수를 모아 요약)
// reason·sessionId·summary는 문자·DB·로그 어디에도 남기지 않음(손님 정보·오류 원문이 섞일 수 있음) — 경로는 정해진 코드로만
// 손님 응답은 최대 1.5초만 기다림. 남은 기록·발송은 Vercel waitUntil에 맡겨 응답 뒤에도 끝까지 실행(api/chat.js 상담 기록과 같은 방식 —
// @vercel/functions의 waitUntil이 읽는 요청 문맥을 그대로 씀, 패키지 추가 없음). 1.5초 안에 안 끝나면 결과는 'pending'(성공 아님)
// waitUntil이 없는 곳(로컬 시험 서버 등)은 응답 뒤 실행을 보장할 수 없으니 끝까지 기다림. 중간에 끊긴 기록은 DB가 10분 뒤 unknown으로 닫음
const ALERT_WAIT_MS = 1500;
function waitUntilFn() {
  const v = globalThis[Symbol.for('@vercel/request-context')];
  const c = v && typeof v.get === 'function' ? v.get() : null;
  return c && typeof c.waitUntil === 'function' ? (p) => c.waitUntil(p) : null;
}
function alertFailure(kind, { where } = {}) {
  if (kind !== 'error' && kind !== 'store') return Promise.resolve({ ok: false, skipped: true });
  const p = require('./ops-alert.js').sendOps({ kind, where });
  const wu = waitUntilFn();
  if (!wu) return p;
  wu(p);
  let t;
  return Promise.race([p, new Promise((r) => { t = setTimeout(() => r({ state: 'pending', record: 'pending', background: true }), ALERT_WAIT_MS); })]).finally(() => clearTimeout(t));
}

// 새 접수를 담당자 슬랙 채널로(문자와 같은 내용)
// 주소가 없으면 null로 넘겨 건너뜀 — undefined로 넘기면 기본값(장애 채널)으로 가서 손님 연락처가 장애 채널에 올라가고 "전달됨"으로 잘못 셈(11-27 시험에서 발견)
const postLead = (text) => postAlert(text, process.env.SLACK_WEBHOOK_LEAD || null, 3000);

module.exports = { alertFailure, postLead, smsEnabled };
