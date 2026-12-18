// src/consult/chat-context.js — 새 계약 대화 턴의 요청 단위 저장소(AsyncLocalStorage). GPT #346 P0
// 접수 경로가 여러 파일(flushLead·card-and-followups·inquiry-flow·multi-site-flow·min-order-exit)에서 handleLead를 직접 부르므로,
// handleLead 맨 앞(routeLead)에서 한 번 가로채 공통 접수기(store.submit)로 보냄 — 새 계약 턴에서는 옛 문자·시트 직접 발송이 일어나지 않음
// 접수기가 아직 준비되지 않았으면 보내지 않음(fail-closed: 접수 보류 → 응답은 연락처·재시도 안내)
const { AsyncLocalStorage } = require('node:async_hooks');

const als = new AsyncLocalStorage();
const runTurn = (store, fn) => als.run(store, fn);
const turnStore = () => als.getStore() || null;

/** handleLead 앞에서 부름. 새 계약 턴이 아니면 null(옛 경로 그대로), 맞으면 공통 접수기 결과 */
async function routeLead(input, ctx) {
  const s = turnStore();
  if (!s) return null;
  if (typeof s.submit !== 'function') {
    if (!s.out) s.out = { held: true };
    return { status: 'not_sent', fields: null, skippedQuestion: true };
  }
  return s.submit(input, ctx || {});
}

const CASE_REPLY = {
  created: { ko: '접수했어요. 담당자가 확인 후 연락드릴게요.', en: 'Your request has been received. Our staff will contact you.' },
  changed: { ko: '바뀐 내용으로 접수했어요. 담당자가 확인 후 연락드릴게요.', en: 'Your changes have been received. Our staff will contact you.' },
  proceeded: { ko: '진행 요청을 접수했어요. 담당자가 확인 후 연락드릴게요.', en: 'Your request to proceed has been received. Our staff will contact you.' },
  noop: { ko: '요청하신 내용은 이미 접수돼 있어요. 담당자가 확인하고 연락드릴게요.', en: 'Your request is already received. Our staff will contact you.' },
};
// 재계산(repriced)·보드 mismatch 턴의 답: 모델 글 대신 서버 문장(GPT 재검수 P1-03, 독립 재검수 N2 — 응답 공통 감싸기·상담 기록에서 같은 함수)
function caseMoneyReply(english, store = turnStore()) {
  const out = store && store.out;
  if (!out || !out.ok) return null;
  const mismatch = out.quote && out.quote.verify_state === 'mismatch';
  if (!out.repriced && !mismatch && !store.fixedReply) return null;
  const lang = english ? 'en' : 'ko';
  const base = (CASE_REPLY[out.status] || CASE_REPLY.noop)[lang];
  if (!out.repriced && !mismatch) return base;   // 비교 견적으로 접수한 턴: 서버 문장만(교차 검수 P2-1)
  if (mismatch) return english ? `${base} The amount will be confirmed and shared by our staff.` : `${base} 금액은 담당자가 확인해 안내해 드릴게요.`;
  return english ? `The menu prices were just updated, so we re-calculated with the latest prices. ${base} Please check the amounts in the quote card.`
    : `메뉴판 가격이 방금 바뀌어 최신 가격으로 다시 계산했어요. ${base} 금액은 견적 카드에서 확인해 주세요.`;
}

module.exports = { runTurn, turnStore, routeLead, CASE_REPLY, caseMoneyReply };
