// src/quote/quote-calc.js
// ★ 견적 계산 규칙의 원본 — 빠른 견적(index.html, 브라우저)과 대화 상담(챗봇, 서버)이 이 파일 하나를 같이 쓴다.
//   두 화면의 금액·안내가 항상 같게. 가격은 여기 없음(보드 견적 메뉴판에서 받은 값을 넘겨받음).
//   아래 숫자는 가격이 아니라 진행 기준이다.
(function (root) {
  const RULES = {
    BASE_HOURS: 3,          // 서비스 기본 시간
    MIN_FOOD: 600000,       // 최소 주문 = 음식값(메뉴 합계) 60만 원, 출장비는 따로, 부가세 별도 (2026-11-25 대표 확정 B안 — 회사 체크리스트와 같음)
                            // 미달이면: 챗봇은 메뉴를 늘리지 않고 모자란 음식값을 '최소 주문 금액 맞춤'으로 더해 견적(allowTopUp), 간편 견적은 유선 상담(결정 대기)
    RANGE_HIGH: 1500000,    // 이상이면 큰 행사 — 담당자 확인
    SIDE_FREE: 1000000,   // 전체 공급가액(좌우 맞춤 비용 자체 제외) 기준, 12-02 사용자 확정
    VAT: 0.10,
    DISCOUNT_FROM: 2000000, // 차량 1대 매출이 이 금액 이상이면 할인 검토 안내(내부 기준 — 손님에게 이 숫자는 말하지 않음). 금액은 범위 없이 정가 한 금액으로만 말함(2026-11-26 대표 결정, 12-01 이슈 #83)
  };
  // 배식 시간(시간): 끝 시각이 시작보다 이르면 다음 날로 봄(22시~2시 = 4시간). 같으면 0(미정)
  // (전에는 끝−시작이 음수라 추가 시간이 0원으로 빠졌음 — 11-25 페르소나 시험)
  const serveHours = (s, e) => { s = Number(s); e = Number(e); return e > s ? e - s : e < s ? e + 24 - s : 0; };

  /**
   * @param {Object} q
   *  items: [{name, price, qty, cat}]   메뉴(메뉴판 단가)·인분·메뉴판 분류
   *  region: 출장비 지역 이름, travel: {지역: 금액|null}
   *  loc: '확정' | '미정' | '허가필요'   (진행 장소)
   *  elecOk: true/false                 (전기 지원 가능 여부, false면 자가발전기)
   *  startH, endH  또는  hours          (배식 시간)
   *  sides: {좌:bool, 우:bool}           (좌·우 현수막 추가 — 1장당 출력물 가격 × 차량 대수)
   *  xbannerQty, stickerBundles(1,000장 단위), sectorQty, monitorQty, boothQty
   *  offMenu: 메뉴판에 없는 요청 글
   *  allowTopUp: true면 음식값이 최소(MIN_FOOD)보다 적어도 막지 않고 모자란 금액을 '최소 주문 금액 맞춤'으로 더함(챗봇)
   * @param {Object} fees  {gen, overHour, print, sticker, sector, monitor, booth} — 메뉴판 기타비용
   */
  // 좌·우 추가 현수막 금액 = 고른 면 수 × 차량 대수 × 1장 가격 (예: 2대에 좌·우 모두 = 4장)
  const sideBannerCost = (faces, trucks, unit) => (Number(faces) || 0) * (Number(trucks) || 1) * (Number(unit) || 0);

  function calc(q, fees) {
    fees = fees || {};
    const items = (q.items || []).filter(it => it && Number(it.qty) > 0).map(it => ({
      label: it.name, qty: Number(it.qty), price: Number(it.price) || 0, cat: it.cat || '', amount: (Number(it.price) || 0) * Number(it.qty),
    }));
    const food = items.reduce((s, it) => s + it.amount, 0);

    const hours = q.hours != null ? Number(q.hours) : serveHours(q.startH, q.endH);
    const extraHours = Math.max(0, hours - RULES.BASE_HOURS);
    const travelMap = q.travel || {};
    const travelRaw = q.region ? travelMap[q.region] : undefined;
    const totalQty = items.reduce((s, it) => s + it.qty, 0);
    // 차량 대수: 일반 견적은 메뉴·인분과 상관없이 1대 기준(이슈 #83 — 전에는 인분 합계 500 이상이면 2대로 잡아 출장비가 2대분이 됐음).
    // 실제 증차는 운영매니저가 검토 — 여기서 임의 기준으로 늘리지 않음. q.trucks는 대수가 확정된 계산에서만 넘김(지금 챗봇·간편 견적은 넘기지 않음)
    const trucks = Math.max(1, Math.floor(Number(q.trucks)) || 1);
    const travelPer = travelRaw || 0;          // 차량 1대 출장비(메뉴판 값)
    const travel = travelPer * trucks;
    // 최소 주문: 음식값 60만 원(출장비 따로, 트럭 1대 기준). 미달이면 allowTopUp일 때 모자란 만큼 '최소 주문 금액 맞춤'
    const short = items.length > 0 ? Math.max(0, RULES.MIN_FOOD - food) : 0;
    const topUp = q.allowTopUp ? short : 0;
    const eligible = items.length > 0 && (short === 0 || !!q.allowTopUp);
    const gen = q.elecOk === false ? (fees.gen || 0) : 0;
    const overFee = extraHours * (fees.overHour || 0);
    const xb = (Number(q.xbannerQty) || 0) * (fees.print || 0);
    const stk = (Number(q.stickerBundles) || 0) * (fees.sticker || 0);
    const sector = (Number(q.sectorQty) || 0) * (fees.sector || 0);
    const monitor = (Number(q.monitorQty) || 0) * (fees.monitor || 0);
    const booth = (Number(q.boothQty) > 0 ? 1 : 0) * (fees.booth || 0);   // 실내부스는 행사 1건당 1회(12-02 실무 확정) — 부스 수·일수와 상관없음
    const baseSub = food + topUp + travel + gen + overFee + xb + stk + sector + monitor + booth;

    // 상단·중앙 무료. 좌우 맞춤은 좌우 비용을 제외한 공급가액 100만 원 이상 무료. X배너는 유료 유지.
    const bannerRows = [{ f: '상단', free: true }, { f: '중앙', free: true }];
    const sideFree = baseSub >= RULES.SIDE_FREE;
    const sides = q.sides || {};
    [['좌', '좌측'], ['우', '우측']].forEach(([k, label]) => { if (sides[k]) bannerRows.push({ f: label, free: sideFree, qty: trucks, amount: sideFree ? 0 : sideBannerCost(1, trucks, fees.print) }); });
    const bannerCost = sideBannerCost(bannerRows.filter(b => !b.free).length, trucks, fees.print);
    const subtotal = baseSub + bannerCost;

    // 상담 연결 사유 (견적은 항상 보여 줌)
    const reasons = [];
    if (q.offMenu) reasons.push('메뉴판에 없는 요청은 상담 시 반영해 드려요');
    // 대표 방침(11/10): 섭외 안 된 장소는 주·정차 위반 안내 + 협의된 장소여야 함을 꼭 알림
    const VENUE_RULE = '트럭은 미리 협의된 장소(행사장·건물 관리 측과 이야기된 자리)에서만 진행할 수 있어요. 섭외되지 않은 도로·공터에 세우면 주·정차 위반 단속이나 민원으로 운영이 중단될 수 있어요';
    if (q.loc === '미정') reasons.push('트럭 세울 장소가 아직 정해지지 않았어요. ' + VENUE_RULE);
    if (q.loc === '허가필요') reasons.push('허가가 필요한 장소는 허가 문제로 인근에서 진행될 수 있어요. ' + VENUE_RULE);
    // 장소 섭외 안내(11/10 담당자 요청): 견적마다 붙임. 장소 미정·허가 필요면 공유받은 문구 전체, 아니면 짧게
    const venueNotice = (q.loc === '미정' || q.loc === '허가필요') ? VENUE_NOTICE_FULL : VENUE_NOTICE_SHORT;
    if (q.region && travelRaw == null) reasons.push(q.region + ' 출장비는 담당자가 별도로 상세히 안내드려요' + (trucks > 1 ? `(차량 ${trucks}대 기준)` : ''));
    const large = subtotal >= RULES.RANGE_HIGH;
    const needConsult = reasons.length > 0 || large;
    // 할인 검토는 차량 1대 매출 기준. 여러 대면 대별 매출 배분·출장비·옵션 포함 기준이 정해지지 않아 총액으로 판단하지 않고 운영 확인으로 넘김(discountCheck)
    const discountable = trucks === 1 && subtotal >= RULES.DISCOUNT_FROM;
    const discountCheck = trucks > 1 && subtotal >= RULES.DISCOUNT_FROM;

    return {
      eligible, minShort: short, topUp, items, food, travel, gen, overFee, extraHours, hours, xb, stk, sector, monitor, booth,
      bannerRows, bannerCost, sideFree, subtotal, vat: subtotal * RULES.VAT, total: subtotal * (1 + RULES.VAT),
      discountable, discountCheck, large, needConsult, reasons, trucks, travelPer, venueNotice,
    };
  }

  // 담당자들이 공유한 장소 섭외 안내 문구 (2026-11-10)
  const VENUE_NOTICE_FULL = '트럭 배치 장소는 따로 섭외드리고 있지 않습니다. 행사를 요청하신 고객사 측에서 트럭 배치 장소 섭외 부탁드립니다. 섭외되지 않은 장소에서 행사 진행 시 민원, 과태료, 주차비 등이 발생될 경우 의뢰주신 고객님께서 부담해주셔야 되는 점 안내드립니다.';
  const VENUE_NOTICE_SHORT = '트럭 배치 장소는 고객사에서 섭외해 주셔야 해요. 섭외되지 않은 장소에서 진행해 민원·과태료·주차비 등이 생기면 고객님 부담이에요.';

  // 손님에게 할인 기준 금액(200만 원)은 말하지 않음 — 할인 확정·할인율·할인액도 약속하지 않음(이슈 #83)
  const DISCOUNT_NOTICE = '할인 적용 여부는 담당자가 확인해서 견적서와 함께 자세히 안내해 드려요.';

  // 배식 시간 범위 글: 시작 시각(HH:MM 또는 H시)과 시간 길이 → "14:00~17:00" (자정을 넘기면 다음 날 시각, 22:00 + 4시간 = 22:00~02:00). 시작 시각을 못 읽으면 ''
  const toMin = (t) => { const m = String(t || '').match(/(\d{1,2})\s*(?::|시)\s*(\d{1,2})?/); if (!m) return null; const h = Number(m[1]), mm = Number(m[2] || 0); return h > 24 || mm > 59 ? null : (h % 24) * 60 + mm; };
  const hhmm = (min) => { const v = ((Math.round(min) % 1440) + 1440) % 1440; return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0'); };
  const serveRange = (start, hours) => { const s = toMin(start); return s == null || !(Number(hours) > 0) ? '' : hhmm(s) + '~' + hhmm(s + Number(hours) * 60); };
  // 시작·끝 시각 → 시간 길이(끝이 시작보다 이르면 다음 날). 못 읽으면 0
  const hoursBetween = (start, end) => { const s = toMin(start), e = toMin(end); if (s == null || e == null || s === e) return 0; return ((e - s + 1440) % 1440) / 60; };

  // 손님 연락처 1차 검사(12-15 실무 요청) — 화면 연락처 칸·간편 견적·대화 접수가 같은 규칙을 쓰도록 브라우저·서버 공용인 여기에 둠
  // 결과: null(통과) | 'length'(번호 종류에 맞지 않는 자릿수) | 'pattern'(같은 숫자 반복·연속 숫자)
  // 8자리는 회사 대표번호 형식(15xx·16xx·18xx)만 받음. 대표번호는 반복 번호(1588-8888 등)도 실제로 있어 반복 검사는 하지 않음
  const phoneProblem = (v) => {
    let d = String(v || '').replace(/\D/g, '');
    if (/^82(?=0?1[016789]\d{7,8}$|0?[2-8]\d{7,10}$)/.test(d)) d = '0' + d.slice(2).replace(/^0/, '');   // +82 국제 형식
    if (/^1[568]\d{6}$/.test(d)) return null;
    const ok = /^010\d{8}$/.test(d) || /^01[16789]\d{7,8}$/.test(d) || /^02\d{7,8}$/.test(d) || /^0[3-6][1-5]\d{7,8}$/.test(d) || /^070\d{8}$/.test(d) || /^050\d{8,9}$/.test(d) || /^080\d{7,8}$/.test(d);
    if (!ok) return 'length';
    const s = d.slice(-8), step = (t, k) => [...t].every((c, i) => !i || Number(c) - Number(t[i - 1]) === k);
    if (/^(\d)\1+$/.test(s) || step(s, 1) || step(s, -1)) return 'pattern';   // 2222-2222, 1234-5678, 8765-4321
    if (s.slice(0, 4) === s.slice(4) && (step(s.slice(0, 4), 1) || step(s.slice(0, 4), -1))) return 'pattern';   // 1234-1234
    return null;
  };

  const api = { RULES, calc, serveHours, serveRange, hoursBetween, sideBannerCost, VENUE_NOTICE_FULL, VENUE_NOTICE_SHORT, DISCOUNT_NOTICE, phoneProblem };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.QuoteCalc = api;
})(typeof window !== 'undefined' ? window : this);
