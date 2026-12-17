const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateQuote } = require('../src/quote/quote-engine.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const {
  buildSnapshot, buildInfo, semanticFp, maskContact, publicView, maskFreeText,
} = require('../src/consult/snapshot.js');

const basic = { id: 3, name: '베이직세트(커피음료 7종)', category: '커피음료', type: 'menu', spec: '잔', unit_price: 4001 };
const travel = { id: 198, name: '서울·경기남부', category: '출장비', spec: '대', unit_price: 2005 };
const print = { id: 181, name: '출력물 추가', category: '기타비용', spec: '장', unit_price: 1000 };
const banner = { id: 87, name: '현수막 서비스', category: '서비스', spec: '', unit_price: 0 };

test('커피 200잔 베이직세트 강남구 견적을 엔진 공급가로 기록하고 ask 금액 칸을 제거한다', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => [basic, travel, print] }));
  const menuData = await getMenuData();
  assert.equal(menuData.rows, undefined);
  const result = await calculateQuote({ items: [{ name: '베이직세트', servings: 200 }], region: '강남구' });
  assert.equal(result.status, 'ok');
  assert.equal(result.subtotal % 10, 5);
  const choices = ['아메리카노', '카페라떼'];
  const snapshot = buildSnapshot(result, menuData, {
    items: [{ id: basic.id, name: '옛 이름', cat: basic.category, qty: 200, choices, src: 'v2' }],
  });
  assert.equal(snapshot.subtotal, result.subtotal);
  assert.equal(snapshot.supply, result.subtotal);
  assert.equal(snapshot.vat, Math.round(result.subtotal * 0.1));
  assert.equal(snapshot.total, result.subtotal + snapshot.vat);
  assert.equal(snapshot.lines.reduce((total, line) => total + line.amount, 0), result.subtotal);
  const [item, travelLine, service] = snapshot.lines;
  assert.deepEqual([item.qid, item.name, item.qty, item.unit, item.price, item.amount, item.type, item.choices],
    [basic.id, basic.name, 200, basic.spec, result.items[0].unitPrice, result.items[0].amount, 'set', choices]);
  assert.equal(item.unit_price, item.price);
  assert.deepEqual([travelLine.qid, travelLine.name, travelLine.amount], [travel.id, travel.name, result.costs.출장비]);
  assert.deepEqual([service.qid, service.type, service.amount, service.price_state], [null, 'service', 0, 'zero']);

  assert.deepEqual(buildSnapshot(result, menuData).lines.map((line) => line.qid), [3, 198, null]);
  const ask = publicView(snapshot, buildInfo(), { gate: 'ask' });
  assert.equal(ask.gated, 'ask');
  assert.equal(ask.lines.length, snapshot.lines.length);
  assert.doesNotMatch(JSON.stringify(ask), /"(price|amount|subtotal|supply|unit_price|vat|total|approx)"/);
});

test('비용 줄은 보드 정규 행을 사용하고 X배너와 유료 현수막은 출력물 한 줄로 합친다', () => {
  const data = {
    travel: { [travel.name]: travel.unit_price }, travelIds: { [travel.name]: 198 },
    fees: { gen: 1000, overHour: 2000, print: 1000, sticker: 3000, monitor: 2000, sector: 3000, booth: 2000 },
    feeIds: { gen: 179, overHour: 180, print: 181, sticker: 182, monitor: 183, sector: 184, booth: 185, minFill: 211 },
    feeNotes: { print: { name: '출력물 추가', spec: '장' } },
  };
  const costs = { 출장비: travel.unit_price, 최소주문맞춤: 700, 자가발전기: 1000, 추가시간: 4000,
    X배너: 2000, 스티커: 6000, 모니터: 4000, 섹터이동: 6000, 실내부스: 2000, 좌우현수막: 1000 };
  const snapshot = buildSnapshot({
    status: 'ok', subtotal: Object.values(costs).reduce((sum, cost) => sum + cost, 0),
    costs, regionGroup: travel.name, trucks: 1, serveHours: 5,
    banners: [{ f: '좌측', qty: 1, free: false, amount: 1000 }, { f: '우측', qty: 1, free: true, amount: 0 }],
  }, data);
  assert.deepEqual(snapshot.lines.map(({ qid, qty, type }) => [qid, qty, type]), [
    [211, 1, 'min_fill'], [198, 1, 'travel'], [179, 1, 'option'], [180, 2, 'option'],
    [182, 2, 'option'], [184, 2, 'option'], [183, 2, 'option'], [185, 1, 'option'],
    [181, 3, 'option'], [null, 1, 'service'],
  ]);
  assert.deepEqual([snapshot.lines[0].name, snapshot.lines[0].unit], ['최소 주문 금액 맞춤', '식']);
  assert.equal(snapshot.lines.reduce((sum, line) => sum + line.amount, 0), snapshot.subtotal);
  const paid = snapshot.lines.find((line) => line.qid === 181);
  assert.deepEqual([paid.name, paid.unit, paid.price, paid.amount, paid.choices],
    [print.name, '장', 1000, costs.X배너 + costs.좌우현수막, ['좌']]);
  assert.deepEqual(snapshot.lines.find((line) => line.type === 'service').choices, ['우']);
});

test('v2의 누락·잘못된·비활성 ID는 이름으로 대체하지 않고 legacy는 이름이 유일해야 한다', () => {
  const result = { subtotal: 21, items: [{ name: basic.name, servings: 3, amount: 21, unitPrice: 7, unit: '잔' }] };
  const picked = { name: basic.name, qty: 3, cat: basic.category };
  const line = (input, rows = [basic]) => buildSnapshot(result, { rows }, { items: [{ ...picked, ...input }] }).lines[0];
  assert.deepEqual([line({ src: 'v2', id: null }).qid, line({ src: 'v2', id: null }).status], [null, 'not_found']);
  assert.equal(line({ src: 'v2', id: 999 }).status, 'id_mismatch');
  assert.equal(line({ src: 'v2', id: 'invalid' }).status, 'id_mismatch');
  assert.equal(line({ src: 'v2', id: basic.id, cat: '간식류' }).status, 'id_mismatch');
  assert.equal(line({ src: 'v2', id: basic.id }, [{ ...basic, active: false }]).status, 'inactive');
  assert.equal(line({ src: 'v1_legacy', id: null }).qid, basic.id);
  const withoutId = line({ src: 'v1_legacy', id: null }, [{ ...basic, id: undefined }]);
  assert.deepEqual([withoutId.qid, withoutId.status], [null, 'legacy_matched']);
  assert.equal(line({ src: 'v1_legacy', id: null }, [basic, { ...basic, id: 902 }]).qid, null);
  assert.equal(line({ src: 'v2', id: 902 }, [basic, { ...basic, id: 902, name: '다른 세트' }]).qid, null);
  assert.equal(buildSnapshot(result, { rows: [basic] }, { items: [{ ...picked, src: 'v2', id: null }] }).amount_state, 'partial');
});

test('계산되지 않은 출장비와 실제 무료 줄을 구분하고 계산 실패의 합계를 만들지 않는다', () => {
  const snapshot = buildSnapshot({
    status: 'ok', subtotal: 23, travelPending: true, regionGroup: '제주·섬지역권', trucks: 1,
    costs: { 출장비: 0 }, banners: [{ f: '좌측', qty: 1, free: true, amount: 0 }],
  }, { rows: [banner, { ...travel, id: 207, name: '제주·섬지역권', unit_price: null }] });
  assert.deepEqual(snapshot.lines.map(({ qid, price, amount, price_state }) => [qid, price, amount, price_state]),
    [[207, null, null, 'tbd'], [87, 0, 0, 'zero']]);
  assert.equal(snapshot.amount_state, 'partial');
  const rejected = buildSnapshot({ status: 'below_minimum', foodValue: 23 }, {});
  assert.deepEqual([rejected.subtotal, rejected.vat, rejected.total, rejected.amount_state], [null, null, null, 'tbd']);
  assert.equal(publicView(rejected, null, { gate: 'open' }).subtotal, undefined);
});

test('검토 대상 줄은 금액을 비우고 ok나 verified로 덮어쓸 수 없다', () => {
  const item = { id: basic.id, name: basic.name, qty: 2, src: 'v2' };
  const priced = { name: basic.name, servings: 2, unitPrice: 1000, amount: 2000 };
  const opts = { items: [item], quoteStatus: 'ok', verifyState: 'verified' };
  for (const [status, rows, selected, calculated] of [
    ['inactive', [{ ...basic, active: false }], item, priced],
    ['id_mismatch', [basic], { ...item, id: 999 }, priced],
    ['not_found', [basic], { ...item, id: null }, priced],
    ['below_min', [basic], { ...item, status: 'below_min' }, priced],
    ['below_min', [basic], item, { ...priced, status: 'below_min' }],
  ]) {
    const snapshot = buildSnapshot({ subtotal: 2000, items: [calculated] }, { rows }, { ...opts, items: [selected] });
    const [line] = snapshot.lines;
    assert.deepEqual([line.status, line.price_state, line.price, line.unit_price, line.amount], [status, 'tbd', null, null, null]);
    assert.deepEqual([snapshot.quote_status, snapshot.amount_state, snapshot.verify_state], ['review', 'partial', 'unverified']);
  }
  const belowMin = buildSnapshot({ status: 'below_min_servings', items: [{ name: basic.name, servings: 2 }] }, { rows: [basic] }, opts);
  assert.deepEqual([belowMin.lines[0].status, belowMin.quote_status, belowMin.amount_state], ['below_min', 'review', 'partial']);
});

test('부분 합계는 검토 상태로 유지하고 완전한 견적만 명시적 검증을 받는다', () => {
  const result = { status: 'ok', subtotal: 2000 };
  const opts = { quoteStatus: 'ok', verifyState: 'verified' };
  const states = ({ quote_status, amount_state, verify_state }) => [quote_status, amount_state, verify_state];
  for (const partial of [{ status: 'partial' }, { travelEstimated: true }, { travelPending: true },
    { extraMenus: ['별도 메뉴'] }, { unknownExtras: ['별도 옵션'] }, { milkCheck: [{ set: basic.name }] }]) {
    assert.deepEqual(states(buildSnapshot({ ...result, ...partial }, {}, opts)), ['review', 'partial', 'unverified']);
  }
  assert.deepEqual(states(buildSnapshot({}, {}, opts)), ['consult', 'tbd', 'unverified']);
  assert.deepEqual(states(buildSnapshot(result)), ['ok', 'final', 'unverified']);
  assert.deepEqual(states(buildSnapshot(result, {}, opts)), ['ok', 'final', 'verified']);
});

test('접수 정보는 장소 상태와 미정 날짜를 보존하고 허용 필드만 정규화한다', () => {
  assert.deepEqual(buildInfo({
    contact: { name: ' 테스트  담당 ', phone: '010-0000-0101', email: 'desk@example.test' },
    event: { date: 'undecided', start: '11:30', region: ' seoul ', region_label: ' 서울 ', loc: '허가필요', address: ' 시험  장소 ', indoor: true },
    power: { elec: 'yes', gas: 'not-set' },
    request: { inquiry: '  확인\n요청 ', offMenu: ' 별도 메뉴 ', note: ' 추가  메모 ', staff: '직원 메모' },
  }), {
    contact: { name: '테스트 담당', phone: '01000000101', email: 'desk@example.test' },
    event: { date: null, date_tbd: true, start: '11:30', end: null, region: 'seoul', region_label: '서울', loc: '허가필요', address: '시험 장소' },
    power: { elec: 'yes', gas: 'unknown' },
    request: { inquiry: '확인 요청', offMenu: '별도 메뉴', note: '추가 메모' },
  });
  assert.equal(buildInfo({ event: { date_tbd: true } }).event.date_tbd, true);
  assert.equal(buildInfo().event.date_tbd, false);
});

test('지문은 가격·버전·순서·공백에 불변이고 실제 요청 변경에 달라진다', () => {
  const input = {
    items: [{ id: 901, qty: 200, choices: ['차', '카페 라떼'], price: 37 }, { id: 903, qty: 50, ea: 2 }],
    options: { bannerLeft: true, xbanner: 2 }, menu_version: 'v1', at: 'yesterday',
  };
  const info = buildInfo({
    contact: { name: '테스트 담당', phone: '010-0000-0101', email: 'desk@example.test' },
    event: { date: 'undecided', start: '11:30', end: '14:30', loc: '확정', address: '시험 장소', region: 'seoul' },
    power: { elec: 'yes', gas: 'unknown' }, request: { note: '시험 요청' },
  });
  const fp = semanticFp(input, info);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(semanticFp({
    at: 'today', options: { xbanner: 2, bannerLeft: true, price: 5 }, menu_version: 'v2',
    items: [{ ea: 2, qty: 50, id: 903 }, { qty: 200, id: 901, amount: 39, choices: [' 카페  라떼 ', '차'] }],
  }, { ...info, contact: { name: ' 테스트\n담당 ', phone: '+82 10-0000-0101', email: 'DESK@example.test' },
    event: { ...info.event, region_label: '다른 표시 이름', indoor: true }, diff: {} }), fp);
  for (const changed of [
    { ...info, contact: { ...info.contact, phone: '01000000102' } },
    { ...info, event: { ...info.event, date: '2027-03-05', date_tbd: false } },
    { ...info, event: { ...info.event, loc: '미정' } },
    { ...info, power: { ...info.power, gas: 'no' } },
    { ...info, request: { ...info.request, note: '바뀐 요청' } },
  ]) assert.notEqual(semanticFp(input, changed), fp);
  assert.notEqual(semanticFp({ ...input, options: { bannerLeft: false, xbanner: 2 } }, info), fp);
  assert.notEqual(semanticFp({ ...input, items: [{ ...input.items[0], choices: ['차'] }, input.items[1]] }, info), fp);
  assert.notEqual(semanticFp({ ...input, items: [input.items[0], { ...input.items[1], ea: 3 }] }, info), fp);
});

test('메뉴 버전이 없는 데이터는 조회 시각·행 순서에 관계없이 버전이 같고 가격이 바뀌면 달라진다', () => {
  const version = (data) => buildSnapshot({}, data).menu_version;
  assert.equal(version({ rows: [basic, travel], at: 'a' }), version({ rows: [travel, basic], at: 'b' }));
  assert.notEqual(version({ rows: [basic, travel] }), version({ rows: [{ ...basic, unit_price: 13 }, travel] }));
});

test('고객 응답은 중첩 허용 필드와 가린 연락처만 투영하고 range에서는 approx만 반환한다', () => {
  const phone = '010-0000-0103';
  const email = 'desk@example.test';
  const snapshot = {
    sid: 'test-sid', rev: 2, status: 'changed', quote_status: 'ok', status_for_customer: 'received',
    supply: 17105, vat: 1711, total: 18816, menu_version: 'private-version', verify_state: 'verified',
    diff: [phone], notice: { dest: phone }, staff: '직원 메모',
    lines: [{ qid: 901, name: '시험 메뉴', qty: 2, unit: '잔', status: 'renamed', message: '현재 이름',
      unit_price: 13, amount: 26, type: 'menu', note: email, children: [{ price: 99 }] }],
  };
  const info = { contact: { name: '테스트 담당', phone, email, extra: phone },
    event: { date: '2027-03-05', address: '시험 장소', internal: phone },
    request: { note: `연락 ${phone}, ${email}`, internal: phone }, diff: { phone } };
  const open = publicView(snapshot, info, { gate: 'open' });
  assert.deepEqual(open.lines, [{
    qid: 901, name: '시험 메뉴', qty: 2, unit: '잔', status: 'renamed', message: '현재 이름', price: 13, amount: 26,
  }]);
  assert.deepEqual(open.contact_masked, { name: '테*', phone: '***-****-0103', email: 'd*@example.test' });
  assert.equal(open.event.address, '시험 장소');
  assert.equal(open.request.note, '연락 [연락처 가림], [연락처 가림]');
  assert.deepEqual(Object.keys(open).sort(), [
    'contact_masked', 'event', 'lines', 'quote_status', 'request', 'rev', 'sid', 'status', 'status_for_customer', 'subtotal', 'total', 'vat',
  ]);
  assert.doesNotMatch(JSON.stringify(open), /010-0000-0103|desk@example\.test|직원 메모/);
  assert.deepEqual(publicView(snapshot, info, { gate: 'range' }), { approx: '대략 2만 원(확정 전)' });
  const withPriceMessage = { ...snapshot, lines: [{ ...snapshot.lines[0], message: '단가는 13원입니다' }] };
  const moneyFields = /"(price|amount|subtotal|supply|unit_price|vat|total|approx)"/;
  assert.equal(publicView(withPriceMessage, info, { gate: 'open' }).lines[0].message, '단가는 13원입니다');
  assert.doesNotMatch(JSON.stringify(publicView(withPriceMessage, info)), moneyFields);
  const ask = publicView(withPriceMessage, info, { gate: 'ask' });
  assert.equal(ask.lines[0].message, undefined);
  assert.doesNotMatch(JSON.stringify(ask), moneyFields);
  assert.deepEqual(publicView(withPriceMessage, info, { gate: 'range' }), { approx: '대략 2만 원(확정 전)' });

  const consult = { ...withPriceMessage, quote_status: 'consult' };
  for (const gate of ['open', 'ask']) {
    const view = publicView(consult, info, { gate });
    assert.equal(view.lines[0].message, undefined);
    assert.doesNotMatch(JSON.stringify(view), moneyFields);
  }
  assert.deepEqual(publicView(consult, info, { gate: 'range' }), {});
});

test('연락처 가림은 누락·잘못된 값의 끝자리를 통째로 드러내지 않는다', () => {
  assert.deepEqual(maskContact({ name: ' 가 ', phone: '01000000104', email: 'a@example.test' }),
    { name: '가*', phone: '***-****-0104', email: 'a*@example.test' });
  for (const phone of ['+82 10-0000-0101', '02-000-0101', '1588-0101']) {
    assert.equal(maskContact({ phone }).phone, '***-****-0101');
  }
  assert.deepEqual(maskContact({ phone: '0104', email: 'invalid' }), { name: '', phone: '', email: '' });
  assert.equal(maskContact({ phone: '01000001' }).phone, '');
  assert.equal(maskFreeText('01000000105로, +82 (0)10.0000.0106 또는 desk+test@example.test. 2027-03-05'),
    '[연락처 가림]로, [연락처 가림] 또는 [연락처 가림]. 2027-03-05');
});

test('고객 응답 투영: 고른 음료 구성(choices)은 관문과 무관하게 그대로, 금액만 관문 적용', () => {
  const { publicView } = require('../src/consult/snapshot.js');
  const quote = { quote_status: 'ok', subtotal: 1000, lines: [{ qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', choices: ['아메리카노', '카페라떼'], price: 5, amount: 1000 }] };
  for (const v of [publicView(quote, {}, { gate: 'ask' }), publicView(quote, {}, { gate: 'open' })]) {
    assert.deepStrictEqual(v.lines[0].choices, ['아메리카노', '카페라떼']);
  }
});
