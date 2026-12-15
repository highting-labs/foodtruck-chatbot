// src/config/company-contact.js — 회사 대표번호 공통 설정(이슈 #182)
// 고객 안내는 "모바일 대표번호 / 기존 대표번호" 순서. 확정된 공개 회사 번호(12-14 결정): 010-2482-6901 / 1877-6901.
// 모바일 대표번호는 확정값 MOBILE 하나만 쓴다. 환경변수 COMPANY_MOBILE은 더 이상 쓰지 않는다(운영 값이 매니저 개인 번호여도 손님에게 나가지 않게).
// 회사 번호는 MOBILE·LANDLINE 두 개뿐이고, 그 밖의 번호(매니저 번호 포함)는 회사 번호로 보지 않는다.
const LANDLINE = '1877-6901';
const MOBILE = '010-2482-6901';   // 회사 모바일 대표번호(12-14 확정)
const digits = (s) => String(s || '').replace(/\D/g, '');
// 국내 숫자열로 맞춤: +82 10…, +82 (0)10…, 82-10… → 010…
function normPhone(v) { let d = digits(v); if (/^82(?=0?1\d{8,9}$|0?[2-6]\d{7,9}$)/.test(d)) d = '0' + d.slice(2).replace(/^0/, ''); return d; }
// 글에 든 전화번호 모양(하이픈·공백·점·괄호·+82/82 국제 형식, 1877-6901 같은 대표번호 모양)
const PHONE_TOKEN = /(?:(?:\+\s?|(?<![\d+]))82[\s.\-]*(?:\(0\)[\s.\-]*)?|\b0)\d{1,2}[\s.\-)]*\d{3,4}[\s.\-]*\d{4}(?!\d)|(?<!\d)1[5-9]\d{2}[\s.\-]*\d{4}(?!\d)/g;
const phoneDigits = (text) => (String(text || '').match(PHONE_TOKEN) || []).map(normPhone);

function rawMobile() { return MOBILE; }   // env 인자·COMPANY_MOBILE 무시(12-14 확정값 고정)
function companyMobile() { return MOBILE; }
function companyPhones(env = process.env) { return [companyMobile(env), LANDLINE].filter(Boolean); }
// 손님에게 보여 줄 대표번호 글: "010-2482-6901 / 1877-6901"
function phoneText(env = process.env) { return companyPhones(env).join(' / '); }
// 회사 번호인지(손님 연락처로 받지 않으려고) — 하이픈·공백·국제 형식(+82 10…) 무시.
function isCompanyPhone(v, env = process.env) {
  const d = normPhone(v);
  return !!d && [rawMobile(env), LANDLINE].filter(Boolean).some((p) => digits(p) === d);
}
// 답 안에 회사 번호가 있는지 보는 정규식(하이픈 그대로 쓴 형태)
function companyPhoneRe(env = process.env, flags = '') {
  return new RegExp(companyPhones(env).map((p) => p.replace(/-/g, '[-\\s]?')).join('|'), flags);
}

// 옛 대표번호 재노출 방지(12-14): "대표번호" 이름표가 붙은 문장에 회사 번호가 아닌 번호가 있으면 그 문장을 뺌.
// 이전 대화에 옛 모바일 대표번호(매니저 번호였을 수 있음)가 남아 모델이 다시 옮기는 경우를 막음 — 이름표 없는 문장(손님이 남긴 자기 번호를 되읽는 말)은 건드리지 않음
const LABELED = /대표\s?번호|회사\s?번호|main number|call (?:us|our)/i;
function dropStaleCompanyPhone(text, { english = false, env = process.env } = {}) {
  const s = String(text || '');
  const co = new Set(companyPhones(env).map(digits));
  const stale = (x) => LABELED.test(x) && phoneDigits(x).some((d) => !co.has(d));
  if (!s.split('\n').some((l) => stale(l))) return s;
  const out = s.split('\n').map((l) => (!stale(l) ? l : l.split(/(?<=[.?!])\s+/).filter((x) => !stale(x)).join(' ').trim() || null))
    .filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out || NO_PHONE_FALLBACK[english ? 'en' : 'ko'];
}

const PHONE_TEXT = phoneText();   // 배포마다 고정(환경변수는 실행 중 바뀌지 않음)
const COMPANY_PHONE_RE = companyPhoneRe();

// 대표번호를 안내할 때 서버가 쓰는 한 문장(#246 후속 — 문구 통일)
const phoneLine = (english, phone = PHONE_TEXT) => (english ? `You can call our main number **${phone}**.` : `대표번호 **${phone}**로 전화 주시면 돼요.`);
/**
 * 답의 대표번호 안내를 한 번·한 문구로 정리(#246 후속).
 * "대표번호" 이름표와 전체 대표번호 글이 함께 있는 첫 문장만 두고, 이름표 없는 번호 나열·일부 번호·두 번째 안내는 뺌.
 * 뺀 것이 있고 남은 안내가 없으면, 손님이 번호를 원한 경우(allowed)에만 서버 문장을 붙임.
 * allowed가 false(일반 상담)면 이름표가 있어도 회사 번호 문장을 모두 빼고 새로 붙이지 않음 — 다 지워지면 연락처 접수 안내(GPT 검수 #247)
 *   allowed는 서버가 확인한 상황만: 손님의 번호·통화 요청·급한 연락, 급건 행사, 접수 실패, 호출·대화 제한(api/chat.js)
 * @param {string} reply @param {{allowed?:boolean, asked?:boolean, english?:boolean, env?:object}} o
 */
// asked: 손님이 번호·통화를 직접 청했는데 답에 대표번호가 없으면 서버 문장을 붙임(미리보기: 영어 번호 요청에 영업시간만 답함)
const NO_PHONE_FALLBACK = { ko: '연락처(휴대폰·회사번호 또는 이메일)를 남겨 주시면 담당자가 확인해 연락드릴게요.', en: 'Please leave your phone number or email and our team will contact you.' };
function unifyPhone(reply, { allowed = false, asked = false, english = false, env = process.env } = {}) {
  const s = String(reply || '');
  const co = new Set(companyPhones(env).map(digits)), full = phoneText(env);
  const hasCo = (x) => phoneDigits(x).some((d) => co.has(d));
  if (!hasCo(s)) return allowed && asked && s ? s + '\n\n' + phoneLine(english, full) : s;
  const labeled = (x) => x.includes(full) && /대표\s?번호|main number|call us|call our/i.test(x);
  let kept = false, changed = false;
  const out = s.split('\n').map((l) => {
    if (!hasCo(l)) return l;
    const j = l.split(/(?<=[.?!])\s+/).filter((x) => {
      if (!hasCo(x)) return true;
      if (allowed && !kept && labeled(x)) { kept = true; return true; }
      changed = true; return false;
    }).join(' ').trim();
    return j || null;
  }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!changed) return s;
  if (!allowed) return out || NO_PHONE_FALLBACK[english ? 'en' : 'ko'];
  if (!kept) return [out, phoneLine(english, full)].filter(Boolean).join('\n\n');
  return out;
}

module.exports = { dropStaleCompanyPhone, LANDLINE, MOBILE, companyMobile, companyPhones, phoneText, isCompanyPhone, companyPhoneRe, PHONE_TEXT, COMPANY_PHONE_RE, normPhone, phoneDigits, phoneLine, unifyPhone };
