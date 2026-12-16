// src/notification/lead.js — 상담 접수 처리(submit_lead) — 접수 값 검사·알림 문구 조립·Slack/시트 발송
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)
const { getMenuData } = require('../menu/menu-source.js');
const { createHash } = require('node:crypto');
const { calc, serveRange, RULES: QRULES } = require('../quote/quote-calc.js');
const { sendLeadAlert } = require('./lead-notify.js');
const { buildNotice, staffNoticeMode } = require('./staff-notice.js');
const { logLead } = require('../integrations/sheet-log.js');
const { alertFailure } = require('./slack-alert.js');
const { sessionOk } = require('../integrations/chat-log.js');
const { endsWithLeadMark, isQuestion, receiptQuestion, looksLikeChange, quoteInquiry, proceedIntent, cancellationRequested, staffRequest, sameText, staffFollowup, receiptOk, receiptDone, channelState, alertDone } = require('../chat/lead-marks.js');
const { INDOOR_SAID, trucksAsked, SLOPE_SAID, ENTRY_SAID, TRUCK_SPEC, INDOOR_CHECK, siteSaid } = require('../chat/site-checks.js');
const { STD_SET_COUNT, DRINK_RESET, drinkRequest, extrasSaid, milkWish, milkAskPending, endTimeChange, TIME_MENTION, timeFromRequest } = require('../chat/request-parsers.js');
const { cleanLeadValue, sheetSafe, fixPastDate, fixWeekdays } = require('../chat/text-fixes.js');
const { amounts, amountText, quoteLine, leadSnapshot, quoteSpec, condQuote, quoteDiff, itemUnit, quoteKey, bannerSelection, snapshotQuoteDiff } = require('./quote-spec.js');
const inquiry = require('../inquiry/inquiry.js');

const { gasCondition, GAS_NOTE } = require('../chat/gas-policy.js');

const POWER_LABEL = { yes: '있음', no: '없음(자가발전기 필요)', unknown: '미정(손님 확인 중)' };

// 메뉴판 최신 확인 못 한 접수의 메뉴·수량: 이번 요청의 calculate_quote(menu_unverified) 입력 → 없으면 접수 글("이름 200잔" 꼴)
function blockedMenuItems(calcs, menuText) {
  const c = [...(calcs || [])].reverse().find((x) => x && x.status === 'menu_unverified' && x._input && Array.isArray(x._input.items) && x._input.items.length);
  const ok = (i) => i && String(i.name || '').trim() && Number.isSafeInteger(Number(i.servings)) && Number(i.servings) > 0;
  if (c) return c._input.items.filter(ok).map((i) => ({ name: String(i.name).trim(), servings: Number(i.servings) }));
  return String(menuText || '').split(/\s*,\s*/).map((s) => s.match(/^(.+?)\s*(\d{1,6})\s*(잔|인분)$/)).filter(Boolean).map((m) => ({ name: m[1].trim(), servings: Number(m[2]), unit: m[3] }));
}
async function handleLead(input, ctx = {}) {
  const p = input || {};
  const multi = ctx.multiSite || null;
  // 모델이 쓴 날짜 옆 요일을 달력대로(5차 검수 #87: 접수 메모 "12/24 수요일")
  for (const k of ['note', 'datetime', 'changes', 'drinkChoice']) if (typeof p[k] === 'string') p[k] = fixWeekdays(p[k]);
  const history = ctx.history || [];
  // 케이터링이 아닌 문의(일반판매·렌탈·밥차): 견적·메뉴 칸 대신 유형과 모은 정보를 알림·기록에 남김(이슈 #80~82)
  const inqT = p.inquiryType && p.inquiryType !== 'catering' ? p.inquiryType : null;
  const catering = !inqT && !multi;
  const prevSnap = ctx.prevSnap || null;
  const structured = catering && p.isUpdate && prevSnap?.type === 'catering';
  const actual = catering ? staffFollowup(ctx.lastUserText) : { eventText: ctx.lastUserText || '' };
  const followup = catering ? ctx.followup : null;
  const receipt = followup?.receipt;
  const pc = ctx.prevCond || {}, lastText = actual.eventText;
  const requestOnly = !!(followup && ((!followup.retry && !lastText) || (followup.retry && !ctx.calcs?.length)));
  const calcs = followup?.retry && quoteInquiry(lastText) ? [] : ctx.calcs || [];
  if (receiptDone(receipt)) {
    return { status: 'submitted', fields: null, sameAsSent: true };
  }
  if (requestOnly) {
    p.serveTime = ctx.timeState === 'unknown' ? '' : pc.range || (prevSnap?.time === '미정' ? '' : prevSnap?.time) || '';
    p.eventDate = pc.date || prevSnap?.date || '';
    delete p.serveTimeBasis;
    delete p.datetime;
    delete p.changes;
    delete p.note;
  } else if (actual.call && !/날짜|일정|내일|모레|오늘|\d\s*(?:월|일)|\d{4}-\d{2}-\d{2}/.test(lastText)) {
    p.eventDate = pc.date || prevSnap?.date || calcs.at(-1)?._input?.eventDate || '';
    delete p.datetime;
  }
  if (followup?.call) p.callTime = cleanLeadValue(followup.call, 2000);
  const cancel = structured && cancellationRequested(lastText);
  const ending = structured && ctx.timeState !== 'unknown' && endTimeChange(lastText, pc.start || (pc.range || prevSnap.time || '').split('~')[0]);
  const pcq = catering ? condQuote(pc) : null;
  const gasNow = catering && gasCondition(ctx.userTexts);
  const gasChanged = gasNow && gasNow !== prevSnap?.gas;
  const falseCancellation = isQuestion(lastText) && /취소/.test(p.changes || '') && !looksLikeChange(lastText);
  if (structured && !followup && (quoteInquiry(lastText) || falseCancellation || (receiptQuestion(lastText) && !p.changes && !p.email && !p.address && !p.contactPerson)) && !cancel && !gasChanged
      && !(ctx.powerState && ctx.powerState !== pc.power && /전기|콘센트|220\s*V/i.test(lastText))) {
    if (!ctx.alertPending) return { status: 'not_sent', fields: null, skippedQuestion: true };
    // 이전 접수만 재전송: 이번 턴의 비교 계산은 대기 중인 접수 조건에 쓰지 않는다.
    return handleLead({ contactName: p.contactName, phone: p.phone, email: p.email, isUpdate: p.isUpdate },
      { ...ctx, calcs: [], lastUserText: '' });
  }
  if (ending && !calcs.length && pcq && !/^below_min/.test(ctx.previousQuoteStatus || '') && ending.range !== pc.range && ending.range !== prevSnap.time && !(await getMenuData()).commitBlocked) {
    // 시간에 따라 바뀌는 비용만 재계산하고 직전 견적의 메뉴·출장비·옵션 단가를 유지한다.
    const fixed = pcq.subtotal - (pcq.costs.추가시간 || 0) - (pcq.costs.좌우현수막 || 0);
    const sides = Object.fromEntries((pc.sides || []).map((side) => [side, true]));
    const pricing = calc({ hours: ending.hours, region: '기존 견적', travel: { '기존 견적': fixed / pcq.trucks }, trucks: pcq.trucks, sides }, (await getMenuData()).fees);
    calcs.push({ ...pcq, status: 'ok', mode: 'fixed', subtotal: pricing.subtotal,
      costs: { ...pcq.costs, 추가시간: pricing.overFee, 좌우현수막: pricing.bannerCost },
      bannerFree: pricing.sideFree, discountable: pricing.discountable, large: pricing.large,
      foodValue: pcq.items.reduce((sum, item) => sum + item.amount, 0),
      serveTime: ending.range, serveHours: ending.hours, serveHoursDefault: false,
      ownGenerator: ctx.ownGenSaid,
      _input: { ...pcq._input, startTime: ending.start, endTime: ending.end },
    });
  }
  const lastCalc = calcs.at(-1);
  // 비교·오류 뒤의 옛 정상 계산을 현재 견적으로 내보내지 않는다.
  const lc0 = lastCalc?.status === 'ok' ? lastCalc : null;
  const progress = catering && (lc0 || (!calcs.length && pcq && !/^below_min/.test(ctx.previousQuoteStatus || ''))) && proceedIntent(lastText);
  const explicitTime = TIME_MENTION.test(lastText);
  const won = (n) => Math.round(n).toLocaleString('ko-KR');
  // 손님에게 마지막으로 보여 준 합계(이번 요청 전) — 추가 접수의 견적 줄·변경 줄에 씀
  // 합계가 나온 가장 최근 답의 합계 줄 전부(손님이 두 안을 비교한 답이면 둘 다) — 마지막 줄 하나만 보면 고르지 않은 안을 이전 견적으로 잡던 일
  let lastSums = [];
  // 변경 전 금액은 접수된 답(접수 표시 줄이 붙은 답)의 합계 기준 — 접수 없이 비교로만 보여 준 금액("발전기 넣으면 얼마?" 850,000원)을 이전 견적으로 잡던 일(테스터 G12-CHG, 예전 C-1)
  for (let i = history.length - 1; i >= 0 && !lastSums.length; i--) {
    if (!endsWithLeadMark(String(history[i] || ''))) continue;
    lastSums = String(history[i] || '').split('\n').filter((x) => /^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(x))
      .map((l) => amounts(l.replace(/\(.*$/, '')).slice(0, 2)).filter((n) => n.length);
  }
  for (let i = history.length - 1; i >= 0 && !lastSums.length; i--) {   // 접수된 답에 합계가 없으면 예전처럼 가장 최근 합계
    lastSums = String(history[i] || '').split('\n').filter((x) => /^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(x))
      .map((l) => amounts(l.replace(/\(.*$/, '')).slice(0, 2)).filter((n) => n.length);
  }
  const sentTotal = structured && /^\d+$/.test(prevSnap.total || '') ? [Number(prevSnap.total)] : null;
  const lastSum = sentTotal || (lastSums.length ? lastSums[lastSums.length - 1] : null);
  // 다시 계산하지 않은 추가 접수(이메일만 보탬·삭제 요청 등): 챗봇이 적은 금액과 맞는 합계가 있으면 그대로, 없을 때만 마지막 합계 — "견적 확인 필요"가 잘못 붙던 일
  const baseQuote = quoteLine(p.quote, ctx.botTexts || [], calcs);
  let quote = inqT ? '' : p.isUpdate && !calcs.length && lastSum && /견적 확인 필요/.test(baseQuote) ? amountText(lastSum) : baseQuote;
  if (multi) quote = multi.quote;
  // 배식 시간은 이번 견적의 범위와 맞춤(이슈 #86): 모델이 시작 시각만 넣었거나 견적과 다른 범위를 넣었으면 계산 결과의 범위로
  if (lc0?.serveTime) p.serveTime = lc0.serveTime;
  if (structured) {
    const requested = explicitTime && !lc0?.serveTime ? timeFromRequest(lastText) : {};
    if (ctx.timeState === 'unknown') p.serveTime = '';
    else if (ending) {
      p.serveTime = ending.range;
      delete p.serveTimeBasis;
    }
    else if (requested.value) {
      p.serveTime = requested.value;
      if (requested.defaulted) p.serveTimeBasis = 'default3h';
    } else if (!lc0?.serveTime && !explicitTime) p.serveTime = pc.range || (prevSnap.time === '미정' ? '' : prevSnap.time) || p.serveTime;
  }
  // 접수 뒤 손님이 배식 시작 시각만 바꿨으면(끝 시각·길이를 말하지 않음) 기본 3시간으로 범위를 다시 잡음: 14시 → 17시면 17:00~20:00(이슈 #86 실무 검수)
  if (!structured && p.isUpdate && p.changes && !lc0?.serveTime) {
    const src = String(p.changes).replace(/손님 말 그대로:/, '');
    const explicitEnd = /~|까지|\d\s*시간/.test(src);
    const times = [...src.matchAll(/(\d{1,2})\s*(?::\s*(\d{2})|시(?:\s*(\d{1,2})\s*분)?)/g)].map((m) => String(Number(m[1])).padStart(2, '0') + ':' + String(Number(m[2] || m[3] || 0)).padStart(2, '0')).filter((t) => Number(t.slice(0, 2)) <= 24);
    // "14시 → 미정"처럼 시간을 미정으로 바꾼 경우는 새 시작 시각이 아님(PR #126 코드 검수 — 예전 시각으로 범위를 다시 만들던 일)
    const toUnknown = /(→|->)\s*[^/;,\n]{0,6}(미정|모름|몰라|확인\s?중|미확인)/.test(src) || ctx.timeState === 'unknown';
    if (toUnknown && p.serveTime) delete p.serveTime;
    if (!toUnknown && !explicitEnd && times.length && /시간|시각|시작|배식|\d\s*시/.test(src)) {
      const start = times[times.length - 1], range = serveRange(start, QRULES.BASE_HOURS);
      const cur = String(p.serveTime || ''), [cs, ce] = cur.split('~');
      if (range && (!cur.includes('~') || cs !== start || cs === ce)) { p.serveTime = range; p.serveTimeBasis = 'default3h'; }
      else if (range && cur === range) p.serveTimeBasis = 'default3h';
    }
  }
  // 변경 요청 글 다듬기(이슈 #113) — 모델이 쓴 '바뀐 내용'·'문의'는 서버가 아는 사실과 맞춤
  const TOPIC = { banner: /현수막|배너/, drink: /라떼|에이드|아메리카노|초코|유자|음료|\d+\s?종/, time: /\d\s?시(?!간)|시작\s?시|배식\s?시|\d:\d{2}/, power: /전기|발전기|220\s?V/, qty: /\d+\s?(잔|인분|개)|수량/, date: /\d+\s?월|\d+\s?일\b|날짜/, place: /주소|장소|지역/ };
  const topics = (s) => Object.keys(TOPIC).filter((k) => TOPIC[k].test(s));
  // 변경 접수의 '바뀐 내용'에서 모델이 쓴 "합계 A원 → B원"은 뺌 — 직전 금액을 틀리게 쓰는 일이 있고(3차 검수 TC-07: 1,440,000 대신 1,420,000), 금액 변화는 서버 '변경:' 줄이 계산 결과로 적음
  if (p.isUpdate && p.changes) {
    const noAmt = String(p.changes).replace(/\s*\(?\s*(?:합계|견적|금액|총액)?\s*:?\s*[\d,]{5,}\s*원\s*(?:→|->|에서)\s*[\d,]{5,}\s*원(?:으로)?\s*\)?/g, '').replace(/\s*[,/]\s*(?=[,/]|$)/g, '').replace(/\(\s*\)/g, '').trim();
    if (noAmt) p.changes = noAmt;
  }
  if (!structured && p.isUpdate && ctx.lastUserText && !/^손님 말 그대로:/.test(p.changes || '')) {
    // 문의(note)도 이번 손님 말과 관계없는 앞선 변경 이야기는 뺌(3차 검수 TC-07: 전기 변경 알림에 예전 12→15시 변경이 다시 나옴)
    const saidN = topics(ctx.lastUserText);
    if (p.note) {
      const sns = String(p.note).split(/(?<=[.!?])\s+|\s+·\s+/).filter(Boolean);
      const keepN = sns.filter((s) => { const t = topics(s); return !t.length || (saidN.length ? t.some((k) => saidN.includes(k)) : !(t.length === 1 && t[0] === 'time')); });
      if (keepN.length < sns.length) p.note = keepN.join(' ');   // 모두 이번 말과 무관하면 비움(앞선 변경 이야기만 남은 메모)
    }
    // 전기 변경은 서버가 아는 직전 값 → 지금 값으로 바로잡음(3차 검수 재현: 모델이 "미확인 → 미확인"으로 씀)
    const PL = { yes: '있음', no: '없음(자가발전기 필요)', unknown: '미정(손님 확인 중)' };
    if (p.changes && ctx.powerState && pc.power && ctx.powerState !== pc.power && /전기/.test(ctx.lastUserText)) {
      const fixed = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean).map((sn) => (topics(sn).includes('power') ? `전기: ${PL[pc.power]} → ${PL[ctx.powerState]}` : sn));
      if (!fixed.some((sn) => /^전기:/.test(sn))) fixed.push(`전기: ${PL[pc.power]} → ${PL[ctx.powerState]}`);   // 다른 변경과 함께 말해 모델이 전기 변경을 빠뜨린 경우(4차 검수 재현: "전기 모름 + 300잔으로")
      p.changes = [...new Set(fixed)].join(' / ');
    }
    // 현수막 변경도 서버가 아는 직전 → 지금 값으로(4차 검수 TC-04: 우측만 추가했는데 "좌우 모두 기본 → 맞춤"으로 설명)
    const lcB = [...calcs].reverse().find((c) => c && c.status === 'ok' && c._input);
    const nowSides = lcB && Array.isArray(lcB._input.sideBanners) ? lcB._input.sideBanners : (Array.isArray(ctx.sidesSaid) ? ctx.sidesSaid : null);
    const SL = (a) => (!a.length ? '좌·우 기본 디자인' : a.length === 1 ? `${a[0]}측 따로 제작 · ${a[0] === '좌' ? '우' : '좌'}측 기본 디자인` : '좌·우 따로 제작');
    if (p.changes && nowSides && Array.isArray(pc.sides) && [...pc.sides].sort().join() !== [...nowSides].sort().join()) {
      const segs2 = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean);
      if (segs2.some((sn) => topics(sn).includes('banner'))) p.changes = [...new Set(segs2.map((sn) => (topics(sn).includes('banner') ? `현수막: ${SL(pc.sides)} → ${SL(nowSides)}` : sn)))].join(' / ');
    }
  }
  // 행사 장소(학교·건물·행사장 이름)를 회사명 칸에 넣은 경우 뺌 — 손님 소속으로 잘못 기록되던 일(4차 검수 TC-05: 서울대학교가 회사명으로)
  if (p.company && /(대학교|학교|캠퍼스|공원|광장|센터|홀|타워|빌딩|시청|구청|군청|체육관|운동장|역)$/.test(String(p.company).trim())
    && [p.address, p.region, p.datetime, p.note, ...(ctx.userTexts || [])].some((t) => String(t || '').includes(String(p.company).trim()))
    && !(ctx.userTexts || []).some((t) => new RegExp('(회사|소속|저희|우리)[^.?!\\n]{0,10}' + String(p.company).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(String(t)))) {
    p.company = ''; if (p.contactPerson === undefined && p.contactName && /(대학교|학교)$/.test(p.contactName)) p.contactName = '미기재';
  }
  // 자동 변경 접수처럼 음료 구성이 빠진 접수는 직전에 전달한 음료 구성을 이어 씀(4차 검수 TC-04: 자동 수량 변경에 음료 구성 줄 없음)
  if (!p.drinkChoice && pc.drink && !inqT) p.drinkChoice = pc.drink;
  // 비표준 구성을 원했다가 세트 기본 구성으로 돌아왔으면 예전 희망 구성·변경 문의를 지우고 기본 구성으로(5차 검수 #87: 표준 7종 선택에도 '음료 구성 확인 필요'·빈 칸이 남음)
  if (!inqT && !drinkRequest(ctx.userTexts) && /손님 희망|변경 문의/.test(p.drinkChoice || '')) {
    let set = null;
    for (const t of ctx.userTexts || []) { const rs = String(t).match(DRINK_RESET); if (rs && !/빼|제외|대신|말고|바꿔|바꾸|변경|교체|추가|기준/.test(t)) set = rs[1] || Object.keys(STD_SET_COUNT).find((k) => STD_SET_COUNT[k] === Number(rs[2])) || set; }
    if (set) p.drinkChoice = `기본 구성(확정) — ${set}세트 ${STD_SET_COUNT[set]}종`;
  }
  if (!structured && p.isUpdate && p.changes && !/^손님 말 그대로:/.test(p.changes) && ctx.lastUserText) {
    // ① 이번 손님 말과 관계없는 항목(앞서 이미 처리한 현수막 제거 등)은 뺌. 다 빠지면 원문 그대로
    const said = topics(ctx.lastUserText);
    const segs = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean);   // 주제가 없는 조각(음료 이름 나열 등)은 아래에서 그대로 남음
    // 손님 말에 주제어가 있으면 그 주제만, 없으면("원래대로 할게요") 시간 조각만 뺌 — 시간은 손님이 말하지 않으면 서버가 직전 값을 유지하므로(테스터 G12-CHG)
    const keep = said.length ? segs.filter((s) => { const t = topics(s); return !t.length || t.some((k) => said.includes(k)); })
      : segs.filter((s) => !(topics(s).length === 1 && topics(s)[0] === 'time'));
    if (keep.length && keep.length < segs.length) p.changes = keep.join(' / ');
  }
  if (!structured && p.isUpdate && pc.start) {
    // ② "14시 → 15시"처럼 바뀌기 전 시각을 틀리게 쓴 경우 서버가 아는 직전 시작 시각으로(6차 변경에 12시 대신 14시가 기록된 일)
    const prevH = Number(pc.start.slice(0, 2)), prevM = pc.start.slice(3);
    const fixFrom = (s) => String(s || '').replace(/(?<![~\d]\s*)(\d{1,2})(?::(\d{2})|\s?시)(\s*(?:→|->|에서)\s*(?:오후\s*|오전\s*)?)(\d{1,2})(?=\s?시|:)/g, (all, h, m, mid, to) => {
      const from = Number(h), toH = Number(to) + (/오후/.test(mid) && Number(to) < 12 ? 12 : 0);
      if (from === prevH || toH === prevH) return all;
      return (all.includes(':') && m ? `${prevH}:${prevM}` : `${prevH}시`) + mid + to;
    });
    if (p.changes) p.changes = fixFrom(p.changes);
    if (p.note) p.note = fixFrom(p.note);
  }
  // 행사 날짜를 빠뜨린 접수(자동 전달 등)는 이번 계산 입력 → 직전 견적 조건의 날짜로 채움(3차 검수 TC-02: 날짜·시간 줄에 14:00~17:00만)
  if (!p.eventDate && !inqT) {
    const lcIn = ([...calcs].reverse().find((c) => c && c.status === 'ok' && c._input) || {})._input || {};
    const d = lcIn.eventDate || pc.date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) p.eventDate = fixPastDate(d).date;
  }
  const when = [p.eventDate, p.serveTime].filter(Boolean).join(' ') + (p.serveTimeBasis === 'default3h' && p.serveTime ? '(끝 시각은 기본 3시간 기준)' : '');
  const org = [p.company, p.contactPerson].filter(Boolean).join(' ');
  const who = [org, p.contactName && !org.includes(p.contactName) ? p.contactName : ''].filter(Boolean).join(' / ');   // 회사명이 있어도 손님 이름이 빠지지 않게
  const auto = p.contactName === '(앞 접수와 같은 손님)';

  // 담당자가 문자 첫머리만 보고 무슨 건인지·무엇을 조심할지 알게(페르소나 시험: 삭제 요청·남의 번호가 문의 줄에 묻힘)
  const nth = history.filter((h) => endsWithLeadMark(h)).length;   // 이 대화에서 앞서 접수된 횟수
  // 직전 유효 견적(상태) — 이번 턴에 계산이 없으면 명세·전기·현수막에, 계산이 있으면 실제 바뀐 항목 비교에 씀(5차 검수 #113)
  // 계산에 반영한 확실한 행사 지역이 접수 도구에서 빠져도 담당자에게 전달한다.
  if (!inqT && lc0 && lc0.regionGroup && lc0.region && (!p.region || /^(미정|확인\s*중|모름|unknown)$/i.test(String(p.region).trim()))) p.region = lc0.region;
  if (structured && !p.region && pc.region) p.region = pc.region;
  const selectedSides = lc0?._input?.sideBanners ?? ctx.sidesSaid ?? pc.sides;
  const sentSides = bannerSelection(selectedSides);
  const currentTime = ctx.timeState === 'unknown' ? '미정' : p.serveTime;
  const currentQuote = lc0 || (!calcs.length ? pcq : null);
  const currentKey = quoteKey(currentQuote);
  let requestKey;
  if (structured && !requestOnly) {
    const changes = [];
    if (prevSnap.time && currentTime && prevSnap.time !== currentTime) changes.push('배식 시간: ' + prevSnap.time + ' → ' + currentTime);
    if (prevSnap.date && p.eventDate && prevSnap.date !== p.eventDate) changes.push('행사 날짜: ' + prevSnap.date + ' → ' + p.eventDate);
    const place = String(p.address || p.region || '').replace(/\s+/g, '');
    // 지역만 남은 후속 도구 입력으로 상세 주소가 바뀐 것으로 보지 않는다.
    if (prevSnap.place && place && place !== prevSnap.place && (p.address || /장소|주소|지역|옮겨/.test(lastText))) {
      changes.push('행사 장소: ' + prevSnap.place + ' → ' + (p.address || p.region));
    }
    if (ctx.powerState && /전기|발전기|220\s*V|콘센트/.test(lastText)) {
      const beforePower = prevSnap.power === '있음' ? 'yes' : /^없음/.test(prevSnap.power) ? 'no' : /^확인필요.*미정/.test(prevSnap.power) ? 'unknown' : null;
      if (beforePower && beforePower !== ctx.powerState) changes.push('전기: ' + POWER_LABEL[beforePower] + ' → ' + POWER_LABEL[ctx.powerState]);
    }
    const diff = snapshotQuoteDiff(prevSnap, currentQuote, selectedSides);
    if (diff) changes.push(diff);
    const stale = (s) => topics(s).some((k) => ['time', 'date', 'place', 'qty', 'banner', 'power'].includes(k)) && /→|->|에서.+(?:으?로|바꿔)|변경|제외|추가/.test(s);
    if (p.note) p.note = String(p.note).split(/\s*(?:\/|;|\n)\s*|(?<=[.!?])\s+/).filter((s) => !stale(s)).join(' / ');
    const raw = String(p.changes || '');
    // 아직 구조로 표현할 수 없는 실제 요청(음료·장비·가스 등)만 상담 메모로 살린다.
    const extra = !progress && !changes.length && !/취소/.test(raw) && (gasChanged || (!stale(raw) && topics(lastText).some((k) => topics(raw).includes(k)))) ? raw : '';
    const unstructured = raw && lastText.split(/(?<=[.!?])\s*|\n/).filter((part) => !topics(part).length && !/취소/.test(part) && staffRequest(part)).join(' ');
    if (cancel || (!progress && unstructured)) {
      if (!cancel) requestKey = createHash('sha256').update(sameText(unstructured)).digest('hex').slice(0, 32);
      const sent = cancel ? prevSnap.cancelRequested === 'yes' : requestKey === prevSnap.requestKey;
      if (!sent) changes.push(cleanLeadValue('손님 말 그대로: ' + (cancel ? lastText : unstructured), 200));
    }
    p.changes = changes.join(' / ') || extra;
  }
  // 메뉴·수량·옵션이 실제로 바뀐 추가 접수인데 바뀐 내용이 없거나 손님 말 그대로뿐이면 서버가 비교한 내용(단위 포함)으로 — '추가 정보'로 분류되던 일
  if (!structured && p.isUpdate && lc0 && pcq) { const d = quoteDiff(pcq, lc0); if (d && (!p.changes || /^손님 말 그대로:/.test(p.changes))) p.changes = d + (p.changes ? ` (${p.changes})` : ''); }
  const bannerRequest = followup?.banner && cleanLeadValue('손님 말 그대로: ' + followup.banner, 2000);
  if (bannerRequest) {
    if (followup.bannerChange) p.changes = [p.changes, bannerRequest].filter(Boolean).join(' / ');
    else p.note = [p.note, bannerRequest].filter(Boolean).join(' / ');
  }
  const isChange = !!(p.isUpdate && p.changes);   // 접수 뒤 손님이 이미 접수된 내용을 바꿈 — '추가 정보'와 구분(12-01)
  const tags = [auto && /^손님이 우유 음료/.test(p.note || '') ? '음료 문의(자동 전달)' : auto ? (isChange && !calcs.some((c) => c && c.status === 'ok') ? '변경 요청(자동 전달)' : '견적 변경(자동 전달)') : isChange ? '변경 요청' : p.isUpdate ? '정보 추가' : '신규'];
  if (progress) tags.push('진행 의사');
  if (p.contactName === '미기재' && !org) tags.push('이름 미확인');
  // 간편세트 음료 변경 요청, 5종·6종 같은 문의 — 챗봇은 "담당자가 확인해서 알려 드린다"고만 답했으므로 담당자가 답해야 함(사용자 결정 11-27)
  if (/변경 문의/.test(p.drinkChoice || '')) tags.push('음료 구성 문의 — 담당자 확인');
  // 5종·6종처럼 메뉴판에 없는 가짓수를 원한 손님: 견적은 가까운 세트로 임시 계산한 것 — 손님이 원한 구성(음료 이름 전부·손님 말 그대로)을 음료 구성 칸에 보태고, 알림 맨 위에 확인 표시(이슈 #87)
  const dr = inqT ? null : drinkRequest(ctx.userTexts);
  let drinkWarn = '';
  const warnTop = [];
  if (multi) { tags.push('중요 거래처 · 다회 행사'); warnTop.push('⚠ 다회 행사 — 장소별 일정·메뉴·전기·출장비 확인, 전체 금액은 예상 견적(주문·배차 미확정)'); }
  if (dr) {
    if (!tags.includes('음료 구성 문의 — 담당자 확인')) tags.push('음료 구성 문의 — 담당자 확인');
    const wish = `손님 희망 ${dr.count}종${dr.names.length ? `: ${dr.names.join(', ')}` : ''}${dr.mods ? ` (${dr.base}세트 기본 구성에서 ${dr.mods.join(', ')})` : ''}${dr.mismatch ? ` (적어 주신 음료 ${dr.names.length}개 — 가짓수 확인 필요)` : ''}`;
    const missingNames = dr.names.filter((n) => !String(p.drinkChoice || '').replace(/\s/g, '').includes(n));
    if (!p.drinkChoice || missingNames.length || !new RegExp(dr.count + '\\s?종').test(p.drinkChoice)) {
      p.drinkChoice = [p.drinkChoice, `${wish} (손님 말: ${cleanLeadValue(dr.said, 120)})`].filter(Boolean).join(' / ');
    }
    // 임시 견적이 이번 턴(이 구성)으로 계산됐을 때만 '임시 계산'이라고 씀 — 앞서 다른 구성으로 낸 견적을 이 구성의 견적처럼 쓰지 않음(이슈 #87)
    const quotedNow = calcs.some((c) => c && c.status === 'ok'), quotedBefore = (ctx.botTexts || []).some((t) => /\*\*(합계|Total)/i.test(String(t || '')));
    // 가짓수는 그대로고 음료만 바꾼 경우(딸기 → 바닐라 교체 등): 앞선 임시 견적의 세트 기준이 그대로라 '견적 전'이 아님 — 손님 답("베이직 기준 임시 1,200,000원 그대로")과 알림을 맞춤(3차 검수 #87 TC-02 4차)
    const prevDr = drinkRequest((ctx.userTexts || []).slice(0, -1));
    const sameBasis = !quotedNow && quotedBefore && prevDr && prevDr.count === dr.count;
    // 손님이 세트를 견적 기준으로 직접 골랐으면(예: "베이직세트 가격 기준으로") 음료를 빼거나 바꿔도 그 세트 기준 임시 견적이 그대로(4차 검수 #87 TC-05: 6→5종 삭제에 '아직 견적 전'이 함께 표시)
    const chosenSet = (() => { let s = null; for (const t of ctx.userTexts || []) { const m = String(t).match(/(실속|간편|베이직|클래식)\s?(세트)?[^.?!\n]{0,12}(기준|가격으로|으로\s?(계산|해|할))/); if (m) s = m[1]; } return s; })();
    drinkWarn = quotedNow ? `⚠ 음료 구성 확인 필요 — ${wish} · 견적은 기존 세트 기준 임시 계산(제공 여부·금액 미확정)` : (chosenSet && quotedBefore) ? `⚠ 음료 구성 확인 필요 — ${wish} · 손님이 고른 ${chosenSet}세트 기준 임시 견적 그대로(제공 여부·금액 미확정)` : sameBasis ? `⚠ 음료 구성 확인 필요 — ${wish} · 가짓수는 같고 음료만 바뀜 — 앞서 안내한 세트 기준 임시 견적 그대로(제공 여부·금액 미확정)` : quotedBefore ? `⚠ 음료 구성 확인 필요 — ${wish} · 이 구성으로는 아직 견적 전(앞서 안내한 견적은 이전 구성 기준)` : `⚠ 음료 구성 확인 필요 — ${wish} · 임시 견적 없음(가격 기준 미정 — 담당자가 금액과 함께 안내하기로 함)`;
  } else if (/변경 문의/.test(p.drinkChoice || '')) drinkWarn = '⚠ 음료 구성 확인 필요 — 손님이 음료 변경을 문의함(아래 음료 구성 칸)' + (lc0 && lc0.milkUpgrade ? ' · 견적은 우유 음료 변경으로 위 세트 가격 적용(아래 ⚠ 우유 음료 변경)' : lc0 && lc0.milkCheck ? ' · 견적은 기존 세트 가격, 우유 음료 변경 가격은 운영 매니저 확인' : ' · 견적은 기존 세트 기준');   // 우유 음료 재계산과 어긋나 보이던 문구(테스터 G25)   // 모델이 '기본 구성(확정): … / 변경 문의: …'처럼 뒤에 붙여 쓰기도 함
  // 손님이 기본 메뉴판 밖의 추가 요청 메뉴(보드에만 있는 메뉴·출장뷔페)를 말했으면 담당자가 바로 알게 표시(사용자 결정 12-01)
  const xSaid = inqT ? [] : extrasSaid((await getMenuData()).extras, ctx.userTexts);
  // 계약 경로에서 메뉴판 최신 값을 못 읽은 상태(기본 경로에는 없음): 이번 금액은 확정하지 않고 담당자 확인 표시(이미 접수된 금액은 그대로)
  const menuBlocked = !!(await getMenuData()).commitBlocked;
  if (menuBlocked) { tags.push('메뉴판 최신 확인 필요'); warnTop.push('⚠ 메뉴판 최신 확인 필요 — 메뉴판 읽기 실패(이전 값·사본 기준)라 이번 금액은 확정하지 않음, 담당자 확인'); }
  if (xSaid.length) { tags.push('추가 요청 메뉴 — 담당자 확인'); warnTop.push(`⚠ 추가 요청 메뉴 문의: ${xSaid.join(', ')} — 기본 메뉴판 밖이라 챗봇은 금액을 안내하지 않음, 가능 여부·금액 담당자 확인`); }
  if (/최소 금액 미달(?!\s?(아님|아니))/.test(quote)) tags.push('최소 금액 미달');   // 모델이 "최소 금액 미달 아님"이라고 쓴 것은 빼기(테스터 G24-1 #2)
  const allText = Object.values(p).filter((v) => typeof v === 'string').join(' ');
  // 사무실 답(11-20 질문 9): "그냥 전화 주세요" 손님은 정보와 함께 담당자에게 → 상태 줄에 표시
  // 모델이 메모를 "전화 연락을 원함"·"손님이 전화 요청"처럼 여러 모양으로 써서 단어 조합으로 봄(11-23 시험에서 두 번 빠짐)
  const callNote = String(p.note || '');
  if (p.callTime || (/전화|통화/.test(callNote) && /원|요청|연락|부탁|주세요|희망/.test(callNote))) tags.push('전화 요청');
  const warn = [...warnTop];
  // 전기 지원 여부와 별개로 실제 고객의 가스 사용 조건을 보존한다.
  const gas = multi ? (['yes','no','unknown'].includes(multi.context?.gas) ? multi.context.gas : undefined) : gasCondition(ctx.userTexts) || (['yes','no','unknown'].includes(ctx.prevSnap?.gas) ? ctx.prevSnap.gas : undefined);
  if (gas) {
    const gasNote = multi ? ({no:'일부 또는 전체 장소 가스 사용 불가 — 해당 장소의 전기 조리 메뉴·장비·전기 지원 확인 필요',yes:'전체 장소 가스 사용 가능 여부 고객 확인',unknown:'장소별 가스 사용 여부 확인 필요'})[gas] : GAS_NOTE[gas];
    if (gas === 'no') warn.push('⚠ ' + gasNote);
    if (!String(p.note || '').includes(gasNote)) p.note = [p.note, gasNote].filter(Boolean).join(' / ');
  }
  if (drinkWarn) warn.push(drinkWarn);
  if (/개인정보\s*삭제|삭제\s*요청|번호\s*(지워|삭제)/.test(p.note || '')) warn.push('⚠ 개인정보 삭제 요청 — 연락 전 처리 여부 확인');
  if (/본인 번호 아님/.test(p.note || '')) warn.push('⚠ 본인 번호 아님(손님 말) — 이 번호로 연락해도 되는지 확인');
  if (!p.phone && p.email) tags.push('이메일만');
  if (/^\s*0(2|[3-6]\d)/.test(p.phone || '')) tags.push('회사 유선(문자 불가)');
  if (/손님 글·확인 안 됨/.test(allText)) warn.push('⚠ 손님이 쓴 링크·머리글 포함 — 내용 확인');
  if (ctx.dateNote) warn.push('⚠ 행사 날짜 연도 확인');
  if (/계산기 결과 없음/.test(quote)) warn.push('⚠ 계산기로 계산하지 않은 금액 — 견적 다시 계산');
  else if (/견적 확인 필요/.test(quote)) warn.push('⚠ 챗봇이 적은 금액과 계산 결과가 다름 — 견적 확인');
  // 추가 접수에서 견적이 바뀌었으면 이전 → 지금
  const lc = lc0;
  const detailQuote = !inqT && (lc || (!calcs.length ? pcq : null));
  const detailLines = detailQuote ? quoteSpec(detailQuote) : [];
  // 메뉴판 최신 값을 못 읽은 접수(계약 경로에서만): 금액은 미확정이지만 손님이 말한 메뉴·수량은 알림·기록에 남김 — calculate_quote 입력(없으면 접수 글의 "이름 N잔/인분")에서 가져옴
  const blockedItems = menuBlocked && !detailQuote ? blockedMenuItems(calcs, p.menu) : [];
  const menuSummary = detailQuote ? detailQuote.items.map((i) => `${i.name} ${i.servings}${itemUnit(i.name, i.unit)}`).join(', ') : blockedItems.length ? blockedItems.map((i) => `${i.name} ${i.servings}${itemUnit(i.name, i.unit)}`).join(', ') : p.menu;
  // 미확정 출장비는 0원으로 보이지 않게 합계 미포함 사유를 표시한다.
  if (lc && lc.travelPending && quote) {
    quote += lc.regionGroup ? ' · 출장비 별도 확인(합계 미포함)' : ' · 출장비 미포함(행사 지역 확인 전)';
    warn.push(lc.regionGroup ? '⚠ 출장비 별도 확인 — 담당자 확인 후 견적에 반영' : '⚠ 출장비 미포함 — 행사 지역 확인 뒤 출장비 더해야 함');
  }
  if (lc && lc.travelEstimated) warn.push('⚠ 경기권 출장비 임시 적용 — 세부 지역 확인 후 조정');
  // 음식값이 60만 원보다 적어 모자란 금액을 더한 견적 → 담당자가 견적서에 같은 줄로 옮기게(대표 확정 11-25)
  if (lc && lc.costs && lc.costs.최소주문맞춤 > 0) tags.push(`최소 주문 금액 맞춤 +${won(lc.costs.최소주문맞춤)}원(음식값 ${won(lc.foodValue || 0)}원, 손님 동의)`);
  // 최소 주문 금액에 못 미쳤는데 손님이 맞춤/수량 늘리기를 고르기 전에 접수된 건 → 담당자가 첫 연락에서 물어보게(11-27)
  if (!lc) {
    const lastAny = calcs[calcs.length - 1];
    let short = lastAny && lastAny.status === 'below_minimum' && lastAny.short ? `${won(lastAny.short)}원` : '';
    if (!short && !calcs.length) {
      const bt = ctx.botTexts || [];
      for (let i = bt.length - 1; i >= 0; i--) {
        const t = String(bt[i] || '');
        if (/\*\*(합계|Total)/i.test(t)) break;
        const m = /최소 주문/.test(t) && t.match(/(\d[\d,]*\s?만?\s?원)\s*(?:이|가)?\s*모자라/);
        if (m) { short = m[1]; break; }
      }
    }
    if (short) tags.push(`최소 주문 금액 미달(${short} 모자람) · 손님 선택 전(맞춤/수량 늘리기)`);
  }
  const nowNums = lc ? [lc.subtotal] : null;
  const fmt = (ns) => (ns.length > 1 ? '약 ' : '') + ns.map(won).join('~') + '원';
  // 이번 견적이 앞서 보여 준 안 중 하나와 같으면 변경 아님(날짜만 고친 추가 접수 등)
  const sameAsShown = nowNums && (sentTotal ? fmt(sentTotal) === fmt(nowNums) : lastSums.some((n) => fmt(n) === fmt(nowNums)));
  const change = p.isUpdate && lastSum && nowNums && !sameAsShown ? `변경: 견적 ${lastSums.length > 1 ? '(앞서 비교한 안 중) ' : ''}${fmt(lastSum)} → ${fmt(nowNums)}` : '';
  if (change && !auto) tags[0] = isChange ? '변경 요청 · 견적 변경' : '견적 변경';
  // 견적서 칸 중 전기·출력물은 계산에 넣은 조건으로 고정 칸(손님이 말 안 했으면 확인 필요)
  const ci = (lc && lc._input) || {};
  // 이번 턴에 계산이 없으면(시간만 바꾼 변경 등): 전기는 손님의 최근 말, 현수막은 직전 유효 견적의 조건으로 이어 씀 — 빈 칸으로 되돌아가던 일(이슈 #113)
  const pw = inqT ? null : ctx.powerState || pc.power || (pcq ? 'calc' : null);   // 케이터링이 아닌 문의는 전기를 상담 칸(slots)으로만. 직전 견적이 전기 확인 없이 계산됐으면 그 기준(5차 검수: 할인 추가 정보에 전기 줄 없음)
  // 손님이 발전기를 직접 준비하면 '없음(손님 발전기 — 대여료 없음)'(사용자 결정 12-01)
  const OWN_GEN = '없음(손님이 발전기 직접 준비 — 대여료 없음)';
  const power = multi ? (multi.context.powerDetail || (multi.context.power === 'yes' ? '전체 장소 사용 가능' : multi.context.power === 'no' ? (multi.context.ownGenerator === true ? '전체 장소 사용 불가 · 고객 자체 발전기 준비' : '전체 장소 사용 불가 · 발전기 대여 기준') : '확인 필요(장소별 조건 미정)')) : !lc ? (pw === 'yes' ? '있음' : pw === 'no' ? (ctx.ownGenSaid ? OWN_GEN : '없음(자가발전기 포함)') : pw === 'unknown' ? '확인 필요(손님 미정)' : pw === 'calc' ? '확인 필요(있다고 보고 계산)' : '')
    : lc.ownGenerator ? OWN_GEN : ci.powerAvailable === false || (lc.costs && lc.costs.자가발전기 > 0) ? '없음(자가발전기 포함)' : ci.powerAvailable === true ? '있음' : '확인 필요(있다고 보고 계산)';
  const sideCost = Number(detailQuote?.costs?.좌우현수막) || 0;
  // 현수막 표시(12-02 정책): 상단·중앙 무료, 좌우 기본 무료, 맞춤은 계산 결과에 따라 무료 또는 유료 — '상단·중앙만'은 좌·우가 없는 것처럼 읽혀 바꿈(3차 검수 #113)
  const sideLabel = (arr) => (arr.length === 1 ? `${arr[0]}측 따로 제작 · ${arr[0] === '좌' ? '우' : '좌'}측 기본 디자인` : '좌·우 따로 제작');
  const BASIC_SIDES = '상단·중앙 서비스 · 좌·우 기본 디자인';
  // 계산 없는 턴에 손님이 "좌우는 기본으로" 같이 정했으면 그 값(테스터 G13-B1·G14-BNPH: 알림 빈 칸에 '출력물(현수막)'이 남음)
  const sidesNow = !lc && ctx.sidesSaid !== undefined ? ctx.sidesSaid : pc.sides;
  // 계산 없는 턴이고 좌·우를 정한 적이 없어도 직전 유효 견적이 있으면 그 견적의 표시(확인 필요)를 이어 씀 — 시간 미정 변경·할인 문의 알림에 현수막 줄이 빠지던 일(5차 검수 #113)
  const banner = !lc ? (Array.isArray(sidesNow) ? (sidesNow.length ? `상단·중앙 서비스 · ${sideLabel(sidesNow)}` : BASIC_SIDES) : pcq ? '확인 필요(상단·중앙 서비스 · 좌·우 기본 디자인 예정)' : '') : Array.isArray(ci.sideBanners) ? (ci.sideBanners.length ? `상단·중앙 서비스 · ${sideLabel(ci.sideBanners)}${sideCost ? `(${ci.sideBanners.length * (lc.trucks || 1)}장 ${sideCost.toLocaleString('ko-KR')}원)` : ''}` : BASIC_SIDES) : '확인 필요(상단·중앙 서비스 · 좌·우 기본 디자인 예정)';
  // 행사 장소와 상세 주소 구분(5차 검수 #121): 손님이 말하지 않은 도로명·번지가 든 주소는 지어낸 것으로 보고 뺌, 학교·건물 이름만이면 상세 주소는 아직 확인 전
  const DETAIL = /\S+(?:로|길)\s?\d+(?:-\d+)?|\d+\s?-\s?\d+|\d+\s?번지|\d+\s?(?:동|호)(?=\s|$)/g;
  if (p.address && !inqT) {
    const said = (ctx.userTexts || []).join(' ').replace(/\s/g, '');
    const toks = String(p.address).match(DETAIL) || [];
    if (toks.some((t) => !said.includes(t.replace(/\s/g, '')))) { p.address = ''; warn.push('⚠ 챗봇이 적은 상세 주소가 손님 말에 없어 뺌 — 상세 주소 확인'); }
  }
  const venueOnly = !!p.address && !inqT && !String(p.address).match(DETAIL);
  // 실내 행사·배치 조건(이슈 #134·#136): 담당자가 진행 가능 여부와 현장 조건을 확인하게 표시(챗봇은 확약하지 않음)
  const uAll = (ctx.userTexts || []).join(' ');
  if (!inqT && INDOOR_SAID.test(uAll)) warn.push(`⚠ 실내 행사 — 진행 가능 여부 담당자 확인 · 실내부스 세팅 비용은 행사 1건당 1회 반영(부스 수·일수와 상관없음) · 확인할 것: ${INDOOR_CHECK.join(' / ')}`);
  { const sl = siteSaid(SLOPE_SAID, uAll), en = siteSaid(ENTRY_SAID, uAll);   // "진입 제한 없어요"처럼 없다고 한 말은 경고하지 않음(테스터 #168)
  if (!inqT && (sl || en)) warn.push(`⚠ 배치 조건 언급(${[sl && '경사', en && '진입 높이·지하'].filter(Boolean).join('·')}) — 현장 확인 필요(${TRUCK_SPEC})`); }
  // 손님이 말한 현장 조건 원문(이슈 #233): 종류 표시만으로는 높이 2.3m·외부 주차 미정 같은 실제 값이 빠져 담당자가 다시 물어야 했음 → 알림 ⚠ 줄과 특이사항에 그대로
  // (require를 여기서 — 위 require 줄은 진행 중인 #235와 겹치는 자리)
  // 다회 행사의 전기·발전기 조건은 현재 상태(전기 조건 줄)로 따로 정리됨 → 지난 말 원문("모든 장소 전기 불가")이 경고로 남아 현재 조건과 엇갈리지 않게 뺌(#262)
  // 같은 마디에 진입 높이·실내 같은 핵심 조건이 있으면 남김(#293 검수 — 2.1m 같은 실제 값이 빠지지 않게)
  { const sc = require('../chat/site-checks.js'); const sf = inqT ? [] : sc.siteFacts(ctx.userTexts).filter((f) => !(multi && /전기|전원|콘센트|발전기/.test(f) && !sc.CORE_FACT.test(f)));
    if (sf.length) { const line = `현장 조건(손님 말): ${sf.join(' / ')}`; warn.push(`⚠ ${line} — 담당자 현장 확인`); if (!String(p.note || '').includes(line)) p.note = [p.note, line].filter(Boolean).join(' / '); } }
  // 트럭 여러 대 요청(12-02 실무 확정): 챗봇은 1대 기준 견적만 — 대수는 운영 매니저가 회사 기준에 맞춰 정해 안내
  { const tn = inqT ? null : trucksAsked(uAll); if (tn !== null) warn.push(`⚠ 트럭 ${tn ? tn + '대' : '여러 대'} 요청(손님 말) — 견적은 1대 기준, 대수·금액은 운영 매니저 확인 후 안내`); }
  // 우유 음료 변경(12-02 실무 확정): 실속·간편은 위 세트 가격으로 계산, 베이직·클래식은 가격을 운영 매니저가 정함
  if (lc && !inqT) for (const u of lc.milkUpgrade || []) warn.push(`⚠ 우유 음료 변경(${u.drinks.join(', ')}) — ${u.set}를 ${u.to} 1잔 가격으로 계산 · 바꿀 음료 구성 확인`);
  if (!inqT && !dr && !(lc && (lc.milkUpgrade || lc.milkCheck))) {   // 5종·6종 등 비표준 구성(dr)은 구성 전체를 담당자 확인(위 ⚠ 음료 구성 줄) — 우유 음료 줄을 따로 붙이지 않음
    // 이번 요청에 계산 없이 접수됐는데 손님이 우유 음료로 바꾸겠다고 함(테스터 G26-3) / 우유 음료를 묻기만 하고 정하지 않음(12-02 사용자 결정)
    const mw = lc ? [] : milkWish(ctx.userTexts || []), ma = milkAskPending(ctx.userTexts || []);
    // 앞선 답에서 우유 음료 견적을 이미 보여 줌(다음 턴에 연락처만 받아 접수한 경우) — 가장 최근 견적 답(합계 줄)의 "바꿀 음료" 줄이 지금 원하는 음료를 모두 담을 때만(리뷰 #161: 예전 답·다른 음료로 반영됨 표시)
    const lastQ = [...(ctx.botTexts || [])].reverse().find((t) => /합계/.test(String(t || '')));
    const shownLine = lastQ ? (String(lastQ).match(/바꿀 음료:\s*([^\n(]+)/) || [])[1] : null;
    const shown = !!shownLine && mw.every((d) => shownLine.includes(d));
    if (mw.length) warn.push(shown ? `⚠ 우유 음료 변경(${mw.join(', ')}) — 앞서 보여 준 견적에 반영됨 · 바꿀 음료 구성 확인` : `⚠ 우유 음료 변경 요청(${mw.join(', ')}) — 이번 접수 견적에 반영 안 됨 · 실속→간편, 간편→베이직 가격(베이직·클래식은 운영 매니저 확인)`);
    else if (ma) warn.push(`⚠ 우유 음료 문의(${ma.word}) — 손님이 묻기만 하고 바꿀지는 말하지 않음 · 바꾸면 실속→간편, 간편→베이직 가격(베이직·클래식은 운영 매니저 확인)`);
  }
  if (lc && !inqT) for (const c of lc.milkCheck || []) warn.push(`⚠ 우유 음료 변경 요청(${c.drinks.join(', ')}) — ${c.set} 변경 가격은 운영 매니저 확인(견적은 기본 가격)`);
  const missing = [];
  if (!p.company) missing.push('행사명·회사');
  if (!p.email) missing.push('이메일');
  if (!p.eventDate && !p.datetime) missing.push('날짜');
  if (!p.serveTime) missing.push('시간');
  if (!p.address || venueOnly) missing.push(lc && lc.travelPending && !lc.regionGroup ? '주소(출장비 지역)' : venueOnly ? '상세 주소' : '주소');
  if (!p.payMethod) missing.push('결제방식');
  if (!menuSummary) missing.push('메뉴·인분');
  if (!power || power.startsWith('확인') || (multi && multi.context.power === 'unknown')) missing.push('전기');
  if (!banner || banner.startsWith('확인')) missing.push('출력물(현수막)');
  if (drinkWarn) missing.push('음료 구성');
  if (!inqT) missing.push('배치 공간(경사·진입 높이)');   // 챗봇이 확인하지 않는 현장 조건 — 담당자 확인(이슈 #136)
  if (inqT) { missing.length = 0; missing.push(...inquiry.missingSlots(inqT, p.inquirySlots)); }

  const lines = [
    p.isUpdate ? `[푸드트럭하우스 챗봇 상담 · ${isChange || change ? '변경 요청' : progress ? '진행 의사' : '추가 정보'}${nth ? ` ${nth}차` : ''}${inqT ? ` · ${inquiry.LABEL[inqT]}` : ''}]` : `[푸드트럭하우스 챗봇 상담 신청${inqT ? ` · ${inquiry.LABEL[inqT]}` : ''}]`,
    `상태: ${tags.join(' · ')}`,
    // 기업 렌탈은 챗봇이 기본 렌탈·랩핑 단가를 안내함(12-02 실무 확정, #149) — 알림도 실제 안내와 같게(6차 검수 P2). 일반판매·밥차는 정해진 비용이 없어 가격 안내 안 함
    ...(inqT ? [`문의 유형: ${inquiry.LABEL[inqT]} — 케이터링 견적 아님(${inqT === 'rental_event' ? `챗봇은 물으면 기본 렌탈 1일 ${inquiry.WRAP_RENTAL.day}·랩핑 ${inquiry.WRAP_RENTAL.wrap} 단가만 안내, 최종 견적은 운영 매니저 확인` : '챗봇은 가격을 안내하지 않음'})`] : []),
    ...(isChange ? [`바뀐 내용: ${p.changes}`, '※ 앞서 접수된 상담 건의 변경 요청(새 상담 아님) — 같은 연락처의 최초 접수와 함께 확인'] : []),
    ...warn,
    ...(change ? [change] : []),
    ...(missing.length ? [`${inqT ? '확인 안 된 정보' : '견적서 빈 칸'}: ${missing.join(', ')}`] : []),
    `담당자/회사: ${who || '-'}`,
    `연락처: ${p.phone || '-'}`,
  ];
  if (p.email) lines.push(`이메일: ${p.email}`);
  if (inqT) lines.push(...inquiry.slotLines(inqT, p.inquirySlots));
  if (when) lines.push(`날짜·시간: ${when}${ctx.dateNote || ''}`);
  if (p.address) lines.push(venueOnly ? `장소: ${p.address} (상세 주소 확인 전)` : `주소: ${p.address}`);
  if (p.callTime) lines.push(`손님이 말한 통화 시간: ${p.callTime}`);
  if (p.payMethod) lines.push(`결제: ${p.payMethod}`);
  if (p.region) lines.push(`지역: ${p.region}`);
  if (menuSummary) lines.push(`메뉴/인분: ${menuSummary}`);
  if (p.drinkChoice) lines.push(`음료 구성: ${p.drinkChoice}`);
  // 이번 요청에 계산이 없으면(견적 다음 턴에 접수) 앞서 보여 준 답의 "차량 N대"로
  const prevTrucks = Number(((ctx.botTexts || []).join('\n').match(/차량\s?(\d)대/g) || []).map((s) => s.replace(/\D/g, '')).pop() || 1);
  const trucks = lc ? lc.trucks || 1 : prevTrucks;
  if (trucks > 1) lines.push(`차량: ${trucks}대 기준 계산(출장비 ${trucks}대분)`);
  // 일반 견적은 차량 1대 기준(이슈 #83). 규모가 큰 견적은 증차 여부를, 차량 1대 매출 기준에 든 견적은 할인 여부를 담당자가 확인하게 표시
  if (lc && trucks === 1 && lc.large) lines.push('차량: 1대 기준 계산 — 증차 필요 여부 운영 확인');
  if (lc && lc.discountable) lines.push('할인: 검토 대상(차량 1대 매출 기준) — 손님에게는 "담당자가 확인해 안내"라고만 함, 약속 안 함');
  if (power) lines.push(`전기: ${power}`);
  if (banner) lines.push(`현수막: ${banner}`);
  if (quote || detailQuote) lines.push(`견적: ${!lc && detailQuote ? amountText([detailQuote.subtotal]) + ' (직전 견적 기준)' : quote}`);
  // 견적 명세(계산기 결과 — 이번 계산, 없으면 직전 유효 견적): 모든 접수 경로가 같은 모양(5차 검수 #113: 자동 수량 변경 알림에 X배너 2개 40,000원이 빠짐)
  if (detailQuote) lines.push(`견적 명세${lc ? '' : '(직전 견적 기준)'}:`, ...detailLines);
  // 연락처 카드로 들어온 접수: 손님이 무엇을 봤고 무엇을 안내받았는지(첫 통화에서 "어디까지 보셨어요?"를 묻지 않게 — 페르소나 시험 11-24)
  // 숫자로: 건너뛴 손님이 처음 본 대략 금액 → 이번에 본 항목별 금액(부가세 별도). 카드 없이 번호를 준 접수에도 같은 줄(경로마다 문자 모양이 다르지 않게)
  const cf = ctx.card || {};
  if (inqT && !p.isUpdate) lines.push(inqT === 'rental_event' ? '안내한 것: 담당자가 검토 후 연락(기본 렌탈·랩핑 단가는 물으면 안내, 최종 견적·차량 배정은 약속 안 함)' : '안내한 것: 담당자가 검토 후 연락(가격·차량 배정은 약속 안 함)');
  if (!inqT && !multi && !p.isUpdate && !auto) {
    const roughs = [...(ctx.botTexts || []).join('\n').matchAll(/대략\s*\**\s*(\d[\d,]*)만/g)];
    const rough = roughs.length ? `연락처 전 대략 ${roughs[roughs.length - 1][1]}만 원 → ` : '';
    const seen = nowNums ? `항목별 ${fmt(nowNums)}` : lastSum ? `항목별 ${fmt(lastSum)}` : '아직 금액 안 봄';
    lines.push(`손님이 본 금액: ${rough}${seen} (부가세 별도)`);
    lines.push(`안내한 것: ${!p.phone && p.email ? '견적서는 메일로 보내 드린다고 함(전화번호 없음)' : '담당자가 견적서 보내고 확인 연락'}${cf.shown ? ' · 연락처 카드로 받음' : ''} (할인·차량 확보는 약속 안 함)`);
  }
  const norm = (s) => String(s).replace(/\s/g, '').replace(/\d{4}-/g, '');   // 연도 보정으로 연도만 달라진 건 같은 글로 봄
  if (p.datetime && (!when || norm(p.datetime) !== norm(when))) lines.push(`일정: ${p.datetime}`);   // 날짜·시간 줄과 같은 글일 때만 생략(여러 날 일정 등은 남김)
  if (p.note) lines.push(`문의: ${p.note}`);
  if (ctx.sessionId) lines.push(`상담 번호: ${String(ctx.sessionId).slice(0, 8)}`);   // 최초 접수와 변경 요청·추가 정보를 같은 건으로 묶어 보게(같은 대화면 같은 번호)

  // 정규화된 상담 상태(서버가 정리한 값 — 모델 글 그대로가 아님): 마지막으로 '전달에 성공한' 상태와 칸별로 같으면 추가 정보·변경 알림을 다시 보내지 않음(PR #126 코드 검수)
  // 이번 접수에 없는 칸(계산 없는 턴의 메뉴·금액 등)은 직전 전달 상태의 값으로 봄. 문의·바뀐 내용은 글 대신 주제 낱말로(할인 문의처럼 새 주제가 생기면 보냄)
  const snap = leadSnapshot({ p, lc: currentQuote || lc, inqT, power, banner, xSaid, structured: catering });
  if (multi) { snap.type = 'multi_site'; snap.menu = String(p.menu || '').slice(0,200); snap.total = multi.estimate.status === 'estimate' ? String(multi.estimate.subtotal) : 'pending'; snap.slots = require('crypto').createHash('sha256').update(multi.quote + (multi.notice ? '|' + (multi.notice.date || '?') + '|' + (multi.notice.time || '?') : '')).digest('hex').slice(0,16); }   // 날짜·시간 변경(확인 필요로 바뀐 것 포함)도 같은 내용으로 막지 않게(#293 재검수)
  if (gas) snap.gas = gas;
  if (prevSnap) for (const k of Object.keys(snap)) if (!snap[k] && prevSnap[k]) snap[k] = prevSnap[k];
  if (catering) {
    if (cancel || prevSnap?.cancelRequested) snap.cancelRequested = 'yes';
    if (requestKey || prevSnap?.requestKey) snap.requestKey = requestKey || prevSnap.requestKey;
    if (sentSides || prevSnap?.sides) snap.sides = sentSides || prevSnap.sides;
    if (currentKey || prevSnap?.quoteKey) snap.quoteKey = currentKey || prevSnap.quoteKey;
    if (currentTime) snap.time = currentTime;
    if (progress || (structured && prevSnap.proceed === 'yes' && !isChange && !change && (!currentKey || currentKey === prevSnap.quoteKey))) snap.proceed = 'yes';
  }
  if (p.isUpdate && !followup && prevSnap && Object.keys(snap).every((k) => (snap[k] || '') === (prevSnap[k] || ''))) {
    // 앞서 '실제로 전달된' 상태와 같음(전달 실패한 상태는 남기지 않으므로 실패 뒤 재전송은 막히지 않음)
    return { status: 'submitted', message: '담당자에게 이미 같은 내용이 전달돼 있어요.', delivery: { alert: 'ok', sheet: 'skip', channel: 'already' }, fields: null, snap: prevSnap, sameAsSent: true };
  }

  // 직원 알림톡용 짧은 내용(개인정보 없음, #263). 보낼지 말지는 위의 기존 전달 판단 그대로
  const mn = multi && multi.notice;   // 다회 행사 직원 문자 칸(손님 말에서 서버가 정리한 날짜·시간·지역·메뉴·장소 수·장소당 수량, #262)
  const notice = buildNotice({ kind: progress ? 'proceed' : p.isUpdate ? 'change' : 'new', eventDate: mn ? mn.date || '' : p.eventDate || prevSnap?.date || '', time: mn ? mn.time || '' : ctx.timeState === 'unknown' ? '' : p.serveTime, region: p.region, multi: mn || null,
    items: detailQuote ? detailQuote.items.map((i) => ({ name: i.name, servings: i.servings, unit: itemUnit(i.name, i.unit) })) : blockedItems.map((i) => ({ name: i.name, servings: i.servings, unit: itemUnit(i.name, i.unit) })),
    subtotal: !multi && detailQuote ? detailQuote.subtotal : null, needsCheck: !!(warn.length || missing.length || multi), menuBlocked, sessionId: ctx.sessionId,
    eventKey: lines.join('\n') });   // 중복 방지 키 재료 = 접수 명세 전체(해시만 저장, 본문은 저장 안 함)
  // 앞서 보낸 알림이 '불명'이었으면 다시 보내지 않되 ok로 덮지 않음(GPT 검수 P0-2)
  // 직원 문자는 내용 대신 보드 바로가기만 담음 — 상담 번호가 없으면 보드에 기록도 바로가기도 없고, 응답 봉인도 못 해 턴마다 신규로 다시 보내게 됨(#290 관찰 B).
  // 이때는 보내지 않고 실패로 둠(손님에게는 전달 실패 안내)
  const noSession = staffNoticeMode() && !sessionOk(ctx.sessionId);
  const res = alertDone(receipt?.alert) ? (receipt.alert === 'unknown' ? { ok: false, state: 'unknown', channel: 'already' } : { ok: true, channel: 'already' })
    : noSession ? { ok: false, reason: 'no_session' } : await sendLeadAlert(lines.join('\n'), notice);
  // 직원 문자는 '발송 요청 접수'(2000)까지만 앎 — 담당자가 받았다고 말하지 않음
  const staffSms = !!staffNoticeMode();
  // 직원 알림 접수 여부 불명(시간 초과 등): 실제로 나갔을 수 있어 다시 보내지 않음 — 손님에겐 "접수됨"까지만, 보드에 'unknown'으로 남김(#264 검수)
  const unknownAlert = !res.ok && res.state === 'unknown';

  // 구글시트에도 영구 기록(문자를 놓쳐도 리드를 잃지 않기 위함). 시트 칸은 Apps Script에 고정돼 있어 음료 구성은 note에 붙임
  const sheet = receiptOk(receipt?.sheet) ? { ok: true } : await logLead({
    source: '대화형챗봇',
    contactName: sheetSafe(p.contactName),
    phone: sheetSafe(p.phone || (p.email ? `이메일 ${p.email}` : '')),
    region: sheetSafe(p.region),
    menu: sheetSafe(menuSummary),
    quote: sheetSafe(detailQuote ? [lc ? '견적 명세' : '견적 명세(직전 견적 기준)', ...detailLines].join('\n') : quote),
    datetime: sheetSafe(when ? when + (ctx.dateNote || '') : p.datetime),
    note: sheetSafe([inqT && `[${inquiry.LABEL[inqT]} 문의] ${inquiry.slotLines(inqT, p.inquirySlots).join(' · ')}`, drinkWarn && '[음료 구성 확인 필요]', xSaid.length && `[추가 요청 메뉴] ${xSaid.join(', ')}`, isChange && `[변경 요청${nth ? ` ${nth}차` : ''}] ${p.changes}`, progress && '[진행 의사]', followup?.call && `손님이 말한 통화 시간: ${p.callTime}`, p.note, p.drinkChoice && `음료 구성: ${p.drinkChoice}`].filter(Boolean).join(' / ')),
  });
  const delivery = { alert: res.ok ? 'ok' : unknownAlert ? 'unknown' : 'fail', ...(res.messageIds?.length ? { messageIds: res.messageIds } : {}), channel: res.channel || (res.ok ? 'sms' : undefined), sheet: sheet.ok ? 'ok' : sheet.skipped ? 'skip' : 'fail' };
  if (delivery.sheet === 'fail') console.warn('sheet log failed:', sheet.status || sheet.error || 'error');
  // 문자·슬랙이 안 나가면 담당자가 접수를 모름 → 장애 채널로 바로 알림(손님 이름·번호는 빼고). 시트 기록 결과도 같이 적음
  if (!res.ok) await alertFailure('sms', { where: '챗봇 접수', reason: `${res.reason || '-'} / 구글 시트 기록: ${delivery.sheet === 'ok' ? '됨' : delivery.sheet === 'skip' ? '설정 없음' : '실패'}`, sessionId: ctx.sessionId, summary: [p.menu, p.region, isChange ? '변경 요청' : p.isUpdate ? '추가 정보' : '신규'].filter(Boolean).join(' · ') });

  // 값의 출처 구분(보드 상담 기록 meta에만 덧붙임 — 기존 칸은 그대로): 손님이 말한 값 / 계산기가 낸 값 / 챗봇이 기본으로 둔 값 / 담당자가 확인할 것
  const said = {};
  ['contactName', 'company', 'contactPerson', 'phone', 'email', 'eventDate', 'serveTime', 'address', 'region', 'menu', 'payMethod', 'callTime'].forEach((k) => { if (p[k] && p[k] !== '미기재' && !auto) said[k] = p[k]; });
  if (p.drinkChoice && !/^기본 구성\(임시\)/.test(p.drinkChoice)) said.drinkChoice = p.drinkChoice;
  if (gas) said.gasRestriction = gas;
  const assumed = [];
  if (!multi && power.startsWith('확인')) assumed.push('전기 220V 연결 가능');
  if (banner.startsWith('확인')) assumed.push('현수막 좌·우 기본 디자인');
  if (/^기본 구성\(임시\)/.test(p.drinkChoice || '')) assumed.push('음료 기본 구성');
  if (lc && (lc.serveHoursDefault !== undefined ? lc.serveHoursDefault : !ci.serviceHours)) assumed.push('배식 3시간');
  const lastAnyCalc = calcs[calcs.length - 1];
  const computed = detailQuote ? { subtotal: detailQuote.subtotal, foodValue: detailQuote.items.reduce((sum, i) => sum + i.amount, 0), travel: detailQuote.costs?.출장비 ?? 0,
    topUp: detailQuote.costs?.최소주문맞춤 ?? 0, trucks: detailQuote.trucks || 1, regionGroup: detailQuote.regionGroup,
    travelPending: !!detailQuote.travelPending, travelEstimated: !!detailQuote.travelEstimated || detailQuote.regionGroup === '경기권(임시)',
    bannerFree: !!detailQuote.bannerFree, sides: detailQuote._input?.sideBanners, items: detailQuote.items, costs: detailQuote.costs, fromPreviousQuote: !lc }
    : lastAnyCalc && lastAnyCalc.status === 'below_minimum' ? { status: 'below_minimum', minimum: lastAnyCalc.minimum, short: lastAnyCalc.short } : null;
  const fields = { said, computed, assumed, needsCheck: gas === 'no' || gas === 'unknown' ? [...missing, '가스 사용 조건에 맞는 메뉴·장비 확인'] : missing, ...(multi ? { multiSite: {priority:'important',context:multi.context,estimate:multi.estimate} } : {}) };
  if (catering && (isChange || progress || followup)) fields.consultation = {
    changes: p.changes || bannerRequest || '', time: currentTime || '', sides: selectedSides, proceed: !!progress,
    ...(followup?.call ? { callTime: p.callTime } : {}),
  };
  const kind = p.isUpdate ? (isChange || change ? 'change' : 'update') : 'new';
  // 보드 연동 계약(docs/integrations/board-notice-contract.md): 접수 종류·직원 알림 종류를 전달 결과에 같이 남김(#264)
  delivery.kind = kind; delivery.notice = notice.kind;
  // 문자 상태는 상담 저장과 따로(12-09): 상담 기록(chat_logs)은 문자 결과와 상관없이 남고, 문자 쪽은 아래 두 칸으로만 봄.
  // noticeKey = staff_notices.event_key(같은 신규·변경·진행 이벤트를 두 테이블에서 잇는 키), noticeState = accepted·unknown·failed·held,
  // 재시도로 앞서 보낸 알림을 다시 안 보낸 경우 'already'(상태는 staff_notices에서 noticeKey로 봄 — GPT 재검수 7543250368)
  if (staffNoticeMode()) { delivery.noticeKey = notice.eventKey; delivery.noticeState = res.state || 'already'; }
  // 채널별 성공·실패·설정 없음을 따로 남김(GPT 검수 #235: 설정 없음·건너뜀을 성공으로 보지 않음). 보드는 상담 기록 저장 결과로 api/chat.js가 채움
  const followupReceipt = followup && { key: followup.key,
    alert: unknownAlert ? 'unknown' : channelState(res.ok, /not_configured|env_missing/.test(res.reason || '')),
    sheet: channelState(sheet.ok, !!sheet.skipped),
    board: receiptOk(receipt?.board) ? 'ok' : 'fail' };
  const tracked = followupReceipt ? { followupReceipt } : {};

  // 모델에게: 알림이 갔을 때만 "전달됨". 알림이 실패했으면 "접수됨(담당자 확인 예정)"까지만 말하게
  // 접수 여부 불명은 장부상 '보낸 것'으로 둠(다시 보내지 않음). 손님에겐 접수까지만 말함
  return res.ok || unknownAlert
    ? { status: 'submitted', message: unknownAlert ? '상담 신청이 접수되었습니다. (담당자 확인 예정) [봇에게] "담당자에게 전달됐다"고 하지 말고 "접수됐고 담당자가 확인 후 연락드린다"고만 말하세요.' : staffSms ? '상담 신청이 접수되었습니다. 담당자에게 알림 문자를 보냈어요(수신 확인 전). [봇에게] "담당자에게 전달됐다"고 하지 말고 "접수됐고 담당자가 확인 후 연락드린다"고만 말하세요.' : '담당자에게 상담 신청이 전달되었습니다.', delivery, fields, snap: requestOnly && prevSnap ? prevSnap : snap, kind, ...tracked }
    : { status: 'received', message: '상담 신청이 접수되었습니다. (담당자 확인 예정) [봇에게] "담당자에게 전달됐다"·"몇 분 안에 연락드린다"고 하지 말고, "접수됐고 담당자가 확인 후 연락드린다"고만 말하세요.', delivery, fields, kind, ...tracked };   // 전달 실패: 성공한 견적 상태는 갱신하지 않음
}


module.exports = { handleLead };
