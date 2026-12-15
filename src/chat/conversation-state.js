// src/chat/conversation-state.js — 대화 상태 판정(손님 말·화면 상태 → 언어·접수·행사 조건·연락처 카드 단계·모델 안내문 재료)
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { getMenuData, menuPromptText } = require('../menu/menu-source.js');
const { knowledgeText } = require('../knowledge/knowledge.js');
const { withoutGasClauses } = require('./gas-policy.js');
const { urgentEventDays, PROMPT: URGENT_EVENT_PROMPT } = require('../utils/urgent-event.js');
const { ownContacts } = require('../inquiry/contact.js');
const { PHONE_TEXT } = require('../config/company-contact.js');
const inquiry = require('../inquiry/inquiry.js');
const { CARD_LINE, COND_KW, COND_ASKED, SKIP_TEXT, SKIP_SAID } = require('./contact-card.js');
const { staffFollowup } = require('./lead-marks.js');
const { cleanLedger, textKey } = require('./state-trust.js');
const { INDOOR_SAID, SLOPE_SAID, ENTRY_SAID, TRUCK_SPEC, INDOOR_CHECK, trucksAsked, siteSaid } = require('./site-checks.js');
const { milkQuestion, milkWish } = require('./request-parsers.js');
const { sidesFromText } = require('./side-banner-consent.js');

// 손님 화면이 보낸 대화(messages)와 상담 상태(req.body.state)만 읽어 이번 답에 쓸 판정 값을 만든다.
// 바깥에 쓰는 것: 메뉴판 읽기(getMenuData)와 meta.setsOff 기록뿐. 요청별로 쌓는 값(계산 결과·접수 대기열)은 handler에 있다.
async function readConversation({ req, messages, meta }) {
  const lastUser = [...messages].reverse().find(m => m && m.role === 'user' && typeof m.content === 'string');
  const requestTime = Date.now();
  const urgentDays = urgentEventDays(staffFollowup(lastUser?.content).eventText, requestTime);
  const urgentNote = urgentDays === null ? [] : [{ type: 'text', text: URGENT_EVENT_PROMPT }];
  const menuData = await getMenuData();
  const menuText = menuPromptText(menuData);   // 보드 견적 메뉴판 → 챗봇이 아는 메뉴·가격
  const knowledge = knowledgeText(menuData.commitBlocked ? { ...menuData, fees: {} } : menuData);   // 지식 글(출력물 1장 가격은 메뉴판 값으로 채움)
  // 커피 세트 4종 중 지금 메뉴판(보드 견적 메뉴판의 '사용' 항목)에 없는 것이 있으면 모델에게 알림 — 없는 세트를 소개하거나 "가격이 없다"고 말하던 일(12-01: 실속세트가 보드에서 꺼져 있었음)
  // 가격·구성은 메뉴판에서만 읽는다(코드에 가격을 적지 않음). 메뉴판에 다시 켜지면 이 안내는 저절로 사라짐
  const SET_KEYS = [['실속', '실속세트(2종)'], ['간편', '간편세트(4종)'], ['베이직', '베이직세트(7종)'], ['클래식', '클래식세트(15종)']];
  const setsOff = SET_KEYS.filter(([k]) => !(menuData.menus || []).some((m) => new RegExp('^' + k + '세트').test(m.name))).map(([, l]) => l);
  const setsOn = SET_KEYS.filter(([k]) => (menuData.menus || []).some((m) => new RegExp('^' + k + '세트').test(m.name))).map(([, l]) => l);
  const setNote = setsOff.length ? [{ type: 'text', text: `[봇에게] 지금 메뉴판에 있는 커피 세트는 ${setsOn.join(' · ') || '없음'}뿐이에요. ${setsOff.join(' · ')}는 지금 메뉴판에 없으니 세트를 소개할 때 넣지 말고, 손님이 그 세트를 원하면 "${setsOff[0].replace(/\(.*$/, '')}는 지금 진행 여부를 담당자가 확인해서 안내드려요"라고 답한 뒤 메뉴판에 있는 세트로 견적을 이어 가세요. "가격이 없다"·"메뉴판에 없다"는 말은 손님에게 쓰지 않습니다.` }] : [];
  if (setsOff.length) meta.setsOff = setsOff;
  // 글자가 있는 가장 최근 손님 말이 외국어(영어·일본어·중국어 등)면 외국어 손님("300"처럼 숫자만 있는 말은 건너뜀)
  // 장소 안내·접수 표시 줄은 정해 둔 영어 문구를 씀(일본어·중국어 문구는 따로 없어 영어로)
  // 메뉴명·이름·지명만 한글로 섞어 쓰는 외국 손님이 있어 "한글이 없을 때만"이 아니라 양으로 판단:
  // 일본어 가나가 한 글자라도 있으면 외국어 / 아니면 한자 수 + 영문자 수÷2(한글 1글자≈영문 2글자) ≥ 한글 수이면 외국어
  const FOREIGN = /[A-Za-z]{2,}|[぀-ヿ一-鿿]/;
  // 이메일 주소의 영문자는 언어 판단에서 뺌(연락처 카드로 이메일만 남긴 한국 손님에게 영어 안내가 나가던 일)
  const langText = (s) => String(s).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ');
  const lastWords = [...messages].reverse().map((m) => ({ role: m.role, content: langText(m.content) })).find((m) => m.role === 'user' && (/[가-힣]/.test(m.content) || FOREIGN.test(m.content)));
  const count = (s, re) => (String(s).match(re) || []).length;
  const english = !!lastWords && FOREIGN.test(lastWords.content) && (/[぀-ヿ]/.test(lastWords.content)
    || count(lastWords.content, /[一-鿿]/g) + count(lastWords.content, /[A-Za-z]/g) / 2 >= count(lastWords.content, /[가-힣]/g));
  // 이 대화에서 현수막 위치를 이미 물었으면(앞선 챗봇 답에 그 질문) 계산기의 "현수막 한 번 물어보세요" 안내를 빼고 넘김 — 매번 다시 묻던 일
  const askedBanner = messages.some((m) => m.role === 'assistant' && /좌·우 옆면|X배너에도/.test(m.content));
  // 접수 여부는 서버가 봉인한 전달 장부(dlv)로만 판단 — 화면이 보낸 대화 글의 접수 표시 줄은 근거로 쓰지 않음(GPT 검수 #235 후속).
  // 장부가 없으면(봉인 없음·변조·이전 화면) 접수 안 된 대화로 보고 다시 접수(누락 대신 중복 쪽)
  const dlv = cleanLedger(req.body && req.body.state && req.body.state.dlv);
  let leadSent = !!dlv;   // 이미 접수한 대화면 다음 접수는 '추가 정보'로
  const leadBefore = leadSent;   // 이번 요청 전에 이미 접수된 대화인지(견적 변경 자동 전달 판단용)
  // 가장 최근 접수가 기록에만 남고 담당자 알림은 실패했으면 이번 턴에 다시 전달(테스터 G18: 실패 뒤 같은 말을 다시 보내도 알림 0)
  const alertPending = !!dlv && dlv.lead === 'stored';
  // 알림이 한 번도 안 갔으면 다시 보낼 때도 '신규 상담 신청'으로(담당자는 아직 이 손님을 모름)
  const retryAsNew = alertPending && !dlv.ever;
  // 이미 접수한 대화면 모델에게도 알림(앞 턴의 도구 호출은 모델에 가지 않아 "접수 안 됐다"고 단정하던 일)
  // 앞선 접수의 알림은 갔지만 상담 기록 저장이 실패(#290): 담당자가 연락처를 못 볼 수 있음 → "접수돼 있어요"라고 하지 않게
  const saveFailed = !!dlv && dlv.nb === true;
  const leadNote = saveFailed ? [{ type: 'text', text: `[봇에게] 이 대화의 앞선 상담 신청은 담당자 알림은 접수됐지만 상담 내용 저장에 실패해, 담당자가 손님 연락처를 확인하지 못할 수 있어요. 손님이 접수 여부·연락 시점을 물으면 "접수돼 있어요"라고 하지 말고, 담당자가 연락처를 확인하지 못할 수 있으니 대표번호 ${PHONE_TEXT}로 연락해 달라고 안내하세요. 새로 받은 정보가 있으면 submit_lead로 전달하세요. 내부 도구 이름은 말하지 않습니다.` }] : alertPending ? [{ type: 'text', text: '[봇에게] 이 대화의 앞선 접수는 상담 기록에는 남았지만 담당자 알림 전달에 실패했어요. 이번 답에서 지금까지 받은 내용 전부(연락처·메뉴·수량·날짜·장소·시간·전기 등)를 담아 submit_lead를 다시 부르세요. 손님에게 실패·재전송 사정을 길게 말하지 말고, 접수 표시 줄은 서버가 붙입니다. 내부 도구 이름은 말하지 않습니다.' }] : leadSent ? [{ type: 'text', text: '[봇에게] 이 대화에서는 이미 상담 접수가 됐어요(담당자에게 전달됨). 손님이 접수 여부를 물으면 "네, 접수돼 있어요"라고 답하고, 정보를 보태면 submit_lead로 추가하세요. 손님이 이미 말한 시간·날짜·장소·메뉴·수량을 바꾸면 submit_lead(isUpdate:true)에 바뀐 값 전부와 changes("무엇: 이전 → 변경")를 담아 다시 전달하고, "변경 요청을 담당자에게 전달했어요. 담당자가 확인 후 연락드려요"라고만 답하세요 — "변경됐어요"·"변경 가능해요"처럼 확정된 것처럼 말하지 않습니다(그 시간에 차량이 되는지는 담당자가 확인). 내부 도구 이름은 말하지 않습니다.' }] : [];
  // 같은 말을 다시 보냄 — 이미 전달된 내용이라 알림을 또 보내지 않음.
  // 서버 장부의 '마지막으로 알림이 간 접수의 손님 말 지문'과 이번 말이 같을 때만(다른 요청의 봉인·화면 표시로는 건너뛰지 않음)
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const lastKey = lastUserMsg ? textKey(lastUserMsg.content) : null;
  const resent = !!dlv && dlv.lead === 'sent' && !!lastKey && dlv.last === lastKey;
  // 앞서 견적에 쓴 지역(출장비 줄)을 알려 줌 — 메뉴를 바꾸면 이미 받은 지역을 다시 묻던 일(운영 시험 11-23: 커피 → 핫도그로 바꾸자 "수원"을 다시 물음)
  const regionHits = [...messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || '')).join('\n')
    .matchAll(/(?:출장비|Travel fee)\s?\(([^),]+)/gi)].map((m) => m[1].trim());
  const knownRegion = regionHits.length ? regionHits[regionHits.length - 1] : '';
  const regionNote = knownRegion ? [{ type: 'text', text: `[봇에게] 이 대화에서 이미 받은 행사 지역: ${knownRegion} — 메뉴·인분을 바꿔도 지역은 다시 묻지 말고 이 지역으로 계산하세요(손님이 지역을 바꾸면 그때만 새 지역).` }] : [];
  // 앞선 견적이 행사 지역 없이(출장비 빠짐) 계산됐으면: 손님이 지역·장소를 알려 준 턴에는 수량이 같아도 다시 계산하게(이슈 #121: 강남대학교를 알려 줘도 출장비가 안 붙던 일)
  const prevTravel = inquiry.cleanState(req.body && req.body.state).cond;
  const noRegionBefore = (prevTravel?.noRegion && !prevTravel.rg)
    || (!(req.body && req.body.state) && messages.some((m) => m.role === 'assistant' && /출장비는 행사 지역을 알려 주시면/.test(String(m.content || ''))));
  const travelNote = noRegionBefore ? [{ type: 'text', text: '[봇에게] 앞선 견적은 행사 지역 없이 계산돼 출장비가 빠져 있어요. 이번 말에 행사 장소·지역이 있으면 메뉴·수량이 같아도 그 지역을 region에 넣어 calculate_quote를 다시 부르고 출장비가 들어간 견적으로 답하세요(접수된 대화면 바뀐 견적을 submit_lead로 전달). 학교·건물·행사장 이름만 있어도 그 이름을 region에 그대로 넣어 먼저 계산하세요(출장비 권역은 계산기가 정함). 계산 결과에 출장비가 없을 때만(권역을 못 정함) 시·구를 물어보세요 — 지역을 직접 추측해 바꿔 넣지 마세요.' }] : [];
  // 연락처 카드: 연락처(번호·이메일)를 받기 전에는 금액을 주지 않음(ask), 손님이 카드를 건너뛰었으면 대략 금액만(range)
  const userAll = messages.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
  // 실내 행사·차량 배치 조건(이슈 #134·#136): 손님 말에서 실내 진행·경사·진입 높이 이야기를 찾아 모델에게 확인할 것을 알리고, 실내면 실내부스 비용을 계산에 넣음
  const indoorSaid = INDOOR_SAID.test(userAll);
  const boothRefused = /부스\s?(는|은)?\s?(빼|필요\s?없|안\s?(해|할|써)|없이)|트럭\s?(에서|으로)\s?(바로\s?)?(배식|판매)|밖에서\s?(배식|진행)/.test(userAll);
  const boothQty = 1;   // 실내부스 세팅 비용은 행사 1건당 1회(12-02 실무 확정) — 손님이 부스 수를 말해도 1
  const slopeSaid = siteSaid(SLOPE_SAID, userAll), entrySaid = siteSaid(ENTRY_SAID, userAll);   // "없어요"라고 한 말은 빼고
  const boothFee = ((md) => (md.commitBlocked ? {} : md.fees || {}))(await getMenuData()).booth;
  const truckN = trucksAsked(userAll);
  const lastUserText0 = String((messages.filter((m) => m.role === 'user').pop() || {}).content || '');
  const milkQ = milkQuestion(lastUserText0), milkNow = milkWish([lastUserText0]);
  const gas = require('./gas-policy.js').gasCondition(messages.filter(m=>m.role==='user').map(m=>m.content));
  const siteNote = [
    ...(gas === 'no' ? [{ type: 'text', text: '[봇에게] 실제 행사장 가스 사용 불가 조건입니다. 전기 조리 방식만 검토 가능해 메뉴 제한이 있을 수 있고 담당자가 메뉴·장비 및 전기 지원을 확인합니다. 모든 메뉴 가능/진행 확약 금지. 가스 조건만으로 발전기 비용을 변경하지 마세요. 접수 후 새 조건이면 변경 정보를 전달하세요.' }] : []),
    // 우유 음료(12-02): 묻기만 하면 추가 금액이 붙는 세트를 알려 주고 접수·변경 전달은 하지 않음 / 바꾸겠다고 하면 calculate_quote로 다시 계산(테스터 G26-3: 계산 없이 접수만 부름)
    ...(milkQ ? [{ type: 'text', text: '[봇에게] 손님이 우유 들어간 음료를 묻기만 했어요. 세트별 추가 금액 안내 줄은 서버가 답 끝에 붙이니 금액을 직접 쓰지 말고, 바꿀 수 있는지와 바꾸려면 어떤 음료로 할지만 짧게 답하세요. 세트를 바꿔 넣지도, 다른 세트로 바꾸라고 권하지도 마세요(세트 가짓수는 그대로, 1잔 가격만 위 세트 가격). 바꿀지 손님이 정하기 전에는 다시 계산하지 말고, submit_lead도 부르지 마세요.' }] : []),
    ...(!milkQ && milkNow.length ? [{ type: 'text', text: `[봇에게] 손님이 세트 음료를 우유 들어간 음료(${milkNow.join(', ')})로 바꾸고 싶어 해요. 다른 조건은 그대로 두고 calculate_quote를 다시 불러, 그 결과(notes)대로 답하세요. 접수된 대화면 바뀐 견적을 submit_lead로 전달하세요.` }] : []),
    // 트럭 여러 대 요청(12-02 실무 확정): 견적은 1대 기준, 대수는 운영 매니저가 회사 기준에 맞춰 정해 안내 — 접수 알림에 '매니저 확인'으로 남음
    ...(truckN !== null ? [{ type: 'text', text: `[봇에게] 손님이 트럭 ${truckN ? truckN + '대' : '여러 대'}를 원해요. 견적은 지금처럼 1대 기준으로 계산하고, "트럭 대수는 행사 규모에 맞춰 운영 매니저가 확인해서 안내드려요"를 한 문장으로 덧붙이세요. 대수만큼 곱한 금액, 대수별 최소 주문 금액, 증차 기준은 만들어 말하지 마세요. 접수할 때 submit_lead의 note에 "트럭 ${truckN ? truckN + '대' : '여러 대'} 요청"을 적으세요.` }] : []),
    ...(indoorSaid ? [{ type: 'text', text: `[봇에게] 손님 행사는 실내 진행이에요(이슈 #134). 견적은 실내부스 세팅 비용(메뉴판 실내부스 1회${boothFee ? ` ${Math.round(boothFee).toLocaleString('ko-KR')}원` : ''})을 넣어 계산합니다(extras에 실내부스 — 빠뜨려도 서버가 넣음). 실내부스 세팅 비용은 부스 수·일수와 상관없이 행사 1건당 한 번이에요(12-02 실무 확정) — 손님이 부스를 여러 개 말해도 1회(qty 1)로 계산하고, 물으면 그대로 안내하세요. 아직 묻지 않았다면 아래를 한 번에 짧게 물어보세요: ${INDOOR_CHECK.join(' / ')}. 실내 진행 가능 여부·현장 안전은 확약하지 말고 담당자가 확인한다고 하세요. 실내 사례 사진은 준비돼 있지 않으니 보내거나 있다고 말하지 마세요.` }] : []),
    ...(slopeSaid || entrySaid ? [{ type: 'text', text: `[봇에게] 손님이 ${[slopeSaid && '경사', entrySaid && '진입 높이·지하'].filter(Boolean).join('·')} 이야기를 했어요(이슈 #136). 트럭 규격은 "${TRUCK_SPEC}(차종에 따라 다를 수 있어 담당자 확인)"로만 안내하고, 경사가 심한 곳에서는 진행할 수 없고, 경사가 있으면 현장 확인이 필요하다고 하세요(12-02 실무 확정). 경사 각도·높이 기준이나 "가능해요" 같은 안전 확약은 만들지 마세요.` }] : []),
  ];
  // 손님이 전기를 모른다·미정이라고 했는지(그 뒤에 된다고 하지 않았으면) — 전기를 '가능'으로 확정해 기록·안내하지 않게(2차 실무 검수 TC-02)
  const allUserTexts0 = messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content);
  const eventTexts = allUserTexts0.map((t) => staffFollowup(t).eventText);
  // 전기 상태는 손님이 전기에 대해 마지막으로 분명히 한 말 기준(가능 → 몰라요면 미정, 몰라요 → 가능하면 가능, 가능 → 없어요면 불가 — 리뷰 #107-1)
  // "전기 가능 여부는 확인 중"처럼 '가능 여부'는 가능으로 보지 않음
  let powerState = (() => {
    let st = null;
    for (const t of eventTexts) for (const sn of t.split(/(?<=[.?!])\s+|\n|,\s*(?=[^,]*전기)/)) {
      // '발전기' 속 '전기'는 전기 이야기로 보지 않음 — "발전기는 필요 없어요"를 전기 없음으로 읽어 자가발전기 비용이 붙던 일(시험장 #271 R4)
      if (!/전기|220\s?V|콘센트|power|electric/i.test(sn.replace(/발전기/g, ''))) continue;
      const s2 = withoutGasClauses(sn).replace(/가능\s?(여부|한지|할지)/g, '');
      if (/몰라|모르|모름|미정|확인\s?(중|해\s?봐|해야|필요|안|전)|아직|not sure|don'?t know/i.test(s2)) st = 'unknown';
      else if (/없|안\s?(돼|되|들어|나와)|불가|못\s?(써|쓰)|no power|not available/i.test(s2)) st = 'no';
      else if (/가능|됩니다|돼요|되요|돼\b|있어요|있습니다|있음|쓸\s?수\s?있|ok|available/i.test(s2)) st = 'yes';
    }
    return st;
  })();
  // 배식 시간에 대해 손님이 마지막으로 한 말: 시각을 말함(given) / 모른다·미정(unknown) — 앞서 시각을 말했다가 나중에 미정이라고 하면 미정(PR #126 코드 검수)
  const timeState = (() => {
    let st = null;
    for (const t of eventTexts) for (const sn of t.split(/(?<=[.?!])\s+|\n|,\s*/)) {
      if (!/시간|시각|몇\s?시|\d\s?시|:\d{2}|오전|오후/.test(sn)) continue;
      if (/몰라|모르|모름|미정|아직|정해지지|안\s?정해|확인\s?(중|전)/.test(sn)) st = 'unknown';
      else if (/\d\s?시|:\d{2}|정오|자정/.test(sn)) st = 'given';
    }
    return st;
  })();
  // 손님이 발전기를 직접 준비한다고 했는지(가장 최근에 발전기를 말한 문장 기준 — 나중에 "발전기 빌려 주세요"면 취소)
  const ownGenSaid = (() => {
    let st = false;
    for (const t of allUserTexts0) for (const sn of String(t).split(/(?<=[.?!])\s+|\n/)) {
      if (!/발전기/.test(sn)) continue;
      if (/(저희|우리|자체|직접|회사|따로|가져|챙겨|준비할|준비해\s?(갈|올)|있어서|있어요|있습니다|보유)/.test(sn) && !/(빌려|대여|필요해요|넣어\s?주|추가해)/.test(sn)) st = true;
      else if (/(빌려|대여|넣어\s?주|추가해|필요해요)/.test(sn)) st = false;
    }
    return st;
  })();
  // 이번 손님 말이 좌·우 현수막을 정하는 말인지: 기본 디자인으로 두기 → [], 따로 제작 → ['좌','우'] 등, 아니면 undefined(계산 없는 턴의 알림·상태에 씀)
  const sidesSaid = (() => {
    // 문구만 말한 경우는 따로 제작 동의로 보지 않음(#261) — 판정은 side-banner-consent.js sidesFromText
    return sidesFromText(staffFollowup(lastUser?.content).eventText);
  })();
  // 행사 조건별로 손님이 "모른다·미정"이라고 답했는지(이슈 #121): 그 조건 말을 하며 모른다고 했거나, 바로 앞 질문에 "둘 다 몰라요"처럼 조건 말 없이 답한 경우
  // 물어본 사실만으로는 답한 것으로 보지 않음 — 메뉴만 말한 손님에게 첫 안내의 질문 목록 때문에 카드가 뜨던 일
  const condUnknown = (() => {
    const UNKNOWN = /몰라|모르|모름|미정|아직|정해지지|안\s?정해|못\s?정|확인\s?(중|해\s?봐|전|이\s?필요)|미확정/;
    const out = new Set();
    messages.forEach((m, i) => {
      if (m.role !== 'user' || typeof m.content !== 'string' || !UNKNOWN.test(m.content)) return;
      const prevBot = String(((messages.slice(0, i).reverse().find((x) => x.role === 'assistant')) || {}).content || '');
      for (const sn of staffFollowup(m.content).eventText.split(/(?<=[.?!])\s+|\n|,\s*/)) {
        if (!UNKNOWN.test(sn)) continue;
        const named = Object.keys(COND_KW).filter((k) => COND_KW[k].test(sn.replace(/가능\s?(여부|한지|할지)/g, '')));
        if (named.length) named.forEach((k) => out.add(k));
        else Object.keys(COND_ASKED).forEach((k) => { if (COND_ASKED[k].test(prevBot)) out.add(k); });   // "둘 다 몰라요" — 바로 앞에서 물은 조건
      }
    });
    if (powerState === 'unknown') out.add('전기(220V) 연결 가능 여부');
    return out;
  })();
  // 전기를 따로 말한 적은 없지만 전기를 묻는 질문에 "둘 다 몰라"처럼 답했으면 전기도 미정(테스터 G14-TC03: '전기'라는 말이 없어 전기 '있음'으로 접수)
  if (!powerState && condUnknown.has('전기(220V) 연결 가능 여부')) powerState = 'unknown';
  const powerUnknownSaid = powerState === 'unknown';
  const allUserTexts = messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content);   // 접수 알림에서 손님이 원한 음료 구성을 찾는 데 씀
  const isCard = (m) => m.role === 'assistant' && (m.content.includes(CARD_LINE.ko) || m.content.includes(CARD_LINE.en));
  const cardShown = messages.some(isCard);
  // 직접 친 거절 말은 카드를 한 번 본 뒤에만 건너뛰기로 봄("금액만 알려 주세요"로 시작한 손님도 카드는 한 번 보게)
  const cardSkipped = messages.some((m, i) => m.role === 'user' && (SKIP_TEXT.test(m.content) || (SKIP_SAID.test(m.content) && messages.slice(0, i).some(isCard))));
  // 남의 번호로 말한 것(관리실·친구 번호 등)은 손님 연락처로 보지 않음(11-27) — src/inquiry/contact.js
  const own = ownContacts(messages);
  const hasContact = own.phones.length > 0 || own.emails.length > 0 || leadSent;
  const emailOnly = own.emails.length > 0 && !own.phones.length;
  const gate = hasContact ? null : cardSkipped ? 'range' : 'ask';
  const quoteBefore = messages.some((m) => m.role === 'assistant' && /\*\*(합계|Total)/.test(m.content));
  // 카드 없이 번호를 먼저 준 손님도 앞 턴 계산이 유효(ok·wait)했으면 다시 계산해 금액을 보여 줌(테스터 G10-107-PWR: 번호를 줘도 금액 안 나오고 알림 '아직 금액 안 봄')
  const prevQuote = inquiry.cleanState(req.body && req.body.state).quote;
  const cardNote = hasContact && (cardShown || cardSkipped || prevQuote === 'ok' || prevQuote === 'wait') && !quoteBefore && !leadSent
    ? [{ type: 'text', text: '[봇에게] 손님이 견적서 받을 곳(연락처)을 남겼어요. calculate_quote로 앞서 받은 조건을 다시 계산해 항목별 견적을 보여 주고, 같은 답에서 submit_lead로 접수하세요(이메일만 받았으면 phone은 비우고 email에).' }] : [];
  return { saveFailed, lastUser, requestTime, urgentDays, urgentNote, menuData, menuText, knowledge, setNote, english, askedBanner, leadSent, leadBefore, alertPending, retryAsNew, leadNote, resent, regionNote, travelNote, userAll, indoorSaid, boothRefused, boothQty, siteNote, powerState, timeState, ownGenSaid, sidesSaid, condUnknown, powerUnknownSaid, allUserTexts, cardShown, cardSkipped, own, hasContact, emailOnly, gate, cardNote };
}

module.exports = { readConversation };
