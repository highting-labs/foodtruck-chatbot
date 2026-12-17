// 홈페이지 간편견적 입력과 메뉴 줄 판정(M0 §2-3·§2-4). 금액은 서버 메뉴판과 공용 계산기에서만 온다.
const { createHash } = require('node:crypto');
const { getMenuData } = require('../menu/menu-source.js');
const { calc, phoneProblem } = require('../quote/quote-calc.js');
const { FRESH_MS } = require('../quote/quick-verify.js');
const { EMAIL_SRC } = require('../inquiry/contact.js');
const { maskFreeText, buildInfo, buildSnapshot } = require('./snapshot.js');

const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' ? v.normalize('NFC').trim() : '';
const tidy = (v) => text(v).replace(/\s+/g, ' ');
const int = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const catOf = (m) => m.cat ?? m.category;
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const FEE_CATS = ['출장비', '기타비용', '부대', '서비스'];
const CHOICES = new Map([['실속세트(커피음료 2종)', 2], ['간편세트(커피음료 4종)', 4], ['베이직세트(커피음료 7종)', 7]]);
const REVIEW = new Set(['inactive', 'id_mismatch', 'not_found', 'below_min']);
const EMAIL = new RegExp(`^${EMAIL_SRC}$`);

let loadMenus = getMenuData;
function setMenuSource(fn) { loadMenus = fn || getMenuData; }
const getQuickMenuData = () => loadMenus();

function readBody(body) {
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return null; }
  }
  return object(body) ? body : null;
}

function maskRequest(input) {
  if (!object(input?.request)) return input;
  return { ...input, request: Object.fromEntries(Object.entries(input.request).map(([key, value]) =>
    [key, typeof value === 'string' ? maskFreeText(value) : value])) };
}

function readContact(raw, fields) {
  const field = (name, reason) => fields.push({ field: `contact.${name}`, reason });
  const name = tidy(raw?.name), phone = text(raw?.phone), email = text(raw?.email).toLowerCase();
  if (!name || name.length > 60) field('name', 'invalid');
  if (!/^[+\d\s().-]+$/.test(phone) || phone.length > 24 || phoneProblem(phone)) field('phone', 'invalid');
  if (raw?.email != null && (typeof raw.email !== 'string' || email.length > 120 || (email && !EMAIL.test(email)))) field('email', 'invalid');
  return buildInfo({ contact: { name, phone, email } }).contact;
}

function readQuickInput(raw, data, now = Date.now()) {
  const fields = [];
  const add = (field, reason = 'invalid') => fields.push({ field, reason });
  if (!object(raw)) return { fields: [{ field: 'input', reason: 'required' }] };
  const { event = {}, power = {}, options = {}, request = {} } = raw;
  for (const [key, value] of Object.entries({ event, power, options, request })) if (!object(value)) add(key);

  const date = text(event?.date);
  if (date !== 'undecided') {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) add('event.date');
    else if (date < new Date(now + 9 * 3600000).toISOString().slice(0, 10)) add('event.date', 'past');
  }
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const start = text(event?.start), end = text(event?.end);
  if (!clock.test(start)) add('event.start');
  if (!clock.test(end) || end === start) add('event.end');
  const loc = text(event?.loc);
  if (!['확정', '미정', '허가필요'].includes(loc)) add('event.loc');
  const region = text(event?.region);
  const regionLabel = Object.keys(data.travel || {}).find((label) => label === region
    || (data.travelIds?.[label] != null && String(data.travelIds[label]) === region));
  if ((event?.region != null && typeof event.region !== 'string') || (region && !regionLabel)) add('event.region');

  const sized = (v, max, field) => {
    if (v == null) return '';
    if (typeof v !== 'string' || v.length > max) add(field);
    return tidy(v);
  };
  const address = maskFreeText(sized(event?.address, 200, 'event.address'));
  const normalizedPower = {}, normalizedOptions = {}, normalizedRequest = {};
  for (const key of ['elec', 'gas']) {
    const v = power?.[key] ?? 'unknown';
    if (!['yes', 'no', 'unknown'].includes(v)) add(`power.${key}`);
    normalizedPower[key] = v;
  }
  for (const key of ['bannerLeft', 'bannerRight']) {
    const v = options?.[key] ?? false;
    if (typeof v !== 'boolean') add(`options.${key}`);
    normalizedOptions[key] = v;
  }
  for (const [key, max] of Object.entries({ xbanner: 50, stickerBundles: 50, sector: 20, monitor: 20 })) {
    const v = options?.[key] ?? 0;
    if (!int(v, 0, max)) add(`options.${key}`);
    normalizedOptions[key] = v;
  }
  for (const [key, max] of Object.entries({ inquiry: 1000, offMenu: 500, note: 1000 })) {
    normalizedRequest[key] = sized(request?.[key], max, `request.${key}`);
  }

  if (!Array.isArray(raw.items) || raw.items.length > 10) add('items');
  const menus = data.menus || [];
  const legacyCatalog = menus.length > 0 && menus.every((m) => m.id == null);
  const ids = new Set();
  const items = [], picks = [];
  for (const [idx, value] of (Array.isArray(raw.items) ? raw.items.slice(0, 10) : []).entries()) {
    const field = `items[${idx}]`;
    if (!object(value)) { add(field); continue; }
    const { qty, src } = value;
    const id = value.id ?? null;
    const name = maskFreeText(text(value.name));
    const cat = text(value.cat);
    if ((value.name != null && typeof value.name !== 'string') || name.length > 80) add(`${field}.name`);
    if (value.cat != null && (typeof value.cat !== 'string' || cat.length > 80)) add(`${field}.cat`);
    if (src != null && !['v2', 'v1_legacy'].includes(src)) add(`${field}.src`);
    if (validId(id) && ids.has(id)) add(`${field}.id`, 'duplicate');
    if (validId(id)) ids.add(id);
    const choices = Array.isArray(value.choices) ? value.choices.map((choice) => maskFreeText(text(choice))) : [];
    if (value.choices != null && (!Array.isArray(value.choices) || choices.some((c) => !c || c.length > 80))) add(`${field}.choices`);
    items.push({ id, name, qty, choices, ...(cat ? { cat } : {}), ...(src ? { src } : {}) });

    let status, row, message = '';
    if (!int(qty, 1, 100000)) {
      status = 'bad_qty';
      add(`${field}.qty`, status);
    } else {
      const idLookup = id != null && !legacyCatalog;
      const nameLookup = !!name && (id != null || src !== 'v2');
      const hits = idLookup ? menus.filter((m) => validId(id) && m.id === id)
        : nameLookup ? menus.filter((m) => text(m.name) === name) : [];
      row = hits.length === 1 ? hits[0] : null;
      if (!row) status = idLookup ? 'id_mismatch' : 'not_found';
      else if (FEE_CATS.includes(catOf(row)) || (idLookup && cat && cat !== catOf(row))) status = 'id_mismatch';
      else if (row.active === false) status = 'inactive';
      else {
        const min = Math.max(50, row.min || 0, data.cats?.find((c) => c.cat === catOf(row))?.min || 0);
        const pickCount = row.pick_count === undefined ? CHOICES.get(row.name) : row.pick_count;
        if (Number.isSafeInteger(pickCount) && choices.length !== pickCount) add(`${field}.choices`, 'pick_count');
        if (qty < min) { status = 'below_min'; message = `최소 수량은 ${min}입니다.`; }
        else if (!idLookup) status = 'legacy_matched';
        else status = name && name !== text(row.name) ? 'renamed' : 'ok';
      }
    }
    if (status === 'renamed') message = `현재 이름: ${row.name}`;
    else if (status === 'inactive') message = '판매가 끝났어요. 빼거나 담당자 확인으로 접수해 주세요.';
    else if (status === 'id_mismatch') message = '메뉴를 다시 골라 주세요.';
    else if (status === 'not_found') message = '담당자 확인이 필요해요.';
    const line = { id: row ? row.id ?? null : validId(id) ? id : null,
      name: maskFreeText(row && status !== 'id_mismatch' ? row.name : name), status, qty,
      unit: maskFreeText(row?.spec || row?.unit || ''), message: maskFreeText(message) };
    const priced = row && ['ok', 'renamed', 'legacy_matched', 'below_min'].includes(status) && Number.isFinite(row.price) && row.price >= 0;
    picks.push({ line, row, priced, choices });
  }
  const input = { items, event: { date, start, end, region, loc, address }, power: normalizedPower, options: normalizedOptions,
    request: normalizedRequest, people: maskFreeText(sized(raw.people, 80, 'people')), from: text(raw.from) || 'direct' };
  if (!['basket', 'case', 'coffee', 'snack', 'set', 'direct'].includes(input.from)) add('from');
  return { fields, input, regionLabel, picks };
}

function toQuickCalc({ input, regionLabel, picks }) {
  const { event, power, options, request } = input;
  const startH = Number(event.start.slice(0, 2));
  // 기록은 분 단위로 유지한다. 날짜 넘김은 분까지 보고 요금은 기존 시 단위로 계산한다.
  const endH = Number(event.end.slice(0, 2)) + (event.end < event.start ? 24 : 0);
  return {
    items: picks.filter(({ priced }) => priced).map(({ row, line }) => ({ name: row.name, price: row.price, qty: line.qty, cat: catOf(row) })),
    region: regionLabel, loc: event.loc, startH, endH,
    elecOk: power.elec !== 'no', sides: { 좌: options.bannerLeft, 우: options.bannerRight },
    xbannerQty: options.xbanner, stickerBundles: options.stickerBundles, sectorQty: options.sector, monitorQty: options.monitor,
    offMenu: request.offMenu,
  };
}

function menuVersion(data) {
  // C3 /api/menus의 판과 같은 입력·형식을 사용한다.
  const rows = (data.menus || []).map((m) => [m.id, m.name, m.price]).concat(
    Object.entries(data.travel || {}).map(([k, v]) => ['t', k, v]), Object.entries(data.fees || {}).map(([k, v]) => ['f', k, v]));
  return data.version ?? data.menu_version ?? createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
}

function calculateQuick(parsed, data, now = Date.now()) {
  const quick = toQuickCalc(parsed);
  const { input, picks, regionLabel } = parsed;
  const fee = (k) => Number.isFinite(data.fees?.[k]) && data.fees[k] > 0 ? data.fees[k] : 0;
  const fees = Object.fromEntries(['gen', 'overHour', 'print', 'sticker', 'sector', 'monitor'].map((key) => [key, fee(key)]));
  const c = calc({ ...quick, travel: data.travel }, fees);
  const travelPending = !regionLabel || data.travel?.[regionLabel] == null;
  const menuReview = picks.some(({ line, priced }) => REVIEW.has(line.status) || !priced);
  const missingFee = (!quick.elecOk && !fees.gen) || (c.extraHours > 0 && !fees.overHour)
    || ((quick.xbannerQty || c.bannerRows.some((b) => !b.free)) && !fees.print)
    || (quick.stickerBundles && !fees.sticker) || (quick.sectorQty && !fees.sector) || (quick.monitorQty && !fees.monitor);
  const at = Date.parse(data.at || '');
  const review = travelPending || input.power.elec === 'unknown' || missingFee || quick.offMenu
    || data.source === 'snapshot' || !Number.isFinite(at) || now - at > FRESH_MS;
  const status = menuReview ? 'review' : !c.eligible ? 'consult' : review ? 'review' : 'ok';
  return { c, status, travelPending };
}

function quickSnapshot(parsed, data, { c, status, travelPending }) {
  const { picks, input, regionLabel } = parsed;
  const version = menuVersion(data);
  const feeNotes = Object.fromEntries(Object.entries(data.feeNotes || {}).map(([key, row]) => [key, { ...row, id: data.feeIds?.[key] ?? row.id }]));
  const travelRows = Object.entries(data.travelIds || {}).map(([name, id]) => ({ id, name, category: '출장비' }));
  const rows = [...(data.rows || []), ...travelRows.filter(({ name }) => !(data.rows || []).some((row) => catOf(row) === '출장비' && row.name === name))];
  const result = c.eligible ? {
    subtotal: c.subtotal, trucks: c.trucks, serveHours: c.hours, regionGroup: regionLabel, travelPending,
    costs: { 출장비: c.travel, 자가발전기: c.gen, 추가시간: c.overFee, X배너: c.xb, 스티커: c.stk,
      섹터이동: c.sector, 모니터: c.monitor, 좌우현수막: c.bannerCost },
    banners: c.bannerRows,
  } : {};
  const snapshot = buildSnapshot(result, { ...data, rows, feeNotes }, {
    options: { ...input.options, generator: input.power.elec === 'no' }, menuVersion: version, quoteStatus: status,
    verifyState: status === 'ok' ? 'verified' : status,
  });
  // 이미 ID로 검증한 줄을 다시 이름으로 찾지 않는다. 가격을 못 낸 줄도 접수 회차에 남긴다.
  let calculatedIndex = 0;
  const items = picks.map(({ line, row, priced, choices }, index) => {
    const calculated = priced ? c.items[calculatedIndex++] : null;
    const price = c.eligible ? calculated?.price ?? null : null;
    const type = row?.type === 'set' || /세트|^분식 [234]종/.test(line.name) ? 'set'
      : row?.type === 'drink' || line.unit === '잔' || catOf(row || {}) === '커피음료' ? 'drink' : 'menu';
    return { no: index + 1, type, qid: line.status === 'id_mismatch' ? null : line.id, name: line.name, unit: line.unit, spec: line.unit, qty: line.qty,
      price, unit_price: price, amount: price == null ? null : calculated.amount, price_state: price == null ? 'tbd' : price === 0 ? 'zero' : 'priced',
      status: line.status, message: line.message, ...(choices.length ? { choices } : {}) };
  });
  return { ...snapshot, lines: [...items, ...snapshot.lines.map((line) => ({ ...line, no: line.no + items.length }))] };
}

module.exports = { readBody, maskRequest, readContact, readQuickInput, toQuickCalc, calculateQuick, quickSnapshot,
  menuVersion, getQuickMenuData, setMenuSource };
