// src/chat/inquiry-flow.js — 케이터링이 아닌 문의(진행하지 않는 범위·목적 모호·일반판매·행사 렌탈·밥차) 상담 흐름 — 이슈 #80~82
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { IS_S55, S55_THINKING, S55_EFFORT, MODEL, PRICE } = require('./model-config.js');
const { alertFailure } = require('../notification/slack-alert.js');
const inquiry = require('../inquiry/inquiry.js');
const { tools } = require('./tool-defs.js');
const { cleanLeadValue, cleanLead, fixPastDate } = require('./text-fixes.js');
const { todayText, popupContactWhen } = require('../knowledge/runtime-notes.js');
const { popupBlock, popupShown } = require('../inquiry/popup-contacts.js');
const { vetContact } = require('../inquiry/contact.js');
const { handleLead } = require('../notification/lead.js');
const { gasChanged, withGasNotice } = require('./gas-policy.js');
const { COMPANY_PHONE_RE } = require('../config/company-contact.js');
const { looksLikeChange, LEAD_MARK_ANY, leadState, fixDeliveredClaim, leadMark, leadFailReply, leadFailReason, URGENT_CONTACT, fixNoLeadReply, boardRequired } = require('./lead-marks.js');
const { withUrgentEventGuidance } = require('../utils/urgent-event.js');
const { logChat } = require('../integrations/chat-log.js');
const { stripCasePhotos, wrapCaseFor, dropPhotoPointers, dropNoMaterial, WRAP_CASE_MARK, BRANDING_CASE_MARK, STANBY_CASE_MARK } = require('./case-photos.js');
const menuSource = require('../menu/menu-source.js');   // 시험에서 바꿔 끼울 수 있게 모듈째로

// 기업 팝업·렌탈 진행 과정(12-02 챗봇 강화 — 정책에 있는 단계만). 손님이 과정·절차를 물을 때 서버가 붙임
const PROCESS_MARK = '진행 과정';
const PROCESS_BLOCK = {
  ko: `**${PROCESS_MARK}**\n① 상담 접수 — 아래 연락처 칸에 남겨 주시면 접수돼요\n② 담당 매니저 연락 — 일정·장소·차량·랩핑 여부를 확인해요\n③ 비용 안내 — 확인된 조건에 맞춰 안내드려요`,
  en: '**How it works**\n1) Leave your contact below to submit the inquiry\n2) Our pop-up manager contacts you to check date, place, truck and wrapping\n3) We quote the cost based on those conditions',
};
const PROCESS_ASK = /프로세스|과정|절차|진행\s?(?:방식|방법|순서)|어떻게\s?진행|진행은\s?어떻게|process|how\s+(?:does\s+it|it)\s+work/i;

// 문의 유형이 케이터링이 아니면 handler 대신 이 흐름이 답하고 응답(res)까지 보낸다(항상 응답을 보내고 끝남).
// 진행하지 않는 범위는 정해진 글, 정보를 모으는 유형은 note_inquiry·submit_lead 도구로 모은 뒤 담당자 접수로 마무리.
// leadSent·leadKind는 이 흐름 안에서만 바뀜(이 흐름이 응답을 보내고 끝나 handler가 다시 읽지 않음).
async function runInquiry({ LEAD_QUEUED, alertPending, allUserTexts, callModel, convo, english, flushLead, hasContact, inState, inqType, lastUser, leadBefore, leadDeliveries, leadKind, leadNote, leadSent, messages, meta, own, ownGenSaid, page, powerState, preTexts, queueLead, req, requestTime, res, resent, retryAsNew, sessionId, sidesSaid, textOf, timeState, urgentDays, urgentNote, usage, userAll }) {
  const T = inqType, lang = english ? 'en' : 'ko';
  const prevBot = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));
  let reply = '', card = null;
  const INQ_CARD = T === 'rental_event'   // 기업 팝업·렌탈: 영업시간 기준 15분 이내 연락(12-02 확정 정책)
    ? { ko: '연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 영업시간 기준 15분 이내에 담당 매니저가 상세 내용을 안내드려요.', en: 'Please leave a phone number or email below — our pop-up manager will contact you within 15 minutes during business hours.' }
    : { ko: '담당자가 검토 후 연락드릴 수 있게 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주세요.', en: 'Please leave a phone number or email below so our staff can review and contact you.' };
  const sysOpts = IS_S55 ? { thinking: { type: S55_THINKING }, output_config: { effort: S55_EFFORT } } : {};
  const fail = async (d) => { await alertFailure('error', { where: 'AI 호출(문의 유형)', reason: (d && d.error && d.error.message) || 'API 오류', sessionId }); return res.status(500).json({ error: (d && d.error && d.error.message) || 'API 오류' }); };
  if (inquiry.CLOSED.includes(T)) {
    // 진행하지 않는 범위: 처음에는 정해진 글로 분명히 안내(모델 호출 없음), 그 뒤 말에는 도구·메뉴판 없이 짧게 답함
    const fixed = inquiry.CLOSE_TEXT[T][lang];
    if (!prevBot.some((t) => t.includes(fixed.split('\n')[0]))) reply = fixed;
    else {
      const d = await callModel({ model: MODEL, max_tokens: 2048, ...sysOpts, system: inquiry.CLOSED_SYSTEM(T), messages: convo });
      if (!d || d.error) return fail(d);
      reply = inquiry.stripCatering(textOf(d), T).reply || fixed.split('\n')[0];
    }
  } else if (T === 'unclear') {
    const q = inquiry.ASK_PURPOSE[lang];
    // 목적이 모호해도 출력물(스티커·현수막·X배너) 확정 정책은 안내(v8 TC-08) — 금액은 보드 기타비용 값
    const printAsk = inquiry.PRINT_ASK.test(String((lastUser && lastUser.content) || ''));
    const fees = printAsk || prevBot.some((t) => t.includes(q.split('\n')[0])) ? ((await menuSource.getMenuData().catch(() => null)) || {}).fees : null;
    if (!prevBot.some((t) => t.includes(q.split('\n')[0]))) { reply = printAsk ? inquiry.printPolicy(fees, lang) + '\n\n' + q : q; if (printAsk) meta.printPolicy = true; }
    else {
      const d = await callModel({ model: MODEL, max_tokens: 2048, ...sysOpts, system: [{ type: 'text', text: inquiry.UNCLEAR_SYSTEM }, { type: 'text', text: '# 출력물 확정 정책(목적과 상관없이 안내 가능)\n' + inquiry.printPolicy(fees, 'ko') }], messages: convo });
      if (!d || d.error) return fail(d);
      reply = inquiry.stripCatering(textOf(d), T).reply || q;
      // 목적 질문에 답이 모호해도 다시 묻지 않음(12-02) — 담당자가 목적을 확인하게 연락처를 받고, 받으면 접수
      if (!leadBefore && !meta.lead && (own.phones.length || own.emails.length)) {
        const input = { contactName: '미기재', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: '문의 목적 확인 필요 — 목적 질문에 답이 분명하지 않음(손님 말은 상담 기록에서 확인)', isUpdate: false };
        const out = await handleLead(input, { botTexts: prevBot, calcs: [], history: prevBot, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
        leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
        meta.lead = true; leadKind = 'new';
      } else if (!hasContact && !leadBefore) { card = 'ask'; reply = reply + '\n\n' + INQ_CARD[lang]; }
    }
  } else {
    // 정보를 모아 담당자 상담 접수로 마무리하는 유형(일반판매·행사 렌탈·밥차): 가격 도구·메뉴판 없이, 모은 정보와 접수 도구만
    const itools = inquiry.inquiryTools(T, tools.find((t) => t.name === 'submit_lead'));
    // 모델이 묻지도 않은 칸을 "미정"으로 채우면 정보가 모인 것으로 보여 연락처 칸이 일찍 뜸(리뷰 #107 실제 모델 확인) — "미정"류 값은 손님이 모른다·미정이라고 말한 적이 있을 때만 받음
    const UNDECIDED = /^\s*(미정|모름|모르겠|확인\s?(필요|중|전)|추후|아직|미확인|정해지지\s?않|tbd|unknown)/i;
    const saidUnknown = /몰라|모르|미정|아직|정해지지|정해진\s?게\s?없|확인\s?중|나중에\s?(정|알려)/.test(userAll);
    const clean = (o) => { const out = {}; Object.entries(o || {}).forEach(([k, v]) => { if (inquiry.SLOTS[T].some(([sk]) => sk === k) && typeof v === 'string' && v.trim() && (!UNDECIDED.test(v) || saidUnknown)) out[k] = cleanLeadValue(v, 200); }); return out; };
    let slots = {}, noted = false;
    // 분류되기 전 턴에 손님이 말한 숫자 정보도 칸에 넣음 — 모델이 note_inquiry에 빠뜨려 같은 것을 다시 묻던 일(테스터 G08-02-S: 1턴의 "방문객 1,000명"을 3~5턴에 다시 물음)
    if (T === 'sales') {
      // "1,000명 정도 되는 규모"처럼 규모로 말한 것도(테스터 G16·G17-TC02: 3턴에 방문객 수를 다시 물음)
      const vis = userAll.match(/(?:방문객|관람객|유동\s?인구|인원|손님)[^\d\n]{0,12}(?:약\s?)?([\d,]+\s?(?:만\s?)?명)|(?:약\s?)?([\d,]+\s?(?:만\s?)?명)\s?(?:정도|가량|내외|예상|쯤|이상)?[^\n]{0,6}(?:방문|올|오|예상)|(?:약\s?)?([\d,]+\s?(?:만\s?)?명)\s?(?:정도|가량|내외|쯤)?\s?(?:되는\s?)?(?:의\s?)?(?:규모|행사)/);
      if (vis) slots.visitors = (vis[1] || vis[2] || vis[3]).replace(/\s/g, '') + (/정도|가량|내외|쯤/.test(vis[0]) ? ' 정도' : '');
      const tr = userAll.match(/(?:트럭|푸드트럭|차량)\s?(\d+)\s?대|(\d+)\s?대\s?(?:정도\s?)?(?:희망|섭외|필요|정도)/);
      if (tr) slots.trucks = (tr[1] || tr[2]) + '대 희망';
    }
    const history = prevBot;
    const sys = [{ type: 'text', text: inquiry.systemFor(T) }, { type: 'text', text: todayText(requestTime) }, ...urgentNote, ...leadNote];
    const ROUNDS = 3;
    for (let i = 0; i <= ROUNDS; i++) {
      const d = await callModel({ model: MODEL, max_tokens: 4096, ...sysOpts, system: sys, tools: itools, ...(i === ROUNDS ? { tool_choice: { type: 'none' } } : {}), messages: convo });
      if (!d || d.error) { await flushLead(); return fail(d); }   // 모델 오류로 끝나도 모아 둔 접수는 보냄
      if (d.stop_reason !== 'tool_use') { reply = textOf(d); break; }
      convo.push({ role: 'assistant', content: d.content });
      const results = [];
      for (const tu of d.content.filter((b) => b.type === 'tool_use')) {
        let out;
        if (tu.name === 'note_inquiry') {
          slots = Object.assign({}, slots, clean(tu.input)); noted = true;
          const miss = inquiry.missingSlots(T, slots);
          meta.tools.push({ name: 'note_inquiry', input: slots, missing: miss });
          out = { missing: miss, next: miss.length
            ? `[봇에게] 아직 없는 정보만 물어보세요(이미 들은 것은 다시 묻지 말 것, 한 번에 세 가지까지): ${miss.join(' / ')}. 연락처는 아직 묻지 마세요.`
            : hasContact ? (leadSent ? '[봇에게] 필요한 정보가 모두 모였고 이미 접수돼 있어요. 손님이 바꾼 내용이 있으면 submit_lead(isUpdate:true)로 다시 전달하세요.' : '[봇에게] 필요한 정보가 모두 모였어요. submit_lead로 접수하세요.')
            : '[봇에게] 필요한 정보가 모두 모였어요. 받은 내용을 두세 줄로 확인만 하고 끝내세요. 연락처를 묻는 문장은 쓰지 마세요(화면이 연락처 칸을 띄움). 아직 접수 전이라 "접수"라는 말도 쓰지 마세요.' };
        } else if (tu.name === 'submit_lead') {
          const vet = vetContact(tu.input, messages);
          if (vet.status) {
            out = { status: vet.status, message: '[봇에게] 연락처가 없거나 맞지 않아 접수하지 않았어요. 연락처를 다시 확인해 달라고 하고, 접수했다고 말하지 마세요.' };
            meta.tools.push({ name: 'submit_lead', input: cleanLead(Object.assign({}, tu.input, { phone: undefined, email: undefined })), status: vet.status });
          } else if (resent && leadSent) {
            out = { status: 'already_sent', message: '[봇에게] 앞서 보낸 것과 같은 내용이라 다시 전달하지 않았어요. "이미 담당자에게 전달돼 있어요"라고 답하세요.' };
            meta.tools.push({ name: 'submit_lead', input: cleanLead(tu.input), status: 'submitted', duplicate: true, resent: true });
          } else {
            const input = cleanLead(tu.input);
            if (vet.dropPhone) input.phone = ''; if (vet.dropEmail) input.email = '';
            input.isUpdate = leadSent && !retryAsNew; leadSent = true;
            const fd = fixPastDate(input.eventDate); input.eventDate = fd.date;
            input.inquiryType = T; input.inquirySlots = slots;
            delete input.quote; delete input.drinkChoice; delete input.menu;   // 케이터링 견적 칸은 쓰지 않음(메뉴 유형은 모은 정보 줄에 있음)
            input.inquirySlots = Object.assign({}, slots);
            queueLead(input, () => ({ dateNote: fd.note, botTexts: [...history, ...preTexts], calcs: [], history }));   // 답을 마칠 때 한 번만 보냄
            meta.lead = true; leadKind = leadKind === 'new' || !input.isUpdate ? 'new' : input.changes ? 'change' : 'update';
            out = { status: 'accepted', message: LEAD_QUEUED };
          }
        } else out = { error: 'unknown tool' };
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
      }
      convo.push({ role: 'user', content: results });
    }
    await flushLead();   // 모아 둔 접수를 최종 내용으로 한 번 전달
    const lastText = String((lastUser && lastUser.content) || '');
    // 연락처를 줬는데 모델이 접수를 빠뜨리면 서버가 대신 접수(접수 손실 막기) — 케이터링과 같은 안전장치
    // 앞 접수의 담당자 알림이 실패했는데 모델이 다시 접수하지 않았으면 서버가 다시 보냄(테스터 G18)
    if ((!leadBefore || alertPending) && !meta.lead && (own.phones.length || own.emails.length)) {
      const input = { contactName: '미기재', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: alertPending ? '앞 접수 때 담당자 알림 전달이 실패해 서버가 다시 보냄 — 세부 내용은 상담 기록에서 확인' : '챗봇이 접수를 빠뜨려 서버가 대신 접수함 — 세부 내용은 상담 기록에서 확인', isUpdate: alertPending && !retryAsNew, inquiryType: T, inquirySlots: slots };
      const out = await handleLead(input, { botTexts: history, calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
      leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap; meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
      meta.lead = true; leadKind = input.isUpdate ? 'update' : 'new'; if (alertPending) meta.alertRetry = true;
    }
    // 접수 뒤 손님이 내용을 바꿔 달라고 했는데 모델이 다시 전달하지 않았으면 손님 말 그대로 전달(#79와 같은 안전장치)
    if (leadBefore && !meta.lead && !resent && (looksLikeChange(lastText) || gasChanged(allUserTexts))) {
      const input = { contactName: '(앞 접수와 같은 손님)', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: '손님이 접수 뒤 내용을 바꿔 달라고 함(챗봇이 손님 말 그대로 자동 전달)', changes: cleanLeadValue(`손님 말 그대로: ${lastText}`, 200), isUpdate: true, inquiryType: T, inquirySlots: slots };
      const out = await handleLead(input, { botTexts: history, calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
      leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap; meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
      meta.lead = true; leadKind = 'change';
    }
    const st = inquiry.stripCatering(reply, T); reply = st.reply; if (st.hit) meta.cateringLeakGuard = true;
    { const lt = inquiry.withRentalLeadTime(reply, T, lang); if (lt !== reply) { reply = lt; meta.rentalLeadTimeGuard = true; } }   // 기업 렌탈 비용 안내에 문의 기한 빠짐 방지(이슈 #135)
    // v11 D: 렌탈 상담은 이 경로로 답함 — 최근 답에 이미 물은 장소·제품·설비 질문 묶음을 매 답마다 다시 붙이던 일(실제 모델 재회귀). 질문만 남으면 원문 유지
    if (inqType === 'rental_event' && lang === 'ko') { const d = require('./reply-finish.js').dropRepeatedAsk(reply, messages); if (d !== reply) { reply = d; meta.repeatAskGuard = true; } }
    { const SYS = /제가\s?임의로|임의로\s?(말씀|안내|정해|드리)|정해진\s?기준이\s?없어/; if (SYS.test(reply)) { reply = reply.split('\n').map((l) => (!SYS.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SYS.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply; meta.sysWordingGuard = true; } }
    // 연락처 칸은 필요한 정보가 다 모였을 때만(서버가 정함). 그 전에는 모델이 쓴 연락처 요청 문장도 뺌
    const complete = noted && inquiry.missingSlots(T, slots).length === 0;
    const ASK_CONTACT = /(연락처|전화번호|휴대폰|번호|이메일)[^.?!\n]{0,30}(남겨|알려|주시|주세요|부탁)|성함[^.?!\n]{0,12}연락처|(phone|contact|email)[^.?!\n]{0,30}(leave|share|provide)/i;
    if (!hasContact && !meta.lead) {
      reply = reply.split('\n').map((l) => (ASK_CONTACT.test(l) ? l.split(/(?<=[.?!])\s+/).filter((sn) => !ASK_CONTACT.test(sn) || COMPANY_PHONE_RE.test(sn)).join(' ').trim() || null : l)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (complete) { card = 'ask'; reply = (reply ? reply + '\n\n' : '') + INQ_CARD[lang]; }
    }
    if (T === 'rental_event') {
      // 연락 시간 약속은 서버가 실제 접수 결과대로만 — 모델이 쓴 "○분 이내 연락" 문장은 뺌(알림이 안 갔는데 약속하지 않게)
      const MIN_PROMISE = /\d+\s?분\s?(?:이내|안에|내로|내에)|within\s+\d+\s+minutes/i;
      const out = reply.split('\n').map((l) => (MIN_PROMISE.test(l) && !l.includes(INQ_CARD[lang]) ? l.split(/(?<=[.?!])\s+/).filter((sn) => !MIN_PROMISE.test(sn) || sn.includes(INQ_CARD[lang])).join(' ').trim() || null : l)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (out !== reply) { reply = out; meta.popupMinutesGuard = true; }
      // 진행 과정을 물으면 서버가 정해진 세 단계를 붙임(테스터 #186: 모델이 쓴 "① 연락처를 남겨 상담 접수" 줄을 위 연락처 요청 정리가 지워 빈 "1."·목록 빠짐)
      if (PROCESS_ASK.test(lastText) && !prevBot.some((t) => t.includes(PROCESS_MARK))) {
        const STEP = /^\s*(?:\d+\s?[.)]|[①②③④]|[-·•*]\s?(?:상담\s?)?접수)/;
        const ls = reply.split('\n');
        const kept = ls.filter((l) => !(STEP.test(l) && (/접수|매니저|담당|비용|견적|일정|랩핑/.test(l) || !l.replace(STEP, '').trim())) && !/^\s*\**\s*(?:진행\s?(?:과정|절차|순서|방식)|프로세스)\s*\**\s*:?\s*$/.test(l) && !/^\s*진행은\s?(?:이렇게|아래|다음)/.test(l));
        let body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), tail = '';
        if (body.endsWith(INQ_CARD[lang])) { tail = INQ_CARD[lang]; body = body.slice(0, -tail.length).trim(); }   // 연락처 칸 안내는 맨 끝 그대로
        reply = [body, PROCESS_BLOCK[lang], tail].filter(Boolean).join('\n\n');
        meta.popupProcess = true;
      }
      // 랩핑 차량 사례 사진(이슈 #135): 손님이 사례·사진을 보고 싶어 하거나 랩핑을 처음 말하면. 모델이 쓴 사진 줄은 뺌. 한국어 손님만
      { const st = stripCasePhotos(reply); if (st !== reply) { reply = st; meta.casePhotoStrip = true; } }
      const wc = lang === 'ko' ? wrapCaseFor({ lastText, prevBot }) : '';
      if (wc) {
        let body = reply, tail = '';
        if (body.endsWith(INQ_CARD[lang])) { tail = INQ_CARD[lang]; body = body.slice(0, -tail.length).trim(); }
        const pics = /\/images\/cases\//.test(wc);
        if (wc.includes(BRANDING_CASE_MARK)) body = body.replace(/\n*!\[[^\]]*\]\((?:\/images\/banners)?\/banner-guide-chat\.jpg\)/g, '').trim();   // 위치 안내 그림이 블록에 들어가니 모델이 쓴 같은 그림은 뺌(한 답에 두 번 안 붙게)
        if (pics) body = dropNoMaterial(dropPhotoPointers(body, true), wc);   // '위에 있는 사진'·'자료가 없어요' 같은 문장은 붙인 사진과 어긋나서 뺌   // 사진은 아래에 붙으니 '위에 있는 사진' 같은 문장은 뺌
        reply = [body, wc, tail].filter(Boolean).join('\n\n'); if (wc.includes(WRAP_CASE_MARK)) meta.wrapCase = true; if (wc.includes(BRANDING_CASE_MARK)) meta.brandingCase = true; if (wc.includes(STANBY_CASE_MARK)) meta.standbyCase = true;
      } else if (lang === 'ko') { const d = dropPhotoPointers(reply, true); if (d !== reply) { reply = d; meta.casePhotoStrip = true; } }   // 사진을 붙이지 않는 답에는 사진을 약속하는 문장을 남기지 않음
      // 담당 매니저 연락처·소개서 링크(운영 설정에 있을 때만) — 한 대화에 한 번
      const pb = popupBlock(lang);
      if (pb && !popupShown(prevBot)) { reply = (reply ? reply + '\n\n' : '') + pb; meta.popupContacts = true; }
    }
    if (noted) meta.inquirySlots = slots;
    if (urgentDays !== null) reply = withUrgentEventGuidance(reply, english);
  }
  reply = reply.replace(LEAD_MARK_ANY, '').replace(/^([ \t]*)✅\s*/gm, '$1').replace(/\n{3,}/g, '\n\n').trim();
  if (!reply) { reply = english ? 'Got it. Could you tell me a little more about your request?' : '확인했어요. 문의하신 내용을 조금 더 알려 주시겠어요?'; meta.emptyReplyGuard = true; }
  const lstate = leadKind ? leadState(leadDeliveries) : null;
  if (leadKind && lstate !== 'delivered' && !english) { const fx = fixDeliveredClaim(reply); if (fx !== reply) { reply = fx; meta.deliveredClaimGuard = true; } }   // 알림이 안 갔는데 모델이 '담당자에게 전달했어요'라고 쓴 문장(5차 검수)
  // 접수가 한 번도 없는 대화: 전달·접수·기록 약속 문장을 빼고, 급한 연락 요청이면 대표번호·연락처 안내를 꼭 붙임(연락처 칸 문구는 맨 끝 그대로, 12-03 테스터)
  if (!leadKind && !leadBefore && !english) {
    const fx = fixNoLeadReply(reply, { urgent: URGENT_CONTACT.test(String((lastUser && lastUser.content) || '')), hasContact, tail: INQ_CARD[lang] });
    if (fx.changed) { reply = fx.reply; meta.deliveredClaimGuard = 'no_lead_promise'; }
  }
  // 기업 팝업·렌탈 새 접수가 담당자에게 실제로 전달됐고 전화번호가 있을 때만 15분 이내 연락 안내(알림 발송 결과와 손님 안내 일치)
  if (T === 'rental_event' && leadKind === 'new' && lstate === 'delivered' && own.phones.length) { reply += '\n\n' + popupContactWhen(requestTime, english); meta.popupContactWhen = true; }
  if (T !== 'rental_event') reply = withGasNotice(reply, allUserTexts, english, INQ_CARD[lang]);
  if (leadKind) reply += '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
  if (lstate) meta.leadState = lstate;
  const pr = PRICE[MODEL.replace(/-\d{8}$/, '')];
  if (pr) usage.usd = Math.round(((usage.input * pr.in + usage.output * pr.out + usage.cacheWrite * pr.cw + usage.cacheRead * pr.cr) / 1e6) * 1e5) / 1e5;
  meta.usage = usage;
  const lg = await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply, meta }).catch(() => ({ ok: false }));
  if (boardRequired(lstate) && (!lg || !lg.ok)) {
    await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: leadFailReason(lstate), sessionId });
    res.logRec = lg;   // 못 넣은 기록은 화면에 암호화해 맡김 → 다음 요청·복구 요청에서 다시 저장(#292)
    return res.status(200).json({ reply: leadFailReply(lstate, english, leadDeliveries), usage, leadFailed: true, state: { type: T, ...(lstate === 'delivered' && meta.leadSnap ? { snap: meta.leadSnap } : {}) } });
  }
  return res.status(200).json(Object.assign({ reply, usage, state: { type: T, ...(meta.leadSnap ? { snap: meta.leadSnap } : inState.snap ? { snap: inState.snap } : {}) } }, card ? { card, cardKind: 'inquiry' } : {}));   // cardKind: 화면이 '견적서 받을 곳' 대신 '연락받을 곳' 칸을 띄움
}

module.exports = { runInquiry };
