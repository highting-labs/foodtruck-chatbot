// test/contact-when.test.js — 접수 뒤 연락 시간 안내(12-14 확정): 모든 문의 영업시간 기준 접수 후 15분 이내
const test = require('node:test');
const assert = require('node:assert/strict');
const { contactWhen, popupContactWhen } = require('../src/knowledge/runtime-notes.js');

function at(iso, fn) {
  const real = Date.now;
  Date.now = () => new Date(iso).getTime();
  try { return fn(); } finally { Date.now = real; }
}

test('contactWhen: 영업시간(평일 09~18시)은 15분 이내, 20분·몇 분 안 같은 다른 약속 없음', () => {
  const s = at('2026-12-16T12:00:00+09:00', contactWhen);   // 수요일 낮
  assert.equal(s, '영업시간 기준 접수 후 15분 이내에 담당자가 연락드려요.');
  assert.doesNotMatch(s, /20분|몇 분/);
  assert.match(popupContactWhen(new Date('2026-12-16T12:00:00+09:00').getTime()), /15분 이내/);   // 팝업·렌탈과 같은 약속
});

test('contactWhen: 영업시간 밖 문구는 그대로(오전 이른 시간·저녁·주말)', () => {
  assert.match(at('2026-12-16T07:00:00+09:00', contactWhen), /오전 9시 영업 시작 후/);
  assert.match(at('2026-12-16T20:00:00+09:00', contactWhen), /내일 오전/);
  assert.match(at('2026-12-19T12:00:00+09:00', contactWhen), /월요일 오전/);
});
