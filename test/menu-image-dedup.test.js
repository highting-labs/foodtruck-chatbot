// test/menu-image-dedup.test.js — 메뉴판 사진 중복 막기(12-03 겨울간식 메뉴판 연동)
// 한 답 안의 같은 메뉴판은 한 번, 앞 답에서 보여 준 메뉴판은 손님이 사진·메뉴판을 다시 달라고 할 때만 다시
const test = require('node:test');
const assert = require('node:assert/strict');
const menuSource = require('../src/menu/menu-source.js');

const W = '![겨울간식 메뉴판](/images/menus/menu-winter-chat.jpg)';
const S = '![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)';

async function polish(t, history, user, text) {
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
const count = (s, re) => (s.match(re) || []).length;

test('한 답 안에 같은 겨울간식 메뉴판이 두 번 붙으면 한 번만', async (t) => {
  const { reply } = await polish(t, [], '겨울간식 뭐 있어요?', `겨울간식은 호떡·호빵·붕어빵·군밤·뱅쇼가 있어요.\n\n${W}\n\n${W}`);
  assert.equal(count(reply, /menu-winter-chat\.jpg/g), 1);
});

test('앞 답에서 보여 준 겨울간식 메뉴판은 다음 답에 다시 붙이지 않음(디저트 메뉴판과 구분해 각각 판단)', async (t) => {
  const history = [{ role: 'user', content: '붕어빵 있어요?' }, { role: 'assistant', content: `네, 있어요.\n\n${W}` }];
  const { reply } = await polish(t, history, '츄러스도 같이 하고 싶어요', `츄러스도 함께 하실 수 있어요.\n\n${S}\n\n${W}`);
  assert.equal(count(reply, /menu-winter-chat\.jpg/g), 0, '이미 본 겨울 메뉴판은 뺌');
  assert.equal(count(reply, /menu-snack-chat\.jpg/g), 1, '처음 보는 디저트 메뉴판은 그대로');
  assert.match(reply, /^츄러스도 함께 하실 수 있어요\./);
});

test('손님이 메뉴판·사진을 다시 달라고 하면 이미 본 사진도 다시 붙임', async (t) => {
  const history = [{ role: 'user', content: '붕어빵 있어요?' }, { role: 'assistant', content: `네, 있어요.\n\n${W}` }];
  const { reply, meta } = await polish(t, history, '겨울 메뉴판 다시 보여 주세요', `겨울간식 메뉴판이에요.\n\n${W}`);
  assert.equal(count(reply, /menu-winter-chat\.jpg/g), 1);
  assert.equal(meta.menuImageDedup, undefined);
});

test('메뉴판이 아닌 사진(현수막 안내 등)은 건드리지 않음', async (t) => {
  const B = '![푸드트럭 현수막 위치 안내](/images/banners/banner-guide-chat.jpg)';
  const history = [{ role: 'assistant', content: `안내드려요.\n\n${B}` }];
  const { reply } = await polish(t, history, '출력물 추가해 주세요', `상단·중앙 현수막은 기본으로 들어가요(서비스).\n\n${B}`);
  assert.equal(count(reply, /banner-guide-chat\.jpg/g), 1);
});

test('번호 목록 안의 사진을 빼면 번호만 남은 빈 줄도 지움', async (t) => {
  const history = [{ role: 'user', content: '붕어빵 있어요?' }, { role: 'assistant', content: `네, 있어요.\n\n${W}` }];
  const { reply } = await polish(t, history, '호빵도 추가할게요', `호빵도 넣어 드릴게요.\n\n1. 일반붕어빵(2ea)\n2. ${W}\n3. 호빵`);
  assert.equal(count(reply, /menu-winter-chat\.jpg/g), 0);
  assert.doesNotMatch(reply, /^\s*2\.\s*$/m);
  assert.match(reply, /1\. 일반붕어빵\(2ea\)\n3\. 호빵/);
});
