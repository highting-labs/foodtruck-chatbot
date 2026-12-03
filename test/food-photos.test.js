// test/food-photos.test.js — 메뉴 음식 사진(12-03 사용자 결정 A안: 묻거나 고른 메뉴 사진 1~3장, 예시 이미지는 표시 붙여 노출)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const menuSource = require('../src/menu/menu-source.js');
const { FOOD_PHOTOS, foodPhotosFor } = require('../src/menu/food-photos.js');

async function polish(t, text, user, history = []) {
  t.mock.method(menuSource, 'getMenuData', async () => ({ menus: [], fees: {} }));
  const { polishReply } = require('../src/chat/reply-guards.js');
  const messages = [...history, { role: 'user', content: user }];
  const meta = {};
  const r = await polishReply({
    calcs: [], convo: messages, data: { content: [{ type: 'text', text }] },
    english: false, gate: null, menuText: '', knowledge: '', messages, meta,
    own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
  });
  return { reply: r.reply, meta };
}

test('사진 파일이 모두 있고 숯불치킨은 쓰지 않음', () => {
  assert.equal(FOOD_PHOTOS.length, 96);
  assert.ok(!FOOD_PHOTOS.some(([id, name]) => id === 'charcoal_chicken' || /숯불치킨/.test(name)));
  for (const [id] of FOOD_PHOTOS) assert.ok(fs.existsSync(path.join(__dirname, '..', 'images', 'foods', id + '.webp')), id);
  assert.equal(FOOD_PHOTOS.filter((r) => r[2]).length, 18);   // 예시 이미지 19종 중 숯불치킨 제외
});

test('메뉴 이름 찾기: 긴 이름 먼저, "○○ 덮밥"은 앞말만으로도, 흔한 말(어떡해요)은 안 잡음, 최대 3장', () => {
  assert.deepEqual(foodPhotosFor('컵 닭강정이랑 떡볶이').map((p) => p.id), ['cup_dakgangjeong', 'tteokbokki']);
  assert.deepEqual(foodPhotosFor('제육이랑 간장제육 덮밥').map((p) => p.id), ['jeyuk', 'ganjang_jeyuk']);
  assert.deepEqual(foodPhotosFor('어떡해요 날짜가 바뀌었어요'), []);
  assert.equal(foodPhotosFor('츄러스, 떡볶이, 순대, 호빵, 아메리카노').length, 3);
});

test('메뉴 사진을 물으면 음식 사진을 메뉴판보다 앞에 붙이고 참고용 한 줄', async (t) => {
  const { reply, meta } = await polish(t, '떡볶이는 간식 메뉴판에 있어요.\n\n![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)', '떡볶이 사진 있어요?');
  assert.ok(reply.indexOf('/images/foods/tteokbokki.webp') < reply.indexOf('menu-snack-chat.jpg'));
  assert.match(reply, /※ 음식 사진은 참고용 이미지예요\. 가격은 메뉴판·견적 기준이에요\.$/);
  assert.deepEqual(meta.foodPhotos, ['tteokbokki']);
});

test('예시 이미지 메뉴는 alt와 안내 줄에 예시 표시', async (t) => {
  const { reply } = await polish(t, '비빔밥은 식사 메뉴예요.', '비빔밥 어떻게 나와요?');
  assert.match(reply, /!\[비빔밥 \(예시 이미지\)\]\(\/images\/foods\/bibimbap\.webp\)/);
  assert.match(reply, /"예시 이미지" 표시가 있는 사진은 실제 사진이 없는 메뉴라 실제 구성·용기와 다를 수 있어요/);
});

test('한 대화에서 한 번만 — 사진을 다시 보여 달라고 하면 다시', async (t) => {
  const prev = [{ role: 'user', content: '떡볶이 있어요?' }, { role: 'assistant', content: '있어요.\n\n![떡볶이](/images/foods/tteokbokki.webp)' }];
  assert.ok(!(await polish(t, '떡볶이 200인분으로 계산해 드릴게요.', '떡볶이 200인분이요', prev)).reply.includes('foods/'));
  assert.ok((await polish(t, '네, 다시 보여 드릴게요.', '떡볶이 사진 다시 보여 주세요', prev)).reply.includes('/images/foods/tteokbokki.webp'));
});

test('견적을 계산한 답에는 붙이지 않음(견적 명세가 밀리지 않게)', async (t) => {
  t.mock.method(menuSource, 'getMenuData', async () => ({ menus: [], fees: {} }));
  const { polishReply } = require('../src/chat/reply-guards.js');
  const messages = [{ role: 'user', content: '츄러스 200인분으로 바꿔 주세요' }], meta = {};
  const r = await polishReply({
    calcs: [{ status: 'ok' }], convo: messages, data: { content: [{ type: 'text', text: '바꾸신 견적이에요.' }] },
    english: false, gate: null, menuText: '', knowledge: '', messages, meta,
    own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
  });
  assert.ok(!r.reply.includes('/images/foods/'));
  for (const status of ['below_minimum', 'below_min_servings']) {   // 최소 주문 미달 안내(①② 선택지) 답도(12-03 테스터)
    const m2 = [{ role: 'user', content: '호빵 100개 견적 부탁해요' }];
    const r2 = await polishReply({
      calcs: [{ status }], convo: m2, data: { content: [{ type: 'text', text: '① 맞춤으로 진행\n② 수량 늘리기' }] },
      english: false, gate: null, menuText: '', knowledge: '', messages: m2, meta: {},
      own: { phones: [], emails: [] }, powerUnknownSaid: false, preTexts: [],
    });
    assert.ok(!r2.reply.includes('/images/foods/'), status);
  }
});

test('메뉴 이름이 없으면 붙이지 않음', async (t) => {
  const text = '행사 날짜와 인원을 알려 주세요.';
  const { reply, meta } = await polish(t, text, '견적 받고 싶어요');
  assert.equal(reply, text);
  assert.equal(meta.foodPhotos, undefined);
});
