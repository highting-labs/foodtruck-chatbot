// test/popup-brochure-ready.test.js — 기업 팝업트럭 소개서 연동 준비
// 소개서 링크는 운영 설정(POPUP_BROCHURE_URL)에만 둠. 없으면 "소개서 없음", 있으면 서버가 링크를 붙이고 봇은 없다고 말하지 않음
const test = require('node:test');
const assert = require('node:assert/strict');
const { systemFor } = require('../src/inquiry/inquiry.js');
const { popupBlock } = require('../src/inquiry/popup-contacts.js');

const URL_ = 'https://example.test/brochure.pdf';
function withEnv(v, fn) {
  const old = process.env.POPUP_BROCHURE_URL;
  if (v == null) delete process.env.POPUP_BROCHURE_URL; else process.env.POPUP_BROCHURE_URL = v;
  try { return fn(); } finally { if (old == null) delete process.env.POPUP_BROCHURE_URL; else process.env.POPUP_BROCHURE_URL = old; }
}

test('링크 설정 없음: 기존처럼 소개서가 없다고 보고 보내거나 있다고 말하지 않음', () => withEnv(null, () => {
  const s = systemFor('rental_event');
  assert.match(s, /렌탈 소개서·랩핑 사례 사진은 아직 없으니 보내거나 있다고 말하지 않습니다/);
  assert.equal(popupBlock('ko', process.env), '');
}));

test('링크 설정 있음: "소개서 없음" 안내가 빠지고 서버가 링크를 붙임, 랩핑 사례 사진은 여전히 없음', () => withEnv(URL_, () => {
  const s = systemFor('rental_event');
  assert.doesNotMatch(s, /렌탈 소개서·랩핑 사례 사진은 아직 없으니/);
  assert.match(s, /렌탈 소개서는 서버가 링크로 붙이니 직접 링크를 쓰지 않습니다/);
  assert.match(s, /랩핑 사례 사진은 아직 없으니 보내거나 있다고 말하지 않습니다/);
  assert.match(popupBlock('ko', process.env), /\[팝업 푸드트럭 소개서 바로가기\]\(https:\/\/example\.test\/brochure\.pdf\)/);
}));

test('https가 아닌 값은 링크로 쓰지 않음(임의 링크 차단)', () => withEnv('http://x.test/a', () => {
  assert.match(systemFor('rental_event'), /렌탈 소개서·랩핑 사례 사진은 아직 없으니/);
}));

test('다른 상담 유형에는 영향 없음', () => withEnv(URL_, () => {
  assert.doesNotMatch(systemFor('sales'), /소개서/);
}));
