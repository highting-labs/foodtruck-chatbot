// 새 상담(case) 문자 링크 → 홈페이지 매니저 화면(v2, STAFF_LINK_URL). 예전 경로 문자는 보드 링크 그대로
const test = require('node:test');
const assert = require('node:assert/strict');
const staff = require('../src/notification/staff-notice.js');

const V2 = 'https://example.com/index.php?mid=inquiry_board&act=dispFthcmsChatCases';
const CASE = '0b6f3c2e-1111-4222-8333-444455556666';
function withEnv(env, fn) {
  const keep = { STAFF_LINK_URL: process.env.STAFF_LINK_URL, BOARD_URL: process.env.BOARD_URL };
  Object.assign(process.env, env);
  for (const k of Object.keys(env)) if (env[k] === undefined) delete process.env[k];
  try { return fn(); } finally { for (const k of Object.keys(keep)) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
}

test('새 상담 문자: STAFF_LINK_URL이 있으면 매니저 화면 주소에 chat=상담 id', () => withEnv({ STAFF_LINK_URL: V2, BOARD_URL: 'https://board.example' }, () => {
  const n = staff.buildNotice({ kind: 'new', source: 'quick', sessionId: CASE, caseLink: true, eventKey: 'k1' });
  const u = new URL(n.link);
  assert.equal(u.origin + u.pathname, 'https://example.com/index.php');
  assert.equal(u.searchParams.get('act'), 'dispFthcmsChatCases');
  assert.equal(u.searchParams.get('chat'), CASE);
  assert.ok(n.text.includes(n.link));
}));

test('예전 경로 문자(caseLink 없음)는 STAFF_LINK_URL이 있어도 보드 링크', () => withEnv({ STAFF_LINK_URL: V2, BOARD_URL: 'https://board.example' }, () => {
  const n = staff.buildNotice({ kind: 'new', source: 'chat', sessionId: CASE, eventKey: 'k2' });
  assert.equal(n.link, 'https://board.example/index.html?chat=' + CASE);
}));

test('STAFF_LINK_URL이 없거나 https가 아니면 새 상담 문자도 보드 링크(되돌리기)', () => {
  for (const bad of [undefined, 'http://example.com/x', 'not a url', 'https://u:p@example.com/x']) withEnv({ STAFF_LINK_URL: bad, BOARD_URL: 'https://board.example' }, () => {
    const n = staff.buildNotice({ kind: 'new', source: 'quick', sessionId: CASE, caseLink: true, eventKey: 'k3' });
    assert.equal(n.link, 'https://board.example/index.html?chat=' + CASE, String(bad));
  });
});

test('상담 id 모양이 이상하면 chat=all', () => withEnv({ STAFF_LINK_URL: V2 }, () => {
  assert.equal(new URL(staff.staffLink('a b')).searchParams.get('chat'), 'all');
}));
