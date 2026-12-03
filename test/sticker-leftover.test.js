// test/sticker-leftover.test.js — 스티커 잔여분 안내(12-03 실무자 의견: "스티커 잔여분은 요청주시면 드릴 수 있다고 멘트")
// 기존 정책(1,000장 단위·제작 약 1주일)은 그대로, 남은 스티커에 비용·조건을 만들지 않음
const test = require('node:test');
const assert = require('node:assert/strict');
const { knowledgeText } = require('../src/knowledge/knowledge.js');
const { dropRelayPromise } = require('../src/chat/lead-marks.js');

const SAY = '행사 후 남은 스티커는 요청하시면 전달해 드릴 수 있어요.';
const k = knowledgeText({ menus: [], fees: {} });

test('지식: 스티커 기존 정책(1,000장 단위·제작기간 1주일) 유지 + 잔여분 안내 문장', () => {
  const line = k.split('\n').find((l) => l.includes('컵홀더 로고 스티커는 1,000장'));
  assert.ok(line, '스티커 규칙 줄');
  assert.match(line, /1,000장 단위/);
  assert.match(line, /제작기간 1주일/);
  assert.ok(line.includes(SAY));
  assert.match(line, /추가 비용·배송 방법·보관 기간 같은 조건은 만들지 않습니다/);   // 조건을 지어내지 않음
});

test('잔여분 안내 문장은 접수 없는 대화의 "전달 약속" 제거에 걸리지 않음(#191 장치와 충돌 없음)', () => {
  assert.equal(dropRelayPromise(SAY), SAY);
});
