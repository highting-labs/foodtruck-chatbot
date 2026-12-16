// src/menu/menu-contract-adapter.js
// 공통 메뉴 계약(보드 공개 투영) 읽기 어댑터 — 이슈 #238 1단계.
// MENU_SOURCE=contract 일 때만 menu-source.js가 이 파일을 씀. 기본(미설정)은 기존 site_menus 경로 그대로.
// 계약을 현재 site_menus 행 모양으로만 바꿈. 변환한 행은 menu-source.js의 build()가 수정 없이 처리하므로
// BASIC_MENU·ALIAS·CAT_INFO·SET_NOTES·NOT_SOLD·HIDDEN_EXTRAS가 그대로 정책 덮개로 남음(떡어 제외·부가세 계산도 그대로).
// min_servings·aliases·season·group_code는 읽기만 하고 행에는 싣지 않음(CAT_INFO·ALIAS를 대체하지 않음).
//
// 엄격 검증: 필수 값이 틀리면 줄만 빼고 정상(live)으로 처리하지 않고 계약 읽기 전체를 실패시킴(throw → 호출 쪽이 직전 캐시·사본으로 폴백).

// 계약 주소 — 미확정(보드 확정 전, 이슈 #238 준비 2 열린 질문 4). 환경변수로만 받고 기본값은 없음 → 비어 있으면 읽기 실패로 보고 기존 폴백을 탐
const CONTRACT_URL_ENV = 'MENU_CONTRACT_URL';   // 미확정
const KNOWN_SCHEMA_VERSIONS = [1];              // 미확정 — 보드가 버전을 확정하면 갱신. 목록에 없는 값은 읽기 실패
const TIMEOUT_MS = 4000;

// 공개 대상 scope(미확정 — 보드 확정 전). 아래 제외 scope는 알려진 값이지만 챗봇에 싣지 않음(extras에도 넣지 않음). 그 밖의 모르는 scope도 같게 완전히 제외
const SCOPES = ['basic', 'request'];
const EXCLUDED_SCOPES = ['legacy', 'retired', 'internal'];
const PRICE_STATUSES = ['fixed', 'ask_staff', 'request'];   // 미확정

// 필수 기타비용 fee_code = 계산에 쓰는 비용 키(quote-calc의 fees.gen·overHour·print·sticker·sector·monitor·booth)와 일대일 — 하나라도 없거나 값이 틀리면 계약 전체 실패(금액 계산이 0원으로 빠지는 것을 막음)
// build()는 줄 이름(name) 정규식(menu-source.js FEE_KEYS)으로 키를 다시 정하므로, 코드와 이름이 가리키는 키가 같은지도 검증함(임시 매핑 — 실제 계약 확정 전)
const FEE_CODES = ['gen', 'overHour', 'print', 'sticker', 'monitor', 'sector', 'booth'];
const feeKeyOfName = (name) => ((require('./menu-source.js').FEE_KEYS.find(([, re]) => re.test(name))) || [])[0];
// 출장비는 계약에 아직 자리가 없음(열린 질문 7) — 임시로 fee_code가 'travel_'로 시작하면 출장비(지역 = name)로 봄. 확정되면 고칠 것
const TRAVEL_PREFIX = 'travel_';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const bad = (msg) => { throw new Error('메뉴 계약 오류: ' + msg); };

function validateTop(c) {
  if (!isObj(c)) bad('객체가 아님');
  if (!KNOWN_SCHEMA_VERSIONS.includes(c.schema_version)) bad('알 수 없는 schema_version ' + String(c.schema_version));
  if (!Array.isArray(c.menus) || !c.menus.length) bad('menus 없음');
  if (!Array.isArray(c.fees)) bad('fees 없음');
}

// composition → 비고 글. seasonal은 "하절기: A / 동절기: B"(seasonNote가 읽는 모양), text가 있으면 그대로.
// choice·set_options·buffet 같은 구조는 아직 지원하지 않음 → 비고를 만들지 않음(자동 확약 근거로 쓰지 않음)
function compositionNote(comp) {
  if (comp == null) return null;
  if (!isObj(comp)) bad('composition 형식');
  if (comp.type === 'seasonal') {
    if (!isStr(comp.summer) || !isStr(comp.winter)) bad('seasonal composition에 summer·winter 필요');
    return `하절기: ${comp.summer} / 동절기: ${comp.winter}`;
  }
  return typeof comp.text === 'string' ? comp.text : null;
}

// 메뉴 한 줄 → 행. 가격 규칙:
//  - basic + fixed + 숫자 > 0 → 단가
//  - basic + fixed + 0원 → 승인된 정책이 없으므로 '미정'과 같게 취급(null + ask_staff) — 신규 자동 견적에서 제외(기본 메뉴는 build가 건너뜀). 0원으로 계산되지 않음
//  - basic + fixed인데 가격이 없거나 숫자가 아님 → 계약 전체 실패
//  - 제공 수량(serving.quantity)이 1이 아닌 구조는 아직 지원하지 않음 → null + ask_staff(자동 확약 제외)
//  - request scope 또는 ask_staff/request 상태 → null + ask_staff(실려 온 가격은 쓰지 않음)
function menuRow(m) {
  if (!isStr(m.name) || !isStr(m.category)) bad('메뉴 줄에 name·category 필요 (' + m.menu_code + ')');
  if (!PRICE_STATUSES.includes(m.price_status)) bad('알 수 없는 price_status ' + String(m.price_status) + ' (' + m.menu_code + ')');
  if (m.price != null && !isNum(m.price)) bad('가격이 숫자가 아님 (' + m.menu_code + ')');
  if (!isObj(m.serving) || !Number.isInteger(m.serving.quantity) || m.serving.quantity < 1 || !isStr(m.serving.unit)) bad('serving 형식 (' + m.menu_code + ')');
  if (m.min_servings != null && !(Number.isInteger(m.min_servings) && m.min_servings > 0)) bad('min_servings 형식 (' + m.menu_code + ')');
  const note = compositionNote(m.composition);
  let unit_price = null, price_status = 'ask_staff';
  if (m.scope === 'basic' && m.price_status === 'fixed') {
    if (m.price == null) bad('확정 가격이 비어 있음 (' + m.menu_code + ')');
    if (m.price > 0 && m.serving.quantity === 1) { unit_price = m.price; price_status = 'fixed'; }
  }
  return { category: m.category, name: m.name, spec: m.serving.unit, unit_price, type: 'menu', note, price_status, sort_order: m.sort_order };
}

function feeRows(fees) {
  const rows = [], seen = new Set(), names = new Set();
  for (const f of fees) {
    if (!isObj(f) || !isStr(f.fee_code)) bad('비용 줄에 fee_code 필요');
    const travel = f.fee_code.startsWith(TRAVEL_PREFIX);
    if (!travel && !FEE_CODES.includes(f.fee_code)) { console.warn('[menu-contract] 알 수 없는 fee_code라 건너뜀:', f.fee_code); continue; }
    if (seen.has(f.fee_code)) bad('fee_code 중복 ' + f.fee_code);
    seen.add(f.fee_code);
    if (!isStr(f.name) || !isStr(f.unit)) bad('비용 줄에 name·unit 필요 (' + f.fee_code + ')');
    if (!travel && feeKeyOfName(f.name) !== f.fee_code) bad('비용 이름이 fee_code와 맞지 않음 (' + f.fee_code + ' ← ' + f.name + ')');
    if (travel) { if (names.has(f.name)) bad('출장비 권역 이름 중복 ' + f.name); names.add(f.name); }
    if (travel ? !(f.price === null || (isNum(f.price) && f.price > 0)) : !(isNum(f.price) && f.price > 0)) bad('비용 가격이 올바르지 않음 (' + f.fee_code + ')');   // 출장비 null = 별도 안내(제주 등)만 허용
    if (f.note != null && typeof f.note !== 'string') bad('비용 note 형식 (' + f.fee_code + ')');
    rows.push({ category: travel ? '출장비' : '기타비용', name: f.name, spec: f.unit, unit_price: f.price, type: 'extra', note: f.note == null ? null : f.note, price_status: f.price == null ? 'ask_staff' : 'fixed', sort_order: f.sort_order == null ? null : f.sort_order });
  }
  for (const code of FEE_CODES) if (!seen.has(code)) bad('필수 비용 없음: ' + code);
  if (![...seen].some((c) => c.startsWith(TRAVEL_PREFIX))) bad('출장비 없음');
  return rows;
}

function contractToRows(contract) {
  validateTop(contract);
  const codes = new Set();
  const live = [];
  contract.menus.forEach((m, i) => {
    if (!isObj(m) || !isStr(m.menu_code)) bad('메뉴 줄에 menu_code 필요');
    if (codes.has(m.menu_code)) bad('menu_code 중복 ' + m.menu_code);
    codes.add(m.menu_code);
    // 제외 scope·모르는 scope는 줄 전체를 싣지 않음(menus·extras 어디에도 없음). 이 줄들의 나머지 값은 보지 않음
    if (!SCOPES.includes(m.scope)) { if (!EXCLUDED_SCOPES.includes(m.scope)) console.warn('[menu-contract] 알 수 없는 scope라 제외:', m.menu_code, String(m.scope)); return; }
    live.push([m, i]);
  });
  live.sort((a, b) => (Number(a[0].sort_order) || 0) - (Number(b[0].sort_order) || 0) || a[1] - b[1]);
  const rows = live.map(([m]) => menuRow(m));
  return rows.concat(feeRows(contract.fees));
}

// 계약 읽기. 실패(주소 없음·네트워크·비정상 응답·빈 본문·형식 오류·시간 초과)는 모두 throw → 호출 쪽이 기존 폴백(직전 캐시 → 사본)
async function fetchContract(headers) {
  const url = process.env[CONTRACT_URL_ENV];
  if (!url) throw new Error('메뉴 계약 주소 미설정(' + CONTRACT_URL_ENV + ')');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: headers || {}, signal: ctl.signal });
    if (!r.ok) throw new Error('메뉴 계약 응답 ' + r.status);
    const contract = await r.json();
    const rows = contractToRows(contract);
    if (!rows.some((x) => x.type === 'menu')) throw new Error('메뉴 계약에 공개 메뉴가 없음');
    // revision·content_hash는 추적용 기록일 뿐 캐시 재사용·신뢰 판단에 쓰지 않음(정규화·해시 계약 확정 전)
    return { rows, meta: { revision: contract.revision == null ? null : contract.revision, content_hash: contract.content_hash == null ? null : contract.content_hash } };
  } finally { clearTimeout(t); }
}

module.exports = { contractToRows, fetchContract, CONTRACT_URL_ENV, KNOWN_SCHEMA_VERSIONS, FEE_CODES };
