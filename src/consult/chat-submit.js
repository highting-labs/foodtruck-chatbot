// src/consult/chat-submit.js — 대화상담 접수(M1 C5 2단계). 새 계약 턴(chat-turn.js)에서 모델이 submit_lead를 부르면
// 예전 접수(handleLead: 문자·시트 바로 발송) 대신 보드 chat_case_submit 한 번 → 회차·멱등·outbox는 보드 트랜잭션이 정함
// - 금액: 이번 턴의 calculate_quote 결과(마지막 ok)만 C2 snapshot으로. 계산이 없으면 이전 회차 견적 유지(진행·연락처만 바뀐 턴), 이전도 없으면 금액 없는 consult
// - 정보: 이번에 말한 값만 덮고 나머지는 이전 회차(간편견적 포함) 값 유지 — 지역 key·전기·시간 등이 대화 접수로 지워지지 않게(GPT #346)
// - 공통 접수기(coordinator): 새 계약 턴의 모든 handleLead 호출이 여기로(chat-context.js). 한 턴에 보드 접수는 한 번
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
const { proceedIntent } = require('../chat/lead-marks.js');
const { CLASSIC_DRINKS } = require('../knowledge/knowledge.js');
const { EMAIL_SRC } = require('../inquiry/contact.js');
const EMAIL = new RegExp(`^${EMAIL_SRC}$`);
// 판이 바뀌어 보드가 거절(reprice)했을 때 메뉴를 다시 읽고 마지막 계산을 새 가격으로 다시 함(GPT 최종 P1-1). 시험에서 바꿔 끼울 수 있게 묶음
const deps = {
  reload: () => require('../menu/menu-source.js').getMenuData({ fresh: true }),
  recalc: (input) => require('../quote/quote-engine.js').calculateQuote(input),
};
const VERDICTS = ['verified', 'unverified', 'mismatch'];
const verdictOf = (d) => ({ verify_state: VERDICTS.includes(d && d.verify_state) ? d.verify_state : 'unverified',
  verify_reason: Array.isArray(d && d.verify_reason) ? d.verify_reason : [] });

const RESULT = new Map([['new', 'created'], ['change', 'changed'], ['proceed', 'proceeded'], ['noop', 'noop']]);
const NOTICE_STATES = ['accepted', 'failed', 'unknown', 'held', 'off'];
const str = (v) => (typeof v === 'string' ? maskFreeText(v.trim()) : '');

/** drinkChoice 글 → 음료 이름 목록(손님이 고른 경우만). 기본 구성·변경 문의·미정은 null */
function pickedDrinks(text) {
  const t = String(text || '').trim();
  if (!t || /^(기본 구성|변경 문의)|미정|확인/.test(t)) return null;
  return t.split(/[,·/、]/).map((s) => s.trim()).filter(Boolean);
}

// 모델이 drinkChoice를 비우고 음료를 메모에만 적은 경우(실제 모델 R5): 손님 글에서 음료 목록 이름을 나온 순서대로 찾음(긴 이름 먼저 — "라떼" 안의 짧은 이름 중복 방지)
function drinksInText(text) {
  const t = String(text || ''), taken = [], found = [];
  for (const name of [...CLASSIC_DRINKS].sort((a, b) => b.length - a.length)) {
    let i = t.indexOf(name);
    while (i >= 0 && taken.some(([s, e]) => i < e && i + name.length > s)) i = t.indexOf(name, i + 1);
    if (i >= 0) { taken.push([i, i + name.length]); found.push([i, name]); }
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, n]) => n);
}

// 서버 계산 입력(calculate_quote가 검사해 계산한 조건)만 견적에 같이 남김 — 가격이 바뀐 뒤 새 계산이 없는 턴(진행·연락처)도 같은 조건으로 최신 가격을 다시 계산하려고(GPT 재검수 P1-01)
const CALC_KEYS = ['milkDrinks', 'items', 'region', 'eventDate', 'startTime', 'endTime', 'serviceHours', 'powerAvailable', 'venueStatus', 'sideBanners', 'extras', 'offMenu', 'topUpAgreed', 'ownGenerator'];
function calcInputOf(input) {
  if (!input || typeof input !== 'object') return null;
  const out = Object.fromEntries(CALC_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, k === 'offMenu' ? maskFreeText(String(input[k] || '')) : input[k]]));
  return Array.isArray(out.items) && out.items.length ? JSON.parse(JSON.stringify(out)) : null;
}

function chatQuote(calcs, menuData, drinkChoice, previousQuote, userTexts = []) {
  const last = [...(calcs || [])].reverse().find((c) => c && c.status === 'ok');
  const quote = last ? buildSnapshot(last, menuData || {}, { verifyState: 'verified' })
    : previousQuote ? JSON.parse(JSON.stringify(previousQuote))   // 새 계산이 없는 턴(진행·연락처·메모): 이전 회차 견적 그대로
    : buildSnapshot({}, menuData || {}, { quoteStatus: 'consult' });
  if (last) { const ci = calcInputOf(last._input); if (ci) quote.calc_input = ci; else delete quote.calc_input; }
  const typed = pickedDrinks(drinkChoice);
  const picked = ((previousQuote && previousQuote.lines) || []).filter((l) => Array.isArray(l.choices) && l.choices.length);
  const before = new Map([...picked.map((l) => [`n:${l.name}`, l.choices]), ...picked.filter((l) => l.qid != null).map((l) => [`q:${l.qid}`, l.choices])]);
  for (const line of quote.lines || []) {
    const row = { name: line.name };
    if (selectionMode(row) !== 'pick') continue;
    const fromText = [...userTexts].reverse().map(drinksInText).find((d) => d.length && !checkChoices(row, d));
    const kept = before.get(`q:${line.qid}`) || before.get(`n:${line.name}`);   // 같은 세트를 다시 계산한 경우 이전 회차에 고른 음료 유지
    const drinks = typed && !checkChoices(row, typed) ? typed : fromText || (kept && !checkChoices(row, kept) ? kept : null);
    if (drinks) line.choices = drinks;
  }
  return quote;
}

function serveRange(t) {
  const m = String(t || '').match(/(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/);
  return m ? { start: m[1].padStart(5, '0'), end: m[2].padStart(5, '0') } : {};
}

function chatInfo(input, contact, previousInfo) {
  const prev = buildInfo(previousInfo || {});
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.eventDate || '')) ? input.eventDate : null;
  const next = buildInfo({
    contact,
    event: { date: date || undefined, date_tbd: !date, ...serveRange(input.serveTime), region_label: str(input.region), address: str(input.address) },
    request: { inquiry: str(input.note), note: str(input.changes) },
  });
  // 비어 있는 값은 이전 회차 값 유지(날짜 미정도 이전에 날짜가 있으면 유지)
  const keep = (a, b) => Object.fromEntries(Object.keys({ ...a, ...b }).map((k) => [k, a[k] === '' || a[k] == null ? b[k] : a[k]]));
  const event = keep(next.event, prev.event);
  if (!date && prev.event.date) { event.date = prev.event.date; event.date_tbd = false; }
  else if (date) event.date_tbd = false;
  // 전기·가스: 대화 접수 입력에는 칸이 없음 → 이전 회차 값 그대로(없으면 미확인)
  return { contact: next.contact, event, power: previousInfo ? prev.power : next.power, request: keep(next.request, prev.request) };
}

// 지문용 옵션: 요금 줄 금액이 아니라 수량·선택(가격이 바뀌어도 지문이 같게, C2 semanticFp와 같은 칸)
function optionsOf(quote) {
  const lines = (quote && quote.lines) || [];
  const qty = (re) => lines.filter((l) => re.test(String(l.name || ''))).reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const sides = lines.filter((l) => /현수막/.test(String(l.name || ''))).flatMap((l) => l.choices || []).join(' ');
  return { xbanner: qty(/X\s*배너|엑스\s*배너/i), stickerBundles: qty(/스티커/), sector: qty(/섹터/), monitor: qty(/모니터/),
    booth: qty(/부스/), generator: qty(/발전기/) > 0, bannerLeft: /좌/.test(sides), bannerRight: /우/.test(sides) };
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

    const userTexts = (messages || []).filter((m) => m && m.role === 'user').map((m) => String(m.content || ''));
    // 행사 지역·날짜·시간은 이번 턴 마지막 유효 계산을 따름(견적과 행사 정보가 어긋나지 않게, Codex C5)
    const ci = ([...(calcs || [])].reverse().find((c) => c && c.status === 'ok') || {})._input || null;
    const info = chatInfo(ci ? { ...input, region: ci.region || input.region, eventDate: ci.eventDate || input.eventDate,
      ...(ci.startTime && ci.endTime ? { serveTime: `${ci.startTime}~${ci.endTime}` } : {}) } : input, contact, previous && previous.info);
    const lastUser = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
    const proceed = turn.proceed || proceedIntent(lastUser ? String(lastUser.content) : '');
    let quote, d, repriced = false;
    for (let attempt = 0; ; attempt++) {
      // 보드 판(version)이 없는 메뉴(공개 뷰·사본)로는 새 경로 접수를 하지 않음(GPT 최종 P1-1)
      if (!menuData || typeof menuData.version !== 'string' || !menuData.version) return { error: { status: 503, code: 'menu_unavailable' } };
      quote = chatQuote(calcs, menuData, input.drinkChoice, previous && previous.quote, userTexts);
      // body_fp는 입구에서 가림·모델 처리 전에 고정한 값(turn.bodyFp). 손님 글은 보드 p_logs로만(회차 log_ids 연결) — 같은 턴 logChat은 손님 줄을 빼고 답만 남김(중복 제거, 보드 합의)
      const r = await caseSubmit({ ...turn.cred, caseId, clientKey: turn.clientKey, bodyFp: turn.bodyFp || turnFp(turn, messages, state), expectedRev: turn.expectedRev,
        kind: 'chat', via: turn.via, quote, info, fp: semanticFp({ items: (quote.lines || []).filter((l) => ['menu', 'set', 'drink'].includes(l.type)), options: optionsOf(quote) }, info),
        consent: turn.consent ? { version: CONSENT_VERSION, at: now.toISOString() } : null, proceed,
        logs: [{ role: 'user', content: maskFreeText(String((lastUser && lastUser.content) || '').trim()) || '(내용 없음)', meta: { rk: turn.clientKey } }] });
      if (!r.ok) return { error: { status: 503, code: 'store_unavailable' } };
      d = r.data;
      if (!d || d.error !== 'reprice') break;
      if (attempt >= 1) return { error: { status: 409, code: 'price_changed' } };
      // 새 판으로 다시 읽고 이번 턴 마지막 계산을 같은 조건으로 다시(서버 계산만 — 모델을 다시 부르지 않음). 다시 계산이 안 되면 손님에게 확인 요청
      menuData = await deps.reload();
      // 이번 턴 계산이 없으면(진행·연락처 턴) 이전 회차에 남긴 서버 계산 입력으로 다시 계산(GPT 재검수 P1-01). 입력을 되살릴 수 없으면 옛 견적으로 다시 내지 않고 바로 손님 재확인
      const last = [...(calcs || [])].reverse().find((c) => c && c.status === 'ok');
      const input0 = last ? last._input : previous && previous.quote && calcInputOf(previous.quote.calc_input);
      const again = input0 ? await deps.recalc({ ...input0, userTexts }) : null;
      if (!again || again.status !== 'ok') return { error: { status: 409, code: 'price_changed' } };
      calcs = [Object.assign({}, again, { _input: input0 })];
      repriced = true;
    }
    if (!d || !d.ok) return { error: boardError(d) };
    if (!RESULT.has(d.result) || !Number.isInteger(d.rev)) return { error: { status: 503, code: 'store_unavailable' } };
    // 보드가 확정한 금액 판정을 응답·카드·문자에 그대로(GPT 최종 P1-3)
    const verdict = verdictOf(d);
    quote = { ...quote, ...verdict };

    let committed = { quote, info };
    if (d.replay || d.result === 'noop' || d.result === 'proceed') {
      const cur = await caseCurrent({ caseId });
      committed = cur.ok && cur.data && cur.data.rev === d.rev ? cur.data : null;
      if (committed && !d.replay && committed.quote) committed = { ...committed, quote: { ...committed.quote, ...verdict } };
    }
    const notice_state = await immediateNotice(d, committed);
    return { ok: true, replay: !!d.replay, ...(repriced ? { repriced: true } : {}), status: RESULT.get(d.result), rev: d.rev, quote_status: committed ? committed.quote.quote_status ?? null : null,
      notice_state, snapshot: committed ? publicView(committed.quote, committed.info, { gate: 'open' }) : null, quote: committed ? committed.quote : null };
  } catch {
    return { error: { status: 503, code: 'store_unavailable' } };
  }
}

// 진행 요청에 변경·선택이 섞였는지(GPT 재검수 P1-02): 섞였으면 서버가 이전 견적으로 먼저 접수하지 않고 모델이 새 조건으로 계산한 뒤 접수
// 숫자(수량·인원·시간·날짜), 한글 수량, 변경 말, 비교 견적 고르기, 이전 견적에 없는 메뉴·세트 이름 → 변경으로 봄(애매하면 선접수하지 않는 쪽)
const { looksLikeChange } = require('../chat/lead-marks.js');
const KO_QTY = /[일이삼사오육칠팔구십백천만]+\s*(?:잔|명|인분|개|시간)/;
const PICK = /[A-Ca-c]\s*안|[1-9]\s*번|첫\s*번째|두\s*번째|세\s*번째|(?:쪽|걸)\s*으?로|(?:앞|뒤|위|아래)(?:의|에)?\s*(?:견적|것|거)/;
const stem = (n) => String(n || '').replace(/\(.*$/, '').replace(/세트$/, '').trim();
// 진행 요청 화이트리스트(독립 재검수 N1, 12-18): 진행 문구와 허용 군말을 지운 나머지가 비어 있을 때만 "단순 진행" → 서버 선접수.
// 그 밖(지역·시간·음료·수량·메뉴·비교 선택 등 무엇이든 덧붙은 말)은 모두 모델 경로(위·앞·방금 견적은 비교 선택이라 군말 아님, 독립 재검수 N6) — 블랙리스트는 "수원으로 해서 진행" 같은 변경을 놓쳤음
const PROCEED_WORDS = /(?:진행|예약)\s*(?:을|를)?\s*(?:해\s*(?:주세요|주십시오|주시겠어요|주실\s*수\s*있을까요|줘요|줘)|부탁\s*(?:드립니다|드려요|드릴게요|해요|합니다)?|할게요|할게|하겠습니다|하겠어요|합시다|해요|하죠)|please\s+proceed|go\s+ahead(?:\s+with\s+(?:it|this|that))?/gi;
const PROCEED_FILLER = /(?:이|지금|현재)\s*(?:견적|내용|조건)\s*(?:으로|대로|그대로)?|그대로|이대로|이걸로|이것으로|이거로|네|넵|예|좋아요|좋습니다|좋네요|그럼|그러면|감사합니다|고맙습니다|부탁드려요|부탁드립니다|\b(?:ok(?:ay)?|yes|sure|thanks?|thank\s+you|please)\b/gi;
const simpleProceed = (text) => String(text || '').replace(PROCEED_WORDS, ' ').replace(PROCEED_FILLER, ' ').replace(/[\s.,!?~…·ㅎㅋ^]+/g, '') === '';
// 이전 이름 유지(api/chat.js 호출부): 단순 진행이 아니면 변경·선택이 섞였다고 봄
function changeInProceed(text) { return !simpleProceed(text); }

/** 이어서 하는 상담(활성)의 이전 회차 요약 — 모델이 "앞선 견적이 안 보여요"라며 처음부터 다시 묻지 않게(실제 모델 R7). 금액·연락처 원문은 넣지 않음 */
function caseNoteText(current, proceeded, comparing = false) {
  if (!current) return '';
  const q = current.quote || {}, ev = buildInfo(current.info || {}).event;
  const lines = (q.lines || []).filter((l) => ['menu', 'set', 'drink'].includes(l.type))
    .map((l) => `${l.name} ${l.qty ?? ''}${l.unit || ''}${Array.isArray(l.choices) && l.choices.length ? `(음료: ${l.choices.join(', ')})` : ''}`).join(' / ');
  const when = [ev.date || (ev.date_tbd ? '날짜 미정' : ''), ev.start && ev.end ? `${ev.start}~${ev.end}` : ev.start].filter(Boolean).join(' ');
  return '[봇에게] 이 손님은 이미 접수된 상담을 이어서 하고 있어요(연락처·동의는 받아 둠 — 다시 묻지 마세요). '
    + `접수된 내용: ${lines || '메뉴 미정'}${when ? ` · ${when}` : ''}${ev.region_label ? ` · ${ev.region_label}` : ''}. `
    + (comparing ? '직전에 손님과 다른 견적을 비교했어요(확인 대기 중). 위 접수 내용(이전 회차)으로 다시 계산하거나 접수하지 말고, 손님이 진행하려는 견적의 메뉴·수량을 기준으로 하세요. ' : '')
    + (proceeded ? '손님의 진행 요청은 방금 담당자에게 전달됐어요. "진행 요청을 담당자에게 전달했어요. 담당자가 확인 후 연락드려요"라고 짧게 답하고, 정보를 처음부터 다시 묻지 마세요.'
      : '바뀌는 내용이 있으면 바뀐 조건으로 calculate_quote를 다시 하고 submit_lead로 전달하세요. 진행을 원하면 submit_lead를 부르세요.');
}

/** 기존 접수 표시 흐름(leadState·leadKind)이 읽는 모양으로 */
function leadShape(out) {
  if (!out || out.need || out.held) return { status: 'not_sent', fields: null, skippedQuestion: true };
  if (out.error) return { status: 'error', fields: null, delivery: { alert: 'fail', sheet: 'fail', channel: 'case' } };
  if (out.status === 'noop' || out.replay) return { status: 'submitted', fields: null, sameAsSent: true };
  return { status: 'submitted', kind: out.status === 'created' ? 'new' : 'update', fields: null,
    delivery: { alert: out.notice_state === 'accepted' ? 'ok' : 'unknown', sheet: 'skip', channel: 'case' } };
}

/** 공통 접수기 — store: { turn, calcs, menuData, messages }. 한 턴에 보드 접수는 한 번(두 번째 호출은 첫 결과) */
function coordinator(store) {
  return async (input, ctx = {}) => {
    if (store.out && (store.out.ok || store.out.error)) return leadShape(store.out);
    if (store.guard && store.guard(ctx)) return { status: 'not_sent', fields: null, skippedQuestion: true };   // 관문(api/chat.js, Codex C2)
    if (store.pending) return leadShape(await store.pending);   // 같은 턴에 동시에 들어온 두 번째 호출은 진행 중인 접수를 같이 기다림(보드 접수 1회)
    const calcs = Array.isArray(ctx.calcs) && ctx.calcs.length ? ctx.calcs : store.calcs;
    store.pending = submitChatCase({ turn: store.turn, input, calcs, menuData: store.menuData, messages: store.messages })
      .catch(() => ({ error: { status: 503, code: 'store_unavailable' } }));
    try { store.out = await store.pending; } finally { store.pending = null; }
    return leadShape(store.out);
  };
}

/** 응답 칸(홈페이지 계약). 원본 견적·연락처는 넣지 않음(가린 투영만) */
function caseFields(out) {
  if (!out) return {};
  if (out.ok) return { rev: out.rev, status: out.status, ...(out.replay ? { replay: true } : {}), ...(out.repriced ? { price_changed: true } : {}), quote_status: out.quote_status, notice_state: out.notice_state,
    ...(out.snapshot ? { snapshot: out.snapshot, contact_masked: out.snapshot.contact_masked } : {}) };
  if (out.need) return { need_contact: true };
  if (out.held) return { held: true };
  return {};
}

module.exports = { deps, calcInputOf, simpleProceed, changeInProceed, caseNoteText, drinksInText, submitChatCase, chatQuote, pickedDrinks, chatInfo, optionsOf, leadShape, coordinator, caseFields };
