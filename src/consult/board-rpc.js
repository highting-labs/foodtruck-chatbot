// src/consult/board-rpc.js — 견적 통합 개편: 보드 상담 계약 RPC(챗봇 서버 키, M0 §1-2·보드 #278 §1-7·§3)
// 예외를 던지지 않고 { ok, data } 를 돌려줌(src/integrations/notice-log.js와 같은 방식). 시험에서는 setRpc로 바꿔 끼움(모의 보드)
let impl = async function rpc(name, args) {
  const url = process.env.SUPABASE_URL, anon = process.env.SUPABASE_ANON_KEY, key = process.env.CHAT_LOG_KEY;
  if (!url || !anon || !key) return { ok: false, skipped: true };
  const t0 = Date.now();
  try {
    const r = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: key, ...args }),
      signal: AbortSignal.timeout(3000),
    });
    const data = r.ok ? await r.json().catch(() => null) : null;
    if (!r.ok || data === null) console.warn('[board-rpc] 실패', { name, status: r.status, empty: r.ok && data === null, ms: Date.now() - t0 });   // 원인 확인용(값·키 없음)
    return { ok: r.ok && data !== null, data, status: r.status };
  } catch (e) {
    const error = String((e && e.name) || 'error');
    console.warn('[board-rpc] 실패', { name, error, ms: Date.now() - t0 });
    return { ok: false, error };
  }
};

const rpc = (name, args) => impl(name, args);
/** 시험용: 모의 보드로 바꿈. 되돌릴 때는 돌려받은 원래 함수를 다시 넣음 */
function setRpc(fn) { const prev = impl; impl = fn; return prev; }

const one = (d) => (Array.isArray(d) ? d[0] : d) || null;

/** draft 자격 발급(상담 행 없음, 24시간) → { ok } */
async function resumeIssue({ sid, tokenHash }) {
  const r = await rpc('chat_resume_issue', { p_sid: sid, p_token_hash: tokenHash });
  const d = one(r.data);
  return { ok: r.ok && !!d && d.ok === true, error: d && d.error };   // 보드 시험 DB 확인: [{ok, error('exists' 등), expires_at}]
}
/** 자격 확인(통과 시 last_used_at 갱신, active만 30일 연장 — 보드가 처리) → { ok, valid, state, caseId } */
async function resumeCheck({ sid, tokenHash }) {
  const r = await rpc('chat_resume_check', { p_sid: sid, p_token_hash: tokenHash });
  if (!r.ok) return { ok: false };
  const d = one(r.data) || {};
  return { ok: true, valid: d.valid === true, state: d.state || null, caseId: d.case_id || null };
}
/** 자격 폐기(draft·active 모두) → { ok(호출 성공), revoked(DB가 폐기함) }. 보드는 boolean을 돌려줌(시험 DB 확인) */
async function resumeRevoke({ sid, tokenHash }) {
  const r = await rpc('chat_resume_revoke', { p_sid: sid, p_token_hash: tokenHash });
  const d = one(r.data);
  // HTTP 성공만으로 폐기됐다고 보지 않음 — DB 결과가 true(또는 [{ok:true}])일 때만 revoked(GPT C1 검수)
  return { ok: r.ok, revoked: r.ok && (d === true || !!(d && d.ok === true)) };
}
/** 상담 최신 회차(내부 원본 — 고객에게 그대로 주지 않음) → { ok, data: { rev, quote, info, status_for_customer } } */
async function caseCurrent({ caseId }) {
  const r = await rpc('chat_case_current', { p_case_id: caseId });
  return { ok: r.ok, data: r.ok ? one(r.data) : null };
}

/** 간편견적 제출. 보드는 성공과 업무 오류를 같은 JSON 객체 계약으로 돌려준다. */
async function caseSubmit({ caseId, sid, tokenHash, clientKey, bodyFp, expectedRev, kind = 'quick', via, quote, info, fp, consent, proceed, logs }) {
  const r = await rpc('chat_case_submit', {
    p_case_id: caseId, p_session_id: sid, p_token_hash: tokenHash, p_client_key: clientKey, p_body_fp: bodyFp,
    p_expected_rev: expectedRev, p_kind: kind, p_via: via, p_quote: quote, p_info: info, p_fp: fp,
    p_menu_version: quote.menu_version, p_price_version: quote.pricing_version, p_consent: consent, p_proceed: proceed, p_logs: logs,
  });
  return { ok: r.ok, data: r.ok ? r.data : null };
}

/** 같은 client_key가 이미 저장됐는지(보드 chat_case_replay — C-3: 자격 → 저장된 재전송 확인 → stale). 함수가 없거나 응답이 이상하면 ok:false
 *  → { ok, found, match(같은 body_fp), result(new|change|proceed|noop), rev(그 요청이 만든 회차), quote·info(그 회차 저장값, 보드가 주면) } | { ok, error:'auth'|'bad_request' } */
async function caseReplay({ caseId, sid, tokenHash, clientKey, bodyFp }) {
  const r = await rpc('chat_case_replay', { p_case_id: caseId, p_session_id: sid, p_token_hash: tokenHash, p_client_key: clientKey, p_body_fp: bodyFp });
  const d = r.ok ? one(r.data) : null;
  if (d && (d.error === 'auth' || d.error === 'bad_request')) return { ok: true, error: d.error };
  if (!d || typeof d.found !== 'boolean') return { ok: false };
  return { ok: true, found: d.found, match: d.match === true, result: d.result, rev: Number.isInteger(d.rev) ? d.rev : null,
    ...(d.quote && typeof d.quote === 'object' ? { quote: d.quote, info: d.info || null } : {}), // 보드: notice_state = 처리 단계(pending/claimed/done/held), notice_result = 마지막 발송 결과(accepted/failed/unknown/lease_expired)
    ...(d.notice_state === 'held' ? { notice_state: 'held' } : typeof d.notice_result === 'string' ? { notice_state: ['accepted', 'failed'].includes(d.notice_result) ? d.notice_result : 'unknown' } : {}) };
}

/** 밀린 문자 회수: pending·lease 만료 claimed를 잡음(보드 §6-2, 10장 C-6) → rows [{notice_key, case_id, rev, kind, claim_token, source, quote, info}] */
async function outboxClaim({ limit = 20 } = {}) {
  const r = await rpc('chat_outbox_claim', { p_limit: limit });
  return { ok: r.ok && Array.isArray(r.data), data: Array.isArray(r.data) ? r.data : [] };
}
/** 발송 결과 정산 — 지금 claim 세대(claim_token)만 받음. result: accepted | failed | unknown → 보드가 done / pending(3회 안)·held / held로 전이 */
async function outboxSettle({ noticeKey, claimToken, result, reason }) {
  const r = await rpc('chat_outbox_settle', { p_notice_key: noticeKey, p_claim_token: claimToken, p_result: result, p_reason: reason || null });
  const d = one(r.data);
  // 보드 시험 DB 확인: boolean을 돌려줌. 행 모양 [{applied}]도 받음
  return { ok: r.ok, applied: r.ok && (d === true || !!(d && d.applied === true)) };
}

/** 밀린 문자 경보용 집계(보드 B3) → { ok, pendingOld, claimedOld, held } */
async function outboxStale() {
  const r = await rpc('chat_outbox_stale', {});
  const d = one(r.data);
  if (!r.ok || !d) return { ok: false };
  const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  return { ok: true, pendingOld: n(d.pending_old), claimedOld: n(d.claimed_old), held: n(d.held) };
}

module.exports = { caseReplay, setRpc, resumeIssue, resumeCheck, resumeRevoke, caseCurrent, caseSubmit, outboxClaim, outboxSettle, outboxStale };
