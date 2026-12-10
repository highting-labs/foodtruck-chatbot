const crypto = require('crypto');
const { resolveSid } = require('../src/chat/session-id.js');
const { logLead } = require('../src/integrations/sheet-log.js');
const { logChat, withSidSource } = require('../src/integrations/chat-log.js');
const { checkRate } = require('../src/utils/rate-limit.js');
const { alertFailure, postLead, smsEnabled } = require('../src/notification/slack-alert.js');
const { buildNotice, sendStaffNotice, staffNoticeMode } = require('../src/notification/staff-notice.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const { verifyQuick, requestKey, buildRecord, VERIFY_LINE } = require('../src/quote/quick-verify.js');
const { issueReceipt, verifyReceipt } = require('../src/notification/delivery-receipt.js');
// 간편 견적 접수 문자가 안 나가면 담당자가 모름 → 슬랙으로 바로 알림(손님 이름·번호는 빼고, 11-23 잔액 0원 사고)
const smsFail = (reason) => alertFailure('sms', { where: '간편 견적 접수', reason });

function readRaw(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
    req.on('error', () => resolve(''));
  });
}

// 솔라피 HMAC-SHA256 서명 생성
function authHeader(apiKey, apiSecret) {
  const date = new Date().toISOString();
  const salt = crypto.randomBytes(32).toString('hex');
  const signature = crypto.createHmac('sha256', apiSecret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

// 솔라피 단일 발송 호출
async function solapiSend(message, apiKey, apiSecret) {
  const r = await fetch('https://api.solapi.com/messages/v4/send', {
    method: 'POST',
    headers: { Authorization: authHeader(apiKey, apiSecret), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  const result = await r.json().catch(() => ({}));
  return { httpOk: r.ok, status: r.status, result };
}

// 발송 성공 여부 판정 (HTTP + 솔라피 상태코드)
function isOk(httpOk, result) {
  if (!httpOk) return false;
  const code = result && (result.statusCode || (result.groupInfo && result.groupInfo.status));
  if (code && !String(code).startsWith('2')) return false;
  return true;
}

function pickReason(result, status) {
  return (result && (result.errorMessage || result.message)) || ('HTTP ' + status);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'POST only' }); return; }

  // 본문 파싱
  let data = req.body;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  if (!data || typeof data !== 'object') {
    const raw = await readRaw(req);
    try { data = JSON.parse(raw || '{}'); } catch (e) { data = {}; }
  }

  if (!data || typeof data !== 'object') data = {};

  // 상담 id 발급(#279): 화면은 견적을 보내기 전에 서버 표를 받아 둠(재시도·추가 정보가 같은 상담에 붙게).
  // 저장·발송이 없어 접수 제한(notify)과 따로, 인스턴스 기억만 쓰는 넉넉한 제한(sid). 막히면 화면은 접수를 보내지 않고 "전송 실패" 안내
  if (data.issueSid === 'quick') {
    const lim = await checkRate('sid', req);
    if (!lim.ok) { res.status(429).json({ ok: false, reason: 'too many', limited: lim.why }); return; }
    const r = resolveSid('', 'quick');
    if (!r.token) { await alertFailure('error', { where: '간편 견적 상담 번호 발급', reason: '서버 비밀값 없음 — 접수 불가' }); res.status(503).json({ ok: false, reason: 'sid_unavailable' }); return; }
    res.status(200).json({ ok: true, sid: r.token });
    return;
  }

  // 호출 횟수 제한 — 같은 사람이 연달아 누르거나 자동 프로그램이 보내면 문자·기록 없이 거절 (손님 화면: "전화로 문의" 안내)
  const rate = await checkRate('notify', req);
  if (!rate.ok) { res.status(429).json({ ok: false, reason: 'too many', limited: rate.why }); return; }

  // ── 서버 검증·명세(#248): 화면이 보낸 금액·문구는 믿지 않고, quick 입력을 서버 메뉴판·공용 계산기로 다시 계산 ──
  // quick이 없는 요청(배포 전 화면이 캐시된 손님)은 '서버 검증 안 됨'으로 표시하고 금액을 확정 값으로 쓰지 않음
  let v, rec, key, sidTok = '', sidSrc = '';   // sidTok: 이 신청의 서버 상담 번호 표 — 응답에 실어 화면이 그 뒤(추가 정보·재시도)에 씀
  if (data.quick && typeof data.quick === 'object') {
    v = verifyQuick(data.quick, await getMenuData());
    // 연락처 오류는 가격 검증과 별개 — 접수하지 않고 손님에게 다시 입력하게 함(화면도 같은 검사를 먼저 함)
    if (v.contactProblems.length) { res.status(400).json({ ok: false, reason: 'invalid_contact', problems: v.contactProblems }); return; }
    // 상담 번호가 없으면 신청을 구분할 수 없음 — 빈 번호를 공통으로 쓰지 않고 거절(화면은 보내기 전에 서버 표를 받음)
    if (!v.sid) { res.status(400).json({ ok: false, reason: 'invalid_sid' }); return; }
    // 서버 상담 id로(#279): 서버 표 → 그 id, 배포 전 화면 값 → 비밀값 UUID. 단 예전 서버가 그 값으로 영수증을 내준 신청(배포 전 접수의 재시도)은
    // 원래 id 그대로 — 신청 키·영수증·문자 선점 키가 같아 이미 간 채널을 다시 보내지 않음
    const proves = (raw) => !!(data.retry && typeof data.retry === 'object' && Object.keys(verifyReceipt('quick', requestKey({ ...v, sid: raw }), data.retry.receipt, RECEIPT_TTL_MS)).length);
    const sr = resolveSid(v.sid, 'quick', { proves });
    if (!sr.sid) { await alertFailure('error', { where: '간편 견적 접수', reason: '서버 비밀값 없음 — 상담 번호를 만들 수 없어 접수 불가' }); res.status(503).json({ ok: false, reason: 'sid_unavailable' }); return; }
    // 서명 없는 값은 예전 화면이 만들던 모양(quick- + 영숫자)만 받음 — 그 밖(전화번호 등)은 어느 화면도 만들지 않는 값이라 거절
    if (sr.how === 'derived' && !/^quick-[\w-]{6,60}(\.[\w-]{22})?$/.test(v.sid)) { res.status(400).json({ ok: false, reason: 'invalid_sid' }); return; }
    v = { ...v, sid: sr.sid };
    sidTok = sr.token; sidSrc = sr.src;
    key = requestKey(v);
    rec = buildRecord(v, { retry: !!data.retry });
    // 담당자 알림·보드 원문 끝에 신청 키 앞부분 — 저장 실패 장애 알림(같은 키)과 맞춰 이 글로 보드·시트에 옮겨 복구
    rec = { ...rec, text: `${rec.text}\n\n신청 키: ${key.slice(0, 8)} (복구·중복 확인용)` };
  } else {
    v = { status: 'legacy' };
    rec = legacyRecord(data);
    key = null;   // 예전 화면은 재시도 키가 없음 — 서버 기억 중복 막기 대상 아님
  }
  // 재시도: 서버가 앞서 서명해 준 영수증(같은 신청 키·유효기간)에 있는 채널만 '이미 전달됨'. 화면이 그냥 보낸 성공 표시는 믿지 않음
  const done = key && data.retry && typeof data.retry === 'object' ? { ...verifyReceipt('quick', key, data.retry.receipt, RECEIPT_TTL_MS) } : {};
  let release;
  if (key) {
    prune();
    // 같은 인스턴스에 같은 신청이 겹치면(연속 클릭·동시 요청) 보내는 중인 요청이 끝나길 기다림.
    // 깨어난 뒤 확인~등록 사이에 await가 없어 한 번에 한 요청만 보냄(뒤 요청은 새로 등록된 것을 다시 기다림)
    let seen;
    while ((seen = recent.get(key)) && !seen.settled) await seen.promise;
    if (seen) {
      const prev = seen.result;
      if (prev.complete) { res.status(200).json({ ...prev.body, duplicate: true, ...(sidTok ? { sid: sidTok } : {}) }); return; }
      // 끝나지 않은 신청(필수 채널 실패): 이 인스턴스가 직접 확인한 성공 채널만 건너뛰고 나머지만 다시 보냄
      for (const [c, s] of Object.entries((prev.body && prev.body.channels) || {})) if (s === 'ok') done[c] = 'ok';
    }
    const entry = { at: Date.now(), settled: false, result: null };
    entry.promise = new Promise((r) => { release = (x) => { entry.settled = true; entry.result = x; r(x); }; });
    recent.set(key, entry);
  }
  let out;
  try {
    // 아주 예전 화면(quick 없음): 화면이 보낸 번호도 서버 상담 id로만(#279). 번호가 없거나 비밀값이 없으면 상담 기록 없이 알림만
    const lr = !key && data.board && typeof data.board.sid === 'string' && data.board.sid.trim() ? resolveSid(data.board.sid, 'quick') : null;
    const sid = v.sid || (lr && lr.sid) || undefined;
    // 상담 기록 meta.sidSource(보드 #152): 이 신청 상담 id의 출처
    out = await withSidSource(sid, v.sid ? sidSrc : lr && lr.src, () => deliver({ v, rec, key, done, sid }));
  } catch (e) {
    out = { ok: false, complete: false, status: 502, body: { ok: false, reason: 'notify_error', verify: v.status, channels: done } };
  } finally {
    if (release) release(out || { complete: false, body: { channels: done } });
  }
  // 배포 전 접수(영수증으로 증명된 예전 번호)·열쇠 교체 뒤에도 화면이 서명된 표를 받아 추가 정보가 같은 상담에 붙게(#279 재검수)
  res.status(out.status).json(sidTok && out.body && typeof out.body === 'object' ? { ...out.body, sid: sidTok } : out.body);
};

// 같은 신청 겹침 막기(인스턴스 기억, 10분). 끝난 기록만 500건까지 두고 정리 — 보내는 중인 항목은 상한에서 빠지며,
// 동시에 보내는 수는 호출 제한(checkRate)이 막음(정확한 상한 아님). 서버리스 인스턴스 사이·응답 유실은 서명 영수증이 맡고,
// 영수증을 못 받은 경우(응답 유실)는 다시 보낼 때 중복 전달이 생길 수 있음(공용 저장소 없음 — PR에 한계 명시)
const DEDUP_MS = 10 * 60 * 1000, DEDUP_MAX = 500;
const RECEIPT_TTL_MS = 60 * 60 * 1000;   // 재시도 영수증 1시간
const recent = new Map();
function prune(now = Date.now()) {
  // 보내는 중인 요청은 지우지 않음(끝난 것만 정리)
  for (const [k, s] of recent) if (s.settled && (now - s.at > DEDUP_MS || recent.size >= DEDUP_MAX)) recent.delete(k);
}
module.exports._reset = () => recent.clear();   // 시험용
module.exports._size = () => recent.size;

// 채널 결과 → 'ok' | 'fail' | 'skip'(설정 없음) | 'unknown'(시간 초과 — 갔는지 모름, 성공으로 단정하지 않음)
const chState = (r) => (r && r.ok ? 'ok' : r && r.skipped ? 'skip' : r && r.timeout ? 'unknown' : 'fail');

// 예전 화면 요청: 손님 화면 글을 그대로 믿지 않음 — 검증 안 됨 표시, 보드에는 '계산 결과'로 남기지 않음
const LEGACY_LEAD = ['contactName', 'phone', 'region', 'venueStatus', 'serveTime', 'menu', 'eventDate', 'address', 'email', 'payMethod'];
function legacyRecord(data) {
  const msg = String(data.message || '새 견적 신청이 접수되었습니다.').slice(0, 1000);
  const vars = data.vars && typeof data.vars === 'object' ? data.vars : {};
  const b = data.board && typeof data.board === 'object' ? data.board : {};
  const s = (x) => String(x == null ? '' : x).slice(0, 500);
  // 이전 화면은 연락처를 서버가 검사하지 않았음 — 형식이 틀리면 접수는 남기되(누락 방지) 확인 필요 표시
  const phone = s(vars['연락처'] || (b.lead && b.lead.phone));
  const phoneNote = /^0\d{8,10}$/.test(phone.replace(/\D/g, '')) ? '' : '⚠️ 연락처 형식 확인 필요';
  const note = [VERIFY_LINE.legacy, phoneNote, s(vars['문의'])].filter(Boolean).join(' / ');
  return {
    text: `${VERIFY_LINE.legacy}${phoneNote ? '\n' + phoneNote : ''}\n${msg}`,
    sheet: { source: '선택형폼', contactName: s(vars['담당자']), phone: s(vars['연락처']), region: s(vars['지역']), menu: s(vars['내역']), quote: vars['금액'] ? `서버 미검증: ${s(vars['금액'])}` : '', datetime: s(vars['배식']), note: vars['담당자'] ? note : `${VERIFY_LINE.legacy} / ${msg}` },
    // 보드 접수 칸은 정해진 글자 칸만(금액·임의 필드 버림), 금액 칸은 '서버 미검증'으로 고정
    board: { lead: b.lead && typeof b.lead === 'object' ? { ...Object.fromEntries(LEGACY_LEAD.filter((k) => b.lead[k] != null).map((k) => [k, s(b.lead[k]).slice(0, 300)])), quote: '서버 미검증(이전 화면)', isUpdate: b.lead.isUpdate === true, note: [s(b.lead.note).slice(0, 300), VERIFY_LINE.legacy].filter(Boolean).join(' / ') } : null, quote: null, reply: '간편 견적(이전 화면): 서버 가격 검증 안 됨' },
  };
}

// 간편 견적 → 직원 알림 내용(개인정보 없음). 메뉴·수량은 서버가 메뉴판으로 계산한 견적(verified·mismatch)일 때만 —
// 검증 상태에 'ok'는 없음(quick-verify: verified|mismatch|review|unverifiable|consult|extra). mismatch는 화면 금액과 달라 '확인 필요' 표시
// 그 밖(review·unverifiable·consult·extra)은 손님 입력을 확정처럼 쓰지 않고 "메뉴 확인"
function quickNotice(v, rec, sid, key) {
  const q = rec.board && rec.board.quote;
  const lead = (rec.board && rec.board.lead) || {};
  const calc = !!(q && v && (v.status === 'verified' || v.status === 'mismatch') && Array.isArray(q.items));
  return buildNotice({ kind: lead.isUpdate ? 'change' : 'new', eventDate: lead.eventDate || (rec.sheet && rec.sheet.datetime) || '', time: lead.serveTime || '', region: (q && q.region) || (rec.sheet && rec.sheet.region) || '',
    items: calc ? q.items : [], subtotal: calc ? q.subtotal : null, menuCheck: calc && v.status === 'mismatch',
    needsCheck: !(calc && v.status === 'verified'), sessionId: sid, source: 'quick', ...(key ? { eventKey: 'quick:' + key } : {}) });
}

// 보드·시트·Slack(·문자)에 같은 서버 명세를 보냄. done(서버 영수증·이 인스턴스 기록으로 확인된 성공)에 있는 채널은 다시 보내지 않음
async function deliver({ v, rec, key, done, sid }) {
  const channels = {};
  let notice = null;   // 직원 알림 결과(accepted·unknown·failed) — 직원 알림 모드에서만
  const prior = Object.keys(done).filter((c) => done[c] === 'ok');
  // 직원 문자 모드: 문자 이벤트 키를 상담 기록에 먼저 남김 — 문자 결과(staff_notices 행)가 없어도 "문자 미확인 — 직접 확인"으로 구분(구형 기록엔 이 칸 없음, GPT 재검수 7543250368)
  const qn = staffNoticeMode() ? quickNotice(v, rec, sid, key) : null;
  // 1) 보드 상담 기록(원본 보존) — 필수 채널
  if (done.board) channels.board = 'ok';
  else {
    const tools = [];
    if (rec.board.lead) tools.push({ name: 'submit_lead', input: rec.board.lead, status: 'submitted' });
    if (rec.board.quote) tools.push({ name: 'calculate_quote', status: 'ok', ...rec.board.quote });
    // 재시도로 보드만 늦게 저장되면 앞서 성공한 채널을 같이 남김(담당자가 알림·시트와 같은 건임을 앎)
    const meta = { source: 'quick', verify: v.status, ...(key ? { requestKey: key } : {}), ...(prior.length ? { retry: { priorOk: prior } } : {}), ...(qn ? { noticeKey: qn.eventKey } : {}), tools };
    const r = await logChat({ sessionId: sid, page: 'quick', userText: rec.text.slice(0, 3000), reply: String(rec.board.reply).slice(0, 1000), meta }).catch((e) => ({ ok: false, error: String(e) }));
    channels.board = chState(r);
  }
  // 2) 구글 시트(선택 채널 — 설정 없으면 skip)
  channels.sheet = done.sheet ? 'ok' : chState(await logLead(rec.sheet).catch(() => ({ ok: false })));
  // 3) 담당자 알림(Slack) — 접수 성공 판단 기준
  // 앞서 문자로 담당자 알림이 간 신청(문자 사용 설정)은 재시도 때 Slack을 다시 부르지 않음 — 문자가 Slack 대체 경로(아래 sms 분기와 같은 정책)
  if (done.slack) channels.slack = 'ok';
  // 직원 알림톡(또는 임시 짧은 문자)이 켜져 있으면 그것이 담당자 알림 — 영수증 칸 이름(slack)은 호환을 위해 그대로 둠(#263)
  else if (!done.sms && staffNoticeMode()) {
    // 접수 여부 불명(시간 초과 등)은 다시 보내지 않도록 성공 칸에 넣고, 응답 notice에 unknown으로 남김(#264 검수)
    const n = await sendStaffNotice(qn);
    notice = n.state;
    channels.slack = n.state === 'accepted' || n.state === 'unknown' ? 'ok' : 'fail';
  }
  else if (!done.sms) channels.slack = chState(await postLead(rec.text));
  // 응답: 채널 상태 + 실제 성공한 채널만 담은 서버 서명 영수증(재시도 때 이것만 믿음)
  // complete: 필수 채널(담당자 알림·보드 상담 기록) 모두 성공 + 시트는 성공 또는 설정 없음
  const body = (extra) => {
    const receipt = key ? issueReceipt('quick', key, channels) : null;
    // already: 이번 요청에서 새로 보낸 채널 없이 서버 영수증·기록만으로 끝난 신청(화면: "이미 전달했어요")
    const already = isComplete() && Object.keys(channels).every((c) => done[c] === 'ok');
    return { ...extra, ...(notice ? { notice } : {}), verify: v.status, ...(key ? { key } : {}), channels, complete: isComplete(), ...(already ? { already: true } : {}), ...(receipt ? { receipt } : {}) };
  };
  const isComplete = () => (channels.slack === 'ok' || channels.sms === 'ok') && channels.board === 'ok' && (channels.sheet === 'ok' || channels.sheet === 'skip');
  const stored = async () => {
    // 알림은 갔지만 기록 저장 실패 — 담당자 장애 채널로 복구 안내(손님 정보 없이 신청 키 앞부분만). 같은 화면에서 다시 누르면 실패 채널만 다시 보냄
    if (channels.board !== 'ok' || channels.sheet === 'fail') await alertFailure('store', { where: '간편 견적 접수', reason: `보드 ${channels.board} / 시트 ${channels.sheet}${key ? ` / 신청 키 ${key.slice(0, 8)}` : ''}`, sessionId: sid });
  };
  // 직원 문자 모드: 문자는 "발송 요청 접수"일 뿐 담당자가 본다는 보장이 아님 → 손님 성공은 보드 저장까지 된 경우만(GPT 검수 P0-1·2).
  // 보드 저장 실패면 문자가 접수·불명이어도 실패 응답(영수증에는 알림 칸이 남아 다시 눌러도 문자는 다시 안 가고 보드만 다시 저장)
  if (staffNoticeMode() && channels.slack === 'ok') {
    const ns = notice || 'already';
    if (channels.board === 'ok') { await stored(); return { ok: true, complete: isComplete(), status: 200, body: body({ ok: true, channel: 'staff', notice: ns }) }; }
    await alertFailure('store', { where: '간편 견적 접수', reason: `보드 ${channels.board} / 직원 문자 ${ns}${key ? ` / 신청 키 ${key.slice(0, 8)}` : ''}`, sessionId: sid });
    return { ok: false, complete: false, status: 502, body: body({ ok: false, channel: 'staff', notice: ns, reason: 'board_failed' }) };
  }
  if (channels.slack === 'ok') { await stored(); return { ok: true, complete: isComplete(), status: 200, body: body({ ok: true, channel: 'slack' }) }; }
  // 직원 알림 모드: 예전 문자 경로(손님 정보가 든 알림톡·LMS)는 쓰지 않음. 보드에 저장됐으면 손님에겐 접수됨(담당자는 보드 미처리 목록에서 확인),
  // 보드 저장도 실패했으면 실패 응답(손님이 다시 누르면 실패한 채널만 다시 보냄)
  if (staffNoticeMode()) {
    await smsFail('staff_notice_failed');
    if (channels.board === 'ok') return { ok: true, complete: false, status: 200, body: body({ ok: true, channel: 'board', reason: 'staff_notice_failed' }) };
    return { ok: false, complete: false, status: 502, body: body({ ok: false, reason: 'staff_notice_failed' }) };
  }
  // 기본 Slack 전용: SOLAPI 알림톡/LMS 호출 및 실패 시 문자 대체발송도 하지 않는다.
  if (!smsEnabled()) {
    const reason = channels.slack === 'skip' ? 'slack_lead_not_configured' : channels.slack === 'unknown' ? 'slack_lead_unknown' : 'slack_lead_failed';
    await smsFail(reason);
    return { ok: false, complete: false, status: 502, body: body({ ok: false, reason }) };
  }
  // 문자 사용 설정에서 문자가 가면 담당자 알림은 된 것으로 봄(Slack 실패는 다시 보내지 않음 — 문자가 Slack 대체 경로)
  const sms = done.sms ? { ok: true, channel: 'sms' } : await sendSms(rec);
  channels.sms = sms.ok ? 'ok' : 'fail';
  if (sms.ok) { await stored(); return { ok: true, complete: isComplete(), status: 200, body: body({ ok: true, channel: sms.channel }) }; }
  await smsFail(sms.reason);
  return { ok: false, complete: false, status: sms.status || 502, body: body({ ok: false, reason: sms.reason, ...(sms.error ? { error: sms.error } : {}) }) };
}

// 문자(LEAD_SMS_ENABLED=true일 때만): 알림톡 → 실패 시 LMS. 내용은 서버 명세
async function sendSms(rec) {
  const apiKey = process.env.SOLAPI_API_KEY;
  const apiSecret = process.env.SOLAPI_API_SECRET;
  const from = (process.env.SOLAPI_SENDER || '').replace(/\D/g, '');
  const to = (process.env.ALERT_TO || '').replace(/\D/g, '');
  const pfId = (process.env.KAKAO_PFID || '').trim();
  const templateId = (process.env.KAKAO_TEMPLATE_ID || '').trim();
  const text = rec.text.slice(0, 1000);
  const s = rec.sheet;
  const v = s.contactName ? { 담당자: s.contactName, 연락처: s.phone, 지역: s.region, 배식: s.datetime, 전기: '', 내역: s.menu, 금액: s.quote, 문의: s.note } : null;

  if (!apiKey || !apiSecret || !from || !to) {
    return { ok: false, status: 500, reason: '환경변수 미설정(SOLAPI_*·ALERT_TO)', error: '환경변수가 비어 있습니다. SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, ALERT_TO 를 확인하세요.' };
  }

  // 문자(LMS) 메시지
  function lmsMessage() {
    return { to, from, text, type: 'LMS', subject: '푸드트럭 견적 신청' };
  }

  try {
    // 1) 알림톡 우선 발송 (pfId + templateId + 치환값이 모두 있을 때만)
    if (pfId && templateId && v) {
      const variables = {
        '#{담당자}': String(v['담당자'] || '-'),
        '#{연락처}': String(v['연락처'] || '-'),
        '#{지역}': String(v['지역'] || '-'),
        '#{배식}': String(v['배식'] || '-'),
        '#{전기}': String(v['전기'] || '-'),
        '#{내역}': String(v['내역'] || '-'),
        '#{금액}': String(v['금액'] || '-'),
        '#{문의}': String(v['문의'] || '없음'),
      };
      const ataMessage = {
        to, from,
        kakaoOptions: { pfId, templateId, variables, disableSms: true },
      };

      const ata = await solapiSend(ataMessage, apiKey, apiSecret);
      if (isOk(ata.httpOk, ata.result)) return { ok: true, channel: 'alimtalk' };

      // 알림톡 실패 시 → 문자로 대체발송 (리드 놓치지 않게)
      const sms = await solapiSend(lmsMessage(), apiKey, apiSecret);
      if (isOk(sms.httpOk, sms.result)) return { ok: true, channel: 'sms-fallback' };
      return { ok: false, reason: pickReason(sms.result, sms.status) || pickReason(ata.result, ata.status) };
    }

    // 2) 알림톡 조건 미충족 → 문자(LMS) 발송
    const sms = await solapiSend(lmsMessage(), apiKey, apiSecret);
    if (isOk(sms.httpOk, sms.result)) return { ok: true, channel: 'sms' };
    return { ok: false, reason: pickReason(sms.result, sms.status) };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}
