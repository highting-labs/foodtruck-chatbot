// api/notice-status.js — 직원 알림 최종 결과 확인(Vercel Cron, 5분마다), #264
// 솔라피가 접수(2000·3000)만 한 알림을 메시지 id로 다시 조회해 수신 완료·실패·문자 대체 여부를 보드 DB(staff_notices)에 반영.
// 기록이 DB에 있어 서버 재시작·인스턴스가 바뀌어도 이어서 확인함. 4시간(48회) 안에 결과가 안 나오면 unknown(담당자 확인)으로 닫음.
// 보내다 멈춘 기록('sending' 10분 이상)과 3일 넘은 대기는 DB 함수(staff_notice_due)가 unknown으로 닫음 — 다시 보내지 않음.
// 호출 조건: Authorization: Bearer <CRON_SECRET>(Vercel Cron이 자동으로 붙임). CRON_SECRET이 없으면 아무도 못 부름.
// DB·솔라피 조회 실패는 502로 돌려 Vercel 로그에 실패로 남김(0건 성공으로 숨기지 않음 — GPT 검수 P0-3). 응답에는 건수만
const { dueNotices, updateNotices } = require('../src/integrations/notice-log.js');
const { lookupStatus, solapiConfigured } = require('../src/notification/solapi.js');
const { leadFailDigest, outboxStaleAlert } = require('../src/notification/ops-alert.js');
const { sweepOutbox } = require('../src/consult/outbox.js');
const { outboxOn } = require('../src/consult/switch.js');
const crypto = require('crypto');
// 예약 작업 비밀값 비교는 상수 시간(M0 §5-3) — 길이가 달라도 같은 시간이 걸리게 해시끼리 비교
const sameSecret = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a || '')).digest(), crypto.createHash('sha256').update(String(b)).digest());

const MAX_CHECKS = 48;

// 끝날 때마다(성공·실패 모두) 직원 접수 문자 실패·불명 건수를 모아 개발자 장애 요약(#287) — 건수만 응답에 붙임
async function withDigest(res, status, body) {
  const d = await leadFailDigest().catch(() => ({ ok: false }));
  // alert: 사업자 결과(accepted = 사업자 접수, 수신 완료 아님), record: DB 결과 기록 — 둘을 따로 보여 줌
  return res.status(status).json({ ...body, leadFail: d.ok ? { count: d.count, ...(d.state && d.state !== 'none' ? { alert: d.state, record: d.record } : {}) } : { error: 'count_failed' } });
}

module.exports = async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !sameSecret(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ ok: false });
  // 견적 통합 개편(M0 §5-3, 10장 C-6): 기능 스위치가 켜졌을 때만 밀린 접수 문자(outbox)를 먼저 회수. 결과는 건수만 응답에 붙임
  // 회수는 입구 스위치와 따로(HOME_QUOTE_OUTBOX) — 홈페이지만 되돌려도 이미 접수된 문자는 계속 회수(C8)
  let outbox = outboxOn() ? await sweepOutbox().catch(() => ({ ok: false })) : null;
  // 회수 뒤에도 남은 지연(10분 넘은 대기·리스 끝난 선점·보류)은 개발자 장애 경보(C8, 보드 chat_outbox_stale_claim — 1시간 1통). 건수·결과만 응답에
  if (outbox) { const a = await outboxStaleAlert().catch(() => ({ ok: false })); outbox = { ...outbox, stale_alert: a.ok ? { count: a.count, state: a.state, ...(a.record ? { record: a.record } : {}) } : { error: 'stale_failed' } }; }
  const done = (status, b) => withDigest(res, status, outbox ? { ...b, outbox } : b);
  if (!solapiConfigured()) return done(200, { ok: true, checked: 0, skipped: 'solapi_not_configured' });
  const due = await dueNotices(50);
  if (!due.ok || !Array.isArray(due.data)) return done(502, { ok: false, error: 'due_failed' });
  if (!due.data.length) return done(200, { ok: true, checked: 0 });
  const found = await lookupStatus(due.data.map((d) => d.message_id));
  if (!found.ok) return done(502, { ok: false, error: 'lookup_failed', checked: 0 });
  const rows = due.data.map((d) => {
    const r = found.list[d.message_id];
    const tries = (Number(d.check_count) || 0) + 1;
    // 상태 코드 없는 행(unknown)은 대기처럼 다시 확인하고, 시간이 다 되면 unknown으로 닫음
    if (r && r.state !== 'pending' && r.state !== 'unknown') return { notice_key: d.notice_key, final_state: r.state, status_code: r.code || null, fail_reason: r.reason || null, balance_low: r.reason === 'balance_low', replaced: r.replaced, replaced_type: r.replacedType || null };
    if (tries >= MAX_CHECKS) return { notice_key: d.notice_key, final_state: 'unknown', status_code: (r && r.code) || null, fail_reason: 'status_timeout' };
    return { notice_key: d.notice_key, final_state: 'pending', status_code: (r && r.code) || null };
  });
  const up = await updateNotices(rows);
  if (!up.ok) return done(502, { ok: false, error: 'update_failed', checked: rows.length });
  const count = (s) => rows.filter((x) => x.final_state === s).length;
  return done(200, { ok: true, checked: rows.length, delivered: count('delivered'), failed: count('failed'), pending: count('pending'), unknown: count('unknown') });
};
