// src/notification/staff-notice.js — 직원용 짧은 상담 알림(카카오 알림톡 또는 짧은 문자), 이슈 #263
// Slack을 쓸 수 없게 되어 담당자 접수 알림을 알림톡으로 바꾼다. 기본은 꺼짐(STAFF_NOTIFY 미설정 → 기존 경로 그대로).
//   STAFF_NOTIFY=alimtalk : 알림톡(템플릿 승인 후). 실패해도 문자로 대신 보내지 않음(disableSms) — 비용·중복 방지
//   STAFF_NOTIFY=lms      : 승인 전 임시 — 같은 짧은 내용을 문자(LMS)로
// 넣는 것: 접수 종류·접수 시각·행사일·지역(시·구)·메뉴·수량·예상 공급가·담당자 확인 필요 여부·보드 상담 바로가기
// 넣지 않는 것: 손님 이름·전화·이메일·상세 주소·대화·견적 명세(보드에서 확인)
// 필요한 환경변수: SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, STAFF_ALERT_TO(쉼표로 여러 명),
//   알림톡이면 KAKAO_PFID + STAFF_TPL_NEW / STAFF_TPL_CHANGE / STAFF_TPL_PROCEED, 바로가기 BOARD_URL(https 주소, 경로 없이)
const { solapiSend, isOk, failReason } = require('./solapi.js');

const KIND = { new: '신규 상담', change: '상담 변경 요청', proceed: '고객 진행 요청' };
const TPL_ENV = { new: 'STAFF_TPL_NEW', change: 'STAFF_TPL_CHANGE', proceed: 'STAFF_TPL_PROCEED' };

const staffNoticeMode = () => { const m = String(process.env.STAFF_NOTIFY || '').trim(); return m === 'alimtalk' || m === 'lms' ? m : ''; };

// 개인정보 흔적 제거: 전화번호·이메일·URL
const scrub = (s) => String(s || '')
  .replace(/\b0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, '')
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '')
  .replace(/https?:\/\/\S+/gi, '')
  .replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// 지역은 시·도·시·군·구까지만(번지·도로명·건물은 버림)
function areaOnly(region) {
  const words = scrub(region).split(' ').filter(Boolean);
  const out = [];
  for (const w of words) {
    if (/\d/.test(w) || /(?:로|길|동|리|읍|면|번지|빌딩|타워|센터|호|층)$/.test(w) && out.length) break;
    out.push(w);
    if (out.length >= 2 || /(?:구|군)$/.test(w)) break;
  }
  return cut(out.join(' '), 20);
}

const won = (n) => Number(n).toLocaleString('ko-KR');

// 상담 id → 바로가기 값. id가 없거나 모양이 이상하면 'all'(보드는 상담 목록을 열고 "찾을 수 없음" 안내 — 보드 #133)
const chatParam = (sessionId) => { const sid = String(sessionId || ''); return /^[A-Za-z0-9-]{8,80}$/.test(sid) ? sid : 'all'; };
// 보드 상담 상세 바로가기. 보드 주소(https, 경로 없이)가 없거나 이상하면 빈 값
function boardLink(sessionId) {
  const base = String(process.env.BOARD_URL || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base)) return '';
  return `${base}/index.html?chat=${encodeURIComponent(chatParam(sessionId))}`;
}

/**
 * 알림 내용 만들기(보낼지 말지는 부르는 쪽 — 기존 전달 판단 그대로)
 * @param {{kind:'new'|'change'|'proceed', eventDate?:string, region?:string, items?:Array<{name:string,servings:number,unit?:string}>, menu?:string, subtotal?:number, needsCheck?:boolean, sessionId?:string, now?:Date}} o
 */
function buildNotice(o = {}) {
  const kind = KIND[o.kind] ? o.kind : 'new';
  const items = Array.isArray(o.items) ? o.items.filter((i) => i && i.name) : [];
  const first = items[0];
  const menu = first
    ? `${scrub(first.name)} ${Number(first.servings) || ''}${first.unit || (/커피|음료|세트|라떼|에이드|차$/.test(first.name) ? '잔' : '인분')}`.trim() + (items.length > 1 ? ` 외 ${items.length - 1}건` : '')
    : scrub(o.menu) || '확인 필요';
  const t = o.now instanceof Date ? o.now : new Date();
  const kst = new Date(t.getTime() + 9 * 3600 * 1000);
  const at = `${kst.getUTCMonth() + 1}/${kst.getUTCDate()} ${String(kst.getUTCHours()).padStart(2, '0')}:${String(kst.getUTCMinutes()).padStart(2, '0')}`;
  const vars = {
    '#{접수시각}': at,
    '#{행사일}': cut(scrub(o.eventDate), 20) || '미정',
    '#{지역}': areaOnly(o.region) || '미정',
    '#{메뉴}': cut(menu, 40),
    '#{금액}': Number.isFinite(Number(o.subtotal)) && Number(o.subtotal) > 0 ? `${won(o.subtotal)}원(부가세 별도)` : '담당자 확인 필요',
    '#{확인}': o.needsCheck ? '필요' : '없음',
  };
  const link = boardLink(o.sessionId);
  const text = [`[푸드트럭하우스] ${KIND[kind]}`, `${at} 접수`, `행사일 ${vars['#{행사일}']} · ${vars['#{지역}']}`, vars['#{메뉴}'], `예상 공급가 ${vars['#{금액}']}`, `담당자 확인 ${vars['#{확인}']}`, link || '보드 챗봇 상담에서 확인'].join('\n');
  return { kind, vars, link, chat: chatParam(o.sessionId), text };
}

const recipients = () => String(process.env.STAFF_ALERT_TO || '').split(',').map((x) => x.replace(/\D/g, '')).filter((x) => /^01\d{8,9}$/.test(x));

/** 직원 알림 보내기 → { ok, channel, reason, sent, failed } (예외를 던지지 않음) */
async function sendStaffNotice(notice) {
  const mode = staffNoticeMode();
  if (!mode) return { ok: false, reason: 'staff_notify_off' };
  const apiKey = process.env.SOLAPI_API_KEY, apiSecret = process.env.SOLAPI_API_SECRET;
  const from = String(process.env.SOLAPI_SENDER || '').replace(/\D/g, '');
  const to = recipients();
  if (!apiKey || !apiSecret || !from || !to.length) return { ok: false, reason: 'env_missing' };
  let base;
  if (mode === 'alimtalk') {
    const pfId = String(process.env.KAKAO_PFID || '').trim();
    const templateId = String(process.env[TPL_ENV[notice.kind]] || '').trim();
    if (!pfId || !templateId) return { ok: false, reason: 'env_missing' };
    // 버튼 주소의 상담 id는 변수로(템플릿 버튼: https://<보드 주소>/index.html?chat=#{상담}). 링크를 못 만들면 보내지 않음(승인 템플릿과 다른 변수 → 실패)
    if (!notice.link) return { ok: false, reason: 'board_link_missing' };
    base = { kakaoOptions: { pfId, templateId, variables: { ...notice.vars, '#{상담}': notice.chat }, disableSms: true } };
  } else {
    base = { type: 'LMS', subject: '푸드트럭 상담 알림', text: notice.text };
  }
  let sent = 0; const failed = [];
  for (const n of to) {
    try {
      const r = await solapiSend({ to: n, from, ...base });
      if (isOk(r.httpOk, r.result)) sent += 1; else failed.push(failReason(r.result, r.status));
    } catch (e) { failed.push(String((e && e.name) || 'error')); }
  }
  // 한 명이라도 받았으면 전달 성공(재시도 때 이미 받은 사람에게 중복이 가지 않게). 실패 사유는 남김
  return sent ? { ok: true, channel: mode, sent, failed: failed.length } : { ok: false, channel: mode, reason: failed[0] || 'send_failed', failed: failed.length };
}

module.exports = { buildNotice, sendStaffNotice, staffNoticeMode, boardLink, areaOnly };
