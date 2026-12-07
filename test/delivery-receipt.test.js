// test/delivery-receipt.test.js — 서버 서명 전달 영수증(#235 후속·#252 공통)
const test = require('node:test');
const assert = require('node:assert/strict');
const { issueReceipt, verifyReceipt } = require('../src/notification/delivery-receipt.js');
const HOUR = 60 * 60 * 1000;

function withSecret(fn) {
  const keep = { R: process.env.RECEIPT_SECRET, A: process.env.ANTHROPIC_API_KEY, C: process.env.CHAT_LOG_KEY };
  process.env.RECEIPT_SECRET = 'test-secret';
  try { return fn(); } finally {
    for (const [k, n] of [['R', 'RECEIPT_SECRET'], ['A', 'ANTHROPIC_API_KEY'], ['C', 'CHAT_LOG_KEY']]) { if (keep[k] === undefined) delete process.env[n]; else process.env[n] = keep[k]; }
  }
}

test('영수증: 실제 성공 채널만 담고, 같은 범위·묶음·기간에서만 통과', () => withSecret(() => {
  const r = issueReceipt('chat', 'session-a|key1', { alert: 'ok', sheet: 'skip', board: 'fail' });
  assert.deepEqual(r.ch, { alert: 'ok' });
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', r, HOUR), { alert: 'ok' });
  assert.deepEqual(verifyReceipt('chat', 'session-b|key1', r, HOUR), {}, '다른 세션');
  assert.deepEqual(verifyReceipt('quick', 'session-a|key1', r, HOUR), {}, '다른 범위');
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', { ...r, ch: { alert: 'ok', board: 'ok' } }, HOUR), {}, '채널 늘림');
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', { ...r, ch: { alert: 'ok', board: 'yes' } }, HOUR), {}, '이상한 값');
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', r, HOUR, Date.now() + 2 * HOUR), {}, '만료');
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', { ...r, at: r.at + 3600 }, HOUR), {}, '미래 시각');
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', { ...r, sig: 'x' }, HOUR), {});
  assert.deepEqual(verifyReceipt('chat', 'session-a|key1', null, HOUR), {});
  assert.equal(issueReceipt('chat', 'session-a|key1', { alert: 'fail' }), null, '성공 채널 없으면 발급 안 함');
}));

test('영수증: 서명 열쇠가 없으면 발급도 인정도 안 함(전부 다시 보냄)', () => {
  const keep = { R: process.env.RECEIPT_SECRET, A: process.env.ANTHROPIC_API_KEY, C: process.env.CHAT_LOG_KEY };
  delete process.env.RECEIPT_SECRET; delete process.env.ANTHROPIC_API_KEY; delete process.env.CHAT_LOG_KEY;
  try {
    assert.equal(issueReceipt('chat', 's|k', { alert: 'ok' }), null);
    assert.deepEqual(verifyReceipt('chat', 's|k', { v: 1, at: Math.floor(Date.now() / 1000), ch: { alert: 'ok' }, sig: 'a'.repeat(64) }, HOUR), {});
  } finally {
    for (const [k, n] of [['R', 'RECEIPT_SECRET'], ['A', 'ANTHROPIC_API_KEY'], ['C', 'CHAT_LOG_KEY']]) if (keep[k] !== undefined) process.env[n] = keep[k];
  }
});
