// src/notification/ops-alert.js — 개발자용 장애 알림(#287). 손님 접수 알림(staff-notice.js, 담당자 번호)과 따로 둠
// Slack을 쓰지 않음. 장애는 보드 DB(ops_alerts)에 먼저 선점 기록하고, 켜져 있을 때만 개발자 번호로 짧은 문자
//   켜는 조건: OPS_ALERT=sms(Vercel) + 수신자 준비 — 중계 모드면 중계 서버 /health가 ops:true(OPS_TO 등록됨)일 때만,
//   직접 모드면 OPS_ALERT_TO·솔라피 키·발신번호. 준비가 안 됐으면 보내지 않고 실패(relay_not_ready)로 기록
// 수신 번호는 요청에서 정하지 않음: 중계 모드는 purpose:'ops'만 보내고 번호는 중계 서버 OPS_TO가 정함
// 반복 방지·상한은 DB가 정함(같은 장애 직전 10분 1통, 전체 1시간 6·24시간 20) + 중계 서버도 장애 문자 시간·일 상한을 따로 둠
// DB 선점을 확인하지 못하면(DB 장애·응답 이상) 보내지 않음 — 인스턴스별 제한으로 전체 상한이 무너지지 않게(GPT 검수 #288 P1-1)
// 재시도 없음: 실패·불명은 기록만 하고 다시 보내지 않음
// 상태 두 가지를 따로 돌려줌: state = 문자 사업자 결과(accepted는 "사업자 접수"이지 수신 완료가 아님) / record = DB 결과 기록 성공('ok'|'fail')
// 문자·DB·로그에 넣는 것: 장애 종류·경로 코드·사유 코드·보드 링크. 넣지 않는 것: 손님 이름·전화·대화·상담 id·오류 원문·인증 정보
const { sendOne, relay } = require('./solapi.js');
const { opsClaim, opsLeadFailClaim, opsOutboxStaleClaim, opsSettle } = require('../integrations/notice-log.js');
const { textType } = require('./staff-notice.js');

const KIND_LABEL = { error: '손님에게 오류 답', store: '상담 저장 실패', lead_fail: '직원 접수 문자 실패·불명', outbox_stale: '접수 알림 처리 지연' };
// 경로: 부르는 곳의 고정 문구 → 허용 코드(그 밖은 other). 문자에는 코드에 맞는 짧은 이름만
const PLACE = {
  'AI 호출': 'ai_call', 'AI 호출(문의 유형)': 'ai_classify', '서버 예외': 'server_exception', '도구 반복 끝(답 없음)': 'tool_loop_end',
  '챗봇 접수(알림·시트·상담 기록 모두 실패)': 'chat_lead_failed', '다회 행사 접수': 'multi_site_lead_failed', '간편 견적 접수': 'quick_store_failed',
};
const PLACE_LABEL = {
  ai_call: 'AI 호출', ai_classify: 'AI 호출(문의 유형)', server_exception: '서버 예외', tool_loop_end: '도구 반복 끝',
  chat_lead_failed: '챗봇 접수 실패', multi_site_lead_failed: '다회 행사 접수 실패', quick_store_failed: '간편 견적 저장 실패', cron: '정기 점검', other: '기타',
};
const placeCode = (where) => PLACE[String(where || '')] || 'other';
// 발송 결과 사유 → 정해진 코드(오류 원문은 남기지 않음)
function reasonCode(r) {
  const s = String((r && r.reason) || '');
  if (!s) return null;
  if (/^(relay_not_ready|balance_low|no_response|unparsed_response)$/.test(s)) return s;
  if (/timeout|abort/i.test(s)) return 'timeout';
  if (/^HTTP 5/.test(s)) return 'http_5xx';
  if (/^HTTP 4/.test(s)) return 'http_4xx';
  return r.state === 'failed' ? 'rejected' : 'other';
}
const digits = (s) => String(s || '').replace(/\D/g, '');
const opsSendOn = () => String(process.env.OPS_ALERT || '').trim().toLowerCase() === 'sms';
const opsTo = () => { const d = digits(process.env.OPS_ALERT_TO); return /^01\d{8,9}$/.test(d) ? d : ''; };

function opsText(kind, place, count) {
  const base = String(process.env.BOARD_URL || '').trim().replace(/\/+$/, '');
  const counted = kind === 'lead_fail' || kind === 'outbox_stale';
  return [counted ? `[챗봇 장애] ${KIND_LABEL[kind]} ${Number(count) || 0}건` : `[챗봇 장애] ${KIND_LABEL[kind]}`,
    ...(counted ? [] : [`경로: ${PLACE_LABEL[place] || PLACE_LABEL.other}`]),
    /^https:\/\//.test(base) ? `${base}/index.html?chat=all` : '보드 상담 목록 확인'].join('\n');
}

// 수신자 준비 확인 — 중계 모드는 중계 서버가 OPS_TO를 갖고 있다고 답해야 함(예전 중계 서버는 ops를 모름 → 보내지 않음)
async function opsReady() {
  const rl = relay();
  if (!rl) return !!(opsTo() && process.env.SOLAPI_API_KEY && process.env.SOLAPI_API_SECRET && digits(process.env.SOLAPI_SENDER));
  try {
    const r = await fetch(rl.url + '/health', { signal: AbortSignal.timeout(2000) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    return !!(j && j.ok === true && j.ops === true);
  } catch { return false; }
}

// 선점 응답 검증(직원 문자 선점과 같은 수준 — 분명한 값만 믿음): 정확히 한 행, claimed는 true/false, send_state는 정해진 값,
// claimed:true면 id가 양의 정수. 하나라도 어긋나면 확인 못 함 → 보내지 않음(GPT 재검수 #288 8b97738 P3)
const STATES = ['sending', 'accepted', 'failed', 'unknown', 'suppressed', 'recorded'];
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
function oneRow(c, { digest = false } = {}) {
  const row = c && c.ok && Array.isArray(c.data) && c.data.length === 1 ? c.data[0] : null;
  if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.claimed !== 'boolean') return null;
  if (digest && !(Number.isSafeInteger(row.fail_count) && row.fail_count >= 0)) return null;
  if (row.claimed) return posInt(row.id) && STATES.includes(row.send_state) ? row : null;
  if (digest) return row;   // 요약 안 만듦(1시간 안 요약 있음·0건) — id·send_state 없음
  return posInt(row.id) && STATES.includes(row.send_state) ? row : null;
}

// 선점한 행(claimed·sending)을 보내고 결과를 기록
async function deliver(row, kind, place, count) {
  let r;
  if (!(await opsReady())) r = { state: 'failed', reason: 'relay_not_ready' };   // 보내지 않음(수신자 준비 안 됨)
  else {
    const text = opsText(kind, place, count);
    const type = textType(text);
    const body = { type, text, ...(type === 'LMS' ? { subject: '챗봇 장애' } : {}) };
    r = await sendOne(relay() ? { ...body, purpose: 'ops' } : { ...body, to: opsTo(), from: digits(process.env.SOLAPI_SENDER) });
  }
  const reason = reasonCode(r);
  const s = await opsSettle({ id: row.id, state: r.state, messageId: r.messageId, reason });
  const record = s.ok && s.data === 1 ? 'ok' : 'fail';   // 정수 1(정확히 한 행)만 기록 성공 — "1"·true·배열 등은 실패
  if (record === 'fail') console.warn('ops alert: 결과 기록 실패', kind, place, r.state);
  return { state: r.state, record, ...(reason ? { reason } : {}) };
}

/**
 * 장애 알림 → { state, record, reason? }
 *  state: accepted(사업자 접수) | failed | unknown | duplicate(직전 10분 안 같은 장애) | suppressed(상한) | recorded(꺼짐 — 기록만) | not_claimed(선점 확인 못 함 — 안 보냄) | off
 *  record: 'ok'(DB 기록됨) | 'fail'
 * 예외를 던지지 않음
 */
async function sendOps({ kind, where } = {}) {
  try {
    if (kind !== 'error' && kind !== 'store') return { state: 'off', record: 'fail' };
    const place = placeCode(where);
    const row = oneRow(await opsClaim({ kind, place, send: opsSendOn() }));
    if (!row) { console.warn('ops alert: 선점 확인 못 함 — 보내지 않음', kind, place); return { state: 'not_claimed', record: 'fail' }; }
    if (!row.claimed) return { state: 'duplicate', record: 'ok' };
    if (row.send_state !== 'sending') return { state: row.send_state, record: 'ok' };
    return await deliver(row, kind, place);
  } catch (e) {
    console.warn('ops alert failed:', (e && e.name) || 'error');
    return { state: 'unknown', record: 'fail' };
  }
}

// 정기 점검(Cron): 직원 접수 문자 실패·불명 집계와 요약 선점을 DB가 한 번에 — 1시간 1통, 접수·불명된 요약까지만 다시 세지 않음
async function leadFailDigest() {
  try {
    const row = oneRow(await opsLeadFailClaim({ send: opsSendOn() }), { digest: true });
    if (!row) return { ok: false };
    const count = row.fail_count;
    if (!row.claimed) return { ok: true, count, state: 'none' };
    if (row.send_state !== 'sending') return { ok: true, count, state: row.send_state, record: 'ok' };
    return { ok: true, count, ...(await deliver(row, 'lead_fail', 'cron', count)) };
  } catch (e) {
    console.warn('ops digest failed:', (e && e.name) || 'error');
    return { ok: false };
  }
}

// 정기 점검(Cron, C8): 처리 안 된 접수 알림(outbox — 10분 넘은 대기·리스 끝난 선점·보류) 경보. 집계·선점·1시간 1통은 보드 DB가 정함
const nonNeg = (v) => Number.isSafeInteger(v) && v >= 0;
async function outboxStaleAlert() {
  try {
    const c = await opsOutboxStaleClaim({ send: opsSendOn() });
    if (c && c.ok && Array.isArray(c.data) && c.data.length === 0) return { ok: true, count: 0, state: 'none' };   // 합이 0이면 행 없음
    const row = c && c.ok && Array.isArray(c.data) && c.data.length === 1 ? c.data[0] : null;
    if (!row || typeof row.claimed !== 'boolean' || ![row.pending_old, row.claimed_old, row.held].every(nonNeg)) return { ok: false };
    const count = row.pending_old + row.claimed_old + row.held;
    const rows = { pending_old: row.pending_old, claimed_old: row.claimed_old, held: row.held };
    if (!row.claimed) return { ok: true, count, rows, state: count ? 'duplicate' : 'none' };
    if (!posInt(row.id) || !STATES.includes(row.send_state)) return { ok: false };
    if (row.send_state !== 'sending') return { ok: true, count, rows, state: row.send_state, record: 'ok' };
    return { ok: true, count, rows, ...(await deliver(row, 'outbox_stale', 'cron', count)) };
  } catch (e) {
    console.warn('ops outbox alert failed:', (e && e.name) || 'error');
    return { ok: false };
  }
}

module.exports = { sendOps, leadFailDigest, outboxStaleAlert, opsText, placeCode, reasonCode, opsSendOn };
