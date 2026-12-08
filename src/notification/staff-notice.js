// src/notification/staff-notice.js — 직원용 짧은 상담 알림(카카오 알림톡 또는 짧은 문자), 이슈 #263
// Slack을 쓸 수 없어 담당자 접수 알림을 알림톡으로 바꾼다. 기본은 꺼짐(STAFF_NOTIFY 미설정 → 기존 경로 그대로).
//   STAFF_NOTIFY=alimtalk : 알림톡. 알림톡이 최종 실패하면 솔라피가 같은 메시지를 문자로 대신 보냄(제공자 대체발송 하나만 —
//                           앱이 따로 문자를 다시 보내지 않으므로 같은 상담에 알림톡·문자가 둘 다 가지 않음)
//   STAFF_NOTIFY=lms      : 템플릿 승인 전 임시 — 같은 짧은 내용을 문자(LMS)로
// 넣는 것(검증된 값만): 접수 종류·접수 시각·행사일(YYYY-MM-DD)·지역(지역 목록의 지명)·서버 계산 메뉴·수량·예상 공급가·확인 필요·보드 바로가기
// 넣지 않는 것: 손님이 쓴 글 그대로(이름·전화·이메일·주소·메뉴 설명·대화). 검증 못 한 값은 "확인 필요"
// 환경변수: SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, STAFF_ALERT_TO(담당자 번호 — 처음엔 1명),
//   알림톡이면 KAKAO_PFID + STAFF_TPL_NEW / STAFF_TPL_CHANGE / STAFF_TPL_PROCEED, 바로가기 BOARD_URL(https 주소, 경로 없이)
const crypto = require('crypto');
const { sendOne } = require('./solapi.js');
const { addNotices } = require('../integrations/notice-log.js');
const { REGION_KEYWORDS } = require('../quote/quote-engine.js');

const KIND = { new: '신규 상담', change: '상담 변경 요청', proceed: '고객 진행 요청' };
const TPL_ENV = { new: 'STAFF_TPL_NEW', change: 'STAFF_TPL_CHANGE', proceed: 'STAFF_TPL_PROCEED' };
const CHECK = '확인 필요';

const staffNoticeMode = () => { const m = String(process.env.STAFF_NOTIFY || '').trim(); return m === 'alimtalk' || m === 'lms' ? m : ''; };

// 지역: 손님 글에서 지역 목록(출장비 권역 키워드)에 있는 지명만 뽑음 — 가장 앞에 나온 것. 없으면 확인 필요
function safeArea(text) {
  const t = String(text || '');
  let best = null;
  for (const words of Object.values(REGION_KEYWORDS)) for (const w of words) {
    const i = t.indexOf(w);
    if (i >= 0 && (!best || i < best.i || (i === best.i && w.length > best.w.length))) best = { i, w };
  }
  return best ? best.w : CHECK;
}

// 행사일: 서버가 정리한 YYYY-MM-DD만
const safeDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : CHECK);

// 메뉴: 서버 계산 결과의 항목(메뉴판 이름)만. 없으면 확인 필요
function safeMenu(items) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && typeof i.name === 'string' && i.name && Number(i.servings) > 0);
  if (!list.length) return CHECK;
  const f = list[0];
  const unit = f.unit || (/커피|음료|세트|라떼|에이드|차$/.test(f.name) ? '잔' : '인분');
  const s = `${f.name} ${Number(f.servings)}${unit}` + (list.length > 1 ? ` 외 ${list.length - 1}건` : '');
  return s.length > 40 ? s.slice(0, 39) + '…' : s;
}

const won = (n) => Number(n).toLocaleString('ko-KR');

// 상담 id → 바로가기 값. id가 없거나 모양이 이상하면 'all'(보드는 상담 목록을 엶 — 보드 #133)
const chatParam = (sessionId) => { const sid = String(sessionId || ''); return /^[A-Za-z0-9-]{8,80}$/.test(sid) ? sid : 'all'; };
// 보드 상담 상세 바로가기. 보드 주소(https, 경로 없이)가 없거나 이상하면 빈 값
function boardLink(sessionId) {
  const base = String(process.env.BOARD_URL || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base)) return '';
  return `${base}/index.html?chat=${encodeURIComponent(chatParam(sessionId))}`;
}

/**
 * 알림 내용 만들기(보낼지 말지는 부르는 쪽 — 기존 전달 판단 그대로)
 * @param {{kind:'new'|'change'|'proceed', eventDate?:string, region?:string, items?:Array<{name:string,servings:number,unit?:string}>, subtotal?:number|null, needsCheck?:boolean, sessionId?:string, now?:Date}} o
 */
function buildNotice(o = {}) {
  const kind = KIND[o.kind] ? o.kind : 'new';
  const t = o.now instanceof Date ? o.now : new Date();
  const kst = new Date(t.getTime() + 9 * 3600 * 1000);
  const at = `${kst.getUTCMonth() + 1}/${kst.getUTCDate()} ${String(kst.getUTCHours()).padStart(2, '0')}:${String(kst.getUTCMinutes()).padStart(2, '0')}`;
  const sub = Number(o.subtotal);
  const vars = {
    '#{접수시각}': at,
    '#{행사일}': safeDate(o.eventDate),
    '#{지역}': safeArea(o.region),
    '#{메뉴}': safeMenu(o.items),
    '#{금액}': o.subtotal != null && Number.isSafeInteger(sub) && sub > 0 ? `${won(sub)}원(부가세 별도)` : CHECK,
    '#{확인}': o.needsCheck ? '필요' : '없음',
  };
  const link = boardLink(o.sessionId);
  // 임시 문자: 짧게(종류·날짜·지역·대표 메뉴·바로가기). 날짜는 M/D
  const d = vars['#{행사일}'] === CHECK ? '날짜 확인' : vars['#{행사일}'].replace(/^\d{4}-0?(\d+)-0?(\d+)$/, '$1/$2');
  const text = [`[푸드트럭] ${KIND[kind]}`, `${d} ${vars['#{지역}'] === CHECK ? '지역 확인' : vars['#{지역}']}`, vars['#{메뉴}'] === CHECK ? '메뉴 확인' : vars['#{메뉴}'], link || '보드에서 확인'].join('\n');
  const sid = String(o.sessionId || '');
  return { kind, vars, link, chat: chatParam(sid), text, sessionId: /^[A-Za-z0-9_-]{8,64}$/.test(sid) ? sid : '', source: o.source === 'quick' ? 'quick' : 'chat' };
}

// 문자 바이트(솔라피·통신사 기준 EUC-KR: 영문·숫자·기호 1, 한글 등 2). 90바이트 이하면 SMS, 넘으면 LMS
const smsBytes = (s) => [...String(s)].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);
const textType = (s) => (smsBytes(s) <= 90 ? 'SMS' : 'LMS');

// 수신자: 쉼표로 여러 명 가능하지만 처음엔 1명. 같은 번호는 한 번만
const recipients = () => [...new Set(String(process.env.STAFF_ALERT_TO || '').split(',').map((x) => x.replace(/\D/g, '')).filter((x) => /^01\d{8,9}$/.test(x)))];

/**
 * 직원 알림 보내기 → { ok, state, channel, messageIds, accepted, failed, unknown, reason } (예외를 던지지 않음)
 * state: accepted(한 명 이상 솔라피 접수) / unknown(접수 여부 불명 — 다시 보내지 말 것) / failed(전부 거절 — 다시 보내도 됨) / off
 */
async function sendStaffNotice(notice) {
  const mode = staffNoticeMode();
  if (!mode) return { ok: false, state: 'off', reason: 'staff_notify_off' };
  // 발송 기록(보드 DB staff_notices) — 수신자별 1행. 보내기 전 설정 오류도 1행(recipient_no 0)으로 남겨 보드가 실패를 보게 함
  const row = (i, r, channel) => ({ notice_key: crypto.randomUUID(), session_id: notice.sessionId || null, source: notice.source || 'chat', lead_kind: notice.kind, channel, recipient_no: i,
    message_id: r.messageId || null, accept_state: r.state, final_state: r.state === 'accepted' ? (r.code === '4000' ? 'delivered' : 'pending') : r.state,
    status_code: r.code || null, fail_reason: r.reason || null, balance_low: r.reason === 'balance_low' });
  const stop = async (reason, channel) => { await addNotices([row(0, { state: 'failed', reason }, channel)]); return { ok: false, state: 'failed', channel: mode, reason }; };
  const from = String(process.env.SOLAPI_SENDER || '').replace(/\D/g, '');
  const to = recipients();
  const type = textType(notice.text);
  const channel = mode === 'alimtalk' ? 'alimtalk' : type.toLowerCase();
  if (!process.env.SOLAPI_API_KEY || !process.env.SOLAPI_API_SECRET || !from || !to.length) return stop('env_missing', channel);
  let base;
  if (mode === 'alimtalk') {
    const pfId = String(process.env.KAKAO_PFID || '').trim();
    const templateId = String(process.env[TPL_ENV[notice.kind]] || '').trim();
    if (!pfId || !templateId) return stop('env_missing', channel);
    // 버튼 주소의 상담 id는 변수(템플릿 버튼: https://<보드 주소>/index.html?chat=#{상담}). 보드 주소가 없으면 보내지 않음
    if (!notice.link) return stop('board_link_missing', channel);
    // disableSms:false — 알림톡이 최종 실패하면 솔라피가 문자로 대신 보냄(대체 문자 비용은 실패 때만)
    base = { kakaoOptions: { pfId, templateId, variables: { ...notice.vars, '#{상담}': notice.chat }, disableSms: false } };
  } else {
    base = type === 'SMS' ? { type, text: notice.text } : { type, subject: '푸드트럭 상담', text: notice.text };
  }
  const results = [];
  for (const n of to) results.push(await sendOne({ to: n, from, ...base }));
  await addNotices(results.map((r, i) => row(i + 1, r, channel)));
  const acc = results.filter((r) => r.state === 'accepted'), unk = results.filter((r) => r.state === 'unknown'), fail = results.filter((r) => r.state === 'failed');
  const state = acc.length ? 'accepted' : unk.length ? 'unknown' : 'failed';
  return { ok: state === 'accepted', state, channel, messageIds: acc.map((r) => r.messageId), accepted: acc.length, failed: fail.length, unknown: unk.length,
    ...(state !== 'accepted' || fail.length || unk.length ? { reason: (fail[0] || unk[0] || {}).reason || 'send_failed' } : {}) };
}

// Slack 없는 운영 장애 알림(손님에게 오류 답·접수 저장 실패 등) — 직원 번호로 짧은 문자. 손님 정보 없음.
// 같은 종류는 인스턴스당 10분에 1건만(장애가 이어져도 문자 폭주·비용 방지)
const lastOps = new Map();
async function sendOpsAlert(kind, where, now = Date.now()) {
  if (!staffNoticeMode()) return { ok: false, state: 'off' };
  if (now - (lastOps.get(kind) || 0) < 10 * 60 * 1000) return { ok: false, state: 'throttled' };
  const from = String(process.env.SOLAPI_SENDER || '').replace(/\D/g, '');
  const to = recipients();
  if (!process.env.SOLAPI_API_KEY || !process.env.SOLAPI_API_SECRET || !from || !to.length) return { ok: false, state: 'failed', reason: 'env_missing' };
  lastOps.set(kind, now);
  const base = String(process.env.BOARD_URL || '').trim().replace(/\/+$/, '');
  const text = [`[푸드트럭 챗봇 장애] ${String(where || '-').slice(0, 30)}`, /^https:\/\//.test(base) ? `${base}/index.html?chat=all` : '보드 상담 목록 확인'].join('\n');
  const results = [];
  for (const n of to) results.push(await sendOne({ to: n, from, type: textType(text), ...(textType(text) === 'LMS' ? { subject: '챗봇 장애' } : {}), text }));
  return { ok: results.some((r) => r.state === 'accepted'), state: results.some((r) => r.state === 'accepted') ? 'accepted' : 'failed' };
}

module.exports = { buildNotice, sendStaffNotice, sendOpsAlert, staffNoticeMode, boardLink, safeArea, safeDate, safeMenu, smsBytes, textType };
