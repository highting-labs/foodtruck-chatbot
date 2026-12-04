// src/chat/next-state.js — 케이터링 답과 함께 화면에 돌려줄 상담 상태(유형·최근 견적 상태·물은 조건과 횟수·최근 유효 견적 조건·전달 명세)
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { COND_ASKED } = require('./contact-card.js');
const { fixPastDate } = require('./text-fixes.js');
const inquiry = require('../inquiry/inquiry.js');

// 화면은 이 상태를 다음 요청에 그대로 돌려준다(readConversation·runCalculate가 읽음). 허용된 값만 남기는 정리는 inquiry.cleanState.
async function buildNextState({ askedNow, calcs, card, inState, meta, powerState, reply, sidesSaid, timeState, followupReceipt }) {
  // 상담 상태: 유형 + 최근 견적 상태 + 이미 물은 조건(화면이 다음 요청에 그대로 돌려줌)
  const lastQ = calcs.filter((c) => c && c.status).pop();
  // asked = 아직 답을 기다리는 조건(이슈 #121: 예전에 물었다가 답을 받은 조건이 남아 있으면 '모두 답함' 판정이 틀어짐) — 이번에 계산했으면 이번에 남은 것, 아니면 그대로
  const outState = { type: 'catering', quote: lastQ ? (lastQ.status === 'ok' && !lastQ._wait ? 'ok' : lastQ._wait ? 'wait' : lastQ.status) : inState.quote, asked: calcs.some((c) => c && c.status === 'ok') ? [...new Set(askedNow)] : [...new Set([...(inState.asked || []), ...askedNow])] };
  if (!outState.quote) delete outState.quote; if (!outState.asked.length) delete outState.asked;
  { const sn = meta.leadSnap || inState.snap; if (sn) outState.snap = sn; }   // 마지막으로 전달에 성공한 정규화 상담 상태(PR #126 코드 검수)
  if (followupReceipt) outState.followupReceipts = [...(inState.followupReceipts || []).filter((r) => r.key !== followupReceipt.key), followupReceipt];
  else if (inState.followupReceipts) outState.followupReceipts = inState.followupReceipts;
  // 조건별로 물은 횟수 — 이번에 물으라고 한 조건은 1 더함
  // 계산 없는 턴에 모델이 기다리던 조건을 다시 물었으면 그것도 셈(실제 모델: 계산 없이 질문에 답하며 조건을 다시 물어 횟수가 늘지 않던 일)
  {
    const n = Object.assign({}, inState.askN || {});
    const again = !calcs.length && !card && inState.quote === 'wait' ? (inState.asked || []).filter((a) => COND_ASKED[a] && COND_ASKED[a].test(reply)) : [];
    for (const k of new Set([...askedNow, ...again])) n[k] = (n[k] || 0) + 1;
    if (Object.keys(n).length) outState.askN = n;
  }
  // 최근 유효 견적의 행사 조건(이슈 #113) — 이번 계산이 있으면 그 입력, 없으면 받은 값 유지. 전기는 손님의 최근 말 우선, 시작 시각은 이번 접수의 배식 시간도 반영
  {
    const okQ = [...calcs].reverse().find((c) => c && c.status === 'ok' && c._input);
    const ci = (okQ && okQ._input) || {}, cond = Object.assign({}, inState.cond || {});
    if (ci.powerAvailable === true) cond.power = 'yes'; else if (ci.powerAvailable === false) cond.power = 'no';
    if (powerState) cond.power = powerState;
    if (Array.isArray(ci.sideBanners)) cond.sides = ci.sideBanners.filter((s) => s === '좌' || s === '우');
    // 직전 유효 견적의 옵션(발전기 제외 — 전기 상태로 따로 다룸)
    if (okQ) { const ex = (Array.isArray(ci.extras) ? ci.extras : []).filter((e) => e && !/발전기/.test(String(e.name || e))).map((e) => ({ name: String(e.name || e), qty: Number(e.qty) || 1 })); if (ex.length) cond.extras = ex; else delete cond.extras; }
    else if (!okQ && Array.isArray(sidesSaid)) cond.sides = sidesSaid;   // 계산 없이 좌·우를 정한 말도 상태에 남김
    if (/^\d{2}:\d{2}$/.test(ci.startTime || '')) cond.start = ci.startTime;
    if (timeState === 'unknown' && !/^\d{2}:\d{2}$/.test(ci.startTime || '')) { delete cond.start; delete cond.range; }
    { const lt = meta.tools.filter((t) => t.name === 'submit_lead' && t.input && t.input.drinkChoice && !t.duplicate).pop(); if (lt) cond.drink = String(lt.input.drinkChoice); }   // 직전에 전달한 음료 구성
    if (okQ) { if (okQ.travelPending) cond.noRegion = true; else delete cond.noRegion; }
    // 직전 유효 견적의 명세(메뉴별 금액·비용·합계) — 계산 없는 턴의 알림 명세와 다음 계산의 '바뀐 내용' 비교에 씀(5차 검수 #113)
    if (okQ) {
      cond.items = (okQ.items || []).map((i) => ({ name: i.name, unitPrice: i.unitPrice, servings: i.servings, amount: i.amount, unit: i.unit }));
      cond.costs = Object.fromEntries(Object.entries(okQ.costs || {}).filter(([, v]) => Number(v) > 0));
      cond.sub = okQ.subtotal; cond.rg = okQ.regionGroup || ''; cond.trucks = okQ.trucks || 1;
      if (okQ.serveTime) cond.range = okQ.serveTime;
      if (okQ.region && okQ.region !== '미정') cond.region = okQ.region; else delete cond.region;
      if (okQ.bannerFree && ci.sideBanners?.length) cond.bannerFree = true; else delete cond.bannerFree;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(ci.eventDate || '')) cond.date = fixPastDate(ci.eventDate).date;
    const leadT = meta.tools.filter((t) => t.name === 'submit_lead' && !t.duplicate && t.input && /^\d{1,2}:\d{2}/.test(t.input.serveTime || '')).pop();
    if (leadT) {
      const m = leadT.input.serveTime.match(/^(\d{1,2}):(\d{2})/);
      cond.start = m[1].padStart(2, '0') + ':' + m[2];
      if (/^\d{2}:\d{2}~\d{2}:\d{2}$/.test(leadT.input.serveTime)) cond.range = leadT.input.serveTime;
    }
    if (Object.keys(cond).length) outState.cond = inquiry.cleanState({ cond }).cond;
  }
  return { outState };
}

module.exports = { buildNextState };
