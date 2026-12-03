// test/menu-flavors.test.js — 메뉴 맛·용량(12-03 실무자 확정): 붕어빵 팥, 호빵 팥·야채·피자, 닭강정 중간컵 520cc·큰컵 750cc
// 다른 맛·규격을 지어내지 않고, 맛 때문에 가격·견적 흐름이 바뀌지 않음
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { knowledgeText } = require('../src/knowledge/knowledge.js');

const k = knowledgeText({ menus: [], fees: {} });
const line = (key) => { const l = k.split('\n').find((x) => x.includes(key)); assert.ok(l, key); return l; };

test('맛: 붕어빵(미니·일반 모두)은 팥·슈크림(12-03 추가), 호빵은 팥·야채·피자만, 다른 맛은 만들지 않고 담당자 확인', () => {
  const l = line('★ 맛(12-03 실무자 확정)');
  assert.match(l, /붕어빵\(미니붕어빵·일반붕어빵 모두\)은 팥·슈크림 2가지/);
  assert.doesNotMatch(l, /미니붕어빵 슈크림은 없음|미니붕어빵은 팥 맛/);
  assert.doesNotMatch(l, /슈크림·초코/);   // 슈크림은 이제 '다른 맛' 예시가 아님
  assert.match(l, /호빵은 팥·야채·피자 3가지/);
  assert.match(l, /다른 맛이나 "맛을 바꿀 수 있다"는 말은 만들지 않습니다/);
  assert.match(l, /가능 여부는 담당자가 확인해 드려요/);
});

test('맛이 달라도 단가 그대로, 견적 전에 맛을 되묻지 않음, 호빵 맛별 수량은 담당자 확인', () => {
  const l = line('★ 맛(12-03 실무자 확정)');
  assert.match(l, /가격은 메뉴판 단가 그대로라 견적 전에 맛을 되묻지 않습니다/);
  assert.match(l, /호빵·붕어빵 맛별로 나눠 준비하는 수량은 정하지 말고 담당자 확인/);
  assert.match(l, /"맛별로 몇 개씩 나와요\?"[^\n]*"맛별 수량은 담당자가 확인해서 안내드려요"[^\n]*예시 수량이나 나누는 방법을 먼저 제안하지 않습니다/);
});

test('용량: 닭강정 중간컵 520cc·큰컵 750cc만, 다른 메뉴 용량은 만들지 않음', () => {
  assert.match(line('· 닭강정 → '), /컵 닭강정\(중간컵 520cc\) \/ 식사용 닭강정\(큰컵 750cc\)/);
  assert.match(line('★ 맛(12-03 실무자 확정)'), /다른 메뉴의 용량·개수·무게는 메뉴판 이름에 적힌 것 말고는 만들지 않습니다/);
});

test('정책표: 맛·용량은 확정, 다른 메뉴 맛은 자료 대기', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'docs', 'policies', 'status.md'), 'utf8');
  const [confirmed, rest] = s.split('## 확인 대기');
  assert.match(confirmed, /\| 메뉴 맛·용량 \| 붕어빵\(미니·일반\) 팥·슈크림\(12-03 추가\), 호빵 팥·야채·피자, 닭강정 중간컵 520cc/);
  assert.match(rest, /\| 붕어빵·호빵 외 메뉴의 맛 종류/);
});
