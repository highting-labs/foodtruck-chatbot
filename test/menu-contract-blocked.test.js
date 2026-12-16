'use strict';
// test/menu-contract-blocked.test.js — 이슈 #238 1단계 3차: (1) 비용 코드 ↔ 계산 비용 키 일대일, (2) 계약 경로에서 메뉴판 최신 값을 못 읽었을 때(commitBlocked)
// 빠른 견적 화면 API·서버 검증·접수(api/notify)·대화(프롬프트·접수·금액 재진술)에서 신규 금액을 확약하지 않음, (3) 기본 경로에는 표시가 절대 생기지 않음.
// 바깥 서비스·계약 주소·운영 DB는 전부 가짜. 실제 고객 정보 없음(가짜 번호).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1', MENU_CONTRACT_URL: 'https://contract.test/menu',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
  SMS_RELAY_URL: 'https://relay.test', SMS_RELAY_TOKEN: 'x'.repeat(64), BOARD_URL: 'https://board.test',
});
for (const k of ['SLACK_WEBHOOK_LEAD', 'STAFF_NOTIFY', 'STAFF_ALERT_TO']) delete process.env[k];
delete process.env.MENU_SOURCE;
const { handContract } = require('./menu-contract-hand.fixture.js');
const snap = require('../src/menu/menu-snapshot.json').rows;
const clone = (o) => JSON.parse(JSON.stringify(o));
const root = path.join(__dirname, '..');

// ── 1. 비용 코드 ↔ 계산 비용 키
test('비용 fee_code는 계산에 쓰는 비용 키와 일대일: quote-calc·quote-engine·quick-verify가 읽는 키 = FEE_KEYS = 계약 필수 코드(빠지거나 남는 코드 없음)', () => {
  const { FEE_KEYS } = require('../src/menu/menu-source.js');
  const adapter = require('../src/menu/menu-contract-adapter.js');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const used = new Set();
  for (const f of ['src/quote/quote-calc.js', 'src/quote/quote-engine.js']) for (const m of read(f).matchAll(/\bfees\??\.(\w+)/g)) used.add(m[1]);
  for (const m of read('src/quote/quick-verify.js').matchAll(/\bfee\('(\w+)'\)/g)) used.add(m[1]);
  const keys = FEE_KEYS.map(([k]) => k).sort();
  assert.deepStrictEqual([...used].sort(), keys, '계산에서 쓰는 비용 키가 FEE_KEYS와 다름');
  assert.deepStrictEqual([...adapter.FEE_CODES].sort(), keys, '계약 필수 fee_code가 FEE_KEYS와 다름');
  assert.equal(new Set(keys).size, keys.length);
  // 손으로 쓴 계약의 비용 이름이 정확히 자기 코드로 읽힘
  for (const f of handContract().fees.filter((x) => !x.fee_code.startsWith('travel_'))) assert.equal(FEE_KEYS.find(([, re]) => re.test(f.name))[0], f.fee_code, f.name);
});

test('비용 코드-이름 불일치·누락·중복·출장비 이름 중복은 계약 전체 실패(build가 이름으로 다시 매핑하므로)', () => {
  const { contractToRows } = require('../src/menu/menu-contract-adapter.js');
  const bad = (f, why) => { const c = handContract(); f(c); assert.throws(() => contractToRows(c), /메뉴 계약 오류/, why); };
  bad((c) => { c.fees.find((x) => x.fee_code === 'gen').name = '전기 설비 대여'; }, 'gen의 이름이 발전기가 아님');
  bad((c) => { c.fees.find((x) => x.fee_code === 'print').name = '시간추가'; }, '코드-이름 교차');
  bad((c) => { c.fees = c.fees.filter((x) => x.fee_code !== 'sector'); }, '필수 코드 누락');
  bad((c) => { c.fees.push({ ...c.fees.find((x) => x.fee_code === 'monitor') }); }, '코드 중복');
  bad((c) => { c.fees.find((x) => x.fee_code === 'travel_2').name = c.fees.find((x) => x.fee_code === 'travel_1').name; }, '출장비 권역 이름 중복');
  // 정상 계약은 build가 7개 키를 모두 만듦
  return (async () => {
    const m = require('../src/menu/menu-source.js'); const realFetch = global.fetch;
    global.fetch = async () => ({ ok: true, status: 200, json: async () => handContract() });
    process.env.MENU_SOURCE = 'contract';
    try { const d = await m.getMenuData(); assert.deepStrictEqual(Object.keys(d.fees).sort(), m.FEE_KEYS.map(([k]) => k).sort()); } finally { global.fetch = realFetch; delete process.env.MENU_SOURCE; }
  })();
});

// ── 공통 가짜 네트워크
const net = { contract: 'ok', site: 'ok', body: handContract(), calls: [], sms: [], slack: [], sheet: [], models: [], notices: new Map(), modelScript: [] };
const realFetch = global.fetch, realNow = Date.now;
let skew = 0;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
global.fetch = async (url, opt = {}) => {
  const u = String(url), body = opt.body ? JSON.parse(opt.body) : null; net.calls.push(u);
  if (u.startsWith('https://contract.test/')) return net.contract === 'ok' ? json(200, clone(net.body)) : json(500, {});
  if (u.startsWith('https://sb.test/rest/v1/site_menus')) return net.site === 'ok' ? json(200, snap) : json(500, {});
  if (u.startsWith('https://api.anthropic.com/')) { net.models.push(body); if (!net.modelScript.length) throw new Error('모델 답이 모자람'); return json(200, net.modelScript.shift()); }
  if (u.startsWith('https://api.solapi.com/')) { net.sms.push(body.message.text); return json(200, { statusCode: '2000' }); }
  if (u === 'https://relay.test/v1/send') { net.sms.push(body.message.text); return json(200, { statusCode: '2000', messageId: 'M' }); }
  if (u === 'https://sheet.test/hook') { net.sheet.push(body); return json(200, {}); }
  if (u === 'https://slack.test/quote') { net.slack.push(body); return json(200, {}); }
  if (u.includes('/rpc/chat_log_add') || u.includes('/rpc/staff_notice_settle')) return json(200, {});
  if (u.endsWith('/rpc/staff_notice_claim')) return json(200, body.p_rows.map((r) => { net.notices.set(r.notice_key, r); return { notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null }; }));
  throw new Error('시험이 모르는 주소로 나감: ' + u);
};
Date.now = () => realNow() + skew;
test.after(() => { global.fetch = realFetch; Date.now = realNow; });
test.beforeEach(() => { Object.assign(net, { contract: 'ok', site: 'ok', body: handContract(), calls: [], sms: [], slack: [], sheet: [], models: [], notices: new Map(), modelScript: [] }); skew = 0; delete process.env.MENU_SOURCE; });
function load(source) {
  for (const k of Object.keys(require.cache)) if (/[\\/](src|api)[\\/]/.test(k) && !k.includes('node_modules')) delete require.cache[k];
  if (source) process.env.MENU_SOURCE = source; else delete process.env.MENU_SOURCE;
  return { ms: require('../src/menu/menu-source.js'), menu: require('../api/menu.js'), notify: require('../api/notify.js'), chat: require('../api/chat.js'), qv: require('../src/quote/quick-verify.js') };
}
// 계약 경로: 한 번 읽어 캐시를 만든 뒤 만료 + 읽기 실패 → 'stale'(at은 5~6분 사이라 기존 6분 신선도 검사는 통과해 버리는 구간)
async function toStale(x) { await x.ms.getMenuData(); net.contract = 'http500'; skew = 5.5 * 60 * 1000; const d = await x.ms.getMenuData(); assert.equal(d.source, 'stale'); return d; }
const callRes = () => ({ code: 200, headers: {}, body: null, status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; }, setHeader(k, v) { this.headers[k] = v; } });

// ── 2-a. 빠른 견적 화면 API
test('api/menu: 계약 경로에서 최신 값을 못 읽으면 commitBlocked를 내리고 캐시하지 않음 / 기본 경로 응답에는 그 키·헤더 변화가 없음', async () => {
  const x = load('contract'); await toStale(x);
  const r = callRes(); await x.menu({ method: 'GET' }, r);
  assert.equal(r.body.commitBlocked, true); assert.equal(r.body.source, 'stale'); assert.equal(r.headers['Cache-Control'], 'no-store');
  net.calls = [];
  net.site = 'http500';   // 기본 경로: 읽기 실패 → 사본이지만 표시 없음
  const y = load(null); const r2 = callRes(); await y.menu({ method: 'GET' }, r2);
  assert.equal(r2.body.source, 'snapshot'); assert.ok(!('commitBlocked' in r2.body));
  assert.equal(r2.headers['Cache-Control'], 's-maxage=300, stale-while-revalidate=600');
  assert.deepStrictEqual(Object.keys(r2.body).sort(), ['at', 'cats', 'fees', 'menus', 'phone', 'source', 'travel']);
  assert.ok(net.calls.every((u) => !u.startsWith('https://contract.test/')));
});

// ── 2-b. 서버 검증
const QUICK = (o = {}) => ({ kind: 'quote', sid: 'quick-blocked-0001', contact: { name: '시험회사', phone: '010-5555-0199' }, items: [{ name: '츄러스(30cm)', qty: 200 }], region: '서울·경기남부', loc: '확정', elecOk: true, startH: 14, endH: 17, sides: { 좌: false, 우: false }, ...o });
test('quick-verify: 최신 확인 못 한 메뉴판(commitBlocked)이면 주문한 금액과 같아도 verified가 아니라 review + "메뉴판 최신 확인 필요" / 정상(live)이면 verified', async () => {
  const x = load('contract'); const live = await x.ms.getMenuData();
  const sub = (v) => v.calc.subtotal;
  const v0 = x.qv.verifyQuick(QUICK(), live); assert.equal(v0.status, 'mismatch');   // claimed 없음 → 서버 계산과 다름(기준선)
  const claimed = sub(v0);
  const ok = x.qv.verifyQuick(QUICK({ claimedSubtotal: claimed }), live); assert.equal(ok.status, 'verified');
  const stale = await toStale(x);
  assert.equal(stale.commitBlocked, true);
  const v = x.qv.verifyQuick(QUICK({ claimedSubtotal: claimed }), stale);
  // 오래된 가격으로 새 금액을 계산하지 않음: 계산 결과(calc) 없이 '금액 미확정'(unverifiable)
  assert.equal(v.status, 'unverifiable'); assert.equal(v.calc, null); assert.equal(v.menu.fresh, false); assert.equal(v.menu.blocked, true);
  const rec = x.qv.buildRecord(v); assert.match(rec.text, /메뉴판 최신 확인 필요/); assert.match(rec.text, /금액 미확정/); assert.doesNotMatch(rec.text, /✅ 서버 계산 확인|예상금액|\d{3},\d{3}원/);
  assert.match(rec.sheet.note, /메뉴판 최신 확인 필요/); assert.match(rec.sheet.quote, /금액 미확정/); assert.equal(rec.board.quote, null);   // 보드에 금액·확정 견적(calculate_quote)을 남기지 않음
  assert.match(rec.board.reply, /금액 미확정/); assert.doesNotMatch(JSON.stringify(rec), /\d{3},\d{3}/);
  // 기본 경로: 같은 입력이면 예전처럼 verified(표시 없음)
  const y = load(null); const d = await y.ms.getMenuData(); assert.ok(!('commitBlocked' in d));
  assert.equal(y.qv.verifyQuick(QUICK({ claimedSubtotal: claimed }), d).status, 'verified');
});

// ── 2-c. 접수(api/notify) E2E
async function postNotify(x, quick) {
  net.sms = []; x.notify._reset();
  const r = callRes(); await x.notify({ method: 'POST', headers: {}, body: { quick: clone(quick) } }, r); return r;
}
test('api/notify: 최신 확인 못 한 메뉴판이면 금액을 확약하지 않고 "담당자 확인" — 직원 문자·Slack·시트·보드 기록에 "메뉴판 최신 확인 필요", 확정 견적 기록 없음 / 기본 경로는 verified', async () => {
  const x = load('contract'); const live = await x.ms.getMenuData();
  const claimed = x.qv.verifyQuick(QUICK(), live).calc.subtotal;
  const stale = await toStale(x); assert.ok(stale.commitBlocked);
  const r = await postNotify(x, QUICK({ claimedSubtotal: claimed }));
  assert.equal(r.code, 200, JSON.stringify(r.body)); assert.equal(r.body.verify, 'unverifiable');
  assert.equal(net.sms.length, 1); assert.match(net.sms[0], /메뉴판 최신 확인 필요\(금액 미확정\)/); assert.match(net.sms[0], /메뉴: 확인 필요/);
  assert.doesNotMatch(net.sms[0], /\d{3},\d{3}원|합계/);   // 문자에 금액 없음
  assert.ok(net.slack.some((b) => /메뉴판 최신 확인 필요/.test(JSON.stringify(b))) || net.sheet.some((b) => /메뉴판 최신 확인 필요/.test(JSON.stringify(b))));
  assert.ok(net.sheet.every((b) => /금액 미확정/.test(JSON.stringify(b)) && !/\d{3},\d{3}/.test(JSON.stringify(b))), '시트 기록은 금액 미확정이고 금액 숫자 없음');
  // 기본 경로: 같은 내용이 verified, 문자에 새 줄 없음
  net.contract = 'ok'; skew = 0;
  const y = load(null); const d = await y.ms.getMenuData(); const c2 = y.qv.verifyQuick(QUICK(), d).calc.subtotal;
  const r2 = await postNotify(y, QUICK({ claimedSubtotal: c2 }));
  assert.equal(r2.body.verify, 'verified'); assert.doesNotMatch(net.sms.join('\n'), /메뉴판 최신 확인/);
});

// ── 2-d·3. 대화
const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'b' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const CALC = { items: [{ name: '츄러스(30cm)', servings: 200 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true };
async function chat(x, messages, script) {
  net.models = []; net.modelScript = [...script]; net.sms = [];
  const res = callRes();
  await x.chat({ method: 'POST', headers: {}, body: { messages, sessionId: 'blocked-0001', page: 'test' } }, res);
  return { body: res.body || {}, reply: (res.body && res.body.reply) || '' };
}
const systemText = (body) => (Array.isArray(body.system) ? body.system.map((b) => b.text).join('\n') : String(body.system || ''));
const menuBlock = (body) => (Array.isArray(body.system) ? body.system.map((b) => b.text) : [String(body.system || '')]).find((t) => /^# 현재 메뉴판/.test(t)) || '';

test('대화: 계약 경로에서 최신 값을 못 읽으면 모델 프롬프트에 금액을 싣지 않고, calculate_quote는 menu_unverified, 지어낸 합계는 걸러지고, 앞서 보여 준 금액은 그대로', async () => {
  net.contract = 'http500';
  const x = load('contract');
  const prior = [U('츄러스 200인분 용인 12월 20일 14시 전기 가능'), A('견적이에요.\n**합계 700,000원** (확정 전 예상 금액)')];
  const r = await chat(x, [...prior, U('다시 계산해서 금액 알려 주세요')], [tool('calculate_quote', CALC), text('네, 다시 계산했어요.\n**합계 810,000원** (확정 전 예상 금액)')]);
  const sys = menuBlock(net.models[0]); assert.ok(sys, '메뉴판 블록');
  assert.match(sys, /메뉴판 최신 값을 확인하지 못했어요/); assert.doesNotMatch(sys, /\d[\d,]*원|\d,\d{3}(?!장)/);   // 메뉴 단가·출장비·기타비용 금액이 프롬프트의 메뉴판에 없음
  const toolResult = JSON.stringify(net.models[1].messages.at(-1));
  assert.match(toolResult, /menu_unverified/); assert.doesNotMatch(toolResult, /subtotal|foodValue/);
  assert.doesNotMatch(r.reply, /810,000/);   // 계산 없이 만든(허용되지 않은) 새 합계는 걸러짐
  // 기존 금액 보존: 앞서 보여 준 합계를 다시 말하는 것은 막지 않음(새로 계산하지 않음)
  net.models = [];
  const again = await chat(x, [...prior, U('아까 금액이 얼마였죠?')], [text('앞서 안내드린 **합계 700,000원**이에요. 메뉴판 최신 값은 담당자가 다시 확인해 드려요.')]);
  assert.match(again.reply, /700,000/);
  assert.equal(net.models.length, 1);   // calculateQuote 없이도(모델 호출 1번) 재진술 가능하나 새 금액이 아님
});

test('대화: 기본 경로(MENU_SOURCE 미설정)의 프롬프트·계산은 그대로 — 금액이 실리고 menu_unverified가 없음', async () => {
  net.site = 'ok';
  const x = load(null);
  const r = await chat(x, [U('츄러스 200인분 용인 12월 20일 14시 전기 가능')], [tool('calculate_quote', CALC), text('견적을 확인했어요. 연락처를 남겨 주세요.')]);
  const sys = menuBlock(net.models[0]);
  assert.match(sys, /츄러스\(30cm\) 3,000/); assert.doesNotMatch(systemText(net.models[0]), /메뉴판 최신 값을 확인하지 못했어요/);
  assert.doesNotMatch(JSON.stringify(net.models[1].messages.at(-1)), /menu_unverified/); assert.ok(r.reply);
  assert.ok(net.calls.every((u) => !u.startsWith('https://contract.test/')));
});

test('대화 접수(submit_lead): 최신 확인 못 한 메뉴판이면 직원 알림에 "메뉴판 최신 확인 필요"가 붙고 새 금액(합계·견적 줄)이 없음 / 기본 경로 접수에는 그 표시가 없음', async () => {
  const lead = { contactName: '시험회사', phone: '010-5555-0199', menu: '츄러스(30cm) 200인분', region: '용인', eventDate: '2026-12-20', serveTime: '14:00~17:00' };
  const msgs = [U('츄러스 200인분 용인 12월 20일 14시 전기 가능, 연락처 010-5555-0199 시험회사예요')];
  net.contract = 'http500';
  const x = load('contract');
  await chat(x, msgs, [tool('calculate_quote', CALC), tool('submit_lead', lead), text('접수했어요. 담당자가 확인해서 연락드릴게요.')]);
  const all = net.sms.join('\n');
  assert.match(all, /메뉴판 최신 확인 필요\(금액 미확정\)/); assert.doesNotMatch(all, /\*\*합계|\d{3},\d{3}원/);
  // 기본 경로
  net.contract = 'ok';
  const y = load(null);
  await chat(y, msgs, [tool('calculate_quote', CALC), tool('submit_lead', lead), text('접수했어요.')]);
  assert.doesNotMatch(net.sms.join('\n'), /메뉴판 최신 확인 필요/);
});

test('다회 행사 예상 금액(buildMultiSite): commitBlocked면 새 예상 금액 없이 담당자 확인(needs_details), 기본 데이터는 같은 입력으로 예상 금액이 나옴', async () => {
  const x = load('contract'); const live = await x.ms.getMenuData();
  const { buildMultiSite } = require('../src/chat/multi-site-flow.js');
  const ctx = { siteCount: 3, menu: '츄러스(30cm)', servingsPerSite: 200, servingUnit: '인분', region: '서울·경기남부', power: 'yes' };
  const ok = buildMultiSite(ctx, live); assert.equal(ok.status, 'estimate'); assert.ok(ok.subtotal > 0);
  const stale = await toStale(x);
  const blocked = buildMultiSite(ctx, stale);
  assert.equal(blocked.status, 'needs_details'); assert.equal(blocked.reason, 'menu_unverified'); assert.equal(blocked.subtotal, undefined);
  const y = load(null); const d = await y.ms.getMenuData();
  assert.equal(buildMultiSite(ctx, d).status, 'estimate');   // 기본 경로 영향 없음
});

// ── 화면(index.html): 차단 상태에서 금액을 보여 주지 않음(브라우저 확인은 별도 캡처, 여기서는 연결 지점 고정)
test('index.html: /api/menu의 commitBlocked(=== true)일 때만 금액 표시를 끔 — 옵션 가격·기타비용 글·견적 결과 모두, 기본 경로 응답에는 그 키가 없어 화면 동작 불변', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /MENU_BLOCKED=d\.commitBlocked===true/);
  assert.match(html, /\$\{MENU_BLOCKED\?'':/);   // 메뉴 옵션 가격
  assert.match(html, /if\(MENU_BLOCKED\)\{ el\.textContent='확인 중'/);   // 기타비용 글
  const at = html.indexOf('if(MENU_BLOCKED){\n'.replace('\n', '\r\n')) >= 0 ? html.indexOf('if(MENU_BLOCKED){\r\n') : html.indexOf('if(MENU_BLOCKED){\n');
  const block = html.slice(at, at + 900);
  assert.match(block, /메뉴판 최신 확인 중/); assert.match(block, /sendOwnerAlert\(Object\.assign\(\{kind:'quote', sid:quickSid\(\), claimedSubtotal:null\}, quickInput\)\)/);
  assert.doesNotMatch(block, /won\(|subtotal|예상 금액/);   // 차단 분기에는 금액 표시가 없음
  assert.ok(html.indexOf('if(MENU_BLOCKED){') < html.indexOf('const R=QuoteCalc.calc('), '금액 계산보다 앞에서 return');
});

// ── 실제 모델 시험(3a65c53) 지적 3건
test('차단 중 최종 답: 가격이 인쇄된 메뉴판 이미지는 빼고 음식 사진은 남김 / 기본 경로는 그대로', async () => {
  const img = '![커피·음료 세트 메뉴판](/images/menus/menu-coffee-set-chat.jpg)\n\n![커피·음료 15종 메뉴판](/images/menus/menu-coffee-classic-chat.jpg)\n\n![간식 메뉴판](/images/menus/menu-snack-chat.jpg)';
  const food = '![아메리카노](/images/foods/americano.webp)';
  const say = `커피 세트를 소개해 드려요.\n\n${img}\n\n${food}`;
  net.contract = 'http500'; net.site = 'ok';
  const x = load('contract');
  const r = await chat(x, [U('아메리카노 한 잔 얼마예요?')], [text(say)]);
  assert.doesNotMatch(r.reply, /\/images\/menus\/|menu-[a-z-]+-chat\.jpg/); assert.match(r.reply, /americano\.webp/); assert.equal(r.body.reply === r.reply, true);
  const y = load(null);   // 기본 경로: 이미지 그대로
  const d = await chat(y, [U('아메리카노 한 잔 얼마예요?')], [text(say)]);
  assert.match(d.reply, /menu-coffee-set-chat\.jpg/);
});

test('차단 중 최종 답: "바로 계산해 드릴게요" 약속과 "메뉴판 가격" 지칭을 담당자 안내로 바꿈 / 프롬프트에 같은 금지 문구 / 기본 경로 그대로', async () => {
  const say = "**X배너**: 1장당 메뉴판 '출력물' 가격이에요.\n정확한 금액은 아래를 알려 주시면 바로 계산해 드릴게요.";
  net.contract = 'http500'; net.site = 'ok';
  const x = load('contract');
  const r = await chat(x, [U('발전기 비용이랑 X배너 가격 알려 주세요')], [text(say)]);
  assert.doesNotMatch(r.reply, /계산해 드릴게요|메뉴판\s?'?출력물'?\s?가격|메뉴판 가격/); assert.match(r.reply, /담당자가 확인해서 안내드려요/);
  assert.match(menuBlock(net.models[0]), /바로 계산해 드릴게요"라고 약속하지 말고/); assert.match(menuBlock(net.models[0]), /가격이 인쇄된 메뉴판 사진 첨부도 하지 마세요/);
  const y = load(null);
  const d = await chat(y, [U('발전기 비용이랑 X배너 가격 알려 주세요')], [text(say)]);
  assert.match(d.reply, /바로 계산해 드릴게요/);
  const { blockedReply } = require('../src/chat/blocked-reply.js');
  assert.equal(blockedReply('안녕하세요.'), '안녕하세요.');   // 해당 없는 글은 그대로
});

test('차단 접수: 금액은 미확정이어도 손님이 말한 메뉴·수량은 직원 알림에 남음(calculate_quote 입력 → 없으면 접수 글) / 기본 경로 접수는 기존 그대로', async () => {
  const lead = { contactName: '시험회사', phone: '010-5555-0199', menu: '베이직세트 200잔', region: '용인', eventDate: '2026-12-20', serveTime: '14:00~17:00' };
  const msgs = [U('베이직세트 200잔 용인 12월 20일 14시 전기 가능, 연락처 010-5555-0199 시험회사예요')];
  const calc = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '용인', eventDate: '2026-12-20', startTime: '14:00', powerAvailable: true };
  net.contract = 'http500';
  const x = load('contract');
  await chat(x, msgs, [tool('calculate_quote', calc), tool('submit_lead', lead), text('접수했어요.')]);
  assert.match(net.sms.join('\n'), /메뉴: 베이직세트\(커피음료 7종\)/); assert.match(net.sms.join('\n'), /수량: 200잔/); assert.match(net.sms.join('\n'), /메뉴판 최신 확인 필요\(금액 미확정\)/);
  assert.doesNotMatch(net.sms.join('\n'), /\d{3},\d{3}원/);
  // 계산 없이 접수만 부른 경우: 접수 글의 "이름 N잔"에서
  const x2 = load('contract');
  await chat(x2, msgs, [tool('submit_lead', lead), text('접수했어요.')]);
  assert.match(net.sms.join('\n'), /메뉴: 베이직세트/); assert.match(net.sms.join('\n'), /수량: 200잔/);
});
