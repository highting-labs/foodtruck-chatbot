// test/server-ledger.js — 시험 도우미(시험 파일 아님): 손으로 만든 대화 기록을 '그때 서버가 봉인해 준 상태'로 바꿈
// 운영에서는 접수 여부를 서버 봉인 전달 장부(dlv)로만 판단한다(GPT 검수 #235 후속). 예전 시험은 앞 턴의 접수 표시 줄만
// 대화 글에 넣어 '이미 접수된 대화'를 흉내 냈으므로, 그 앞 턴들을 서버가 실제로 처리했다면 돌려줬을 장부를 만들어 봉인해 넣는다.
// 서버가 준 상태(봉인 있음)나 전달 기록(snap·followupReceipts)을 직접 넣은 시험은 그대로 둔다(그 시험이 보는 것이 봉인 검사).
const { nextLedger, sealChatState } = require('../src/chat/state-trust.js');

function withServerLedger(messages, sessionId, state) {
  if (state && (state.dseal || state.snap || state.followupReceipts || state.dlv)) return state;
  let dlv = null, lastUser = '';
  for (const m of (messages || []).slice(0, -1)) {
    if (m.role === 'user') lastUser = m.content;
    else if (m.role === 'assistant') dlv = nextLedger(dlv, String(m.content || ''), lastUser);
  }
  if (!dlv) return state;
  return sealChatState({ ...(state || {}), dlv }, sessionId);
}

module.exports = { withServerLedger };
