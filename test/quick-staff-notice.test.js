// test/quick-staff-notice.test.js — 간편 견적 직원 문자 내용(12-10 실제 수신 검수: 메뉴·수량이 늘 "메뉴 확인"으로 나가던 결함)
// 중계 모드(운영과 같은 설정)로 api/notify.js 전체를 돌림. 바깥 서비스는 전부 가짜, 연락처는 가짜 번호.
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key',
  SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(64), BOARD_URL: 'https://board.test',
});
for (const k of ['SHEET_WEBHOOK_URL', 'SLACK_WEBHOOK_LEAD', 'SLACK_WEBHOOK_QUOTE', 'LEAD_SMS_ENABLED', 'STAFF_NOTIFY', 'STAFF_ALERT_TO']) delete process.env[k];
const rows = require('../src/menu/menu-snapshot.json').rows;
const handler = require('../api/notify.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const QuoteCalc = require('../src/quote/quote-calc.js');

const NAME = '시험회사', PHONE = '010-0000-0417';
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
let notices;   // 가짜 staff_notices(선점 기록) — 시험마다 새로
async function send(body) {
  const sms = [], other = [], board = [];
  const original = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return res(200, rows);
    if (u.includes('/rpc/chat_log_add')) { board.push(...b.p_rows.map((x) => x.session_id)); return res(200, {}); }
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
  return { code: out.code, body: out.body, sms, other, board };
}

let D, base, sub;
let ISSUED;   // 새 화면처럼 서버가 발급한 표(#279) — 저장·문자 바로가기의 상담 id는 표 앞부분(서버 id)
test.before(async () => {
  global.fetch = async () => res(200, rows);
  D = await getMenuData();
  ISSUED = require('../src/chat/session-id.js').resolveSid('', 'quick');
  const basic = D.menus.find((m) => /^베이직세트/.test(m.name));
  const region = Object.keys(D.travel).find((k) => /서울/.test(k) && D.travel[k] > 0);
  base = { kind: 'quote', sid: ISSUED.token, contact: { name: NAME, phone: PHONE }, items: [{ name: basic.name, qty: 300 }], region, loc: '확정', elecOk: true, startH: 11, endH: 14, sides: { 좌: false, 우: false }, xbannerQty: 0, stickerBundles: 0, sectorQty: 0, monitorQty: 0, offMenu: '', inquiry: '' };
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
    `메뉴: ${menuName}`, '수량: 300잔', '', '보드 상담 바로가기', 'https://board.test/index.html?chat=' + ISSUED.sid].join('\n'));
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
  const extra = { quick: { kind: 'extra', sid: ISSUED.token, contact: { name: NAME, phone: PHONE }, eventDate: '2026-12-24', payMethod: '세금계산서', address: '시험시 시험로 1', email: 'a@example.test' } };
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

test('상담 id 계약 v2(#279): 서버 표의 id만 그대로, 서명 없는 값·위조 표는 서버 비밀값 UUID, 모양이 틀리면 거절, 같은 신청 반복 0통', async () => {
  const { resolveSid } = require('../src/chat/session-id.js');
  const { menuName, ...q } = base;
  const body = (sid) => ({ quick: { ...q, sid, claimedSubtotal: sub } });
  const QUICK_RE = /^quick-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  // quick- 없는 전화번호 모양 → 거절, 아무것도 저장·발송 안 함
  const bad = await send(body('010-0000-9145'));
  assert.deepEqual([bad.code, bad.body.reason, bad.sms.length, bad.board.length], [400, 'invalid_sid', 0, 0]);
  // 예전 화면 모양(서명 없음, 전화번호 글자 포함) → 서버 비밀값 UUID로 저장, 원래 글자 없음
  handler._reset();
  const legacy = 'quick-010-0000-9145';
  const r = await send(body(legacy));
  const want = resolveSid(legacy, 'quick').sid;
  assert.match(want, QUICK_RE);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual([...new Set(r.board)], [want]);
  assert.equal(r.sms.length, 1);
  assert.ok(r.sms[0].text.endsWith('?chat=' + want));
  assert.ok(!JSON.stringify([r.board, r.sms, notices.size && [...notices.values()]]).includes('9145'), '저장·발송에 원래 id 글자 없음');
  // 같은 신청 반복(다른 인스턴스) → 0통, 같은 상담
  handler._reset();
  const again = await send(body(legacy));
  assert.equal(again.sms.length, 0);
  assert.ok(again.board.every((x) => x === want));
  // UUID 모양 안에 숫자를 박은 서명 없는 값(GPT 7574601728 #1) → 모양만 맞아도 그대로 저장하지 않음
  handler._reset();
  const shaped = 'quick-01000009-1450-4000-8000-010000009145';
  const s = await send(body(shaped));
  assert.equal(s.code, 200, JSON.stringify(s.body));
  assert.ok(s.board.length && s.board.every((x) => QUICK_RE.test(x) && x !== shaped), '서명 없는 UUID 모양은 서버 비밀값 UUID로');
  assert.ok(!JSON.stringify([s.board, s.sms]).includes('9145'));
  // 위조 표(서명 틀림·열쇠 교체 전 표) → 표 안의 id를 쓰지 않고 표 전체를 서명 없는 값으로 보아 서버 비밀값 UUID
  handler._reset();
  const forged = shaped + '.' + 'A'.repeat(22);
  const f = await send(body(forged));
  assert.equal(f.code, 200, JSON.stringify(f.body));
  assert.ok(f.board.length && f.board.every((x) => QUICK_RE.test(x) && x !== shaped && x !== s.board[0]), '표 안의 id 안 씀');
});
