// test/issue221.test.js — 이슈 #221: 음식 맛("초코붕어빵")을 우유 음료로 보던 일, 계산 없이 최소 인분 미달을 안내한 답에 음식 사진이 붙던 일
const test = require('node:test');
const assert = require('node:assert/strict');
const menuSource = require('../src/menu/menu-source.js');
const { milkQuestion, milkWish, milkAskPending, stripFoodFlavor } = require('../src/chat/request-parsers.js');

async function polish(t, text, user, history = [], calcs = []) {
  t.mock.method(menuSource, 'getMenuData', async () => ({ menus: [], fees: {} }));
  const { polishReply } = require('../src/chat/reply-guards.js');
  const messages = [...history, { role: 'user', content: user }];
  const meta = {};
  const r = await polishReply({
    calcs, convo: messages, data: { content: [{ type: 'text', text }] },
    english: false, gate: null, menuText: '', knowledge: '', messages, meta,
    own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
  });
  return { reply: r.reply, meta };
}

test('#221: 음식 맛 "초코"·"슈크림"은 우유 음료 질문·변경이 아님', () => {
  for (const t of ['초코붕어빵 있어요?', '붕어빵 초코맛도 있나요?', '붕어빵 초코도 돼요?', '초코 호빵 되나요?', '슈크림붕어빵으로 할게요', '딸기 와플도 가능해요?']) {
    assert.equal(milkQuestion(t), null, t);
    assert.deepEqual(milkWish([t]), [], t);
  }
  assert.equal(milkAskPending(['초코붕어빵 있어요?']), null);
  assert.equal(stripFoodFlavor('핫초코도 되나요?'), '핫초코도 되나요?');
});

test('#221 회귀: 실제 음료(핫초코·초코라떼·초코 음료) 문의는 그대로 우유 음료로 봄', () => {
  assert.equal(milkQuestion('핫초코도 되나요?'), '핫초코');
  assert.equal(milkQuestion('초코라떼로 바꿀 수 있나요?'), '초코라떼');
  assert.equal(milkQuestion('초코 음료도 있어요?'), '초코');
  assert.equal(milkQuestion('붕어빵이랑 초코라떼 같이 되나요?'), '초코라떼');
  assert.deepEqual(milkWish(['초코라떼 넣어 주세요']), ['초코라떼']);
  assert.ok(milkAskPending(['커피 실속세트 50잔이요', '핫초코도 되나요?']));
});

test('#221: "초코붕어빵 있어요?" 답에는 우유 음료 변경 안내·커피 세트 메뉴판이 붙지 않음, "핫초코 되나요?"에는 그대로', async (t) => {
  const choco = await polish(t, '초코붕어빵은 메뉴판에 없어요. 미니붕어빵은 팥, 일반붕어빵은 팥·슈크림이에요.', '초코붕어빵 있어요?');
  assert.doesNotMatch(choco.reply, /우유 들어간 음료|menu-coffee-set-chat\.jpg/);
  assert.equal(choco.meta.milkPriceLineGuard, undefined);
  const hot = await polish(t, '핫초코는 기본 구성에 따라 달라요.', '핫초코도 되나요?');
  assert.match(hot.reply, /우유 들어간 음료로 바꾸시면 한 단계 위 세트 가격/);
  assert.equal(hot.meta.milkPriceLineGuard, true);
});

test('#221: 계산 도구 없이 최소 인분 미달을 안내한 견적 답에는 음식 사진을 붙이지 않음', async (t) => {
  for (const [user, id] of [['떡볶이 30인분 견적 부탁해요', 'tteokbokki'], ['츄러스 20인분 얼마예요?', 'churros'], ['떡볶이 견적 받고 싶어요', 'tteokbokki']]) {
    const { reply, meta } = await polish(t, '떡볶이·츄러스는 50인분부터 가능해요.\n① 50인분으로 진행\n② 다른 메뉴 함께', user);
    assert.ok(!reply.includes('/images/foods/'), user);
    assert.equal(meta.foodPhotos, undefined, user);
    assert.ok(!reply.includes(id + '.webp'));
  }
});

test('#221: 수량이 있어도 사진을 직접 물으면 그대로 붙임, 메뉴만 물으면 그대로 붙임', async (t) => {
  const ask = await polish(t, '떡볶이는 이렇게 나가요.', '떡볶이 30인분인데 사진 있어요?');
  assert.ok(ask.reply.includes('/images/foods/tteokbokki.webp'));
  const menu = await polish(t, '떡볶이는 분식 메뉴예요.', '떡볶이 있어요?');
  assert.ok(menu.reply.includes('/images/foods/tteokbokki.webp'));
});

test('#221: #218 메뉴판 중복 방지·견적 뒤 사진 순서는 그대로', async (t) => {
  const SNACK = '![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)';
  const prev = [{ role: 'user', content: '간식 메뉴 뭐 있어요?' }, { role: 'assistant', content: '간식 메뉴판이에요.\n\n' + SNACK }];
  const r = await polish(t, '떡볶이는 이렇게 나가요.\n\n' + SNACK, '떡볶이 사진 보여 주세요', prev);
  assert.ok(r.reply.includes('/images/foods/tteokbokki.webp'));
  assert.ok(!r.reply.includes('menu-snack-chat.jpg'));
  const { picsAfterTotal } = require('../src/chat/quote-reply.js');
  const out = picsAfterTotal('견적이에요.\n\n' + SNACK + '\n\n**합계 1,320,000원**');
  assert.ok(out.indexOf('**합계') < out.indexOf('menu-snack-chat.jpg'));
});
