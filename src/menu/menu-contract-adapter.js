// src/menu/menu-contract-adapter.js
// 공통 메뉴 계약(보드 공개 투영) 읽기 어댑터 — 이슈 #238 1단계.
// MENU_SOURCE=contract 일 때만 menu-source.js가 이 파일을 씀. 기본(미설정)은 기존 site_menus 경로 그대로.
// 계약을 현재 site_menus 행 모양으로만 바꿈. 변환한 행은 menu-source.js의 build()가 수정 없이 처리하므로
// BASIC_MENU·ALIAS·CAT_INFO·SET_NOTES·NOT_SOLD·HIDDEN_EXTRAS가 그대로 정책 덮개로 남음(떡어 제외·부가세 계산도 그대로).
// min_servings·aliases·season·group_code·menu_code는 읽기만 하고 행에는 싣지 않음(CAT_INFO·ALIAS를 대체하지 않음).

// 계약 주소 — 미확정(보드 확정 전, 이슈 #238 준비 2 열린 질문 4). 환경변수로만 받고 기본값은 없음 → 비어 있으면 읽기 실패로 보고 기존 폴백을 탐
const CONTRACT_URL_ENV = 'MENU_CONTRACT_URL';   // 미확정
const TIMEOUT_MS = 4000;

// 기타비용 fee_code 허용 목록 — 줄 이름은 계약의 name을 그대로 쓰고(build가 name으로 gen·overHour 등을 판별), 코드는 모르는 값을 걸러내는 데만 씀
const FEE_CODES = new Set(['gen', 'overHour', 'print', 'sticker', 'monitor', 'sector', 'booth']);
// 출장비는 계약에 아직 자리가 없음(열린 질문 7) — 임시로 fee_code가 'travel_'로 시작하면 출장비(지역 = name)로 봄. 확정되면 고칠 것
const TRAVEL_PREFIX = 'travel_';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function assertShape(c) {
  if (!isObj(c)) throw new Error('메뉴 계약 형식 오류: 객체가 아님');
  if (c.schema_version == null || c.schema_version === '') throw new Error('메뉴 계약 형식 오류: schema_version 없음');
  if (!Array.isArray(c.menus) || !c.menus.length) throw new Error('메뉴 계약 형식 오류: menus 없음');
  if (!Array.isArray(c.fees)) throw new Error('메뉴 계약 형식 오류: fees 없음');
  for (const m of c.menus) {
    if (!isObj(m) || typeof m.name !== 'string' || !m.name || typeof m.category !== 'string' || !m.category) throw new Error('메뉴 계약 형식 오류: 메뉴 줄에 name·category 없음');
  }
  for (const f of c.fees) {
    if (!isObj(f) || typeof f.fee_code !== 'string' || typeof f.name !== 'string' || !f.name) throw new Error('메뉴 계약 형식 오류: 비용 줄에 fee_code·name 없음');
  }
}

// composition → 비고 글. seasonal은 "하절기: A / 동절기: B"(seasonNote가 읽는 모양), 그 밖은 text 그대로
function compositionNote(comp) {
  if (!isObj(comp)) return null;
  if (comp.type === 'seasonal') return `하절기: ${comp.summer} / 동절기: ${comp.winter}`;
  return typeof comp.text === 'string' ? comp.text : null;
}

// 가격 판정: 확정(fixed)+숫자만 단가. 미정·요청은 null + ask_staff(0원으로 만들지 않음). 진짜 0원은 fixed일 때만 0
// 결과 { skip:true } = 숫자가 아닌 가격 → 줄 건너뜀
function priceOf(price, status) {
  if (status === 'fixed') {
    if (isNum(price)) return { unit_price: price, price_status: 'fixed' };
    return { skip: true };
  }
  if (price != null && !isNum(price)) return { skip: true };
  return { unit_price: null, price_status: 'ask_staff' };
}

function contractToRows(contract) {
  assertShape(contract);
  const rows = [];
  const menus = contract.menus.map((m, i) => [m, i]).sort((a, b) => (Number(a[0].sort_order) || 0) - (Number(b[0].sort_order) || 0) || a[1] - b[1]);
  for (const [m] of menus) {
    // 요청 메뉴(scope request)의 가격은 공개 대상이 아님 → 값이 실려 와도 쓰지 않음
    const p = m.scope === 'basic' ? priceOf(m.price, m.price_status) : { unit_price: null, price_status: 'ask_staff' };
    if (p.skip) { console.warn('[menu-contract] 가격이 숫자가 아니라 건너뜀:', m.name); continue; }
    rows.push({
      category: m.category, name: m.name,
      spec: (isObj(m.serving) && m.serving.unit) || m.price_unit || '',
      unit_price: p.unit_price, type: 'menu', note: compositionNote(m.composition),
      price_status: p.price_status, sort_order: m.sort_order,
    });
  }
  for (const f of contract.fees) {
    const travel = f.fee_code.startsWith(TRAVEL_PREFIX);
    if (!travel && !FEE_CODES.has(f.fee_code)) { console.warn('[menu-contract] 알 수 없는 fee_code라 건너뜀:', f.fee_code); continue; }
    if (f.price != null && !isNum(f.price)) { console.warn('[menu-contract] 비용 가격이 숫자가 아니라 건너뜀:', f.fee_code); continue; }
    rows.push({
      category: travel ? '출장비' : '기타비용', name: f.name, spec: f.unit || '',
      unit_price: f.price == null ? null : f.price, type: 'extra', note: f.note == null ? null : f.note,   // note는 계약 필수 필드가 아님(선택)
      price_status: f.price == null ? 'ask_staff' : 'fixed', sort_order: f.sort_order == null ? null : f.sort_order,
    });
  }
  return rows;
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
    if (!rows.length) throw new Error('메뉴 계약이 비어 있음');
    return { rows, meta: { revision: contract.revision == null ? null : contract.revision, content_hash: contract.content_hash == null ? null : contract.content_hash } };
  } finally { clearTimeout(t); }
}

module.exports = { contractToRows, fetchContract, CONTRACT_URL_ENV };
