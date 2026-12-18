// src/notification/staff-notice.js — 직원용 짧은 상담 알림(SOLAPI 문자 SMS/LMS), 이슈 #263·#264
// 12-09 대표 결정: 직원 상담 알림은 문자 전용. 90바이트 이하면 SMS, 넘으면 LMS(보드 바로가기가 들어가면 보통 LMS).
// 켜는 조건: STAFF_ALERT_TO(담당자 번호)가 있으면 문자 알림이 기본(Slack 없는 운영). STAFF_NOTIFY=off면 끔(예전 Slack 경로).
// 카카오 알림톡 코드는 나중을 위해 남겨 두되 꺼 둠 — STAFF_NOTIFY=alimtalk 이고 STAFF_ALIMTALK_ENABLED=1 일 때만 씀(템플릿 심사 보류).
// 넣는 것(검증된 값만): 접수 종류·행사일·지역(지역 목록의 지명)·서버 계산 메뉴·수량·보드 바로가기
// 넣지 않는 것: 손님이 쓴 글 그대로(이름·전화·이메일·주소·메뉴 설명·대화). 검증 못 한 값은 "확인 필요"
// 환경변수: SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, STAFF_ALERT_TO(담당자 1명 — 여러 개 적어도 첫 번호만), BOARD_URL(https, 경로 없이)
//   운영(중계 모드): SMS_RELAY_URL·SMS_RELAY_TOKEN만 — 솔라피 키·발신번호·담당자 번호는 고정 IP 중계 서버(ops/sms-relay)에만 둠
// 중복 방지: 같은 접수(eventKey)·같은 수신자는 보내기 전에 보드 DB에 먼저 기록(선점)하고, 이미 기록된 건이면 보내지 않음(#264 GPT 검수 P0-3)
const crypto = require('crypto');
const { sendOne, relay } = require('./solapi.js');
const { claimNotices, settleNotices } = require('../integrations/notice-log.js');
const { REGION_KEYWORDS } = require('../quote/quote-engine.js');

const KIND = { new: '신규 상담', change: '상담 변경 요청', proceed: '고객 진행 요청' };
const TPL_ENV = { new: 'STAFF_TPL_NEW', change: 'STAFF_TPL_CHANGE', proceed: 'STAFF_TPL_PROCEED' };
const CHECK = '확인 필요';
const KIND_TAIL = '이 접수되었습니다.';

// 수신자: 처음엔 담당자 1명만(12-09 결정). 여러 번호를 적어도 첫 유효 번호만 씀 — 수신자별 부분 실패가 보드 표시를 가리지 않게(GPT P0-4)
const recipients = () => String(process.env.STAFF_ALERT_TO || '').split(',').map((x) => x.replace(/\D/g, '')).filter((x) => /^01\d{8,9}$/.test(x)).slice(0, 1);

// 'sms'(문자 — SMS/LMS 자동) / 'alimtalk'(보존용, 꺼 둠) / ''(끔 → 예전 경로)
function staffNoticeMode() {
  const m = String(process.env.STAFF_NOTIFY || '').trim().toLowerCase();
  if (m === 'off') return '';
  if (m === 'alimtalk' && process.env.STAFF_ALIMTALK_ENABLED === '1') return 'alimtalk';
  if (m === 'sms' || m === 'lms' || m === 'alimtalk') return 'sms';
  return String(process.env.STAFF_ALERT_TO || '').trim() || relay() ? 'sms' : '';
}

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
// 배식 시간: "11:00~14:00" 또는 "11:00" 모양만(그 밖·미정은 빈 값 — 문자에서 생략)
const safeTime = (t) => (/^\d{1,2}:\d{2}(\s*~\s*\d{1,2}:\d{2})?$/.test(String(t || '').trim()) ? String(t).trim().replace(/\s+/g, '') : '');

// 메뉴: 서버 계산 결과의 항목(메뉴판 이름)만. 없으면 확인 필요
function safeMenu(items) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && typeof i.name === 'string' && i.name && Number(i.servings) > 0);
  if (!list.length) return CHECK;
  const f = list[0];
  const unit = f.unit || (/커피|음료|세트|라떼|에이드|차$/.test(f.name) ? '잔' : '인분');
  const s = `${f.name} ${Number(f.servings)}${unit}` + (list.length > 1 ? ` 외 ${list.length - 1}건` : '');
  return s.length > 40 ? s.slice(0, 39) + '…' : s;
}

// 문자용 메뉴·수량 줄: 한 가지면 "메뉴:"·"수량:" 두 줄, 여러 가지면 메뉴마다 한 줄씩 수량을 붙임(최대 5줄 + 외 N건). 없으면 둘 다 확인 필요
const MAX_MENU_LINES = 5;
function menuLines(items) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && typeof i.name === 'string' && i.name && Number(i.servings) > 0);
  const unit = (i) => i.unit || (/커피|음료|세트|라떼|에이드|차$/.test(i.name) ? '잔' : '인분');
  const name = (i) => (i.name.length > 40 ? i.name.slice(0, 39) + '…' : i.name);
  if (!list.length) return [`메뉴: ${CHECK}`, `수량: ${CHECK}`];
  if (list.length === 1) return [`메뉴: ${name(list[0])}`, `수량: ${Number(list[0].servings)}${unit(list[0])}`];
  const shown = list.slice(0, MAX_MENU_LINES).map((i) => `- ${name(i)}: ${Number(i.servings)}${unit(i)}`);
  return ['메뉴·수량:', ...shown, ...(list.length > MAX_MENU_LINES ? [`- 외 ${list.length - MAX_MENU_LINES}건(보드에서 확인)`] : [])];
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
// 홈페이지 매니저 상담 화면(v2) 바로가기 — 새 상담(case) 문자에만. STAFF_LINK_URL(https 전체 주소)이 없거나 이상하면 빈 값 → 보드 링크
// 되돌리기: STAFF_LINK_URL을 지우고 재배포하면 보드 링크로 돌아감(M0 04 §3·08 C4)
function staffLink(caseId) {
  let u;
  try { u = new URL(String(process.env.STAFF_LINK_URL || '').trim()); } catch (e) { return ''; }
  if (u.protocol !== 'https:' || u.username || u.password) return '';
  u.searchParams.set('chat', chatParam(caseId));
  return u.toString();
}

/**
 * 알림 내용 만들기(보낼지 말지는 부르는 쪽 — 기존 전달 판단 그대로)
 * eventKey: 같은 접수를 다시 보낼 때 같은 값(대화형 = 상담 id + 알림 본문 지문, 간편 견적 = 신청 키). 중복 발송 방지 기록의 키
 * @param {{kind:'new'|'change'|'proceed', eventDate?:string, region?:string, items?:Array<{name:string,servings:number,unit?:string}>, subtotal?:number|null, needsCheck?:boolean, menuCheck?:boolean, sessionId?:string, eventKey?:string, source?:string, now?:Date}} o
 */
function buildNotice(o = {}) {
  const kind = KIND[o.kind] ? o.kind : 'new';
  const t = o.now instanceof Date ? o.now : new Date();
  const kst = new Date(t.getTime() + 9 * 3600 * 1000);
  const at = `${kst.getUTCMonth() + 1}/${kst.getUTCDate()} ${String(kst.getUTCHours()).padStart(2, '0')}:${String(kst.getUTCMinutes()).padStart(2, '0')}`;
  const sub = Number(o.subtotal);
  // 알림톡 템플릿 변수(보존용 — 지금은 쓰지 않음)
  const vars = {
    '#{접수시각}': at,
    '#{행사일}': safeDate(o.eventDate),
    '#{지역}': safeArea(o.region),
    '#{메뉴}': safeMenu(o.items),
    '#{금액}': o.subtotal != null && Number.isSafeInteger(sub) && sub > 0 ? `${won(sub)}원(부가세 별도)` : CHECK,
    '#{확인}': o.needsCheck ? '필요' : '없음',
  };
  const link = (o.caseLink && staffLink(o.sessionId)) || boardLink(o.sessionId);
  // 문자(12-10 가독성 개선 승인): 출처 / 안내 문구 / 날짜·시간·지역·메뉴·수량 각 줄 / 보드 바로가기. 모르는 값은 "확인 필요"
  const d = o.eventDate === 'multiple' ? '여러 날짜(보드 확인)' : vars['#{행사일}'] === CHECK ? CHECK : vars['#{행사일}'].replace(/^\d{4}-0?(\d+)-0?(\d+)$/, '$1/$2');
  // 다회 행사(#262·#289 관찰 A): 계산기 항목이 없어 메뉴·수량이 늘 '확인 필요'였음 → 손님이 말해 서버가 정리한 값으로 장소 수와 장소당 수량을 나눠 씀(모르는 칸만 확인 필요)
  const m = o.multi && typeof o.multi === 'object' ? o.multi : null;
  const one = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const area = m ? one(m.area) || CHECK : vars['#{지역}'];
  const itemLines = m ? [`메뉴: ${one(m.menu) || CHECK}`, `장소 수: ${Number.isSafeInteger(m.sites) && m.sites > 0 ? m.sites + '곳' : CHECK}`,
    `수량: ${Number.isSafeInteger(m.perSite) && m.perSite > 0 ? '장소당 ' + m.perSite + (m.unit === '인분' ? '인분' : m.unit === '잔' ? '잔' : one(m.unit)) : CHECK}`] : menuLines(o.items);
  const time = safeTime(o.time);
  const from = o.source === 'quick' ? '간편 견적' : '챗봇 상담';
  const text = [`[푸드트럭 ${from}]`, '', `${KIND[kind]}${KIND_TAIL}`, '', `날짜: ${d}`, `시간: ${time || CHECK}`, `지역: ${area}`,
    ...itemLines, ...(o.menuCheck ? ['※ 금액 확인 필요(화면 금액과 서버 계산이 다름)'] : []),
    // 실무 요청 089: 가스 사용 불가는 담당자 문자에도 표시(서버가 판정한 고정 문구만 — 손님 글은 넣지 않음)
    ...(o.gasNo === 'all' ? ['※ 가스 사용 불가 — 전기 조리 메뉴·장비 확인'] : o.gasNo === 'some' ? ['※ 가스 사용 불가 장소 있음 — 보드에서 확인'] : []), '', '보드 상담 바로가기', link || '보드에서 확인해 주세요'].join('\n');
  // 중복 방지 키 재료는 예전 짧은 본문 그대로(양식 변경으로 키가 바뀌지 않게 — eventKey를 안 넘긴 호출만 해당)
  const legacy = [`[푸드트럭 ${from}] ${KIND[kind]}`, `${d === CHECK ? '날짜 확인' : d}${time ? ' ' + time : ''} ${vars['#{지역}'] === CHECK ? '지역 확인' : vars['#{지역}']}`, vars['#{메뉴}'] === CHECK ? '메뉴 확인' : vars['#{메뉴}'] + (o.menuCheck ? ' · 금액 확인 필요' : ''), link || '보드에서 확인'].join('\n');
  const sid = String(o.sessionId || '');
  const sessionId = /^[A-Za-z0-9_-]{8,64}$/.test(sid) ? sid : '';
  // 키 재료: 원래 상담 id(모양 검사 전 값 — 긴 id도 구분) + 종류 + 접수 내용 전체(부르는 쪽이 넘긴 eventKey: 대화형 = 담당자용 접수 명세 전체, 간편 견적 = 신청 키).
  // 짧은 문자 본문만 쓰면 본문에 안 보이는 변경(시간·주소·요청사항)이 앞 접수와 같은 키가 되어 조용히 빠짐(리뷰 지적)
  const eventKey = crypto.createHash('sha256').update(['staff-notice', sid, kind, String(o.eventKey || legacy)].join('|')).digest('hex').slice(0, 40);
  return { kind, vars, link, chat: chatParam(sid), text, sessionId, eventKey, source: o.source === 'quick' ? 'quick' : 'chat' };
}

// 문자 바이트(솔라피·통신사 기준 EUC-KR: 영문·숫자·기호 1, 한글 등 2). 90바이트 이하면 SMS, 넘으면 LMS
const smsBytes = (s) => [...String(s)].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);
const textType = (s) => (smsBytes(s) <= 90 ? 'SMS' : 'LMS');

/**
 * 직원 알림 보내기 → { ok, state, channel, messageIds, reason, already? } (예외를 던지지 않음)
 * state: accepted(솔라피 발송 요청 접수 — 수신 완료 아님) / unknown(접수 여부 불명 — 다시 보내지 말 것) / failed(거절 — 다시 보내도 됨) / off
 * 순서: ① 기록 선점(같은 접수·수신자 키) ② 처음 선점한 경우만 발송 ③ 결과 기록. 이미 기록된 접수면 보내지 않고 그 상태를 돌려줌
 */
// 보낼 준비: 중계 모드면 서버가 키·번호를 가짐(알림톡은 중계 대상 아님). 아니면 솔라피 키·발신번호·담당자 번호가 모두 있어야 함
const ready = (from, to, mode) => (relay() ? mode !== 'alimtalk' : !!(process.env.SOLAPI_API_KEY && process.env.SOLAPI_API_SECRET && from && to.length));

async function sendStaffNotice(notice) {
  const mode = staffNoticeMode();
  if (!mode) return { ok: false, state: 'off', reason: 'staff_notify_off' };
  const from = String(process.env.SOLAPI_SENDER || '').replace(/\D/g, '');
  const to = recipients();
  const type = textType(notice.text);
  const channel = mode === 'alimtalk' ? 'alimtalk' : type.toLowerCase();
  const key = (i) => `${notice.eventKey}:${i}`;
  const base = { session_id: notice.sessionId || null, source: notice.source || 'chat', lead_kind: notice.kind, channel, event_key: notice.eventKey };
  // 보내기 전 설정 오류도 기록(recipient_no 0)으로 남겨 보드가 실패를 보게 함 — 다시 보내도 되는 실패
  const stop = async (reason) => {
    await claimNotices([{ ...base, notice_key: key(0) + ':' + reason, recipient_no: 0, accept_state: 'failed', final_state: 'failed', fail_reason: reason }]);
    return { ok: false, state: 'failed', channel, reason };
  };
  if (!ready(from, to, mode)) return stop('env_missing');
  let msg;
  if (mode === 'alimtalk') {
    const pfId = String(process.env.KAKAO_PFID || '').trim();
    const templateId = String(process.env[TPL_ENV[notice.kind]] || '').trim();
    if (!pfId || !templateId) return stop('env_missing');
    if (!notice.link) return stop('board_link_missing');
    // disableSms:false — 알림톡이 최종 실패하면 솔라피가 문자로 대신 보냄(제공자 대체 하나만)
    msg = { kakaoOptions: { pfId, templateId, variables: { ...notice.vars, '#{상담}': notice.chat }, disableSms: false } };
  } else {
    msg = type === 'SMS' ? { type, text: notice.text } : { type, subject: '푸드트럭 상담', text: notice.text };
  }
  // ① 선점: 같은 키가 이미 있으면(이전 요청·동시 요청) 그 상태를 받음.
  // DB가 이 키를 "처음 선점함(claimed:true)"이라고 분명히 답한 경우만 보냄. DB 설정 없음·장애·응답 유실·이상한 응답이면 보내지 않고 보류
  // — 중복 발송 금지(사용자 결정, GPT 검수 7543023799). 접수 원본(보드 상담 기록)은 따로 저장되므로 담당자는 보드 미처리 목록에서 봄
  const claim = await claimNotices([{ ...base, notice_key: key(1), recipient_no: 1, accept_state: 'sending', final_state: 'pending' }]);
  const mine = claim.ok && Array.isArray(claim.data) ? claim.data.find((r) => r && r.notice_key === key(1)) : null;
  if (!mine || (mine.claimed !== true && mine.claimed !== false)) return { ok: false, state: 'held', channel, reason: claim.skipped ? 'notice_db_off' : 'claim_unconfirmed' };
  const prior = mine.claimed === false ? mine : null;
  if (prior) {
    // 실패로 끝난 기록만 다시 보냄(같은 키를 다시 선점해 'sending'으로 돌림). 보내는 중·접수·불명은 보내지 않음
    const st = prior.accept_state;
    if (st !== 'failed') return { ok: st === 'accepted', state: st === 'accepted' ? 'accepted' : 'unknown', channel, already: true, messageIds: prior.message_id ? [prior.message_id] : [] };
    const again = await claimNotices([{ ...base, notice_key: key(1), recipient_no: 1, accept_state: 'sending', final_state: 'pending', retry_failed: true }]);
    const re = again.ok && Array.isArray(again.data) ? again.data.find((r) => r && r.notice_key === key(1)) : null;
    // 재선점을 확인 못 하면 보내지 않음 — 보내고도 기록이 failed로 남아 다음에 또 보내는 일 방지(리뷰 지적)
    if (re && re.claimed === false) return { ok: false, state: 'unknown', channel, already: true, reason: 'claimed_elsewhere' };
    // 첫 선점과 같은 규칙: claimed:true를 분명히 받은 때만 보냄. 없음·누락·문자열 등은 보류(GPT 재검수 7543250368)
    if (!re || re.claimed !== true) return { ok: false, state: 'held', channel, reason: 'reclaim_unconfirmed' };
  }
  // ② 발송
  const r = await sendOne({ ...(to[0] ? { to: to[0] } : {}), ...(from ? { from } : {}), ...msg });
  // ③ 결과 기록(선점한 행을 갱신). 기록이 실패하거나 0행이면 logged:false — 보드 기록은 'sending'으로 남고 DB가 10분 뒤 unknown으로 닫음(다시 안 보냄)
  const logged = await settleNotices([{ notice_key: key(1), message_id: r.messageId || null, accept_state: r.state,
    final_state: r.state === 'accepted' ? (r.code === '4000' ? 'delivered' : 'pending') : r.state, status_code: r.code || null, fail_reason: r.reason || null, balance_low: r.reason === 'balance_low' }]);
  const settled = logged.ok && logged.data === 1; // 키 하나를 갱신하므로 정확히 1행일 때만 기록 성공
  return { ok: r.state === 'accepted', state: r.state, channel, messageIds: r.messageId ? [r.messageId] : [], ...(r.state !== 'accepted' ? { reason: r.reason || 'send_failed' } : {}),
    ...(settled ? {} : { logged: false }) };
}

module.exports = { buildNotice, sendStaffNotice, staffNoticeMode, boardLink, staffLink, safeArea, safeDate, safeMenu, smsBytes, textType, recipients };
