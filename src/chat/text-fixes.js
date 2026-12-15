// src/chat/text-fixes.js — 접수 값 정리·지난 날짜·요일 바로잡기
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 손님이 넣은 값 정리 — 담당자 문자에 줄바꿈으로 가짜 머리글·"대표 승인 완료" 같은 줄이 끼던 일 막기
// 칸마다 줄바꿈을 공백으로, 길이 제한, 링크·머리글처럼 보이면 표시를 붙임
function cleanLeadValue(v, max) {
  let s = String(v).replace(/\s+/g, ' ').trim();   // \s는 줄바꿈·탭·줄 구분 문자(U+2028·2029)까지 포함
  // 꺾쇠는 전각으로 — 보드 화면에 이스케이프 없이 그리는 곳이 있어 태그가 되지 않게(문자는 HTML이 아니라 읽는 데 지장 없음)
  s = s.replace(/</g, '＜').replace(/>/g, '＞');
  if (s.length > max) s = s.slice(0, max) + '…';
  if (/https?:\/\/|www\.|\[[^\]]{0,40}\]/i.test(s)) s += ' (손님 글·확인 안 됨)';
  return s;
}
function cleanLead(input) {
  const out = {};
  for (const [k, v] of Object.entries(input || {})) out[k] = typeof v === 'string' ? cleanLeadValue(v, k === 'note' ? 500 : 200) : v;
  return out;
}
// 구글시트에서 =·+·-·@로 시작하는 값은 수식으로 실행될 수 있어 앞에 '를 붙임
const sheetSafe = (v) => (/^[=+\-@]/.test(String(v || '')) ? "'" + v : (v || ''));

// 지난 날짜면 다음 해로 — 모델이 연도를 틀리게 넣는 일(2027-01-15 → 2026-01-15)이 있어서. 담당자가 알 수 있게 표시를 남김
function fixPastDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) return { date: d, note: '' };
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  if (d >= today) return { date: d, note: '' };
  const next = (Number(d.slice(0, 4)) + 1) + d.slice(4);
  return next >= today ? { date: next, note: ' (연도 자동 보정, 확인 필요)' } : { date: d, note: ' (지난 날짜, 확인 필요)' };
}

// 답 속 "12월 20일(토)"의 요일을 달력대로 바로잡음 — 모델이 요일을 틀리게 쓰는 일(테스터 G10-110B: 2026-12-20은 일요일)
// 연도는 오늘(한국 시각) 기준, 이미 지난 날짜면 다음 해
function fixWeekdays(text, now = Date.now()) {
  const today = new Date(now + 9 * 3600 * 1000);
  const ty = today.getUTCFullYear(), tm = today.getUTCMonth() + 1, td = today.getUTCDate();
  const W = '일월화수목금토';
  // "12월 24일(수)", "12/24 수요일", "2026-12-24(수)" 모양 — 요일은 괄호 안이거나 "○요일"일 때만(5차 검수 #87: 접수 메모 "12/24 수요일" — 2026-12-24는 목요일)
  return String(text).replace(/(?:(20\d{2})[-./]\s?)?(\d{1,2})(?:월\s?|[-./])(\d{1,2})일?\s?(?:\(([일월화수목금토])(요일)?\)|([일월화수목금토])요일)/g, (all, yr, m, d, w1, yo, w2) => {
    const M = Number(m), D = Number(d), w = w1 || w2;
    if (M < 1 || M > 12 || D < 1 || D > 31) return all;
    const y = yr ? Number(yr) : M < tm || (M === tm && D < td) ? ty + 1 : ty;
    const dt = new Date(Date.UTC(y, M - 1, D));
    if (dt.getUTCMonth() !== M - 1) return all;
    const right = W[dt.getUTCDay()];
    if (right === w) return all;
    return w1 ? all.replace('(' + w + (yo || '') + ')', '(' + right + (yo || '') + ')') : all.replace(new RegExp(w + '요일$'), right + '요일');
  });
}

// 한글 낱말에 붙어 나온 한자 한 글자(모델 출력 '金액' 등)를 한글로 — 금액 글자만(#306). 한자만으로 된 낱말은 건드리지 않음
const HANJA_IN_WORD = { '金': '금', '額': '액' };
const fixHanjaGlitch = (text) => String(text || '').replace(/[金額](?=[가-힣])|(?<=[가-힣])[金額]/g, (c) => HANJA_IN_WORD[c]);

module.exports = { cleanLeadValue, cleanLead, sheetSafe, fixPastDate, fixWeekdays, fixHanjaGlitch };
