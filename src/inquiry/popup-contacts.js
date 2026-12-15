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
// 상담 답에 붙일 안내 묶음(소개서 링크만). 설정이 없으면 ''
// 담당 매니저 이름·개인 번호는 손님 답에 붙이지 않음(12-04 실무 피드백, 이슈 #246 — AI 상담으로 정보를 먼저 모으고 연락처 접수로 잇기).
// popupManagers는 내부 배정용으로만 남김
function popupBlock(lang = 'ko', env = process.env) {
  const url = popupBrochure(env);
  return url ? `[${BROCHURE[lang] || BROCHURE.ko}](${url})` : '';
}
// 담당 매니저 이름·개인 번호를 글에서 뺌(#246 후속 — 12-04 이전 대화에 붙어 있던 매니저 묶음을 모델이 다시 옮기지 않게, 손님 답에도 나가지 않게)
// 번호가 든 문장·줄은 통째로 빼고, 이름만 나오면 "담당 매니저"로 바꿈. 설정이 없으면 예전 묶음 머리줄만 뺌
// 번호는 하이픈·공백·점·괄호·+82 국제 형식을 국내 숫자열로 맞춰 비교(GPT 검수). 대표번호(010-2482-6901 / 1877-6901, 12-14 확정)는 매니저 번호와 겹쳐도 회사 번호로 두고 빼지 않음 — src/config/company-contact.js. 다 지워지는 답이면 연락처 안내로 대신(빈 답 방지)
const EMPTY_AFTER_HIDE = { ko: '연락처를 남겨 주시면 담당 매니저가 상담 내용을 확인해 연락드려요.', en: 'Please leave your phone number or email and our manager will contact you.' };
function hideManagers(text, env = process.env) {
  const { phoneDigits, companyPhones } = require('../config/company-contact.js');
  const ms = popupManagers(env), co = new Set(companyPhones(env).map((p) => p.replace(/\D/g, '')));
  const mine = new Set(ms.map((m) => m.phone.replace(/\D/g, '')).filter((d) => !co.has(d)));   // 회사 대표번호는 매니저 번호로 보고 빼지 않음(12-14 확정)
  let s = String(text || '');
  const before = s;
  // 예전 묶음(머리줄 + 바로 아래 "· 이름 번호" 줄)은 통째로 뺌 — 남기면 모델이 "앞서 잘못 안내드렸어요"라고 사과·정정함(미리보기 확인)
  let inBlock = false;
  s = s.split('\n').filter((l) => {
    if (l.includes(`**${MARK.ko}**`) || l.includes(`**${MARK.en}**`)) { inBlock = true; return false; }
    if (inBlock && /^\s*·\s/.test(l) && phoneDigits(l).length) return false;
    inBlock = false; return true;
  }).join('\n');
  if (ms.length) {
    const hasPhone = (x) => phoneDigits(x).some((d) => mine.has(d));
    s = s.split('\n').map((l) => (!hasPhone(l) ? l : l.split(/(?<=[.?!])\s+/).filter((x) => !hasPhone(x)).join(' ').trim() || null))
      .filter((l) => l !== null).join('\n');
  }
  for (const m of popupManagers(env)) s = s.split(m.name).join('담당 매니저');
  if (s === before) return before;
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s || (/[가-힣]/.test(before) ? EMPTY_AFTER_HIDE.ko : EMPTY_AFTER_HIDE.en);   // 매니저 번호만 있던 답이면 빈 답 대신 연락처 안내
}
// 이미 보여 준 대화인지(한 대화에 한 번)
const popupShown = (botTexts) => (botTexts || []).some((t) => [MARK.ko, MARK.en, BROCHURE.ko, BROCHURE.en].some((m) => String(t || '').includes(m)));

module.exports = { popupManagers, popupBrochure, popupBlock, popupShown, hideManagers, POPUP_MARK: MARK };
