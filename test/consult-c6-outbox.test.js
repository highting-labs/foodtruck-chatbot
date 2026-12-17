// 견적 통합 개편 C6 — outbox 회수·정산(M0 §4-3·§5-3, 10장 C-6, GPT GO 완료 기준 B3/C6). 모의 보드·모의 발송만
const test = require('node:test');
const assert = require('node:assert');
const rpc = require('../src/consult/board-rpc.js');
const { sweepOutbox, noticeFor, resultOf } = require('../src/consult/outbox.js');

// 모의 보드 outbox: 상태 전이(보드 계약 §6-2 C-6) — accepted→done, failed→3회 안 pending/넘으면 held, unknown→held
function mockOutbox(rows) {
  const box = new Map(rows.map((r) => [r.notice_key, { ...r, state: 'pending', attempts: 0, gen: 0 }]));
  const fn = async (name, a) => {
    if (name === 'chat_outbox_claim') {
      const got = [];
      for (const r of box.values()) if (r.state === 'pending' && got.length < a.p_limit) {
        r.state = 'claimed'; r.attempts++; r.gen++; got.push({ ...r, claim_token: `${r.notice_key}#${r.gen}` });
      }
      return { ok: true, data: got };
    }
    if (name === 'chat_outbox_settle') {
      const r = box.get(a.p_notice_key);
      if (!r || r.state !== 'claimed' || a.p_claim_token !== `${r.notice_key}#${r.gen}`) return { ok: true, data: [{ applied: false }] };
      r.state = a.p_result === 'accepted' ? 'done' : a.p_result === 'failed' ? (r.attempts < 3 ? 'pending' : 'held') : 'held';
      return { ok: true, data: [{ applied: true }] };
    }
    return { ok: false };
  };
  return { fn, box };
}
const row = (rev, extra) => ({ notice_key: `11111111-1111-4111-8111-111111111111:${rev}:change`, case_id: '11111111-1111-4111-8111-111111111111', rev, kind: 'change', source: 'chat',
  quote: { lines: [{ qid: 12, name: '베이직세트(커피음료 7종)', qty: 200 + rev, unit: '잔', type: 'menu' }], subtotal: 880000 },
  info: { event: { date: '2027-03-05', start: '11:00', end: '14:00', region: '서울', region_label: '서울 강남구' }, contact: { phone: '010-0000-0101' } }, ...extra });

test('정상: 발송 접수 → done, 문자 1회', async () => {
  const b = mockOutbox([row(1)]); const prev = rpc.setRpc(b.fn); let sent = 0;
  try {
    const r = await sweepOutbox({ send: async () => { sent++; return { state: 'accepted' }; } });
    assert.deepStrictEqual([r.claimed, r.accepted, sent], [1, 1, 1]);
    assert.strictEqual([...b.box.values()][0].state, 'done');
    assert.strictEqual((await sweepOutbox({ send: async () => { sent++; return { state: 'accepted' }; } })).claimed, 0);
  } finally { rpc.setRpc(prev); }
});

test('명확한 실패: 3회까지 다시 잡히고 그 뒤 held', async () => {
  const b = mockOutbox([row(1)]); const prev = rpc.setRpc(b.fn); let sent = 0;
  try {
    for (let i = 0; i < 5; i++) await sweepOutbox({ send: async () => { sent++; return { state: 'failed', reason: 'rejected' }; } });
    assert.strictEqual(sent, 3);
    assert.strictEqual([...b.box.values()][0].state, 'held');
  } finally { rpc.setRpc(prev); }
});

test('발송 여부 불명(unknown·held·예외)은 held, 자동 재발송 없음', async () => {
  for (const send of [async () => ({ state: 'unknown' }), async () => ({ state: 'held' }), async () => { throw new Error('x'); }]) {
    const b = mockOutbox([row(1)]); const prev = rpc.setRpc(b.fn); let n = 0;
    try {
      await sweepOutbox({ send: async (x) => { n++; return send(x); } });
      await sweepOutbox({ send: async (x) => { n++; return send(x); } });
      assert.strictEqual(n, 1);
      assert.strictEqual([...b.box.values()][0].state, 'held');
    } finally { rpc.setRpc(prev); }
  }
});

test('늦은 정산(세대가 바뀐 뒤)은 무시됨', async () => {
  const b = mockOutbox([row(1)]); const prev = rpc.setRpc(b.fn);
  try {
    const claimed = (await b.fn('chat_outbox_claim', { p_limit: 1 })).data[0];   // 오래된 작업자가 잡음
    const r0 = b.box.get(claimed.notice_key); r0.state = 'pending';               // lease 만료로 회수 대상이 됨
    await sweepOutbox({ send: async () => ({ state: 'accepted' }) });            // 새 세대가 보내고 done
    const late = await rpc.outboxSettle({ noticeKey: claimed.notice_key, claimToken: claimed.claim_token, result: 'failed' });
    assert.strictEqual(late.applied, false);
    assert.strictEqual(r0.state, 'done');
  } finally { rpc.setRpc(prev); }
});

test('본문은 notice_key가 가리키는 회차로, 키는 outbox 키', () => {
  const n = noticeFor(row(2));
  assert.strictEqual(n.eventKey, row(2).notice_key);
  assert.match(n.text, /202/);         // 2회차 수량(202)
  assert.match(n.text, /지역: 서울/);   // 기존 문자 규칙대로 지역은 시·도 단위로 줄여 씀(safeArea)
  assert.ok(!n.text.includes('010-0000-0101'), '손님 연락처는 문자에 넣지 않음');
});

test('정산 값 대응', () => {
  assert.deepStrictEqual(['accepted', 'failed', 'unknown', 'held', 'off', undefined].map(resultOf), ['accepted', 'failed', 'unknown', 'unknown', 'unknown', 'unknown']);
});

test('보드 장애면 아무것도 보내지 않음', async () => {
  const prev = rpc.setRpc(async () => ({ ok: false })); let sent = 0;
  try { const r = await sweepOutbox({ send: async () => { sent++; return { state: 'accepted' }; } }); assert.strictEqual(r.ok, false); assert.strictEqual(sent, 0); }
  finally { rpc.setRpc(prev); }
});

test('보드 정산 응답이 boolean이어도 반영 여부를 맞게 읽음(시험 DB 확인)', async () => {
  for (const [data, want] of [[true, true], [false, false], [[{ applied: true }], true], [null, false]]) {
    const prev = rpc.setRpc(async () => ({ ok: true, data }));
    try { assert.strictEqual((await rpc.outboxSettle({ noticeKey: 'k', claimToken: 't', result: 'accepted' })).applied, want); }
    finally { rpc.setRpc(prev); }
  }
});

test('회수 뒤 밀린·보류 건수를 붙임(보드 chat_outbox_stale), 이상한 값은 0', async () => {
  const prev = rpc.setRpc(async (name) => (name === 'chat_outbox_claim' ? { ok: true, data: [] }
    : name === 'chat_outbox_stale' ? { ok: true, data: [{ pending_old: 2, claimed_old: -1, held: 'x' }] } : { ok: false }));
  try { assert.deepStrictEqual((await sweepOutbox()).stale_rows, { pending_old: 2, claimed_old: 0, held: 0 }); }
  finally { rpc.setRpc(prev); }
});

test('문자 본문: 커피 세트·음료·일반 메뉴를 모두 넣고 출장비·옵션 줄은 뺌(GPT #341 P1)', () => {
  const r = row(1, { quote: { quote_status: 'ok', amount_state: 'final', verify_state: 'verified', subtotal: 2000, lines: [
    { qid: 3, name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', type: 'set' },
    { qid: 90, name: '아이스티', qty: 50, unit: '잔', type: 'drink' },
    { qid: 207, name: '미니붕어빵(4ea)', qty: 100, unit: '인분', type: 'menu' },
    { qid: 198, name: '서울·경기남부', qty: 1, unit: '대', type: 'travel' },
    { qid: 181, name: '출력물 추가', qty: 1, unit: '장', type: 'fee' }] } });
  const t = noticeFor(r).text;
  for (const s of ['베이직세트', '200', '아이스티', '미니붕어빵']) assert.ok(t.includes(s), s);
  assert.ok(!t.includes('서울·경기남부') && !t.includes('출력물'), '요금 줄은 메뉴에 안 넣음');
  assert.ok(!t.includes('견적 확인 필요'));
});

test('review·consult·부분 합계면 확정 금액처럼 쓰지 않고 견적 확인 필요', () => {
  for (const q of [{ quote_status: 'review' }, { quote_status: 'consult' }, { quote_status: 'ok', amount_state: 'partial' }, {},
    // 보드 재검증 전·불일치(GPT 최종 P1-3): ok·final이어도 verified가 아니면 금액 없이
    { quote_status: 'ok', amount_state: 'final' }, { quote_status: 'ok', amount_state: 'final', verify_state: 'unverified' },
    { quote_status: 'ok', amount_state: 'final', verify_state: 'mismatch' }]) {
    const n = noticeFor(row(1, { quote: { ...q, subtotal: 2000, lines: [{ name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', type: 'set' }] } }));
    assert.match(n.text, /※ 견적 확인 필요\n\n보드 상담 바로가기/);
    assert.strictEqual(n.vars['#{금액}'], '확인 필요');
  }
});

test('보드 verified 회차만 문자에 금액(GPT 최종 P1-3)', () => {
  const n = noticeFor(row(1, { quote: { quote_status: 'ok', amount_state: 'final', verify_state: 'verified', subtotal: 2000, lines: [{ name: '베이직세트(커피음료 7종)', qty: 200, unit: '잔', type: 'set' }] } }));
  assert.doesNotMatch(n.text, /견적 확인 필요/);
  assert.notStrictEqual(n.vars['#{금액}'], '확인 필요');
});
