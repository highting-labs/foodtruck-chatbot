// src/inquiry/inquiry.js — 문의 유형 판정과 유형별 상담 재료(이슈 #80·#81·#82)
// 케이터링 메뉴판·가격 도구는 케이터링 문의에만 준다. 그 밖의 유형은 서버가 요청에서 아예 빼서 케이터링 견적으로 돌아갈 수 없게 한다.
// 가격·요금은 실무가 확정한 기업 렌탈 비용(WRAP_RENTAL)만 둔다. 일반판매·밥차의 비용은 정해진 것이 없어 담당자 확인으로만 연결.

const { PHONE_TEXT } = require('../config/company-contact.js');
const { popupBrochure } = require('./popup-contacts.js');
const TYPES = ['catering', 'meal', 'sales', 'rental_event', 'rental_personal', 'vehicle_trade', 'vehicle_build'];
const LABEL = {
  catering: '케이터링', meal: '밥차', sales: '일반판매(방문객 직접 구매)', rental_event: '행사·기업 목적 차량 렌탈',
  rental_personal: '개인 판매·창업·체험 목적 렌탈', vehicle_trade: '차량 구매·판매', vehicle_build: '차량 제작·특장',
};
const CLOSED = ['rental_personal', 'vehicle_trade', 'vehicle_build'];   // 진행하지 않는 범위 — 견적·접수로 끌지 않고 정중히 마무리
const COLLECT = ['meal', 'sales', 'rental_event'];                      // 정보를 모아 담당자 상담 접수로 마무리

// 케이터링이 아닐 수 있다는 단서 — 이 말이 한 번도 없으면 분류 호출 없이 케이터링으로 봄(기존 흐름·비용 그대로)
const CUE = /일반\s?판매|팔\s?(푸드트럭|트럭|차|려|고|거|건|기|수\s?있|아|메뉴|음식|간식)|팔아|팝니다|판다|판매\s?(행사|부스|참여|입점|하고|하려|할\s|가능)|입점|방문객|관람객|유동\s?인구|직접\s?(구매|사\s?먹|사서|판매|팔)|셀러|플리\s?마켓|야시장|렌탈|렌트|대여|임대|빌리|빌려|차량만|트럭만|차만|창업|노점|장사|체험|매입|매매|중고|푸드트럭\s?(구매|구입|판매|가격|제작)|트럭\s?(구매|구입|사고|팔고)|차량\s?(구매|구입|판매|제작)|사고\s?싶|팔고\s?싶|(?:트럭|차량|차)(?:(?!스티커|현수막|배너|출력물|로고)[^\n.?!]){0,8}?(?:제작|만들)|특장|개조|밥차|\b(rent|rental|lease|buy a truck|purchase a truck|sell|vendor|booth)\b/i;
// 이미 정해진 유형을 다시 판정해 볼 단서(목적을 바꾸는 말)
const SWITCH = /케이터링|말고|아니고|아니라|대신|사실은|다시\s?문의|다른\s?문의|무료로\s?(제공|나눠)|나눠\s?(주|드)|\b(instead|actually|catering)\b/i;

// ↑ "제작"은 차량 제작일 때만 단서(v8 TC-08: "컵홀더 스티커 제작 가능해요?"가 차량 제작 단서에 걸려 목적 질문 → 이후 답이 모두 담당자 확인)
const hasCue = (texts) => (texts || []).some((t) => CUE.test(String(t || '')));

// 출력물(스티커·현수막·X배너) 확정 정책 — 목적이 아직 모호해도 안내함(v8 TC-08). 금액은 보드 기타비용 값(출력물 1장·스티커 1,000장)만, 없으면 금액 줄을 뺌.
// 좌·우 맞춤 현수막 무료는 케이터링 견적 기준이라 그렇게 밝힘. 판매·렌탈 상담에서는 이 금액을 쓰지 않음(COMMON)
const PRINT_ASK = /스티커|현수막|배너|출력물|sticker|banner/i;
function printPolicy(fees, lang = 'ko') {
  const f = fees || {}, won = (v) => (Number(v) > 0 ? Number(v).toLocaleString('ko-KR') : null);
  const stk = won(f.sticker), prt = won(f.print);
  if (lang === 'en') return ['Our standard print options:',
    `- Cup-holder logo stickers: in units of 1,000${stk ? ` (KRW ${stk} per 1,000)` : ''}, about 1 week to produce. Leftover stickers can be handed over on request.`,
    ...(prt ? [`- X-banner: KRW ${prt} each`] : []),
    '- Top and center truck banners are included. Custom side banners are free for catering quotes of KRW 1,000,000 or more (supply value).'].join('\n');
  return ['출력물은 이렇게 안내드려요.',
    `- 컵홀더 로고 스티커: 1,000장 단위${stk ? ` ${stk}원` : ''}, 제작 기간 약 1주일이에요. 행사 후 남은 스티커는 요청하시면 전달해 드릴 수 있어요.`,
    ...(prt ? [`- X배너: 1장당 ${prt}원`] : []),
    '- 상단·중앙 현수막은 기본(서비스)이고, 좌·우 맞춤 현수막은 케이터링 견적 공급가액 100만 원 이상이면 무료예요.'].join('\n');
}

// 화면이 돌려준 상태 중 견적 상태·물은 조건(허용된 값만). 상태가 없으면 빈 객체
const QUOTE_STATES = ['ok', 'wait', 'below_minimum', 'below_min_servings', 'unknown_menu', 'drink_basis_unconfirmed', 'portion_unconfirmed'];
const CONDITIONS = ['행사 날짜', '행사 장소 정확한 주소', '배식 시작 시각(기본 제공 3시간)', '전기(220V) 연결 가능 여부'];
function cleanState(state) {
  if (!state || typeof state !== 'object') return {};
  const out = {};
  if (QUOTE_STATES.includes(state.quote)) out.quote = state.quote;
  if (Array.isArray(state.asked)) out.asked = state.asked.filter((a) => CONDITIONS.includes(a));
  if (Array.isArray(state.followupReceipts)) {
    const receipts = state.followupReceipts.slice(-100).filter((r) => r && typeof r.key === 'string' && /^[a-f0-9]{32}$/.test(r.key));
    // 채널 상태: 'ok'·'fail'·'skip'(설정 없음). 예전 기록의 true/false는 ok/fail로(GPT 검수 #235)
    const ch = (v) => (v === true || v === 'ok' ? 'ok' : v === 'skip' ? 'skip' : 'fail');
    if (receipts.length) out.followupReceipts = receipts.map(({ key, alert, sheet, board }) => ({
      key, alert: ch(alert), sheet: ch(sheet), board: ch(board),
    }));
  }
  // 마지막으로 '전달에 성공한' 정규화 상담 상태(PR #126 코드 검수) — 정해진 칸만, 글자 수 제한·줄바꿈 제거
  if (state.snap && typeof state.snap === 'object') {
    const s = {};
    for (const k of ['type', 'menu', 'date', 'time', 'place', 'power', 'gas', 'banner', 'drink', 'total', 'slots', 'contact', 'topics']) if (typeof state.snap[k] === 'string') s[k] = state.snap[k].replace(/[\r\n<>]+/g, '').slice(0, k === 'menu' ? 1000 : 300);
    if (['기본', '좌', '우', '우,좌', '좌,우'].includes(state.snap.sides)) s.sides = state.snap.sides;
    if (typeof state.snap.quoteKey === 'string' && /^[a-f0-9]{32}$/.test(state.snap.quoteKey)) s.quoteKey = state.snap.quoteKey;
    if (typeof state.snap.requestKey === 'string' && /^[a-f0-9]{32}$/.test(state.snap.requestKey)) s.requestKey = state.snap.requestKey;
    if (state.snap.cancelRequested === 'yes') s.cancelRequested = 'yes';
    if (state.snap.proceed === 'yes') s.proceed = 'yes';
    if (Object.keys(s).length) out.snap = s;
  }
  // 조건별로 서버가 물으라고 한 횟수(사용자 결정 12-01: 2번 물어도 답이 없으면 미정으로 넘김)
  if (state.askN && typeof state.askN === 'object') {
    const n = {};
    for (const k of CONDITIONS) { const v = Number(state.askN[k]); if (Number.isInteger(v) && v > 0 && v < 10) n[k] = v; }
    if (Object.keys(n).length) out.askN = n;
  }
  // 최근 유효 견적의 행사 조건(이슈 #113): 변경 접수에 계산이 없어도 전기·현수막·시작 시각을 이어 쓰려고. 정해진 값만 받음
  const c = state.cond;
  if (c && typeof c === 'object') {
    const cond = {};
    if (['yes', 'no', 'unknown'].includes(c.power)) cond.power = c.power;
    if (Array.isArray(c.sides) && c.sides.length <= 2 && c.sides.every((s) => s === '좌' || s === '우')) cond.sides = [...new Set(c.sides)];
    if (typeof c.start === 'string' && /^([01]\d|2[0-4]):[0-5]\d$/.test(c.start)) cond.start = c.start;
    if (typeof c.range === 'string' && /^(?:[01]\d|2[0-4]):[0-5]\d~(?:[01]\d|2[0-4]):[0-5]\d$/.test(c.range) && c.range.startsWith(cond.start + '~')) cond.range = c.range;
    if (c.noRegion === true) cond.noRegion = true;
    // 직전 유효 견적의 옵션 — 정해진 이름(X배너·스티커·섹터이동·모니터·실내부스)과 1~999 수량만
    if (Array.isArray(c.extras)) { const ex = c.extras.filter((e) => e && /^(X배너|x배너|엑스배너|스티커|컵홀더\s?스티커|섹터이동|섹터 이동|모니터|실내부스|실내 부스)$/i.test(String(e.name || '').trim()) && Number.isInteger(Number(e.qty)) && Number(e.qty) > 0 && Number(e.qty) < 1000).slice(0, 6).map((e) => ({ name: String(e.name).trim(), qty: Number(e.qty) })); if (ex.length) cond.extras = ex; }
    if (typeof c.drink === 'string' && c.drink.trim()) cond.drink = c.drink.replace(/[\r\n<>]+/g, ' ').trim().slice(0, 200);   // 직전에 전달한 음료 구성(자동 변경 접수에 이어 씀)
    if (typeof c.date === 'string' && /^20\d{2}-[01]\d-[0-3]\d$/.test(c.date)) cond.date = c.date;   // 최근 유효 견적의 행사 날짜(자동 전달 알림에 날짜가 빠지지 않게)   // 최근 유효 견적이 행사 지역 없이(출장비 빠짐) 계산됨 — 지역을 받으면 다시 계산하게(이슈 #121)
    // 직전 유효 견적의 명세(5차 검수 #113) — 화면이 돌려준 값이라 모양·계산이 맞는 것만(금액 = 단가 × 수량, 합계 = 항목 + 비용)
    const int = (v, max) => Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= max;
    const COST_KEYS = ['최소주문맞춤', '출장비', '자가발전기', '추가시간', 'X배너', '스티커', '섹터이동', '모니터', '실내부스', '좌우현수막'];
    if (Array.isArray(c.items) && c.items.length && c.items.length <= 10 && int(c.sub, 1e9)
      && c.items.every((i) => i && typeof i.name === 'string' && i.name.trim() && i.name.length <= 60 && !/[\r\n<>]/.test(i.name) && int(i.unitPrice, 1e7) && int(i.servings, 1e5) && int(i.amount, 1e9) && Number(i.amount) === Number(i.unitPrice) * Number(i.servings))) {
      const costs = {};
      if (c.costs && typeof c.costs === 'object') for (const k of COST_KEYS) if (int(c.costs[k], 1e8) && Number(c.costs[k]) > 0) costs[k] = Number(c.costs[k]);
      const sum = c.items.reduce((s, i) => s + Number(i.amount), 0) + Object.values(costs).reduce((s, v) => s + v, 0);
      if (sum === Number(c.sub)) {
        cond.items = c.items.map((i) => ({ name: i.name.trim(), unitPrice: Number(i.unitPrice), servings: Number(i.servings), amount: Number(i.amount),
          ...(['잔', '인분'].includes(i.unit) ? { unit: i.unit } : {}) }));
        cond.costs = costs; cond.sub = Number(c.sub);
        if (c.bannerFree === true && cond.sides?.length && !costs.좌우현수막) cond.bannerFree = true;
        if (typeof c.rg === 'string' && c.rg.length <= 20 && !/[\r\n<>]/.test(c.rg)) cond.rg = c.rg;
        if (typeof c.region === 'string' && c.region.length <= 80 && !/[\r\n<>]/.test(c.region)) cond.region = c.region;
        if (int(c.trucks, 20) && Number(c.trucks) >= 1) cond.trucks = Number(c.trucks);
      }
    }
    if (Object.keys(cond).length) out.cond = cond;
  }
  // 접수 뒤 비교로만 보여 준 견적의 계산 입력(#113 v10 TC-04) — 서버 봉인(state-trust openCompare)이 맞을 때만 씀. 여기서는 모양·크기만
  const m = state.cmp;
  if (m && typeof m === 'object' && m.in && typeof m.in === 'object' && !Array.isArray(m.in) && JSON.stringify(m.in).length <= 4000
    && (m.base == null || (typeof m.base === 'string' && /^[a-f0-9]{32}$/.test(m.base))) && m.seal && typeof m.seal === 'object') {
    out.cmp = { in: m.in, base: m.base || null, seal: m.seal };
  } else if (m !== undefined && m !== null) out.cmp = { bad: true };   // 모양이 틀린 비교 입력(봉인 빠짐 등)도 버리지 않고 '확인 불가'로 — 진행 요청이면 보류(GPT 재검수 #255)
  return out;
}

/** 화면이 돌려준 상태에서 유형만 꺼냄(허용 목록 밖이면 버림) */
function stateType(state) {
  const t = state && typeof state === 'object' ? state.type : null;
  return TYPES.includes(t) || t === 'unclear' ? t : null;
}

/** 이번 턴에 분류 호출이 필요한지: { need, keep } — keep은 호출 없이 쓸 유형 */
// 손님이 케이터링 견적을 분명히 달라고 한 말("케이터링 견적도 주세요", "베이직 커피세트 300잔으로 견적") — 분류 모델이 앞 대화의 일반판매에 끌려가지 않게 규칙으로 정함
// "케이터링 말고"·"케이터링 아니고"처럼 부정하는 말은 제외
const CATERING_ASK = (s) => { s = String(s || ''); if (/케이터링\s?(은|는)?\s?(말고|아니|빼고|대신)/.test(s)) return false;
  return (/케이터링/.test(s) && /견적|세트|잔|인분|주문|해\s?주세요|할게요|으로/.test(s)) || (/(실속|간편|베이직|클래식)\s?(커피)?\s?세트/.test(s) && /\d+\s?(잔|인분)|견적/.test(s)); };

// 목적이 "행사 참석자(학생·직원·손님 등)에게 음식을 제공"이면 대여·렌탈·섭외라는 말을 써도 케이터링(2차 실무 검수 TC-01: "푸드트럭 대여해서 학생들에게 간식을 제공" → 렌탈로 오분류)
// 자체 상품(저희 제품·브랜드 상품)을 나눠 주는 경우, 방문객 판매·장사 목적은 제외
const FOOD = /간식|음식|식사|먹거리|커피|음료|츄러스|핫도그|떡볶이|분식|밥|도시락|디저트|메뉴/;
const SERVE = /(학생|아이|어린이|직원|임직원|사원|참석자|참가자|손님|하객|선수|주민|관객|조합원|회원|교직원|봉사자|스태프)[^.?!\n]{0,20}(제공|대접|나눠|드리|먹이|돌리|쏘)|(제공|대접)하려|무료로\s?(제공|나눠)/;
// 밥차라고 분명히 말한 문의, "차량만·트럭만·차만 대여"처럼 차량만 빌리려는 문의는 규칙으로 정하지 않고 분류(또는 목적 확인)로 넘김(리뷰 #107-3)
const CATERING_PURPOSE = (s) => { s = String(s || ''); return FOOD.test(s) && SERVE.test(s) && !/판매|팔|구매|사\s?먹|장사|창업|수익|저희\s?(제품|상품)|자체\s?(제품|상품)|브랜드\s?(제품|상품)|밥차|(차량|트럭|차)\s?만/.test(s); };

// 기업이 자체 상품을 홍보·판매하려는 팝업 문의는 기업 팝업·렌탈(12-02 챗봇 강화 확정 정책). 실제 문의: "팝업트럭 관련 견적 … 자사 제품을 판매하는 데 하루당 견적"
// — '팝업'이 단서 목록에 없어 분류 없이 케이터링 견적(최소 음식값)으로 가던 일. 참석자에게 음식을 제공하는 목적(CATERING_PURPOSE)은 케이터링 그대로
// "저희 상품"만으로는 개인 장사일 수 있어 정하지 않음(목적 확인 흐름 그대로) — 회사·브랜드 제품임이 드러날 때만
const OWN_GOODS = /(자사|당사|기업|회사|브랜드)\s?(?:의\s?)?(제품|상품|굿즈|신제품|신상품)/;
const POPUP_RENTAL = (s) => { s = String(s || ''); if (CATERING_PURPOSE(s)) return false;
  return (/팝업|pop-?up/i.test(s) && /판매|팔|홍보|프로모션|렌탈|렌트|대여|빌리|빌려|하루당|1일당|일당/.test(s)) || (OWN_GOODS.test(s) && /판매|팔|홍보|프로모션/.test(s)) || WRAP_RENTAL_ASK(s) || EVENT_VEHICLE_RENTAL(s); };
// 기업·행사 렌탈의 랩핑·브랜딩·스탠바이미 문의(사례 사진 포함)는 기업 렌탈 — 분류 모델이 '랩핑'을 개조로 보고 차량 제작(vehicle_build)으로 거절하던 일(#257 실제 모델 S2, 2회 중 1회)
// 기업·기관·행사 목적이 말에 드러날 때만(GPT 검수 57376f8): 개인 장사·창업·상시 판매 목적이면 규칙으로 정하지 않음(개인 렌탈 거절 그대로),
// 목적이 안 보이는 렌탈("스탠바이미 렌탈 가능해요?")도 기존 목적 확인 흐름, 제작·개조·특장·매매를 함께 말하면 분류로 넘김(차량 제작·매매 거절 그대로)
const ORG_PURPOSE = /기업|회사|브랜드|기관|공공|학교|대학|관공서|행사|프로모션|홍보|팝업|론칭|런칭|캠페인|축제|박람회|전시회|협찬/;
const PERSONAL_PURPOSE = /개인|창업|장사|노점|상시|부업|수익|직접\s?(?:운영|판매|팔)|제가\s?(?:운영|팔|판매)/;
function WRAP_RENTAL_ASK(s) { s = String(s || '');
  return /렌탈|렌트|대여|빌리|빌려/.test(s) && /랩핑|래핑|브랜딩|스탠바이\s?미/.test(s) && ORG_PURPOSE.test(s)
    && !PERSONAL_PURPOSE.test(s) && !/제작|개조|특장|만들|구매|구입|매매|중고/.test(s); }

// 기업·브랜드·회사 행사에 차량을 빌리거나, 행사에 차량만 빌린다는 말은 목적이 분명함.
function EVENT_VEHICLE_RENTAL(s) {
  if (PERSONAL_PURPOSE.test(s) || /판매|매매|\b(?:sell|selling|sales|start(?:ing)? a business)\b/i.test(s)) return false;
  // 제작·개조·구매가 섞이거나 렌탈을 부정하면 정하지 않음(WRAP_RENTAL_ASK와 같은 제외, 독립 검수)
  if (/제작|개조|특장|만들|구매|구입|매매|중고/.test(s)) return false;
  if (/(?:렌탈|렌트|대여)(?:은|는|이|가)?\s*(?:말고|아니)|\bnot (?:rent|renting|lease)\b/i.test(s)) return false;
  // 음식·음료를 내겠다는 말이 같이 있으면 케이터링일 수 있어 기존 목적 확인 흐름(독립 검수 A)
  if (/\d+\s*(?:잔|인분|명)|커피|음식|음료|간식|식사|제공|대접/.test(s)) return false;
  const ko = s.match(/(?:트럭|차량)\s*(만)?\s*(?:을|를)?\s*(?:렌탈|렌트|대여|빌리|빌려|빌릴)/);
  // 기업·브랜드·회사 행사일 때만(개인 행사 "결혼식 행사에 트럭만"은 기존 흐름 — 독립 검수 B)
  if (ko && /(?:기업|브랜드|회사)(?:의)?\s*(?:행사|이벤트|프로모션)/.test(s)) return true;
  const en = s.match(/\b(?:rent|lease)\s+(?:(only|just)\s+)?(?:(?:the|a)\s+)?(?:food[ -]?)?(?:truck|vehicle)\b(?:\s+(only))?/i);
  return !!en && /\b(?:corporate|company|brand)\s+(?:events?|promotions?)\b/i.test(s);   // 기업·브랜드 행사일 때만(한국어와 같게)
}

function plan(userTexts, state) {
  const last = String(userTexts[userTexts.length - 1] || '');
  const cur = stateType(state);
  if (!cur && CATERING_PURPOSE(last) && !(userTexts.length > 1 && hasCue(userTexts.slice(0, -1)))) return { need: false, keep: 'catering', rule: 'catering_purpose' };
  if (cur !== 'catering' && (cur || hasCue(userTexts)) && CATERING_ASK(last)) return { need: false, keep: 'catering', rule: 'catering_ask' };   // 상태가 없는 화면(대화 전체로 다시 판정)에도 같은 규칙
  if ((!cur || cur === 'unclear' || cur === 'sales') && POPUP_RENTAL(last)) return { need: false, keep: 'rental_event', rule: 'popup_rental' };
  if (cur && cur !== 'unclear') {
    const again = cur === 'catering' ? CUE.test(last) : (SWITCH.test(last) || (CLOSED.includes(cur) && CUE.test(last)));
    return again ? { need: true, keep: cur } : { need: false, keep: cur };
  }
  if (cur === 'unclear') return { need: true, keep: 'unclear' };
  return hasCue(userTexts) ? { need: true, keep: null } : { need: false, keep: 'catering' };
}

const CLASSIFY_SYSTEM = `당신은 푸드트럭 회사 상담 대화를 문의 유형으로 나누는 분류기입니다. 손님 말만 보고 아래 코드 중 하나를 고릅니다. 답은 "TYPE: 코드" 한 줄만 씁니다.

★ 판단 기준은 단어가 아니라 목적입니다. "대여"·"렌탈"·"섭외"·"빌리다"라는 말을 써도, 주최 측이 행사 참석자(학생·직원·손님 등)에게 음식을 먹게 해 주려는 것이면 catering입니다(예: "푸드트럭 대여해서 학생들에게 간식을 제공하려고요" → catering).

catering — 회사·학교·기관이 비용을 내고 행사 참석자에게 음식을 무료로 나눠 주는 케이터링(커피차·간식차 포함). 메뉴·인분·견적을 묻는 보통의 문의.
meal — 밥차(식사를 대량으로 제공하는 밥차 문의). ★ 손님이 "밥차"라고 분명히 말하면 음식 제공 목적이어도 meal입니다(예: "밥차 대여해서 스태프에게 식사 제공" → meal).
sales — 일반판매: 축제·행사장에 푸드트럭이 입점해 방문객이 각자 돈을 내고 직접 사 먹는 방식. 주최 측이 트럭을 불러 판매를 맡기는 문의.
rental_event — 기업·브랜드 홍보, 프로모션, 팝업, 행사를 위해 푸드트럭(차량)을 빌리는 문의. 자체 상품을 나눠 주거나 판매하더라도 기업·브랜드·행사 목적이면 여기.
rental_personal — 개인이 창업·장사·노점·체험을 하려고, 또는 본인 땅·가게 앞에서 상시 판매하려고 차량을 빌리려는 문의.
vehicle_trade — 푸드트럭 차량을 사거나 팔려는 문의(중고 매매 포함).
vehicle_build — 푸드트럭 제작·특장·개조 문의.
unclear — 위 중 어느 것인지 정하기 어려움. ★ "차량만·트럭만·차만 대여"처럼 차량만 빌리려는 말이 있고 누가 어떤 목적으로 운영할지 불분명하면 unclear입니다. 예: "차만 빌려서 우리 상품을 팔고 싶다"처럼 기업·행사 목적인지 개인 장사인지 알 수 없을 때, 장기 대여만 말하고 목적이 없을 때.

규칙:
- 대화 전체에서 손님의 목적을 봅니다. 날짜·장소·시간·전기 같은 정보만 더해진 말로는 유형을 바꾸지 않습니다.
- 손님이 목적을 분명히 바꿨을 때만(예: "판매 말고 케이터링으로 할게요") 새 유형으로 고릅니다.
- 자체 상품을 판매한다는 말만으로 개인 창업이나 판매대행으로 단정하지 않습니다. 목적이 안 보이면 unclear.
- 방문객이 직접 사 먹는 방식이면 인원·메뉴가 나와도 catering이 아니라 sales입니다.`;

/** 분류 호출 본문(모델에 그대로 보냄). 손님 말만 차례대로 붙임 */
function classifyRequest(model, messages) {
  const lines = messages.map((m) => `${m.role === 'user' ? '손님' : '챗봇'}: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, m.role === 'user' ? 600 : 160)}`);
  return { model, max_tokens: 2048, system: CLASSIFY_SYSTEM, messages: [{ role: 'user', content: `아래 대화의 문의 유형을 고르세요.\n\n${lines.slice(-24).join('\n')}` }] };
}
/** 분류 답에서 유형 코드 읽기 — 못 읽으면 null */
function parseType(text) {
  const m = String(text || '').match(/TYPE:\s*([a-z_]+)/i) || String(text || '').match(/\b(catering|meal|sales|rental_event|rental_personal|vehicle_trade|vehicle_build|unclear)\b/i);
  const t = m ? m[1].toLowerCase() : null;
  return TYPES.includes(t) || t === 'unclear' ? t : null;
}

// ── 유형별로 모을 정보(담당자가 상담을 이어가는 데 필요한 것). 가격·조건은 여기서 정하지 않음 ──
const SLOTS = {
  sales: [
    ['date', '행사 일자'], ['place', '행사 장소'], ['hours', '운영 시간'], ['trucks', '희망 트럭 대수와 메뉴 유형·규모'],
    ['power', '전기 지원 가능 여부'], ['visitors', '예상 방문객 규모'], ['overview', '행사 성격·개요(어떤 행사인지)'], ['layout', '트럭 배치 공간(위치·공간 크기) 또는 레이아웃'],
  ],
  rental_event: [['purpose', '렌탈 목적(브랜드·행사 내용)'], ['period', '일자·기간'], ['place', '장소'], ['product', '판매·홍보할 제품'], ['equipment', '필요한 집기·설비']],
  meal: [['date', '행사 일자'], ['place', '장소'], ['headcount', '식사 인원'], ['hours', '식사 시간']],
};
const slotLabels = (type) => (SLOTS[type] || []).map(([, l]) => l);
/** 모델이 넘긴 정보에서 아직 없는 칸 */
function missingSlots(type, got) {
  const g = got && typeof got === 'object' ? got : {};
  // 행사 개요 칸에 방문객 수만 들어온 것은 채운 것으로 보지 않음(2차 실무 검수: 방문객 1,000명만으로 개요 완료 처리). 손님이 모른다고 한 칸은 "미정"으로 채움
  const filled = (k) => { const v = String(g[k] || '').trim(); if (!v) return false; if (k === 'overview') return v.replace(/예상|방문객|관람객|인원|약|정도|규모|명|\d|[,.~\s()·]/g, '').length >= 2; return true; };
  return (SLOTS[type] || []).filter(([k]) => !filled(k)).map(([, l]) => l);
}
/** 담당자 알림·기록에 쓸 줄 */
function slotLines(type, got) {
  const g = got && typeof got === 'object' ? got : {};
  return (SLOTS[type] || []).map(([k, l]) => `${l}: ${String(g[k] || '').trim() || '미확인'}`);
}

/** 유형별 도구: 가격 도구(calculate_quote)는 넣지 않는다 */
function inquiryTools(type, submitLeadTool) {
  const props = {};
  (SLOTS[type] || []).forEach(([k, l]) => { props[k] = { type: 'string', description: `${l} — 손님이 말한 그대로. 아직 안 물었으면 비움, 물었는데 손님이 모른다·미정이라고 하면 "미정". 트럭 대수는 "3대 희망"처럼 희망으로 적음${k === 'overview' ? '. 방문객 수는 visitors 칸에 — 여기에는 행사가 어떤 행사인지(축제 성격·주최·프로그램)만' : ''}` }; });
  return [
    { name: 'note_inquiry', description: '손님에게서 지금까지 들은 상담 정보를 모두 넘긴다(이번 말뿐 아니라 앞 대화에서 들은 것도 다시). 답하기 전에 매번 부른다. 결과로 아직 없는 정보와 다음에 할 일이 온다.',
      input_schema: { type: 'object', properties: props } },
    submitLeadTool,
  ];
}

const COMMON = `당신은 푸드트럭하우스 상담 챗봇입니다. 정중하고 짧게 답합니다(폰 한 화면 안, 문단 2~3개 이내).
- 이 대화는 케이터링 견적 상담이 아닙니다. ★ 케이터링 메뉴판·세트 이름·단가·인분별 금액·"합계"를 말하지 않습니다. 가격·요금·수수료·입점비·렌탈비는 아래 유형 안내에 적힌 금액 말고는 정해진 것이 없으므로 숫자를 지어내지 않고 "담당자가 확인해서 안내드려요"라고만 답합니다.
- ★ 출력물(현수막·X배너·컵홀더 스티커)을 물어도 케이터링 견적 기준(공급가액 100만 원 이상 현수막 무료, 케이터링 출력물·스티커 단가)을 이 상담에 적용하지 않습니다. 필요한 출력물을 받아 두고 "제작 가능 여부와 비용은 담당자가 확인해서 안내드려요"라고 답합니다(v8 TC-08). 단, 행사·기업 렌탈의 차량 브랜딩 현수막 제작 기한은 아래 유형 안내(차량 브랜딩 방식)대로 안내합니다(비용은 그대로 담당자 확인).
- 손님이 말한 예상 방문객 수를 메뉴별 주문 수량·인분으로 바꿔 계산하지 않습니다.
- ★ 요일은 쓰지 않습니다(날짜만). 요일을 계산해 덧붙이다 틀리는 일이 있었습니다.
- 이미 들은 정보는 다시 묻지 않습니다. 한 번에 묻는 것은 아직 없는 것만, 많아도 세 가지까지. ★ 한 답 안에서 같은 것(예: 날짜)을 두 번 묻지 않습니다.
- 손님이 모른다·미정이라고 한 정보는 "미정"으로 받고 다시 묻지 않습니다. 성함·회사(브랜드)명·주소 같은 부가 정보도 한 번만 묻고, 답이 없으면 다시 묻지 않습니다.
- ★ "제가 임의로 말씀드릴 수 없어요"·"정해진 기준이 없어서"처럼 챗봇 사정을 말하지 않습니다. 대신 실제 서비스 조건으로 설명합니다(예: "비용은 일정·규모·장소에 따라 달라져서 담당자가 조건을 확인한 뒤 안내드려요").
- 이미 접수된 손님에게는 앞서 받은 행사 정보를 다시 나열하지 않습니다. 손님이 묻는 것(예: 비용)에만 답하고, 바뀐 내용이 있으면 바뀐 것만 짧게 확인합니다.
- ★ 연락처를 받아 submit_lead로 접수하기 전에는 "접수했어요"·"접수해 두었어요"라고 말하지 않습니다("확인했어요"·"정리했어요"로). 접수 표시는 서버가 붙입니다.
- 가능 여부·차량 배정·날짜 확정을 약속하지 않습니다. "담당자가 검토 후 연락드려요"로 안내합니다.
- 내부 도구 이름, 분류 이름(코드)은 손님에게 말하지 않습니다. 대표번호는 손님이 전화를 원할 때만 ${PHONE_TEXT}.
- 손님이 영어 등 외국어로 말하면 그 언어로 답합니다.
- 답하기 전에 note_inquiry로 지금까지 들은 정보를 전부 넘기고, 결과의 안내(아직 없는 정보·다음 할 일)대로 답합니다.
- 연락처(전화번호 또는 이메일)를 받으면 submit_lead로 접수합니다. 성함을 모르면 contactName은 "미기재". note에는 손님이 말한 특이사항만 적습니다(상담 정보는 서버가 붙임). 접수한 뒤에는 "담당자가 검토 후 연락드릴게요"로 마무리합니다.`;

// 기업 렌탈 비용·문의 기한(12-02 실무 확정 — 챗대화 수정.xlsx J199~J202, 이슈 #135. 12-16 사용자 확정으로 성수기·비수기·출장비 갱신, #269).
// 렌탈은 계산하지 않고 안내만 해서 보드 견적 메뉴판(케이터링용)에 없고 여기 한 곳에만 둔다 — docs/policies/README.md
// 렌탈비·랩핑비는 차량 1대 1일 기준. 여러 날·여러 대 합계는 챗봇이 계산하지 않음(담당자 견적)
const WRAP_RENTAL = { offPeak: '600,000원', peak: '1,000,000원', offPeakMonths: '1~2월·6~8월', peakMonths: '3~5월·9~12월',
  wrap: '3,500,000원', travel: '100,000~300,000원', longDays: 5, leadWeeks: 2, bannerLeadDays: 2 };   // bannerLeadDays: 현수막 브랜딩 제작 가능 기한(12/8 시트 M26·M39, 12-14 확정 #267)
// 랩핑 비용을 안내한 답에 문의 기한이 빠졌으면 서버가 한 줄 붙임(모델이 첫 답에서 빠뜨림 — 테스터 G22-rental 1턴)
// 2주 전 연락은 랩핑할 때만(12-02 실무 확정). 랩핑 없는 렌탈 안내에는 붙이지 않음
const RENTAL_LEAD_LINE = {
  ko: `랩핑을 하시려면 최소 ${WRAP_RENTAL.leadWeeks}주 전에 연락 주셔야 해요.`,
  en: `If you want the truck wrapped, please contact us at least ${WRAP_RENTAL.leadWeeks} weeks before the event.`,
};
function withRentalLeadTime(reply, type, lang) {
  const r = String(reply || '');
  if (type !== 'rental_event' || !/3,500,000\s?(원|KRW|won)/i.test(r) || /\d\s?주\s?(전|이상)|\d+\s?weeks?/i.test(r)) return r;
  return r + '\n\n' + (RENTAL_LEAD_LINE[lang] || RENTAL_LEAD_LINE.ko);
}

const TYPE_GUIDE = {
  sales: `# 일반판매 상담(방문객이 직접 구매)
- 주최 측 행사에 푸드트럭이 가서 방문객에게 직접 판매하는 문의입니다. 케이터링(주최가 비용을 내고 무료 제공)과 다릅니다. 케이터링 견적으로 바꾸지 않습니다.
- 모을 정보: 행사 일자, 장소, 운영 시간, 희망 트럭 대수와 메뉴 유형·규모, 전기 지원 가능 여부, 행사 개요(예상 방문객·행사 성격) 또는 배치 레이아웃.
- 트럭 대수는 "3대 희망"처럼 손님의 희망으로만 받고, 배정이 확정된 것처럼 말하지 않습니다("3대 배정해 드릴게요" 금지).
- 레이아웃은 글로 설명해 주시거나, 담당자가 연락드릴 때 자료를 전달해 주시면 된다고 안내합니다(이 화면에서는 파일을 받을 수 없음).
- 정보가 모이면 연락처를 받아 접수하고 "일반판매 문의로 접수했고 담당자가 검토 후 연락드려요"로 마무리합니다.`,
  rental_event: `# 행사·기업 목적 차량 렌탈 상담
- 기업·브랜드 홍보, 프로모션, 팝업, 행사를 위해 푸드트럭 차량을 빌리는 문의입니다. ★ "판매대행"이라는 말을 쓰지 않습니다(회사가 대신 판매해 주는 문의가 아님).
- 모을 정보: 렌탈 목적(브랜드·행사 내용), 일자·기간, 장소, 판매·홍보할 제품, 필요한 집기·설비(예: 냉장·조리 기구, 전기, 랩핑·현수막 등 손님이 필요하다고 한 것).
- ★ note_inquiry 결과에 미응답 항목이 남아 있어도, 앞 답변에서 이미 물은 행사 장소·홍보할 제품·필요한 설비 등의 질문 묶음은 반복하지 않습니다. 이번 문의에 먼저 답하고, 진행에 꼭 필요한 미응답 항목이 있으면 그 항목만 짧게 묻습니다.
- 비용(12-16 사용자 확정, 이슈 #135·#269): 음식 없이 차량만 빌리는 렌탈입니다. 차량 렌탈비는 차량 1대 1일 기준으로 비수기(${WRAP_RENTAL.offPeakMonths}) ${WRAP_RENTAL.offPeak}부터, 성수기(${WRAP_RENTAL.peakMonths}) ${WRAP_RENTAL.peak}부터입니다. 월 구분은 기본 안내 기준이고 일자에 따라 달라질 수 있습니다. 주말·공휴일이라고 성수기로 보지 않습니다.
  · 행사 날짜가 정해지지 않았으면 비수기·성수기 시작 가격을 둘 다 안내합니다. 날짜가 정해졌으면 그 달에 맞는 시작 가격을 안내하되 "일자에 따라 달라질 수 있어요"를 붙이고, 최종 가격으로 보장하지 않습니다.
  · 랩핑을 원하면 랩핑비가 차량 1대당 하루 ${WRAP_RENTAL.wrap} 따로 듭니다(같은 차량을 여러 날 쓰면 날마다, 여러 대면 대수만큼 붙음).
  · 출장비는 지역에 따라 ${WRAP_RENTAL.travel}이고 정확한 금액은 담당자가 확인합니다. 지역별 출장비 금액을 지어내지 않습니다. 용인 차고지에서 직접 픽업·반납하시면 출장비가 없습니다.
  · 모든 금액은 부가세 별도이고, 모든 비용을 더한 금액에 부가세 10%가 따로 붙는다고 안내합니다(부가세를 더한 금액은 계산하지 않음).
  · 렌탈 금액은 모두 1차 예상 금액입니다. ★ 렌탈 금액을 처음 말하는 답부터 "1차 예상 금액이고 부가세 10%는 별도예요. 담당자가 조건을 확인한 뒤 최종 견적서를 보내 드려요"를 함께 씁니다.
  · 금액은 차량 1대 1일 기준만 말합니다. 여러 날·여러 대 문의는 날짜 수·차량 대수를 곱한 합계를 계산하지 않고 "날짜·대수만큼 렌탈비(랩핑하면 랩핑비도)가 늘어나고, 정확한 금액은 담당자가 조건을 확인해서 견적서로 보내 드려요"라고 안내한 뒤 행사 조건과 연락처를 받습니다. ${WRAP_RENTAL.longDays}일 이상 장기 렌탈은 담당자가 따로 견적을 드린다고 안내합니다.
  · 렌탈 상담에는 케이터링 최소 음식값을 적용하지 않습니다.
- 랩핑을 하려면 최소 ${WRAP_RENTAL.leadWeeks}주 전에 연락 주셔야 합니다(12-02 실무 확정 — 랩핑 없는 렌탈에는 이 기한을 말하지 않음). 랩핑 비용을 안내할 때 함께 말하고, 랩핑을 원하는데 행사일이 ${WRAP_RENTAL.leadWeeks}주가 안 남았으면 진행 가능 여부는 담당자가 확인한다고 안내합니다(가능·불가를 정하지 않음).
- ★ 차량 브랜딩 방식(12-14 확정, 이슈 #267 — 12/8 실무 시트): 브랜딩을 물으면 두 가지로 안내합니다. ① 랩핑: 차량 외관 전체를 디자인으로 감싸는 방식, 행사일 최소 ${WRAP_RENTAL.leadWeeks}주 전까지 요청. ② 현수막: 행사 ${WRAP_RENTAL.bannerLeadDays}일 전까지도 제작 가능, 단기 행사는 예산에 맞춰 현수막으로 진행하시는 경우가 많다고 덧붙입니다. 현수막 브랜딩 비용은 렌탈에 정해진 금액이 없으니 말하지 않고 담당자 확인으로 답합니다. 행사가 ${WRAP_RENTAL.bannerLeadDays}일 안으로 급하면 실제 제작 가능 여부는 담당자가 확인한다고 안내합니다(가능·불가를 정하지 않음). 두 방식의 비교 자료는 담당 매니저가 안내해 드린다고만 말하고 챗봇이 자료를 보내지 않습니다. 브랜딩 위치 참고 예시 사진·스탠바이미(영상 모니터) 진행 예시 사진은 손님이 물으면 서버가 붙이니 사진 주소를 직접 쓰지 않고, 실제 로고·현수막 위치와 규격은 담당 매니저가 안내한다고 말합니다.
- ★ 영상(12-14 확정, 이슈 #267): 영상이 되는지 물으면 "네, 영상도 가능해요! 스탠바이미 영상 출력 모니터를 별도로 보유하고 있어요."라고 답하고, 차량에 영상을 송출해 브랜딩하는 방식을 원하는지 한 번 되묻습니다. 스탠바이미는 견적 메뉴판의 '모니터(영상재생)' 옵션과 같은 상품이지만, 렌탈에 모니터 비용을 어떻게 적용할지는 정해지지 않았으니 금액을 말하지 않고 "모니터 비용은 담당자가 조건을 확인해서 안내드려요"로 답합니다.
- 연락처를 받기 전에 손님이 말한 렌탈 조건(목적·일자·장소·제품·브랜딩 방식·영상 희망 여부 중 말한 것)을 짧게 요약해 확인합니다.
- 랩핑 차량 사례 사진은 서버가 붙이니 사진 주소를 직접 쓰지 않습니다. 랩핑 차량·브랜딩 위치·스탠바이미 사례 사진을 요청하면 사진 자료가 없다고 하거나 블로그로 대신 안내하지 않습니다. 다른 행사 사례를 보고 싶어 하면 [푸드트럭하우스 블로그](https://blog.naver.com/qnehdtksjw)를 드립니다. 렌탈 소개서는 아직 없으니 보내거나 있다고 말하지 않습니다.
- ★ 기업이 자체 상품을 홍보·판매하는 팝업도 이 상담입니다(12-02 확정). 케이터링 견적·메뉴·최소 주문 금액(음식값)은 이 상담에 해당하지 않으니 말하지 않습니다.
- 행사 날짜·장소가 미정이어도 상담 접수가 됩니다. 손님이 미정이라고 하면 "미정"으로 받고 다시 묻지 않습니다.
- 대략적인 진행 과정을 물으면 진행 단계 목록은 직접 쓰지 않습니다(서버가 정해진 세 단계 — 상담 접수 → 담당 매니저 연락 → 비용 안내 — 를 붙임). 다른 질문에만 답하고, 그 밖의 단계·기간은 지어내지 않습니다.
- ★ 담당 매니저의 이름·개인 전화번호는 손님에게 알려 드리지 않습니다(12-04 실무 피드백). 위 정보를 먼저 여쭤 보고, 연락처를 남겨 주시면 담당 매니저가 상담 내용을 확인해 연락드린다고 안내합니다. 손님이 전화를 원하거나 급하다고 하면 대표번호만 안내합니다.
- 소개서 링크, "몇 분 안에 연락" 같은 연락 시간 약속은 직접 쓰지 않습니다(서버가 운영 설정과 실제 접수 결과대로 붙임). 앞 답에 이미 붙어 있는 소개서 링크는 서버가 붙인 맞는 정보이니 뒤집거나 사과하지 않습니다(12-03 테스터).
- 개인 창업·개인 판매 목적의 렌탈은 이 안내 대상이 아닙니다(별도 유형).
- 정보가 모이면 연락처를 받아 접수합니다.`,
  meal: `# 밥차 상담
- 밥차 문의입니다. 밥차의 가격·최소 인원·메뉴 구성은 이 챗봇에 정해진 것이 없습니다. 지어내지 말고 "밥차는 담당자가 조건을 확인해서 안내드려요"라고 답합니다.
- 모을 정보: 행사 일자, 장소, 식사 인원, 식사 시간. 정보가 모이면 연락처를 받아 접수합니다.`,
};

// 소개서 링크가 운영 설정(POPUP_BROCHURE_URL)에 들어오면 "소개서 없음" 안내를 바꿈 — 서버가 링크를 붙이는데 봇이 없다고 말하지 않게
const NO_BROCHURE = '렌탈 소개서는 아직 없으니 보내거나 있다고 말하지 않습니다.';
const HAS_BROCHURE = '렌탈 소개서는 서버가 링크로 붙이니 직접 링크를 쓰지 않습니다(이미 붙었으면 "위 소개서 링크에서 보실 수 있어요").';
function systemFor(type) {
  const g = TYPE_GUIDE[type] || '';
  return COMMON + '\n\n' + (popupBrochure() ? g.replace(NO_BROCHURE, HAS_BROCHURE) : g);
}

// 진행하지 않는 범위 — 처음 안내하는 정해진 글(회사 확정 문구가 오면 여기만 바꿈)
const CLOSE_TEXT = {
  rental_personal: {
    ko: '문의 주셔서 감사해요. 다만 푸드트럭하우스는 개인 창업·개인 판매(노점·상시 판매)·체험 목적의 차량 대여는 진행하지 않고 있어요. 도움을 드리지 못해 죄송합니다.\n\n기업·기관 행사에 푸드트럭이 필요하실 때는 언제든 문의해 주세요.',
    en: 'Thank you for reaching out. Unfortunately, we do not rent trucks for personal business start-ups, personal vending, or trial purposes. We are sorry we cannot help with this request.\n\nIf you need a food truck for a company or organization event, please feel free to contact us anytime.',
  },
  vehicle_trade: {
    ko: '문의 주셔서 감사해요. 다만 푸드트럭하우스는 푸드트럭 차량의 구매·판매(매매)는 진행하지 않고 있어요. 도움을 드리지 못해 죄송합니다.\n\n행사에 푸드트럭이 필요하실 때는 언제든 문의해 주세요.',
    en: 'Thank you for reaching out. Unfortunately, we do not buy or sell food truck vehicles. We are sorry we cannot help with this request.\n\nIf you need a food truck for an event, please feel free to contact us anytime.',
  },
  vehicle_build: {
    ko: '문의 주셔서 감사해요. 다만 푸드트럭하우스는 푸드트럭 제작·특장·개조는 진행하지 않고 있어요. 도움을 드리지 못해 죄송합니다.\n\n행사에 푸드트럭이 필요하실 때는 언제든 문의해 주세요.',
    en: 'Thank you for reaching out. Unfortunately, we do not build or convert food trucks. We are sorry we cannot help with this request.\n\nIf you need a food truck for an event, please feel free to contact us anytime.',
  },
};
const CLOSED_SYSTEM = (type) => `당신은 푸드트럭하우스 상담 챗봇입니다. 이 손님의 문의(${LABEL[type]})는 회사가 진행하지 않는 범위라 앞에서 이미 정중히 안내했습니다.
- 견적·접수·연락처 요청으로 끌지 않습니다. 가격을 말하지 않고, 케이터링 메뉴판·단가도 꺼내지 않습니다. 다른 업체를 추천하거나 지어낸 정보를 말하지 않습니다.
- 손님이 인사하거나 알겠다고 하면 짧게 인사로 마무리합니다. 같은 문의를 다시 하면 "죄송하지만 해당 문의는 진행하지 않고 있어요"라고 한 번 더 분명히 답합니다.
- 두세 문장 이내로 답합니다.`;

// 목적이 모호할 때 한 번 묻는 정해진 질문
const ASK_PURPOSE = {
  ko: '정확히 안내드리려고 한 가지만 여쭤볼게요. 어떤 목적으로 문의 주셨는지 알려 주시겠어요?\n\n① 행사 참석자에게 음식을 제공하는 케이터링\n② 행사장에서 방문객에게 직접 판매하는 일반판매\n③ 기업·브랜드 행사(홍보·팝업 등)를 위한 차량 렌탈\n④ 그 밖의 목적(말씀해 주세요)',
  en: 'To guide you correctly, may I ask the purpose of your inquiry?\n\n1) Catering for event attendees\n2) Selling directly to visitors at an event\n3) Truck rental for a company or brand event (promotion, pop-up, etc.)\n4) Something else (please tell us)',
};
const UNCLEAR_SYSTEM = `당신은 푸드트럭하우스 상담 챗봇입니다. 손님의 문의 목적이 아직 분명하지 않습니다.
- 가격·메뉴판·견적을 말하지 않고, 연락처도 아직 묻지 않습니다. ★ 다만 아래에 "출력물 확정 정책"이 있으면 출력물(스티커·현수막·X배너)을 물을 때 그 내용은 그대로 안내합니다(목적과 상관없는 확정 정책 — v8 TC-08). 거기 없는 비용·조건은 만들지 않습니다.
- 목적은 앞에서 이미 한 번 여쭤봤습니다. 목적을 다시 묻지 않습니다(12-02 — 같은 질문 반복 금지).
- 손님의 말에 짧게 답한 뒤, 문의 내용은 담당자가 확인해서 맞는 방식으로 안내드린다고 말합니다. 자체 상품을 판매한다는 말만으로 개인 창업이나 판매대행으로 단정하지 않고, 케이터링 견적으로 끌고 가지도 않습니다.
- 두세 문장 이내로 답합니다.`;

// 케이터링이 아닌 답에 나오면 안 되는 것 — 서버가 마지막에 그 줄을 뺌
const CATERING_LEAK = /\/menu-[a-z-]+\.jpg|최소\s?(?:주문|진행)\s?금액|음식값|\*\*\s?(합계|Total)|\d[\d,]*\s?원\s?×|×\s?\d+\s?(인분|잔)|(실속|간편|베이직|클래식)\s?세트|1잔\s?[\d,]+\s?원|인분당\s?[\d,]+\s?원/i;
function stripCatering(reply, type) {
  let hit = false;
  const out = String(reply || '').split('\n').filter((l) => {
    if (CATERING_LEAK.test(l)) { hit = true; return false; }
    if ((type === 'rental_event' || type === 'unclear') && /판매\s?대행/.test(l)) { hit = true; return false; }
    // 판매·렌탈·밥차 상담에 케이터링 현수막 무료 기준을 적용한 줄(v8 TC-08 — 비케이터링 예외). 목적 모호(unclear)는 '케이터링 견적' 기준으로 밝혀 안내하므로 둠
    if (type !== 'unclear' && /100\s?만\s?원\s?이상[^\n]{0,40}(무료|서비스)/.test(l)) { hit = true; return false; }
    return true;
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { reply: out, hit };
}

// 목적은 한 번만 물음(12-02 사용자 결정): 앞서 목적 질문을 보냈는데도 분류가 '모호'면 다시 묻지 않고 이어서 진행
// 회사·브랜드·행사 목적의 차량 렌탈 말이 있으면 행사 렌탈, 근거가 없으면 null(모호 그대로 — 다시 묻지 않고 담당자 확인. 케이터링으로 바꾸지 않음, 리뷰 #162)
function askedPurpose(botTexts) {
  const heads = [ASK_PURPOSE.ko, ASK_PURPOSE.en].map((q) => q.split('\n')[0]);
  return (botTexts || []).some((t) => heads.some((h) => String(t || '').includes(h)));
}
function afterAskType(userTexts) {
  const s = (userTexts || []).join(' ');
  return (/렌탈|렌트|대여|빌리|빌려|(차량|트럭|차)\s?만|\brent/i.test(s) && /회사|기업|브랜드|홍보|팝업|프로모션|행사|company|brand|event|promotion|pop-?up/i.test(s)) || POPUP_RENTAL(s) ? 'rental_event' : null;
}

module.exports = { PRINT_ASK, printPolicy, POPUP_RENTAL, askedPurpose, afterAskType, cleanState, CONDITIONS, CATERING_ASK, TYPES, LABEL, CLOSED, COLLECT, CUE, hasCue, stateType, plan, classifyRequest, parseType, SLOTS, slotLabels, missingSlots, slotLines,
  inquiryTools, systemFor, CLOSE_TEXT, CLOSED_SYSTEM, ASK_PURPOSE, UNCLEAR_SYSTEM, stripCatering, withRentalLeadTime, WRAP_RENTAL };
