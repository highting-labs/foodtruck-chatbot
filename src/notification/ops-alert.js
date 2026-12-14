// src/notification/ops-alert.js — 개발자용 장애 알림(#287). 손님 접수 알림(staff-notice.js, 담당자 번호)과 따로 둠
// Slack을 쓰지 않음. 장애는 보드 DB(ops_alerts)에 먼저 기록하고, 켜져 있을 때만 개발자 번호로 짧은 문자
//   켜는 조건: OPS_ALERT=sms(Vercel) + 수신자 준비 — 중계 모드면 중계 서버 /health가 ops:true(OPS_TO 등록됨)일 때만,
//   직접 모드면 OPS_ALERT_TO·솔라피 키·발신번호. 준비가 안 됐으면 보내지 않고 기록만(예전 중계 서버가 담당자 번호로 보내는 일 방지)
// 수신 번호는 요청에서 정하지 않음: 중계 모드는 purpose:'ops'만 보내고 번호는 중계 서버 OPS_TO가 정함
// 반복 방지: 같은 장애(종류·경로·10분 구간)는 DB 선점으로 인스턴스가 여러 개여도 1통, DB가 정한 전체 상한(1시간 6·24시간 20) 넘으면 안 보냄
//   DB 기록이 안 되면(DB 장애) 이 인스턴스 안에서만 10분 1통·1시간 3통으로 막고 보냄(DB 장애 자체가 알려야 할 일)
// 재시도 없음: 실패·불명은 기록만 하고 다시 보내지 않음
// 문자에 넣는 것: 장애 종류·경로 라벨(코드 고정값)·보드 링크. 넣지 않는 것: 손님 이름·전화·대화·상담 id·오류 원문·인증 정보
const crypto = require('crypto');
const { sendOne, relay } = require('./solapi.js');
const { opsClaim, opsSettle, opsLeadFailCount } = require('../integrations/notice-log.js');

const LABEL = { error: '손님에게 오류 답', store: '상담 저장 실패', lead_fail: '직원 접수 문자 실패·불명' };
const TEN_MIN = 10 * 60 * 1000, HOUR = 60 * 60 * 1000;
const digits = (s) => String(s || '').replace(/\D/g, '');

const opsSendOn = () => String(process.env.OPS_ALERT || '').trim().toLowerCase() === 'sms';
// 경로 라벨: 숫자(전화·id가 섞여 들어오는 일 방지)와 기호를 빼고 30자
const safePlace = (p) => String(p || '-').replace(/[^가-힣A-Za-z()·\s]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || '-';
const opsTo = () => { const d = digits(process.env.OPS_ALERT_TO); return /^01\d{8,9}$/.test(d) ? d : ''; };
const { textType } = require('./staff-notice.js');

function opsText(kind, place, count) {
  const base = String(process.env.BOARD_URL || '').trim().replace(/\/+$/, '');
  return [kind === 'lead_fail' ? `[챗봇 장애] ${LABEL.lead_fail} ${Number(count) || 0}건` : `[챗봇 장애] ${LABEL[kind]}`,
    ...(kind === 'lead_fail' ? [] : [`경로: ${safePlace(place)}`]),
    /^https:\/\//.test(base) ? `${base}/index.html?chat=all` : '보드 상담 목록 확인'].join('\n');
}

// 수신자 준비 확인 — 중계 모드는 중계 서버가 OPS_TO를 갖고 있다고 답해야 함(예전 중계 서버는 ops를 모름 → 보내지 않음)
async function opsReady() {
  const rl = relay();
  if (!rl) return !!(opsTo() && process.env.SOLAPI_API_KEY && process.env.SOLAPI_API_SECRET && digits(process.env.SOLAPI_SENDER));
  try {
    const r = await fetch(rl.url + '/health', { signal: AbortSignal.timeout(3000) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    return !!(j && j.ok === true && j.ops === true);
  } catch { return false; }
}

// DB 기록이 안 될 때만 쓰는 인스턴스 안 제한
const localLast = new Map();
const localSent = [];
function localBlocked(key, now) {
  while (localSent.length && now - localSent[0] > HOUR) localSent.shift();
  if (now - (localLast.get(key) || 0) < TEN_MIN) return 'throttled';
  if (localSent.length >= 3) return 'suppressed';
  localLast.set(key, now); localSent.push(now);
  return '';
}

/**
 * 장애 알림 → { state: 'accepted'|'failed'|'unknown'|'duplicate'|'suppressed'|'recorded'|'throttled'|'off', logged }
 * 예외를 던지지 않음. 손님 응답을 막지 않게 부르는 쪽은 결과를 기다리기만 함
 */
async function sendOps({ kind, place, leadFailCount = null, now = Date.now() } = {}) {
  try {
    if (!LABEL[kind]) return { state: 'off', logged: false };
    const p = kind === 'lead_fail' ? '정기 점검' : safePlace(place);
    const bucket = kind === 'lead_fail' ? 'h' + Math.floor(now / HOUR) : 'm' + Math.floor(now / TEN_MIN);
    const alertKey = `${kind}:${crypto.createHash('sha256').update(p).digest('hex').slice(0, 12)}:${bucket}`;
    const on = opsSendOn();
    const c = await opsClaim({ alertKey, kind, place: p, send: on, note: on ? null : 'ops_off', leadFailCount });
    const row = c.ok && Array.isArray(c.data) ? c.data[0] : null;
    if (row) {
      if (!row.claimed) return { state: 'duplicate', logged: true };
      if (row.send_state !== 'sending') return { state: row.send_state, logged: true };
    } else {
      console.warn('ops alert: DB 기록 실패', (c && (c.status || c.error)) || '');
      if (!on) return { state: 'off', logged: false };
      const blocked = localBlocked(alertKey.replace(/:[^:]+$/, ''), now);
      if (blocked) return { state: blocked, logged: false };
    }
    let r;
    if (!(await opsReady())) r = { state: 'failed', reason: 'relay_not_ready' };   // 보내지 않음(수신자 준비 안 됨)
    else {
      const text = opsText(kind, p, leadFailCount);
      const type = textType(text);
      const body = { type, text, ...(type === 'LMS' ? { subject: '챗봇 장애' } : {}) };
      r = await sendOne(relay() ? { ...body, purpose: 'ops' } : { ...body, to: opsTo(), from: digits(process.env.SOLAPI_SENDER) });
    }
    if (row) await opsSettle({ alertKey, state: r.state, messageId: r.messageId, code: r.code, reason: r.reason });
    return { state: r.state, logged: !!row, ...(r.reason ? { reason: r.reason } : {}) };
  } catch (e) {
    console.warn('ops alert failed:', (e && e.name) || 'error');
    return { state: 'unknown', logged: false };
  }
}

// 정기 점검(Cron): 마지막 요약 뒤 실패·불명이 된 직원 접수 문자 건수를 모아 1시간에 1통까지
async function leadFailDigest(now = Date.now()) {
  const c = await opsLeadFailCount();
  const row = c.ok && Array.isArray(c.data) ? c.data[0] : null;
  if (!row) return { ok: false };
  const n = Number(row.fail_count) || 0;
  if (!n) return { ok: true, count: 0 };
  const s = await sendOps({ kind: 'lead_fail', leadFailCount: n, now });
  return { ok: true, count: n, state: s.state };
}

module.exports = { sendOps, leadFailDigest, opsText, safePlace, opsSendOn };
