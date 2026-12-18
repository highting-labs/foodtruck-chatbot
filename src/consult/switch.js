// src/consult/switch.js — 견적 통합 개편 기능 스위치(M1 C8, GPT GO 완료 기준 B5/C8)
// 두 스위치를 나눔: 화면·API(입구)와 밀린 문자 회수(발송기). 홈페이지만 되돌릴 때는 입구만 끄고 회수는 계속 돌려야
// 이미 접수된 outbox가 남지 않음. 회수(발송기) 자체를 되돌릴 때만 회수를 먼저 끔.
// - HOME_QUOTE_V2=1            : 새 API(/api/consult/*, /api/menus, /api/quote-preview, /api/quick-submit) 열림. 그 밖 값·없음 = 404(옛 경로만)
// - HOME_QUOTE_OUTBOX=on|off   : 회수 단계를 따로 켜고 끔. 없으면 HOME_QUOTE_V2를 따름
// 옛 경로(index.html 빠른 견적 → api/notify.js, api/chat.js)는 스위치와 상관없이 그대로 동작함
const flag = (v) => String(v || '').trim().toLowerCase();

function apiOn() { return flag(process.env.HOME_QUOTE_V2) === '1'; }

function outboxOn() {
  const o = flag(process.env.HOME_QUOTE_OUTBOX);
  if (o === 'on' || o === '1') return true;
  if (o === 'off' || o === '0') return false;
  return apiOn();
}

module.exports = { apiOn, outboxOn };
