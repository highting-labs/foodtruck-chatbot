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
  assert.equal(FOOD_PHOTOS.length, 111);   // 12-04 확정 사진(새 16종 더함). 고구마라떼는 12-04 실무 정정으로 신규 공개·추천 제외(이슈 #238)
  assert.ok(!FOOD_PHOTOS.some(([id, name]) => id === 'charcoal_chicken' || /숯불치킨|고구마라떼/.test(name)));
  for (const [id] of FOOD_PHOTOS) assert.ok(fs.existsSync(path.join(__dirname, '..', 'images', 'foods', id + '.webp')), id);
  assert.equal(FOOD_PHOTOS.filter((r) => r[2]).length, 18);   // 예시 이미지 19종 중 숯불치킨 제외
});

test('메뉴 이름 찾기: 긴 이름 먼저, "○○ 덮밥"은 앞말만으로도, 흔한 말(어떡해요)은 안 잡음, 최대 3장', () => {
  assert.deepEqual(foodPhotosFor('컵 닭강정이랑 떡볶이').map((p) => p.id), ['cup_dakgangjeong', 'tteokbokki']);
  assert.deepEqual(foodPhotosFor('제육이랑 간장제육 덮밥').map((p) => p.id), ['jeyuk', 'ganjang_jeyuk']);
  assert.deepEqual(foodPhotosFor('어떡해요 날짜가 바뀌었어요'), []);
  assert.equal(foodPhotosFor('츄러스, 떡볶이, 순대, 호빵, 아메리카노').length, 3);
});

test('메뉴 사진을 물으면 음식 사진을 메뉴판보다 앞에 붙이고 참고용 한 줄은 음식 사진 바로 아래', async (t) => {
  const { reply, meta } = await polish(t, '떡볶이는 간식 메뉴판에 있어요.\n\n![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)', '떡볶이 사진 있어요?');
  const photo = reply.indexOf('/images/foods/tteokbokki.webp'), note = reply.indexOf('※ 음식 사진은 참고용'), board = reply.indexOf('menu-snack-chat.jpg');
  assert.ok(photo >= 0 && photo < note && note < board, reply);
  assert.match(reply, /tteokbokki\.webp\)\n\n※ 음식 사진은 참고용 이미지예요\. 가격은 메뉴판·견적 기준이에요\.\n\n!\[간식/);
  // 메뉴판 없이 글만 있는 답: 글 → 사진 → 참고용 줄
  const plain = (await polish(t, '떡볶이는 1인분 4,000원이에요. 몇 분 행사인가요?', '떡볶이 사진 있어요?')).reply;
  assert.match(plain, /몇 분 행사인가요\?\n\n!\[떡볶이\]\(\/images\/foods\/tteokbokki\.webp\)\n\n※ 음식 사진은 참고용 이미지예요\./);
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

// ───────── v8 TC-07: 음식 사진 안내 문구·메뉴판 반복·견적 명세와 사진 순서 ─────────
const SNACK = '![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)';
test('v8 TC-07: 이미 본 메뉴판은 음식 사진을 물을 때 다시 붙이지 않음, 메뉴판을 다시 달라면 다시', async (t) => {
  const prev = [{ role: 'user', content: '간식 메뉴 뭐 있어요?' }, { role: 'assistant', content: '간식 메뉴판이에요.\n\n' + SNACK }];
  const r = await polish(t, '떡볶이는 이렇게 나가요.\n\n' + SNACK, '떡볶이 사진 보여 주세요', prev);
  assert.ok(r.reply.includes('/images/foods/tteokbokki.webp'));
  assert.ok(!r.reply.includes('menu-snack-chat.jpg'));
  const again = await polish(t, '간식 메뉴판 다시 보여 드릴게요.\n\n' + SNACK, '간식 메뉴판 다시 보여 주세요', prev);
  assert.ok(again.reply.includes('menu-snack-chat.jpg'));
  const plain = await polish(t, '네, 다시 보여 드릴게요.\n\n' + SNACK, '사진 다시 보여 주세요', prev);   // 메뉴 이름 없이 사진만 다시 → 예전처럼 메뉴판 다시
  assert.ok(plain.reply.includes('menu-snack-chat.jpg'));
});

test('v8 TC-07: 음식 사진을 물은 답의 "메뉴판 사진으로 보여 드릴게요"·"실제 사진은 없어요" 문장은 뺌', async (t) => {
  const { reply, meta } = await polish(t, '떡볶이 사진은 메뉴판 사진으로 보여 드릴게요. 떡볶이는 컵에 담아 1인분씩 나가요.\n실제 사진은 따로 없어요.', '떡볶이 사진 있어요?');
  assert.doesNotMatch(reply, /메뉴판 사진으로 보여|실제 사진은 따로 없/);
  assert.match(reply, /떡볶이는 컵에 담아 1인분씩 나가요\./);
  assert.ok(reply.includes('/images/foods/tteokbokki.webp'));
  assert.match(reply, /※ 음식 사진은 참고용 이미지예요/);
  assert.equal(meta.foodPhotoWording, true);
  // 사진을 묻지 않은 말에는 손대지 않음
  const keep = '간식 메뉴판으로 보여 드릴게요.';
  assert.match((await polish(t, keep, '간식 뭐 있어요?')).reply, /간식 메뉴판으로 보여 드릴게요/);
});

test('v8 TC-07: 견적 답의 사진은 합계 아래로(견적 명세가 사진 묶음보다 먼저)', () => {
  const { picsAfterTotal } = require('../src/chat/quote-reply.js');
  const text = '견적이에요.\n\n' + SNACK + '\n\n떡볶이 2,500원 × 100인분 = 250,000원\n**합계 1,320,000원** (부가세 별도)\n\n연락처를 남겨 주세요.';
  const out = picsAfterTotal(text);
  assert.ok(out.indexOf('**합계') < out.indexOf('menu-snack-chat.jpg'));
  assert.ok(out.endsWith(SNACK));
  const ok = '견적이에요.\n**합계 1,320,000원**\n\n' + SNACK;
  assert.equal(picsAfterTotal(ok), ok);   // 이미 아래면 그대로
});

test('사진이 아래에 붙는다고 모델이 직접 말한 문장은 뺌(12-03 테스터 — 사진·참고용 줄은 서버가 붙임)', async (t) => {
  const { reply } = await polish(t, '네, 커피차와 떡볶이 함께 가능해요. 떡볶이 참고 이미지는 아래에 붙어요. 인원이 몇 분인가요?', '커피차랑 떡볶이 같이 되나요? 떡볶이 사진도요');
  assert.doesNotMatch(reply, /아래에 붙어요/);
  assert.match(reply, /커피차와 떡볶이 함께 가능해요\. 인원이 몇 분인가요\?/);
  assert.match(reply, /tteokbokki\.webp\)\n\n※ 음식 사진은 참고용/);
  // 사진을 묻지 않은 답의 "아래" 문장은 건드리지 않음
  assert.match((await polish(t, '자세한 조건은 아래에 적어 드릴게요.', '떡볶이 있어요?')).reply, /아래에 적어 드릴게요/);
});
