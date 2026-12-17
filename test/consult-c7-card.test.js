// 견적 통합 개편 C7 — 대화 기록 카드 meta.card v1(M0 §2-3-2, C-5 카드 보강)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const c = require('../src/consult/card.js');

const ORIGIN = 'https://foodtruck-quote.vercel.app';
const q = { lines: [
  { qid: 12, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', price: 4000, amount: 800000 },
  { qid: 198, name: '출장비(서울)', qty: 1, unit: '회', price: 150000, amount: 150000 },
], subtotal: 950000, vat: 95000, total: 1045000 };
const MONEY = ['4000', '800000', '150000', '950000', '95000', '1045000'];

test('이미지 src는 절대 HTTPS, 공개 경로만(그 밖은 버림)', () => {
  assert.strictEqual(c.absSrc('/images/cases/wrap-01-chat.jpg'), ORIGIN + '/images/cases/wrap-01-chat.jpg');
  assert.strictEqual(c.absSrc('/menu-snack-chat.jpg'), ORIGIN + '/menu-snack-chat.jpg');
  assert.strictEqual(c.absSrc(ORIGIN + '/images/cases/wrap-01-chat.jpg'), ORIGIN + '/images/cases/wrap-01-chat.jpg');
  for (const bad of ['http://evil.example/x.jpg', 'https://evil.example/images/cases/a.jpg', '/images/../.env', 'javascript:alert(1)', '/api/chat', '']) assert.strictEqual(c.absSrc(bad), null, bad);
});

test('사진 카드: 허용 경로만 남고, 하나도 없으면 카드 없음', () => {
  const k = c.photoCard([{ src: '/images/cases/indoor-01-chat.jpg', alt: '실내부스 사례 1' }, { src: 'https://evil.example/a.jpg', alt: 'x' }]);
  assert.deepStrictEqual(k, { type: 'photo', v: 1, data: { images: [{ src: ORIGIN + '/images/cases/indoor-01-chat.jpg', alt: '실내부스 사례 1' }] } });
  assert.strictEqual(c.photoCard([{ src: 'https://evil.example/a.jpg' }]), null);
});

test('메뉴판 카드: 5종만, 파일이 실제로 있음', () => {
  for (const b of Object.keys(c.MENU_BOARDS)) {
    const k = c.menuCard(b);
    assert.strictEqual(k.type, 'menu'); assert.ok(k.data.src.startsWith(ORIGIN + '/menu-'));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images', 'menus', `menu-${b}-chat.jpg`)), b);
  }
  assert.strictEqual(c.menuCard('steak'), null);
});

test('견적 카드 open: 금액 포함, vat 원 단위', () => {
  const k = c.quoteCard({ ...q, vat: undefined, total: undefined }, { gate: 'open' });
  assert.strictEqual(k.data.subtotal, 950000); assert.strictEqual(k.data.vat, 95000); assert.strictEqual(k.data.total, 1045000);
  assert.strictEqual(k.data.lines[0].amount, 800000); assert.strictEqual(k.data.preview, true);
  assert.ok(!('gated' in k.data));
});

test('견적 카드 연락처 전(ask): 금액 숫자 0개, gated는 data 최상위', () => {
  const k = c.quoteCard(q, { gate: 'ask' });
  const s = JSON.stringify(k);
  for (const n of MONEY) assert.ok(!s.includes(n), n);
  assert.strictEqual(k.data.gated, 'ask');
  assert.ok(k.data.lines.every((l) => !('price' in l) && !('amount' in l)));
});

test('견적 카드 건너뜀(range): approx만, 정확한 금액 없음', () => {
  const k = c.quoteCard(q, { gate: 'range' });
  assert.match(k.data.approx, /^대략 \d+만 원\(확정 전\)$/);
  for (const n of MONEY) assert.ok(!JSON.stringify(k).includes(n), n);
});

test('관문 값을 모르면 금액 없음(기본 ask)', () => {
  assert.strictEqual(c.quoteCard(q).data.gated, 'ask');
  assert.strictEqual(c.quoteCard(q, { gate: 'weird' }).data.gated, 'ask');
});

test('비교 카드: 2안 이상, 관문 적용', () => {
  const opts = [{ label: 'A안', lines: q.lines, subtotal: 950000 }, { label: 'B안', lines: q.lines.slice(0, 1), subtotal: 800000 }];
  assert.strictEqual(c.compareCard(opts, { gate: 'open' }).data.options[1].subtotal, 800000);
  const ask = c.compareCard(opts);
  for (const n of MONEY) assert.ok(!JSON.stringify(ask).includes(n), n);
  assert.strictEqual(ask.data.gated, 'ask');
  assert.strictEqual(c.compareCard(opts.slice(0, 1)), null);
});

test('현수막 카드·저장 전 검사', () => {
  const k = c.bannerCard({ examples: [{ src: '/banner-ex-t1-navy-chat.jpg' }], picked: { left: true } });
  assert.deepStrictEqual(k.data.picked, { left: true, right: false });
  assert.ok(c.validCard(k));
  for (const bad of [null, { type: 'x', v: 1, data: {} }, { type: 'quote', v: 2, data: {} }, { type: 'quote', v: 1 }]) assert.strictEqual(c.validCard(bad), null);
});

test('consult 견적은 관문이 열려도 금액 없음(C2 투영과 같게)', () => {
  const k = c.quoteCard({ ...q, quote_status: 'consult' }, { gate: 'open' });
  for (const n of MONEY) assert.ok(!JSON.stringify(k).includes(n), n);
  assert.strictEqual(k.data.quote_status, 'consult');
  assert.ok(c.validCard(k));
});

test('비교 카드: 옵션마다 상태 반영(consult 옵션만 금액 없음), range approx는 options[i]', () => {
  const opts = [{ label: 'A안', lines: q.lines, subtotal: 950000, quote_status: 'ok' }, { label: 'B안', lines: q.lines, subtotal: 800000, quote_status: 'consult' }];
  const k = c.compareCard(opts, { gate: 'open' });
  assert.strictEqual(k.data.options[0].subtotal, 950000);
  assert.ok(!JSON.stringify(k.data.options[1]).match(/800000|"price"|"amount"/));
  const r = c.compareCard(opts, { gate: 'range' });
  assert.match(r.data.options[0].approx, /만 원/); assert.ok(!('approx' in r.data));
  assert.ok(c.validCard(k) && c.validCard(r));
});

test('verify_state(C2) → data.verify', () => {
  assert.strictEqual(c.quoteCard({ ...q, verify_state: 'verified' }, { gate: 'open' }).data.verify, 'verified');
});

test('validCard: 손으로 만든 잘못된 카드는 거절(중첩 URL·관문 닫힌 금액·모르는 칸·byte 크기)', () => {
  const good = c.quoteCard(q, { gate: 'ask' });
  assert.ok(c.validCard(good));
  const bad = [
    { type: 'photo', v: 1, data: { images: [{ src: 'https://evil.example/a.jpg' }] } },
    { type: 'photo', v: 1, data: { images: [{ src: '/images/cases/wrap-01-chat.jpg' }] } },   // 상대 경로는 저장 안 함(절대 HTTPS만)
    { type: 'quote', v: 1, data: { lines: [{ name: 'x', qty: 1, price: 4000 }], gated: 'ask' } },
    { type: 'quote', v: 1, data: { lines: [{ name: 'x' }], subtotal: 1, approx: '대략 1만 원(확정 전)' } },
    { type: 'quote', v: 1, data: { lines: [{ name: 'x', html: '<b>' }] } },
    { type: 'quote', v: 1, data: { lines: [], quote_status: 'consult', total: 5 } },
    { type: 'menu', v: 1, data: { board: 'snack', src: 'https://evil.example/menu-snack-chat.jpg' } },
    { type: 'compare', v: 1, data: { options: [{ label: 'a', lines: [{ name: 'x', price: 1 }] }, { label: 'b', lines: [] }], gated: 'ask' } },
    { type: 'quote', v: 1, data: { lines: Array.from({ length: 40 }, () => ({ name: '가'.repeat(80), qty: 1 })) } },   // 글자 수는 작아도 UTF-8 8KB 넘음
  ];
  bad.forEach((b, i) => assert.strictEqual(c.validCard(b), null, String(i)));
});
