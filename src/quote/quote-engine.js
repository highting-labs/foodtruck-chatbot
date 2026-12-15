// src/quote/quote-engine.js
// 대화 상담(챗봇)의 calculate_quote 도구.
// ★ 계산 규칙은 빠른 견적과 같은 src/quote/quote-calc.js 하나를 쓴다 → 두 화면 금액·안내가 항상 같음.
// ★ 가격·출장비·기타비용은 보드 견적 메뉴판(src/menu/menu-source.js)에서. 여기에 금액을 적지 않는다.
//   AI는 메뉴 '이름'과 인분, 아는 조건만 넘기고, 단가는 여기서 메뉴판으로 찾는다.

const { getMenuData, findMenu, findExtra, suggest, seasonNote } = require('../menu/menu-source.js');
const { pricePortion, portionRequests, baseName, isPortionLabel } = require('./portion-price.js');
const { calc, RULES, VENUE_NOTICE_FULL, DISCOUNT_NOTICE, serveRange, hoursBetween } = require('./quote-calc.js');
const { VENUE_NOTICE_EN_SHORT, VENUE_NOTICE_EN_FULL } = require('../knowledge/knowledge.js');
const { capacityCheck, capacityGuide } = require('../integrations/capacity.js');

// 도시/키워드 → 출장비 지역(메뉴판 '출장비' 이름과 같아야 함)
const ISLANDS = '제주·섬지역권';
const GYEONGGI_ESTIMATE = '경기권(임시)';
const REGION_KEYWORDS = {
  "서울·경기남부": ["서울","수원","성남","용인","화성","안양","평택","광명","과천","의왕","군포","안산","오산","시흥","부천","안성","하남","이천","여주","분당","판교","강남","서초","송파","강동","마포","영등포","여의도","용산","종로","중구","성동","성수","광진","동대문","성북","강북","도봉","노원","은평","서대문","양천","강서","구로","금천","관악","동작","잠실","광교","동탄","위례"],
  "경기북부·외곽": ["고양","일산","파주","의정부","남양주","구리","양주","동두천","포천","연천","가평","양평","김포","인천","송도","청라","영종","부평","계양","검단"],
  "천안·아산": ["천안","아산"],
  "충청도권": ["충청","청주","대전","세종","충주","제천","공주","논산","서산","당진","보령","홍성","충남","충북","충청남도","충청북도"],
  "강원도권": ["강원","춘천","원주","강릉","속초","동해","삼척","태백","정선","평창","홍천","횡성"],
  "전라북도권": ["전북","전라북도","전주","익산","군산","정읍","남원","김제","완주"],
  "전라남도권": ["전남","전라남도","광주","목포","여수","순천","나주","광양","무안"],
  "경상북도권": ["경북","경상북도","대구","포항","경주","구미","안동","김천","영주","경산","칠곡"],
  "경상남도권": ["경남","경상남도","부산","울산","창원","김해","진주","양산","거제","통영","밀양","마산"],
  [ISLANDS]: ["제주","서귀포","울릉","독도"],
};
// 이름에 다른 지역 글자가 섞여 키워드로 잘못 잡힐 수 있는 행사장 → 실제 소재 시(근거 있는 매핑만, 4차 검수 TC-03). 키워드보다 먼저 봄
// 예: 강남대학교는 서울 강남이 아니라 경기 용인시 기흥구에 있음
const VENUE_CITY = { '강남대학교': '용인', '강남대': '용인' };
const SHARED_DISTRICTS = new Set(['중구', '강서']);
const PROVINCE_WORDS = new Set(['충청', '충남', '충북', '강원', '전북', '전남', '경북', '경남', '전라북도', '전라남도', '경상북도', '경상남도', '충청남도', '충청북도']);   // 도 이름 — 도시 이름보다 뒤로   // 서울·부산·인천 등에서 겹치는 이름으로 권역을 정하지 않는다.
function resolveRegion(travel, input) {
  if (!input) return null;
  const text = String(input).trim();
  if (REGION_KEYWORDS[ISLANDS].some((word) => text.includes(word)) || /도서\s*지역|(?:^|[^가-힣])섬(?:\s|지역|에서|으로|에|은|도|이요|출장|$)/.test(text)) return ISLANDS;
  const groups = [...new Set([...Object.keys(REGION_KEYWORDS), ...Object.keys(travel)])];
  const named = groups.find((group) => text.includes(group));
  if (named) return named;

  const compact = text.replace(/\s+/g, '');
  // 경기 광주는 서울·경기남부(12-02 사용자 확정) — '광주' 키워드가 전라남도권(광주광역시)으로 잡히지 않게. "광주"만 말하면 그대로 전라남도권
  if (/경기도?광주|오포|곤지암|초월읍|퇴촌|남종면|도척면/.test(compact)) return '서울·경기남부';
  const venue = Object.keys(VENUE_CITY).find((name) => compact.includes(name));
  const place = venue ? VENUE_CITY[venue] : text;
  // 도 이름(충남·충청 등)은 도시 이름이 하나도 없을 때만 씀 — "충남 천안시"가 앞에 나온 '충남'으로 충청도권이 되던 일(리뷰 #166: 천안·아산 전용 출장비)
  let best = null, bestProv = null;
  for (const [group, words] of Object.entries(REGION_KEYWORDS)) for (const word of words) {
    if (SHARED_DISTRICTS.has(word)) continue;
    const index = place.indexOf(word);
    if (index < 0) continue;
    const cur = PROVINCE_WORDS.has(word) ? bestProv : best;
    if (!cur || index < cur.index || (index === cur.index && word.length > cur.length)) {
      if (PROVINCE_WORDS.has(word)) bestProv = { group, index, length: word.length };
      else best = { group, index, length: word.length };
    }
  }
  return (best || bestProv)?.group ?? (/경기(?:도|권)(?=$|[^가-힣]|은|는|이|가|을|를|에|에서|으로|내|쪽|지역)/.test(text) ? GYEONGGI_ESTIMATE : null);
}

function travelFee(travel, group) {
  const amount = travel[group === GYEONGGI_ESTIMATE ? '서울·경기남부' : group];
  return group && group !== ISLANDS && Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

// extras 글자 → 계산 칸
const EXTRA_KEY = [
  ['gen', /발전기/], ['sector', /섹터/], ['monitor', /모니터/], ['print', /x\s*배너|엑스배너/i],   // "출력물"만으로는 X배너로 보지 않음(아래 vaguePrint)
  ['sticker', /스티커/], ['booth', /실내\s*부스|부스|pop\s*up|팝업/i],
];

/**
 * @param {Object} p
 *  items: [{name, servings}]       메뉴판 이름과 인분
 *  region: 지역·도시 (예: "수원")
 *  serviceHours: 배식 시간(기본 3) / startTime·endTime: 배식 시작·끝 시각(끝 시각이 있으면 길이는 시작~끝으로 계산)
 *  powerAvailable: 전기(220V) 연결 가능 여부 — 모르면 비움(가능으로 계산)
 *  venueStatus: '확정' | '미정' | '허가필요'(손님이 허가가 필요하다고 한 곳) — 모르면 비움
 *  sideBanners: ['좌','우'] 중 원하는 쪽 (상단·중앙은 항상 무료)
 *  extras: [{name, qty}]  발전기 / X배너 / 스티커(1,000장 단위) / 섹터이동 / 모니터 / 실내부스
 *  offMenu: 메뉴판에 없는 요청(있으면)
 *  milkDrinks: 손님이 원한 우유 들어간 음료 이름(서버가 손님 말에서 찾음) — 세트 기본 구성에 없으면 한 단계 위 세트 가격
 */
async function calculateQuote({ milkDrinks = [], items = [], region = "", eventDate = "", startTime = "", endTime = "", serviceHours: hoursIn, powerAvailable, venueStatus, sideBanners, extras = [], offMenu = "", topUpAgreed = false, ownGenerator = false, userTexts = [] }) {
  const data = await getMenuData();
  // 계약 경로에서 메뉴판을 새로 읽지 못해 직전 값·사본으로 동작 중이면(data.commitBlocked) 신규 금액을 확약하지 않고 담당자 확인으로(이슈 #238). 기본 경로에는 이 표시가 없어 아무 영향 없음
  if (data.commitBlocked) return { status: 'menu_unverified', source: data.source, message: '[봇에게] 지금 메뉴판 최신 값을 확인하지 못했어요. 금액을 계산하거나 말하지 말고 "메뉴판을 다시 확인해서 담당자가 금액을 안내드려요"라고 답하세요. 연락처가 있으면 손님이 말한 메뉴·수량을 note에 담아 submit_lead로 접수하세요.' };
  // 배식 시간 길이: 손님이 끝 시각을 말했으면 시작~끝이 우선(10~19시 = 9시간, 자정 넘김 포함), 아니면 말한 길이, 둘 다 없으면 기본 3시간(이슈 #86)
  const spanHours = startTime && endTime ? hoursBetween(startTime, endTime) : 0;
  const serviceHours = spanHours || (Number(hoursIn) > 0 ? Number(hoursIn) : RULES.BASE_HOURS);
  const hoursSaid = !!spanHours || Number(hoursIn) > 0;   // 손님이 길이·끝 시각을 말했는지(아니면 기본 3시간을 적용한 것)
  const serveTime = serveRange(startTime, serviceHours);   // "14:00~17:00" — 시작 시각을 모르면 ''

  // 1) 메뉴 이름 → 메뉴판 단가. 못 찾으면 계산하지 않고 되묻게 함
  const priced = [], unknown = [], extraAsked = [], portionUnconfirmed = [];
  const requests = portionRequests(userTexts, data.menus);
  for (const it of items) {
    const m = findMenu(data, it.name);
    const base = m && baseName(m.name);
    // 보드에만 있는 추가 요청 메뉴: 계산하지 않고 담당자 확인으로(기본 메뉴판 밖 — src/menu/basic-menu.js). 기본 메뉴의 비슷한 이름으로 잘못 잡히지 않게 먼저 봄
    const x = findExtra(data, it.name);
    const fromPortion = requests.has(base) && isPortionLabel(m, it.name);
    if (x && !fromPortion && !data.menus.some((mm) => mm.name === it.name)) { extraAsked.push(x.name); continue; }
    if (!m) { unknown.push({ asked: it.name, candidates: suggest(data, it.name) }); continue; }
    const adjusted = pricePortion(m, requests.get(base));
    if (adjusted.status !== 'ok') { portionUnconfirmed.push(m.name); continue; }
    priced.push({ name: adjusted.name, price: adjusted.price, qty: Number(it.servings) || 0, cat: m.cat, label: m.label, min: m.min, contents: seasonNote(m.note) });
  }
  if (portionUnconfirmed.length) return { status: 'portion_unconfirmed', menus: portionUnconfirmed, message: '[봇에게] 요청하신 제공 개수는 현재 메뉴판의 비례 계산 대상이 아니거나 기준 수량을 넘었거나 원 단위로 나누어지지 않습니다. 임의 단가나 확정 견적을 안내하지 말고 담당자가 구성과 가격을 확인해 드린다고 답하세요. 연락처가 있으면 요청 개수와 메뉴를 note에 담아 접수하세요.' };
  const EXTRA_MSG = (names) => `[봇에게] ${names.join(', ')}은(는) 기본 메뉴판 밖의 추가 요청 메뉴예요. 금액을 말하지 말고 "추가 요청 메뉴라 담당자가 가능 여부와 금액을 확인해서 안내드려요"라고 답하세요. 접수할 때 submit_lead의 note에 "추가 요청 메뉴: ${names.join(', ')}"을 적으세요.`;
  if (extraAsked.length && !priced.length && !unknown.length) {
    return { status: "extra_menu", extraMenus: extraAsked, message: EXTRA_MSG(extraAsked) + ' 다른 메뉴도 함께 원하시면 그 메뉴로 견적을 낼 수 있다고 덧붙이세요.' };
  }
  if (unknown.length) {
    return { status: "unknown_menu", unknown, message: "메뉴가 하나로 정해지지 않았어요. ★후보 중 하나를 임의로 고르지 말고, 후보를 보여 드리며 어떤 것인지 고객에게 먼저 여쭤보세요(크기·종류가 다르면 가격도 달라요). 고객이 고른 뒤 그 메뉴판 이름으로 다시 계산하세요. 후보가 없으면 메뉴판에 없는 메뉴로 안내하세요." };
  }

  // 1-2) 세트 기본 구성에 없는 우유 음료로 바꾸면(12-02 실무 확정): 실속(2종)은 간편(4종), 간편(4종)은 베이직(7종) 1잔 가격. 베이직·클래식은 운영 매니저 확인(금액 그대로 두고 알림)
  //      음료 가짓수·이름은 그대로, 가격만 위 세트 것 — 위 세트 가격도 메뉴판에서
  const SET_UP = { 실속: '간편', 간편: '베이직' };
  const milkUpgrade = [], milkCheck = [];
  for (const p of (Array.isArray(milkDrinks) && milkDrinks.length ? priced : [])) {
    const k = (p.name.match(/^(실속|간편|베이직|클래식)세트/) || [])[1];
    if (!k) continue;
    const base = String(p.contents || '').replace(/\s|\(아이스\)/g, '');
    const want = milkDrinks.map((d) => String(d).replace(/\s|\(아이스\)/g, '')).filter((d) => d && !base.includes(d));
    if (!want.length) continue;
    const up = SET_UP[k] && data.menus.find((m) => m.name.startsWith(SET_UP[k] + '세트'));
    if (up) { milkUpgrade.push({ set: p.name, to: up.name, drinks: want, fromPrice: p.price, price: up.price }); p.price = up.price; }
    else milkCheck.push({ set: p.name, drinks: want });
  }

  // 2) 메뉴별 최소 인분 (간식 등 50 / 식사 100 / 뷔페 200) — 빠른 견적은 자동으로 올리지만, 대화에서는 먼저 여쭤봄
  const short = priced.filter(p => p.qty < p.min);
  if (short.length) {
    return { status: "below_min_servings", items: short.map(p => ({ name: p.name, servings: p.qty, min: p.min })),
      message: "메뉴별 최소 인분보다 적어요. '○○는 최소 ○인분부터 진행할 수 있어요(그보다 적으면 진행이 어려워요)'라고 분명히 알리고, 최소 인분으로 계산해 볼지 고객에게 여쭤보세요. '최소 주문 금액 맞춤'으로 금액을 더해도 최소 인분은 줄지 않으니, 맞춤을 이 수량 그대로 진행하는 방법으로 안내하지 마세요. ★ 손님에게 \"계산이 어렵다\"·\"견적을 내기 어렵다\"고 하지 말고, 이 기준에 못 미치면 행사 진행이 어렵다는 것(운영 기준)을 분명히 말하세요. 손님이 기준을 맞추지 않겠다고 하면 다른 질문·권유·연락처 요청 없이 정중히 마무리하세요." };
  }

  // 3) 기타비용 묶기
  const ex = { gen: 0, print: 0, sticker: 0, sector: 0, monitor: 0, booth: 0 }; const unknownExtras = [];
  let vaguePrint = false;   // 손님이 "출력물 추가"처럼 무엇인지 말하지 않음 — X배너로 넣지 않고 무엇인지 묻게(11-23 실무자 의견)
  for (const e of extras || []) {
    const label = typeof e === 'string' ? e : (e && e.name) || '';
    const qty = typeof e === 'object' && e && Number(e.qty) > 0 ? Number(e.qty) : 1;
    if (/출력물|인쇄물/.test(label) && !/x\s*배너|엑스배너|스티커|현수막/i.test(label)) { vaguePrint = true; continue; }
    const key = (EXTRA_KEY.find(([, re]) => re.test(label)) || [])[0];
    if (!key) { unknownExtras.push(label); continue; }
    ex[key] += qty;
  }
  const group = resolveRegion(data.travel, region);
  const fee = travelFee(data.travel, group);
  const travelEstimated = group === GYEONGGI_ESTIMATE && fee !== null;
  const sides = {}; (Array.isArray(sideBanners) ? sideBanners : []).forEach(k => { if (k === '좌' || k === '우') sides[k] = true; });   // 좌·우는 1장당 출력물 가격 × 차량 대수

  // 4) 빠른 견적과 같은 계산
  const R = calc({
    items: priced, region: group || '', travel: group ? { [group]: fee } : {},
    // 손님이 발전기를 직접 준비하면 전기가 없어도 자가발전기 대여료를 붙이지 않음(사용자 결정 12-01)
    loc: venueStatus || '확정', elecOk: ownGenerator === true || !(powerAvailable === false || ex.gen > 0), hours: Number(serviceHours) || RULES.BASE_HOURS,
    sides, xbannerQty: ex.print, stickerBundles: ex.sticker, sectorQty: ex.sector, monitorQty: ex.monitor, boothQty: ex.booth,
    offMenu: offMenu || (unknownExtras.length ? unknownExtras.join(', ') : ''),
    allowTopUp: topUpAgreed === true,   // 최소 주문 금액 맞춤은 손님이 동의했을 때만 더함(11-26) — 동의 전에는 below_minimum으로 두 가지 방법을 물음
  }, data.fees);

  if (!R.eligible && R.items.length) {   // 음식값이 최소보다 적고 손님 동의가 아직 없음 — 금액을 더하지 않고 먼저 물음
    const w = (n) => Math.round(n).toLocaleString('ko-KR');
    return { status: "below_minimum", items: R.items, foodValue: R.food, minimum: RULES.MIN_FOOD, short: R.minShort,
      message: `[봇에게] 음식값(${w(R.food)}원)이 최소 주문 금액(음식값 ${w(RULES.MIN_FOOD)}원, 부가세 별도, 출장비 따로)보다 ${w(R.minShort)}원 모자라요. 손님 동의 없이 금액을 더하지 말고, 합계·견적 내역도 아직 쓰지 마세요. 이렇게 물어보세요: "최소 주문은 음식값 ${w(RULES.MIN_FOOD)}원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 ${w(R.food)}원이라 ${w(R.minShort)}원이 모자라요. ① 메뉴·수량은 그대로 두고 모자란 ${w(R.minShort)}원을 '최소 주문 금액 맞춤'으로 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?" 손님이 ①에 동의하면 topUpAgreed:true를 넣어 다시 계산하고, ②면 바꾼 메뉴·수량으로 다시 계산하세요. 손님이 답하기 전에는 topUpAgreed를 넣지 마세요. '보정'이라는 말은 쓰지 말 것. ★ 손님에게 "계산이 어렵다"·"견적을 내기 어렵다"고 하지 말고, 이 기준에 못 미치면 행사 진행이 어렵다는 것(운영 기준)을 분명히 말하세요. 손님이 기준을 맞추지 않겠다고 하면 다른 질문·권유·연락처 요청 없이 정중히 마무리하세요.` };
  }
  if (!R.eligible) {   // 메뉴가 없는 경우
    return { status: "below_minimum", items: R.items, foodValue: R.food, minimum: RULES.MIN_FOOD,
      message: `메뉴와 인분을 정해 주시면 계산해 드릴게요. 최소 주문은 음식값 ${RULES.MIN_FOOD.toLocaleString('ko-KR')}원(부가세 별도, 출장비 따로)이에요.` };
  }
  const reasons = R.reasons.slice();
  if (!group) reasons.push("정확한 출장비 반영을 위해 지역(도시)을 확인해야 해요");

  // 5) 혜택 안내 (견적 이력 분석: 100만↑ 일부·150만↑ 대부분 단가 조정, 한 메뉴 300인분↑ 조정 많음)
  const benefits = [];
  // 대표 결정(11-26): 금액은 정가 한 금액으로만. 차량 1대 매출이 내부 기준 이상일 때만 할인 확인 안내 한 줄(기준 금액은 손님에게 말하지 않음 — 이슈 #83), 그 밖의 할인·조정은 먼저 말하지 않음
  if (R.discountable) benefits.push(`"${DISCOUNT_NOTICE}" — 견적 아래에 이 문장 그대로 한 줄 안내. 할인이 된다고 확정하지 말고, 할인 기준 금액·할인율·할인 금액·깎인 금액은 말하지 말 것`);

  // 6) 견적 끝에 한 줄로 붙일 안내 (손님이 말 안 한 조건은 묻지 않고 알려만 줌)
  const notes = [];
  const won0 = (n) => Math.round(n).toLocaleString('ko-KR');
  // 현수막: 아직 위치를 안 물어봤으면(넣지 않음) 한 번 묻게 — 좌·우·X배너는 1장당 가격을 함께 알림
  if (!Array.isArray(sideBanners)) notes.push(`[봇에게] 현수막 위치를 아직 안 물어봤어요 — 상단·중앙 무료, 좌·우 기본 디자인 무료. ${R.sideFree ? '현재 공급가액 기준 좌·우 맞춤도 무료' : `좌·우 맞춤 1장당 ${won0(data.fees.print || 0)}원(좌우 비용 자체를 제외한 공급가액 100만 원 이상이면 무료)`}. X배너는 1장당 ${won0(data.fees.print || 0)}원으로 유료. 희망 위치를 한 번 물어보고 sideBanners를 넣어 다시 계산. 기본 디자인 또는 답이 없으면 []로 계산.`);
  if (Number(serviceHours) && Number(serviceHours) !== RULES.BASE_HOURS && !startTime) notes.push("[봇에게] 배식 시간 길이만 들었어요 — 이 답 맨 끝에 '배식은 몇 시부터 시작할까요?'를 연락처 요청과 함께 꼭 물어보세요(이 문장은 손님에게 그대로 쓰지 말 것)");
  // 배식 시간은 시작만 말하지 말고 시작~끝 범위로(실무자 의견 12-01: "14시"만 받고 14~17시를 다시 짚지 않음)
  if (serveTime) notes.push(`[봇에게] 견적에 배식 시간을 한 줄로 꼭 적으세요: "배식 ${serveTime} (${hoursSaid ? `${serviceHours}시간` : `기본 제공 ${RULES.BASE_HOURS}시간`})" — 시작 시각만 쓰지 말고 이 범위 그대로. submit_lead의 serveTime에도 "${serveTime}"을 넣으세요${hoursSaid ? '' : '. 손님이 끝나는 시각이나 다른 길이를 말하면 그때 그 값으로 다시 계산(임의로 3시간으로 바꾸지 말 것)'}`);
  const sideRows = R.bannerRows.filter(b => b.f === '좌측' || b.f === '우측');
  if (sideRows.length) { const n = sideRows.length * R.trucks; notes.push(`[봇에게] 손님이 고른 좌·우 현수막 ${n}장 — ${R.sideFree ? '100만 원 이상 무료 제공(0원)' : `${won0(R.bannerCost)}원`}. 견적에는 이 금액 그대로 표시. X배너는 별도 유료.`); }
  // X배너가 보통보다 많으면(오타·장난 가능) 계산은 하되 개수를 한 번 확인(11-23 실무자 시험: "100개!"를 그대로 받아 출력물만 200만 원)
  if (ex.print > 5) notes.push(`[봇에게] X배너 ${ex.print}개는 보통보다 많아요 — 견적을 보여 주기 전에 "X배너 ${ex.print}개가 맞으신가요?"라고 한 번 확인하세요. 맞다고 하면 그대로 진행`);
  if (vaguePrint) notes.push("[봇에게] 손님이 '출력물'이라고만 해서 X배너 등을 견적에 넣지 않았어요. 답 첫머리에 '상단·중앙 현수막은 기본으로 들어가요(서비스).'를 먼저 말하고, 출력물 안내 그림 ![푸드트럭 현수막 위치 안내](/images/banners/banner-guide-chat.jpg)을 보여 주고 ① 좌·우 옆면 현수막 따로 제작(요청이 없으면 기본 디자인) ② X배너(트럭 옆에 세우는 배너) ③ 컵홀더 로고 스티커 중 무엇을 원하시는지 물어보세요. 답을 받으면 sideBanners·extras로 다시 계산하세요");
  if (R.trucks > 1 && R.travel) notes.push(`[봇에게] 차량 ${R.trucks}대로 계산했어요 — 출장비 줄은 "출장비(지역, 차량 ${R.trucks}대) — ${Math.round(R.travel).toLocaleString('ko-KR')}원"처럼 대수를 함께 쓰세요`);
  // 최소 주문 금액 맞춤(대표 확정 11-25 B안): 음식값이 60만 원보다 적어 모자란 만큼 더함 — 메뉴를 늘리자고 하지 않음
  if (R.topUp > 0) notes.push(`[봇에게] 음식값(${won0(R.food)}원)이 최소 주문 금액(음식값 ${won0(RULES.MIN_FOOD)}원)보다 적어, 손님이 동의한 대로 모자란 ${won0(R.topUp)}원을 '최소 주문 금액 맞춤'으로 합계에 넣었어요(costs.최소주문맞춤). 견적 내역에 메뉴 줄 바로 아래 "최소 주문 금액 맞춤 — ${won0(R.topUp)}원" 줄로 쓰고, 그 아래 한 줄로 "최소 주문은 음식값 ${won0(RULES.MIN_FOOD)}원부터라, 말씀하신 대로 메뉴·수량은 그대로 두고 모자란 금액만 더했어요."라고 안내하세요. 수량·메뉴를 늘리자고 권하지는 말 것(손님이 원할 때만 다시 계산). '보정'이라는 말은 쓰지 말 것`);
  if (ownGenerator === true) notes.push("[봇에게] 손님이 발전기를 직접 준비해서 자가발전기 대여료 없이 계산했어요(costs.자가발전기 0). 합계 줄을 그대로 보여 주고, 견적 아래에 \"발전기는 직접 준비해 주셔서 대여료는 빠졌어요.\" 한 줄을 쓰세요.");
  if (powerAvailable === undefined && ex.gen === 0 && R.gen === 0) notes.push(`전기(220V) 연결이 안 되는 곳이면 자가발전기 ${Number(data.fees.gen || 0).toLocaleString('ko-KR')}원이 추가돼요`);

  // 날짜를 알면 그날 직영 여유를 보고 응대 깊이를 정함 (손님에게는 말하지 않음)
  const capacity = eventDate ? await capacityCheck(eventDate, priced.map(p => p.name).join(' '), powerAvailable === false || ex.gen > 0) : null;
  const guide = capacityGuide(capacity); if (guide) notes.push(guide);
  // 기본 메뉴와 추가 요청 메뉴를 같이 말한 경우: 기본 메뉴만 계산하고 추가 메뉴는 담당자 확인(견적에 넣지 않음)
  if (extraAsked.length) notes.push(EXTRA_MSG(extraAsked) + ' 이 견적에는 들어가지 않았어요 — 견적 아래에 그 한 줄을 적으세요.');
  for (const u of milkUpgrade) notes.push(`[봇에게] 손님이 ${u.set} 기본 구성에 없는 우유 들어간 음료(${u.drinks.join(', ')})를 원해서, 실무 기준대로 ${u.to} 1잔 가격(${won0(u.price)}원)으로 계산했어요. 세트 줄은 "${u.set} — 우유 음료 변경으로 ${u.to.replace(/\(.*$/, '')} 가격 적용"처럼 쓰고(1잔 ${won0(u.price)}원), └ 구성 줄은 기본 구성 그대로 두고, 그 바로 아래에 "└ 바꿀 음료: ${u.drinks.join(', ')} (담당자 확인 후 확정)" 한 줄을 쓰세요. 견적 아래에 "기본 구성에 없는 우유 들어간 음료로 바꾸시면 한 단계 위 세트 가격이 적용돼요. 바꿀 음료 구성은 담당자가 확인해서 확정해요." 한 줄을 쓰세요. 음료 가짓수는 그대로예요(위 세트처럼 늘지 않음).`);
  for (const c of milkCheck) notes.push(`[봇에게] 손님이 ${c.set} 기본 구성에 없는 우유 들어간 음료(${c.drinks.join(', ')})를 원해요. 이 세트에서 우유 음료로 바꿀 때 가격은 운영 매니저가 확인해서 안내드려요 — 견적은 기본 가격 그대로 보여 주고, 견적 아래에 "${c.drinks.join('·')} 변경 시 가격은 운영 매니저가 확인해서 안내드려요." 한 줄을 쓰세요. "금액은 그대로예요"라고 말하거나 추가 금액을 만들어 말하지 마세요.`);
  // 지역이나 요금이 미정이면 합계에 포함하지 않았음을 알린다.
  const travelPending = fee === null;
  if (travelEstimated) notes.push(`경기권 출장비는 ${won0(fee)}원으로 먼저 계산했어요. 정확한 행사 지역에 따라 달라질 수 있어요.`);
  if (!group) notes.push('[봇에게] 행사 지역을 아직 몰라 출장비가 빠진 금액이에요. 합계 줄 바로 아래에 "출장비는 행사 지역을 알려 주시면 더해 드려요(지금 합계에는 출장비가 없어요)." 한 줄을 쓰세요. 지역을 추측해 넣지 마세요.');
  else if (travelPending) notes.push('[봇에게] 이 지역의 출장비는 담당자 별도 확인이며 예상 합계에 미포함이에요. 0원이나 무료로 안내하지 마세요.');
  const travelSummary = !group ? '출장비는 지역 확인 후 더해져요, ' : travelPending ? '출장비 별도 확인·합계 미포함, ' : travelEstimated ? '경기권 출장비 임시 적용, ' : '';

  // 합계 줄은 여기서 글로 만들어 넘김 — 모델이 total(부가세 포함)을 합계로 쓰거나 범위로 안내하던 일 막기
  const mode = "fixed";   // 대표 결정(11-26): 범위 없이 정가 한 금액만(보드는 fixed면 subtotal을 씀)
  const won = (n) => Math.round(n).toLocaleString('ko-KR');
  return {
    status: "ok", capacity: capacity ? capacity.level : undefined,
    ...(extraAsked.length ? { extraMenus: extraAsked } : {}),
    ...(milkUpgrade.length ? { milkUpgrade } : {}), ...(milkCheck.length ? { milkCheck } : {}),   // 우유 음료 변경(위 세트 가격 적용 / 운영 매니저 확인)
    ...(travelEstimated ? { travelEstimated: true } : {}),
    ...(travelPending ? { travelPending: true } : {}),   // 출장비 미포함(지역 또는 요금 확인 전)
    ...(ownGenerator === true ? { ownGenerator: true } : {}),   // 손님이 발전기 직접 준비(대여료 없음)
    mode,
    large: R.large,
    region: String(region || "").trim() || group || "미정",   // 손님이 말한 지역 그대로(출장비 줄에 씀)
    regionGroup: group || "",                                  // 출장비 요금 묶음(내부용 — 손님에게 쓰지 않음)
    trucks: R.trucks,                                          // 차량 대수 — 일반 견적은 1대 기준(증차는 운영매니저 검토)
    discountable: R.discountable,                              // 차량 1대 매출 기준 할인 검토 대상(담당자 알림에 표시)
    items: R.items.map(i => { const p = priced.find(x => x.name === i.label); return Object.assign({ name: i.label, unitPrice: i.price, servings: i.qty, amount: i.amount, unit: i.cat === '커피음료' ? '잔' : '인분' }, p && p.contents ? { contents: p.contents } : {}); }),
    foodValue: R.food,   // 음식값(메뉴 합계) — 최소 주문 금액 맞춤이 붙었을 때 담당자 문자에 씀
    costs: { 최소주문맞춤: R.topUp, 출장비: R.travel, 자가발전기: R.gen, 추가시간: R.overFee, X배너: R.xb, 스티커: R.stk, 섹터이동: R.sector, 모니터: R.monitor, 실내부스: R.booth, 좌우현수막: R.bannerCost },
    bannerFree: R.sideFree,
    banners: R.bannerRows, sideBannersWanted: (Array.isArray(sideBanners) ? sideBanners : []),
    subtotal: R.subtotal,
    serveTime, serveHours: serviceHours, serveHoursDefault: !hoursSaid,   // 배식 시간 범위(시작 시각을 알 때)·길이·기본 3시간 적용 여부 — 접수 데이터와 맞춤
    summaryLine: `**합계 ${won(R.subtotal)}원** (${travelSummary}확정 전 예상 금액)`,   // 사무실 답(11-20): 첫 견적부터 "확정 전 예상 금액"
    consultReasons: reasons, benefits, notes,
    venueNotice: R.venueNotice,
    venueNoticeEn: R.venueNotice === VENUE_NOTICE_FULL ? VENUE_NOTICE_EN_FULL : VENUE_NOTICE_EN_SHORT,   // 외국어 대화용(정해 둔 영어 문구)
    unknownExtras,
    priceSource: data.source === 'live' ? '보드 견적 메뉴판(실시간)' : '메뉴판 사본',
    note: "합계 줄은 summaryLine을 그대로 쓰세요(숫자를 바꾸지 말 것. 외국어 대화면 숫자는 두고 말만 그 언어로). 금액은 정가 한 금액만 — '약 ○~○원' 같은 범위나 '최대 10%' 이야기를 하지 마세요. 할인은 benefits에 있을 때만 그 문장대로 안내하고, 깎인 금액을 계산해 말하지 마세요. 합계 줄에 '부가세 별도'를 덧붙이지 마세요(손님이 부가세를 물을 때만 답함). 부가세 포함 금액은 계산해서 말하지 마세요. 빠른 견적과 같은 계산입니다.",
  };
}

module.exports = { calculateQuote, resolveRegion, travelFee, REGION_KEYWORDS };
