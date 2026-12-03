// test/dakgangjeong-cup.test.js — 닭강정 용기 용량(이슈 #185): 중간컵 520cc = 컵 닭강정, 큰컵 750cc = 식사용 닭강정.
// 용량만 안내하고 가격·메뉴명·수량은 메뉴판(사본) 그대로인지 본다.
const test = require('node:test');
const assert = require('node:assert/strict');
const snapshot = require('../src/menu/menu-snapshot.json');
const { findMenu } = require('../src/menu/menu-source.js');
const { knowledgeText } = require('../src/knowledge/knowledge.js');

const rows = snapshot.rows.filter((r) => r && r.type === 'menu');
const data = { menus: rows.map((r) => ({ name: r.name, price: r.unit_price, cat: r.category })) };

test('#185 중간컵·큰컵 이름은 각각 컵 닭강정·식사용 닭강정으로 찾음(가격은 메뉴판 그대로)', () => {
  const mid = findMenu(data, '닭강정(중간컵)'), big = findMenu(data, '닭강정(큰컵)');
  assert.equal(mid.name, '컵 닭강정');
  assert.equal(big.name, '닭강정');
  assert.equal(findMenu(data, '중간컵 닭강정').name, '컵 닭강정');
  assert.equal(findMenu(data, '큰컵 닭강정').name, '닭강정');
  const src = (n) => rows.find((r) => r.name === n);
  assert.equal(mid.price, src('컵 닭강정').unit_price);
  assert.equal(big.price, src('닭강정').unit_price);
});

test('#185 지식: 두 용량을 각 메뉴에 붙여 안내(비교 질문용), 양은 만들지 않음', async () => {
  const k = String(await knowledgeText());
  assert.match(k, /간식용 컵 닭강정\(중간컵 520cc\) \/ 식사용 닭강정\(큰컵 750cc\)/);
  assert.match(k, /한 컵에 든 양\(개수·g\)은 만들지 않습니다/);
  assert.deepEqual([...new Set(k.match(/\d{3}\s?cc/gi) || [])], ['520cc', '750cc']);   // 다른 용량을 지어 넣지 않음
});
