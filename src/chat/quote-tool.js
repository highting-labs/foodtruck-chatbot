// src/chat/quote-tool.js — calculate_quote 도구 실행 — 모델 입력 보정(현수막·허가·음료 기준 세트·시간·옵션·실내부스·전기·발전기) 뒤 계산, 연락처 카드 단계별로 모델에게 넘길 결과 정하기
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { fixPastDate } = require('./text-fixes.js');
const { setPickCandidates, drinkRequest, STD_DRINK_COUNTS, milkWish, endTimeChange, timeFromRequest } = require('./request-parsers.js');
const { sidesDecision, parseSides } = require('./side-banner-consent.js');
const { staffFollowup } = require('./lead-marks.js');
const { calculateQuote, resolveRegion } = require('../quote/quote-engine.js');
const { serveRange, RULES } = require('../quote/quote-calc.js');
const { roughAmount, COND_ASKED } = require('./contact-card.js');

// handler의 도구 실행(runTool) 중 calculate_quote 분기. 손님 말과 직전 상태로 모델이 넣은 값을 바로잡고 계산기를 부른다.
// 계산 결과 전체는 calcs·meta.tools에 남기고(접수 문자·보드용), 모델에게는 연락처 카드 단계(gate)에 맞는 만큼만 돌려준다.
// 돌려주는 값은 runTool과 같은 모양의 tool_result.
async function runCalculate({ allUserTexts, askedBanner, askedNow, boothQty, boothRefused, calcs, cardShown, condUnknown, english, gate, inState, indoorSaid, lastUser, messages, meta, ownGenSaid, powerState, req, timeState, tu, userAll }) {
  const request = staffFollowup(lastUser?.content);
  if ((request.call || request.banner) && !request.eventText && inState.quote === 'ok') {
    return { type: 'tool_result', tool_use_id: tu.id, content: '[봇에게] 통화 또는 출력 문구 요청입니다. 직전 배식 일정과 견적은 유지하고 통화나 문구 요청만 안내하세요.' };
  }
  let out;
  const cin = Object.assign({}, tu.input, tu.input && tu.input.eventDate ? { eventDate: fixPastDate(tu.input.eventDate).date } : {});   // 지난 날짜면 다음 해로(날짜 여유 조회용)
  // 도 단위 지역을 확실히 말했지만 모델이 region을 비운 경우만 보완한다.
  // 여러 지역·비교·부정·출발지와 혼동될 표현은 기존 확인 흐름으로 둔다.
  if (!String(cin.region || '').trim() || /^(미정|확인\s*중|모름|unknown)$/i.test(String(cin.region).trim())) {
    const ut = String((lastUser && lastUser.content) || '').trim();
    const hits = [...new Set(ut.match(/전라남도|전라북도|경상남도|경상북도|충청남도|충청북도|강원도|경기도|경기권|전남|전북|경남|경북|충남|충북/g) || [])];
    const known = hits.length === 1 && hits[0];
    const eventContext = known && (ut === known || new RegExp(known + '(?:에서|에(?:서)?\\s*행사|\\s*(?:지역|권역|행사|주소))').test(ut) || new RegExp('(?:행사\\s*지역|행사\\s*장소|지역|장소)\\s*(?:은|는|이|가|:)?\\s*' + known).test(ut));
    if (eventContext && !/말고|아니|대신|비교|출발|본사|거주|어디|또는|혹은|여러\s*(?:곳|지역)|\d+\s*(?:곳|개\s*장소)/.test(ut) && resolveRegion({}, known) === resolveRegion({}, ut)) {
      cin.region = known;
      meta.provinceRegionGuard = known;
    }
  }
  // 최소 주문 금액 맞춤은 손님 동의가 있어야 함: 앞선 답에서 맞춤을 물어본 적이 없으면 동의로 보지 않음(모델이 혼자 true를 넣는 것 막기)
  // 현수막을 물은 적도, 손님이 말한 적도 없는데 모델이 넣은 좌·우 현수막 값은 뺌 → 담당자 알림에 "확인 필요"로 남고 챗봇이 한 번 묻게(11-27: 묻지 않고 "상단·중앙만"으로 접수됨)
  // 손님이 허가·승인·미정 이야기를 한 적이 없는데(예: 학교 이름만 말함) 모델이 넣은 '허가필요'는 뺌 — 학교라는 이유만으로 허가 안내가 반복되던 일(이슈 #86)
  if (cin.venueStatus === '허가필요' && !/허가|승인|신고|협의\s?(중|전|안)|아직|미정|안\s?정해|못\s?정|공원|도로|길가|공터|노상|permit|permission|approval/i.test(userAll)) { delete cin.venueStatus; meta.venueGuard = true; }
  if (Array.isArray(cin.sideBanners) && !/현수막|배너|banner|출력물|인쇄물|옆면/i.test(userAll) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /좌·우 옆면|X배너에도|banner/i.test(m.content))) delete cin.sideBanners;
  // 좌·우 맞춤(유료)은 손님이 따로 제작에 동의한 면만(#261): 모델 값은 손님 결정과 겹치는 면만 남김(결정이 없으면 비워서 한 번 묻게).
  // 이번 손님 말이 옆면을 정했는데 모델이 빠뜨렸으면 손님 결정을 넣음. 가격 질문·문구 변경·거절·다른 질문에 "네"는 동의 아님(side-banner-consent.js)
  {
    const said = sidesDecision(messages.filter((m) => typeof m.content === 'string').map((m) => ({ role: m.role, text: m.content })));
    const model = Array.isArray(cin.sideBanners) ? cin.sideBanners.filter((s) => s === '좌' || s === '우') : null;
    let next = model;
    if (model && model.length) next = said === undefined ? undefined : model.filter((s) => said.includes(s));
    else if (!model && Array.isArray(said) && parseSides(lastUser && lastUser.content)) next = said;
    if (next === undefined ? model !== null : JSON.stringify(next) !== JSON.stringify(model)) {
      if (next === undefined) delete cin.sideBanners; else cin.sideBanners = next;
      meta.sidesConsentGuard = { model, now: next === undefined ? null : next };
    }
  }
  if (cin.topUpAgreed && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /최소 주문 금액 맞춤|minimum order/i.test(m.content))) cin.topUpAgreed = false;
  // 비표준 음료 구성(이슈 #87 실무 검수): 5종 요청은 간편 4종 기준 임시 견적으로 고정(모델이 임의로 베이직 7종으로 올리지 않게).
  // 6종 등 그 밖의 가짓수는 임시 가격 기준이 정해지지 않음 — 손님이 직접 고른 세트가 없으면 임의 세트로 계산하지 않음
  const dreq = drinkRequest(allUserTexts);
  const isSet = (n) => /(실속|간편|베이직|클래식)\s?세트|커피음료\s?\d+종/.test(String(n || ''));
  let drinkBasis = '', basisBlocked = false;
  if (dreq && (cin.items || []).some((it) => isSet(it.name))) {
    // 손님이 말한 세트 중 가장 나중에 말한 것(앞에서 간편을 말했다가 "베이직으로"라고 바꾼 경우)
    const lastPos = ([k, n]) => Math.max(userAll.lastIndexOf(k), ...[...userAll.matchAll(new RegExp('(^|\\D)' + n + '\\s?종', 'g'))].map((m) => m.index));
    let userSet = [['실속', '2'], ['간편', '4'], ['베이직', '7'], ['클래식', '15']].map((s) => [s, lastPos(s)]).filter(([, p]) => p >= 0).sort((a, b) => b[1] - a[1]).map(([s]) => s)[0];
    // 세트 목록 바로 뒤 숫자만 한 답("4", "2번"): 모델이 고른 세트가 그 숫자의 후보와 같으면 손님이 고른 세트로 인정(12-15 실무 대화 — request-parsers.js setPickCandidates).
    // 그 숫자 답 뒤에 손님이 세트 이름·가짓수를 다시 말하지 않았을 때만(앞서 "베이직"이라 했다가 목록에 "4"로 바꾼 경우 포함)
    {
      const pick = setPickCandidates(messages);
      const modelSet = (cin.items || []).map((it) => String(it.name || '')).find(isSet) || '';
      const hit = pick && pick.sets.find((s) => modelSet.startsWith(s.name));
      const userMsgs = messages.filter((m) => m.role === 'user' && typeof m.content === 'string');
      const pickOrder = pick ? userMsgs.indexOf(messages[pick.index]) : -1;
      // 숫자 답 뒤에 손님이 세트 이름이나 가짓수("7종으로 바꿔 주세요")를 다시 말했으면 최신 말이 우선(#317 검수)
      // 다른 메뉴의 가짓수("간식도 2가지 추가")나 상품을 묻는 말("몇 가지 있어요?", "3가지 가능해요?")은 커피 세트 변경이 아님(#318 Codex P2)
      const OTHER_MENU = /간식|식사|분식|디저트|떡|어묵|붕어빵|핫도그|츄러스|아이스크림|과자|고구마|군밤|덮밥|밥|라면|토스트|와플|꼬치|음식|요리/;
      const ASKING = /[?？]|있(?:어|나|나요|을까|는지)|가능|되나|될까|뭐|무엇|어떤|어떻게/;
      const laterChoice = userMsgs.slice(pickOrder + 1).some((m) => /(실속|간편|베이직|클래식)/.test(m.content)
        || (/(?<!\d)\d{1,2}\s?(종(?!류)|가지)/.test(m.content) && !ASKING.test(m.content)
          && (!OTHER_MENU.test(m.content) || /(커피|음료|세트)\S{0,2}\s?(?<!\d)\d{1,2}\s?(종(?!류)|가지)/.test(m.content))));   // "커피는 7종으로 바꾸고 간식도 추가"는 커피 변경
      if (hit && pickOrder >= 0 && !laterChoice) { userSet = [hit.name, String({ 실속: 2, 간편: 4, 베이직: 7, 클래식: 15 }[hit.name])]; meta.setPickGuard = { said: messages[pick.index].content, set: hit.name }; }
    }
    if (dreq.count === 5 && (!userSet || userSet[0] === '간편')) {
      cin.items = cin.items.map((it) => (isSet(it.name) && !/간편/.test(it.name) ? Object.assign({}, it, { name: '간편세트(커피음료 4종)' }) : it));
      drinkBasis = '간편세트(4종)'; meta.drinkBasisGuard = true;
    } else if (userSet) {
      // 손님이 세트를 직접 골랐으면(예: "베이직으로 5종만") 그 세트가 기준 — 모델이 5종 규칙에 끌려 간편으로 요청해도 손님이 고른 세트로 맞춤(테스터 G03-103C·G06-103C)
      const SET_FULL = { 실속: '실속세트(커피음료 2종)', 간편: '간편세트(커피음료 4종)', 베이직: '베이직세트(커피음료 7종)', 클래식: '클래식세트(커피음료 15종+)' };
      cin.items = cin.items.map((it) => (isSet(it.name) && !it.name.startsWith(userSet[0]) ? Object.assign({}, it, { name: SET_FULL[userSet[0]] }) : it));
      drinkBasis = userSet[0] + '세트(' + userSet[1] + '종)'; meta.drinkBasisGuard = true;
    }
    else if (STD_DRINK_COUNTS.includes(dreq.count) && dreq.count !== 2) {
      // 손님이 목록을 줄이거나 늘려 메뉴판 가짓수(4·7·15종)가 됐으면 같은 가짓수 세트 기준(테스터 G10-112B: 5종에서 하나 빼 4종)
      const SAME = { 4: ['간편', '간편세트(커피음료 4종)'], 7: ['베이직', '베이직세트(커피음료 7종)'], 15: ['클래식', '클래식세트(커피음료 15종+)'] }[dreq.count];
      cin.items = cin.items.map((it) => (isSet(it.name) && !it.name.startsWith(SAME[0]) ? Object.assign({}, it, { name: SAME[1] }) : it));
      drinkBasis = SAME[0] + '세트(' + dreq.count + '종)'; meta.drinkBasisGuard = true;
    }
    else basisBlocked = true;
  }
  // 희망 음료는 서버가 drinkWish로 따로 다룸 — 모델이 같은 내용을 offMenu에 넣으면 '메뉴판에 없는 요청'으로 보고 금액을 숨기던 일(테스터 G10-112RB)
  if (drinkBasis && cin.offMenu && /\d+\s?종|음료|커피|라떼|에이드|티|차/.test(cin.offMenu) && !/주류|칵테일|맥주|와인|술/.test(cin.offMenu)) { delete cin.offMenu; meta.drinkOffMenuGuard = true; }
  if (basisBlocked) {
    out = { status: 'drink_basis_unconfirmed', wish: `${dreq.count}종${dreq.names.length ? ': ' + dreq.names.join(', ') : ''}`,
      message: `[봇에게] 손님이 원한 음료 ${dreq.count}종은 메뉴판에 없는 구성이고, 어떤 세트 가격을 기준으로 임시 견적을 낼지도 정해지지 않았어요. 임의로 세트를 골라 금액을 말하지 마세요. "${dreq.count}종 구성은 담당자가 확인해서 금액과 함께 안내드려요"라고 답하고, 손님이 메뉴판의 세트(간편 4종·베이직 7종 등) 기준으로 먼저 보고 싶다고 하면 그 세트로 계산하세요. 연락처가 있으면 submit_lead로 접수하고 drinkChoice에 손님이 말한 음료를 모두 적으세요.` };
    meta.tools.push({ name: 'calculate_quote', input: cin, status: out.status });
    return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) };
  }
  // 전기를 모른다·미정이라고 한 손님인데 모델이 '가능'으로 넣었으면 뺌 — 계산은 가능으로 하되 알림에는 '확인 필요'로 남게(2차 실무 검수 TC-02)
  // 계산 입력의 전기 값을 손님의 최근 말과 맞춤 — 미정이면 비움(알림 '확인 필요'), 불가면 false(자가발전기), 가능이면 true
  // 손님이 이번 말에서 시간을 말하지 않았으면 직전 유효 견적의 시작 시각 유지 — 시작 시각을 바꾼 뒤 수량만 바꿨는데 모델이 예전 시각으로 다시 계산하던 일(이슈 #113 재현)
  {
    const keepRange = inState.cond?.range || inState.snap?.time;
    const keepStart = inState.cond?.start || /^\d{2}:\d{2}~/.test(keepRange || '') && keepRange.split('~')[0];
    const ut = request.eventText;
    const eventHistory = allUserTexts.map((t) => staffFollowup(t).eventText).join(' ');
    // 손님이 시간을 한 번도 말하지 않았는데 모델이 시작 시각을 지어 넣으면 뺌 — 배식 시간을 아직 물어야 할 조건으로 남김(3차 검수 재현: 14시를 지어 넣고 같은 답에서 '미정'으로 변경 접수)
    if (cin.startTime && !keepStart && !/\d\s?시|:\d{2}|오전|오후|아침|점심|저녁|낮|정오|자정|noon|[ap]\.?m\b|o'?clock/i.test(eventHistory)) { delete cin.startTime; delete cin.endTime; meta.startInventGuard = true; }
    // 손님이 시간에 대해 마지막으로 '미정'이라고 했으면 예전 시각으로 계산하지 않음(PR #126 코드 검수)
    if (cin.startTime && timeState === 'unknown') { delete cin.startTime; delete cin.endTime; meta.startUnknownGuard = true; }
    const keepEnd = keepRange && keepRange !== serveRange(keepStart, RULES.BASE_HOURS) ? keepRange.split('~')[1] : undefined;
    const ending = timeState !== 'unknown' && endTimeChange(ut, keepStart || inState.snap?.time?.split('~')[0]);
    const serving = request.call && timeState !== 'unknown' && timeFromRequest(ut);
    if (request.call && !/날짜|일정|내일|모레|오늘|\d\s*(?:월|일)|\d{4}-\d{2}-\d{2}/.test(ut)) {
      const previousDate = inState.cond?.date || inState.snap?.date;
      if (previousDate) cin.eventDate = previousDate;
      else if (!/내일|모레|오늘|\d\s*(?:월|일)|\d{4}-\d{2}-\d{2}/.test(eventHistory)) delete cin.eventDate;
    }
    if (ending) {
      cin.startTime = ending.start;
      cin.endTime = ending.end;
      delete cin.serviceHours;
    } else if (serving?.value) {
      [cin.startTime, cin.endTime] = serving.value.split('~');
      if (serving.defaulted) delete cin.endTime;
      delete cin.serviceHours;
    } else if (keepStart && timeState !== 'unknown' && !/\d\s?시|시간|시각|:\d{2}|오전|오후|아침|점심|저녁|낮/.test(ut)
        && (cin.startTime !== keepStart || (keepRange && (cin.endTime !== keepEnd || cin.serviceHours)))) {
      cin.startTime = keepStart;
      if (keepEnd) cin.endTime = keepEnd; else delete cin.endTime;
      if (keepRange) delete cin.serviceHours;
      meta.startKeepGuard = true;
    }
    // 좌·우 현수막도 손님이 이번 말에서 현수막 이야기를 하지 않았으면 직전 유효 견적 값 유지(모델이 sideBanners를 빠뜨리면 '확인 필요'로 되돌아가던 일 — 테스터 G12-113 6차)
    const keepSides = inState.cond && inState.cond.sides;
    if (Array.isArray(keepSides) && !Array.isArray(cin.sideBanners) && !/현수막|배너|banner|출력물|옆면/i.test(ut)) { cin.sideBanners = [...keepSides]; meta.sidesKeepGuard = true; }
    // 옵션(X배너·스티커 등)도 손님이 이번 말에서 옵션 이야기를 하지 않았으면 직전 유효 견적 값 유지(테스터 G15-CHK12: 발전기 직접 준비 턴에 모델이 X배너 2개를 빠뜨려 1,510,000원)
    const keepEx = inState.cond && inState.cond.extras;
    if (Array.isArray(keepEx) && keepEx.length && !/배너|banner|스티커|섹터|모니터|부스|팝업|pop\s?up|출력물|옵션/i.test(ut)) {
      const has = (n) => (cin.extras || []).some((e) => String((e && e.name) || e).replace(/\s/g, '').toLowerCase().includes(n.replace(/\s/g, '').toLowerCase()));
      const add = keepEx.filter((e) => !has(e.name));
      if (add.length) { cin.extras = [...(cin.extras || []), ...add.map((e) => ({ name: e.name, qty: e.qty }))]; meta.extrasKeepGuard = add.map((e) => e.name); }
    }
  }
  // 손님이 발전기를 직접 준비한다고 했으면 전기 없음 + 대여료 없음으로 계산(사용자 결정 12-01 — 테스터 G13R-점검1-2: 대여료 50,000원이 붙은 채 손님에게는 뺀 것처럼 안내)
  // 실내 행사면 실내부스 세팅 비용(메뉴판 '실내부스' 1회 단가)을 계산에 넣음 — 모델이 옵션을 빠뜨려도(이슈 #134). 행사 1건당 1회(12-02 실무 확정 — 부스 수·일수와 상관없음)
  if (indoorSaid && !boothRefused) {
    const isB = (e) => /부스|팝업|pop\s?up/i.test(String((e && e.name) || e));
    const hasB = (cin.extras || []).find(isB);
    // 모델이 부스 수만큼 qty를 넣었어도 1회로(손님이 "부스는 2개로"라고 해도 — 테스터 G20)
    if (!hasB || Number(hasB.qty) !== boothQty) { cin.extras = [...(cin.extras || []).filter((e) => !isB(e)), { name: '실내부스', qty: boothQty }]; meta.indoorBoothGuard = boothQty; }
  }
  // 손님이 전기를 말하지 않았는데 모델이 '가능'으로 넣은 값은 뺌 — 그대로 두면 연락처 카드 조건을 통과해 전기를 묻지 않음(테스터 G20: 실내 강당 1턴에 카드)
  if (!powerState && !ownGenSaid && cin.powerAvailable === true) { delete cin.powerAvailable; meta.powerGuessGuard = true; }
  if (ownGenSaid) { cin.ownGenerator = true; if (cin.powerAvailable !== true) cin.powerAvailable = false; cin.extras = (cin.extras || []).filter((e) => !/발전기/.test(String((e && e.name) || e))); meta.ownGenGuard = true; }
  else if (cin.ownGenerator) { delete cin.ownGenerator; }   // 손님이 말하지 않았는데 모델이 넣은 값은 뺌
  // 전기가 '없음'이 아닌데 손님이 이번 말에서 발전기를 말하지 않았으면 모델이 넣은 발전기 옵션은 뺌(테스터 G14-113 #7: "전기 아직 모르겠어요"에 발전기 50,000원을 붙여 1,470,000원)
  if (powerState !== 'no' && Array.isArray(cin.extras) && cin.extras.some((e) => /발전기/.test(String((e && e.name) || e))) && !/발전기/.test(String((lastUser && lastUser.content) || ''))) {
    cin.extras = cin.extras.filter((e) => !/발전기/.test(String((e && e.name) || e))); meta.genExtraGuard = true;
  }
  if (powerState === 'unknown' && cin.powerAvailable !== undefined) { delete cin.powerAvailable; meta.powerUnknownGuard = true; }
  // 불가: 모델이 '가능'으로 넣은 경우만 바로잡음. 비워 둔 경우는 강제하지 않음("발전기는 빼 주세요"처럼 손님이 따로 정한 경우)
  else if (powerState === 'no' && cin.powerAvailable === true) { cin.powerAvailable = false; meta.powerStateGuard = 'no'; }
  else if (powerState === 'yes' && cin.powerAvailable === false) { cin.powerAvailable = true; meta.powerStateGuard = 'yes'; }
  // 세트 기본 구성에 없는 우유 음료(12-02 실무 확정): 손님 말에서 서버가 찾아 넘김 — 모델이 넣은 값은 쓰지 않음. 가격 적용은 계산기가 세트 구성을 보고 정함
  // 5종·6종처럼 메뉴판에 없는 가짓수 요청(drinkBasis)은 이미 담당자 확인·임시 견적(12-01 실무 검수)이라 여기서 가격을 올리지 않음 — 그 구성 전체를 담당자가 정함
  { const milk = drinkBasis ? [] : milkWish(allUserTexts); if (milk.length && (cin.items || []).some((it) => isSet(it.name))) cin.milkDrinks = milk; else delete cin.milkDrinks;
    // 모델이 우유 음료 때문에 세트를 한 단계 위(간편→베이직 등)로 바꿔 넣으면 직전 견적의 세트로 되돌림 — 세트 이름·가짓수는 그대로, 가격은 엔진이 위 세트 가격으로(테스터 G27-2-add)
    // 손님이 이번 말에서 그 위 세트를 직접 고른 경우("베이직세트 7종으로 바꾸고 바닐라라떼 넣어 주세요")는 되돌리지 않음(6차 검수 P1-3)
    const UP = { 실속: '간편', 간편: '베이직' }, prev = ((inState.cond && inState.cond.items) || []).filter((it) => isSet(it.name));
    const chose = (k) => new RegExp(UP[k] + '\\s?(세트|\\(?\\d\\s?종|으로|로)').test(String((lastUser && lastUser.content) || ''));
    if (cin.milkDrinks) cin.items = cin.items.map((it) => {
      const from = prev.find((p) => { const k = Object.keys(UP).find((x) => String(p.name).startsWith(x)); return k && String(it.name).startsWith(UP[k]) && !cin.items.some((c) => c.name === p.name) && !chose(k); });
      if (!from) return it;
      meta.milkSetRevert = { from: it.name, to: from.name };
      return Object.assign({}, it, { name: from.name });
    }); }
  // v11 실제 모델 회귀: 손님이 빼 달라고 하지 않은 메뉴를 모델이 다시 계산할 때 빠뜨림(어묵 1ea를 "메뉴판 밖"으로 오해 → 접수 합계 730,000원).
  // 직전 유효 견적의 메뉴가 그냥 빠지고(바꿔 넣은 메뉴 없음) 손님 말에 그 메뉴를 빼는 말이 없으면 계산하지 않고 다시 부르게 함(한 턴에 한 번)
  {
    const base = (n) => String(n || '').replace(/\(.*$/, '').replace(/\s+/g, '');
    const prevItems = ((inState.cond && inState.cond.items) || []).filter((it) => !isSet(it.name));
    const nowBases = new Set((cin.items || []).map((it) => base(it.name)));
    const dropped = prevItems.filter((it) => !nowBases.has(base(it.name)));
    const swapped = (cin.items || []).some((it) => !isSet(it.name) && !prevItems.some((p) => base(p.name) === base(it.name)));
    // 손님이 뺐을 수 있는 말이면 막지 않음(모호하면 막지 않는 쪽 — 독립 검수): 그 메뉴를 빼는 말이 대화에 있거나,
    // 마지막 말에 빼기·줄이기 표현 또는 새로 주문을 다시 말한 수량("간편세트 300잔 견적 다시")이 있으면 그대로 계산
    const REMOVE = /빼|뺄|제외|취소|없이|말고|대신|안\s?(?:해|할|하|넣|먹|시키)|않|빠지|빠져|넣지|필요\s?없|됐어|됐습|안\s?돼|remove|without|drop|skip|cancel|no\s+\w+/i;
    const keysOf = (b) => { const k = b.replace(/^(미니|컵|왕|수제|일반|옛날|감자|후라이드)/, ''); return [...new Set([k.slice(0, 3), k.slice(-3), k.slice(0, 2)].filter((x) => x.length >= 2))]; };
    const said = (b) => allUserTexts.some((t) => keysOf(b).some((k) => { const i = String(t).indexOf(k); return i >= 0 && REMOVE.test(String(t).slice(Math.max(0, i - 15), i + k.length + 20)); }));
    const lastText = String((lastUser && lastUser.content) || '');
    const only = /만\s*(으로|로|해|할|하|진행|주문|$)/.test(lastText) || REMOVE.test(lastText) || /\d[\d,]*\s*(?:잔|인분|명|servings|cups)/i.test(lastText);
    const lost = dropped.filter((it) => !said(base(it.name)));
    if (!english && lost.length && !swapped && !only && (cin.items || []).length && !meta.keepMenuGuard) {
      meta.keepMenuGuard = lost.map((it) => it.name);
      return { type: 'tool_result', tool_use_id: tu.id, content: `[봇에게] 직전 견적에 있던 ${lost.map((it) => `${it.name} ${it.servings}인분`).join(', ')}이(가) 이번 계산에서 빠졌어요. 손님 말에서 이 메뉴를 빼는 말은 찾지 못했습니다. 손님이 빼려는 뜻이 아니었다면 메뉴판의 원래 이름과 같은 인분으로 넣어서 calculate_quote를 다시 부르세요(제공 개수는 서버가 손님 말로 다시 계산합니다). 빼려는 뜻이 분명하면 지금 입력 그대로 다시 부르면 됩니다. 메뉴판에 있는 메뉴의 개수 조절은 추가 요청 메뉴가 아닙니다.` };
    }
  }
  // 모델이 아닌 실제 사용자 발화로 제공 개수를 판정(모델 입력 userTexts 무시).
  out = await calculateQuote({ ...cin, userTexts: allUserTexts });
  // 시작 시각을 서버가 유지했으면 모델에게도 알림 — "원래대로"를 시간까지 되돌리는 말로 읽고 답에 예전 시간을 같이 쓰던 일(테스터 G12-CHG)
  if (meta.startKeepGuard && out.status === 'ok') out = Object.assign({}, out, { notes: [...(out.notes || []), `[봇에게] 배식 시작 시각은 손님이 앞서 정한 ${cin.startTime} 그대로예요(이번 말에 시간 이야기가 없음). 시간을 바꾸거나 되돌린다고 말하지 말고, 배식 시간은 이 견적의 범위만 쓰세요. submit_lead의 changes에도 시간 변경을 넣지 마세요.`] });
  // 모델이 넣은 좌·우를 서버가 뺐으면(손님 미동의 — #261) 모델에게 알림: "포함해서 계산"이라고 말하지 않게(시험장 #271)
  if (meta.sidesConsentGuard && !(cin.sideBanners || []).length && out.status === 'ok') out = Object.assign({}, out, { notes: [...(out.notes || []), english
    ? '[bot] The customer did not ask to make custom side banners, so this quote does NOT include them (costs.좌우현수막 0). Never say the quote includes custom side banners. If they asked the price, say it is added only if they choose it, then ask whether they want them.'
    : '[봇에게] 손님이 좌·우 현수막 따로 제작을 요청하지 않아 이 견적에는 좌·우 맞춤이 들어 있지 않아요(costs.좌우현수막 0). "좌·우 따로 제작을 포함한 금액"이라고 말하지 말고, 가격을 물었으면 따로 제작을 고르면 추가된다고만 안내한 뒤 따로 제작할지 물어보세요.'] });
  if (drinkBasis && out.status === 'ok') {
    const wish = `${dreq.count}종${dreq.names.length ? ' — ' + dreq.names.join(', ') : ''}${dreq.mismatch ? ` (적어 주신 음료 ${dreq.names.length}개 — 가짓수 확인 필요)` : ''}`;
    out = Object.assign({}, out, { drinkWish: wish, drinkBasis, notes: [...(out.notes || []), `[봇에게] 손님이 원한 음료는 ${wish}이고, 이 견적은 ${drinkBasis} 기준 임시 계산이에요. 기준 세트를 다른 세트로 바꾸지 말고, 세트 줄 아래 └ 구성 줄에는 그 세트의 기본 구성(items.contents)만 쓰세요(손님 희망 음료를 섞으면 그 세트가 ${dreq.count}종인 것처럼 읽힘). 그리고 합계 줄 바로 위에 "희망 구성: ${wish} (${drinkBasis} 기준 임시 견적 · 담당자 확인 후 확정)" 한 줄을 쓰세요. 이 기준 세트는 서버가 정한 것이 맞으니 금액(항목·합계)은 평소처럼 보여 주되, ${dreq.count}종 제공이나 금액이 확정된 것처럼 말하지는 마세요.`] });
  }
  // 영어 손님이면 장소 안내 자리에 정해 둔 영어 문구를 넣음(매뉴얼 지시만으로는 한국어 원문이 가끔 그대로 나감)
  if (english && out.venueNoticeEn) out = Object.assign({}, out, { venueNotice: out.venueNoticeEn });
  if (askedBanner && Array.isArray(out.notes)) out = Object.assign({}, out, { notes: out.notes.filter((n) => !/현수막 위치를 아직 안 물어봤어요/.test(n)) });
  calcs.push(Object.assign({}, out, { _input: cin }));   // 같은 요청의 접수 문자 견적 줄에 씀(전기·현수막 칸에 쓰려고 넣은 조건도 같이)
  meta.tools.push({ name: 'calculate_quote', input: cin, status: out.status, subtotal: out.subtotal, mode: out.mode, region: out.region, items: out.items, costs: out.costs, banners: out.banners, capacity: out.capacity,
    ...(out.status === 'ok' ? { regionGroup: out.regionGroup, travelPending: !!out.travelPending, travelEstimated: !!out.travelEstimated, bannerFree: !!out.bannerFree } : {}) });   // 보드에서 견적서 품목 채울 때 씀
  // 연락처 전: 모델에게 금액을 넘기지 않음(ask) / 건너뛴 손님: 만 원 단위 대략 금액만(range) — 계산 결과 전체는 기록·접수 문자용으로 남김
  if (gate && out.status === 'ok') {
    const rough = roughAmount(out), c = calcs[calcs.length - 1];
    c._gate = gate; c._rough = rough; meta.tools[meta.tools.length - 1].gate = gate;
    // 연락처 카드는 행사 조건(날짜·장소·배식 시작 시각·전기)이 모인 뒤에만 띄움(이슈 #86 실무 검수: 조건을 받기도 전에 카드가 먼저 뜸)
    // 서버가 정함: 아직 없는 조건이 있고 챗봇이 그 조건을 물은 적이 없으면 카드 대신 그것부터 한 번 묻게 함. 한 번 물은 뒤에는(손님이 모른다고 해도) 카드로 넘어감
    const need = [];
    if (!cin.eventDate) need.push('행사 날짜');
    // 장소: 출장비 권역을 정할 수 있는 지역이면 충분(정확한 주소는 알림 '견적서 빈 칸'으로 남김). 지역을 말했어도 권역을 못 정하면 다시 확인(이슈 #121)
    if (!String(cin.region || '').trim() || !out.regionGroup) need.push('행사 장소 정확한 주소');
    if (!cin.startTime) need.push('배식 시작 시각(기본 제공 3시간)');
    // 손님이 전기에 대해 이미 답했으면(확인 중·몰라요 포함) 다시 붙잡지 않음 — "확인 중"이면 계산 입력을 비워 두어 끝까지 대기에 머물던 일(테스터 G10-107-PWR)
    if (cin.powerAvailable === undefined && !powerState) need.push('전기(220V) 연결 가능 여부');
    // 지금 없는 조건을 모두 앞선 답에서 한 번씩 물었으면 더 붙잡지 않고 카드로(2차 실무 검수 TC-02: "둘 다 몰라요" 뒤에도 카드가 안 뜸 — 전에는 '날짜'라는 말이 있어야만 물은 것으로 봄)
    // 물어본 것만으로는 답한 것이 아님(이슈 #121): 값이 없는 조건 중 손님이 "모른다·미정"이라고 답한 것만 넘어가고, 아직 답하지 않은 조건은 그것만 다시 물음
    // 2번 물어도 답이 없으면 미정으로 넘김(사용자 결정 12-01) — 횟수는 상태 askN, 상태가 없는 화면은 앞선 챗봇 글에서 그 조건을 물은 횟수
    // 화면이 상태를 보냈으면 상태의 횟수만(없으면 0) — 앞선 다른 유형 상담 글("운영 시간"·"전기 지원")을 세어 2번 물은 것으로 보던 일(테스터 G14-TC03)
    const askN = (k) => ((req.body && req.body.state) ? ((inState.askN || {})[k] || 0) : messages.filter((m) => m.role === 'assistant' && COND_ASKED[k].test(String(m.content || ''))).length);
    const gaveUp = need.filter((n) => !condUnknown.has(n) && askN(n) >= 2);
    const pending = need.filter((n) => !condUnknown.has(n) && askN(n) < 2);
    meta.condUnknown = need.filter((n) => condUnknown.has(n));
    if (gaveUp.length) meta.condGaveUp = gaveUp;
    if (gate === 'ask' && pending.length && !cardShown) { c._wait = true; askedNow.push(...pending); meta.tools[meta.tools.length - 1].waitConditions = pending; }
    const base = { menu: (out.items || []).map((x) => `${x.name} ${x.servings}인분`).join(', '), region: out.region, trucks: out.trucks, venueNotice: out.venueNotice,
      notes: (out.notes || []).filter((n) => !/\d{1,3}(,\d{3})+|\d+\s*만/.test(n)) };
    out = c._wait
      ? Object.assign(base, { status: 'need_conditions', missing: c._wait && meta.tools[meta.tools.length - 1].waitConditions, message: `[봇에게] 계산은 됐지만 행사 조건이 아직 덜 모였어요. 금액은 말하지 마세요(합계·항목 금액·단가 곱셈 모두). 받은 조건(메뉴·인분 등)을 한 줄로 확인한 뒤, 아직 없는 것만 한 번에 물어보세요: ${meta.tools[meta.tools.length - 1].waitConditions.join(' / ')}. "모르시면 비워 두셔도 돼요"를 덧붙이세요. 날짜·시간을 몰라도 예상 금액은 볼 수 있으니 "날짜(시간)가 정해지면 금액을 안내"처럼 금액이 조건에 달린 것처럼 말하지 마세요(v11). 연락처는 아직 묻지 마세요. 아직 접수 전이라 "접수"라는 말도 쓰지 마세요. 손님 언어로 답하세요.` })
      : gate === 'ask'
      ? Object.assign(base, { status: 'contact_first', message: '[봇에게] 계산은 끝났어요. 연락처를 받기 전이라 금액은 말하지 마세요(합계·항목 금액·단가 곱셈 모두). 받은 조건(메뉴·인분·지역·날짜)만 한두 줄로 확인하고 끝내세요. 연락처·contact를 묻거나 필요하다고 말하는 문장은 쓰지 말고(화면이 연락처 카드를 띄움), 아직 접수 전이라 "접수"라는 말도 쓰지 마세요. 손님 언어로 답하세요.' })
      : Object.assign(base, { status: 'range_only', approx: english ? `about ${rough[0].toLocaleString('en-US')} KRW (estimate)` : `대략 ${rough[0] / 10000}만 원(확정 전)`,
        message: '[봇에게] 손님이 연락처 카드를 건너뛰었어요. approx 대략 금액만 그대로 보여 주세요(범위로 바꾸지 말 것). approx에 이미 "대략"이 있으니 앞에 "대략 금액은"을 또 쓰지 말고, 앞 답에서 확인한 행사 조건(날짜·장소·배식 시간·전기)은 다시 늘어놓지 마세요.항목별 금액·단가 곱셈·**합계** 줄은 쓰지 말고, 연락처를 다시 권하지 마세요(화면에 견적서 받기 버튼이 남아 있음). 손님이 연락처를 남기기 싫다고 했어도 대표번호를 붙이지 말고 이 금액으로 답하세요. 손님이 항목별 금액·출장비를 물으면 계산이 안 된 것처럼 말하지 말고 "항목별 금액은 [견적서 받기]로 번호나 이메일을 남겨 주시면 바로 보여 드려요"라고 이유를 말하세요. 할인 이야기는 손님이 묻기 전에는 하지 마세요. 손님 언어로 답하세요(영어 손님이면 영어).' });
  } else if (gate && out.status === 'below_minimum' && (out.items || []).length) {
    // 연락처 전 최소 미달: 항목 금액·음식값은 숨기고 모자란 금액과 두 가지 방법만(사용자 결정 11-26). 연락처를 받은 뒤에는 그대로 다 보여 줌
    const c = calcs[calcs.length - 1], w = (n) => Math.round(n).toLocaleString('ko-KR');
    c._gate = gate; c._min = true; meta.tools[meta.tools.length - 1].gate = gate;
    out = { status: 'below_minimum', menu: out.items.map((x) => `${x.label} ${x.qty}인분`).join(', '), minimum: out.minimum, short: out.short,
      message: `[봇에게] 음식값이 최소 주문 금액(음식값 ${w(out.minimum)}원, 부가세 별도, 출장비 따로)보다 ${w(out.short)}원 모자라요. 연락처를 받기 전이라 항목 금액(단가 × 수량 — 금액)과 음식값 합계는 쓰지 말고, 모자란 금액만 알려 주세요. 손님 동의 없이 금액을 더하지 말고 이렇게 물어보세요: "최소 주문은 음식값 ${w(out.minimum)}원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 ${w(out.short)}원이 모자라요. ① 메뉴·수량은 그대로 두고 모자란 ${w(out.short)}원을 '최소 주문 금액 맞춤'으로 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?" 손님이 ①에 동의하면 topUpAgreed:true를 넣어 다시 계산하고, ②면 바꾼 메뉴·수량으로 다시 계산하세요. 연락처를 묻는 문장은 쓰지 마세요(화면이 연락처 카드를 띄움). '보정'이라는 말은 쓰지 말 것. 손님 언어로 답하세요.` };
  }
  return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) };
}

module.exports = { runCalculate };
