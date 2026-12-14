// test/quick-staff-notice.test.js — 간편 견적 직원 문자 내용(12-10 실제 수신 검수: 메뉴·수량이 늘 "메뉴 확인"으로 나가던 결함)
// 중계 모드(운영과 같은 설정)로 api/notify.js 전체를 돌림. 바깥 서비스는 전부 가짜, 연락처는 가짜 번호.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key',
  SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(64), BOARD_URL: 'https://board.test',
});
for (const k of ['SHEET_WEBHOOK_URL', 'SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'LEAD_SMS_ENABLED', 'STAFF_NOTIFY', 'STAFF_ALERT_TO']) delete process.env[k];
const rows = [...require('../src/menu/menu-snapshot.json').rows,
  // 실제 운영 명칭과 분류를 재현한 모의 메뉴: 사본에 없는 분식 세트와 겨울 음료.
  { category: '분식류', name: '떡튀 세트(떡볶이, 튀김4ea)', type: 'menu', unit_price: 6000, spec: '인' },
  { category: '겨울간식', name: '뱅쇼', type: 'menu', unit_price: 4000, spec: '인' },
];
const handler = require('../api/notify.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const QuoteCalc = require('../src/quote/quote-calc.js');

const NAME = '시험회사', PHONE = '010-0000-0417';
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
let notices;   // 가짜 staff_notices(선점 기록) — 시험마다 새로
async function send(body) {
  const sms = [], other = [];
  const original = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return res(200, rows);
    if (u.includes('/rpc/chat_log_add')) return res(200, {});
    if (u.endsWith('/rpc/staff_notice_claim')) return res(200, b.p_rows.map((r) => {
      if (notices.has(r.notice_key)) return { notice_key: r.notice_key, claimed: false, accept_state: 'accepted', message_id: 'M1' };
      notices.set(r.notice_key, r); return { notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null };
    }));
    if (u.endsWith('/rpc/staff_notice_settle')) return res(200, b.p_rows.length);
    if (u === 'https://relay.test/v1/send') { sms.push(b.message); return res(200, { statusCode: '2000', messageId: 'M' + sms.length }); }
    other.push(u);
    throw new Error('시험이 모르는 주소: ' + u);
  };
  const out = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: JSON.parse(JSON.stringify(body)) }, out); }
  finally { global.fetch = original; }
  return { code: out.code, body: out.body, sms, other };
}

let D, base, sub;
test.before(async () => {
  global.fetch = async () => res(200, rows);
  D = await getMenuData();
  const basic = D.menus.find((m) => /^베이직세트/.test(m.name));
  const region = Object.keys(D.travel).find((k) => /서울/.test(k) && D.travel[k] > 0);
  base = { kind: 'quote', sid: 'quick-test-sms-0001', contact: { name: NAME, phone: PHONE }, items: [{ name: basic.name, qty: 300 }], region, loc: '확정', elecOk: true, startH: 11, endH: 14, sides: { 좌: false, 우: false }, xbannerQty: 0, stickerBundles: 0, sectorQty: 0, monitorQty: 0, offMenu: '', inquiry: '' };
  sub = QuoteCalc.calc({ items: [{ name: basic.name, qty: 300, price: basic.price }], region, travel: D.travel, loc: '확정', elecOk: true, startH: 11, endH: 14, sides: base.sides, xbannerQty: 0 },
    { gen: D.fees.gen, overHour: D.fees.overHour, print: D.fees.print, sticker: D.fees.sticker, sector: D.fees.sector, monitor: D.fees.monitor }).subtotal;
  base.menuName = basic.name;
});
test.beforeEach(() => { notices = new Map(); handler._reset(); });
const lines = (m) => m.text.split('\n');
const noPii = (r) => { const all = JSON.stringify(r.sms); assert.ok(!all.includes(NAME) && !all.includes('0417'), '문자에 손님 이름·연락처 없음'); };

test('검수 1·4·7: verified — 날짜·시간·지역·메뉴·수량 각 줄, 날짜 없는 첫 접수는 "날짜: 확인 필요", 지역은 키워드 하나, 개인정보 없음', async () => {
  const { menuName, ...q } = base;
  const r = await send({ quick: { ...q, claimedSubtotal: sub } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.verify, 'verified');
  assert.equal(r.sms.length, 1);
  assert.equal(r.sms[0].text, ['[푸드트럭 간편 견적]', '', '신규 상담이 접수되었습니다.', '', '날짜: 확인 필요', '시간: 11:00~14:00', '지역: 서울',
    `메뉴: ${menuName}`, '수량: 300잔', '', '보드 상담 바로가기', 'https://board.test/index.html?chat=quick-test-sms-0001'].join('\n'));
  assert.doesNotMatch(r.sms[0].text, /금액 확인/);
  noPii(r);
});

test('검수 2: mismatch — 서버 계산 메뉴·수량(화면 금액 아님)과 "금액 확인 필요"', async () => {
  const { menuName, ...q } = base;
  const r = await send({ quick: { ...q, claimedSubtotal: sub - 1000 } });
  assert.equal(r.body.verify, 'mismatch');
  assert.equal(r.sms.length, 1);
  assert.deepEqual(lines(r.sms[0]).slice(7, 10), [`메뉴: ${menuName}`, '수량: 300잔', '※ 금액 확인 필요(화면 금액과 서버 계산이 다름)']);
  noPii(r);
});

test('검수 3: 검증 실패·검토 필요·상담 전환은 손님 입력을 확정처럼 쓰지 않고 메뉴·수량 "확인 필요"', async () => {
  const { menuName, ...q } = base;
  const cases = {
    unverifiable: { ...q, sid: 'quick-test-sms-0003', items: [{ name: '메뉴판에 없는 메뉴', qty: 300 }], claimedSubtotal: 1 },
    review: { ...q, sid: 'quick-test-sms-0004', region: '', claimedSubtotal: sub },
    consult: { ...q, sid: 'quick-test-sms-0005', items: [{ name: menuName, qty: 100 }], claimedSubtotal: 1 },
  };
  for (const [want, quick] of Object.entries(cases)) {
    handler._reset();
    const r = await send({ quick });
    assert.equal(r.body.verify, want, JSON.stringify(r.body));
    assert.equal(r.sms.length, 1, want);
    assert.deepEqual(lines(r.sms[0]).slice(7, 9), ['메뉴: 확인 필요', '수량: 확인 필요'], want);
    assert.doesNotMatch(r.sms[0].text, /메뉴판에 없는 메뉴|300잔|100잔/, want + ': 손님이 고른 메뉴·수량을 확정처럼 쓰지 않음');
    noPii(r);
  }
});

test('검수 5: 날짜 등 추가 정보 → 변경 상담 문자 1통(날짜 표시), 같은 추가 정보 다시 → 0통', async () => {
  const extra = { quick: { kind: 'extra', sid: 'quick-test-sms-0001', contact: { name: NAME, phone: PHONE }, eventDate: '2026-12-24', payMethod: '세금계산서', address: '시험시 시험로 1', email: 'a@example.test' } };
  const r = await send(extra);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.sms.length, 1);
  assert.deepEqual(lines(r.sms[0]).slice(0, 5), ['[푸드트럭 간편 견적]', '', '상담 변경 요청이 접수되었습니다.', '', '날짜: 12/24']);
  assert.deepEqual(lines(r.sms[0]).slice(7, 9), ['메뉴: 확인 필요', '수량: 확인 필요'], '추가 정보 접수는 메뉴를 확정처럼 쓰지 않음');
  assert.doesNotMatch(r.sms[0].text, /시험로|example/, '주소·이메일은 문자에 없음');
  noPii(r);
  handler._reset();   // 다른 인스턴스로 가정 — 선점 기록만으로도 막힘
  assert.equal((await send(extra)).sms.length, 0);
});

test('검수 6: 같은 신청 반복 — 같은 인스턴스·다른 인스턴스 모두 추가 문자 0통', async () => {
  const { menuName, ...q } = base;
  const body = { quick: { ...q, claimedSubtotal: sub } };
  assert.equal((await send(body)).sms.length, 1);
  const again = await send(body);
  assert.equal(again.sms.length, 0);
  handler._reset();
  assert.equal((await send(body)).sms.length, 0);
});

test('#277: 간편 견적 분식 세트·계절 음료 단위는 서버 메뉴 분류 기준(화면 단위 무시)', async () => {
  const { verifyQuick, requestKey } = require('../src/quote/quick-verify.js');
  const { buildNotice } = require('../src/notification/staff-notice.js');
  const { menuName, ...q } = base;
  const names = ['떡튀 세트(떡볶이, 튀김4ea)', '수박주스', '뱅쇼', menuName];
  const quick = { ...q, items: names.map(name => ({ name, qty: 300, unit: '개' })) };
  quick.claimedSubtotal = verifyQuick(quick, D).calc.subtotal;
  const v = verifyQuick(quick, D);
  assert.equal(v.status, 'verified');
  const expectedKey = buildNotice({ kind: 'new', sessionId: quick.sid, source: 'quick', eventKey: 'quick:' + requestKey(v) }).eventKey;
  const r = await send({ quick });
  assert.equal(r.body.verify, 'verified');
  assert.equal(r.sms.length, 1);
  assert.ok(lines(r.sms[0]).includes('- 떡튀 세트(떡볶이, 튀김4ea): 300인분'));
  assert.ok(lines(r.sms[0]).includes('- 수박주스: 300잔'));
  assert.ok(lines(r.sms[0]).includes('- 뱅쇼: 300잔'));
  assert.ok(lines(r.sms[0]).includes('- ' + menuName + ': 300잔'));
  assert.ok([...notices.values()].every(n => n.event_key === expectedKey), '문자 선점 키 불변');
  noPii(r);
  handler._reset();
  assert.equal((await send({ quick })).sms.length, 0, '다른 인스턴스 재전송 없음');
});

test('#277: 분식 단독 mismatch도 인분 표시 및 금액 확인 필요 유지', async () => {
  const { menuName, ...q } = base;
  const quick = { ...q, items: [{ name: '떡튀 세트(떡볶이, 튀김4ea)', qty: 300 }], claimedSubtotal: 1 };
  const r = await send({ quick });
  assert.equal(r.body.verify, 'mismatch');
  assert.equal(r.sms.length, 1);
  assert.deepEqual(lines(r.sms[0]).slice(7, 10), ['메뉴: 떡튀 세트(떡볶이, 튀김4ea)', '수량: 300인분', '※ 금액 확인 필요(화면 금액과 서버 계산이 다름)']);
  noPii(r);
});
