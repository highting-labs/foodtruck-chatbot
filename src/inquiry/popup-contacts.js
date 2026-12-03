// src/inquiry/popup-contacts.js — 기업 팝업·렌탈 상담의 담당 매니저 연락처·소개서 링크(챗봇 강화 1202 작업 C)
// 담당자 연락처는 공개 저장소에 적지 않고 운영 환경 설정(Vercel 환경변수)에서만 읽는다. 값이 없으면 안내하지 않는다.
//   POPUP_MANAGERS     = "이름 직함|010-0000-0000;이름 직함|010-0000-0000"  (최대 5명)
//   POPUP_BROCHURE_URL = "https://..."  (소개서 — 자료 대기 중. 링크가 오기 전에는 비워 둠, 임의 링크를 만들지 않음)
const MARK = { ko: '팝업 푸드트럭 담당 매니저', en: 'Pop-up truck managers' };
const BROCHURE = { ko: '팝업 푸드트럭 소개서 바로가기', en: 'Pop-up truck brochure' };

function popupManagers(env = process.env) {
  return String(env.POPUP_MANAGERS || '').split(';').map((s) => s.split('|').map((x) => x.trim()))
    .filter(([name, phone]) => name && phone && name.length <= 20 && !/[<>[\]()*\n]/.test(name) && /^0\d{1,2}-\d{3,4}-\d{4}$/.test(phone))
    .slice(0, 5).map(([name, phone]) => ({ name, phone }));
}
function popupBrochure(env = process.env) {
  const u = String(env.POPUP_BROCHURE_URL || '').trim();
  return /^https:\/\/[^\s<>()[\]]+$/.test(u) ? u : '';
}
// 상담 답에 붙일 안내 묶음. 설정이 하나도 없으면 ''
function popupBlock(lang = 'ko', env = process.env) {
  const ms = popupManagers(env), url = popupBrochure(env);
  const L = [];
  if (ms.length) L.push(`**${MARK[lang] || MARK.ko}**`, ...ms.map((m) => `· ${m.name} ${m.phone}`));
  if (url) L.push(`[${BROCHURE[lang] || BROCHURE.ko}](${url})`);
  return L.join('\n');
}
// 이미 보여 준 대화인지(한 대화에 한 번)
const popupShown = (botTexts) => (botTexts || []).some((t) => [MARK.ko, MARK.en, BROCHURE.ko, BROCHURE.en].some((m) => String(t || '').includes(m)));

module.exports = { popupManagers, popupBrochure, popupBlock, popupShown, POPUP_MARK: MARK };
