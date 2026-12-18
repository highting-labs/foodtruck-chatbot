// #263·#264 직원 상담 알림(12-09 결정: SOLAPI 문자 SMS/LMS 전용) — 검증된 값만·바로가기·발송 결과 구분(접수/불명/실패)·선점 기록·간편 견적 경로
// 실제 발송 없음 — fetch 모의. 번호는 가짜(010-0000-0xxx)
const test = require('node:test');
const assert = require('node:assert/strict');
const ENV = { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', BOARD_URL: 'https://board.test' };
const { buildNotice, sendStaffNotice, boardLink, safeArea, staffNoticeMode, recipients } = require('../src/notification/staff-notice.js');
const { classify, lookupStatus } = require('../src/notification/solapi.js');

function withEnv(extra, fn) {
  return async () => {
    const keep = { ...process.env };
    for (const k of ['STAFF_NOTIFY', 'STAFF_ALIMTALK_ENABLED', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'CHAT_LOG_KEY', 'KAKAO_PFID', 'STAFF_TPL_NEW']) delete process.env[k];
    Object.assign(process.env, ENV, extra);
    try { await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  };
}
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const DB = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key' };
// 보드 DB 함수(staff_notice_claim·settle) 모의 — docs/integrations/staff-notices.sql과 같은 규칙
function fakeDb() {
  const rows = new Map();
  const handle = (u, body) => {
    if (u.endsWith('/rpc/staff_notice_claim')) return res(200, body.p_rows.map((r) => {
      const had = rows.get(r.notice_key);
      if (!had) { rows.set(r.notice_key, { ...r }); return { notice_key: r.notice_key, claimed: true, accept_state: r.accept_state, message_id: null }; }
      if (r.retry_failed && had.accept_state === 'failed') { Object.assign(had, { accept_state: 'sending', final_state: 'pending', message_id: null }); return { notice_key: r.notice_key, claimed: true, accept_state: 'sending', message_id: null }; }
      return { notice_key: r.notice_key, claimed: false, accept_state: had.accept_state, message_id: had.message_id || null };
    }));
    if (u.endsWith('/rpc/staff_notice_settle')) { let n = 0; for (const r of body.p_rows) { const had = rows.get(r.notice_key); if (had && had.accept_state === 'sending') { Object.assign(had, r); n++; } } return res(200, n); }
    return null;
  };
  return { rows, handle };
}
// solapi: 응답(또는 함수), db: fakeDb() 또는 null(설정 없음)
function mockFetch({ solapi, db }) {
  const log = [];
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (db && u.startsWith('https://sb.test/')) { const r = db.handle(u, body); if (r) return r; }
    if (u.startsWith('https://api.solapi.com/')) { log.push({ url: u, body }); return typeof solapi === 'function' ? solapi(log.length) : solapi; }
    throw new Error('unexpected URL: ' + u);
  };
  return log;
}

test('#264 알림 내용: 검증된 값만(날짜 형식·지역 목록 지명·서버 계산 메뉴), 손님 글은 넣지 않음', withEnv({}, () => {
  const n = buildNotice({ kind: 'change', eventDate: '2026-12-24', region: '서울 강남구 테헤란로 123 5층', items: [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 100, unit: '인분' }],
    subtotal: 1090000, needsCheck: true, sessionId: 'aaaaaaaa-1111-2222-3333-444444444444', now: new Date('2026-12-08T07:05:00Z') });
  assert.equal(n.text, '[푸드트럭 AI 상담]\n\n상담 변경 요청이 접수되었습니다.\n\n날짜: 12/24\n시간: 확인 필요\n지역: 서울\n메뉴·수량:\n- 간편세트(커피음료 4종): 300잔\n- 츄러스(30cm): 100인분\n\n보드 상담 바로가기\nhttps://board.test/index.html?chat=aaaaaaaa-1111-2222-3333-444444444444', '여러 메뉴는 메뉴마다 수량');
  assert.match(n.eventKey, /^[0-9a-f]{40}$/);
  const leak = buildNotice({ kind: 'new', region: '홍길동 010-5555-0199 우리집 앞', eventDate: '홍길동 생일 다음날', items: [], subtotal: null, sessionId: 'x' });
  const all = JSON.stringify(leak);
  for (const pii of ['홍길동', '5555', '우리집', '생일']) assert.ok(!all.includes(pii), pii);
  assert.equal(leak.text, '[푸드트럭 AI 상담]\n\n신규 상담이 접수되었습니다.\n\n날짜: 확인 필요\n시간: 확인 필요\n지역: 확인 필요\n메뉴: 확인 필요\n수량: 확인 필요\n\n보드 상담 바로가기\nhttps://board.test/index.html?chat=all');
  // 12-09: 어디서 온 상담인지(챗봇 상담·간편 견적)와 배식 시간 — 시간은 "HH:MM~HH:MM" 모양일 때만, 그 밖(미정·손님 글)은 생략
  const quick = buildNotice({ kind: 'new', eventDate: '2026-12-24', time: '11:00 ~ 14:00', region: '강남구', items: [], source: 'quick', sessionId: 'x' });
  assert.equal(quick.text.split('\n').slice(0, 7).join('\n'), '[푸드트럭 간편 견적]\n\n신규 상담이 접수되었습니다.\n\n날짜: 12/24\n시간: 11:00~14:00\n지역: 강남');
  const odd = buildNotice({ kind: 'new', eventDate: '2026-12-24', time: '점심쯤 010-5555-0199', region: '강남구', items: [], sessionId: 'x' });
  assert.equal(odd.text.split('\n')[5], '시간: 확인 필요', '시간 모양이 아니면 확인 필요(손님 글 안 넣음)');
  assert.equal(safeArea('경기 수원시 영통구 광교로 1'), '수원');
  assert.equal(safeArea('김부산 님 댁'), '부산', '지명 단어만 남김(다른 글자는 버림)');
}));

test('#264 바로가기: https 보드 주소 + 상담 id, id가 없거나 이상하면 목록(all), 보드 주소가 이상하면 링크 없음', withEnv({}, () => {
  assert.equal(boardLink('aaaaaaaa-1111'), 'https://board.test/index.html?chat=aaaaaaaa-1111');
  assert.equal(boardLink('../../x'), 'https://board.test/index.html?chat=all');
  process.env.BOARD_URL = 'http://board.test';
  assert.equal(boardLink('aaaaaaaa-1111'), '', 'http 주소는 쓰지 않음');
  process.env.BOARD_URL = 'https://board.test/path?x=1';
  assert.equal(boardLink('aaaaaaaa-1111'), '', '경로·쿼리가 붙은 주소는 쓰지 않음');
}));

test('#264 채널(12-09): 담당자 번호가 있으면 문자가 기본, off면 끔, 알림톡은 별도 스위치 없으면 문자로, 수신자는 첫 번호 1명', withEnv({}, () => {
  assert.equal(staffNoticeMode(), 'sms', 'STAFF_ALERT_TO만 있어도 문자');
  process.env.STAFF_NOTIFY = 'off'; assert.equal(staffNoticeMode(), '');
  process.env.STAFF_NOTIFY = 'alimtalk'; assert.equal(staffNoticeMode(), 'sms', '알림톡은 보류 — 문자로');
  process.env.STAFF_ALIMTALK_ENABLED = '1'; assert.equal(staffNoticeMode(), 'alimtalk', '보존 코드는 스위치로만');
  delete process.env.STAFF_NOTIFY; delete process.env.STAFF_ALERT_TO; assert.equal(staffNoticeMode(), '', '번호 없으면 예전 경로');
  process.env.STAFF_ALERT_TO = '12345, 010-0000-0902, 010-0000-0901';
  assert.deepEqual(recipients(), ['01000000902'], '잘못된 번호 제외, 첫 번호 1명만');
}));

test('#264 문자 바이트: 90바이트 이하 SMS, 넘으면 LMS(EUC-KR 기준 한글 2·영문 1) — 실제 발송 type도 같음', withEnv({ BOARD_URL: 'https://foodtruck-board.vercel.app', ...DB }, async () => {
  const { smsBytes, textType } = require('../src/notification/staff-notice.js');
  const n = buildNotice({ kind: 'new', eventDate: '2026-12-24', region: '강남구', items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], sessionId: 'aaaaaaaa-1111-2222-3333-444444444444' });
  assert.equal(textType(n.text), 'LMS');
  const noLink = n.text.split('\n').slice(0, 1).join('\n');
  assert.equal(textType(noLink), 'SMS');
  assert.equal(smsBytes('가'.repeat(45)), 90); assert.equal(textType('가'.repeat(45)), 'SMS'); assert.equal(textType('가'.repeat(45) + 'a'), 'LMS');
  const real = global.fetch;
  try {
    const log = mockFetch({ solapi: res(200, { statusCode: '2000', messageId: 'M1' }), db: fakeDb() });
    const r = await sendStaffNotice(n);
    assert.deepEqual([r.state, r.channel, log[0].body.message.type, log[0].body.message.subject], ['accepted', 'lms', 'LMS', '푸드트럭 상담']);
    assert.equal(log[0].body.message.kakaoOptions, undefined, '알림톡 아님');
    process.env.BOARD_URL = '';
    const s = await sendStaffNotice(buildNotice({ kind: 'new', eventDate: '2026-12-24', region: '강남구', items: [{ name: '츄러스', servings: 100 }], sessionId: 'aaaaaaaa-1111-2222-3333-444444444445' }));
    assert.deepEqual([s.channel, log[1].body.message.type, log[1].body.message.subject], ['lms', 'LMS', '푸드트럭 상담'], '양식이 길어져 보드 주소가 없어도 LMS');
  } finally { global.fetch = real; }
}));

test('#264 솔라피 결과 구분: 2000·3000·4000+메시지 id만 접수, 거절은 실패, 해석 불능(빈 응답·코드/id 없음·5xx·네트워크)은 불명', () => {
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2000', messageId: 'M1' } }).state, 'accepted');
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2000' } }).state, 'unknown', '정상 코드인데 id 없음 → 다시 안 보냄');
  assert.equal(classify({ httpOk: true, status: 200, result: {} }).state, 'unknown', '2xx 빈 객체');
  assert.deepEqual(classify({ httpOk: true, status: 200, result: { statusCode: '2230', statusMessage: '잔액 부족', messageId: 'M2' } }), { state: 'failed', code: '2230', reason: 'balance_low' });
  assert.equal(classify({ httpOk: false, status: 400, result: { errorCode: 'NotEnoughBalance', errorMessage: '잔액이 부족합니다' } }).reason, 'balance_low');
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2062', statusMessage: '발신번호 미등록', messageId: 'M3' } }).state, 'failed');
  assert.equal(classify({ httpOk: true, status: 200, result: null }).state, 'unknown', '빈 응답');
  assert.equal(classify({ httpOk: false, status: 503, result: {} }).state, 'unknown', '서버 오류');
});

test('#264 최종 결과 조회: 4000 수신 완료 / 2000·3000 대기 / 그 밖 실패, 조회 실패는 ok:false(0건 성공으로 숨기지 않음)', withEnv({}, async () => {
  const real = global.fetch;
  try {
    const urls = [];
    global.fetch = async (u) => { urls.push(String(u)); return res(200, { messageList: { A: { statusCode: '4000' }, B: { statusCode: '3000' }, C: { statusCode: '3104' } } }); };
    { const st = await lookupStatus(['A', 'B', 'C']);
      const q = new URL(urls[0]).searchParams;
      assert.deepEqual(q.getAll('messageIds[]'), ['A', 'B', 'C'], '솔라피가 거르는 형식(12-09 실발송 확인) — JSON 문자열은 0건'); assert.equal(st.ok, true); assert.deepEqual([st.list.A.state, st.list.B.state, st.list.C.state], ['delivered', 'pending', 'failed']); }
    global.fetch = async () => { throw new Error('down'); };
    assert.equal((await lookupStatus(['A'])).ok, false);
    global.fetch = async () => res(401, { errorCode: 'Unauthorized' });
    assert.equal((await lookupStatus(['A'])).ok, false);
    // GPT 검수 7543023799: 목록이 없거나 이상하면 조회 실패, 상태 코드 없는 행은 불명
    for (const body of [{}, { messageList: null }, { messageList: [] }, { messageList: 'x' }]) {
      global.fetch = async () => res(200, body);
      assert.equal((await lookupStatus(['A'])).ok, false, JSON.stringify(body));
    }
    global.fetch = async () => res(200, { messageList: { A: { status: 'PENDING' }, B: { statusCode: '4000', replacements: 1 } } });
    const st = await lookupStatus(['A', 'B']);
    assert.deepEqual([st.ok, st.list.A.state, st.list.B.state, st.list.B.replaced], [true, 'unknown', 'delivered', true]);
  } finally { global.fetch = real; }
}));

test('#264 선점 기록: 같은 접수는 1번만(동시·반복), 접수/불명은 다시 안 보냄, 거절만 다시 보냄, 기록 순서는 선점 → 발송 → 결과', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    const n = buildNotice({ kind: 'new', region: '강남구', items: [{ name: '츄러스', servings: 100 }], sessionId: 'aaaaaaaa-1111-2222' });
    // 동시 두 요청 → 발송 1건
    let db = fakeDb(); let log = mockFetch({ solapi: res(200, { statusCode: '2000', messageId: 'M1' }), db });
    const [a, b] = await Promise.all([sendStaffNotice(n), sendStaffNotice(n)]);
    assert.equal(log.length, 1, '동시 요청도 1건');
    assert.deepEqual([a.state, b.state].sort(), ['accepted', 'unknown'], '나중 요청은 보내는 중(불명)으로 받고 보내지 않음');
    const row = db.rows.get(n.eventKey + ':1');
    assert.deepEqual([row.accept_state, row.final_state, row.message_id, row.channel], ['accepted', 'pending', 'M1', 'lms'], '바로가기 포함 → LMS');
    assert.ok(!JSON.stringify([...db.rows.values()]).includes('0901'), '기록에 직원 번호 없음');
    // 같은 접수 반복(다른 인스턴스) → 0건, 기존 접수 상태 그대로
    const again = await sendStaffNotice(n);
    assert.deepEqual([log.length, again.state, again.already], [1, 'accepted', true]);
    // 불명(시간 초과) → 다음 요청에서도 다시 안 보냄, ok로 덮지 않음
    db = fakeDb(); log = mockFetch({ solapi: () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, db });
    assert.equal((await sendStaffNotice(n)).state, 'unknown');
    const u2 = await sendStaffNotice(n);
    assert.deepEqual([log.length, u2.state, u2.ok], [1, 'unknown', false]);
    // 거절(잔액 부족) → 다시 보내면 1건 더
    db = fakeDb(); log = mockFetch({ solapi: (i) => (i === 1 ? res(400, { errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' }) : res(200, { statusCode: '2000', messageId: 'M2' })), db });
    const f = await sendStaffNotice(n);
    assert.deepEqual([f.state, f.reason, db.rows.get(n.eventKey + ':1').balance_low], ['failed', 'balance_low', true]);
    const f2 = await sendStaffNotice(n);
    assert.deepEqual([log.length, f2.state], [2, 'accepted']);
    // 내용이 다른 접수(변경 요청)는 다른 키 → 보냄
    const chg = await sendStaffNotice(buildNotice({ kind: 'change', region: '강남구', items: [{ name: '츄러스', servings: 200 }], sessionId: 'aaaaaaaa-1111-2222' }));
    assert.deepEqual([log.length, chg.state], [3, 'accepted']);
  } finally { global.fetch = real; }
}));

// GPT 검수 7543023799: 선점이 분명하지 않으면(DB 장애·설정 없음·응답 유실·claimed 값 없음·다른 키) 보내지 않고 보류 — 중복 발송 금지
test('#264 선점 불명: DB 장애·설정 없음·이상한 응답이면 문자 0건, state held(접수 원본은 보드에서 확인)', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    const cases = [
      ['500', () => res(500, {}), 'claim_unconfirmed'],
      ['빈 배열', () => res(200, []), 'claim_unconfirmed'],
      ['claimed 없음', () => res(200, [{ notice_key: 'x' }]), 'claim_unconfirmed'],
      ['응답 유실', () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, 'claim_unconfirmed'],
    ];
    for (const [name, db, reason] of cases) {
      const log = [];
      global.fetch = async (url) => { const u = String(url); if (u.startsWith('https://sb.test/')) return db(); log.push(u); return res(200, { statusCode: '2000', messageId: 'M1' }); };
      const r = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
      assert.deepEqual([log.length, r.state, r.reason], [0, 'held', reason], name);
    }
    for (const k of Object.keys(DB)) delete process.env[k];
    const log = mockFetch({ solapi: res(200, { statusCode: '2000', messageId: 'M1' }), db: null });
    const off = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
    assert.deepEqual([log.length, off.state, off.reason], [0, 'held', 'notice_db_off'], 'DB 설정 없으면 보내지 않음');
  } finally { global.fetch = real; }
}));

test('#264 결과 기록 0행·실패: 문자는 접수됐어도 logged:false(성공으로 숨기지 않음)', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    for (const settle of [res(200, 0), res(500, {})]) {
      const db = fakeDb();
      global.fetch = async (url, opt = {}) => { const u = String(url); const body = opt.body ? JSON.parse(opt.body) : null;
        if (u.endsWith('/rpc/staff_notice_settle')) return settle; if (u.startsWith('https://sb.test/')) return db.handle(u, body); return res(200, { statusCode: '2000', messageId: 'M1' }); };
      const r = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
      assert.deepEqual([r.state, r.logged], ['accepted', false]);
    }
  } finally { global.fetch = real; }
}));

test('#264 설정 없음: 키·발신번호·수신자가 없으면 보내지 않고 env_missing(다시 보내도 되는 실패)', withEnv({}, async () => {
  const real = global.fetch;
  try {
    const log = mockFetch({ solapi: res(200, {}), db: null });
    delete process.env.SOLAPI_API_SECRET;
    const r = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
    assert.deepEqual([r.state, r.reason, log.length], ['failed', 'env_missing', 0]);
  } finally { global.fetch = real; }
}));

test('#264 간편 견적: 보드 저장 + 문자 접수면 "접수됨"(channel staff), 보드 실패면 문자가 갔어도 실패 응답·다시 눌러도 문자 0건, 예전 문자 경로 없음', withEnv({ RL_OFF: '1', SHEET_WEBHOOK_URL: 'https://sheet.test/hook', LEAD_SMS_ENABLED: 'true', ALERT_TO: '010-0000-0999', ...DB }, async () => {
  delete process.env.SLACK_WEBHOOK_LEAD;
  const handler = require('../api/notify.js');
  const real = global.fetch;
  const call = async (mode, board, sid) => {
    const calls = [];
    const db = call.db;
    global.fetch = async (url, opt = {}) => {
      const u = String(url); calls.push({ url: u, body: opt.body });
      if (u.startsWith('https://api.solapi.com/')) {
        if (mode === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
        return mode === 'ok' ? res(200, { statusCode: '2000', messageId: 'M1' }) : res(400, { errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' });
      }
      if (u.includes('chat_log_add')) return res(board ? 200 : 500, {});
      { const r = db.handle(u, opt.body ? JSON.parse(opt.body) : null); if (r) return r; }
      if (u === 'https://sheet.test/hook') return res(200, {});
      throw new Error('unexpected URL: ' + u);
    };
    const out = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
    await handler({ method: 'POST', headers: {}, body: { message: '테스트 견적 800,000원 / 연락처 010-5555-0199', vars: { 연락처: '010-5555-0199', 담당자: '홍길동', 지역: '강남구' }, board: { sid } } }, out);
    return { out, calls, sol: calls.filter((c) => c.url.startsWith('https://api.solapi.com/')) };
  };
  try {
    for (const mode of ['ok', 'fail', 'timeout']) {
      call.db = fakeDb();
      const { out, sol, calls } = await call(mode, true, 'quick-test-' + mode + '-0001');
      // 상담 기록에 문자 이벤트 키가 먼저 남고 staff_notices.event_key와 같음(문자 행이 없어도 "문자 미확인"으로 구분)
      const logBody = JSON.stringify(JSON.parse(calls.find((c) => c.url.includes('chat_log_add')).body));
      const claimRow = JSON.parse(calls.find((c) => c.url.endsWith('/rpc/staff_notice_claim')).body).p_rows[0];
      assert.match(claimRow.event_key, /^[0-9a-f]{40}$/);
      assert.ok(logBody.includes('"noticeKey":"' + claimRow.event_key + '"'), mode + ': 상담 기록 meta.noticeKey = event_key');
      assert.equal(sol.length, 1, mode + ': 직원 문자 1건만(예전 문자 경로 없음)');
      const m = JSON.parse(sol[0].body).message;
      assert.ok(!sol[0].body.includes('5555') && !sol[0].body.includes('홍길동'), '알림에 개인정보 없음');
      assert.deepEqual([m.to, m.kakaoOptions], ['01000000901', undefined], '직원 번호로 문자만');
      assert.equal(out.code, 200, mode + ' ' + JSON.stringify(out.body));
      assert.equal(out.body.notice, mode === 'ok' ? 'accepted' : mode === 'fail' ? 'failed' : 'unknown');
      if (mode === 'fail') { assert.equal(out.body.complete, false); assert.equal(out.body.channel, 'board'); }
      else assert.equal(out.body.channel, 'staff', '담당자 "전달"이 아니라 접수');
    }
    // 보드 저장 실패 + 문자 접수/불명 → 손님 실패 응답, 같은 신청을 다시 누르면 보드만 다시(문자 0건)
    for (const mode of ['ok', 'timeout']) {
      call.db = fakeDb();
      const sid = 'quick-test-board-' + mode + '-0002';
      const first = await call(mode, false, sid);
      assert.equal(first.out.code, 502, mode + ' ' + JSON.stringify(first.out.body));
      assert.deepEqual([first.out.body.ok, first.out.body.reason, first.out.body.notice], [false, 'board_failed', mode === 'ok' ? 'accepted' : 'unknown']);
      const retry = await call(mode, true, sid);
      assert.equal(retry.sol.length, 0, mode + ': 다시 눌러도 문자는 다시 안 감');
      assert.deepEqual([retry.out.code, retry.out.body.ok, retry.out.body.channel], [200, true, 'staff']);
    }
  } finally { global.fetch = real; }
}));

test('#264 리뷰: 같은 상담의 다른 변경(문자 본문은 같아도 접수 명세가 다름)은 다른 키, 같은 명세 재시도는 같은 키', withEnv({}, () => {
  const base = { kind: 'change', eventDate: '2026-12-24', region: '강남구', items: [{ name: '츄러스', servings: 100 }], sessionId: 'aaaaaaaa-1111-2222' };
  const a = buildNotice({ ...base, eventKey: '바뀐 내용: 시작 시간 14시' });
  const b = buildNotice({ ...base, eventKey: '바뀐 내용: 주소 변경' });
  assert.equal(a.text, b.text, '문자 본문은 같음');
  assert.notEqual(a.eventKey, b.eventKey);
  assert.equal(buildNotice({ ...base, eventKey: '바뀐 내용: 시작 시간 14시' }).eventKey, a.eventKey);
  const long = 'a'.repeat(70);
  assert.notEqual(buildNotice({ ...base, sessionId: long + '1' }).eventKey, buildNotice({ ...base, sessionId: long + '2' }).eventKey, '64자 넘는 상담 id도 구분');
}));

test('#264 리뷰: 거절 기록 재선점을 확인 못 하면 보내지 않음(보내고도 failed로 남아 또 보내는 일 방지)', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    const n = buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' });
    const log = [];
    let claims = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/rpc/staff_notice_claim')) { claims++; if (claims === 1) return res(200, [{ notice_key: n.eventKey + ':1', claimed: false, accept_state: 'failed', message_id: null }]); throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }
      if (u.startsWith('https://api.solapi.com/')) { log.push(u); return res(200, { statusCode: '2000', messageId: 'M1' }); }
      throw new Error('unexpected URL: ' + u);
    };
    const r = await sendStaffNotice(n);
    assert.deepEqual([log.length, r.state, r.reason], [0, 'held', 'reclaim_unconfirmed']);
  } finally { global.fetch = real; }
}));

test('#264 재검수: 실패 기록 재선점이 claimed:true가 아니면(누락·문자열·빈 배열·다른 키) 보내지 않고 held', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    const n = buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' });
    for (const reRows of [[{ notice_key: n.eventKey + ':1' }], [{ notice_key: n.eventKey + ':1', claimed: 'true' }], [], [{ notice_key: 'other:1', claimed: true }], {}]) {
      const log = []; let claims = 0;
      global.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/rpc/staff_notice_claim')) { claims++; return claims === 1 ? res(200, [{ notice_key: n.eventKey + ':1', claimed: false, accept_state: 'failed', message_id: null }]) : res(200, reRows); }
        if (u.startsWith('https://api.solapi.com/')) { log.push(u); return res(200, { statusCode: '2000', messageId: 'M1' }); }
        throw new Error('unexpected URL: ' + u);
      };
      const r = await sendStaffNotice(n);
      assert.deepEqual([log.length, r.state, r.reason], [0, 'held', 'reclaim_unconfirmed'], JSON.stringify(reRows));
    }
  } finally { global.fetch = real; }
}));

test('#264 재검수: 결과 기록은 정확히 1행일 때만 성공(2행·"1"·소수는 logged:false)', withEnv(DB, async () => {
  const real = global.fetch;
  try {
    for (const [data, ok] of [[1, true], [2, false], ['1', false], [1.5, false], [null, false]]) {
      const db = fakeDb();
      global.fetch = async (url, opt = {}) => { const u = String(url); const body = opt.body ? JSON.parse(opt.body) : null;
        if (u.endsWith('/rpc/staff_notice_settle')) return res(200, data); if (u.startsWith('https://sb.test/')) return db.handle(u, body); return res(200, { statusCode: '2000', messageId: 'M1' }); };
      const r = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
      assert.equal(r.logged, ok ? undefined : false, JSON.stringify(data));
    }
  } finally { global.fetch = real; }
}));

test('#264 리뷰: SQL 함수 본문 구분자가 모두 $$ 짝', () => {
  const sql = require('fs').readFileSync(require('path').join(__dirname, '../docs/integrations/staff-notices.sql'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal((sql.match(/ as \$\$\n/g) || []).length, 4, '함수 4개 여는 $$');
  assert.equal((sql.match(/^end \$\$;/gm) || []).length, 4, '닫는 $$');
  assert.ok(!/ as \$\n/.test(sql), '$ 하나짜리 없음');
});

test('#274: SQL 파일이 운영 DB 표 권한과 같음 — anon·authenticated의 쓰기와 TRUNCATE·REFERENCES·TRIGGER 회수', () => {
  const sql = require('fs').readFileSync(require('path').join(__dirname, '../docs/integrations/staff-notices.sql'), 'utf8');
  assert.match(sql, /^revoke insert, update, delete on public\.staff_notices from anon, authenticated;$/m);
  assert.match(sql, /^revoke truncate, references, trigger on public\.staff_notices from anon, authenticated;$/m);
  assert.ok(!/^grant [^;]*on public\.staff_notices\b/m.test(sql), '표 권한을 다시 열지 않음');
});

test('12-10 문자 양식: 중복 방지 키는 예전 양식과 같음(eventKey 없는 호출도), 진행 요청 문구, 메뉴 많아도 LMS 2,000바이트 이하', withEnv({}, () => {
  const crypto = require('crypto');
  const { smsBytes } = require('../src/notification/staff-notice.js');
  const sid = 'aaaaaaaa-1111-2222-3333-444444444444';
  const n = buildNotice({ kind: 'new', eventDate: '2026-12-24', time: '11:00~14:00', region: '강남구', items: [{ name: '츄러스(30cm)', servings: 100, unit: '인분' }], sessionId: sid, source: 'quick' });
  // 8a2aced(예전 양식) 본문으로 만든 키와 같아야 함 — 이미 기록된 접수를 다시 보내지 않게
  const oldText = '[푸드트럭 간편 견적] 신규 상담\n12/24 11:00~14:00 강남\n츄러스(30cm) 100인분\nhttps://board.test/index.html?chat=' + sid;
  assert.equal(n.eventKey, crypto.createHash('sha256').update(['staff-notice', sid, 'new', oldText].join('|')).digest('hex').slice(0, 40));
  const keyed = buildNotice({ kind: 'new', sessionId: sid, eventKey: 'quick:abc' });
  assert.equal(keyed.eventKey, crypto.createHash('sha256').update(['staff-notice', sid, 'new', 'quick:abc'].join('|')).digest('hex').slice(0, 40));
  assert.equal(buildNotice({ kind: 'proceed', sessionId: sid }).text.split('\n')[2], '고객 진행 요청이 접수되었습니다.');
  const many = Array.from({ length: 12 }, (_, i) => ({ name: '아주긴메뉴이름'.repeat(8) + i, servings: 1000 + i }));
  const big = buildNotice({ kind: 'change', eventDate: '2026-12-24', time: '11:00~14:00', region: '강남구', items: many, menuCheck: true, sessionId: 'a'.repeat(64) });
  const menu = big.text.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(menu.length, 6, '메뉴 5줄 + 외 N건');
  assert.equal(menu[5], '- 외 7건(보드에서 확인)');
  assert.ok(menu.slice(0, 5).every((l) => /…: 10\d\d잔$|…: 10\d\d인분$/.test(l)), '긴 이름은 줄이고 메뉴마다 수량');
  assert.ok(smsBytes(big.text) <= 2000, String(smsBytes(big.text)));
}));
