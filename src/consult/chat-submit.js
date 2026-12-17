// src/consult/chat-submit.js — 대화상담 접수(M1 C5 2단계). 새 계약 턴(chat-turn.js)에서 모델이 submit_lead를 부르면
// 예전 접수(handleLead: 문자·시트 바로 발송) 대신 보드 chat_case_submit 한 번 → 회차·멱등·outbox는 보드 트랜잭션이 정함
// - 금액: 이번 턴의 calculate_quote 결과(마지막 ok)만 C2 snapshot으로. 계산이 없으면 금액 없는 consult
// - 연락처: 동의와 함께 받은 연락처 칸(turn.contact) 또는 이전 회차 연락처만. 모델이 적은 번호는 쓰지 않음(입구 가림과 같은 원칙)
// - 음료: 베이직 7종 선택(drinkChoice)이 정책 목록과 맞을 때만 그 줄 choices로(set-choices.js). 아니면 줄에 넣지 않고 메모로만
// - 담당자 문자: 보드가 만든 notice_key로 바로 1통(회수와 같은 본문 noticeFor). 고른 음료 구성은 문자에 넣지 않음(사용자 결정 12-17)
const { buildSnapshot, buildInfo, semanticFp, publicView, maskFreeText } = require('./snapshot.js');
const { caseCurrent, caseSubmit } = require('./board-rpc.js');
const { noticeFor } = require('./outbox.js');
const staff = require('../notification/staff-notice.js');
const { readContact } = require('./quick-input.js');
const { selectionMode, checkChoices } = require('./set-choices.js');
const { turnFp, CONSENT_VERSION } = require('./chat-turn.js');
const { EMAIL_SRC } = require('../inquiry/contact.js');
const EMAIL = new RegExp(`^${EMAIL_SRC}$`);

const RESULT = new Map([['new', 'created'], ['change', 'changed'], ['proceed', 'proceeded'], ['noop', 'noop']]);
const NOTICE_STATES = ['accepted', 'failed', 'unknown', 'held', 'off'];
const str = (v) => (typeof v === 'string' ? maskFreeText(v.trim()) : '');

/** drinkChoice 글 → 음료 이름 목록(손님이 고른 경우만). 기본 구성·변경 문의·미정은 null */
function pickedDrinks(text) {
  const t = String(text || '').trim();
  if (!t || /^(기본 구성|변경 문의)|미정|확인/.test(t)) return null;
  return t.split(/[,·/、]/).map((s) => s.trim()).filter(Boolean);
}

function chatQuote(calcs, menuData, drinkChoice) {
  const last = [...(calcs || [])].reverse().find((c) => c && c.status === 'ok');
  const quote = buildSnapshot(last || {}, menuData || {}, last ? { verifyState: 'verified' } : { quoteStatus: 'consult' });
  const drinks = pickedDrinks(drinkChoice);
  if (drinks) for (const line of quote.lines || []) {
    const row = { name: line.name };
    if (selectionMode(row) === 'pick' && !checkChoices(row, drinks)) line.choices = drinks;
  }
  return quote;
}

function serveRange(t) {
  const m = String(t || '').match(/(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/);
  return m ? { start: m[1].padStart(5, '0'), end: m[2].padStart(5, '0') } : {};
}

function chatInfo(input, contact) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.eventDate || '')) ? input.eventDate : null;
  return buildInfo({
    contact,
    event: { date: date || undefined, date_tbd: !date, ...serveRange(input.serveTime), region_label: str(input.region), address: str(input.address) },
    request: { inquiry: str(input.note), note: str(input.changes) },
  });
}

/** 연락처: 동의 턴의 연락처 칸 → 검증. 전화가 없고 이메일만 있으면 이메일로 */
function turnContact(raw, fallbackName) {
  if (!raw || typeof raw !== 'object') return { contact: null };
  const name = str(raw.name) || str(fallbackName) || '미기재';
  if (raw.phone) {
    const fields = []; const c = readContact({ ...raw, name }, fields);
    return fields.length ? { fields } : { contact: c };
  }
  const email = String(raw.email || '').trim().toLowerCase();
  if (email && email.length <= 120 && EMAIL.test(email)) return { contact: buildInfo({ contact: { name, email } }).contact };
  return { fields: [{ field: 'contact', reason: 'invalid' }] };
}

function boardError(d) {
  switch (d && d.error) {
    case 'auth': case 'session_conflict': return { status: 403, code: 'resume_invalid' };
    case 'stale': return { status: 409, code: 'stale_rev', latest: { rev: d.rev, snapshot: d.latest ? publicView(d.latest, d.latest_info, { gate: 'open' }) : null } };
    case 'idempotency_conflict': return { status: 409, code: 'idempotency_conflict' };
    case 'bad_request': return { status: 400, code: 'invalid', fields: [] };
    default: return { status: 503, code: 'store_unavailable' };
  }
}

async function immediateNotice(result, committed) {
  if (!result.notice_key) return 'off';
  if (result.replay || !committed) return staff.staffNoticeMode() ? 'unknown' : 'off';
  try {
    const sent = await staff.sendStaffNotice(noticeFor({ notice_key: result.notice_key, case_id: result.case_id, rev: result.rev, kind: result.result, source: 'chat', quote: committed.quote, info: committed.info }));
    return NOTICE_STATES.includes(sent && sent.state) ? sent.state : 'unknown';
  } catch { return 'unknown'; }
}

/**
 * → { ok:true, status, rev, quote_status, notice_state, snapshot, quote }   // quote = 보드에 넣은 원본(카드용)
 *   | { need:'contact' }                                                  // 첫 접수인데 동의+연락처가 없음 → 연락처 카드
 *   | { error:{ status, code, fields?, latest? } }
 */
async function submitChatCase({ turn, input = {}, calcs, menuData, messages, state, now = new Date() }) {
  try {
    const caseId = turn.caseId || turn.sid;
    let previous = null;
    if (turn.state === 'active') {
      const cur = await caseCurrent({ caseId });
      if (!cur.ok || !cur.data) return { error: { status: 503, code: 'store_unavailable' } };
      previous = cur.data;
    }
    const tc = turnContact(turn.contact, input.contactName);
    if (tc.fields) return { error: { status: 400, code: 'invalid', fields: tc.fields } };
    const contact = tc.contact || (previous && previous.info && previous.info.contact) || null;
    if (!contact || !(contact.phone || contact.email) || (turn.state !== 'active' && !turn.consent)) return { need: 'contact' };

    const quote = chatQuote(calcs, menuData, input.drinkChoice);
    const info = chatInfo(input, contact);
    const lastUser = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
    const r = await caseSubmit({ ...turn.cred, caseId, clientKey: turn.clientKey, bodyFp: turnFp(turn, messages, state), expectedRev: turn.expectedRev,
      kind: 'chat', via: turn.via, quote, info, fp: semanticFp(quote, info),
      consent: turn.consent ? { version: CONSENT_VERSION, at: now.toISOString() } : null, proceed: turn.proceed,
      logs: [{ role: 'user', content: (lastUser && String(lastUser.content).trim()) || '(내용 없음)', meta: { rk: turn.clientKey } }] });
    if (!r.ok) return { error: { status: 503, code: 'store_unavailable' } };
    const d = r.data;
    if (!d || !d.ok) return { error: boardError(d) };
    if (!RESULT.has(d.result) || !Number.isInteger(d.rev)) return { error: { status: 503, code: 'store_unavailable' } };

    let committed = { quote, info };
    if (d.replay || d.result === 'noop' || d.result === 'proceed') {
      const cur = await caseCurrent({ caseId });
      committed = cur.ok && cur.data && cur.data.rev === d.rev ? cur.data : null;
    }
    const notice_state = await immediateNotice(d, committed);
    return { ok: true, status: RESULT.get(d.result), rev: d.rev, quote_status: committed ? committed.quote.quote_status ?? null : null,
      notice_state, snapshot: committed ? publicView(committed.quote, committed.info, { gate: 'open' }) : null, quote: committed ? committed.quote : null };
  } catch {
    return { error: { status: 503, code: 'store_unavailable' } };
  }
}

module.exports = { submitChatCase, chatQuote, pickedDrinks, chatInfo };
