// test/popup-manager-no-retract.test.js — 서버가 붙인 담당 매니저 연락처를 다음 답에서 봇이 정정·사과하지 않게(12-03 테스터: 4회 중 1회 "앞서 드린 연락처는… 정정할게요")
const test = require('node:test');
const assert = require('node:assert/strict');
const { systemFor } = require('../src/inquiry/inquiry.js');

test('기업 렌탈 지침: 앞 답의 담당 매니저 연락처·소개서 링크는 서버가 붙인 맞는 정보 — 뒤집거나 사과하지 않음', () => {
  const s = systemFor('rental_event');
  assert.match(s, /담당 매니저 이름·전화번호, 소개서 링크, "몇 분 안에 연락" 같은 연락 시간 약속은 직접 쓰지 않습니다/);
  assert.match(s, /앞 답에 이미 붙어 있는 "팝업 푸드트럭 담당 매니저" 연락처·소개서 링크는 서버가 붙인 맞는 정보입니다/);
  assert.match(s, /정정할게요"처럼 뒤집거나 사과하지 말고/);
  assert.match(s, /위에 안내드린 담당 매니저 연락처로 연락하시면 돼요/);
});
