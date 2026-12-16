// 제공 개수 조절: 12-03 사용자 확정. 보드 메뉴명에 명시된 ea 수량만 기준으로 삼는다.
// 인분과 개수는 별개. cm/cc/oz/종, 개수 없는 메뉴, 추가 요청 메뉴는 비례 단가 적용 금지.
const EA = /(\d+)\s*ea\b/gi;
const OTHER_SIZES = /\d+(?:\.\d+)?\s*(?:cc|cm|oz|종)/gi;
const key = s => String(s || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
const baseName = s => key(String(s || '').split('(')[0]);
function eaCount(name) {
  // 구성품이 여럿인 세트("떡튀 세트(떡볶이, 튀김4ea)")의 ea는 구성품 하나의 개수라 세트값 비례 기준이 아님
  if (/\([^)]*,[^)]*\)/.test(String(name || ''))) return null;
  const matches = [...String(name || '').matchAll(EA)];
  if (matches.length !== 1) return null;
  const n = Number(matches[0][1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
function pricePortion(menu, pieces) {
  const base = eaCount(menu.name);
  if (pieces === undefined || pieces === null || pieces === base) return {status:'ok',name:menu.name,price:menu.price};
  // 감소만 확정됨. 증량/잘못된 수량은 임의 확정하지 않는다.
  if (!base || !Number.isSafeInteger(pieces) || pieces < 1 || pieces > base ||
      !Number.isSafeInteger(menu.price) || menu.price <= 0 || !Number.isSafeInteger(menu.price * pieces)) return {status:'manager',name:menu.name,pieces,base};
  // 12-16 사용자 확정: 비례 단가를 100원 단위로 무조건 올림(어묵 2ea 2,500 → 1ea 1,300, 미니붕어빵 5ea 3,500 → 2ea 1,400).
  // 정수로만 계산(부동소수점 올림 오차 없음). 이미 100원 단위면 그대로
  const n = menu.price * pieces, d = base * 100;
  const price = (n % d === 0 ? n / d : Math.floor(n / d) + 1) * 100;
  return {status:'ok',name:menu.name.replace(EA, pieces+'ea'),price,base,pieces};
}
// 실제 사용자 발화에서만 추출한다. 모델이 pieces/단가를 만들어 넘겨도 쓰지 않는다.
// "N개씩", "N개를 M개로", "1인분에 N개"처럼 제공 개수임이 명백한 표현만.
const PER_SERVING = /1\s*인분|한\s*인분|한\s*사람당|1\s*인당|인분당/;
const PORTION_RESET = /(?:기본|원래)\s*제공\s*(?:개수|수량)\s*(?:[으]?로|$)|제공\s*(?:개수|수량)(?:를|는)?\s*(?:기본|원래)/;
// v11(12-16 실무): 메뉴 이름 없이 짧게 되돌리는 말("그냥 기본으로 해주세요"·"처음 걸로 할게요")도 기본 개수로 복귀.
// 시간·지역·현수막·음료 세트 같은 다른 조건의 "기본"은 제외
const SHORT_RESET = /(?:^|\s)(?:그냥\s*|그럼\s*|다시\s*)?(?:기본|처음\s*(?:거|것|걸))\s*(?:으로|로)?\s*(?:해|할|갈|가|진행|바꿔|돌려|부탁|요|$)/;
const RESET_COUNT = /(?:기본|원래|처음)\s*(?:으로|대로)?\s*\d+\s*(?:개|ea)/i;
const RESET_OTHER = /시간|지역|장소|현수막|배너|음료|세트|커피|날짜/;
function portionRequest(text) {
  const s = String(text || '');
  if (/말고|아니라|제외|취소/.test(s) && !/\d+\s*(?:개|ea)\s*(?:말고|대신)\s*\d+\s*(?:개|ea)/i.test(s)) return undefined;
  if (SHORT_RESET.test(s) && !RESET_OTHER.test(s) && /[?？]|나요|까요|ㄹ까/.test(s) && !/얼마|단가|가격/.test(s)) return 'ambiguous';
  if (PORTION_RESET.test(s) || (/(?:기본\s*(?:구성|개수)|원래\s*(?:구성|개수)|원래대로|기존대로)/.test(s) && !/시간|지역|현수막|음료\s*구성/.test(s)) || (SHORT_RESET.test(s) && !RESET_OTHER.test(s))) return null;
  if (/(?:약|대략)\s*\d+\s*(?:개|ea)|\d+\s*[~～–-]\s*\d+\s*(?:개|ea)|-?\d+\.\d+\s*(?:개|ea)/i.test(s)) return 'ambiguous';
  const patterns = [/\d+\s*(?:개|ea)\s*(?:를|에서|말고|대신|→|->)\s*(\d+)\s*(?:개|ea)/gi, /(?:(?<!\d)1\s*인분|한\s*인분|한\s*사람당|1\s*인당|인분당)\s*(?:에|은|는|:)?\s*(\d+)\s*(?:개|ea)/gi, /(?<![\d.-])(\d+)\s*(?:개\s*씩|ea\s*(?:씩|로|면|일\s*때))/gi];
  const values = [];
  for (const re of patterns) for (const m of s.matchAll(re)) values.push(Number(m[1]));
  if (!values.length) return undefined;
  return new Set(values).size === 1 ? values[0] : 'ambiguous';
}

// 12-16: "N개씩" 같은 표현이 없을 때만 메뉴 이름에 붙은 개수("미니붕어빵(2ea)"·"미니붕어빵 3ea"·"미니붕어빵 4개짜리"·"4개짜리 미니붕어빵")를
// 그 메뉴의 제공 개수로 읽음(보드 대조에서 표현에 따라 기준가로 계산되던 문제). 메뉴 이름에서 떨어진 "N개짜리·Nea"는 어느 메뉴인지·제공 개수인지
// 알 수 없어 'ambiguous'(담당자 확인). 부정("4개짜리 아니고")은 읽지 않음. 기준 개수와 같은 이름표("미니붕어빵(5ea) 320인분")는 변경으로 보지 않음
const LABEL_NOT = /말고|아니|제외|취소|싫|않|대신/;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nearRe = (base) => new RegExp(esc(base) + '(?:\\((\\d+)ea\\)|(\\d+)ea(?![a-z+])|(\\d+)개짜리)|(\\d+)개짜리' + esc(base), 'g');
// 메뉴가 아닌 물건 뒤 개수("현수막은 3개짜리"·"박스 포장 4개짜리"·"배너는 3ea로")는 그 물건 몫이라 빼고 봄(실제 모델 회귀 E14·#331 검수).
// 물건 이름과 개수 사이(10자 안, 문장 부호 없이)에 메뉴 이름이 끼어 있으면("현수막 없이 미니붕어빵 3개씩") 메뉴 개수라 남김
const ITEM = /(현수막|배너|부스|트럭|차량|박스|스티커|천막|텐트|테이블|의자|모니터|발전기)([^\d,.!?;，。]{0,10}?)(\d+)\s*(?:개\s*짜리|개|ea(?![a-z+]))/gi;
const stripItems = (text, names) => String(text || '').replace(ITEM, (m, item, gap) => (names.some((n) => key(gap).includes(n)) ? m : item + gap));
function labelPortion(text, base, others = []) {
  const s = key(stripItems(text, [base, ...others]));
  // 부정·정정은 그 메뉴 이름부터 다음 메뉴 이름 전까지만 봄(다른 메뉴의 정정이 옮겨 가지 않게)
  const at = s.indexOf(base);
  const next = others.map((n) => s.indexOf(n, at + 1)).filter((x) => at >= 0 && x > at);
  const seg = at < 0 ? (others.length ? '' : s) : s.slice(at, next.length ? Math.min(...next) : undefined);
  // 부정은 개수 표현과 같은 절(쉼표·마침표 사이)에 있을 때만 봄("미니붕어빵 3ea 300인분, 시간은 바꾸지 않을게요"는 3)
  const negClause = seg.split(/[,.!?;，。]/).find((c) => /\d+(?:개짜리|ea)/.test(c) && LABEL_NOT.test(c));
  if (negClause !== undefined) {
    // 정정("4개짜리 말고 3개짜리로"·"3ea 아니고 2ea")은 뒤의 개수
    const fix = [...seg.matchAll(/\d+(?:개짜리|ea|개)(?:말고|아니라|아니고|대신)(\d+)(?:개짜리|ea|개)/g)].map((m) => Number(m[1]));
    if (fix.length) return new Set(fix).size === 1 ? fix[0] : 'ambiguous';
    // 기본으로 되돌리는 말이거나 이번 말에 메뉴 이름이 없으면(앞서 정한 개수에 대한 부정) 읽지 않음, 메뉴 이름과 함께면 개수를 알 수 없어 담당자 확인
    return /기본|원래/.test(negClause) || at < 0 ? undefined : 'ambiguous';
  }
  const near = [...s.matchAll(nearRe(base))].map((m) => Number(m[1] || m[2] || m[3] || m[4]));
  if (near.length) return new Set(near).size === 1 ? near[0] : 'ambiguous';
  // 다른 메뉴 이름에 붙은 개수는 그 메뉴 몫이라 빼고 봄
  const rest = [base, ...others].reduce((x, n) => x.replace(nearRe(n), ''), s);
  const loose = rest.replace(/\([^()]*,[^()]*\)/g, '').split(/[,.!?;，。]/)
    .flatMap((c) => [...c.matchAll(/(?<!\d)(?<!\d\.)(\d+)(?:개짜리|ea(?![a-z+]))(?!(?:현수막|배너|부스|트럭|차량|박스|곳|대|세트|장))(로|으로|씩|요|$)?/g)]);
  if (!loose.length) return undefined;
  // 메뉴가 하나뿐이고 "4개짜리로(요)"처럼 끝맺으면 그 메뉴의 개수, 그 밖에는 담당자 확인
  return !others.length && loose.length === 1 && loose[0][2] !== undefined ? Number(loose[0][1]) : 'ambiguous';
}

const asksPrice = (text) => /얼마|단가|가격/.test(text)
  && /얼마|궁금|알려|문의|어떻게|어느\s*정도|[?？]|(?:단가|가격)(?:만)?[\s.!]*$/.test(text);
const PORTION_ACTION = /(?:바꾸|변경하|진행하|줄이|되돌리|돌리|복귀하)고|(?:바꿔|변경해|진행해|줄여|되돌려|돌려|복귀해|해)\s*주(?:세요|시고)|(?:바꿀|변경할|진행할|줄일|되돌릴|돌릴|복귀할)게요|주세요|부탁(?:해요|드려요|합니다)/g;
// 가격 문의와 변경이 섞였으면 변경 동사 앞의 제공 개수만 읽는다.
// "시간은 바꿔 주세요. 4개씩이면 단가는요?"의 변경 동사는 제공 개수에 걸리지 않는다.
function portionDecision(text) {
  for (const clause of text.split(/[,.!?，。！？;\n]+/)) {
    for (const action of clause.matchAll(PORTION_ACTION)) {
      const before = clause.slice(0, action.index).split(/단가|가격|얼마/).at(-1);
      if (/(?:씩|개|ea)\s*(?:이|으)?면|(?:바꾸|변경하|줄이|하|되돌리|돌리)면|경우/i.test(before)
          || /^\s*(?:나면|보면|싶으면)/.test(clause.slice(action.index + action[0].length))) continue;
      const pieces = portionRequest(before);
      if (pieces !== undefined) return { text: before, pieces };
    }
  }
}
const isPortionPriceQuestion = (text) => asksPrice(text) && !portionDecision(text);
const hasNoOrderQuantity = (text) => !/\d+\s*(?:잔|명)/.test(text)
  && ![...text.matchAll(/(\d+)\s*인분/g)].some((m) => Number(m[1]) !== 1);
const menuNames = (menus) => [...new Map(menus.map(m => [baseName(m.name), m])).entries()].filter(([n]) => n.length >= 2);
function mentionedMenus(text, names) {
  const s = key(text);
  const mentioned = names.filter(([n]) => s.includes(n));
  const longest = mentioned.filter(([n]) => !mentioned.some(([other]) => other !== n && other.includes(n)));
  const unqualified = s.replace(/\([^()]*\)/g, '');
  const only = longest.filter(([n]) => unqualified.includes(n + '만'));
  return only.length ? only : longest;
}
// 각 발화의 메뉴명과 명시적 제공 개수를 연결. 다른 메뉴로 바꾼 뒤의 무명 수량은
// 직전 명시 메뉴에만 적용. 복수 메뉴/수량 문맥은 임의 연결하지 않는다.
function portionRequests(texts, menus) {
  const result = new Map();
  const names = menuNames(menus || []);
  let current = [];
  const allNames = names.map(([n]) => n);
  // v11: 손님이 줄여 부른 이름("붕어빵은 3개짜리로")을 지금 주문 중인 메뉴 이름("미니붕어빵")으로 — 꾸밈말(미니·컵·왕·수제)을 뗀 이름이
  // 주문 중인 메뉴 가운데 하나에만 맞고 메뉴판에 그 이름 그대로인 메뉴가 없을 때만(메뉴판의 "일반붕어빵"과 헷갈리지 않게 주문 중인 메뉴 기준)
  const expand = (s) => current.map(([n]) => [n, n.replace(/^(?:미니|컵|왕|수제)/, '')])
    .filter(([n, a]) => a !== n && a.length >= 2 && !allNames.includes(a) && current.filter(([x]) => x.endsWith(a)).length === 1)
    .reduce((x, [n, a]) => x.replace(new RegExp('(^|[^가-힣])(\\s*)' + esc(a), 'g'), (m, p1, sp, at, str) => {
      // 앞말과 붙여 메뉴판의 다른 이름이 되면("일반 붕어빵" → 일반붕어빵) 펼치지 않음(독립 검수 #1)
      const prev = key(str.slice(Math.max(0, at - 6), at + p1.length)) + a;
      return allNames.some((o) => o !== n && prev.endsWith(o)) ? m : p1 + sp + n;
    }), String(s || ''));
  for (const t0 of texts || []) {
    const t = stripItems(expand(t0), allNames);
    const price = asksPrice(t);
    const decision = price ? portionDecision(t) : undefined;
    // 단가를 물어본 것만으로 저장된 제공 개수를 바꾸거나 다음 변경 대상을 옮기지 않는다.
    if (price && !decision && hasNoOrderQuantity(t)) continue;
    const mentioned = mentionedMenus(decision ? decision.text : t, names);
    if (mentioned.length) current = mentioned;
    const p = decision ? decision.pieces : portionRequest(t);
    if (p === undefined && !decision && current.length) {
      for (const [name, menu] of current) {
        const l = eaCount(menu.name) && labelPortion(t, name, current.map(([n]) => n).filter((n) => n !== name));
        // 기준 개수를 다시 말하면("5개짜리로") 기본 복귀
        if (!eaCount(menu.name)) continue;
        if (l !== undefined && l !== eaCount(menu.name)) result.set(name, l);
        else if (l === eaCount(menu.name) && result.has(name)) result.set(name, null);
        // 되돌리려는 말인데 읽지 못했으면 앞서 정한 개수로 계산하지 않음(이전 금액을 현재 견적으로 쓰지 않게)
        else if (RESET_COUNT.test(t) && typeof result.get(name) === 'number') result.set(name, 'ambiguous');
      }
      continue;
    }
    if (p === null && current.length > 1) { for (const [name, menu] of current) if (eaCount(menu.name)) result.set(name, null); continue; }
    if (p !== undefined && current.length === 1) {
      const [[name, menu]] = current;
      if (eaCount(menu.name)) result.set(name, p);
      else if (p !== null && PER_SERVING.test(t)) result.set(name, 'ambiguous');
    } else if (p !== undefined && p !== null && current.length>1) {
      // 여러 메뉴에 대한 제공 수량을 연결할 수 없으면 해당 ea 메뉴의 임의 계산을 중단한다.
      for (const [name, menu] of current) if (eaCount(menu.name)) result.set(name, 'ambiguous');
    }
  }
  return result;
}

// 인분·행사 견적과 분리된 단가 문의. 주문 상태를 쓰지 않고 같은 보드 단가 함수만 사용한다.
function portionUnitInfo(texts, menus, { includeOtherTopics = false } = {}) {
  const text = texts[texts.length - 1] || '';
  if (!hasNoOrderQuantity(text) || !isPortionPriceQuestion(text)) return '';
  if (!includeOtherTopics && /출장비|최소\s*주문|합계|지역|장소|주소|일정|날짜|배식|시간|시각|전기|콘센트|220\s*V|가스|\bgas\b|발전기|현수막|배너|연락처|\d+\s*(?:월|시)/i.test(text)) return '';
  let pieces = portionRequest(text);
  const sizes = [...text.matchAll(OTHER_SIZES)].map((m) => key(m[0]));
  if (pieces === undefined) {
    const counts = [...new Set([...text.matchAll(/(?<![\d.])(\d+)\s*(?:ea\b|개)/gi)].map((m) => Number(m[1])))];
    if (counts.length) pieces = counts.length === 1 ? counts[0] : 'ambiguous';
  }
  if (pieces === undefined && !sizes.length) return '';
  const names = menuNames(menus);
  let candidates = mentionedMenus(text, names);
  if (!candidates.length) {
    for (let i = texts.length - 2; i >= 0 && !candidates.length; i--) candidates = mentionedMenus(texts[i], names);
  }
  if (candidates.length !== 1) return '';
  const menu = candidates[0][1];
  // 메뉴판에 있는 용량·길이·가짓수 그대로의 가격 문의는 기존 메뉴 안내로 보낸다.
  const standardSizes = [...menu.name.matchAll(OTHER_SIZES)].map((m) => key(m[0]));
  if (pieces === undefined && sizes.every((size) => standardSizes.includes(size))) return '';
  const priced = !sizes.length && eaCount(menu.name) ? pricePortion(menu, pieces) : { status: 'manager' };
  if (priced.status !== 'ok') return '요청하신 제공 구성의 단가는 담당자가 확인해 드려요.';
  return `${priced.name} 1인분 단가는 **${priced.price.toLocaleString('ko-KR')}원**이에요(부가세 별도).`;
}

// 앞 턴의 계산 표시명(예: 3ea)을 도구가 다시 보내면 실제 선택·복귀 기록이 있을 때만 기준 메뉴로 이어 준다.
function isPortionLabel(menu, label) {
  const pieces = eaCount(label);
  if (!menu || !pieces || !eaCount(menu.name)) return false;
  const adjusted = pricePortion(menu, pieces);
  return adjusted.status === 'ok' && key(adjusted.name) === key(label);
}

module.exports = { eaCount, pricePortion, portionRequest, portionRequests, baseName, portionUnitInfo, isPortionLabel, isPortionPriceQuestion };
