// 대화창 사진 캐러셀(index.html shapeReply·picsHtml) — 한 답의 사진 2장 이상은 하나의 캐러셀로, 1장은 그대로
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return html.slice(a, b); };
const src = cut('function escHtml(', 'function addBubble(') + cut('function picsHtml(', 'function initCarousel(');
const ctx = {}; vm.createContext(ctx); vm.runInContext(src + ';this.render=function(t){return shapeReply(renderRich(t));};', ctx);
const render = ctx.render;

test('사진 3장은 캐러셀 하나(1 / 3), 첫 사진 자리에 순서 유지', () => {
  const out = render('커피차 메뉴판이에요.\n\n![커피세트](/images/menus/menu-coffee-set-chat.jpg)\n![클래식](/images/menus/menu-coffee-classic-chat.jpg)\n\n간식도 함께 고르실 수 있어요.\n\n![간식](/images/menus/menu-snack-chat.jpg)\n\n인원을 알려 주세요.');
  assert.strictEqual((out.match(/class="q-car/g) || []).length, 1);
  assert.match(out, /data-n="3"/);
  assert.match(out, /<span class="i">1<\/span> \/ 3/);
  const alts = [...out.matchAll(/alt="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(alts, ['커피세트', '클래식', '간식']);
  assert.ok(out.indexOf('커피차 메뉴판이에요') < out.indexOf('q-car'));
  assert.ok(out.indexOf('q-car') < out.indexOf('간식도 함께'));
  assert.doesNotMatch(out, /q-pics/);
  assert.doesNotMatch(out, /<!--q-pics-->/);
});

test('사진 1장은 이동 버튼 없이 기존 모양', () => {
  const out = render('현수막 예시예요.\n\n![배치도](/images/banners/banner-guide-chat.jpg)');
  assert.doesNotMatch(out, /q-car|q-nav/);
  assert.match(out, /class="q-pics big"/);
});

test('금액이 있는 답은 캐러셀도 작은 모양, 사진 없는 답은 그대로', () => {
  const out = render('**합계 1,000,000원** (부가세 포함)\n\n![a](/images/menus/menu-meal-chat.jpg)\n![b](/images/menus/menu-snack-chat.jpg)');
  assert.match(out, /class="q-car" data-n="2"/);
  const plain = render('안녕하세요.\n\n날짜를 알려 주세요.');
  assert.doesNotMatch(plain, /q-car|q-pics/);
});
