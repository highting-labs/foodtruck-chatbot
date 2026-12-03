// test/winter-menu.test.js — 겨울간식 메뉴판 연동(12-03 실무자: "겨울간식 메뉴판도 들어가면 좋겠다")
// 사진은 최신 시즌메뉴 메뉴판(사용자 확정 기준)에서 겨울간식 부분만 자른 것. 가격은 보드와 같음(견적은 항상 계산 도구 기준)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { knowledgeText } = require('../src/knowledge/knowledge.js');

const root = path.join(__dirname, '..');
const k = knowledgeText({ menus: [], fees: {} });

test('지식: 겨울간식 메뉴판 사진이 있고, 겨울간식을 물을 때만 붙이며 전체 메뉴 4장에는 넣지 않음', () => {
  assert.ok(k.includes('![겨울간식 메뉴판](/images/menus/menu-winter-chat.jpg)'));
  assert.match(k, /겨울간식 사진은 겨울간식을 묻거나 고를 때만 붙이고, 전체 메뉴 4장에 끼워 넣지 않습니다/);
  assert.doesNotMatch(k, /계절 메뉴판은 새로 만드는 중이라 사진이 없어요/);
});

test('사진 파일: 말풍선용(-chat)과 크게 보기용(-zoom)이 모두 있음', () => {
  for (const f of ['menu-winter-chat.jpg', 'menu-winter-zoom.jpg']) {
    assert.ok(fs.statSync(path.join(root, 'images', 'menus', f)).size > 10000, f);
  }
});

test('간편 견적 메뉴판 보기: 마지막 탭에 겨울간식', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /\['식사','\/images\/menus\/menu-meal'\],\['겨울간식','\/images\/menus\/menu-winter'\]\];/);
});
