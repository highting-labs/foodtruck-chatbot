// 사진 크게 보기(index.html zoomImg) — 캐러셀·모아보기 사진은 크게 본 채로 밀기·‹ ›·←→로 넘겨 봄, 1장은 기존처럼 닫기만
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const a = html.indexOf('function zoomImg('), b = html.indexOf('// 사진 모아보기', a);
assert.ok(a > 0 && b > a);
const fnSrc = html.slice(a, b);
const c1 = html.indexOf('const MENU_PICS='), c2 = html.indexOf("document.getElementById('menuPics')", c1);
assert.ok(c1 > 0 && c2 > c1);
const menuSrc = html.slice(c1, c2);   // 간편 견적 "메뉴판 보기"(MENU_PICS·openMenuPics)

// 아주 작은 가짜 화면: innerHTML의 button·div 클래스로 자식 요소를 만들고, 이벤트는 직접 호출
function makeEnv() {
  const docListeners = {};
  function el(tag, cls) {
    const e = { tagName: tag.toUpperCase(), className: cls || '', children: [], listeners: {}, disabled: false, textContent: '', src: '', alt: '', parent: null, dataset: {}, scrollTop: 0, style: {}, clientHeight: 0, offsetHeight: 0,
      classList: { contains(c) { return e.className.split(/\s+/).includes(c); } },
      appendChild(c) { c.parent = e; e.children.push(c); return c; },
      addEventListener(t, f) { (e.listeners[t] = e.listeners[t] || []).push(f); },
      querySelector(sel) { const c = sel.replace('.', ''), tag = sel[0] !== '.'; const find = (n) => { for (const k of n.children) { if (tag ? k.tagName === sel.toUpperCase() : k.classList.contains(c)) return k; const r = find(k); if (r) return r; } return null; }; return find(e); },
      closest(sel) { let n = e; while (n) { if (sel === 'button' && n.tagName === 'BUTTON') return n; n = n.parent; } return null; },
      remove() { if (e.parent) { e.parent.children = e.parent.children.filter((k) => k !== e); e.parent = null; } },
      get isConnected() { let n = e; while (n.parent) n = n.parent; return n === body; },
      set innerHTML(h) {
        e.children = [];
        for (const m of h.matchAll(/<(button|div|img)\b([^>]*)>/g)) {
          const at = m[2], k = el(m[1], (at.match(/class="([^"]*)"/) || [])[1]);
          const dk = at.match(/data-k="(\d+)"/); if (dk) k.dataset.k = dk[1];
          if (k.className === 'mtabs') k.offsetHeight = 44;
          k.disabled = / disabled/.test(at); k.src = (at.match(/src="([^"]*)"/) || [])[1] || ''; k.alt = (at.match(/alt="([^"]*)"/) || [])[1] || '';
          e.appendChild(k);
        }
        const zc = h.match(/class="zc"[^>]*>([^<]*)</); if (zc) e.children.find((c) => c.className === 'zc').textContent = zc[1];
      },
    };
    return e;
  }
  const body = el('body');
  const document = { body, createElement: (t) => el(t),
    addEventListener(t, f) { (docListeners[t] = docListeners[t] || []).push(f); },
    removeEventListener(t, f) { docListeners[t] = (docListeners[t] || []).filter((x) => x !== f); } };
  const winListeners = {};
  const window = { addEventListener(t, f) { (winListeners[t] = winListeners[t] || []).push(f); }, removeEventListener(t, f) { winListeners[t] = (winListeners[t] || []).filter((x) => x !== f); } };
  const ctx = { document, window }; vm.createContext(ctx); vm.runInContext(fnSrc + menuSrc + ';this.zoomImg=zoomImg;this.openMenuPics=openMenuPics;', ctx);
  const view = () => body.children.find((c) => /^imgview/.test(c.className));
  const fire = (node, type, ev) => { const e = Object.assign({ target: node, preventDefault() {} }, ev); for (let n = node; n; n = n.parent) (n.listeners[type] || []).forEach((f) => f(e)); };   // 부모로 전파
  const key = (k) => { const e = { key: k, stopped: false, preventDefault() {}, stopPropagation() { e.stopped = true; } }; (docListeners.keydown || []).slice().forEach((f) => f(e)); return e; };
  return { zoom: ctx.zoomImg, menu: ctx.openMenuPics, view, fire, key, docListeners, winListeners };
}
const PICS = [1, 2, 3].map((n) => ({ src: `/images/menus/m${n}-chat.jpg`, alt: `메뉴판${n}` }));
const img = (v) => v.children.find((c) => c.tagName === 'IMG');

test('묶음 사진: 누른 사진부터 열리고 ‹ › 버튼·순서 표시, 선명한 사진(-zoom.jpg)으로', () => {
  const t = makeEnv(); t.zoom(PICS[1].src, PICS[1].alt, PICS);
  const v = t.view();
  assert.strictEqual(img(v).src, '/images/menus/m2-zoom.jpg');
  assert.strictEqual(v.querySelector('.zc').textContent, '2 / 3');
  t.fire(v.querySelector('.next'), 'click');
  assert.strictEqual(img(v).alt, '메뉴판3');
  assert.strictEqual(v.querySelector('.next').disabled, true);           // 끝에서는 다음 버튼 꺼짐
  t.fire(v.querySelector('.next'), 'click');
  assert.strictEqual(img(v).alt, '메뉴판3');
  assert.ok(t.view(), '버튼을 눌러도 창은 닫히지 않음');
});

test('옆으로 밀기: 왼쪽으로 밀면 다음, 오른쪽이면 이전, 민 뒤의 누름으로 닫히지 않음, 세로로 민 건 무시', () => {
  const t = makeEnv(); t.zoom(PICS[0].src, PICS[0].alt, PICS);
  const v = t.view();
  const swipe = (x0, x1, y0 = 300, y1 = 300) => { t.fire(v, 'touchstart', { touches: [{ clientX: x0, clientY: y0 }] }); t.fire(v, 'touchend', { changedTouches: [{ clientX: x1, clientY: y1 }] }); };
  swipe(300, 100); assert.strictEqual(img(v).alt, '메뉴판2');
  t.fire(img(v), 'click'); assert.ok(t.view(), '민 다음 누름은 닫기 아님');
  swipe(100, 300); assert.strictEqual(img(v).alt, '메뉴판1');
  t.fire(img(v), 'click');
  swipe(200, 180, 100, 400); assert.strictEqual(img(v).alt, '메뉴판1');
  t.fire(img(v), 'click'); assert.strictEqual(t.view(), undefined, '그냥 누르면 닫힘');
});

test('민 뒤에 누름이 따라오지 않아도 다음에 일부러 누른 ✕는 바로 닫힘(Codex 리뷰)', () => {
  const t = makeEnv(); t.zoom(PICS[0].src, PICS[0].alt, PICS);
  const v = t.view();
  t.fire(v, 'touchstart', { touches: [{ clientX: 300, clientY: 300 }] }); t.fire(v, 'touchend', { changedTouches: [{ clientX: 100, clientY: 300 }] });
  assert.strictEqual(img(v).alt, '메뉴판2');
  t.fire(v, 'touchstart', { touches: [{ clientX: 10, clientY: 10 }] });   // 새로 손을 댐(✕를 누르려는 동작)
  t.fire(v.querySelector('.x'), 'click');
  assert.strictEqual(t.view(), undefined);
});

test('키보드 ←→로 넘기고, 닫으면 키 처리도 빠짐', () => {
  const t = makeEnv(); t.zoom(PICS[0].src, PICS[0].alt, PICS);
  t.key('ArrowRight'); assert.strictEqual(img(t.view()).alt, '메뉴판2');
  t.key('ArrowLeft'); t.key('ArrowLeft'); assert.strictEqual(img(t.view()).alt, '메뉴판1');
  t.fire(t.view(), 'click');
  assert.strictEqual((t.docListeners.keydown || []).length, 0);
});

test('Esc는 크게 보기 창만 닫고 뒤로 전달하지 않음(모아보기는 남김), ←→도 뒤 캐러셀로 전달 안 함', () => {
  const t = makeEnv(); t.zoom(PICS[0].src, PICS[0].alt, PICS);
  assert.strictEqual(t.key('ArrowRight').stopped, true);
  const e = t.key('Escape');
  assert.strictEqual(e.stopped, true);
  assert.strictEqual(t.view(), undefined);
  assert.strictEqual((t.docListeners.keydown || []).length, 0);
  assert.match(html, /addEventListener\('keydown', onKey, true\)/);   // 캡처 단계라 뒤 요소보다 먼저 받음
});

test('사진 1장(묶음 없음)은 넘기기 버튼 없이 누르면 닫힘(기존 동작)', () => {
  const t = makeEnv(); t.zoom('/images/banners/b-chat.jpg', '배치도');
  const v = t.view();
  assert.strictEqual(v.querySelector('.zn'), null);
  assert.strictEqual(img(v).src, '/images/banners/b-zoom.jpg');
  t.fire(v, 'click'); assert.strictEqual(t.view(), undefined);
});

test('말풍선 캐러셀·모아보기·사진 1장짜리 답에서 같은 묶음을 넘겨 주도록 연결됨', () => {
  assert.match(html, /im\.closest\('\.q-car'\)[\s\S]{0,200}zoomImg\(im\.src, im\.alt, Array\.prototype\.map/);
  assert.match(html, /albumPics\(\)\.find\([\s\S]{0,160}zoomImg\(src, im\.alt, g \? g\.pics : null\)/);   // 1장짜리 답 → 같은 종류 사진
  assert.match(html, /zoomImg\(p\.src, p\.alt, groups\[i\]\.pics\)/);
});

// 간편 견적 "메뉴판 보기"(12-03 사용자: 메뉴판 크게 본 뒤 넘기는 버튼이 없음)
const mimg = (v) => v.children.find((c) => c.tagName === 'IMG');
test('메뉴판 보기: ‹ ›·순서 표시가 있고 버튼·탭으로 넘김, 사진을 눌러도 안 닫히고 바깥·✕는 닫힘', () => {
  const t = makeEnv(); t.menu(0);
  const v = t.view();
  assert.match(mimg(v).src, /menu-coffee-set-zoom\.jpg$/);
  assert.strictEqual(v.querySelector('.zc').textContent, '1 / 5');
  assert.strictEqual(v.querySelector('.prev').disabled, true);
  t.fire(v.querySelector('.next'), 'click');
  assert.match(mimg(t.view()).src, /menu-coffee-classic-zoom\.jpg$/);
  t.fire(t.view().children.find((c) => c.dataset.k === '4'), 'click');   // 탭 '겨울간식'(마지막)
  assert.match(mimg(t.view()).src, /menu-winter-zoom\.jpg$/);
  assert.strictEqual(t.view().querySelector('.next').disabled, true);
  t.fire(mimg(t.view()), 'click'); assert.ok(t.view(), '사진 누름은 닫지 않음');
  t.fire(t.view().querySelector('.x'), 'click'); assert.strictEqual(t.view(), undefined);
  t.menu(1); t.fire(t.view(), 'click'); assert.strictEqual(t.view(), undefined, '바깥 누름은 닫힘');
});

test('메뉴판 보기: 옆으로 밀기·←→로 넘기고, 민 직후 누름 한 번은 닫기로 안 봄, Esc는 이 창만 닫음', () => {
  const t = makeEnv(); t.menu(0);
  const swipe = (x0, x1) => { t.fire(t.view(), 'touchstart', { touches: [{ clientX: x0, clientY: 300 }] }); t.fire(t.view(), 'touchend', { changedTouches: [{ clientX: x1, clientY: 300 }] }); };
  swipe(300, 100); assert.strictEqual(t.view().querySelector('.zc').textContent, '2 / 5');
  t.fire(t.view(), 'click'); assert.ok(t.view(), '민 직후 바깥 누름 한 번은 무시');
  swipe(100, 300); assert.strictEqual(t.view().querySelector('.zc').textContent, '1 / 5');
  assert.strictEqual(t.key('ArrowRight').stopped, true);
  assert.strictEqual(t.view().querySelector('.zc').textContent, '2 / 5');
  assert.strictEqual(t.key('Escape').stopped, true);
  assert.strictEqual(t.view(), undefined);
  assert.strictEqual((t.docListeners.keydown || []).length, 0);
});

test('메뉴판 보기: 창 높이에서 탭·여백을 뺀 높이로 맞춰 스크롤 없이 한 번에, 창 크기가 바뀌면 다시 맞춤, 닫으면 해제', () => {
  const t = makeEnv(); t.menu(0);
  const v = t.view();
  v.clientHeight = 800; t.winListeners.resize.forEach((f) => f());
  assert.strictEqual(mimg(v).style.maxHeight, (800 - 44 - 14 - 64 - 10) + 'px');
  v.clientHeight = 600; t.winListeners.resize.forEach((f) => f());
  assert.strictEqual(mimg(v).style.maxHeight, (600 - 44 - 14 - 64 - 10) + 'px');
  t.fire(t.view().querySelector('.next'), 'click');                      // 넘긴 메뉴판도 같은 높이
  assert.strictEqual(mimg(t.view()).style.maxHeight, (600 - 44 - 14 - 64 - 10) + 'px');
  t.fire(t.view().querySelector('.x'), 'click');
  assert.strictEqual((t.winListeners.resize || []).length, 0);
  assert.match(html, /\.imgview\.mp img\{[^}]*max-height:none/);        // CSS 고정값이 아니라 계산값으로
});

test('좁은 화면: ‹ ›는 사진 위가 아니라 아래 순서 표시 옆, 아래 버튼 자리를 비움(사진 묶음일 때만)', () => {
  const m = html.match(/@media \(max-width:640px\), \(orientation:portrait\)\{([\s\S]*?)\n\}/);   // 태블릿 세로도 포함
  assert.match(html, /\n\.imgview\.nav\{padding-bottom:52px\}/);   // PC도 아래 순서 표시 자리 비움
  assert.ok(m, '좁은 화면 규칙');
  assert.match(m[1], /\.imgview \.zn\{top:auto;bottom:8px;transform:none/);
  assert.match(m[1], /\.imgview\.nav\{padding-bottom:64px\}/);
  const t = makeEnv();
  t.zoom(PICS[0].src, PICS[0].alt, PICS); assert.strictEqual(t.view().className, 'imgview nav'); t.fire(t.view(), 'click');
  t.zoom('/images/banners/b-chat.jpg', '배치도'); assert.strictEqual(t.view().className, 'imgview');
});
