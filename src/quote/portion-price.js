// 제공 개수 조절: 12-03 사용자 확정. 보드 메뉴명에 명시된 ea 수량만 기준으로 삼는다.
// 인분과 개수는 별개. cm/cc/oz/종, 개수 없는 메뉴, 추가 요청 메뉴는 비례 단가 적용 금지.
const EA = /(\d+)\s*ea\b/gi;
const key = s => String(s || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
const baseName = s => key(String(s || '').split('(')[0]);
function eaCount(name) {
  const matches = [...String(name || '').matchAll(EA)];
  if (matches.length !== 1) return null;
  const n = Number(matches[0][1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
function pricePortion(menu, pieces) {
  const base = eaCount(menu.name);
  if (pieces === undefined || pieces === null || pieces === base) return {status:'ok',name:menu.name,price:menu.price};
  // 감소 예시만 확정됨. 증량/원 미만 단가/잘못된 수량은 임의 확정하지 않는다.
  if (!base || !Number.isSafeInteger(pieces) || pieces < 1 || pieces > base ||
      !Number.isSafeInteger(menu.price) || menu.price <= 0 || !Number.isSafeInteger(menu.price * pieces) ||
      (menu.price * pieces) % base !== 0) return {status:'manager',name:menu.name,pieces,base};
  return {status:'ok',name:menu.name.replace(EA, pieces+'ea'),price:menu.price*pieces/base,base,pieces};
}
// 실제 사용자 발화에서만 추출한다. 모델이 pieces/단가를 만들어 넘겨도 쓰지 않는다.
// "N개씩", "N개를 M개로", "1인분에 N개"처럼 제공 개수임이 명백한 표현만.
function portionRequest(text) {
  const s = String(text || '');
  if (/말고|아니라|제외|취소/.test(s) && !/\d+\s*개\s*(?:말고|대신)\s*\d+\s*개/.test(s)) return undefined;
  if (/(?:기본\s*(?:구성|개수)|원래\s*(?:구성|개수)|원래대로|기존대로)/.test(s) && !/시간|지역|현수막|음료\s*구성/.test(s)) return null;
  if (/(?:약|대략)\s*\d+\s*개씩|\d+\s*[~～–-]\s*\d+\s*개씩/.test(s)) return 'ambiguous';
  const patterns = [/\d+\s*(?:개|ea)\s*(?:를|에서|말고|대신)\s*(\d+)\s*(?:개|ea)\s*(?:로|씩)?/gi, /(?:1\s*인분|한\s*인분|한\s*사람당|1\s*인당|인분당)\s*(?:에|은|는|:)?\s*(\d+)\s*(?:개|ea)/gi, /(\d+)\s*(?:개|ea)\s*씩/g];
  const values = [];
  for (const re of patterns) for (const m of s.matchAll(re)) values.push(Number(m[1]));
  // 원래 메뉴명 '(5ea)'와 변경 요청 '3개씩'이 함께 있으면 변경 요청 우선.
  if (!values.length) for (const m of s.matchAll(/\(\s*(\d+)\s*ea\s*\)/gi)) values.push(Number(m[1]));
  if (!values.length) return undefined;
  return new Set(values).size === 1 ? values[0] : 'ambiguous';
}
// 각 발화의 메뉴명과 명시적 제공 개수를 연결. 다른 메뉴로 바꾼 뒤의 무명 수량은
// 직전 명시 메뉴에만 적용. 복수 메뉴/수량 문맥은 임의 연결하지 않는다.
function portionRequests(texts, menus) {
  const result = new Map();
  const names = [...new Map((menus || []).map(m => [baseName(m.name),m.name])).entries()].filter(([n])=>n.length>=2).sort((a,b)=>b[0].length-a[0].length);
  let current = [];
  for (const t of texts || []) {
    const s = key(t);
    const mentioned = names.filter(([n])=>s.includes(n)).filter(([n])=>!names.some(([other])=>other.length>n.length && other.includes(n) && s.includes(other)));
    if (mentioned.length) current = mentioned.map(([n])=>n);
    const p = portionRequest(t);
    if (p !== undefined && current.length===1) {
      const menu = names.find(([n])=>n===current[0]);
      if (p === null) result.delete(current[0]);
      else if (eaCount(menu?.[1])) result.set(current[0],p);
      else if (/1\s*인분|한\s*인분|한\s*사람당|1\s*인당|인분당/.test(String(t))) result.set(current[0],'ambiguous');
    } else if (p !== undefined && p !== null && current.length>1) {
      // 여러 메뉴에 대한 제공 수량을 연결할 수 없으면 해당 ea 메뉴의 임의 계산을 중단한다.
      for (const n of current) if (eaCount(names.find(([k])=>k===n)?.[1])) result.set(n,'ambiguous');
    }
  }
  return result;
}
module.exports = { eaCount, pricePortion, portionRequest, portionRequests, baseName };
