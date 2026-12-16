// test/quick-verify.test.js — 간편 견적 서버 가격 검증·전달 상태(이슈 #248)
// 바깥 서비스는 전부 가짜(메뉴판·Slack·시트·보드). 연락처는 가짜 번호. SOLAPI는 부르지 않아야 함(#108).
const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.LEAD_SMS_ENABLED;
const rows = require('../src/menu/menu-snapshot.json').rows;
const handler = require('../api/notify.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const QuoteCalc = require('../src/quote/quote-calc.js');

const PHONE = '010-0000-0007';
let mode = {};
async function send(body) {
  const calls = { slack: [], sheet: [], board: [], fault: [], other: [] };
  const original = global.fetch;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
    const reply = (ok, v = {}) => ({ ok, status: ok ? 200 : 500, json: async () => v, text: async () => JSON.stringify(v) });
    if (u.startsWith('https://sb.test/rest/v1/site_menus')) return reply(true, rows);
    if (u.includes('/rpc/chat_log_add')) { calls.board.push(b); if (mode.board === 'throw') throw new Error('timeout'); return reply(mode.board !== 'fail'); }
    if (u === 'https://sheet.test/hook') { calls.sheet.push(b); return reply(mode.sheet !== 'fail'); }
    if (u === 'https://slack.test/lead') {
      calls.slack.push(b.text);
      if (mode.slack === 'timeout') { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      if (mode.slackDelay) await new Promise((r) => setTimeout(r, mode.slackDelay));
      return reply(mode.slack !== 'fail');
    }
    // 개발자 장애 알림은 Slack이 아니라 보드 기록(ops_alert_claim, #287) — Slack 장애 채널로 가면 모르는 주소로 실패
    if (u.includes('/rpc/ops_alert_claim')) { calls.fault.push(JSON.stringify(b)); return reply(true, [{ alert_key: b.p_alert_key, claimed: true, send_state: 'recorded' }]); }
    calls.other.push(u);
    throw new Error('시험이 모르는 주소: ' + u);
  };
  const res = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: JSON.parse(JSON.stringify(body)) }, res); }
  finally { global.fetch = original; }
  return { code: res.code, body: res.body, calls };
}

let D, BASIC, REGION, base;
test.before(async () => {
  global.fetch = async () => ({ ok: true, status: 200, json: async () => rows, text: async () => '' });
  D = await getMenuData();
  BASIC = D.menus.find((m) => /^베이직세트/.test(m.name));
  REGION = Object.keys(D.travel).find((k) => D.travel[k] > 0);
  base = { kind: 'quote', sid: 'quick-test-0001', contact: { name: '시험회사', phone: PHONE }, items: [{ name: BASIC.name, qty: 300 }], region: REGION, loc: '확정', elecOk: true, startH: 12, endH: 15, sides: { 좌: false, 우: false }, xbannerQty: 0, stickerBundles: 0, sectorQty: 0, monitorQty: 0, offMenu: '', inquiry: '' };
});
test.beforeEach(() => { mode = {}; handler._reset(); });
const serverSubtotal = (q) => QuoteCalc.calc({ items: q.items.map((i) => ({ name: i.name, qty: i.qty, price: D.menus.find((m) => m.name === i.name).price })), region: q.region, travel: D.travel, loc: q.loc, elecOk: q.elecOk, startH: q.startH, endH: q.endH, sides: q.sides, xbannerQty: q.xbannerQty },
  { gen: D.fees.gen, overHour: D.fees.overHour, print: D.fees.print, sticker: D.fees.sticker, sector: D.fees.sector, monitor: D.fees.monitor }).subtotal;
const wonRe = (n) => new RegExp(Math.round(n).toLocaleString('ko-KR').replace(/,/g, ',') + '원');

test('#248 정상 견적: 서버 계산 금액·명세가 Slack·시트·보드에 같게, SOLAPI 0건', async () => {
  const sub = serverSubtotal(base);
  const r = await send({ quick: { ...base, claimedSubtotal: sub } });
  assert.equal(r.code, 200);
  assert.equal(r.body.verify, 'verified');
  assert.deepEqual(r.body.channels, { board: 'ok', sheet: 'ok', slack: 'ok' });
  assert.equal(r.calls.other.length, 0);
  assert.match(r.calls.slack[0], /서버 계산 확인/);
  assert.match(r.calls.slack[0], wonRe(sub));
  assert.match(r.calls.sheet[0].quote, wonRe(sub));
  const row = r.calls.board[0].p_rows.find((x) => x.role === 'assistant');
  const q = row.meta.tools.find((t) => t.name === 'calculate_quote');
  assert.equal(q.subtotal, sub);
  assert.equal(q.verify, 'verified');
  assert.equal(r.calls.board[0].p_rows.find((x) => x.role === 'user').content, r.calls.slack[0]);   // 보드 원본 = Slack 글
});

test('#248 변조: 화면 금액·단가·수량·출장비·옵션을 바꿔도 서버 계산으로, 검증 못 하면 금액 확정 안 함', async () => {
  const sub = serverSubtotal(base);
  // 화면 금액 변조 → 서버 금액으로 전달·불일치 표시
  const low = await send({ quick: { ...base, claimedSubtotal: 1000 } });
  assert.equal(low.body.verify, 'mismatch');
  assert.match(low.calls.slack[0], wonRe(sub));
  assert.match(low.calls.slack[0], /화면 금액과 서버 계산이 달라/);
  assert.match(low.calls.slack[0], /손님 화면 표시 금액: 1,000원/);
  // 단가를 같이 보내도 무시
  handler._reset();   // 같은 신청 겹침 기억(10분)을 비우고 다음 경우를 봄
  const price = await send({ quick: { ...base, items: [{ name: BASIC.name, qty: 300, price: 1 }], claimedSubtotal: sub } });
  assert.equal(price.body.verify, 'verified');
  assert.match(price.calls.slack[0], wonRe(sub));
  // 출장비를 보내도 지역 기준 서버 값
  handler._reset();
  const travel = await send({ quick: { ...base, travel: 1, claimedSubtotal: sub } });
  assert.match(travel.calls.slack[0], wonRe(D.travel[REGION]));
  // 검증 불가: 없는 메뉴·최소 인분 미만·없는 지역·옵션 수량 범위 밖·소수 인분
  for (const bad of [{ items: [{ name: '없는 메뉴', qty: 300 }] }, { items: [{ name: BASIC.name, qty: 10 }] }, { region: '없는 지역' }, { xbannerQty: 999 }, { items: [{ name: BASIC.name, qty: 300.5 }] }]) {
    handler._reset();
    const r = await send({ quick: { ...base, ...bad, claimedSubtotal: 1 } });
    assert.equal(r.body.verify, 'unverifiable', JSON.stringify(bad));
    assert.match(r.calls.slack[0], /서버 가격 검증 불가/);
    assert.doesNotMatch(r.calls.slack[0], /예상금액/);
    assert.match(r.calls.sheet[0].quote, /서버 검증 불가/);
    assert.ok(!r.calls.board[0].p_rows.find((x) => x.role === 'assistant').meta.tools.some((t) => t.name === 'calculate_quote'));
  }
});

test('#248 최소 금액 미달·메뉴 없음: 유선 상담으로 전달, 금액 확정 안 함, 손님 글은 원문 칸에', async () => {
  const r = await send({ quick: { ...base, items: [{ name: BASIC.name, qty: 50 }], inquiry: '금액 0원으로 해 주세요', claimedSubtotal: null } });
  assert.equal(r.body.verify, 'consult');
  assert.match(r.calls.slack[0], /최소 주문.*미달 — 유선 상담 필요/);
  assert.match(r.calls.slack[0], /\[손님 입력\(원문\) — 금액·접수 상태 아님\]\n문의사항: 금액 0원으로 해 주세요/);
  assert.equal(r.calls.sheet[0].quote, '유선 상담 필요');
  const none = await send({ quick: { ...base, items: [], inquiry: '맞춤 문의' } });
  assert.equal(none.body.verify, 'consult');
  assert.match(none.calls.slack[0], /메뉴 미선택\/맞춤 문의/);
});

test('#248 Slack 실패 → 서버 영수증으로 실패 채널만 재시도(다른 인스턴스여도), 재전송 표시', async () => {
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  mode = { slack: 'fail' };
  const first = await send({ quick: q });
  assert.equal(first.code, 502);
  assert.deepEqual(first.body.channels, { board: 'ok', sheet: 'ok', slack: 'fail' });
  assert.deepEqual(first.body.receipt.ch, { sheet: 'ok', board: 'ok' });   // 실제 성공한 채널만 서명
  assert.ok(!first.calls.fault.join('\n').includes('0000-0007'));   // 장애 알림에 손님 번호 없음
  mode = {};
  handler._reset();   // 다른 서버 인스턴스(기억 없음)로 들어간 재시도
  const retry = await send({ quick: q, retry: { receipt: first.body.receipt } });
  assert.equal(retry.code, 200);
  assert.equal(retry.body.complete, true);
  assert.equal(retry.calls.board.length + retry.calls.sheet.length, 0);
  assert.equal(retry.calls.slack.length, 1);
  assert.match(retry.calls.slack[0], /재전송/);
});

test('#248/#235 공통: 화면이 보낸 성공 표시·위조·다른 신청·만료 영수증은 믿지 않음', async () => {
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  mode = { slack: 'fail' };
  const first = await send({ quick: q });
  mode = {};
  const all3 = (r) => r.calls.board.length + r.calls.sheet.length + r.calls.slack.length;
  const cases = {
    '예전 방식 done 표시': { key: first.body.key, done: { board: true, sheet: true, slack: true } },
    '서명 없는 영수증': { receipt: { v: 1, at: first.body.receipt.at, ch: { board: 'ok', sheet: 'ok', slack: 'ok' } } },
    '채널 늘린 위조': { receipt: { ...first.body.receipt, ch: { board: 'ok', sheet: 'ok', slack: 'ok' } } },
    '서명 바꿔치기': { receipt: { ...first.body.receipt, sig: '0'.repeat(64) } },
    '만료(2시간 전)': { receipt: { ...first.body.receipt, at: first.body.receipt.at - 7200 } },
  };
  for (const [name, retry] of Object.entries(cases)) {
    handler._reset();
    const r = await send({ quick: q, retry });
    assert.equal(all3(r), 3, name);
  }
  // 다른 신청(다른 상담 번호 = 독립 접수)에 앞 신청 영수증을 붙여도 모두 보냄
  handler._reset();
  const other = await send({ quick: { ...q, sid: 'quick-test-0099' }, retry: { receipt: first.body.receipt } });
  assert.equal(all3(other), 3);
  assert.notEqual(other.body.key, first.body.key);
});

test('#248 보드 실패 → 같은 신청 다시 누르면 보드만 복구(Slack 중복 없음), 인스턴스 기억도 끝난 것으로 보지 않음', async () => {
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  mode = { board: 'fail' };
  const first = await send({ quick: q });
  assert.equal(first.code, 200);   // 담당자 알림은 감 — 손님에게는 접수
  assert.equal(first.body.complete, false);
  assert.deepEqual(first.body.receipt.ch, { slack: 'ok', sheet: 'ok' });
  mode = {};
  // 같은 인스턴스, 영수증 없이(새로고침 등) 들어와도 이 인스턴스가 확인한 성공 채널은 건너뜀 — 앞 요청을 '완료'로 착각하지 않음
  const same = await send({ quick: q });
  assert.equal(same.calls.board.length, 1);
  assert.equal(same.calls.slack.length + same.calls.sheet.length, 0, '이 인스턴스 기억: 앞 성공 채널 건너뜀');
  assert.equal(same.body.complete, true);
  // 다른 인스턴스 + 영수증: 보드만
  handler._reset();
  mode = { board: 'fail' };
  const a = await send({ quick: { ...q, sid: 'quick-test-0002' } });
  mode = {};
  handler._reset();
  const b = await send({ quick: { ...q, sid: 'quick-test-0002' }, retry: { receipt: a.body.receipt } });
  assert.deepEqual([b.calls.board.length, b.calls.slack.length, b.calls.sheet.length], [1, 0, 0]);
});

test('#248 응답 유실·새로고침으로 영수증이 없으면 다른 인스턴스는 다시 보냄(중복 가능 — 한계, 성공으로 꾸미지 않음)', async () => {
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  await send({ quick: q });          // 응답을 받지 못했다고 가정
  handler._reset();                   // 다른 인스턴스
  const again = await send({ quick: q });
  assert.equal(again.calls.slack.length, 1);
  assert.notEqual(again.body.duplicate, true);
});

test('#248 미확정 조건·오래된 메뉴판: 예상 금액(검토 필요)로 세 채널 같게, 보드 확정 견적 아님', async () => {
  const sub = serverSubtotal(base);
  const cases = [
    [{ region: '' }, /지역 미정/],
    [{ elecOk: undefined }, /전기 사용 여부 미확인/],
    [{ elecOk: 'yes' }, /전기 사용 여부 미확인/],
  ];
  for (const [patch, why] of cases) {
    handler._reset();
    const r = await send({ quick: { ...base, ...patch, claimedSubtotal: sub } });
    assert.equal(r.body.verify, 'review', JSON.stringify(patch));
    assert.match(r.calls.slack[0], why);
    assert.match(r.calls.slack[0], /확정 아님/);
    assert.match(r.calls.sheet[0].quote, /^예상 .*확정 아님/);
    assert.match(r.calls.sheet[0].note, why);
    const row = r.calls.board[0].p_rows.find((x) => x.role === 'assistant');
    assert.ok(!row.meta.tools.some((t) => t.name === 'calculate_quote'));
    assert.match(row.meta.tools.find((t) => t.name === 'submit_lead').input.quote, /확정 아님/);
  }
  // 필요한 비용 단가 없음 → 0원으로 계산하지 않고 검토 필요
  const { verifyQuick } = require('../src/quote/quick-verify.js');
  const noGen = verifyQuick({ ...base, elecOk: false }, { ...D, fees: { ...D.fees, gen: undefined } });
  assert.equal(noGen.status, 'review');
  assert.match(noGen.review.join(), /비용 미확인: 자가발전기/);
  // 조회 실패로 남은 이전 메뉴판(오래된 live 캐시)
  const stale = verifyQuick({ ...base, claimedSubtotal: sub }, { ...D, source: 'live', at: new Date(Date.now() - 30 * 60000).toISOString() });
  assert.equal(stale.status, 'review');
  assert.match(stale.review.join(), /메뉴판 최신 조회 실패/);
  assert.equal(verifyQuick({ ...base, claimedSubtotal: sub }, D).status, 'verified');
});

test('#248 요금이 바뀐 계산은 다른 신청 키(앞 영수증 재사용 안 됨)', () => {
  const { verifyQuick, requestKey } = require('../src/quote/quick-verify.js');
  const q = { ...base, claimedSubtotal: 1 };
  const a = requestKey(verifyQuick(q, D));
  const b = requestKey(verifyQuick(q, { ...D, menus: D.menus.map((m) => (m.name === BASIC.name ? { ...m, price: m.price + 100 } : m)) }));
  assert.notEqual(a, b);
  assert.notEqual(a, requestKey(verifyQuick({ ...q, sid: 'quick-test-0050' }, D)));
});

test('#248 인스턴스 기억은 500건을 넘지 않음', async () => {
  for (let n = 0; n < 510; n++) await send({ quick: { ...base, sid: `quick-test-${String(n).padStart(4, '0')}`, claimedSubtotal: 1 } });
  assert.ok(handler._size() <= 500, String(handler._size()));
});

test('#248 연락처 오류는 접수하지 않음(400) — 아무 채널도 안 보냄', async () => {
  const r = await send({ quick: { ...base, contact: { name: '', phone: '123' } } });
  assert.equal(r.code, 400);
  assert.equal(r.body.reason, 'invalid_contact');
  assert.equal(r.calls.slack.length + r.calls.sheet.length + r.calls.board.length, 0);
});

test('#248 Slack 시간 초과는 성공으로 단정하지 않음(unknown), 미설정은 skip', async () => {
  mode = { slack: 'timeout' };
  const t = await send({ quick: { ...base, claimedSubtotal: serverSubtotal(base) } });
  assert.equal(t.code, 502);
  assert.equal(t.body.channels.slack, 'unknown');
  assert.equal(t.body.reason, 'slack_lead_unknown');
  mode = {};
  handler._reset();   // 같은 신청의 인스턴스 기억(앞 성공 채널)을 비우고 다음 경우를 봄
  const keep = process.env.SLACK_WEBHOOK_LEAD; delete process.env.SLACK_WEBHOOK_LEAD;
  try {
    const s = await send({ quick: { ...base, claimedSubtotal: serverSubtotal(base) } });
    assert.equal(s.body.channels.slack, 'skip');
    assert.equal(s.code, 502);
  } finally { process.env.SLACK_WEBHOOK_LEAD = keep; }
  handler._reset();
  const keepSheet = process.env.SHEET_WEBHOOK_URL; delete process.env.SHEET_WEBHOOK_URL;
  try {
    const s = await send({ quick: { ...base, claimedSubtotal: serverSubtotal(base) } });
    assert.equal(s.code, 200);
    assert.equal(s.body.channels.sheet, 'skip');
    assert.equal(s.calls.fault.length, 0);   // 시트는 선택 채널 — 설정 없음은 장애 알림 안 함
  } finally { process.env.SHEET_WEBHOOK_URL = keepSheet; }
});

test('#248 보드 저장 실패(알림은 감): 손님에게는 접수, 담당자 장애 채널에 저장 실패 알림(손님 번호 없음)', async () => {
  for (const b of ['fail', 'throw']) {
    mode = { board: b };
    handler._reset();
    const r = await send({ quick: { ...base, claimedSubtotal: serverSubtotal(base) } });
    assert.equal(r.code, 200);
    assert.equal(r.body.channels.board, 'fail');
    assert.match(r.calls.fault[0], /"p_kind":"store"/);
    assert.ok(!r.calls.fault[0].includes('0000-0007'));
  }
});

test('#248 동시 클릭·성공 뒤 같은 신청: 한 번만 전달', async () => {
  const q = { quick: { ...base, claimedSubtotal: serverSubtotal(base) } };
  mode = { slackDelay: 30 };
  const original = global.fetch;
  const [a, b] = await Promise.all([send(q), send(q)]);
  global.fetch = original;
  assert.equal(a.calls.slack.length + b.calls.slack.length, 1);
  assert.equal(a.calls.board.length + b.calls.board.length, 1);
  assert.ok([a, b].some((r) => r.body.duplicate));
  const again = await send(q);
  assert.equal(again.calls.slack.length, 0);
  assert.equal(again.body.duplicate, true);
});

test('#248 추가 정보·이전 화면 요청', async () => {
  const extra = await send({ quick: { kind: 'extra', sid: 'quick-test-0001', contact: { name: '시험회사', phone: PHONE }, eventDate: '2026-12-24', payMethod: '세금계산서', address: '시험시 시험로 1', email: 'a@example.test' } });
  assert.equal(extra.code, 200);
  assert.match(extra.calls.slack[0], /추가 정보/);
  assert.match(extra.calls.slack[0], /행사 날짜: 2026-12-24/);
  assert.doesNotMatch(extra.calls.slack[0], /예상금액|원 VAT/);
  // 이전 화면(quick 없음): 화면 글은 검증 안 됨 표시, 보드에 계산 결과로 남기지 않음
  const legacy = await send({ message: '[푸드트럭 견적 신청]\n■ 예상금액(VAT별도): 10원', vars: { 담당자: '시험회사', 연락처: PHONE, 금액: '10원 (VAT별도)' }, board: { sid: 'quick-test-0002', lead: { contactName: '시험회사', phone: PHONE, quote: '10원', subtotal: 10, status: 'confirmed', anything: { x: 1 } }, quote: { subtotal: 10 } } });
  assert.match(legacy.calls.slack[0], /서버 가격 검증 안 된 요청/);
  assert.equal(legacy.calls.sheet[0].quote, '서버 미검증: 10원 (VAT별도)');
  const tools = legacy.calls.board[0].p_rows.find((x) => x.role === 'assistant').meta.tools;
  assert.ok(!tools.some((t) => t.name === 'calculate_quote'));
  // 이전 화면 임의 필드·금액은 버리고 정해진 칸만, 금액 칸은 '서버 미검증' 고정
  const lead = tools.find((t) => t.name === 'submit_lead').input;
  assert.deepEqual(Object.keys(lead).sort(), ['contactName', 'isUpdate', 'note', 'phone', 'quote'].sort());
  assert.equal(lead.quote, '서버 미검증(이전 화면)');
});

test('#248 간편 견적 화면: 금액·완성 글을 보내지 않고 quick 입력과 화면 금액(비교용)만', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /body=\{quick\}/);
  assert.doesNotMatch(html, /fetch\('\/api\/notify'[^)]*message:/);
  assert.match(html, /claimedSubtotal:subtotal/);
  assert.match(html, /body\.retry=\{receipt:prev\.receipt/);   // 재시도는 서버 영수증만
  assert.doesNotMatch(html, /done:\{|retry=\{key/);            // 화면이 만든 성공 표시를 보내지 않음
  assert.match(html, /sessionStorage\.setItem\('quickSend2'/); // 새로고침해도 같은 상담 번호·영수증(입력 원문 없이 지문만)
  assert.doesNotMatch(html, /prev&&prev\.done\) return/);      // 화면 저장값만으로 '이미 전달' 처리하지 않음(GPT 재검수)
});

test('#252 GPT 재검수: 상담 번호가 없거나 형식이 틀리면 빈 번호를 공통으로 쓰지 않고 거절', async () => {
  const r = await send({ quick: { ...base, sid: '' } });
  assert.equal(r.code, 400);
  assert.equal(r.body.reason, 'invalid_sid');
  assert.equal(r.calls.slack.length + r.calls.board.length + r.calls.sheet.length, 0);
});

test('#252 GPT 재검수: 메뉴판에 없는 메뉴 이름이 다르면(검증 불가 두 건) 다른 신청 — 둘 다 전달', async () => {
  const a = await send({ quick: { ...base, items: [{ name: '없는메뉴가', qty: 100 }] } });
  const b = await send({ quick: { ...base, items: [{ name: '없는메뉴나', qty: 100 }] } });
  assert.notEqual(a.body.key, b.body.key);
  assert.equal(b.body.duplicate, undefined);
  assert.equal(a.calls.slack.length + b.calls.slack.length, 2);
  assert.match(b.calls.slack[0], /신청 키: [a-f0-9]{8}/);   // 알림 글에 신청 키 — 저장 실패 장애 알림과 맞춰 복구
});

test('#252 GPT 재검수: 보드만 실패 뒤 재시도로 보드 저장 — 앞서 성공한 채널을 보드 기록에 남기고, 완료 뒤 같은 요청은 already', async () => {
  mode.board = 'fail';
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  const a = await send({ quick: q });
  assert.equal(a.body.complete, false);
  mode = {}; handler._reset();   // 다른 인스턴스로 가정 — 영수증만으로
  const b = await send({ quick: q, retry: { receipt: a.body.receipt } });
  assert.equal(b.calls.slack.length, 0);
  assert.equal(b.body.complete, true);
  assert.deepEqual(b.calls.board[0].p_rows.find((x) => x.role === 'assistant').meta.retry.priorOk.sort(), ['sheet', 'slack']);
  handler._reset();
  const c = await send({ quick: q, retry: { receipt: b.body.receipt } });
  assert.equal(c.body.already, true);
  assert.equal(c.calls.slack.length + c.calls.board.length + c.calls.sheet.length, 0);
});

test('#252 GPT·Codex 3차: 메뉴판이 다시 조회돼 시각만 바뀐 같은 신청은 같은 키 — 가격이 바뀌면 다른 키', () => {
  const { verifyQuick, requestKey } = require('../src/quote/quick-verify.js');
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  const t1 = new Date(Date.now() - 60000).toISOString(), t2 = new Date().toISOString();
  const a = verifyQuick(q, { ...D, source: 'live', at: t1 }), b = verifyQuick(q, { ...D, source: 'live', at: t2 });
  assert.equal(a.status, 'verified');
  assert.equal(requestKey(a), requestKey(b));
  const pricier = { ...D, source: 'live', at: t2, menus: D.menus.map((m) => (m.name === BASIC.name ? { ...m, price: m.price + 100 } : m)) };
  assert.notEqual(requestKey(verifyQuick(q, pricier)), requestKey(a));
});

test('#252 GPT 3차: 문자 사용 설정에서 앞서 문자로 알림이 간 신청은 재시도 때 Slack을 다시 부르지 않음', async () => {
  const { issueReceipt } = require('../src/notification/delivery-receipt.js');
  const q = { ...base, claimedSubtotal: serverSubtotal(base) };
  mode.board = 'fail';
  const a = await send({ quick: q });
  const receipt = issueReceipt('quick', a.body.key, { sms: 'ok', sheet: 'ok' });   // 앞 요청: 문자 성공·시트 성공·보드 실패(서버가 낸 영수증)
  mode = {}; handler._reset();
  process.env.LEAD_SMS_ENABLED = 'true';
  try {
    const b = await send({ quick: q, retry: { receipt } });
    assert.equal(b.calls.slack.length, 0, '문자가 대체 경로 — Slack 재호출 없음');
    assert.equal(b.calls.board.length, 1);
    assert.equal(b.body.complete, true);
  } finally { delete process.env.LEAD_SMS_ENABLED; }
});

test('12-16 전수 검수: 첫 화면 "정확한 행사 장소"가 담당자 글·보드 원본·보드 접수 정보에 들어감(입력하지 않으면 줄 없음), 화면도 그 칸을 보냄', async () => {
  const sub = serverSubtotal(base);
  const r = await send({ quick: { ...base, address: '서울시 시험구 시험로 1 시험센터 앞', claimedSubtotal: sub } });
  assert.equal(r.code, 200);
  assert.match(r.calls.slack[0], /행사 장소: 서울시 시험구 시험로 1 시험센터 앞/);
  assert.match(r.calls.board[0].p_rows.find((x) => x.role === 'user').content, /행사 장소: 서울시 시험구/);
  assert.match(JSON.stringify(r.calls.board[0]), /서울시 시험구 시험로 1/);
  handler._reset();
  const none = await send({ quick: { ...base, sid: 'quick-test-0002', claimedSubtotal: sub } });
  assert.doesNotMatch(none.calls.slack[0], /행사 장소:/);
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /const quickInput=\{.*address:\(document\.getElementById\('addr'\)\.value/);
});
