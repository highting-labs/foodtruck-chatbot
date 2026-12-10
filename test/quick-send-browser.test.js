// test/quick-send-browser.test.js — 간편 견적 화면 전송(index.html의 [quick-send] 구간)을 실제 서버 처리(api/notify.js)와 함께 돌림(#252 GPT 재검수)
// 바깥 서비스는 전부 가짜. 연락처는 가짜 번호. 화면 저장소(sessionStorage)도 가짜.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
Object.assign(process.env, {
  RL_OFF: '1', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.LEAD_SMS_ENABLED;
const rows = require('../src/menu/menu-snapshot.json').rows;
const handler = require('../api/notify.js');

const PHONE = '010-0000-0008';
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const block = html.slice(html.indexOf('// [quick-send:start]'), html.indexOf('// [quick-send:end]'));

let calls, mode;
const reply = (ok, v = {}) => ({ ok, status: ok ? 200 : 500, json: async () => v, text: async () => JSON.stringify(v) });
global.fetch = async (url, opt = {}) => {
  const u = String(url), b = opt.body ? JSON.parse(opt.body) : null;
  if (u.startsWith('https://sb.test/rest/v1/site_menus')) return reply(true, rows);
  if (u.includes('/rpc/chat_log_add')) { calls.board.push(b); return reply(mode.board !== 'fail'); }
  if (u === 'https://sheet.test/hook') { calls.sheet.push(b); return reply(true); }
  if (u === 'https://slack.test/lead') { calls.slack.push(b.text); return reply(true); }
  if (u === 'https://slack.test/quote') return reply(true);
  throw new Error('시험이 모르는 주소: ' + u);
};

// 화면 한 탭: 저장소는 탭이 살아 있는 동안(새로고침 포함) 유지
function tab(store = new Map()) {
  let now = Date.now();
  // 화면의 전송 상태 칸(sendStatus)만 흉내 — 안내 글과 '새 견적으로 다시 신청' 버튼
  const status = { innerHTML: '', btn: { disabled: false, onclick: null }, querySelector(sel) { return sel === '.qfresh' && this.innerHTML.includes('qfresh') ? this.btn : null; } };
  const ctx = {
    crypto: globalThis.crypto, TextEncoder, JSON, Object, Array, Uint8Array, Math, Promise,
    Date: { now: () => now },
    document: { getElementById: (id) => (id === 'sendStatus' ? status : null) },
    status, COMPANY_PHONE: '1877-6901',
    sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    sent: [],
    issued: [],   // 상담 번호 발급 요청(#279) — 접수 요청(sent)과 따로 셈
    holdNext: null,   // 다음 접수 요청 하나를 이 Promise가 끝날 때까지 잡아 둠(응답 지연)
    fetch: async (u, opt) => {
      const body = JSON.parse(opt.body);
      const issue = body.issueSid === 'quick';
      const hold = issue ? null : ctx.holdNext; if (!issue) ctx.holdNext = null;
      if (hold) await hold;
      if (mode.down) throw new TypeError('Failed to fetch');   // 서버에 닿지 않음
      (issue ? ctx.issued : ctx.sent).push(body);
      const res = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
      await handler({ method: 'POST', headers: {}, body }, res);
      if (mode.lose) throw new TypeError('Failed to fetch');   // 서버는 처리했지만 응답 유실
      return { ok: res.code >= 200 && res.code < 300, status: res.code, json: async () => res.body };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(block + '\nthis.sendQuick = sendQuick; this.quickFlow = quickFlow; this.quickFp = quickFp;', ctx);
  return { ctx, store, send: (q) => ctx.sendQuick(JSON.parse(JSON.stringify(q))), flow: (q, hooks) => ctx.quickFlow(JSON.parse(JSON.stringify(q)), hooks), later: (ms) => { now += ms; }, reload: () => tab(store) };
}

let base;
test.before(async () => {
  const { getMenuData } = require('../src/menu/menu-source.js');
  const D = await getMenuData();
  const BASIC = D.menus.find((m) => /^베이직세트/.test(m.name));
  const REGION = Object.keys(D.travel).find((k) => D.travel[k] > 0);
  base = { kind: 'quote', contact: { name: '시험회사', phone: PHONE }, items: [{ name: BASIC.name, qty: 300 }], region: REGION, loc: '확정', elecOk: true, startH: 12, endH: 15, sides: { 좌: false, 우: false } };
});
test.beforeEach(() => { calls = { slack: [], sheet: [], board: [] }; mode = {}; handler._reset(); });

test('#252 화면: 저장소에는 연락처·입력 원문 없이 지문·상담 번호·영수증만', async () => {
  const t = tab();
  const r = await t.send({ ...base, sid: 'quick-browser-0001' });
  assert.equal(r.ok, true);
  const raw = t.store.get('quickSend2');
  assert.ok(raw);
  assert.doesNotMatch(raw, /0000-0008|00000008|시험회사/);
  const entry = Object.values(JSON.parse(raw))[0];
  assert.deepEqual(Object.keys(entry).sort(), ['at', 'receipt', 'sid']);
});

test('#252 화면: 완료된 같은 신청을 다시 눌러도 화면이 혼자 판단하지 않고 서버에 물어 already', async () => {
  const t = tab();
  const first = await t.send({ ...base, sid: 'quick-browser-0002' });   // 배포 전 화면 모양 번호 → 서버가 비밀값 번호 표를 돌려줌(#279)
  assert.match(first.sid, /^quick-[0-9a-f-]{36}\.[\w-]{22}$/, '화면은 서버 표로 바꿔 저장');
  handler._reset();   // 다른 서버 인스턴스
  const t2 = t.reload();
  const again = await t2.send({ ...base, sid: 'quick-browser-9999' });   // 새로고침 뒤 새 번호로 눌러도 같은 신청
  assert.equal(t2.ctx.sent.length, 1, '화면 저장값으로 끝내지 않고 서버에 물음');
  assert.equal(t2.ctx.sent[0].quick.sid, first.sid);
  assert.ok(t2.ctx.sent[0].retry.receipt);
  assert.equal(again.ok, true);
  assert.equal(again.again, true);
  assert.equal(calls.slack.length, 1, '담당자 알림은 한 번');
});

test('#252 화면: 응답이 유실돼도 보내기 전에 저장한 같은 상담 번호로 다시 보내 같은 인스턴스는 중복 없음', async () => {
  const t = tab();
  mode.lose = true;
  const a = await t.send({ ...base, sid: 'quick-browser-0003' });
  assert.equal(a.net, true);
  mode.lose = false;
  const b = await t.send({ ...base, sid: 'quick-browser-0004' });
  assert.equal(t.ctx.sent[1].quick.sid, 'quick-browser-0003');
  assert.equal(b.ok, true);
  assert.equal(calls.slack.length, 1);
});

test('#252 화면: 보드만 실패 → 다시 누르면 영수증으로 보드만 다시, 내용이 다르면 새 신청', async () => {
  const t = tab();
  mode.board = 'fail';
  const a = await t.send({ ...base, sid: 'quick-browser-0005' });
  assert.equal(a.ok, true);
  assert.equal(a.d.complete, false);
  mode.board = 'ok'; handler._reset();
  const b = await t.send({ ...base, sid: 'quick-browser-0006' });
  assert.ok(t.ctx.sent[1].retry && t.ctx.sent[1].retry.receipt);
  assert.equal(b.d.complete, true);
  assert.equal(calls.slack.length, 1);
  const c = await t.send({ ...base, items: [{ ...base.items[0], qty: 400 }], sid: 'quick-browser-0007' });
  assert.equal(t.ctx.sent[2].quick.sid, 'quick-browser-0007');
  assert.equal(t.ctx.sent[2].retry, undefined);
  assert.equal(c.ok, true);
  assert.equal(calls.slack.length, 2);
});

test('#252 화면: 10분이 지나면 같은 내용도 새 신청(새 상담 번호), 저장소는 20건까지', async () => {
  const t = tab();
  await t.send({ ...base, sid: 'quick-browser-0008' });
  t.later(11 * 60 * 1000);
  await t.send({ ...base, sid: 'quick-browser-0009' });
  assert.equal(t.ctx.sent[1].quick.sid, 'quick-browser-0009');
  for (let i = 0; i < 25; i++) await t.send({ ...base, items: [{ ...base.items[0], qty: 300 + i + 1 }], sid: `quick-browser-1${String(i).padStart(3, '0')}` });
  assert.ok(Object.keys(JSON.parse(t.store.get('quickSend2'))).length <= 20);
});

// ───────── #252 GPT·Codex 3차: 실제 화면 연결(본견적 → 새로고침·재계산 → 추가 정보) ─────────
const boardSids = () => calls.board.map((b) => b.p_rows[0].session_id);
const EXTRA = { contact: { name: '시험회사', phone: PHONE }, eventDate: '2026-12-24', payMethod: '세금계산서', address: '', email: '' };

// 상담 번호(#279): 화면은 번호를 만들지 않고(sid 빈 값) 서버 발급 표를 받아 씀. 보드에 남는 상담 id = 표 앞부분(서버 id)
const TOKEN_RE = /^quick-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{22}$/;
const sidOf = (token) => String(token).split('.')[0];

test('#252 화면 연결: 새로고침 뒤 같은 견적을 다시 계산해도 추가 정보는 처음 상담 번호로 — 본견적과 같은 상담에 붙음', async () => {
  const t = tab();
  const f1 = t.flow({ ...base, sid: '' });
  await f1.sent;
  assert.match(f1.sid(), TOKEN_RE, '서버가 발급한 표');
  handler._reset();
  const t2 = t.reload();
  const f2 = t2.flow({ ...base, sid: '' });   // 계산 버튼을 다시 눌러도
  const r = await f2.sendExtra(EXTRA);
  assert.equal(f2.sid(), f1.sid());
  assert.equal(r.ok, true);
  assert.equal(t2.ctx.issued.length, 0, '같은 신청 재시도는 번호를 새로 받지 않음');
  assert.equal(t2.ctx.sent[1].quick.kind, 'extra');
  assert.equal(t2.ctx.sent[1].quick.sid, f1.sid());
  assert.deepEqual([...new Set(boardSids())], [sidOf(f1.sid())], '본견적·추가 정보 모두 한 상담');
  assert.equal(calls.slack.length, 2, '본견적 1 + 추가 정보 1');
});

test('#252 화면 연결: 서로 다른 견적 두 건에 같은 추가 정보를 보내도 각각의 상담으로 전달(앞 견적 기록으로 끝내지 않음)', async () => {
  const t = tab();
  const a = t.flow({ ...base, sid: '' });
  const ra = await a.sendExtra(EXTRA);
  const b = t.flow({ ...base, items: [{ ...base.items[0], qty: 400 }], sid: '' });
  const rb = await b.sendExtra(EXTRA);
  assert.equal(ra.ok && rb.ok, true);
  assert.equal(rb.again, false);
  assert.notEqual(a.sid(), b.sid());
  assert.equal(t.ctx.sent[3].quick.sid, b.sid());
  assert.equal(calls.slack.length, 4);
  assert.deepEqual([...new Set(boardSids())].sort(), [sidOf(a.sid()), sidOf(b.sid())].sort());
});

test('#252 화면 연결: 이미 전달된 같은 견적이면 "새 견적으로 다시 신청" 버튼 — 누르면 새 상담 번호로 새 신청, 추가 정보도 새 번호', async () => {
  const t = tab();
  const first = t.flow({ ...base, sid: '' });
  await first.sent;
  const again = t.flow({ ...base, sid: '' });
  const r = await again.sent;
  assert.equal(r.again, true);
  assert.match(t.ctx.status.innerHTML, /새 견적으로 다시 신청/);
  assert.equal(calls.slack.length, 1);
  await t.ctx.status.btn.onclick.call(t.ctx.status.btn);
  assert.equal(calls.slack.length, 2, '새 신청은 담당자에게 다시 전달');
  const fresh = t.ctx.sent[t.ctx.sent.length - 1].quick;
  assert.match(fresh.sid, TOKEN_RE);
  assert.notEqual(fresh.sid, first.sid(), '새 신청은 새로 발급한 번호');
  assert.equal(fresh.sid, again.sid(), '추가 정보도 새 상담 번호로');
});

// ───────── #252 GPT 최종: 새 신청 응답 지연 중 추가 정보 · 본견적 실패 뒤 추가 정보 · 추가 정보 완료 뒤 새 신청 ─────────
test('#252 GPT 최종: 새 신청 응답이 늦는 사이 추가 정보를 눌러도 새 본견적이 확정된 뒤 새 상담 번호로', async () => {
  const t = tab();
  const first = t.flow({ ...base, sid: '' });
  await first.sent;
  const again = t.flow({ ...base, sid: '' });
  await again.sent;
  let release; t.ctx.holdNext = new Promise((ok) => { release = ok; });
  const freshDone = t.ctx.status.btn.onclick.call(t.ctx.status.btn);   // 새 신청 — 응답 지연
  const extra = again.sendExtra(EXTRA);                                 // 그 사이 추가 정보 클릭
  release();
  await freshDone;
  const r = await extra;
  assert.equal(r.ok, true);
  const kinds = t.ctx.sent.map((b) => `${b.quick.kind}:${b.quick.sid}`);
  const freshSid = again.sid();
  assert.notEqual(freshSid, first.sid());
  assert.deepEqual(kinds.slice(-2), [`quote:${freshSid}`, `extra:${freshSid}`], '새 본견적 다음에 같은 새 번호로 추가 정보');
  assert.ok(!kinds.includes(`extra:${first.sid()}`), '이전 상담에 추가 정보가 붙지 않음');
});

test('#252 GPT 최종: 본견적 전달이 확인되지 않으면 같은 번호로 다시 보낸 뒤에만 추가 정보, 또 실패면 추가 정보 안 보냄', async () => {
  const t = tab();
  mode.down = true;
  const f = t.flow({ ...base, sid: '' });
  assert.equal((await f.sent).net, true, '번호 발급부터 닿지 않음 — 보내지 않음');
  const stuck = await f.sendExtra(EXTRA);                // 다시 실패 → 추가 정보만 남는 상담 없음
  assert.deepEqual([stuck.ok, stuck.parent], [false, true]);
  assert.equal(t.ctx.sent.length, 0);
  mode.down = false;
  const r = await f.sendExtra(EXTRA);                    // 복구 → 번호를 받고 본견적, 그 뒤 같은 번호로 추가 정보
  assert.equal(r.ok, true);
  assert.equal(t.ctx.issued.length, 1);
  assert.deepEqual(t.ctx.sent.map((b) => `${b.quick.kind}:${b.quick.sid}`), [`quote:${f.sid()}`, `extra:${f.sid()}`]);
  assert.deepEqual([...new Set(boardSids())], [sidOf(f.sid())]);
});

test('#252 GPT 최종: 추가 정보를 보낸 뒤 새 신청하면 추가 정보 완료 표시를 초기화하고, 다시 보낸 추가 정보는 새 번호로', async () => {
  const t = tab();
  const first = t.flow({ ...base, sid: '' });
  await first.sent;
  let resets = 0;
  const again = t.flow({ ...base, sid: '' }, { onReset: () => { resets++; } });
  assert.equal((await again.sendExtra(EXTRA)).ok, true);
  assert.equal(t.ctx.sent.at(-1).quick.sid, first.sid());
  await t.ctx.status.btn.onclick.call(t.ctx.status.btn);
  assert.equal(resets, 1, '새 신청 → 추가 정보 칸 초기화');
  assert.equal((await again.sendExtra(EXTRA)).ok, true);
  const last = t.ctx.sent.at(-1).quick;
  assert.equal(last.kind, 'extra');
  assert.notEqual(last.sid, first.sid());
  assert.equal(last.sid, again.sid());
});

test('#279 재검수 P0-2 화면: 배포 전 접수가 남은 탭을 새로고침 → 같은 견적 재확인 → 추가 정보 → 모두 배포 전 상담 번호로', async () => {
  const V1 = require('./fixtures/sid-v1-quick.json');   // 배포 전 서버(9ddc1e1)가 실제로 낸 번호·영수증
  const realNow = Date.now; Date.now = () => V1.now + 5 * 60 * 1000;   // 서버 시각: 배포 전 접수 5분 뒤
  try {
    const t = tab();
    const q = JSON.parse(JSON.stringify(V1.quick));
    const fp = await t.ctx.quickFp(JSON.parse(JSON.stringify(q)));
    t.store.set('quickSend2', JSON.stringify({ [fp]: { sid: V1.sid, receipt: V1.receipt, at: t.ctx.Date.now() } }));   // 배포 전 화면이 남긴 저장값
    const f = t.flow({ ...q, sid: '' });   // 새 화면: 같은 견적을 다시 계산
    const r = await f.sendExtra(EXTRA);
    assert.equal(r.ok, true);
    assert.equal(t.ctx.issued.length, 0, '새 번호를 받지 않음');
    assert.deepEqual(t.ctx.sent.map((b) => b.quick.kind), ['quote', 'extra']);
    assert.ok(t.ctx.sent[0].retry && t.ctx.sent[0].retry.receipt, '본견적은 배포 전 영수증으로 재확인');
    assert.equal(String(f.sid()).split('.')[0], V1.sid, '추가 정보는 서버가 돌려준 표(배포 전 번호)로');
    assert.deepEqual([...new Set(boardSids())], [V1.sid], '본견적·추가 정보 모두 배포 전 상담');
    assert.equal(calls.slack.length, 1, '본견적 알림 다시 안 감, 추가 정보 1건');
  } finally { Date.now = realNow; }
});
