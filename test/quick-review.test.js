// test/quick-review.test.js — 간편견적 추가 선택(좌·우 현수막·X배너·스티커) 강조(#314). 고객용 확인 창은 보류(12-15 사용자 정정) — 접수 절차는 기존 그대로
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const css = html.split('<style>')[1].split('</style>')[0];

test('화면 안 스크립트는 브라우저에서 구문 오류가 없음(컴파일만, 실행 안 함)', () => {
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(blocks.length > 0);
  blocks.forEach((code, i) => assert.doesNotThrow(() => new Function(code), `script #${i}`));
});

test('추가 선택만 불투명 #003892 + 흰 글씨, 기본 제공(상단·중앙)은 locked로 제외', () => {
  assert.match(css, /\.zonebtn\.on:not\(\.locked\)\{background:#003892;[^}]*color:#fff/);
  assert.match(css, /\.poschip\.on:not\(\.locked\)\{background:#003892;[^}]*color:#fff/);
  assert.equal((html.match(/class="zonebtn on locked"/g) || []).length, 2);
  for (const label of ['좌측 선택', '우측 선택', 'X배너 선택', '스티커 선택']) assert.match(html, new RegExp(`aria-pressed="false" data-selected-label="${label}"`));
});

test('강조 규칙은 기존 .zonebtn.zlight.on·.poschip.on 뒤에 있어야 X배너·스티커에도 적용됨(같은 우선순위면 뒤가 이김)', () => {
  const at = (s) => css.indexOf(s);
  assert.ok(at('.zonebtn.on:not(.locked){') > at('.zonebtn.zlight.on{'));
  assert.ok(at('.poschip.on:not(.locked){') > at('.poschip.on{'));
});

test('사진 존 ↔ 하단 버튼·체크박스 양방향 동기화와 선택 해제(aria-pressed 포함)', () => {
  const els = {};
  const mk = (key) => (els[key] = { on: false, pressed: 'false', classList: { toggle(c, v) { els[key].on = v; } }, setAttribute(k, v) { if (k === 'aria-pressed') els[key].pressed = v; } });
  const zoneL = mk('zoneL'), chipL = mk('chipL'), zoneX = mk('zoneX');
  const cb = { checked: false, listeners: [], addEventListener(n, f) { this.listeners.push(f); }, dispatchEvent() { this.listeners.forEach((f) => f()); } };
  const document = {
    querySelectorAll: (sel) => (sel.includes('data-face="좌"') ? [zoneL, chipL] : sel.includes('data-opt="xbanner"') ? [zoneX] : []),
    getElementById: (id) => (id === 'xbanner' ? cb : null),
  };
  const script = html.slice(html.indexOf('const faceState='), html.indexOf('// 옵션 이름 글자를'));
  const api = new Function('document', 'Event', script + '\nreturn {toggleFace,toggleOpt,faceState};')(document, function Event() {});
  api.toggleFace('좌');
  assert.deepEqual([zoneL.on, chipL.on, zoneL.pressed, chipL.pressed], [true, true, 'true', 'true']);
  api.toggleFace('좌');
  assert.deepEqual([zoneL.on, chipL.on, chipL.pressed], [false, false, 'false']);
  api.toggleOpt('xbanner');   // 사진 존을 누름 → 체크박스도 켜짐
  assert.deepEqual([cb.checked, zoneX.on, zoneX.pressed], [true, true, 'true']);
  cb.checked = false; cb.dispatchEvent();   // 하단 체크박스를 끔 → 사진 존도 꺼짐
  assert.deepEqual([zoneX.on, zoneX.pressed], [false, 'false']);
});

test('고객용 확인 창 보류: 접수 절차는 기존 그대로(확인 창·대기 없이 견적 확인하기 → 기존 전송)', () => {
  assert.doesNotMatch(html, /quickReview|confirmQuickReview|<dialog/);
  assert.match(html, /document\.getElementById\('calc'\)\.onclick=\(\)=>\{/);
});
