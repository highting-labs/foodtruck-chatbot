// #263·#264 직원 알림톡(짧은 알림) — 검증된 값만·바로가기·발송 결과 구분(접수/불명/실패)·대체발송·간편 견적 경로
const test = require('node:test');
const assert = require('node:assert/strict');
const ENV = { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901', KAKAO_PFID: 'pf', STAFF_TPL_NEW: 'tn', STAFF_TPL_CHANGE: 'tc', STAFF_TPL_PROCEED: 'tp', BOARD_URL: 'https://board.test' };
const { buildNotice, sendStaffNotice, boardLink, safeArea } = require('../src/notification/staff-notice.js');
const { classify, lookupStatus } = require('../src/notification/solapi.js');

function withEnv(extra, fn) {
  return async () => {
    const keep = { ...process.env };
    Object.assign(process.env, ENV, extra);
    try { await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  };
}
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const fakeFetch = (reply, log) => async (url, opt = {}) => { log.push({ url: String(url), body: opt.body ? JSON.parse(opt.body) : null }); return typeof reply === 'function' ? reply() : reply; };

test('#264 알림 내용: 검증된 값만(날짜 형식·지역 목록 지명·서버 계산 메뉴), 손님 글은 넣지 않음', withEnv({}, () => {
  const n = buildNotice({ kind: 'change', eventDate: '2026-12-24', region: '서울 강남구 테헤란로 123 5층', items: [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 100, unit: '인분' }],
    subtotal: 1090000, needsCheck: true, sessionId: 'aaaaaaaa-1111-2222-3333-444444444444', now: new Date('2026-12-08T07:05:00Z') });
  assert.deepEqual(n.vars, { '#{접수시각}': '12/8 16:05', '#{행사일}': '2026-12-24', '#{지역}': '서울', '#{메뉴}': '간편세트(커피음료 4종) 300잔 외 1건', '#{금액}': '1,090,000원(부가세 별도)', '#{확인}': '필요' });
  assert.equal(n.link, 'https://board.test/index.html?chat=aaaaaaaa-1111-2222-3333-444444444444');
  // 이름·전화·상세 위치·자유 글: 지역 목록 지명이 없으면 확인 필요, 날짜 형식이 아니면 확인 필요, 계산 없는 메뉴는 확인 필요
  const leak = buildNotice({ kind: 'new', region: '홍길동 010-5555-0199 우리집 앞', eventDate: '홍길동 생일 다음날', items: [], subtotal: null, sessionId: 'x' });
  const all = JSON.stringify(leak);
  for (const pii of ['홍길동', '5555', '우리집', '생일']) assert.ok(!all.includes(pii), pii);
  assert.equal(leak.vars['#{지역}'], '확인 필요'); assert.equal(leak.vars['#{행사일}'], '확인 필요'); assert.equal(leak.vars['#{메뉴}'], '확인 필요'); assert.equal(leak.vars['#{금액}'], '확인 필요');
  assert.equal(safeArea('경기 수원시 영통구 광교로 1'), '수원');
  assert.equal(safeArea('김부산 님 댁'), '부산', '지명 단어만 남김(다른 글자는 버림)');
}));

test('#264 바로가기: https 보드 주소 + 상담 id, id가 없거나 이상하면 목록(all), 보드 주소가 이상하면 링크 없음', withEnv({}, () => {
  assert.equal(boardLink('aaaaaaaa-1111'), 'https://board.test/index.html?chat=aaaaaaaa-1111');
  assert.equal(boardLink('../../x'), 'https://board.test/index.html?chat=all');
  assert.equal(boardLink(''), 'https://board.test/index.html?chat=all');
  process.env.BOARD_URL = 'http://board.test';
  assert.equal(boardLink('aaaaaaaa-1111'), '', 'http 주소는 쓰지 않음');
  process.env.BOARD_URL = 'https://board.test/path?x=1';
  assert.equal(boardLink('aaaaaaaa-1111'), '', '경로·쿼리가 붙은 주소는 쓰지 않음');
}));

test('#264 솔라피 결과 구분: 2000·3000·4000+메시지 id만 접수, 잔액 부족·다른 2xxx는 실패, 빈 응답·5xx·네트워크는 불명', () => {
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2000', messageId: 'M1' } }).state, 'accepted');
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2000' } }).state, 'failed', '메시지 id 없으면 접수로 보지 않음');
  assert.deepEqual(classify({ httpOk: true, status: 200, result: { statusCode: '2230', statusMessage: '잔액 부족', messageId: 'M2' } }), { state: 'failed', code: '2230', reason: 'balance_low' });
  assert.equal(classify({ httpOk: false, status: 400, result: { errorCode: 'NotEnoughBalance', errorMessage: '잔액이 부족합니다' } }).reason, 'balance_low');
  assert.equal(classify({ httpOk: true, status: 200, result: { statusCode: '2062', statusMessage: '발신번호 미등록', messageId: 'M3' } }).state, 'failed');
  assert.equal(classify({ httpOk: true, status: 200, result: null }).state, 'unknown', '빈 응답');
  assert.equal(classify({ httpOk: false, status: 503, result: {} }).state, 'unknown', '서버 오류');
});

test('#264 최종 결과 조회: 4000 수신 완료 / 2000·3000 대기 / 그 밖 실패, 조회 실패면 빈 결과', withEnv({}, async () => {
  const real = global.fetch, log = [];
  try {
    global.fetch = fakeFetch(res(200, { messageList: { A: { statusCode: '4000' }, B: { statusCode: '3000' }, C: { statusCode: '3104' } } }), log);
    { const st = await lookupStatus(['A', 'B', 'C']); assert.deepEqual([st.A.state, st.B.state, st.C.state], ['delivered', 'pending', 'failed']); }
    assert.match(log[0].url, /^https:\/\/api\.solapi\.com\/messages\/v4\/list\?messageIds=/);
    global.fetch = async () => { throw new Error('down'); };
    assert.deepEqual(await lookupStatus(['A']), {});
  } finally { global.fetch = real; }
}));

test('#264 발송: 꺼짐이면 0건, 알림톡은 종류별 템플릿·제공자 문자 대체(앱 재발송 없음), 같은 번호 1번만, 임시 문자 모드', withEnv({}, async () => {
  const real = global.fetch;
  try {
    delete process.env.STAFF_NOTIFY;
    const log = []; global.fetch = fakeFetch(() => res(200, { statusCode: '2000', messageId: 'M' + log.length }), log);
    const n = buildNotice({ kind: 'proceed', region: '강남구', items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], subtotal: 800000, sessionId: 'aaaaaaaa-1111-2222' });
    assert.equal((await sendStaffNotice(n)).state, 'off'); assert.equal(log.length, 0);
    process.env.STAFF_NOTIFY = 'alimtalk'; process.env.STAFF_ALERT_TO = '010-0000-0901, 01000000901';
    const r = await sendStaffNotice(n);
    assert.equal(r.ok, true); assert.equal(r.state, 'accepted'); assert.equal(log.length, 1, '같은 번호는 한 번만'); assert.deepEqual(r.messageIds, ['M1']);
    const k = log[0].body.message.kakaoOptions;
    assert.equal(k.templateId, 'tp'); assert.equal(k.disableSms, false, '알림톡 최종 실패 시 솔라피가 문자로 대체'); assert.equal(k.variables['#{상담}'], 'aaaaaaaa-1111-2222');
    // 보드 주소가 없으면 승인 템플릿 버튼을 채울 수 없어 보내지 않음
    delete process.env.BOARD_URL; log.length = 0;
    assert.equal((await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }))).reason, 'board_link_missing'); assert.equal(log.length, 0);
    // 임시 짧은 문자
    process.env.BOARD_URL = 'https://board.test'; process.env.STAFF_NOTIFY = 'lms'; log.length = 0;
    const s = await sendStaffNotice(n);
    assert.equal(s.state, 'accepted'); assert.equal(s.channel, 'lms'); assert.equal(log[0].body.message.type, 'LMS'); assert.equal(log[0].body.message.kakaoOptions, undefined);
    assert.equal(log[0].body.message.text, '[푸드트럭] 고객 진행 요청\n날짜 확인 강남\n베이직세트(커피음료 7종) 200잔\nhttps://board.test/index.html?chat=aaaaaaaa-1111-2222');
  } finally { global.fetch = real; }
}));

test('#264 문자 바이트: 바로가기가 있으면 90바이트 초과 → LMS, 링크 없으면 SMS 가능(EUC-KR 기준 한글 2·영문 1)', withEnv({ BOARD_URL: 'https://foodtruck-board.vercel.app' }, () => {
  const { smsBytes, textType } = require('../src/notification/staff-notice.js');
  const n = buildNotice({ kind: 'new', eventDate: '2026-12-24', region: '강남구', items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], sessionId: 'aaaaaaaa-1111-2222-3333-444444444444' });
  assert.equal(n.text, '[푸드트럭] 신규 상담\n12/24 강남\n베이직세트(커피음료 7종) 200잔\nhttps://foodtruck-board.vercel.app/index.html?chat=aaaaaaaa-1111-2222-3333-444444444444');
  assert.equal(smsBytes(n.text), 150); assert.equal(textType(n.text), 'LMS');
  const noLink = n.text.split('\n').slice(0, 3).join('\n');
  assert.equal(smsBytes(noLink), 62); assert.equal(textType(noLink), 'SMS');
}));

test('#264 여러 수신자: 같은 번호 1번, 일부 성공이면 접수(재발송 안 함)·실패 수 기록, 잘못된 번호는 제외', withEnv({ STAFF_NOTIFY: 'lms', STAFF_ALERT_TO: '010-0000-0901,010-0000-0902,01000000901,12345' }, async () => {
  const real = global.fetch;
  try {
    const log = [];
    global.fetch = fakeFetch(() => (log.length === 1 ? res(200, { statusCode: '2000', messageId: 'M1' }) : res(200, { statusCode: '3104', statusMessage: '카카오톡 미사용자', messageId: 'M2' })), log);
    const r = await sendStaffNotice(buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' }));
    assert.equal(log.length, 2, '중복 번호·잘못된 번호 제외');
    assert.deepEqual([r.state, r.accepted, r.failed, r.ok], ['accepted', 1, 1, true]);
  } finally { global.fetch = real; }
}));

test('#264 발송 실패·불명: 잔액 부족은 failed(balance_low), 시간 초과는 unknown, 환경변수 없으면 env_missing', withEnv({ STAFF_NOTIFY: 'alimtalk' }, async () => {
  const real = global.fetch;
  try {
    const n = buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' });
    global.fetch = fakeFetch(res(400, { errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' }), []);
    assert.deepEqual([(await sendStaffNotice(n)).state, (await sendStaffNotice(n)).reason], ['failed', 'balance_low']);
    global.fetch = async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); };
    const u = await sendStaffNotice(n);
    assert.equal(u.ok, false); assert.equal(u.state, 'unknown');
    delete process.env.STAFF_TPL_NEW;
    assert.equal((await sendStaffNotice(n)).reason, 'env_missing');
  } finally { global.fetch = real; }
}));

test('#264 간편 견적: 알림 접수면 200, 실패여도 보드 저장됐으면 손님은 접수됨(200·notice failed), 불명은 다시 보내지 않음, 예전 문자 경로 없음', withEnv({ STAFF_NOTIFY: 'alimtalk', RL_OFF: '1', SHEET_WEBHOOK_URL: 'https://sheet.test/hook', LEAD_SMS_ENABLED: 'true', ALERT_TO: '010-0000-0999', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key' }, async () => {
  delete process.env.SLACK_WEBHOOK_LEAD;
  const handler = require('../api/notify.js');
  const real = global.fetch;
  try {
    for (const mode of ['ok', 'fail', 'timeout']) {
      const calls = [];
      global.fetch = async (url, opt = {}) => {
        const u = String(url); calls.push({ url: u, body: opt.body });
        if (u.startsWith('https://api.solapi.com/')) {
          if (mode === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
          return mode === 'ok' ? res(200, { statusCode: '2000', messageId: 'M1' }) : res(400, { errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' });
        }
        if (u === 'https://sheet.test/hook' || u.includes('chat_log_add')) return res(200, {});
        throw new Error('unexpected URL: ' + u);
      };
      const out = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
      await handler({ method: 'POST', headers: {}, body: { message: '테스트 견적 800,000원 / 연락처 010-5555-0199', vars: { 연락처: '010-5555-0199', 담당자: '홍길동', 지역: '강남구' }, board: { sid: 'quick-test-' + mode + '-0001' } } }, out);
      const sol = calls.filter((c) => c.url.startsWith('https://api.solapi.com/'));
      assert.equal(sol.length, 1, mode + ': 직원 알림 1건만(예전 문자 경로·앱 재발송 없음)');
      assert.ok(!sol[0].body.includes('5555') && !sol[0].body.includes('홍길동'), '알림에 개인정보 없음');
      assert.equal(JSON.parse(sol[0].body).message.to, '01000000901', '직원 번호로만(예전 ALERT_TO 아님)');
      assert.equal(out.code, 200, mode + ' ' + JSON.stringify(out.body));
      assert.equal(out.body.notice, mode === 'ok' ? 'accepted' : mode === 'fail' ? 'failed' : 'unknown');
      if (mode === 'fail') { assert.equal(out.body.complete, false); assert.equal(out.body.channels.slack, 'fail'); }
      else assert.equal(out.body.channels.slack, 'ok', mode + ': 다시 보내지 않도록 성공 칸');
    }
  } finally { global.fetch = real; }
}));
