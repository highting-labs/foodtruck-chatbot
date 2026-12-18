// api/chat.js
// 백엔드 프록시: 프론트에서 대화 내역을 받아 Claude API에 넘기고,
// AI가 견적 도구를 부르면 quote-engine으로 계산해 다시 넘긴 뒤, 최종 답변만 프론트로 돌려준다.
// ★ ANTHROPIC_API_KEY 는 Vercel 환경변수. 프론트엔드에 절대 노출하지 않는다.

const { logChat } = require('../src/integrations/chat-log.js');
const { createHash } = require('crypto');
const { capacityCheck, capacityGuide } = require('../src/integrations/capacity.js');
const { checkRate, limitMessage } = require('../src/utils/rate-limit.js');
const { PHONE_TEXT, isCompanyPhone } = require('../src/config/company-contact.js');
const { alertFailure } = require('../src/notification/slack-alert.js');
const { hideManagers } = require('../src/inquiry/popup-contacts.js');
const { unifyPhone, companyPhoneRe, dropStaleCompanyPhone } = require('../src/config/company-contact.js');
const { PHONE_ALLOWED, PHONE_ASKED } = require('../src/chat/contact-card.js');
const { MODEL, IS_S55, S55_THINKING, S55_EFFORT, PRICE } = require('../src/chat/model-config.js');
const { tools } = require('../src/chat/tool-defs.js');
const { handleLead } = require('../src/notification/lead.js');
const { gasChanged, withGasNotice } = require('../src/chat/gas-policy.js');
const { readConversation } = require('../src/chat/conversation-state.js');
const { polishReply } = require('../src/chat/reply-guards.js');
const { finishReply } = require('../src/chat/reply-finish.js');
const { cateringInfo, withTravelBlock } = require('../src/chat/catering-info.js');
const { portionUnitInfo } = require('../src/quote/portion-price.js');
const { runInquiry } = require('../src/chat/inquiry-flow.js');
const { runCalculate } = require('../src/chat/quote-tool.js');
const { calculateQuote } = require('../src/quote/quote-engine.js');
// 비교 견적을 확인할 수 없을 때 묻는 말(다음 턴에도 이 말을 근거로 보류 유지)
const CMP_HOLD_KO = '확인을 위해 진행할 견적의 메뉴와 수량을 한 번 더 말씀해 주시겠어요? 말씀하신 견적 그대로 담당자에게 전달해 드릴게요.';
const CMP_HOLD_EN = 'To be safe, could you tell me once more which quote (menu and quantity) you would like to proceed with? I will pass that exact quote to our manager.';
const { readMultiSite, runMultiSite } = require('../src/chat/multi-site-flow.js');
const { cardAndFollowups } = require('../src/chat/card-and-followups.js');
const { minOrderExit } = require('../src/chat/min-order-exit.js');
const { buildNextState } = require('../src/chat/next-state.js');
const { LEAD_SAVE_PENDING, leadFailReply, leadFailReason, leadMark, leadState, looksLikeChange, cancellationRequested, quoteInquiry, proceedIntent, resolveStaffFollowup, receiptOk, channelState, boardRequired } = require('../src/chat/lead-marks.js');
const { drinkRequest, extrasSaid, drinkPicker, milkAskPending, nonMilkPart, milkWish } = require('../src/chat/request-parsers.js');
const { cleanLead, fixPastDate, fixWeekdays } = require('../src/chat/text-fixes.js');
const { todayText, contactWhen } = require('../src/knowledge/runtime-notes.js');

// 대화 크기 제한 (비용·악용 방지): 손님 말 40번 넘으면 전화 안내, 한 말은 2,000자까지
const MAX_USER_TURNS = Number(process.env.CHAT_MAX_TURNS) || 40;
const MAX_USER_CHARS = 2000, MAX_BOT_CHARS = 6000, MAX_MESSAGES = 100;

const { EMAIL_RE, vetContact } = require('../src/inquiry/contact.js');
const { sealChatState, openChatState, ledgerFromOutcome, deliveriesOf, cleanLedger, sealCompare, openCompare } = require('../src/chat/state-trust.js');
const { sealRec, openRec, recoverRec } = require('../src/chat/log-recovery.js');
const { readTurn, maskTurn, cardsFor, turnFp } = require('../src/consult/chat-turn.js');
const { readDraft, draftNote } = require('../src/consult/opening.js');
const { runTurn } = require('../src/consult/chat-context.js');   // 견적 통합 개편 C5
const { apiOn } = require('../src/consult/switch.js');
const { allowedOrigins } = require('../src/consult/http.js');
const { resumeCheck, caseCurrent, caseReplay } = require('../src/consult/board-rpc.js');
const { coordinator, caseFields, caseNoteText, changeInProceed, simpleProceed } = require('../src/consult/chat-submit.js');
const SELF_ORIGIN = 'https://foodtruck-quote.vercel.app';   // 직접 챗봇(옛 경로)
// 답 글의 전화번호는 끝 4자리만(가린 연락처 칸과 같은 모양), 그 밖 연락처 형식(이메일 등)은 [연락처 가림]
const maskReply = (t) => maskFreeText(t.replace(/(?<!\d)0\d{1,2}[-.\s]?\d{3,4}[-.\s]?(\d{4})(?!\d)/g, '***-****-$1'));
const REPLAY_REPLY = '앞서 보내 주신 내용은 이미 접수돼 있어요. 담당자가 확인 후 연락드릴게요.';
const REPLAY_STATUS = { new: 'created', change: 'changed', proceed: 'proceeded', noop: 'noop' };
const { publicView, maskFreeText } = require('../src/consult/snapshot.js');
const { CASE_REPLY, caseMoneyReply } = require('../src/consult/chat-context.js');   // 금액 교체는 응답 공통 감싸기·상담 기록에서도(독립 재검수 N2)
const inquiry = require('../src/inquiry/inquiry.js');   // 문의 유형 판정·유형별 상담 재료(이슈 #80~82)   // 연락처 판정(남의 번호·자릿수·이메일 모양)

module.exports = async function handler(req, res) {
  // 견적 통합 개편 C5(스위치 켜짐 + 홈페이지 정규 출처): CORS·사전 요청. 스위치가 꺼져 있으면 아무 헤더도 붙이지 않음(옛 경로 그대로)
  const homeOrigin = apiOn() && req.headers && allowedOrigins().includes(req.headers.origin) ? req.headers.origin : null;
  if (homeOrigin) {
    res.setHeader('Access-Control-Allow-Origin', homeOrigin); res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Consult-Token'); res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }
  // 접수 가능 턴 계약(sid가 있을 때만, C-3·C-4): 필드 검사 → 자격 확인 → 입구 가림(기록·모델·로그 전에). sid가 없으면 null = 옛 경로
  // 홈페이지(정규 출처, 챗봇 자체 주소 제외)·page home 요청은 sid 필수 — 기존 직접 챗봇(옛 경로)과 명시적으로 구분(GPT #346)
  if (apiOn() && req.body && req.body.sid === undefined && (req.body.page === 'home' || (homeOrigin && homeOrigin !== SELF_ORIGIN))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ ok: false, code: 'invalid', error: 'invalid', fields: [{ field: 'sid', reason: 'required' }] });
  }
  if (apiOn() && req.body && req.body.sid !== undefined) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers && req.headers.origin && !homeOrigin) return res.status(403).json({ ok: false, code: 'origin_denied', error: 'origin_denied' });
  }
  const turnIn = readTurn(req);
  if (turnIn && !turnIn.ok) return res.status(turnIn.status).json({ ok: false, code: turnIn.code, error: turnIn.code, ...(turnIn.fields ? { fields: turnIn.fields } : {}) });
  const turn = turnIn ? turnIn.turn : null;
  if (turn) {
    const chk = await resumeCheck(turn.cred);
    if (!chk.ok) return res.status(503).json({ ok: false, code: 'store_unavailable', error: 'store_unavailable' });
    if (!chk.valid) return res.status(403).json({ ok: false, code: 'resume_invalid', error: 'resume_invalid' });
    if (turn.recoverOnly) { req.body.sessionId = turn.sid; return mainTurn(req, res, null, null); }   // 복구 요청: 재전송·회차 확인·모델 없이 맡긴 기록만
    turn.state = chk.state; turn.caseId = chk.caseId;
    turn.stateIn = req.body.state;   // body_fp 재료는 화면이 보낸 상태 그대로(서버가 풀기 전)
    turn.bodyFp = turnFp(turn, req.body.messages, req.body.state);   // 가림·모델 처리 전에 고정(GPT #346)
    // C-3 순서: 자격 → 저장된 같은 요청(재전송) 확인 → stale → 모델. 활성 상담은 회차가 맞아도 먼저 재전송인지 보드에 물음(같은 회차 noop 재전송·같은 키 다른 본문도 모델 전에)
    // 아직 접수 전(draft)인데 회차를 1 이상으로 보내면 옛 회차 기준 턴 — 모델 전에 409(실제 모델 R7 재시험 관찰)
    if (turn.state !== 'active' && turn.expectedRev !== 0) return res.status(409).json({ ok: false, code: 'stale_rev', error: 'stale_rev', latest: { rev: 0, snapshot: null } });
    if (turn.state === 'active') {
      const caseId = turn.caseId || turn.sid;
      const [cur, rp] = await Promise.all([caseCurrent({ caseId }), caseReplay({ ...turn.cred, caseId, clientKey: turn.clientKey, bodyFp: turn.bodyFp })]);
      if (!cur.ok || !cur.data || !rp.ok) return res.status(503).json({ ok: false, code: 'store_unavailable', error: 'store_unavailable' });   // 조회 실패를 stale로 숨기지 않음
      if (rp.error === 'auth') return res.status(403).json({ ok: false, code: 'resume_invalid', error: 'resume_invalid' });
      if (rp.error) return res.status(400).json({ ok: false, code: 'invalid', error: 'invalid' });
      if (rp.found && !rp.match) return res.status(409).json({ ok: false, code: 'idempotency_conflict', error: 'idempotency_conflict' });
      if (rp.found) {   // 첫 응답이 유실된 같은 요청: 모델을 다시 부르지 않고 그 요청이 저장한 회차의 결과를 돌려줌
        const saved = rp.quote ? { quote: rp.quote, info: rp.info } : cur.data.rev === rp.rev ? cur.data : null;   // 보드가 그 회차 견적을 주면 그것, 아니면 최신이 그 회차일 때만
        const snap = saved ? publicView(saved.quote || {}, saved.info, { gate: 'open' }) : null;
        // 첫 응답이 유실되면 접수 답 행(meta.case)을 남기지 못했을 수 있음(QA 저장 실패 ii, 477bf4c4) → 재전송 응답에서 답 행 1줄.
        // rk를 접수 키로 고정해 재전송을 여러 번 받아도 보드가 한 번만 넣음(이관 대조 B9 기준 행)
        if (rp.rev) await logChat({ sessionId: turn.sid, page: req.body.page, reply: REPLAY_REPLY, meta: { case: { client_key: turn.clientKey, rev: rp.rev, replay: true } },
          rk: createHash('sha256').update('replay:' + turn.clientKey).digest('hex').slice(0, 16) }).catch(() => {});
        return res.status(200).json({ ok: true, replay: true, reply: REPLAY_REPLY, status: REPLAY_STATUS[rp.result] || 'noop', rev: rp.rev,
          quote_status: saved ? (saved.quote && saved.quote.quote_status) ?? null : null, notice_state: rp.notice_state || 'unknown',
          ...(snap ? { snapshot: snap, contact_masked: snap.contact_masked } : {}), ...(cur.data.rev !== rp.rev ? { latest_rev: cur.data.rev } : {}) });
      }
      turn.current = cur.data;   // 이어서 하는 상담: 이전 회차 요약을 모델에 줌(caseNoteText)
      if (cur.data.rev !== turn.expectedRev) return res.status(409).json({ ok: false, code: 'stale_rev', error: 'stale_rev', latest: { rev: cur.data.rev, snapshot: publicView(cur.data.quote || {}, cur.data.info, { gate: 'open' }) } });
    }
    req.body.sessionId = turn.sid;   // 대화 세션 = 상담 sid(M0 §1-1)
    maskTurn(req.body.messages, turn);
  }
  if (!turn) return mainTurn(req, res, null, null);
  // 새 계약 턴: 요청 단위 저장소 안에서 실행 → 어느 경로의 handleLead도 공통 접수기로(chat-context.js), 응답은 한 곳에서 회차·오류 칸을 붙임
  const store = { turn, calcs: [], menuData: null, messages: req.body.messages, out: null };
  store.submit = coordinator(store);
  const json0 = res.json.bind(res);
  res.json = (body) => {
    const o = store.out;
    if (o && o.error) {   // 보드 접수 실패·거절은 성공 답(200)으로 숨기지 않음 — 화면은 같은 키로 다시 보내거나 latest로
      const { status, ...e } = o.error;
      res.status(status);
      return json0({ ok: false, error: e.code, ...e });
    }
    if (!body || typeof body !== 'object' || body.ok === false || res.statusCode >= 400) return json0(body);
    const extra = caseFields(o);
    if (typeof body.reply === 'string') body = { ...body, reply: maskReply(body.reply) };   // 응답 답 글에도 전화·이메일 원문을 되풀이하지 않음(실제 모델 R3·R8)
    return json0({ ...body, ...extra, ...(o && (o.need || o.held) && !body.card ? { card: 'ask' } : {}) });
  };
  return runTurn(store, () => mainTurn(req, res, turn, store));
};

async function mainTurn(req, res, turn, store) {
  // 담당 매니저 이름·개인 번호는 손님 답에 내보내지 않음(#246 — 어느 답 경로든 마지막에 한 번 거름)
  // 대표번호 안내는 "대표번호" 이름표가 붙은 한 문장만, 손님이 번호를 원했는데 이름표 없이 나열됐으면 서버 문장으로(GPT 검수 #247)
  // 전달 성공 근거(followupReceipts·snap)는 서버 봉인이 맞을 때만 씀 — 화면이 보낸 표시만으로 전달을 건너뛰지 않음(GPT 검수 #235 후속)
  const sid0 = req.body && req.body.sessionId;
  const opened = openChatState(req.body && req.body.state, sid0);
  if (req.body && req.body.state !== undefined) req.body.state = opened;
  let prevLedger = opened && opened.dlv;
  // 접수 턴 상담 기록 저장 실패 복구(#292): 화면에 맡긴 암호화 기록(state.rec)을 다른 일보다 먼저 다시 저장 — 직원 문자는 다시 보내지 않음.
  // 성공하면 맡긴 기록과 장부의 보드 미저장(nb) 표시를 지움(이후 "접수돼 있어요" 안내 정상). 실패하면 그대로 다시 맡김. 열 수 없는 기록은 버림
  const recover = !!(req.body && req.body.recover === true);   // 화면의 조용한 복구 요청(손님 말 없음, 모델·문자 없음)
  const recIn = opened && typeof opened.rec === 'string' ? opened.rec : null;
  const ledgerIn = cleanLedger(prevLedger);   // 받은 그대로의 장부(복구로 nb가 바뀌면 응답에 상태를 꼭 실음)
  let recLeft = recIn;
  if (opened && typeof opened === 'object') delete opened.rec;
  // 다시 저장은 요청 검사·호출 제한을 통과한 뒤에만(#296 검수 — 400·제한 응답에서 저장만 되고 상태가 안 돌아가 같은 행이 반복 저장되던 일)
  const recoverNow = async () => {
    if (!recLeft) return 'none';
    const out = await recoverRec(recLeft, sid0);
    if (out.status === 'failed') { if (out.rest) recLeft = sealRec(out.rest, sid0) || recLeft; return 'failed'; }   // 부분 성공이면 남은 행만 다시 맡김
    recLeft = null;
    // 열 수 없는 기록(변조·다른 상담·만료·열쇠 교체)은 조용히 버림 — 인증 없는 요청으로 실제 접수 실패 장애 알림을 울리거나 묻지 못하게(#296 재검수).
    // 만료로 잃은 기록 알림은 장애 알림 장소 코드를 따로 둘 때(보드 SQL 변경) 추가
    if (out.status === 'saved' && prevLedger && prevLedger.nb) { const { nb, ...p } = prevLedger; prevLedger = p; if (opened) opened.dlv = p; res.phoneOk = undefined; }   // 복구됐으면 저장 실패 때문에 허용한 대표번호도 거둠
    return out.status;
  };
  // 앞선 접수의 상담 기록 저장이 실패한 대화: 손님이 접수 여부를 물으면 대표번호 연락을 안내해야 하므로 번호를 허용(#290)
  if (prevLedger && prevLedger.nb) res.phoneOk = true;
  const run = { tools: null };   // 이번 요청 도구 기록(meta.tools) — 접수 결과를 장부에 반영
  const sendSealed = res.json.bind(res);
  const sendJson = (body) => {
    if (!body || typeof body !== 'object') return sendSealed(body);
    // 전달 장부: 이번 요청에서 서버가 실제로 보낸 접수 결과로 갱신(답 글의 표시 줄은 보지 않음 — 번호 후처리 등이 글을 바꿔도 결과 기준),
    // 어느 응답 경로든(최소 주문 안내처럼 상태 없이 끝나는 경로 포함) 잃지 않게 실어 보냄
    const dlv = typeof body.reply === 'string' ? ledgerFromOutcome(prevLedger, deliveriesOf(run.tools), lastAsk, !!body.leadFailed) : cleanLedger(prevLedger);
    // 상담 기록이 아직 저장되지 않은 채 답하는 턴(복구도 실패): 대표번호 안내가 빠졌으면 서버 문장을 붙임 — 같은 접수 반복·접수 여부 질문에서 안내가 사라지던 일(#291 회귀 D1)
    if (dlv && dlv.nb && typeof body.reply === 'string' && !body.leadFailed && !body.limited && !companyPhoneRe().test(body.reply)) {
      body = { ...body, reply: body.reply.replace(/\s+$/, '') + '\n\n' + LEAD_SAVE_PENDING[/[가-힣]/.test(body.reply + lastAsk) ? 'ko' : 'en'] };
    }
    let state = body.state;
    if (dlv && (state || JSON.stringify(dlv) !== JSON.stringify(ledgerIn))) state = { ...(state || opened || {}), dlv };
    // 아직 못 넣은 상담 기록(앞서 맡긴 것 + 이번 접수 턴에서 저장 실패한 것)을 암호화해 다시 맡김(#292)
    const recOut = withRec(recLeft, res.logRec);
    if (recOut) state = { ...(state || opened || {}), rec: recOut };
    else if (state && state.rec) { const { rec, ...s } = state; state = s; }
    else if (!state && recIn) state = { ...(opened || {}) };   // 맡긴 기록을 넣었거나 버렸으면 화면이 그 기록을 다시 보내지 않게 상태를 꼭 실음
    return sendSealed(state ? { ...body, state: sealChatState(state, sid0) } : body);
  };
  // 맡길 기록: 앞서 못 넣은 행 뒤에 이번 실패 행(행마다 처음 저장하려던 시각 _at)
  function withRec(left, lg) {
    const fresh = lg && Array.isArray(lg.rows) ? lg.rows.map((r) => ({ ...r, _at: lg.at })) : [];
    if (!fresh.length) return left;
    const old = left ? (openRec(left, sid0) || { rows: [] }).rows : [];
    return sealRec([...old, ...fresh], sid0) || sealRec(fresh, sid0) || left;   // 크기 상한을 넘으면 이번(최근) 접수 기록을 우선
  }
  if (recover) {
    // 조용한 복구 요청: 맡긴 기록만 다시 저장하고 끝(호출 제한은 대화와 같이)
    const rate = await checkRate('chat', req);
    res.status(200);
    if (!rate.ok) return sendSealed({ recovered: false });
    const r = await recoverNow();
    const st = { ...(opened || {}), ...(prevLedger ? { dlv: cleanLedger(prevLedger) } : {}), ...(recLeft ? { rec: recLeft } : {}) };
    return sendSealed({ recovered: r === 'saved', state: sealChatState(st, sid0) });
  }
  const lastAsk = (() => { const ms = Array.isArray(req.body && req.body.messages) ? req.body.messages : []; for (let i = ms.length - 1; i >= 0; i--) if (ms[i] && ms[i].role === 'user') return String(ms[i].content || ''); return ''; })();
  res.json = (body) => {
    if (!body || typeof body.reply !== 'string') return sendJson(body);
    // 독립 재검수 N2: 진행 선접수 뒤 문의·다회·안내 경로로 끝나도 재계산·mismatch 턴이면 모델·안내 금액 대신 같은 서버 문장
    const swapped = caseMoneyReply(!/[가-힣]/.test(lastAsk || body.reply));
    if (swapped) body = Object.assign({}, body, { reply: swapped });
    const hidden = hideManagers(dropStaleCompanyPhone(body.reply, { english: !/[가-힣]/.test(body.reply) }));
    // 대표번호를 둘 수 있는 건 서버가 확인한 상황만: 손님 요청·급한 연락, 접수 실패, 호출 제한, 대화 길이 초과·급건 행사(res.phoneOk)
    const allowed = PHONE_ALLOWED(lastAsk) || !!body.leadFailed || !!body.limited || res.phoneOk === true;
    return sendJson(Object.assign({}, body, { reply: unifyPhone(hidden, { allowed, asked: PHONE_ASKED(lastAsk), english: !/[가-힣]/.test(hidden + lastAsk) }) }));   // 번호만 있는 답도 손님 말로 언어 판단
  };
  try {
    const { messages: rawMessages, sessionId, page } = req.body || {};
    if (!Array.isArray(rawMessages)) {
      return res.status(400).json({ error: 'messages 배열이 필요합니다.' });
    }
    // 손님 화면이 보내는 건 글자 대화뿐 — 그 외 모양은 버리고, 너무 긴 말은 자름
    const messages = rawMessages
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_MESSAGES)
      .map(m => ({ role: m.role, content: m.role === 'user' && m.content.length > MAX_USER_CHARS
        ? m.content.slice(0, MAX_USER_CHARS) + '\n\n(손님 말이 너무 길어 뒷부분이 잘렸어요. 놓친 내용이 있을 수 있으니 필요한 건 다시 여쭤보세요.)'   // 잘린 걸 챗봇이 알게
        : m.role === 'assistant' ? hideManagers(dropStaleCompanyPhone(m.content.slice(0, MAX_BOT_CHARS), { english: !/[가-힣]/.test(m.content) })) : m.content.slice(0, MAX_USER_CHARS) }));   // 앞 답에 남은 담당 매니저 번호를 모델이 다시 옮기지 않게(#246)
    while (messages.length && messages[0].role !== 'user') messages.shift();
    if (!messages.length) return res.status(400).json({ error: '메시지가 비어 있어요.' });

    // 호출 횟수 제한 — 걸리면 AI를 부르지 않고 안내만 (손님 화면엔 보통 답처럼 보임)
    const rate = await checkRate('chat', req);
    if (!rate.ok) return res.status(200).json({ reply: limitMessage(rate.why), limited: rate.why });
    await recoverNow();   // 앞서 못 넣은 상담 기록을 다른 일보다 먼저 다시 저장(#292) — 직원 문자 없음
    const lastSaysPhone = (String(messages[messages.length - 1].content).match(/010[-\s.]?\d{4}[-\s.]?\d{4}|01[16789][-\s.]?\d{3,4}[-\s.]?\d{4}/g) || []).some((p) => !isCompanyPhone(p)) || EMAIL_RE.test(messages[messages.length - 1].content);   // 연락처를 남기는 말은 길어도 받아서 접수
    if (messages.filter(m => m.role === 'user').length > MAX_USER_TURNS && !lastSaysPhone) {
      res.phoneOk = true;   // 대화 길이 초과 안내의 대표번호는 서버 문구
      return res.status(200).json({ reply: `대화가 길어져서 여기부터는 담당자가 직접 도와드리는 게 정확해요. 대표번호 ${PHONE_TEXT}로 전화 주시거나, 성함과 연락처를 남겨 주시면 담당자가 연락드릴게요. 새로 상담하시려면 위의 ↺ 새로 시작을 눌러 주세요.`, limited: 'turns' });
    }

    const convo = [...messages];
    const meta = { tools: [] };   // 이번 답에서 쓴 도구 요약 → 대화 기록에 같이 남김
    run.tools = meta.tools;
    const usage = { model: MODEL, calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };   // 이번 답에 쓴 토큰(여러 번 부르면 합산)
    const conv = await readConversation({ req, messages, meta });   // 대화 상태 판정 — src/chat/conversation-state.js
    const { lastUser, requestTime, urgentDays, urgentNote, menuText, knowledge, setNote, english, askedBanner, leadBefore, alertPending, retryAsNew, leadNote, resent, regionNote, travelNote, userAll, indoorSaid, boothRefused, boothQty, siteNote, powerState, timeState, ownGenSaid, sidesSaid, condUnknown, powerUnknownSaid, allUserTexts, cardShown, cardSkipped, own, hasContact, emailOnly, gate, cardNote } = conv;
    if (store && turn.current) {
      // 이어서 하는 상담의 진행 요청은 모델에 맡기지 않고 서버가 공통 접수기로 바로 전달(실제 모델 R7: 모델이 이전 견적을 못 보고 처음부터 다시 물음)
      // 변경·비교 견적 선택이 섞인 진행 요청("300잔으로 바꿔서 진행")은 이전 견적으로 먼저 접수하지 않음 — 모델이 새 조건으로 계산하고 접수(GPT 재검수 P1-02)
      const lastText = lastUser ? String(lastUser.content || '') : '';
      // 비교 견적이 봉인돼 있거나(직전 턴 "300잔이면 얼마예요?") 직전 답이 비교 확인 질문이면 이전 회차로 선접수하지 않음 —
      // 아래 비교 경로(applyCompare)가 봉인된 견적으로 다시 계산·접수하거나 확인 질문(독립 재검수 N5, 옛 경로 #113·#255와 같은 기준)
      const prevBot = [...messages].reverse().find((m) => m && m.role === 'assistant');
      const cmpPending = !!inquiry.cleanState(req.body && req.body.state).cmp
        || (prevBot && (String(prevBot.content || '').includes(CMP_HOLD_KO) || String(prevBot.content || '').includes(CMP_HOLD_EN)));
      const proceeded = (turn.proceed || proceedIntent(lastText)) && !cmpPending && !changeInProceed(lastText, turn.current.quote, conv.menuData);
      if (proceeded) {
        store.menuData = conv.menuData;
        await store.submit({}, {});   // 정보는 그대로(메모를 넣으면 지문이 바뀌어 보드가 진행이 아니라 변경으로 봄 — 실제 모델 R7 재시험)
        if (store.out && store.out.error) return res.json({});   // 응답 감싸기가 오류 상태·칸으로 바꿈
      }
      leadNote.unshift({ type: 'text', text: caseNoteText(turn.current, proceeded && store.out && store.out.ok, !!cmpPending) });
    }
    else if (store && req.body.draft !== undefined) {   // 접수 전: 간편견적에서 고른 내용을 모델 메모로(고른 것을 다시 묻지 않게, 사용자 결정 12-18)
      const note = draftNote(readDraft(req.body.draft, conv.menuData || {}).draft || {});
      if (note) leadNote.unshift({ type: 'text', text: note });
    }
    if (urgentDays !== null) res.phoneOk = true;   // 급건 행사(오늘~모레) 대표번호 안내는 서버가 날짜로 확인한 상황
    let { leadSent } = conv;

    const preTexts = [];   // 도구를 부르기 전에 쓴 글(예: "네, 카드 결제 가능해요!") — 예전엔 마지막 답만 보내서 이 글이 빠졌음
    const calcs = [];   // 이번 요청에서 돌린 calculate_quote 결과(차례대로)
    const askedNow = [];   // 이번 답에서 서버가 손님에게 물으라고 한 행사 조건(상태로 돌려줌)
    let leadKind = null;   // 이번 요청에서 접수했으면 'new'(새 접수) / 'update'(추가 정보)
    const leadDeliveries = [];   // 이번 요청에서 보낸 접수들의 전달·기록 결과
    // 모델이 부른 접수(submit_lead)는 바로 보내지 않고 이번 요청 안에서 모아 합친 뒤, 답을 마칠 때 최종 내용으로 한 번만 보냄(PR #126 코드 검수)
    // — 첫 접수를 바로 보내고 뒤의 정정을 막으면 같은 요청에서 바로잡은 실제 조건(메뉴·날짜·시간·옵션)이 사라짐
    let leadDraft = null, leadDraftCtx = null, leadDraftCalls = 0, leadCapLevel;
    const queueLead = (input, ctxFn) => {
      leadDraftCalls++;
      if (!leadDraft) leadDraft = Object.assign({}, input);
      else for (const [k, v] of Object.entries(input)) {
        if (k === 'isUpdate' || v === undefined || v === null) continue;
        if (v === '' && !['serveTime', 'datetime'].includes(k)) continue;   // 빈 값은 앞 값을 지우지 않음(배식 시간은 '미정' 정정이라 지움)
        leadDraft[k] = v;   // 뒤에 부른 값이 정정한 값
      }
      leadDraftCtx = ctxFn;
    };
    const flushLead = async () => {
      if (!leadDraft) return null;
      await applyCompare();   // 모델이 계산 없이 접수만 불러도 비교 견적을 먼저 반영(모델 오류로 끝나는 경로 포함)
      const input = leadDraft, ctxFn = leadDraftCtx; leadDraft = null; leadDraftCtx = null;
      if (cmpHold) return null;   // 비교 견적을 확인할 수 없으면 이전 견적으로 진행 전달하지 않음
      const full = await handleLead(input, Object.assign({ sessionId, userTexts: allUserTexts, prevCond: inquiry.cleanState(req.body && req.body.state).cond, powerState, ownGenSaid, sidesSaid, timeState,
        prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content, alertPending,
        previousQuoteStatus: inState.quote, followup }, ctxFn ? ctxFn() : {}));
      if (full.delivery) leadDeliveries.push(full.delivery);
      if (full.snap) meta.leadSnap = full.snap;
      if (full.followupReceipt) meta.followupReceipt = full.followupReceipt;
      const boardHasFollowup = receiptOk(followup?.receipt?.board);
      meta.tools.push(Object.assign({ name: 'submit_lead', input: boardHasFollowup ? {} : input, status: full.status, delivery: full.delivery, fields: boardHasFollowup ? null : full.fields }, leadCapLevel ? { capacity: leadCapLevel } : {}, leadDraftCalls > 1 ? { merged: leadDraftCalls } : {}, full.sameAsSent || full.skippedQuestion || boardHasFollowup ? { duplicate: true, sameAsSent: !!full.sameAsSent } : {}));
      return full;
    };
    if (store) { store.calcs = calcs; store.menuData = conv.menuData; store.messages = messages; }   // 공통 접수기 재료(이번 턴 계산·메뉴·대화)
    const LEAD_QUEUED = '[봇에게] 접수 내용을 받았어요. 이 답을 마치면 마지막 내용으로 담당자에게 한 번 전달돼요(같은 답에서 내용을 고치려면 submit_lead를 다시 부르면 그 값으로 바뀜). 손님에게는 "접수했어요"까지만 말하고, 전달 결과는 서버가 답 끝에 표시해요.';
    const multiSite = readMultiSite(allUserTexts, conv.menuData);
    const minDone = multiSite ? null : await minOrderExit({ allUserTexts, english, lastUser, leadBefore, messages, meta, own, ownGenSaid, page, powerState, req, res, resent, sessionId, sidesSaid, timeState });   // 최소 주문 조기 종료 — src/chat/min-order-exit.js
    if (minDone !== null) return minDone;
    // ── 문의 유형(이슈 #80): 화면이 돌려준 상태가 있으면 유지, 목적이 바뀌는 말이 있거나 처음이면 분류 호출 1회. 케이터링이 아닐 단서가 전혀 없으면 호출 없이 케이터링 ──
    const callModel = async (body) => {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
      const d = await r.json();
      if (d && d.usage) { const u = d.usage; usage.calls++; usage.input += u.input_tokens || 0; usage.output += u.output_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0; usage.cacheRead += u.cache_read_input_tokens || 0; }
      return d;
    };
    const textOf = (d) => ((d && d.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    let inqType = 'catering';
    const stateType0 = inquiry.stateType(req.body && req.body.state);
    // 화면이 돌려준 상담 상태 중 견적 상태(최근 계산 결과)와 이미 물은 행사 조건 — 허용된 값만 받음(리뷰 #107-2·4)
    const inState = inquiry.cleanState(req.body && req.body.state);
    // 비교 견적 뒤 진행 요청(#113 v10 TC-04, GPT 재검수): 이번 요청에 계산이 하나도 없으면 첫 접수 전달 전에 봉인된 비교 입력으로 다시 계산해 그 견적으로 전달.
    // 비교 입력을 확인할 수 없으면(봉인 틀림·그 뒤 전달 견적 바뀜·다시 계산 실패) 이전 견적으로 진행 전달하지 않고 확인 질문(cmpHold)
    const caseTurn = !!(store && turn && turn.current);   // 새 계약 활성 상담 턴 — 교차 검수 P1-b·5차 F1·Codex 보강은 여기서만(스위치 꺼진 옛 경로는 c5e892a 동작 그대로, 재검수 6차 G1)
    // 비교 봉인 기준: 옛 경로는 전달 견적 키 그대로, 새 계약은 보드 회차까지(회차가 바뀌면 봉인 무효 → 확인 질문, Codex C4)
    const cmpBase = caseTurn ? createHash('sha256').update(`${(inState.snap && inState.snap.quoteKey) || ''}|rev:${turn.current.rev}`).digest('hex').slice(0, 32) : inState.snap && inState.snap.quoteKey;   // 상태 검사가 32자리 16진수만 받음
    const cmpOpen = openCompare(inState.cmp, sid0, cmpBase);
    // 직전 답이 비교 견적 확인 질문이었으면(보류 중) 이번에도 계산 없는 진행 요청은 보류 — 메뉴·수량을 말해 실제 계산이 있어야 전달(GPT 재검수 #255)
    const prevBotText = (() => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i] && messages[i].role === 'assistant') return String(messages[i].content || ''); return ''; })();
    const holdAsked = prevBotText.includes(CMP_HOLD_KO) || prevBotText.includes(CMP_HOLD_EN);
    // 새 계약 활성 상담(보드에 이미 접수된 회차가 있음)도 비교 장치 대상 — 화면 전달 장부가 없어 leadBefore가 거짓이면 비교 봉인·적용이 통째로 꺼졌음(독립 재검수 N5)
    const caseActive = leadBefore || caseTurn;
    const proceedNow = caseActive && (!!inState.cmp || holdAsked) && (proceedIntent((lastUser && lastUser.content) || '') || !!(turn && turn.proceed));   // 진행 버튼도 진행 요청(교차 검수 P1-c)
    let cmpDone = false, cmpHold = false;
    // 비교 견적을 확인할 수 없는 보류 상태(봉인 틀림·직전 확인 질문)에서는 손님이 이번 말에 메뉴·수량을 직접 말해야만 계산을 인정 —
    // 모델이 혼자 옛 견적(400잔)을 다시 계산·접수해도 전달하지 않음(GPT 최종 재검수 #255)
    const cmpUnverified = cmpOpen.bad || holdAsked;
    const qtySaid = /\d+\s*(?:잔|인분|개|명|servings?|cups?|portions?)/i.test((lastUser && lastUser.content) || '');
    // 손님 말이 단순 진행인지(구성 후보 여럿을 비교했으면 고르는 이름 "간편세트로"는 빼고 봄) — 5차 F1·Codex C1
    const saysSimple = () => {
      let said = String((lastUser && lastUser.content) || '');
      if (cmpOpen.input && Array.isArray(cmpOpen.input.multi)) {
        for (const inp of cmpOpen.input.multi) for (const it of inp.items || []) {
          const k = String(it.name || '').split('(')[0].trim().replace(/세트$/, '');
          if (k.length >= 2) said = said.split(k).join(' ');
        }
        said = said.replace(/세트\s*(?:으로|로)?|(?:으로|로)\s*(?=진행|예약)/g, ' ');
      }
      return simpleProceed(said) || !!(turn && turn.proceed && !said.trim());
    };
    const applyCompare = async () => {
      if (!proceedNow || cmpDone) return;
      if (cmpUnverified && !qtySaid) { cmpDone = true; cmpHold = true; return; }
      if (cmpUnverified) {
        // 손님이 말한 수량(·세트 이름)과 마지막 유효 계산이 맞을 때만 보류 해제 — 모델이 400잔으로 계산했으면 전달하지 않음(GPT 최종 검수 #255)
        cmpDone = true;
        const said = (lastUser && lastUser.content) || '';
        const last = [...calcs].reverse().find((c) => c && c.status === 'ok');
        const nums = [...said.matchAll(/(\d+)\s*(?:잔|인분|개|명|servings?|cups?|portions?)/gi)].map((m) => Number(m[1]));
        const sets = [...said.matchAll(/([가-힣A-Za-z]+)\s*세트/g)].map((m) => m[1]);
        const items = (last && last.items) || [];
        if (!last || !nums.every((n) => items.some((i) => Number(i.servings) === n)) || !sets.every((w) => items.some((i) => String(i.name).includes(w)))) cmpHold = true;
        else await caseCompareSubmit(last);
        return;
      }
      if (calcs.length) {
        if (!caseTurn) return;
        // 봉인된 비교 견적이 있는데 모델이 직접 계산한 턴(교차 검수 P1-b, Codex C1):
        // ① 손님이 이번 말에 수량을 말했으면 그 수량과 맞는 계산만 인정(400잔이라 했는데 300잔 계산이면 확인 질문)
        // ② 단순 진행이면 비교한 견적과 메뉴·수량이 같은 계산만 인정, 다르면 아래에서 봉인 견적으로 다시 계산
        // ③ 조건이 덧붙은 진행("장소는 부산으로")이면 봉인 견적과 계산 조건이 똑같은 계산은 변경을 놓친 것 → 확인 질문, 바뀐 계산만 인정
        const last = [...calcs].reverse().find((c) => c && c.status === 'ok');
        const sealed = cmpOpen.input;
        if (!sealed || !last) { cmpDone = true; return; }   // 유효 계산이 없으면 공통 접수기 관문이 이전 견적 재사용을 막음(Codex C2)
        cmpDone = true;
        const cands = Array.isArray(sealed.multi) ? sealed.multi : [sealed];
        const key = (it) => String(it.name || '').split('(')[0].replace(/\s+/g, '') + '|' + Number(it.servings);
        const sameItems = (inp) => (last.items || []).map(key).sort().join(',') === (inp.items || []).map(key).sort().join(',');
        const COND = ['region', 'address', 'eventDate', 'startTime', 'endTime', 'serviceHours', 'venueStatus', 'powerAvailable', 'sideBanners', 'extras', 'trucks'];
        const cond = (inp) => JSON.stringify(COND.map((k) => (inp && inp[k] !== undefined ? inp[k] : null)));
        const sameAll = (inp) => sameItems(inp) && cond(last._input) === cond(inp);
        if (qtySaid) {
          const nums = [...String((lastUser && lastUser.content) || '').matchAll(/(\d+)\s*(?:잔|인분|개|명|servings?|cups?|portions?)/gi)].map((m) => Number(m[1]));
          if (!nums.every((n) => (last.items || []).some((i) => Number(i.servings) === n))) cmpHold = true;
          else await caseCompareSubmit(last);
          return;
        }
        if (saysSimple()) { if (cands.some(sameItems)) { await caseCompareSubmit(last); return; } cmpDone = false; }
        else { if (cands.some(sameAll)) cmpHold = true; else await caseCompareSubmit(last); return; }
      }
      cmpDone = true;
      // 서버가 봉인 견적을 다시 계산해 접수하는 건 손님 말이 단순 진행일 때만(진행 버튼은 글이 비었거나 단순 진행) —
      // "장소는 수원으로 해서 진행해 주세요"처럼 조건이 덧붙었는데 모델이 계산을 건너뛰면 옛 조건으로 접수하지 않고 확인 질문(재검수 5차 F1)
      if (caseTurn && !saysSimple()) { cmpHold = true; return; }
      let chosen = cmpOpen.input;
      if (chosen && Array.isArray(chosen.multi)) {
        // 비교한 후보 가운데 손님 진행 말에 이름이 나온 구성 하나만(둘 다·하나도 없으면 전달하지 않고 확인 질문)
        const said = String((lastUser && lastUser.content) || '').replace(/\s+/g, '');
        const keys = (inp) => (inp.items || []).map((it) => String(it.name).split('(')[0].replace(/\s+/g, '').replace(/세트$/, '')).filter((k) => k.length >= 2);
        const common = (k) => chosen.multi.every((o) => keys(o).includes(k));   // 모든 후보에 있는 메뉴(츄러스 등)는 고르는 근거가 아님
        const hits = chosen.multi.filter((inp) => keys(inp).some((k) => !common(k) && said.includes(k)));
        chosen = hits.length === 1 && !/아니|말고|빼|대신|제외/.test(said) ? hits[0] : null;   // 부정이 섞인 말("간편세트는 아니고")은 확인 질문(독립 검수)
      }
      const out = chosen ? await calculateQuote({ ...chosen, userTexts: allUserTexts }) : null;
      if (out && out.status === 'ok') { calcs.push(Object.assign({}, out, { _input: chosen })); await caseCompareSubmit(calcs[calcs.length - 1]); }
      else cmpHold = true;
    };
    // 새 계약 활성 상담의 공통 접수기 관문(Codex C2): ① 이번 턴 계산이 있는데 유효한 것이 하나도 없으면(최소 미달 등) 이전 회차 견적을 다시 쓰지 않음
    // ② 진행 의사 없는 견적 문의("300잔이면 얼마예요?")에 모델이 접수를 불러도 접수하지 않음 — 비교로 봉인(casePreview)
    if (store && caseTurn) store.guard = (ctx = {}) => {
      const cs = Array.isArray(ctx.calcs) && ctx.calcs.length ? ctx.calcs : calcs;
      if (cs.length && !cs.some((c) => c && c.status === 'ok')) return 'no_valid_calc';
      const t = String((lastUser && lastUser.content) || '');
      if (!ctx.fromCompare && quoteInquiry(t) && !proceedIntent(t) && !turn.proceed) return 'compare_question';
      return null;
    };
    // 새 계약 활성 상담: 옛 경로의 자동 진행 전달(화면 장부 기준) 대신 공통 접수기로 비교한 그 견적을 진행 접수(독립 재검수 N5) — 이번 턴에 이미 접수했으면 그대로
    async function caseCompareSubmit(calc) {
      if (!store || !turn || !turn.current || (store.out && (store.out.ok || store.out.error)) || !calc) return;
      store.menuData = conv.menuData;
      await store.submit(leadDraft || {}, { calcs: [calc], fromCompare: true });   // 모델이 같은 턴에 접수를 불렀으면 그 입력(메모·음료 등)도 같이(교차 검수 P2-2)
      if (store.out && store.out.ok) store.fixedReply = true;   // 답 글은 서버 문장으로(모델 글이 옛 견적·금액을 말했을 수 있음, 교차 검수 P2-1)
    }
    let followup;
    {
      const pl = inquiry.plan(allUserTexts, req.body && req.body.state);
      inqType = pl.keep || 'catering';
      if (pl.need) {
        const d = await callModel(inquiry.classifyRequest(MODEL, messages)).catch(() => null);
        const t = d && !d.error ? inquiry.parseType(textOf(d)) : null;
        meta.inquiry = { classified: t || 'fail', before: pl.keep || null };   // (규칙으로 정한 경우는 아래 else)
        // 분류에 실패하면 지금 유형을 유지(없으면 케이터링 — 기존 흐름). 이미 정해진 유형을 '모호'로 되돌리지는 않음
        if (t && !(t === 'unclear' && pl.keep && pl.keep !== 'unclear')) inqType = t;
      }
      if (pl.rule) meta.inquiry = { rule: pl.rule, before: stateType0 };
      // 목적 질문을 이미 한 번 했으면 다시 묻지 않음(12-02 사용자 결정, 테스터 G24-7: 1·2턴 두 번 물음)
      if (inqType === 'unclear' && inquiry.askedPurpose(messages.filter((m) => m.role === 'assistant').map((m) => m.content))) {
        inqType = inquiry.afterAskType(allUserTexts) || 'unclear';   // 근거가 없으면 모호 그대로(모호 흐름은 다시 묻지 않음)
        meta.inquiry = Object.assign({}, meta.inquiry, { afterAsk: inqType });
      }
      if (inqType !== 'catering') meta.inquiryType = inqType;
    }
    if (inqType !== 'catering') {
      return await runInquiry({ LEAD_QUEUED, alertPending, allUserTexts, callModel, convo, english, flushLead, hasContact, inState, inqType, lastUser, leadBefore, leadDeliveries, leadKind, leadNote, leadSent, messages, meta, own, ownGenSaid, page, powerState, preTexts, queueLead, req, requestTime, res, resent, retryAsNew, sessionId, sidesSaid, textOf, timeState, urgentDays, urgentNote, usage, userAll });   // 문의 유형 상담 흐름 — src/chat/inquiry-flow.js
    }
    if (multiSite) return await runMultiSite({ctx:multiSite,conv,messages,req,res,inState,meta,usage,sessionId,page});
    followup = resolveStaffFollowup(allUserTexts, inState.followupReceipts, !leadBefore && lastSaysPhone);
    const unitReply = !lastSaysPhone && portionUnitInfo(allUserTexts, conv.menuData.menus);
    const mixedUnitReply = !unitReply && !lastSaysPhone && portionUnitInfo(allUserTexts, conv.menuData.menus, { includeOtherTopics: true });
    const info = lastUser && urgentDays === null && !lastSaysPhone && !alertPending && (!hasContact || leadBefore)
      ? cateringInfo({ text: lastUser.content, travel: conv.menuData.travel, menus: conv.menuData.menus, previousRegion: inState.cond?.rg, english, prevBot: (messages.slice(0, -1).filter((m) => m.role === 'assistant').pop() || {}).content }) : null;
    if (!followup && ((unitReply && !alertPending) || (info && !info.mixed && !mixedUnitReply && !(leadBefore && gasChanged(allUserTexts))))) {
      const reply = withGasNotice(unitReply || info.reply, allUserTexts, english);
      await logChat({ sessionId, page, userText: lastUser.content, reply, meta: { ...meta, usage, ...(unitReply ? { portionUnitInfo: true } : { cateringInfo: true }) } }).catch(() => {});
      return res.status(200).json({ reply, usage, state: { type: 'catering', ...inState } });
    }
    // 도구 호출이 나오면 실행하고 다시 물어보는 루프 (최대 4회 — Haiku는 계산 2번 + 접수를 한 답에서 해 3회를 다 쓰는 일이 있었음)
    // 도구는 4번까지, 그래도 끝나지 않으면 마지막 한 번은 도구 없이 지금까지 결과로 답하게 함
    // (운영 시험 11-23: 50명 음식 조합을 계속 계산하다 한도를 다 써서 "잠시 후 다시 시도해 주세요"로 끝남)
    const TOOL_ROUNDS = 4;
    for (let i = 0; i <= TOOL_ROUNDS; i++) {
      // 순수 단가 질문에 실패한 접수만 남아 있으면, 모델 계산 없이 기존 자동 재전송을 거친다.
      let data = unitReply ? { content: [{ type: 'text', text: unitReply }] } : await callModel({
          model: MODEL,
          max_tokens: 4096,   // Haiku 5.5는 생각이 기본으로 켜져 1024면 답이 문장 중간에서 잘렸음(24문항 중 2개)
          ...(IS_S55 ? { thinking: { type: S55_THINKING }, output_config: { effort: S55_EFFORT } } : {}),
          // 프롬프트 캐싱: 고정 지식(system)에 캐시 지점을 두면 tools+system이 함께 캐시된다.
          // 반복 요청 시 이 부분은 재계산하지 않고 캐시에서 읽어 비용·속도를 크게 줄인다(답변 품질은 동일).
          system: [
            { type: 'text', text: knowledge },
            { type: 'text', text: menuText, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: todayText(requestTime) },   // 날짜는 캐시 지점 뒤에(매일 바뀜)
            ...urgentNote,
            // 이메일만 받은 손님에게 "몇 분 안에 연락"은 지킬 수 없는 약속 → 메일로 보낸다고만(페르소나 재시험 11-24)
            { type: 'text', text: emailOnly ? '[봇에게] 이 손님은 전화번호 없이 이메일만 남겼어요. 접수 뒤 안내는 "담당자가 확인해서 견적서를 메일로 보내 드릴게요."로 하고, 몇 분 안에 연락드린다는 시간 약속이나 전화 이야기는 하지 마세요.' : `[봇에게] 접수 뒤 담당자 연락 안내는 "곧 연락드릴게요" 대신 이 문장을 그대로 쓰세요: "${contactWhen()}"` },
            ...leadNote,
            ...setNote,
            ...regionNote,
            ...travelNote,
            ...(info?.mixed ? [{ type: 'text', text: '[봇에게] 손님이 출장비와 다른 항목을 함께 물었어요. 출장비·요금표는 서버가 보드 데이터로 붙이니 나머지 질문에 각각 답하세요. 출장비만 묻는 부분 때문에 견적이나 접수를 새로 시작하지 마세요.' }] : []),
            ...(mixedUnitReply ? [{ type: 'text', text: '[봇에게] 제공 개수별 단가 답은 서버가 붙여요. 이 단가 질문의 제공 개수로 주문을 바꾸지 말고, 손님이 실제로 바꾼 다른 조건이나 문의에만 답하세요.' }] : []),
            ...siteNote,
            ...cardNote,
            ...(i === TOOL_ROUNDS ? [{ type: 'text', text: '[봇에게] 이번 답에서는 도구를 더 쓸 수 없어요. 지금까지의 계산 결과와 대화만으로 손님에게 바로 답하세요. 계산하지 않은 새 금액은 말하지 말고, 더 계산이 필요하면 무엇을 정해 주시면 계산해 드린다고만 하세요. 빈 답은 안 됩니다.' }] : []),
          ],
          tools,
          ...(i === TOOL_ROUNDS ? { tool_choice: { type: 'none' } } : {}),
          messages: convo,
      });
      if (data.error) {
        await alertFailure('error', { where: 'AI 호출', reason: data.error.message || 'API 오류', sessionId });
        if (!followup || !hasContact) {
          await flushLead();   // 모델 오류로 끝나도 모아 둔 접수는 보냄
          return res.status(500).json({ error: data.error.message || 'API 오류' });
        }
        data = { content: [] };   // 통화·문구 요청은 모델 답 없이도 서버가 접수하고 결과를 표시
      }

      if (data.stop_reason === 'tool_use') {
        const toolUses = data.content.filter((b) => b.type === 'tool_use');
        convo.push({ role: 'assistant', content: data.content });
        // 단, "잠깐만요, 계산해 볼게요!" 같은 빈말 줄은 빼고(바로 뒤에 "견적 나왔어요"가 와서 같은 말을 두 번 하는 것처럼 보임)
        const FILLER = /^(잠깐만?요?|잠시만?요?|네)?[,!~ ]*[^.?!]{0,40}(계산|확인|정리|반영|접수)[^.?!]{0,12}(볼게요|드릴게요|할게요|하겠습니다|해 볼게요)[!.~ 🙂😊]*$|^let me (calculate|check)/i;
        const pre = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
          .split('\n').filter((l) => !FILLER.test(l.trim())).join('\n').trim();
        if (pre) preTexts.push(pre);

        const runTool = async (tu) => {
          let out;
          if (tu.name === 'calculate_quote') {
            return await runCalculate({ allUserTexts, askedBanner, askedNow, boothQty, boothRefused, calcs, cardShown, condUnknown, english, gate, inState, indoorSaid, lastUser, messages, meta, ownGenSaid, powerState, req, timeState, tu, userAll });   // 계산 도구 — src/chat/quote-tool.js
          } else if (tu.name === 'submit_lead' && turn && !(turn.contact || turn.state === 'active')) {
            // 새 계약 첫 접수: 연락처는 동의와 함께 연락처 칸으로만(모델이 적은 번호로 접수하지 않음) → 접수 보류 + 연락처 칸
            store.out = store.out || { need: true };
            meta.tools.push({ name: 'submit_lead', input: {}, status: 'need_contact' });
            out = { status: 'not_sent', message: '[봇에게] 아직 접수하지 않았어요. 연락처는 아래 연락처 칸(개인정보 동의 포함)으로 받아요. 접수했다고 말하지 말고, 아래 칸에 연락처를 남겨 주시면 담당자에게 전달된다고 짧게 안내하세요.' };
          } else if (tu.name === 'submit_lead' && !turn && vetContact(tu.input, messages).status) {
            // 접수하지 않는 경우: 연락처 없음 / 010 자릿수·손님 글에 없는 번호 / 이메일 모양 / 남의 번호로 말한 번호(먼저 확인)
            const vetted = vetContact(tu.input, messages), why = vetted.status;
            const msg = vetted.reason === 'pattern'
              // 같은 숫자 반복·연속 숫자(010-2222-2222, 010-1234-5678) — 실제 번호로 보기 어려움(12-15 실무 요청)
              ? '[봇에게] 남긴 번호가 같은 숫자 반복이나 연속 숫자라 실제 연락처로 보기 어려워 접수하지 않았어요. "연락처를 다시 한 번 확인해 주시겠어요?"라고만 물어보고, 접수했다고 말하지 마세요.'
              : vetted.reason === 'mismatch'
              // 자릿수는 맞는데 손님 글의 숫자와 다름 — "한 자리 빠졌다"고 하면 틀린 안내(11-27 회귀: 그 말로 6번 사과함)
              ? '[봇에게] 접수하려는 번호가 손님이 쓴 번호와 달라 접수하지 않았어요. 손님이 쓴 번호를 그대로 넣어 다시 접수하세요. 번호를 읽기 어려우면 "번호를 숫자로 한 번만 다시 적어 주시겠어요?"라고만 물어보세요. "자릿수가 틀렸다"·"한 자리 빠졌다"고 말하지 말고, 접수했다고도 말하지 마세요.'
              : {
              need_contact: '[봇에게] 번호나 이메일이 없어 접수하지 않았어요. 연락처를 받은 뒤에 다시 부르세요.',
              check_phone: '[봇에게] 휴대폰 번호 자릿수가 맞지 않아 접수하지 않았어요(010 번호는 11자리). "번호가 한 자리 빠진 것 같아요. 다시 한 번 확인해 주시겠어요?"처럼 다시 물어보고, 접수했다고 말하지 마세요.',
              check_email: '[봇에게] 이메일 주소가 맞지 않아 접수하지 않았어요. "이메일 주소를 다시 한 번 확인해 주시겠어요?"라고 물어보고, 접수했다고 말하지 마세요.',
              confirm_contact: '[봇에게] 이 번호는 손님이 다른 사람·장소의 번호로 말한 것이라 접수하지 않았어요. "견적서와 확인 연락을 이 번호로 드리면 될까요? 아니면 다른 연락처를 남겨 주시겠어요?"라고 물어보고, 접수했다고 말하지 마세요.',
            }[why];
            out = { status: why, message: msg };
            // 보드는 submit_lead 기록의 input을 접수 정보로 읽음 — 받아들이지 않은 연락처가 접수 연락처처럼 보이지 않게 input에서 빼고 rejected에 따로 남김
            const tried = cleanLead(tu.input), rejected = {};
            ['phone', 'email'].forEach((k) => { if (tried[k]) { rejected[k] = tried[k]; delete tried[k]; } });
            meta.tools.push(Object.assign({ name: 'submit_lead', input: tried, status: why }, Object.keys(rejected).length ? { rejected } : {}));
          } else if (tu.name === 'submit_lead' && leadSent && !leadDraft && (milkAskPending(allUserTexts) || {}).now && !looksLikeChange(nonMilkPart((lastUser && lastUser.content) || ''))) {
            // 접수된 대화에서 손님이 우유 음료를 묻기만 함("라떼도 되나요?") — 변경 요청으로 보내지 않음(12-02 사용자 결정). 다음 말에서 정하지 않으면 서버가 문의로 전달
            meta.tools.push({ name: 'submit_lead', input: cleanLead(tu.input), status: 'skipped_milk_question' }); meta.milkQuestionGuard = true;
            out = { status: 'not_sent', message: '[봇에게] 손님은 음료를 묻기만 했어요. 접수 변경으로 보내지 않았어요 — 질문에만 답하고 "접수"·"전달"이라는 말은 쓰지 마세요.' };
          } else if (tu.name === 'submit_lead' && !leadDraft && inState.cond && inState.cond.sub && !calcs.some((c) => c && c.status === 'ok')
            && milkWish(allUserTexts).join('|') !== milkWish(allUserTexts.slice(0, -1)).join('|')) {
            // 이번 말에서 우유 음료를 넣거나 빼서(기본 구성 복귀 포함) 구성이 바뀌었는데 다시 계산하지 않고 접수 — 알림 명세가 직전 견적(바뀌기 전 금액)으로 나가던 일(6차 검수 P1-2: 복귀 후 상단 760,000원·명세 800,000원)
            meta.tools.push({ name: 'submit_lead', input: cleanLead(tu.input), status: 'need_recalc' }); meta.milkRecalcGuard = true;
            out = { status: 'not_sent', message: '[봇에게] 손님이 이번 말에서 음료 구성을 바꿔서(우유 음료 넣기·빼기) 앞선 견적과 금액이 달라요. 아직 접수하지 않았어요. 먼저 calculate_quote로 바뀐 구성의 견적을 다시 계산하고, 그 결과로 submit_lead를 다시 부르세요.' };
          } else if (tu.name === 'submit_lead') {
            const input = cleanLead(tu.input);   // 손님이 넣은 값 정리(문자·시트·보드 기록 모두 이 값)
            const vet = turn ? {} : vetContact(tu.input, messages);   // 한쪽 연락처만 이상하면 그쪽만 빼고 접수(새 계약 턴은 연락처를 보드·연락처 칸에서만 씀)
            if (turn) { input.phone = ''; input.email = ''; }
            if (vet.dropPhone) { input.note = [input.note, `챗봇이 적은 번호(${input.phone})는 손님 글과 맞지 않아 뺌`].filter(Boolean).join(' / '); input.phone = ''; }
            if (vet.dropEmail) { input.note = [input.note, '챗봇이 적은 이메일은 손님 글과 맞지 않아 뺌'].filter(Boolean).join(' / '); input.email = ''; }
            if (leadSent && !retryAsNew) input.isUpdate = true;   // (알림이 한 번도 안 간 재전송은 신규로) 모델이 isUpdate를 빠뜨려 같은 손님이 '상담 신청'으로 여러 번 들어가던 일 막기
            else input.isUpdate = false;           // 반대로 첫 접수인데 모델이 isUpdate를 붙이면 '추가 정보'로 들어가 신규가 묻히던 일(11-25 dev 합본 시험)
            leadSent = true;
            const origDate = input.eventDate;
            const fd = fixPastDate(input.eventDate); input.eventDate = fd.date;
            // "일정" 칸(손님 말 그대로)에도 같은 날짜가 있으면 같이 고침 — 한 문자에 연도가 두 가지로 나오던 일
            if (fd.note && fd.date !== origDate && typeof input.datetime === 'string') input.datetime = input.datetime.split(origDate).join(fd.date);
            // 배식 시간도 손님이 말한 근거가 있어야 함(4차 검수 TC-02·06: 손님이 말하지 않은 14:00~17:00이 신규 접수에 들어가고 같은 답에서 '미정'으로 정정 알림)
            // 근거: 손님 말의 시각, 직전 견적 조건의 시작 시각, 이번 계산의 배식 시간 — 없으면 모델이 넣은 시각을 뺌(기본 3시간은 길이로만)
            // 손님이 시간에 대해 마지막으로 '미정'이라고 했으면 예전에 말한 시각·직전 시작 시각도 근거로 보지 않음
            if ((timeState === 'unknown' || (!/\d\s?시|:\d{2}|오전|오후|아침|점심|저녁|낮|정오|자정|noon|[ap]\.?m\b|o'?clock/i.test(userAll) && !(inState.cond && inState.cond.start))) && !calcs.some((c) => c && c.status === 'ok' && c.serveTime)) {
              if (input.serveTime) { delete input.serveTime; meta.leadTimeGuard = true; }
              if (typeof input.datetime === 'string' && /\d{1,2}:\d{2}/.test(input.datetime)) { input.datetime = input.datetime.replace(/\s*\d{1,2}:\d{2}(\s*[~-]\s*\d{1,2}:\d{2})?/g, '').trim(); meta.leadTimeGuard = true; }
            }
            const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
            if (resent && !followup && input.isUpdate && !leadDraft) {   // 앞서 같은 말로 이미 전달됨 — 담당자에게 같은 알림이 두 번 가지 않게
              meta.tools.push({ name: 'submit_lead', input, status: 'submitted', duplicate: true, resent: true });
              return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify({ status: 'already_sent', message: '[봇에게] 손님이 앞서 보낸 것과 같은 내용이라 다시 전달하지 않았어요(이미 담당자에게 전달돼 있음). "앞서 말씀하신 내용은 이미 담당자에게 전달돼 있어요"라고 답하세요.' }) };
            }
            if (leadDraft) meta.leadMergedInRequest = true;   // 같은 요청에서 다시 부른 접수 — 앞 내용과 합쳐 마지막 내용으로 한 번만 보냄(PR #126 코드 검수)
            // 답을 마칠 때 보냄 — 그때의 계산 결과(calcs)·도구 전 글(preTexts)로 견적 줄을 만듦
            queueLead(input, () => ({ dateNote: fd.note, botTexts: [...history, ...preTexts], calcs, history, card: { shown: cardShown || cardSkipped, skipped: cardSkipped } }));
            out = { status: 'accepted', message: LEAD_QUEUED };
            // 날짜가 있으면 그날 직영 여유(보드 '챗봇 상담'에 🟢/🟡/🟠로 표시 + 이후 응대 깊이)
            // 전기 없다는 말이 대화에 있었으면 발전기까지 따져서 판단 (예전엔 빠져서 발전기 모자란 날도 '여유'로 나왔음)
            const allUser = convo.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content).join(' ');
            const powerOff = /전기\s*(가|는|도)?\s*(없|안\s*(돼|되|들어)|불가|모르)|콘센트\s*(가|는)?\s*없/.test(allUser);
            const cap = input.eventDate ? await capacityCheck(input.eventDate, input.menu || '', powerOff) : null;
            const guide = capacityGuide(cap); if (guide) out = Object.assign({}, out, { note: guide });
            // 연락처와 함께 온 질문을 접수 인사로 덮어 버리는 일이 잦아서 도구 결과에 다시 짚어 줌
            out = Object.assign({}, out, { reminder: '[봇에게] 손님의 마지막 말에 질문(결제·가격·가능 여부 등)이 있었다면 답의 첫 줄에서 그 질문에 먼저 답한 뒤 접수 안내를 하세요.' });
            if (cap) leadCapLevel = cap.level;   // 상담 기록(meta.tools)은 실제로 보낼 때 한 건만 남김 — 그때 여유 표시도 같이
            meta.lead = true;
            leadKind = leadKind === 'new' || !input.isUpdate ? 'new' : input.changes || leadKind === 'change' ? 'change' : 'update';   // 답 끝 접수 표시 줄 고르기
          } else {
            out = { error: 'unknown tool' };
          }
          return {
            type: 'tool_result',
            tool_use_id: tu.id,
            content: JSON.stringify(out),
          };
        };
        // 계산을 먼저 다 끝낸 뒤 접수(같은 답에서 둘 다 부르면 접수 문자에 새 견적이 실리게), 접수끼리는 차례로(두 번째가 '추가 정보'가 되게)
        const done = {};
        await Promise.all(toolUses.filter((tu) => tu.name !== 'submit_lead').map(async (tu) => { done[tu.id] = await runTool(tu); }));
        for (const tu of toolUses.filter((t) => t.name === 'submit_lead')) done[tu.id] = await runTool(tu);
        const results = toolUses.map((tu) => done[tu.id]);

        convo.push({ role: 'user', content: results });
        continue; // 결과를 넣고 한 번 더 AI에게 물어본다
      }

      const flushed = await flushLead();   // 이번 요청에서 모아 둔 접수를 최종 내용으로 한 번 전달(이번 계산 결과까지 반영)
      if (flushed?.sameAsSent || flushed?.skippedQuestion) leadKind = null;
      else if (flushed?.kind) leadKind = flushed.kind;
      await applyCompare();   // 접수 없이 글만 쓴 진행 요청도 비교 견적으로(자동 진행 전달 경로가 이 계산을 씀)
      if (cmpHold) { meta.lead = true; meta.compareHold = true; }   // 확인 못 한 비교 견적이면 자동 진행 전달도 막음
      const polished = await polishReply({ calcs, convo, data, english, gate, inState, menuText, knowledge, messages, meta, own, powerUnknownSaid, preTexts });   // 최종 답 조립·보정 — src/chat/reply-guards.js
      const { hasPhone, CONTACT, lastUserText, prevBot, wantsGo, proceedAsk } = polished;
      let { reply } = polished;
      if (info?.mixed && !calcs.length) reply = withTravelBlock(reply, info.reply, conv.menuData.travel);
      if (mixedUnitReply) reply = [mixedUnitReply, reply].filter(Boolean).join('\n\n');
      const followed = await cardAndFollowups({ CONTACT, alertPending, allUserTexts, calcs, cardShown, cardSkipped, condUnknown, english, followup, gate, inState, lastUser, lastUserText, leadBefore, leadDeliveries, leadKind, messages, meta, own, ownGenSaid, powerState, preTexts, proceedAsk, reply, req, resent, retryAsNew, sessionId, sidesSaid, timeState, wantsGo });   // 연락처 카드·최소 미달·자동 접수 — src/chat/card-and-followups.js
      const { card } = followed;
      reply = followed.reply;
      leadKind = followed.leadKind;
      const finished = await finishReply({ allUserTexts, calcs, english, followup, hasPhone, inqType, lastUser, lastUserText, leadDeliveries, leadKind, messages, meta, powerUnknownSaid, reply, urgentDays, previousQuote: !gate && inState.quote === 'ok' ? inState.cond : null });   // 답 마무리 보정·접수 표시 — src/chat/reply-finish.js
      const { lstate } = finished;
      reply = finished.reply;
      if (cmpHold) reply = english ? CMP_HOLD_EN : CMP_HOLD_KO;   // 확인 질문만 — 이전 금액·접수 안내를 같이 내보내지 않음
      // 새 계약 턴에서 서버가 접수(진행 요청 등)를 했는데 모델 답이 비었거나 보정으로 모두 빠진 경우(모델 submit_lead가 아니라 '전달했어요' 문장이 지워짐):
      // 빈 답을 보내면 손님 화면에 아무 글이 없고 상담 기록 답 행(meta.case)도 남지 않음(홈페이지 E2E 1b4f0dab·810bcc54) → 접수 결과에 맞는 서버 문장
      if (store && store.out && store.out.ok && !String(reply || '').trim()) reply = CASE_REPLY[store.out.status]?.[english ? 'en' : 'ko'] || CASE_REPLY.noop[english ? 'en' : 'ko'];
      // 서버가 새 가격으로 다시 계산한 턴 또는 보드 금액 판정이 mismatch인 턴(GPT 재검수 P1-03): 모델 답에는 옛 가격·검증 안 된 금액이 있을 수 있음
      // → 모델 글을 쓰지 않고 서버 문장만. 손님 화면·상담 기록(logChat)·카드·스냅샷·문자가 같은 금액 기준(카드 = 보드 확정 견적, mismatch면 금액 없음)
      const replaced = caseMoneyReply(english, store);
      if (replaced) reply = replaced;
      // 상담 기록은 답을 먼저 보낸 뒤 저장 (손님 대기 시간 줄이기). Vercel이 응답 뒤에도 끝까지 기다리게 waitUntil 사용,
      // 그 기능이 없는 곳(로컬 시험 서버 등)에서는 예전처럼 저장하고 나서 보냄
      // 이번 답의 비용(달러) — 대화 기록(meta.usage)에 남겨 보드에서 대화별 비용을 볼 수 있게
      const pr = PRICE[MODEL.replace(/-\d{8}$/, '')];
      if (pr) usage.usd = Math.round(((usage.input * pr.in + usage.output * pr.out + usage.cacheWrite * pr.cw + usage.cacheRead * pr.cr) / 1e6) * 1e5) / 1e5;
      meta.usage = usage;
      // 새 계약 턴만 구조 카드(C7 v1, 관문 적용) — 기존 card 신호와 별개 칸. 이번 턴에 접수했으면 보드에 넣은 견적(고른 음료 포함)으로.
      // 상담 기록에는 검사(validCard)를 통과한 카드만 meta.card로(원본 견적·연락처는 기록하지 않음)
      const cards = turn ? cardsFor({ calcs, gate, menuData: conv.menuData, quote: store && store.out && store.out.ok ? store.out.quote : null }) : [];
      if (cards.length) meta.card = cards[0];
      const logP = logChat({ sessionId, page, userText: lastUser && lastUser.content, reply, meta }).catch(() => ({ ok: false }));
      const vctx = globalThis[Symbol.for('@vercel/request-context')];
      const ctx = vctx && typeof vctx.get === 'function' ? vctx.get() : null;
      let followupReceipt = meta.followupReceipt;
      if (boardRequired(lstate) || followupReceipt && !receiptOk(followupReceipt.board)) {
        // 알림도 시트도 안 된 접수: 상담 기록(보드)에 남았는지 기다려 보고, 그것도 실패면 접수됐다고 하지 않음
        const lg = await logP;
        if (followupReceipt) followupReceipt = { ...followupReceipt, board: channelState(lg?.ok, !!lg?.skipped) };   // 상담 기록 설정 없음(skip)은 성공 아님
        if (boardRequired(lstate) && !lg?.ok) {
          await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: leadFailReason(lstate), sessionId });
          // 직원 알림이 접수된 경우 전달한 상담 상태(snap)를 유지 — 다음 턴 변경 판단이 신규로 되돌아가지 않게(#290)
          const keepSnap = lstate === 'delivered' && meta.leadSnap ? { snap: meta.leadSnap } : null;
          res.logRec = lg;   // 못 넣은 기록은 암호화해 화면에 맡김 → 다음 요청·복구 요청에서 다시 저장(#292)
          const state = (followupReceipt || keepSnap) && { type: 'catering', ...inState, ...(keepSnap || {}), ...(followupReceipt ? { followupReceipts: [...(inState.followupReceipts || []).filter((r) => r.key !== followupReceipt.key), followupReceipt] } : {}) };
          return res.status(200).json({ reply: leadFailReply(lstate, english, leadDeliveries), usage, leadFailed: true, ...(state ? { state } : {}) });
        }
      } else if (store && store.out && store.out.ok && !store.out.replay) {
        // 새 계약 턴에서 보드 접수(신규·변경·진행·noop)가 된 턴: 답 행(meta.case)이 이관 대조 기준이라 저장을 기다리고, 실패하면 화면에 맡겨 다음 요청에 다시 저장(#292 방식).
        // 응답 뒤 저장(waitUntil)으로 두면 실패해도 복구가 없어 답 행이 빠짐(홈페이지 E2E 1b4f0dab noop 턴)
        const lg = await logP;
        if (!lg || !lg.ok) { console.warn('[chat] 접수 턴 상담 기록 저장 실패 → 화면에 맡김', { timeout: !!(lg && lg.timeout), status: lg && lg.status }); res.logRec = lg; }
      } else if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(logP); else await logP;
      // 음료 구성을 묻는 답이면 화면 아래(입력칸 위)에 '음료 고르기' 버튼을 띄우게 목록을 같이 보냄
      // (대화가 길면 메뉴는 위, 답은 아래라 손님이 위아래로 오가야 했음)
      const picker = drinkPicker(reply);
      // 새 계약 활성 상담에서 계산만 하고 보드 접수가 없었던 턴은 표현과 상관없이 비교로 봉인("300잔이면요?", 교차 검수 P1-a)
      const casePreview = !!(store && turn && turn.current) && !(store.out && (store.out.ok || store.out.error)) && calcs.some((c) => c && c.status === 'ok' && c._input);
      const previewOnly = (caseActive && (!leadKind || followup?.retry) && quoteInquiry(lastUserText)) || casePreview;
      const { outState } = await buildNextState({ askedNow, calcs: previewOnly || cmpHold ? [] : calcs, card, inState, meta, powerState: previewOnly ? null : powerState, reply, sidesSaid: previewOnly ? undefined : sidesSaid, timeState: previewOnly ? null : timeState, followupReceipt });
      // 비교 견적 입력: 비교만 한 턴이면 서버가 실제로 계산한 입력 전체를 봉인해 남김. 계산·접수·변경·취소가 있었던 턴이면 버리고, 아무 일 없는 턴만 그대로 이어 줌(#113 v10 TC-04)
      { const lastText = (lastUser && lastUser.content) || '';
        // 한 턴에 구성이 다른 견적을 둘 이상 계산한 비교(v11 C): 마지막 것 하나만 봉인하면 "간편세트로 진행"에 베이직으로 전달되던 일 → 후보를 모두 봉인하고 진행 말로 고름
        const oks = previewOnly ? calcs.filter((c, i) => c && c.status === 'ok' && c._input && calcs.findLastIndex((d) => d && d.status === 'ok' && d._input && d.subtotal === c.subtotal) === i) : [];
        const strip = (inp) => { const { userTexts, ...rest } = inp; return rest; };
        const okIn = oks.length >= 2 ? { userTexts: null, multi: oks.map((c) => strip(c._input)) } : previewOnly ? [...calcs].reverse().find((c) => c && c.status === 'ok' && c._input)?._input : null;
        if (okIn) { const { userTexts, ...input } = okIn; const sealed = JSON.stringify(input).length <= 4000 && sealCompare(input, cmpBase, sid0); outState.cmp = sealed || { bad: true }; }   // 봉인 못 하면(4000자 초과 등) 다음 진행 요청은 옛 견적으로 전달하지 않고 확인 질문(독립 검수)
        else if (previewOnly) outState.cmp = { bad: true };   // 비교 계산이 실패했거나 모델이 계산 없이 되묻기만 한 턴: 다음 진행 요청은 이전 견적으로 전달하지 않고 확인 질문(v10 TC-04b, 12/8 실제 수신 시험)
        else if (!previewOnly && cmpOpen.input && !calcs.length && !leadDeliveries.length && !cmpHold && !cancellationRequested(lastText) && !looksLikeChange(lastText)) outState.cmp = inState.cmp; }
      return res.status(200).json(Object.assign({ reply, usage }, picker ? { picker } : {}, card ? Object.assign({ card }, meta.managerCard ? { cardKind: 'inquiry' } : {}) : {}, cards.length ? { cards } : {}, meta.inquiry || (req.body && req.body.state) || calcs.length || followupReceipt ? { state: outState } : {}));   // 유형을 판정했거나 화면이 상태를 보냈으면 돌려줌(이슈 #80)
    }

    // 도구를 여러 번 부르다 최종 답을 못 받고 끝난 경우: 이번 요청에서 이미 접수했으면 손님이 다시 보내 중복 접수되지 않게 접수됐다고 알림
    const flushed = await flushLead();   // 모아 둔 접수가 있으면 보냄
    await applyCompare();
    // 비교 견적 확인 보류면 정상 종료와 같은 확인 질문만(접수됐다고 안내하지 않음)
    if (cmpHold) return res.status(200).json(Object.assign({ reply: english ? CMP_HOLD_EN : CMP_HOLD_KO }, req.body && req.body.state ? { state: req.body.state } : {}));
    if (flushed?.sameAsSent || flushed?.skippedQuestion) leadKind = null;
    else if (flushed?.kind) leadKind = flushed.kind;
    if (leadKind) {
      const lstate = leadState(leadDeliveries);
      const done = english ? 'Your request has been received. Our staff will contact you soon.' : lstate === 'delivered' ? '접수는 됐어요. ' + contactWhen() : '접수는 됐어요. 담당자가 확인 후 연락드릴게요.';
      const doneReply = done + '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
      // 이 경로는 상담 기록이 빠져 있었음 — 접수가 보드에 안 보이던 일. 기록하고, 알림·시트가 모두 실패했으면 기록 결과까지 보고 안내
      const lg = await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply: doneReply, meta: Object.assign(meta, { usage, fallback: true, leadState: lstate }) }).catch(() => ({ ok: false }));
      if (boardRequired(lstate) && (!lg || !lg.ok)) {
        await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: leadFailReason(lstate), sessionId });
        res.logRec = lg;   // 못 넣은 기록은 암호화해 화면에 맡김 → 다음 요청·복구 요청에서 다시 저장(#292)
        return res.status(200).json({ reply: leadFailReply(lstate, english, leadDeliveries), leadFailed: true });
      }
      return res.status(200).json({ reply: doneReply });
    }
    // 이 경로도 상담 기록에 남김(전에는 기록이 빠져 주간 점검에서도 안 보였음)
    await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply: '(도구 반복 끝, 답 없음)', meta: Object.assign(meta, { usage, fallback: true }) }).catch(() => {});
    await alertFailure('error', { where: '도구 반복 끝(답 없음)', reason: `도구 ${meta.tools.length}회 뒤 최종 답 없음`, sessionId });
    return res.status(200).json({ reply: '죄송해요, 잠시 후 다시 시도해 주세요.' });
  } catch (e) {
    await alertFailure('error', { where: '서버 예외', reason: String((e && e.message) || e).slice(0, 300), sessionId: (req.body && req.body.sessionId) || '' });
    return res.status(500).json({ error: String(e) });
  }
}

module.exports.drinkRequest = drinkRequest;   // 시험용(손님 희망 음료 목록 파서)
module.exports.extrasSaid = extrasSaid;   // 시험용(추가 요청 메뉴 찾기)
module.exports.fixWeekdays = fixWeekdays;   // 시험용(요일 바로잡기)
