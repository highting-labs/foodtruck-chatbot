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

module.exports = { runTurn, turnStore, routeLead };
