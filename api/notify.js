const crypto = require('crypto');
const { logLead } = require('../src/integrations/sheet-log.js');
const { logChat } = require('../src/integrations/chat-log.js');
const { checkRate } = require('../src/utils/rate-limit.js');
const { alertFailure, postLead, smsEnabled } = require('../src/notification/slack-alert.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const { verifyQuick, requestKey, buildRecord, VERIFY_LINE } = require('../src/quote/quick-verify.js');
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
  // 호출 횟수 제한 — 같은 사람이 연달아 누르거나 자동 프로그램이 보내면 문자·기록 없이 거절 (손님 화면: "전화로 문의" 안내)
  const rate = await checkRate('notify', req);
  if (!rate.ok) { res.status(429).json({ ok: false, reason: 'too many', limited: rate.why }); return; }

  // 본문 파싱
  let data = req.body;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  if (!data || typeof data !== 'object') {
    const raw = await readRaw(req);
    try { data = JSON.parse(raw || '{}'); } catch (e) { data = {}; }
  }

  if (!data || typeof data !== 'object') data = {};

  // ── 서버 검증·명세(#248): 화면이 보낸 금액·문구는 믿지 않고, quick 입력을 서버 메뉴판·공용 계산기로 다시 계산 ──
  // quick이 없는 요청(배포 전 화면이 캐시된 손님)은 '서버 검증 안 됨'으로 표시하고 금액을 확정 값으로 쓰지 않음
  let v, rec, key;
  if (data.quick && typeof data.quick === 'object') {
    v = verifyQuick(data.quick, await getMenuData());
    rec = buildRecord(v, { retry: !!data.retry });
    key = requestKey(v);
  } else {
    v = { status: 'legacy' };
    rec = legacyRecord(data);
    key = null;   // 예전 화면은 재시도 키가 없음 — 서버 기억 중복 막기 대상 아님
  }
  // 재시도: 같은 신청(같은 키)이면 앞서 성공한 채널은 건너뜀. 화면이 알려 준 성공 표시는 '건너뛰기'에만 씀(가격·접수 판단에는 안 씀)
  const doneFromClient = data.retry && typeof data.retry === 'object' && key && data.retry.key === key && data.retry.done && typeof data.retry.done === 'object' ? data.retry.done : {};
  if (key) {
    const seen = recent.get(key);
    if (seen && Date.now() - seen.at < DEDUP_MS) {
      // 같은 인스턴스에 같은 신청이 겹치면(연속 클릭·동시 요청) 앞 요청 결과를 그대로 씀
      const prev = await seen.promise;
      if (prev.ok) { res.status(200).json({ ...prev.body, duplicate: true }); return; }
      Object.assign(doneFromClient, Object.fromEntries(Object.entries(prev.body.channels || {}).filter(([, s]) => s === 'ok').map(([k]) => [k, true])));
    }
  }
  let release;
  if (key) recent.set(key, { at: Date.now(), promise: new Promise((r) => { release = r; }) });
  const out = await deliver({ v, rec, key, done: doneFromClient, sid: (v && v.sid) || (data.board && data.board.sid) || (key ? 'quick-' + key.slice(0, 16) : undefined) });
  if (release) release(out);
  if (key && !out.ok) recent.delete(key);   // 실패한 신청은 다음 재시도가 다시 보낼 수 있게
  res.status(out.status).json(out.body);
};

// 같은 신청 겹침 막기(인스턴스 기억, 10분). 서버리스라 인스턴스 사이에는 화면의 retry.done이 맡음
const DEDUP_MS = 10 * 60 * 1000;
const recent = new Map();
module.exports._reset = () => recent.clear();   // 시험용

// 채널 결과 → 'ok' | 'fail' | 'skip'(설정 없음) | 'unknown'(시간 초과 — 갔는지 모름, 성공으로 단정하지 않음)
const chState = (r) => (r && r.ok ? 'ok' : r && r.skipped ? 'skip' : r && r.timeout ? 'unknown' : 'fail');

// 예전 화면 요청: 손님 화면 글을 그대로 믿지 않음 — 검증 안 됨 표시, 보드에는 '계산 결과'로 남기지 않음
function legacyRecord(data) {
  const msg = String(data.message || '새 견적 신청이 접수되었습니다.').slice(0, 1000);
  const vars = data.vars && typeof data.vars === 'object' ? data.vars : {};
  const b = data.board && typeof data.board === 'object' ? data.board : {};
  const s = (x) => String(x == null ? '' : x).slice(0, 500);
  const note = [VERIFY_LINE.legacy, s(vars['문의'])].filter(Boolean).join(' / ');
  return {
    text: `${VERIFY_LINE.legacy}\n${msg}`,
    sheet: { source: '선택형폼', contactName: s(vars['담당자']), phone: s(vars['연락처']), region: s(vars['지역']), menu: s(vars['내역']), quote: vars['금액'] ? `서버 미검증: ${s(vars['금액'])}` : '', datetime: s(vars['배식']), note: vars['담당자'] ? note : `${VERIFY_LINE.legacy} / ${msg}` },
    board: { lead: b.lead && typeof b.lead === 'object' ? { ...b.lead, note: [b.lead.note, VERIFY_LINE.legacy].filter(Boolean).join(' / ') } : null, quote: null, reply: '간편 견적(이전 화면): 서버 가격 검증 안 됨' },
  };
}

// 보드·시트·Slack(·문자)에 같은 서버 명세를 보냄. done에 있는 채널은 이미 성공 — 다시 보내지 않음
async function deliver({ v, rec, key, done, sid }) {
  const channels = {};
  // 1) 보드 상담 기록(원본 보존) — 필수 채널
  if (done.board) channels.board = 'ok';
  else {
    const tools = [];
    if (rec.board.lead) tools.push({ name: 'submit_lead', input: rec.board.lead, status: 'submitted' });
    if (rec.board.quote) tools.push({ name: 'calculate_quote', status: 'ok', ...rec.board.quote });
    const meta = { source: 'quick', verify: v.status, ...(key ? { requestKey: key } : {}), tools };
    const r = await logChat({ sessionId: sid, page: 'quick', userText: rec.text.slice(0, 3000), reply: String(rec.board.reply).slice(0, 1000), meta }).catch((e) => ({ ok: false, error: String(e) }));
    channels.board = chState(r);
  }
  // 2) 구글 시트(선택 채널 — 설정 없으면 skip)
  channels.sheet = done.sheet ? 'ok' : chState(await logLead(rec.sheet).catch(() => ({ ok: false })));
  // 3) 담당자 알림(Slack) — 접수 성공 판단 기준
  channels.slack = done.slack ? 'ok' : chState(await postLead(rec.text));
  const base = { verify: v.status, ...(key ? { key } : {}), channels };
  const stored = async () => {
    if (channels.board !== 'ok' || channels.sheet === 'fail') await alertFailure('store', { where: '간편 견적 접수', reason: `보드 ${channels.board} / 시트 ${channels.sheet}`, sessionId: sid });
  };
  if (channels.slack === 'ok') { await stored(); return { ok: true, status: 200, body: { ok: true, channel: 'slack', ...base } }; }
  // 기본 Slack 전용: SOLAPI 알림톡/LMS 호출 및 실패 시 문자 대체발송도 하지 않는다.
  if (!smsEnabled()) {
    const reason = channels.slack === 'skip' ? 'slack_lead_not_configured' : channels.slack === 'unknown' ? 'slack_lead_unknown' : 'slack_lead_failed';
    await smsFail(reason);
    return { ok: false, status: 502, body: { ok: false, reason, ...base } };
  }
  const sms = await sendSms(rec);
  channels.sms = sms.ok ? 'ok' : 'fail';
  if (sms.ok) { await stored(); return { ok: true, status: 200, body: { ok: true, channel: sms.channel, ...base } }; }
  await smsFail(sms.reason);
  return { ok: false, status: sms.status || 502, body: { ok: false, reason: sms.reason, ...(sms.error ? { error: sms.error } : {}), ...base } };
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
