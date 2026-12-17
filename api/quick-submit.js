// 홈페이지 간편견적 접수(M0 §4-2, 10장 C-4·C-5). 보드 트랜잭션이 자격·멱등·회차를 결정한다.
const { createHash } = require('node:crypto');
const { guard, send, fail, readCredential } = require('../src/consult/http.js');
const { resumeCheck, caseCurrent, caseSubmit, caseReplay } = require('../src/consult/board-rpc.js');
const { buildInfo, semanticFp, publicView, maskFreeText } = require('../src/consult/snapshot.js');
const { noticeFor } = require('../src/consult/outbox.js');
const staff = require('../src/notification/staff-notice.js');
const { checkRate, LIMITS } = require('../src/utils/rate-limit.js');
const { readBody, maskRequest, readContact, readQuickInput, calculateQuick, quickSnapshot, getQuickMenuData, setMenuSource } = require('../src/consult/quick-input.js');

const CONSENT_VERSION = 'privacy-2025-12-04/consent-v1';
const VIA = ['home_quick', 'home_chat', 'chatbot_direct', 'unknown'];
const RESULT = new Map([['new', 'created'], ['change', 'changed'], ['proceed', 'proceeded'], ['noop', 'noop']]);
const NOTICE_STATES = ['accepted', 'failed', 'unknown', 'held', 'off'];
LIMITS['quick-submit'] = LIMITS.chat;
LIMITS['quick-submit-sid'] = { perMin: 5, perDay: Infinity, allDay: Infinity };

const project = (quote, info) => quote ? publicView(quote, info, { gate: 'open' }) : null;
const invalid = (res, fields) => fail(res, 400, 'invalid', { fields });
const unavailable = (res) => fail(res, 503, 'store_unavailable');

function submissionError(res, data) {
  switch (data?.error) {
    case 'auth':
    case 'session_conflict': return fail(res, 403, 'resume_invalid');
    case 'stale': return fail(res, 409, 'stale_rev', { latest: { rev: data.rev, snapshot: project(data.latest, data.latest_info) } });
    case 'idempotency_conflict': return fail(res, 409, 'idempotency_conflict');
    case 'bad_request': return invalid(res, []);
    default: return unavailable(res);
  }
}

function logsFor(parsed, clientKey) {
  const items = parsed.picks.map(({ line }) => `${line.name || '메뉴 확인'} ${line.qty}${line.unit}`).join(', ');
  const { event, request } = parsed.input;
  const summary = ['[간편견적]', event.date === 'undecided' ? '날짜 미정' : event.date,
    `${event.start}~${event.end}`, parsed.regionLabel, items || '메뉴 확인', request.inquiry, request.offMenu, request.note].filter(Boolean);
  return [{ role: 'user', content: maskFreeText(summary.join(' / ')), meta: { rk: clientKey } }];
}

async function immediateNotice(result, committed) {
  if (!result.notice_key) return 'off';
  if (result.replay || !committed) return staff.staffNoticeMode() ? 'unknown' : 'off';
  try {
    const { quote, info } = committed;
    const notice = noticeFor({ notice_key: result.notice_key, case_id: result.case_id, rev: result.rev, kind: result.result, source: 'quick', quote, info });
    // 확정 견적이 아니면 '견적 확인 필요'와 금액 생략은 noticeFor(C6)가 한 곳에서 처리 — 회수 문자와 같은 본문
    const sent = await staff.sendStaffNotice(notice);
    return NOTICE_STATES.includes(sent?.state) ? sent.state : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function handler(req, res) {
  const received = new Date();
  if (!guard(req, res, ['POST'])) return;
  const body = readBody(req.body);
  if (!body) return invalid(res, [{ field: 'body', reason: 'invalid' }]);
  const raw = maskRequest(body.input);
  const { sid, expected_rev, via, contact_mode, consent, menu_version, client_key } = body;
  const proceed = body.proceed === true;
  const fields = [];
  if (typeof sid !== 'string' || !sid) fields.push({ field: 'sid', reason: 'required' });
  if (typeof client_key !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(client_key) || maskFreeText(client_key) !== client_key) {
    fields.push({ field: 'client_key', reason: 'invalid' });
  }
  if (!Number.isInteger(expected_rev) || expected_rev < 0 || expected_rev > 2147483647) fields.push({ field: 'expected_rev', reason: 'invalid' });
  if (!VIA.includes(via)) fields.push({ field: 'via', reason: 'invalid' });
  if (!['keep', 'replace'].includes(contact_mode) || (expected_rev === 0 && contact_mode !== 'replace')) fields.push({ field: 'contact_mode', reason: 'invalid' });
  if (body.proceed !== undefined && !proceed) fields.push({ field: 'proceed', reason: 'invalid' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fields.push({ field: 'input', reason: 'required' });
  else if (contact_mode === 'keep' && Object.hasOwn(raw, 'contact')) fields.push({ field: 'contact', reason: 'not_allowed' });
  if (fields.length) return invalid(res, fields);

  const cred = readCredential(req, sid);
  if (!cred) return fail(res, 403, 'resume_invalid');
  if (consent !== undefined && consent?.version !== CONSENT_VERSION) return fail(res, 400, 'consent_version_invalid');
  if (expected_rev === 0 && !consent) return fail(res, 400, 'consent_required');

  const contact = contact_mode === 'replace' ? readContact(raw.contact, fields) : null;
  if (fields.length) return invalid(res, fields);
  const rate = await checkRate('quick-submit', req);
  if (!rate.ok) return fail(res, 429, 'rate_limited', { retry_after: rate.why === 'min' ? 60 : 3600 });

  try {
    const resume = await resumeCheck(cred);
    if (!resume.ok) return unavailable(res);
    if (!resume.valid) return fail(res, 403, 'resume_invalid');
    if (resume.state === 'draft') {
      if (contact_mode !== 'replace') return invalid(res, [{ field: 'contact_mode', reason: 'invalid' }]);
      if (!consent) return fail(res, 400, 'consent_required');
    }
    const sidRate = await checkRate('quick-submit-sid', { headers: { 'x-forwarded-for': sid } });
    if (!sidRate.ok) return fail(res, 429, 'rate_limited', { retry_after: 60 });

    const caseId = resume.caseId || sid;
    const data = await getQuickMenuData();
    const parsed = readQuickInput(raw, data, received.getTime());
    if (parsed.fields.length) return invalid(res, parsed.fields);
    let previous = null;
    if (resume.state === 'active') {
      const current = await caseCurrent({ caseId });
      if (!current.ok || !current.data) return unavailable(res);
      previous = current.data;
    }
    const info = buildInfo({ ...parsed.input, event: { ...parsed.input.event, region_label: parsed.regionLabel },
      contact: contact || previous?.info?.contact });
    if (contact_mode === 'keep' && !info.contact.phone) return invalid(res, [{ field: 'contact_mode', reason: 'replace_required' }]);

    const normalized = { sid, expected_rev, via, contact_mode, consent: consent?.version ?? null, proceed,
      input: contact ? { ...parsed.input, contact } : parsed.input };
    const bodyFp = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
    const items = parsed.picks.map(({ line, row, choices }, i) => {
      const mismatchedCategory = line.status === 'id_mismatch' && row;
      return { id: mismatchedCategory ? null : line.id, name: line.name, qty: line.qty,
        cat: mismatchedCategory ? parsed.input.items[i].cat : row?.cat ?? row?.category ?? parsed.input.items[i].cat, choices };
    });
    const quote = quickSnapshot(parsed, data, calculateQuick(parsed, data, received.getTime()));
    const r = await caseSubmit({ ...cred, caseId, clientKey: client_key, bodyFp, expectedRev: expected_rev, via, quote, info,
      fp: semanticFp({ items, options: parsed.input.options }, info), consent: consent ? { version: consent.version, at: received.toISOString() } : null,
      proceed, logs: logsFor(parsed, client_key) });
    if (!r.ok) return unavailable(res);
    const result = r.data;
    if (!result?.ok) return submissionError(res, result);
    if (!RESULT.has(result.result) || !Number.isInteger(result.rev)) return unavailable(res);

    let committed = { quote, info }, replayNotice = null;
    if (result.replay) {
      // 보드가 반환한 회차와 보유한 스냅샷의 회차가 같을 때만 고객에게 금액을 보낸다.
      committed = previous?.rev === result.rev ? previous : null;
      if (!committed && !previous) {
        const current = await caseCurrent({ caseId });
        if (current.ok && current.data?.rev === result.rev) committed = current.data;
      }
      if (!committed) {   // 그 요청이 만든 회차가 최신이 아니면 보드 replay 조회로 그 회차 견적을 복원(대화상담과 같은 계약). 실패하면 금액 없이
        const rp = await caseReplay({ ...cred, caseId, clientKey: client_key, bodyFp });
        if (rp.ok && rp.found && rp.match && rp.rev === result.rev && rp.quote) { committed = { quote: rp.quote, info: rp.info }; replayNotice = rp.notice_state || null; }
      }
    } else if (result.result === 'noop' || result.result === 'proceed') {
      committed = previous?.rev === expected_rev ? previous : null;
    }
    const notice_state = replayNotice || await immediateNotice(result, committed);
    const comparedVersion = result.replay ? committed?.quote?.menu_version : quote.menu_version;
    const price_changed = typeof menu_version === 'string' && comparedVersion != null && menu_version !== comparedVersion;
    return send(res, 200, { ok: true, status: RESULT.get(result.result), sid, rev: result.rev,
      quote_status: committed?.quote?.quote_status ?? null, snapshot: project(committed?.quote, committed?.info), notice_state,
      ...(result.replay ? { replay: true, ...(previous && previous.rev !== result.rev ? { latest_rev: previous.rev } : {}) } : {}),
      ...(price_changed ? { price_changed: true } : {}) });
  } catch {
    return unavailable(res);
  }
}

handler.setMenuSource = setMenuSource;
module.exports = handler;
