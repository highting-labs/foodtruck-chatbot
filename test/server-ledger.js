// test/server-ledger.js — 시험 도우미(시험 파일 아님): 손으로 만든 대화 기록을 '그때 서버가 봉인해 준 상태'로 바꿈
// 운영에서는 접수 여부를 서버 봉인 전달 장부(dlv)로만 판단하고, 장부는 그 요청에서 서버가 실제로 보낸 접수 결과로만 갱신한다(GPT 검수 #235 후속).
// 예전 시험은 앞 턴의 접수 표시 줄만 대화 글에 넣어 '이미 접수된 대화'를 흉내 냈으므로, 그 표시 줄을 그 턴의 실제 접수 결과로 바꿔
// (알림 감 표시 → 알림 성공, 기록만 표시 → 알림 실패·기록 성공, 표시 없음 → 접수 없음) 운영과 같은 장부 규칙으로 만들어 봉인해 넣는다.
// 서버가 준 상태(봉인 있음)나 전달 기록(snap·followupReceipts)을 직접 넣은 시험은 그대로 둔다(그 시험이 보는 것이 봉인 검사).
const { ledgerFromOutcome, sealChatState } = require('../src/chat/state-trust.js');
const { endsWithLeadMark, endsWithSentMark } = require('../src/chat/lead-marks.js');

const outcomeOf = (reply) => (!endsWithLeadMark(reply) ? [] : endsWithSentMark(reply) ? [{ alert: 'ok', sheet: 'ok' }] : [{ alert: 'fail', sheet: 'ok' }]);

function withServerLedger(messages, sessionId, state) {
  if (state && (state.dseal || state.snap || state.followupReceipts || state.dlv)) return state;
  let dlv = null, lastUser = '';
  for (const m of (messages || []).slice(0, -1)) {
    if (m.role === 'user') lastUser = m.content;
    else if (m.role === 'assistant') dlv = ledgerFromOutcome(dlv, outcomeOf(String(m.content || '')), lastUser);
  }
  if (!dlv) return state;
  // 지금 서버의 봉인 묶음(상담 id 계약 v2, #279): 'v2:' + 화면이 보낸 값. 'v2:' 없는 봉인은 배포 전 서버 것으로만 취급
  return sealChatState({ ...(state || {}), dlv }, 'v2:' + sessionId);
}

module.exports = { withServerLedger };
