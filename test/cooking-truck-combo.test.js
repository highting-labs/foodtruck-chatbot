// test/cooking-truck-combo.test.js — 조리 방식·한 트럭 메뉴 구성 안내(12-03 실무자: 챗봇 관련 J60~63·L142, 챗봇 관련 I56~59, 챗대화 수정 J90~92)
// 실무자가 준 사실만 넣고, 그 밖의 조리 방식·최대 인분·증차 기준·가스 사용 여부는 만들지 않음
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { knowledgeText } = require('../src/knowledge/knowledge.js');

const k = knowledgeText({ menus: [], fees: {} });
const line = (key) => { const l = k.split('\n').find((x) => x.includes(key)); assert.ok(l, key); return l; };

test('조리 방식: 붕어빵·치킨 종류는 기름에 튀김, 나머지는 담당자 확인, 가스 사용 여부는 붙이지 않음', () => {
  const l = line('★ 조리 방식(12-03');
  assert.match(l, /붕어빵\(미니·일반\)과 치킨 종류\(닭강정처럼 튀긴 치킨 메뉴\)는 기름에 튀겨서/);
  assert.match(l, /그 밖의 메뉴 조리 방식은 정리된 자료가 없으니 지어내지 말고/);
  assert.match(l, /열원·가스 사용 여부를 붙여 말하지 않습니다/);
});

test('한 트럭 구성: 1대 기준 유지, 실무자 사례 2가지만, 최대 인분·증차·여러 대 비용은 운영 매니저 확인, 메뉴판 외 음식은 담당자 확인', () => {
  const l = line('★ 한 트럭 메뉴 구성(12-03');
  assert.match(l, /일반 견적은 메뉴가 여러 가지여도 차량 1대 기준/);
  assert.match(l, /커피·음료에 간식·분식 2가지 정도를 함께 한 대에서 운영한 사례/);
  assert.match(l, /분식·식사류에 음료나 간식 1~2가지를 더해 한 대로/);
  assert.match(l, /"분식에 음료도 같이 돼요\?"[^\n]*"함께 주문하실 수 있어요"로 끝내지 말고 위 사례 문장/);   // 같이 되냐는 질문엔 사례 문장까지
  assert.match(l, /"반드시 된다"고 장담하지 않고/);
  assert.match(l, /첫 문장도 "네, 한 트럭에서 운영할 수 있어요"[^\n]*단정하지 말고 "~한 사례가 있어요"로 시작/);
  assert.match(l, /최대 인분·차량을 늘리는 기준·여러 대 비용은 숫자나 기준을 만들지 말고 "운영 매니저가 확인해서 안내드려요"/);
  assert.match(l, /메뉴판에 없는 음식이 섞이면 진행 가능 여부와 필요한 장비는 담당자가 확인/);
});

test('정책 상태표: 사례·조리 방식은 확정, 최대 인분·증차 기준은 확인 대기로 남음', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'docs', 'policies', 'status.md'), 'utf8');
  const [confirmed, rest] = s.split('## 확인 대기');
  assert.match(confirmed, /\| 한 트럭 메뉴 구성 사례 \|/);
  assert.match(confirmed, /\| 조리 방식 \|/);
  assert.match(rest, /\| 차량 1대 최대 인분·증차 기준 \|/);
});
