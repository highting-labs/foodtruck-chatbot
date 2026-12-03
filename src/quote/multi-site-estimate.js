// 다회 행사 예상 견적: 장소 수와 장소별 인분을 절대 혼용하지 않는다.
// 사용자 확정 12-02: 모든 다회 행사 중요 거래처, 장소별 최소 음식값,
// 경기권 임시 출장비, 전기 미확정은 발전기 추가 가능성만 안내.
// 이 모듈은 접수·배차·주문 확정을 수행하지 않는 순수 계산기다.
const { RULES } = require('./quote-calc.js');

const MAX_SITES = 10000; // 계산 안전 상한이며 운영 가능 대수/장소 수 제한이 아님
const MAX_SERVINGS = 100000;
const MAX_MONEY = 1e9; // 견적 연동 상태의 기존 금액 범위
const int = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const positive = (n, max) => int(n, max) && n > 0;

// 숫자 단위를 명시한 경우에만 추출. 총 인분을 장소별 인분으로 나누거나
// 장소 수를 주문 인분으로 변환하지 않는다. 모호한 범위/복수 수치는 미정으로 둔다.
function parseMultiSite(text) {
  const t = String(text || '').normalize('NFC');
  const siteMatches = [...t.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))(?![가-힣]다)/g)];
  const counts = [...new Set(siteMatches.map(m => Number(m[1].replace(/,/g, ''))))];
  if (!siteMatches.length && !/다회\s*행사|다수\s*(?:장소|지점)|여러\s*(?:곳|군데|장소|지점|지역)/.test(t)) return null;
  const ambiguous = /(?:약|대략|최대|최소)\s*[\d,]+\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))|(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))\s*(?:이상|이하|정도|내외|가량|부터|까지)|\d+\s*[~～–—-]\s*\d+\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))/.test(t);
  const siteCount = counts.length === 1 && !ambiguous && positive(counts[0], MAX_SITES) ? counts[0] : null;
  if (siteCount === 1) return null;
  const perSite = [...t.matchAll(/(?:각\s*(?:장소|지점|현장|학교|매장)|(?:장소|지점|현장|학교|매장|곳)마다|(?:장소|지점|현장|학교|매장|곳)\s*당|한\s*곳에)\s*(?:약\s*)?(\d{1,3}(?:,\d{3})+|\d+)\s*(잔|인분|명|개)/g)];
  const quantities = [...new Set(perSite.map(m => Number(m[1].replace(/,/g, '')) + ':' + m[2]))];
  const exactPerSite = quantities.length === 1 && !/(?:약|대략|최대|최소)\s*[\d,]+\s*(?:잔|인분|명|개)|(?:잔|인분|명|개)\s*(?:이상|이하|정도|내외|가량)|\d+\s*[~～–—-]\s*\d+\s*(?:잔|인분|명|개)/.test(t) && positive(Number(quantities[0].split(':')[0]), MAX_SERVINGS);
  return {
    siteCount,
    servingsPerSite: exactPerSite ? Number(quantities[0].split(':')[0]) : null,
    servingUnit: exactPerSite ? quantities[0].split(':')[1] : null,
    priority: 'important',
  };
}

// 입력은 서버가 검증한 장소 그룹. 동일 비용을 적용할 수 있는 곳만 같은 그룹.
// foodPerSite는 메뉴판에서 검증한 금액 또는 null(구성 미정).
// travelPerSite는 보드에서 검증한 금액 또는 null(별도 확인). 임시 요금은 explicit flag.
// 전기/자체 발전기 미정은 비용 확정하지 않는다. 고객이 추가 비용에 동의했다는 뜻이 아님.
function estimateMultiSite({ groups, generatorFee = null } = {}) {
  if (!Array.isArray(groups) || !groups.length || groups.length > MAX_SITES) return { status:'needs_details', reason:'groups' };
  if (generatorFee !== null && !int(generatorFee, MAX_MONEY)) return { status:'needs_details', reason:'generator_fee' };
  let siteCount = 0, food = 0, travel = 0, generator = 0;
  let travelPendingSites = 0, provisionalSites = 0, generatorPendingSites = 0, foodPendingSites = 0;
  const breakdown = [];
  for (const g of groups) {
    if (!g || !positive(g.count, MAX_SITES) || (g.foodPerSite != null && !int(g.foodPerSite, MAX_MONEY)) ||
        (g.travelPerSite != null && !int(g.travelPerSite, MAX_MONEY)) ||
        !['yes','no','unknown',undefined].includes(g.power) ||
        ![true,false,undefined].includes(g.ownGenerator)) return {status:'needs_details', reason:'invalid_group'};
    siteCount += g.count;
    if (siteCount > MAX_SITES) return {status:'needs_details', reason:'site_count'};
    const foodPerSite = Math.max(RULES.MIN_FOOD, g.foodPerSite ?? 0);
    const travelPerSite = g.travelPerSite ?? null;
    const needsGenerator = g.power === 'no' && g.ownGenerator === false;
    const generatorUnconfirmed = g.ownGenerator !== true && (g.power === 'unknown' || g.power === undefined || (g.power === 'no' && (g.ownGenerator === undefined || generatorFee === null)));
    const generatorPerSite = needsGenerator && generatorFee !== null ? generatorFee : 0;
    const row = {count:g.count, foodPerSite, travelPerSite, generatorPerSite,
      foodEstimated: g.foodPerSite == null || g.foodPerSite < RULES.MIN_FOOD,
      travelEstimated: g.travelEstimated === true && travelPerSite !== null,
      generatorPending: generatorUnconfirmed,
      subtotal: (foodPerSite + (travelPerSite ?? 0) + generatorPerSite)*g.count};
    if (row.foodEstimated) foodPendingSites += g.count;
    if (row.travelEstimated) provisionalSites += g.count;
    if (travelPerSite === null) travelPendingSites += g.count;
    if (generatorUnconfirmed) generatorPendingSites += g.count;
    food += foodPerSite*g.count; travel += (travelPerSite??0)*g.count; generator += generatorPerSite*g.count;
    breakdown.push(row);
  }
  const subtotal = food+travel+generator;
  const vat = Math.round(subtotal*RULES.VAT);
  if (siteCount < 2 || !int(subtotal+vat, MAX_MONEY)) return {status:'needs_details', reason:'estimate_range'};
  return {status:'estimate', priority:'important', siteCount, food, travel, generator, subtotal, vat, total:subtotal+vat,
    travelPendingSites, provisionalSites, generatorPendingSites, foodPendingSites,
    // 별도 확인 항목은 합계 미포함. 숫자는 실제 계약이나 배차 확정이 아니다.
    breakdown, confirmed:false, needsManager:true};
}
module.exports = { parseMultiSite, estimateMultiSite };
