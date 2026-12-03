// test/circled-renumber.test.js — 동그라미 번호 선택지 겹침(①②②)을 순서대로 다시 매김(12-03 테스터: 최소 주문 안내)
const test = require('node:test');
const assert = require('node:assert/strict');
const menuSource = require('../src/menu/menu-source.js');

async function polish(t, text, user = '호빵 100개 견적 부탁해요') {
  t.mock.method(menuSource, 'getMenuData', async () => ({ menus: [], fees: {} }));
  const { polishReply } = require('../src/chat/reply-guards.js');
  const messages = [{ role: 'user', content: user }];
  const meta = {};
  const r = await polishReply({
    calcs: [], convo: messages, data: { content: [{ type: 'text', text }] },
    english: false, gate: null, menuText: '', knowledge: '', messages, meta,
    own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
  });
  return { reply: r.reply, meta };
}

test('줄 맨 앞 선택지 ①②② → ①②③', async (t) => {
  const { reply, meta } = await polish(t, '최소 주문 금액은 음식값 60만 원이에요. 어떻게 할까요?\n\n① 모자란 금액을 최소 주문 금액 맞춤으로 더해 진행\n② 호빵 수량을 늘려 맞춤\n② 다른 메뉴를 더해 맞춤');
  assert.match(reply, /① 모자란 금액[^\n]*\n② 호빵 수량[^\n]*\n③ 다른 메뉴를 더해 맞춤/);
  assert.equal(meta.circledRenumber, true);
});

test('한 줄 안에 나열한 ① … ② … ② … → ① … ② … ③ …', async (t) => {
  const { reply } = await polish(t, '① 맞춤 금액을 더해 진행하거나 ② 수량을 늘리거나 ② 메뉴를 더하실 수 있어요. 어떻게 할까요?');
  assert.match(reply, /① 맞춤 금액을 더해 진행하거나 ② 수량을 늘리거나 ③ 메뉴를 더하실 수 있어요/);
});

test('겹침이 없으면 그대로, 글로 나뉜 두 목록은 각각 ①부터', async (t) => {
  const text = '① 상담 접수\n② 담당 매니저 연락\n③ 비용 안내\n\n최소 주문은 이렇게 맞추실 수 있어요.\n\n① 맞춤 금액을 더해 진행\n② 메뉴·수량을 늘려 맞춤';
  const { reply, meta } = await polish(t, text, '진행 과정 알려 주세요');
  assert.equal(reply, text);
  assert.equal(meta.circledRenumber, undefined);
});
