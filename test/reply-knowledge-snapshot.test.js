// #155: 금액 검증은 모델에 전달한 동일 상담 턴의 지식 스냅샷을 사용한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const menuSource = require('../src/menu/menu-source.js');
const { knowledgeText } = require('../src/knowledge/knowledge.js');

test('메뉴 가격 갱신 가능 상황에서도 최초 지식만 금액 검증에 사용', async (t) => {
  const first = { fees: { print: 123456 }, menus: [] };
  const changed = { fees: { print: 234567 }, menus: [] };
  let reads = 0;
  t.mock.method(menuSource, 'getMenuData', async () => reads++ === 0 ? first : changed);
  // require 시 구조 분해한 getMenuData도 mock을 사용하도록 이후에 로드.
  const { polishReply } = require('../src/chat/reply-guards.js');
  const menuData = await menuSource.getMenuData();
  const knowledge = knowledgeText(menuData);
  assert.match(knowledge, /123,456원/);
  assert.doesNotMatch(knowledge, /234,567원/);

  const messages = [{ role: 'user', content: '인쇄 비용 알려주세요.' }];
  async function validate(text) {
    const meta = {};
    const result = await polishReply({
      calcs: [], convo: messages, data: { content: [{ type: 'text', text }] },
      english: false, gate: null, menuText: '', knowledge, messages, meta,
      own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
    });
    return { ...result, meta };
  }

  const original = await validate('인쇄 비용은 123,456원이에요.');
  assert.match(original.reply, /123,456원/);
  assert.equal(original.meta.amountGuard, undefined);

  const refreshed = await validate('인쇄 비용은 234,567원이에요.');
  assert.doesNotMatch(refreshed.reply, /234,567원/);
  assert.equal(refreshed.meta.amountGuard, true);
  assert.equal(reads, 1, '금액 검증 단계에서 메뉴를 다시 조회하지 않아야 함');
});
