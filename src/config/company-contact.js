// src/config/company-contact.js — 회사 대표번호 공통 설정(이슈 #182)
// 고객 안내는 "모바일 대표번호 / 기존 대표번호" 순서. 모바일 번호는 공개 저장소에 적지 않고 운영 설정(Vercel 환경변수 COMPANY_MOBILE)에서만 읽는다.
// 설정이 없거나 형식이 틀리면 기존 대표번호만 안내한다(잘못된 번호를 내보내지 않음).
const LANDLINE = '1877-6901';
const digits = (s) => String(s || '').replace(/\D/g, '');

function companyMobile(env = process.env) {
  const m = String(env.COMPANY_MOBILE || '').trim();
  return /^010-\d{4}-\d{4}$/.test(m) ? m : '';
}
function companyPhones(env = process.env) { return [companyMobile(env), LANDLINE].filter(Boolean); }
// 손님에게 보여 줄 대표번호 글: "010-0000-0000 / 1877-6901" 또는 "1877-6901"
function phoneText(env = process.env) { return companyPhones(env).join(' / '); }
// 회사 번호인지(손님 연락처로 받지 않으려고) — 하이픈·공백·국제 형식(+82 10…) 무시
function isCompanyPhone(v, env = process.env) {
  const d = digits(v).replace(/^820?(?=1\d{8,9}$)/, '0');
  return !!d && companyPhones(env).some((p) => digits(p) === d);
}
// 답 안에 회사 번호가 있는지 보는 정규식(하이픈 그대로 쓴 형태)
function companyPhoneRe(env = process.env, flags = '') {
  return new RegExp(companyPhones(env).map((p) => p.replace(/-/g, '[-\\s]?')).join('|'), flags);
}

const PHONE_TEXT = phoneText();   // 배포마다 고정(환경변수는 실행 중 바뀌지 않음)
const COMPANY_PHONE_RE = companyPhoneRe();

module.exports = { LANDLINE, companyMobile, companyPhones, phoneText, isCompanyPhone, companyPhoneRe, PHONE_TEXT, COMPANY_PHONE_RE };
