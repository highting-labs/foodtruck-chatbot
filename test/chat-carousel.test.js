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

test('v11 견적 비교 표: 빈 헤더와 여러 행을 스크롤 가능한 HTML 표로 렌더링', () => {
  const out = render('두 세트를 비교해 드릴게요.\n| | 간편세트(4종) | 베이직세트(7종) |\n|---|---|---|\n| 1잔 가격 | A | B |\n| 구성 | 4종 | 7종 |\n인원을 알려 주세요.');
  assert.match(out, /<div class="q-table"[^>]*><table><thead><tr><th[^>]*><\/th><th[^>]*>간편세트\(4종\)<\/th><th[^>]*>베이직세트\(7종\)<\/th><\/tr><\/thead>/);
  assert.match(out, /<tbody><tr><td[^>]*>1잔 가격<\/td><td[^>]*>A<\/td><td[^>]*>B<\/td><\/tr><tr><td[^>]*>구성<\/td><td[^>]*>4종<\/td><td[^>]*>7종<\/td><\/tr><\/tbody><\/table><\/div>/);
  assert.ok(out.indexOf('두 세트를 비교해 드릴게요.') < out.indexOf('<table>'));
  assert.ok(out.indexOf('</table>') < out.indexOf('인원을 알려 주세요.'));
  assert.match(html, /\.q-table\s*\{[^}]*overflow-x\s*:\s*auto/);
});

test('v11 표 셀: 바깥 파이프 생략, 정렬, 이스케이프된 파이프와 HTML 이스케이프 처리', () => {
  const out = render('항목 | **내용**\n:--- | ---:\nA \\| B | <b title="a&b">글자</b>');
  assert.match(out, /<th[^>]*text-align:right[^>]*><strong>내용<\/strong><\/th>/);
  assert.match(out, /<td[^>]*>A \| B<\/td>/);
  assert.match(out, /&lt;b title=&quot;a&amp;b&quot;&gt;글자&lt;\/b&gt;/);
  assert.doesNotMatch(out, /<b title=/);
});

test('v11 표가 아닌 파이프 문장과 헤더에 맞지 않는 구분 행은 일반 텍스트로 표시', () => {
  const out = render('메뉴 A | 메뉴 B\n\n| 항목 | 내용 |\n| --- |\n| 수량 | 4잔 |');
  assert.doesNotMatch(out, /<table>/);
  assert.match(out, /메뉴 A \| 메뉴 B/);
  assert.match(out, /\| 항목 \| 내용 \|/);
});
