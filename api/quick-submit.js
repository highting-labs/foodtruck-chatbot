// 홈페이지 간편견적 접수(M0 §4-2, 10장 C-4·C-5). 보드 트랜잭션이 자격·멱등·회차를 결정한다.
const { createHash } = require('node:crypto');
const { guard, send, fail, readCredential } = require('../src/consult/http.js');
const { resumeCheck, caseCurrent, caseSubmit, caseReplay } = require('../src/consult/board-rpc.js');
const { buildInfo, semanticFp, publicView, maskFreeText } = require('../src/consult/snapshot.js');
const { stableJson } = require('../src/consult/catalog.js');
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
    // 요청 지문은 화면이 보낸 원래 요청으로 고정(GPT 최종 P1-2): 메뉴·가격·날짜 해석이 바뀌어도 같은 요청이면 같은 지문
    const bodyFp = createHash('sha256').update(stableJson({ sid, expected_rev, via, contact_mode, consent: consent?.version ?? null, proceed, input: body.input })).digest('hex');
    // 이미 커밋된 같은 요청(응답 유실 뒤 재전송)은 메뉴·날짜 검증보다 먼저 처음 결과를 돌려줌 — 그 사이 메뉴·가격·날짜가 바뀌어도 400이 아님
    if (resume.state === 'active') {
      const rp = await caseReplay({ ...cred, caseId, clientKey: client_key, bodyFp });
      if (!rp.ok) return unavailable(res);
      if (rp.error === 'auth') return fail(res, 403, 'resume_invalid');
      if (rp.error) return invalid(res, []);
      if (rp.found && !rp.match) return fail(res, 409, 'idempotency_conflict');
      if (rp.found) {
        if (!RESULT.has(rp.result) || !Number.isInteger(rp.rev)) return unavailable(res);
        let saved = rp.quote ? { quote: rp.quote, info: rp.info } : null, latestRev = null;
        const current = await caseCurrent({ caseId });
        if (current.ok && current.data) { latestRev = current.data.rev; if (!saved && current.data.rev === rp.rev) saved = current.data; }
        const price_changed = typeof menu_version === 'string' && saved?.quote?.menu_version != null && menu_version !== saved.quote.menu_version;
        return send(res, 200, { ok: true, status: RESULT.get(rp.result), sid, rev: rp.rev,
          quote_status: saved?.quote?.quote_status ?? null, snapshot: project(saved?.quote, saved?.info), notice_state: rp.notice_state || 'unknown',
          replay: true, ...(latestRev != null && latestRev !== rp.rev ? { latest_rev: latestRev } : {}), ...(price_changed ? { price_changed: true } : {}) });
      }
    }
    let previous = null;
    if (resume.state === 'active') {
      const current = await caseCurrent({ caseId });
      if (!current.ok || !current.data) return unavailable(res);
      previous = current.data;
    }
    // 보드 판(version)으로 계산 → 접수. 그 사이 보드 메뉴·가격이 바뀌어 reprice면 메뉴를 다시 읽어 한 번만 다시 계산·제출(GPT 최종 P1-1)
    let data = await getQuickMenuData(), parsed, info, quote, result;
    for (let attempt = 0; ; attempt++) {
      if (typeof data.version !== 'string' || !data.version) return fail(res, 503, 'menu_unavailable');   // 공개 뷰·사본(판 없음)으로는 새 경로 접수 안 함
      parsed = readQuickInput(raw, data, received.getTime());
      if (parsed.fields.length) return invalid(res, parsed.fields);
      info = buildInfo({ ...parsed.input, event: { ...parsed.input.event, region_label: parsed.regionLabel },
        contact: contact || previous?.info?.contact });
      if (contact_mode === 'keep' && !info.contact.phone) return invalid(res, [{ field: 'contact_mode', reason: 'replace_required' }]);
      const items = parsed.picks.map(({ line, row, choices }, i) => {
        const mismatchedCategory = line.status === 'id_mismatch' && row;
        return { id: mismatchedCategory ? null : line.id, name: line.name, qty: line.qty,
          cat: mismatchedCategory ? parsed.input.items[i].cat : row?.cat ?? row?.category ?? parsed.input.items[i].cat, choices };
      });
      quote = quickSnapshot(parsed, data, calculateQuick(parsed, data, received.getTime()));
      const r = await caseSubmit({ ...cred, caseId, clientKey: client_key, bodyFp, expectedRev: expected_rev, via, quote, info,
        fp: semanticFp({ items, options: parsed.input.options }, info), consent: consent ? { version: consent.version, at: received.toISOString() } : null,
        proceed, logs: logsFor(parsed, client_key) });
      if (!r.ok) return unavailable(res);
      result = r.data;
      if (result?.error !== 'reprice') break;
      if (attempt >= 1) return fail(res, 409, 'price_changed');   // 다시 계산해도 판이 또 바뀜 — 손님에게 새로 확인 요청
      data = await getQuickMenuData({ fresh: true });
    }
    if (!result?.ok) return submissionError(res, result);
    if (!RESULT.has(result.result) || !Number.isInteger(result.rev)) return unavailable(res);
    // 보드가 확정한 금액 판정(verified/unverified/mismatch)을 응답·카드·문자에 그대로(GPT 최종 P1-3). 칸이 없으면 확정으로 보지 않음
    const verdict = { verify_state: ['verified', 'unverified', 'mismatch'].includes(result.verify_state) ? result.verify_state : 'unverified',
      verify_reason: Array.isArray(result.verify_reason) ? result.verify_reason : [] };
    quote = { ...quote, ...verdict };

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
    } else if (result.result === 'noop') {
      committed = previous?.rev === expected_rev ? { ...previous, quote: previous.quote && { ...previous.quote, ...verdict } } : null;
    } else if (result.result === 'proceed') {
      // 보드 확정(12-18): proceed 회차 스냅샷은 이번에 다시 계산해 보낸 견적(p_quote) — 가격이 바뀐 뒤의 진행 요청이 옛 금액을 올리지 않게. 정보는 최신 그대로
      committed = { quote, info: previous?.info ?? info };
    }
    const notice_state = replayNotice || await immediateNotice(result, committed);
    const comparedVersion = result.replay ? committed?.quote?.menu_version : quote.menu_version;   // 화면이 본 판과 접수한 판이 다르면 알림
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
