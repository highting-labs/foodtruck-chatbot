// #263 직원 알림톡(짧은 알림) — 내용(개인정보 제외)·바로가기·발송 모드·실패 사유, 간편 견적 경로
const test = require('node:test');
const assert = require('node:assert/strict');
const ENV = { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0200000000', STAFF_ALERT_TO: '010-0000-0901,010-0000-0902', KAKAO_PFID: 'pf', STAFF_TPL_NEW: 'tn', STAFF_TPL_CHANGE: 'tc', STAFF_TPL_PROCEED: 'tp', BOARD_URL: 'https://board.test' };
const { buildNotice, sendStaffNotice, boardLink, areaOnly } = require('../src/notification/staff-notice.js');

function withEnv(extra, fn) {
  return async () => {
    const keep = { ...process.env };
    Object.assign(process.env, ENV, extra);
    try { await fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  };
}
const fakeFetch = (status, body, log) => async (url, opt) => { log.push({ url: String(url), body: JSON.parse(opt.body) }); return { ok: status === 200, status, json: async () => body }; };

test('#263 알림 내용: 지역은 시·구까지, 메뉴 첫 항목+외 N건, 금액·확인 표시, 개인정보 제거', withEnv({}, () => {
  const n = buildNotice({ kind: 'change', eventDate: '2026-12-24', region: '서울 강남구 테헤란로 123 5층', items: [{ name: '간편세트(커피음료 4종)', servings: 300 }, { name: '츄러스(30cm)', servings: 100, unit: '인분' }],
    subtotal: 1090000, needsCheck: true, sessionId: 'aaaaaaaa-1111-2222-3333-444444444444', now: new Date('2026-12-08T07:05:00Z') });
  assert.equal(n.vars['#{접수시각}'], '12/8 16:05');
  assert.equal(n.vars['#{지역}'], '서울 강남구');
  assert.equal(n.vars['#{메뉴}'], '간편세트(커피음료 4종) 300잔 외 1건');
  assert.equal(n.vars['#{금액}'], '1,090,000원(부가세 별도)');
  assert.equal(n.vars['#{확인}'], '필요');
  assert.equal(n.link, 'https://board.test/index.html?chat=aaaaaaaa-1111-2222-3333-444444444444');
  const leak = buildNotice({ kind: 'new', region: '010-5555-0199 a@b.co', menu: '연락 010-5555-0199 베이직 200잔 a@b.co', sessionId: 'x' });
  assert.ok(!JSON.stringify(leak).includes('5555') && !JSON.stringify(leak).includes('a@b.co'));
  assert.equal(leak.vars['#{금액}'], '담당자 확인 필요');
  assert.equal(areaOnly('경기 수원시 영통구 광교로 1'), '경기 수원시');
}));

test('#263 바로가기: https 보드 주소 + 상담 id만, id가 없거나 이상하면 목록(all), 보드 주소가 이상하면 링크 없음', withEnv({}, () => {
  assert.equal(boardLink('aaaaaaaa-1111'), 'https://board.test/index.html?chat=aaaaaaaa-1111');
  assert.equal(boardLink('../../x'), 'https://board.test/index.html?chat=all');
  assert.equal(boardLink(''), 'https://board.test/index.html?chat=all');
  process.env.BOARD_URL = 'http://board.test';
  assert.equal(boardLink('aaaaaaaa-1111'), '', 'http 주소는 쓰지 않음');
  process.env.BOARD_URL = 'https://board.test/path?x=1';
  assert.equal(boardLink('aaaaaaaa-1111'), '', '경로·쿼리가 붙은 주소는 쓰지 않음');
}));

test('#263 발송: 꺼져 있으면 보내지 않음, 알림톡은 종류별 템플릿·문자 대체 없음, 수신자마다 1건', withEnv({}, async () => {
  const realFetch = global.fetch;
  try {
    delete process.env.STAFF_NOTIFY;
    const log = []; global.fetch = fakeFetch(200, { statusCode: '2000' }, log);
    const n = buildNotice({ kind: 'proceed', region: '강남구', items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], subtotal: 800000, sessionId: 'aaaaaaaa-1111-2222' });
    assert.deepEqual(await sendStaffNotice(n), { ok: false, reason: 'staff_notify_off' });
    assert.equal(log.length, 0);
    process.env.STAFF_NOTIFY = 'alimtalk';
    const r = await sendStaffNotice(n);
    assert.equal(r.ok, true); assert.equal(r.sent, 2); assert.equal(log.length, 2);
    assert.equal(log[0].body.message.kakaoOptions.templateId, 'tp');
    assert.equal(log[0].body.message.kakaoOptions.disableSms, true);
    assert.equal(log[0].body.message.kakaoOptions.variables['#{상담}'], 'aaaaaaaa-1111-2222');
    // 바로가기를 못 만들면(보드 주소 없음) 승인 템플릿과 다르므로 보내지 않음
    delete process.env.BOARD_URL; log.length = 0;
    const noLink = buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' });
    assert.equal((await sendStaffNotice(noLink)).reason, 'board_link_missing'); assert.equal(log.length, 0);
    // 임시 짧은 문자: 같은 짧은 내용, 개인정보 없음
    process.env.STAFF_NOTIFY = 'lms'; log.length = 0;
    const s = await sendStaffNotice(n);
    assert.equal(s.ok, true); assert.equal(log[0].body.message.type, 'LMS'); assert.match(log[0].body.message.text, /고객 진행 요청/);
  } finally { global.fetch = realFetch; }
}));

test('#263 발송 실패: 잔액 부족은 balance_low로 구분, 환경변수 없으면 env_missing', withEnv({ STAFF_NOTIFY: 'alimtalk' }, async () => {
  const realFetch = global.fetch;
  try {
    const log = []; global.fetch = fakeFetch(400, { errorMessage: '보유 잔액이 부족합니다.' }, log);
    const n = buildNotice({ kind: 'new', sessionId: 'aaaaaaaa-1111-2222' });
    const r = await sendStaffNotice(n);
    assert.equal(r.ok, false); assert.equal(r.reason, 'balance_low');
    delete process.env.STAFF_TPL_NEW;
    assert.equal((await sendStaffNotice(n)).reason, 'env_missing');
  } finally { global.fetch = realFetch; }
}));

test('#263 간편 견적: 알림톡 켜짐이면 Slack 없이 알림톡 성공 = 접수 성공, 실패면 502·보드 기록은 남김', withEnv({ STAFF_NOTIFY: 'alimtalk', RL_OFF: '1', SHEET_WEBHOOK_URL: 'https://sheet.test/hook' }, async () => {
  delete process.env.SLACK_WEBHOOK_LEAD; delete process.env.LEAD_SMS_ENABLED;
  const handler = require('../api/notify.js');
  const realFetch = global.fetch;
  try {
    for (const mode of ['ok', 'fail']) {
      const calls = [];
      global.fetch = async (url, opt = {}) => {
        const u = String(url); calls.push({ url: u, body: opt.body });
        if (u.startsWith('https://api.solapi.com/')) return { ok: mode === 'ok', status: mode === 'ok' ? 200 : 400, json: async () => (mode === 'ok' ? { statusCode: '2000' } : { errorMessage: 'NotEnoughBalance' }) };
        if (u === 'https://sheet.test/hook' || u.includes('chat_log_add')) return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
        throw new Error('unexpected URL: ' + u);
      };
      const res = { status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; } };
      await handler({ method: 'POST', headers: {}, body: { message: '테스트 견적 800,000원 / 연락처 010-5555-0199', vars: { 연락처: '010-5555-0199', 담당자: '홍길동', 지역: '강남구' } } }, res);
      const sol = calls.filter((c) => c.url.startsWith('https://api.solapi.com/'));
      assert.equal(sol.length, 2, '수신자 2명에게 1건씩');
      assert.ok(!sol[0].body.includes('5555') && !sol[0].body.includes('홍길동'), '알림에 개인정보 없음');
      if (mode === 'ok') assert.equal(res.code, 200);
      else { assert.equal(res.code, 502); assert.equal(res.body.reason, 'staff_notice_failed'); }
    }
  } finally { global.fetch = realFetch; }
}));
