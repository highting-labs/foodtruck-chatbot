// 견적 엔진 결과를 보드에 저장하고 고객 응답에 필요한 값만 투영한다.
const { createHash } = require('node:crypto');
const { RULES } = require('../quote/quote-calc.js');
const { roughAmount } = require('../chat/contact-card.js');
const { EMAIL_SRC, PHONE_SRC } = require('../inquiry/contact.js');

const clean = (value) => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
const number = (value) => Number.isFinite(value) ? value : null;
const idOf = (row) => {
  const id = row?.id ?? row?.qid;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const category = (row) => row?.category ?? row?.cat;
const list = (value) => Array.isArray(value) ? value : [];
const choicesOf = (value) => list(value).map(clean).filter(Boolean);
const unique = (rows, match) => {
  const hits = rows.filter(match);
  return hits.length === 1 ? hits[0] : null;
};

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]));
}

const stableJson = (value) => JSON.stringify(sortedKeys(value));
const sha256 = (value) => createHash('sha256').update(stableJson(value)).digest('hex');

function catalogVersion({ menus, rows, travel, fees }) {
  const entries = [...list(rows), ...list(menus)].map((row) => stableJson({
    id: idOf(row), name: row.name, category: category(row), unit: row.spec ?? row.unit,
    price: row.unit_price ?? row.price, type: row.type, active: row.active,
  })).sort();
  return sha256({ entries, travel, fees });
}

function menuMatch(item, rows) {
  const suppliedId = item.id ?? item.qid;
  const id = idOf(item);
  if (suppliedId != null) {
    if (id == null) return { status: 'id_mismatch' };
    const row = unique(rows, (r) => idOf(r) === id);
    if (!row) return { status: 'id_mismatch' };
    if (row.active === false) return { status: 'inactive' };
    if (category(item) && category(item) !== category(row)) return { status: 'id_mismatch' };
    return { row, status: clean(item.name) !== clean(row.name) ? 'renamed' : 'ok' };
  }
  if (item.src !== 'v1_legacy') return { status: 'not_found' };
  const row = unique(rows, (r) => clean(r.name) === clean(item.name));
  if (!row) return { status: 'not_found' };
  return row.active === false ? { status: 'inactive' } : { row, status: 'legacy_matched' };
}

const MENU_TYPES = ['menu', 'set', 'drink'];
const REVIEW = new Set(['inactive', 'id_mismatch', 'not_found', 'below_min', 'bad_qty']);
function menuType(row, name, unit) {
  if (row?.type === 'set' || /세트|^분식 [234]종/.test(name)) return 'set';
  return row?.type === 'drink' || category(row) === '커피음료' || unit === '잔' ? 'drink' : 'menu';
}

// 현재 엔진은 요금별 합계만 운반한다. 요청 수량/계산 시간 또는 같은 메뉴판의 단가로 수량을 복원한다.
const FEES = [
  ['자가발전기', 'gen', /발전기/, '자가발전기 대여', '대'],
  ['추가시간', 'overHour', /시간추가/, '시간추가', '시간'],
  ['스티커', 'sticker', /스티커 추가/, '스티커 추가', '회'],
  ['섹터이동', 'sector', /섹터/, '섹터이동', '구역'],
  ['모니터', 'monitor', /모니터/, '모니터(영상재생) 추가', '대'],
  ['실내부스', 'booth', /실내부스/, '실내부스 pop up 등', '회'],
];

function feeQuantity(amount, unitPrice) {
  if (!(amount > 0 && unitPrice > 0)) return null;
  const qty = amount / unitPrice;
  return Number.isSafeInteger(qty) ? qty : null;
}

// opts.items = M0 입력 줄, opts.options = M0 옵션. rows는 ID를 포함해 호출자가 읽어 둔 보드 행이다.
function buildSnapshot(calcResult = {}, menuData = {}, opts = {}) {
  const rows = list(menuData.rows);
  const menus = [
    ...rows.filter((row) => MENU_TYPES.includes(row.type) && !['출장비', '기타비용', '부대', '서비스'].includes(category(row))),
    ...list(menuData.menus).filter((row) => !rows.some((raw) => raw.name === row.name && category(raw) === category(row))),
  ];
  const lines = [];
  function add(type, row, name, qty, unit, price, amount, choices = [], status) {
    const spec = clean(row?.spec ?? row?.unit);
    lines.push({
      no: lines.length + 1, type, qid: idOf(row), name: row?.name || name, spec, unit: spec || unit,
      qty: number(qty), price: number(price), unit_price: number(price), amount: number(amount),
      price_state: !Number.isFinite(amount) ? 'tbd' : amount === 0 ? 'zero' : 'priced',
      ...(choices.length ? { choices } : {}), ...(status ? { status } : {}),
    });
  }
  const requested = list(opts.items).map((item) => ({ item, ...menuMatch(item, menus) }));
  for (const item of list(calcResult.items)) {
    const name = clean(item.name ?? item.label);
    const qty = item.servings ?? item.qty;
    const index = requested.findIndex((entry) => entry.item.qty === qty &&
      clean(entry.row?.name ?? entry.item.name) === name);
    const pick = index >= 0 ? requested.splice(index, 1)[0] : null;
    const row = opts.items ? pick?.row : unique(menus, (entry) => clean(entry.name) === name && entry.active !== false);
    const status = REVIEW.has(pick?.item.status) ? pick.item.status : pick?.status ?? item.status
      ?? (opts.items ? 'not_found' : undefined);
    add(menuType(row, name, item.unit), row, name, qty, item.unit || '인분',
      item.unitPrice ?? item.price, item.amount, choicesOf(pick?.item.choices ?? item.choices), status);
  }
  for (const { item, row, status } of requested) {
    add(menuType(row, clean(item.name)), row, clean(item.name), item.qty, '인분', null, null,
      choicesOf(item.choices), item.status ?? (REVIEW.has(status) ? status : 'not_found'));
  }

  const costs = calcResult.costs || {};
  const optsQty = opts.options || {};
  const trucks = number(calcResult.trucks);
  function addCost(type, row, name, qty, unit, amount, choices) {
    add(type, row, name, qty, unit, amount === 0 ? 0 : qty > 0 && Number.isFinite(amount) ? amount / qty : null,
      amount, choices);
  }
  if (costs.최소주문맞춤 > 0) addCost('etc', null, '최소 주문 금액 맞춤', 1, '회', costs.최소주문맞춤);
  if (costs.출장비 > 0 || calcResult.travelPending || (calcResult.regionGroup && costs.출장비 === 0)) {
    const region = calcResult.travelEstimated ? '서울·경기남부' : calcResult.regionGroup || '출장비';
    const row = unique(rows, (r) => category(r) === '출장비' && r.name === region && r.active !== false);
    addCost('travel', row, region, trucks, '대', calcResult.travelPending ? null : costs.출장비);
  }

  const extraHours = Number.isFinite(calcResult.serveHours) ? Math.max(0, calcResult.serveHours - RULES.BASE_HOURS) : null;
  const quantities = { gen: 1, overHour: extraHours, sticker: optsQty.stickerBundles, sector: optsQty.sector,
    monitor: optsQty.monitor, booth: 1 };
  const feeRow = (key, pattern) => {
    const matches = rows.filter((r) => category(r) === '기타비용' && r.active !== false && pattern.test(r.name));
    return matches.length === 1 ? matches[0] : matches.length === 0 ? menuData.feeNotes?.[key] : null;
  };
  const feePrice = (key, row) => row?.unit_price ?? menuData.fees?.[key];
  for (const [cost, key, pattern, name, unit] of FEES) {
    const amount = costs[cost];
    const requestedQty = key === 'gen' || key === 'booth' ? optsQty[key === 'gen' ? 'generator' : 'booth'] : quantities[key];
    if (!(amount > 0 || (requestedQty > 0 && Number.isFinite(amount)))) continue;
    const row = feeRow(key, pattern);
    const unitPrice = feePrice(key, row);
    const qty = quantities[key] > 0 ? quantities[key] : feeQuantity(amount, unitPrice);
    addCost('option', row, name, qty, unit, amount === 0 && unitPrice !== 0 ? null : amount);
  }

  const banners = list(calcResult.banners);
  const sideChoices = (parts) => parts.map(({ f }) => ({ 좌측: '좌', 우측: '우' })[f]).filter(Boolean);
  const bannerQty = (parts) => parts.reduce((qty, part) => qty + (number(part.qty) ?? trucks ?? 1), 0);
  const paid = banners.filter((b) => b.free === false);
  const printed = feeRow('print', /출력물/);
  const printPrice = feePrice('print', printed);
  if (costs.X배너 > 0 || optsQty.xbanner > 0 || paid.length || costs.좌우현수막 > 0) {
    const xQty = optsQty.xbanner > 0 ? optsQty.xbanner : costs.X배너 > 0 ? feeQuantity(costs.X배너, printPrice) : 0;
    const sideQty = paid.length ? bannerQty(paid) : costs.좌우현수막 > 0 ? feeQuantity(costs.좌우현수막, printPrice) : 0;
    const amount = (number(costs.X배너) ?? 0) + (number(costs.좌우현수막) ?? 0);
    // 두 비용 모두 보드의 같은 출력물 행으로 들어간다.
    addCost('option', printed, '출력물 추가', xQty == null || sideQty == null ? null : xQty + sideQty, '장',
      amount === 0 && printPrice !== 0 ? null : amount, sideChoices(paid));
  }
  const free = banners.filter((b) => b.free === true);
  if (free.length) {
    const row = unique(rows, (r) => category(r) === '서비스' && r.name === '현수막 서비스' && r.active !== false);
    addCost('service', row, '현수막 서비스', bannerQty(free), '장', 0, sideChoices(free));
  }

  const subtotal = number(calcResult.subtotal);
  const vat = subtotal == null ? null : Math.round(subtotal * 0.1);
  const menu_version = opts.menuVersion ?? opts.menu_version ?? menuData.version ?? menuData.menu_version
    ?? catalogVersion(menuData);
  const review = calcResult.travelPending || calcResult.travelEstimated || list(calcResult.extraMenus).length > 0
    || lines.some((line) => REVIEW.has(line.status) || line.price_state === 'tbd');
  const quote_status = opts.quoteStatus ?? (subtotal == null ? 'consult' : review ? 'review' : 'ok');
  return {
    pricing_version: opts.pricingVersion ?? menuData.pricing_version ?? menu_version,
    menu_version, lines, subtotal, supply: subtotal, vat, total: subtotal == null ? null : subtotal + vat,
    quote_status, amount_state: subtotal == null ? 'tbd' : quote_status !== 'ok' || review ? 'partial' : 'final',
    verify_state: opts.verifyState ?? 'unverified',
  };
}

function phoneDigits(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return /^82(?=0?[1-8]\d{7,10}$)/.test(digits) ? '0' + digits.slice(2).replace(/^0/, '') : digits;
}

const powerValue = (value) => value === 'yes' || value === 'no' ? value : 'unknown';
function buildInfo(input = {}) {
  const { contact, event, power, request } = input;
  const date = clean(event?.date);
  const date_tbd = date === 'undecided' || (!date && event?.date_tbd === true);
  return {
    contact: { name: clean(contact?.name), phone: phoneDigits(contact?.phone), email: clean(contact?.email) },
    event: {
      date: date_tbd ? null : date || null, date_tbd,
      start: clean(event?.start) || null, end: clean(event?.end) || null,
      region: clean(event?.region), region_label: clean(event?.region_label),
      loc: clean(event?.loc), address: clean(event?.address),
    },
    power: { elec: powerValue(power?.elec), gas: powerValue(power?.gas) },
    request: { inquiry: clean(request?.inquiry), offMenu: clean(request?.offMenu), note: clean(request?.note) },
  };
}

// 옵션은 계산된 요금 줄 대신 입력값을 써야 가격 변경에 따라 지문이 변하지 않는다.
function semanticFp(snapshotItems = [], info = {}) {
  const { contact, event, power, request } = buildInfo(info);
  const { region_label, ...eventFields } = event;
  const items = Array.isArray(snapshotItems) ? snapshotItems : snapshotItems.items
    ?? list(snapshotItems.lines).filter((line) => MENU_TYPES.includes(line.type));
  const itemKeys = items.map((item) => {
    const id = idOf(item);
    return stableJson({
      id, ...(id == null ? { name: clean(item.name), cat: clean(category(item)) } : {}),
      qty: number(item.qty ?? item.servings), ea: number(item.ea), choices: choicesOf(item.choices).sort(),
    });
  }).sort();
  const options = snapshotItems.options || {};
  return sha256({
    items: itemKeys,
    options: {
      bannerLeft: options.bannerLeft === true, bannerRight: options.bannerRight === true,
      xbanner: number(options.xbanner) ?? 0, stickerBundles: number(options.stickerBundles) ?? 0,
      sector: number(options.sector) ?? 0, monitor: number(options.monitor) ?? 0,
      booth: number(options.booth) ?? 0, generator: options.generator === true, ownGenerator: options.ownGenerator === true,
    },
    event: eventFields, power, contact: { ...contact, email: contact.email.toLowerCase() }, request,
  });
}

const EMAIL = new RegExp(`^${EMAIL_SRC}$`);
const PHONE_PREFIX = /^(?:(010|070|050\d?)\d{8}|(01[16789]|02|0[3-6][1-5]|080)\d{7,8}|(1[568]\d{2})\d{4})$/;
function maskContact(contact = {}) {
  const name = [...clean(contact?.name)][0];
  const phone = phoneDigits(contact?.phone);
  const [, mobile, landline, service] = PHONE_PREFIX.exec(phone) || [];
  const prefix = mobile || landline || service;
  const email = clean(contact?.email);
  return {
    name: name ? name + '*' : '',
    phone: prefix ? `${prefix}-****-${phone.slice(-4)}` : '',
    email: EMAIL.test(email) ? email[0] + '*' + email.slice(email.indexOf('@')) : '',
  };
}

// 기존 휴대폰·유선 패턴에 대표번호, 070·050·080, +82의 괄호 표기를 더한다.
const OTHER_PHONE_SRC = String.raw`\+?82[-\s.]?\(?0?\)?[-\s.]?(?:1[016789]|2|[3-6][1-5]|70|50\d?|80)[-\s.]?\d{3,4}[-\s.]?\d{4}|0(?:70|50\d?|80)[-\s.]?\d{3,4}[-\s.]?\d{4}|1[568]\d{2}[-\s.]?\d{4}`;
const CONTACT = new RegExp(`${EMAIL_SRC}|(?<!\\d)(?:${OTHER_PHONE_SRC}|${PHONE_SRC})(?!\\d)`, 'g');
function maskFreeText(text) {
  return typeof text === 'string' ? text.replace(CONTACT, '[연락처 가림]') : '';
}

const MONEY_TEXT = /[₩$]\s*\d|\d[\d,.\s]*(?:억(?:\s*\d+)?|만(?:\s*\d+)?|천)?\s*(?:원|KRW|won)/i;
function publicView(snapshot, info, { gate = 'ask' } = {}) {
  const quote = snapshot || {};
  const subtotal = number(quote.subtotal ?? quote.supply);
  const consult = quote.quote_status === 'consult';
  if (gate === 'range') {
    return consult || subtotal == null ? {} : { approx: `대략 ${roughAmount({ subtotal })[0] / 10000}만 원(확정 전)` };
  }
  const open = gate === 'open';
  const showMoney = open && !consult;
  const { contact, event, request } = buildInfo(info || {});
  const safeText = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) =>
    [key, typeof value === 'string' ? maskFreeText(value) : value]));
  const response = { contact_masked: maskContact(contact), event: safeText(event), request: safeText(request) };
  for (const key of ['sid', 'status', 'quote_status', 'status_for_customer']) {
    if (typeof quote[key] === 'string') response[key] = maskFreeText(quote[key]);
  }
  if (Number.isInteger(quote.rev)) response.rev = quote.rev;
  if (snapshot) response.lines = list(quote.lines).map((line) => {
    const result = { qid: idOf({ id: line.qid }), name: maskFreeText(line.name), qty: number(line.qty), unit: maskFreeText(line.unit) };
    if (typeof line.status === 'string') result.status = maskFreeText(line.status);
    if (typeof line.message === 'string' && (showMoney || !MONEY_TEXT.test(line.message))) {
      result.message = maskFreeText(line.message);
    }
    if (showMoney) {
      result.price = number(line.price ?? line.unit_price);
      result.amount = number(line.amount);
    }
    return result;
  });
  if (showMoney && subtotal != null) {
    response.subtotal = subtotal;
    if (Number.isFinite(quote.vat)) response.vat = quote.vat;
    if (Number.isFinite(quote.total)) response.total = quote.total;
  }
  if (!open) response.gated = 'ask';
  return response;
}

module.exports = { buildSnapshot, buildInfo, semanticFp, maskContact, publicView, maskFreeText };
