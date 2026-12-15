// src/chat/blocked-reply.js — 계약 경로에서 메뉴판 최신 값을 못 읽은 상태(commitBlocked, 기본 경로에는 없음)의 최종 답 보정(이슈 #238)
// 1) 가격이 인쇄된 메뉴판 이미지는 붙이지 않음(음식 사진처럼 가격 없는 이미지는 그대로)
// 2) "바로 계산해 드릴게요" 같은 약속은 담당자 안내 문장으로 바꿈(조건을 받아도 금액은 담당자가 안내)
// 3) "메뉴판 가격" 처럼 가격을 가리키는 말은 담당자 안내로 바꿈
const MENU_BOARD_IMG = /!\[[^\]]*\]\([^)]*(?:\/images\/menus\/|\/menu-[a-z-]+-(?:chat|zoom)\.jpg)[^)]*\)/g;
const PROMISE = /계산해\s?드(?:릴게요|려요|릴 수)|바로\s?(?:계산|견적)|견적을\s?(?:바로\s?)?(?:내|뽑)/;
const SAFE = '금액은 담당자가 확인해서 안내드려요.';

function blockedReply(reply) {
  let out = String(reply || '');
  out = out.replace(MENU_BOARD_IMG, '').replace(/[ \t]+\n/g, '\n');
  out = out.split('\n').map((line) => {
    if (!PROMISE.test(line)) return line;
    const sens = line.split(/(?<=[.?!。])\s+/).map((s) => (PROMISE.test(s) ? SAFE : s));
    return sens.filter((s, i) => !(s === SAFE && sens[i - 1] === SAFE)).join(' ');
  }).join('\n');
  out = out.replace(/메뉴판\s?'출력물'\s?가격/g, '담당자가 확인해 안내하는 금액').replace(/메뉴판\s?가격/g, '담당자가 확인해 안내하는 금액');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}
module.exports = { blockedReply, SAFE };
