// test/popup-manager-no-retract.test.js — 기업 렌탈 지침: 담당 매니저 개인 연락처는 손님에게 알리지 않고(12-04 실무 피드백, #246),
// 서버가 붙인 소개서 링크는 다음 답에서 정정·사과하지 않음(12-03 테스터: 4회 중 1회 "앞서 드린 연락처는… 정정할게요")
const test = require('node:test');
const assert = require('node:assert/strict');
const { systemFor } = require('../src/inquiry/inquiry.js');

test('기업 렌탈 지침: 담당 매니저 이름·개인 번호는 알려 드리지 않고 정보 수집 → 연락처 접수, 전화·급건은 대표번호만', () => {
  const s = systemFor('rental_event');
  assert.match(s, /담당 매니저의 이름·개인 전화번호는 손님에게 알려 드리지 않습니다/);
  assert.match(s, /연락처를 남겨 주시면 담당 매니저가 상담 내용을 확인해 연락드린다고 안내합니다/);
  assert.match(s, /손님이 전화를 원하거나 급하다고 하면 대표번호만 안내합니다/);
  assert.match(s, /판매·홍보할 제품/);
  assert.doesNotMatch(s, /위에 안내드린 담당 매니저 연락처로 연락하시면 돼요/);
});

test('기업 렌탈 지침: 앞 답의 소개서 링크는 서버가 붙인 맞는 정보 — 뒤집거나 사과하지 않음', () => {
  const s = systemFor('rental_event');
  assert.match(s, /앞 답에 이미 붙어 있는 소개서 링크는 서버가 붙인 맞는 정보이니 뒤집거나 사과하지 않습니다/);
});
