// test/circled-renumber.test.js — 동그라미 번호 선택지 겹침(①②②)을 순서대로 다시 매김(12-03 테스터: 최소 주문 안내)
const test = require('node:test');
const assert = require('node:assert/strict');
const menuSource = require('../src/menu/menu-source.js');

async function polish(t, text, user = '100인분 견적 부탁해요') {   // 메뉴 이름이 없게(메뉴 이름이 있으면 음식 사진이 붙음 — food-photos.test.js)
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

test('지칭 줄("②로 하시면"·"\'①\'이라고")은 목록으로 세지 않고 바꾸지 않음(12-03 테스터 재현)', async (t) => {
  const text = '① 모자란 금액을 최소 주문 금액 맞춤으로 더해 진행\n② 메뉴나 수량을 늘려서 맞춤\n②로 하시면 원하는 메뉴와 수량을 알려 주세요.';
  const { reply, meta } = await polish(t, text);
  assert.equal(reply, text);
  assert.equal(meta.circledRenumber, undefined);
  const text2 = '① 맞춤으로 진행\n② 수량 늘리기\n\n①로 하시려면 \'①\'이라고 답해 주세요. ②를 고르시면 수량을 알려 주세요.';
  assert.equal((await polish(t, text2)).reply, text2);
});

test('띄어 쓴 선택지("② 이대로"·"② 도시락")는 지칭이 아니라 선택지로 봄(12-03 테스터)', async (t) => {
  const { reply } = await polish(t, '① 맞춤으로 진행\n② 이대로 진행\n② 도시락으로 바꾸기');
  assert.match(reply, /① 맞춤으로 진행\n② 이대로 진행\n③ 도시락으로 바꾸기/);
  const r2 = (await polish(t, '① 맞춤 진행 ② 가격 맞춰 수량 조정 ② 이벤트 메뉴 추가')).reply;
  assert.match(r2, /① 맞춤 진행 ② 가격 맞춰 수량 조정 ③ 이벤트 메뉴 추가/);
  assert.match((await polish(t, '① 맞춤 진행\n② 수량 늘리기\n② 번을 고르시면 수량을 알려 주세요.')).reply, /\n② 번을 고르시면/);
});

test('지칭이 섞인 줄에서도 진짜 겹침만 바로잡음', async (t) => {
  const { reply } = await polish(t, '① 맞춤 진행 ② 수량 늘리기 ② 메뉴 추가 중에 고르세요. ②번을 고르시면 수량을 알려 주세요.');
  assert.match(reply, /① 맞춤 진행 ② 수량 늘리기 ③ 메뉴 추가 중에 고르세요\. ②번을 고르시면/);
});
