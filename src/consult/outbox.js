// src/consult/outbox.js — 접수 문자 의도(outbox) 발송·회수(M0 §4-3·§5-3, 10장 C-6, GPT GO 완료 기준 B3/C6)
// - 정상 접수는 접수 요청 안에서 바로 보내고, 기존 /api/notice-status 5분 작업이 남은 것(pending·lease 만료)을 회수함
// - 실제 발송은 기존 sendStaffNotice(staff_notices 선점 → 중계 → 결과 기록) 그대로. 키는 outbox notice_key(case_id:rev:kind)
// - 본문은 notice_key가 가리키는 회차(row.quote·row.info)로 만듦 — 최신 회차가 아님
// - 결과 → 정산: accepted → accepted / 명확한 실패(failed) → failed(보드가 3회 안이면 pending) / 그 밖(unknown·held·보류) → unknown(자동 재발송 없음)
const { outboxClaim, outboxSettle, outboxStale } = require('./board-rpc.js');
const staff = require('../notification/staff-notice.js');

const FOOD_TYPES = ['menu', 'set', 'drink'];

function noticeFor(row) {
  const info = row.info || {}, ev = info.event || {}, q = row.quote || {};
  // 손님이 고른 먹거리 줄: 일반 메뉴·세트(커피 세트 등)·음료. 출장비·기타비용·서비스 줄은 문자 메뉴에 넣지 않음(GPT #341 P1)
  const items = (q.lines || []).filter((l) => !l.type || FOOD_TYPES.includes(l.type)).map((l) => ({ name: l.name, servings: l.qty, unit: l.unit }));
  // 확정 견적일 때만 금액을 넘김. review·consult·부분 합계·보드 재검증 통과 전(unverified)·불일치(mismatch)면 금액 없이 '견적 확인 필요'
  // verify_state는 그 회차 revision.quote에 보드가 확정해 넣은 값(GPT 최종 P1-3) — 엑셀(verified만)과 같은 기준
  const confirmed = q.quote_status === 'ok' && q.amount_state === 'final' && q.verify_state === 'verified';
  const n = staff.buildNotice({
    kind: row.kind, source: row.source === 'quick' ? 'quick' : 'chat', sessionId: row.case_id, caseLink: true,
    eventDate: ev.date_tbd ? '' : ev.date, time: ev.start && ev.end ? `${ev.start}~${ev.end}` : ev.start,
    region: ev.region_label || ev.region, items, subtotal: confirmed ? q.subtotal : null, needsCheck: !confirmed,
  });
  const text = confirmed ? n.text : n.text.replace(/\n\n보드 상담 바로가기/, '\n※ 견적 확인 필요\n\n보드 상담 바로가기');
  return { ...n, text, eventKey: row.notice_key };   // staff_notices 키를 outbox 키에 묶음(같은 접수 회차 = 같은 키)
}

const resultOf = (s) => (s === 'accepted' ? 'accepted' : s === 'failed' ? 'failed' : 'unknown');

/** 회수 한 번. send는 시험용 주입(기본 sendStaffNotice) → { ok, claimed, accepted, failed, unknown, stale } */
async function sweepOutbox({ limit = 20, send = staff.sendStaffNotice } = {}) {
  const c = await outboxClaim({ limit });
  const out = { ok: c.ok, claimed: 0, accepted: 0, failed: 0, unknown: 0, stale: 0 };
  if (!c.ok) return out;
  for (const row of c.data) {
    out.claimed++;
    let r;
    try { r = await send(noticeFor(row)); } catch (e) { r = { state: 'unknown', reason: 'send_threw' }; }
    const result = resultOf(r && r.state);
    const s = await outboxSettle({ noticeKey: row.notice_key, claimToken: row.claim_token, result, reason: r && r.reason });
    if (!s.applied) out.stale++;   // 세대가 바뀜(다른 실행이 다시 잡음) — 보드가 무시함
    out[result]++;
  }
  // 회수 뒤에도 오래 남은 것·보류(held) 건수 — 응답(Vercel 로그)에 건수만. 개발자 문자 경보 연결은 보드 ops_alerts 종류 추가 뒤(C8)
  const st = await outboxStale().catch(() => ({ ok: false }));
  if (st.ok) out.stale_rows = { pending_old: st.pendingOld, claimed_old: st.claimedOld, held: st.held };
  return out;
}

module.exports = { sweepOutbox, noticeFor, resultOf };
