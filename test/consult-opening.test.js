// AI 상담 첫 멘트(간편견적 초안 넘기기, 사용자 결정 12-18) — 모의 메뉴만 씀(네트워크·모델 없음)
const test = require('node:test');
const assert = require('node:assert');

process.env.HOME_QUOTE_V2 = '1';
delete process.env.HOME_QUOTE_ORIGINS;

const quick = require('../src/consult/quick-input.js');
const handler = require('../api/consult/opening.js');
const { readDraft, stageOf, opening, draftNote } = require('../src/consult/opening.js');
const { readTurn } = require('../src/consult/chat-turn.js');

const MENUS = {
  menus: [
    { id: 11, name: '베이직세트', spec: '잔', active: true },
    { id: 12, name: '츄러스', spec: '인분', active: true },
    { id: 13, name: '판매 끝난 메뉴', unit: '개', active: false },
  ],
  travel: { '서울': 0, '용인': 50000 }, travelIds: { '서울': 101, '용인': 102 },
};

function call(body, headers = { origin: 'https://foodtruckhouse.com' }) {
  return new Promise((resolve) => {
    const out = { status: 0, headers: {}, body: null };
    const res = {
      setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
      status(s) { out.status = s; return this; },
      json(b) { out.body = b; resolve(out); return this; },
      end() { resolve(out); return this; },
    };
    Promise.resolve(handler({ method: 'POST', headers, body }, res));
  });
}

test('작성 정도별 멘트·추천 버튼이 다름', () => {
  assert.equal(stageOf({}), 'empty');
  assert.equal(stageOf({ kind: '기업 행사', people: '100' }), 'kind');
  assert.equal(stageOf({ items: [{ id: 11, name: '베이직세트' }] }), 'menu');
  assert.equal(stageOf({ items: [{ id: 11, name: '베이직세트' }], date: '2027-01-10', region: '서울' }), 'ready');
  const k = opening({ kind: '기업 행사', people: '100' });
  assert.match(k.reply, /AI 견적 도우미/);
  assert.match(k.reply, /기업 행사 · 100명 행사 기준/);
  const r = opening({ items: [{ id: 11, name: '베이직세트', qty: 300, unit: '잔' }], date: '2027-01-10', region: '서울' });
  assert.match(r.reply, /베이직세트 300잔, 1월 10일 서울 기준/);
  assert.notDeepEqual(k.chips, r.chips);
  const s = opening(null, true);
  assert.equal(s.stage, 'submitted');
  assert.match(s.reply, /접수하신 상담을 이어서/);
  for (const o of [k, r, s, opening({})]) {
    assert.ok(o.chips.length >= 3 && o.chips.every((c) => typeof c.label === 'string'));
    assert.doesNotMatch(o.reply, /담당자|사람|\d\s*원|₩/, '사람 담당자 안내·금액 문장 없음(사용자 결정)');
  }
});

test('초안 읽기: 개인정보 칸은 거부, 메뉴는 서버 메뉴판 이름만', () => {
  for (const k of ['name', 'phone', 'email', 'address', 'loc', 'note']) {
    const r = readDraft({ kind: '축제', [k]: 'x' }, MENUS);
    assert.deepEqual(r.fields, [{ field: `draft.${k}`, reason: 'not_allowed' }]);
  }
  assert.equal(readDraft({ foo: 1 }, MENUS).fields[0].reason, 'unknown');
  const { draft } = readDraft({
    kind: '기업 행사 010-1234-5678', people: 120, items: [{ id: 11, name: '가짜 이름', qty: 300, choices: ['아메리카노'] }, { id: 13, qty: 50 }, { id: 99 }, { id: 11, qty: 1 }],
    date: '2027-01-10', start: '11:00', end: '14:00', region: '102', elec: 'yes', budget: '200만원',
  }, MENUS);
  assert.doesNotMatch(draft.kind, /010-1234-5678/, '연락처 형식은 가림');
  assert.equal(draft.people, '120');
  assert.deepEqual(draft.items, [{ id: 11, name: '베이직세트', qty: 300, unit: '잔', choices: ['아메리카노'] }], '판매 끝남·없는 id·중복은 버림, 이름은 서버 메뉴판');
  assert.equal(draft.region, '용인', '지역 id → 이름');
  const note = draftNote(draft);
  assert.match(note, /아직 접수 전/);
  assert.match(note, /베이직세트 300잔\(음료: 아메리카노\)/);
  assert.match(note, /다시 묻지 말고/);
  assert.equal(draftNote({}), '');
});

test('POST /api/consult/opening: 초안 → 멘트, rev≥1 → 이어서 상담, 개인정보 → 400', async () => {
  quick.setMenuSource(async () => MENUS);
  try {
    const a = await call({ draft: { kind: '축제', items: [{ id: 12, qty: 200 }] } });
    assert.equal(a.status, 200);
    assert.equal(a.body.stage, 'menu');
    assert.match(a.body.reply, /츄러스 200인분/);
    assert.deepEqual(a.body.draft.items[0].name, '츄러스');
    assert.equal(a.headers['cache-control'], 'no-store');
    const b = await call({ rev: 2, draft: { phone: '010' } });
    assert.equal(b.body.stage, 'submitted');
    const c = await call({ draft: { kind: '축제', phone: '01012345678' } });
    assert.equal(c.status, 400);
    assert.equal(c.body.fields[0].field, 'draft.phone');
    const d = await call({}, { origin: 'https://evil.example' });
    assert.equal(d.status, 403);
  } finally { quick.setMenuSource(null); }
});

test('/api/chat 접수 전 턴: 개인정보가 든 초안은 입구에서 거부', () => {
  const base = { sid: 's', client_key: 'abcdefgh', expected_rev: 0, contact_mode: 'keep' };
  const bad = readTurn({ headers: {}, body: { ...base, draft: { email: 'a@b.c' } } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.fields, [{ field: 'draft.email', reason: 'not_allowed' }]);
});
