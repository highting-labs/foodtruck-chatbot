// #306: 운영 후보 시험(12-15)에서 견적 답 합계 아래에 "최소 주문 金액 맞춤 — 250,000원" 줄이 한 번 더 나옴
// 원인: 모델이 '金액'으로 쓴 줄을 가격 줄로 못 알아봐 서버 명세 아래에 그대로 남김 + 한글 낱말 속 한자
const test = require('node:test');
const assert = require('node:assert/strict');
delete process.env.SUPABASE_URL;   // 메뉴 사본으로 계산
const { calculateQuote } = require('../src/quote/quote-engine.js');
const { withQuoteDetails } = require('../src/chat/quote-reply.js');
const { fixHanjaGlitch } = require('../src/chat/text-fixes.js');

const BASIC = '베이직세트(커피음료 7종)';
const quote = () => calculateQuote({ items: [{ name: BASIC, servings: 100 }], region: '서울 강남구', eventDate: '2026-12-30', startTime: '14:00', powerAvailable: true, topUpAgreed: true });
const count = (text, re) => (text.match(re) || []).length;

test('#306 모델이 맞춤 줄을 金액으로 써도 서버 명세의 맞춤 줄 하나만 남음', async () => {
  const q = await quote();
  assert.equal(q.status, 'ok');
  assert.ok(q.costs.최소주문맞춤 > 0);
  const model = ['접수했어요. 견적은 아래와 같아요.', '', `- ${BASIC} 3,500원 × 100잔 — 350,000원`, '- 출장비(서울 강남구) — 100,000원',
    '- 최소 주문 금액 맞춤 — 250,000원', '**합계 700,000원** (공급가액 · 부가세 별도)', '- 최소 주문 金액 맞춤 — 250,000원', '', '배식 시간은 14:00~17:00이에요.'].join('\n');
  const out = withQuoteDetails(model, [q], false, '');
  assert.equal(count(out, /최소\s*주문\s*\S{0,3}\s*맞춤\s*—/g), 1, out);
  assert.ok(!out.includes('金'), out);
  assert.ok(out.includes('배식 시간은 14:00~17:00이에요.'));
});

test('#306 맞춤 줄 글자 변형(금액 빠짐·붙여 씀)도 가격 줄로 봄, 일반 문장의 "맞춤"은 남김', async () => {
  const q = await quote();
  for (const v of ['- 최소 주문 맞춤 — 250,000원', '- 최소주문 금액 맞춤: 250,000원']) {
    const out = withQuoteDetails(['견적이에요.', `- ${BASIC} 3,500원 × 100잔 — 350,000원`, v, '합계 700,000원'].join('\n'), [q], false, '');
    assert.equal(count(out, /최소\s*주문\s*\S{0,3}\s*맞춤\s*[—:]/g), 1, out);
  }
  const keep = withQuoteDetails(['견적이에요.', `- ${BASIC} 3,500원 × 100잔 — 350,000원`, '합계 700,000원', '최소 주문은 음식값 600,000원부터라 모자란 금액만 맞춤으로 더했어요.'].join('\n'), [q], false, '');
  assert.ok(keep.includes('모자란 금액만 맞춤으로 더했어요.'));
});

test('#306 금액 표현(金액·금額)만 금액으로, 고객명·업체명 등 다른 한자는 그대로(GPT 검수 #308)', () => {
  assert.equal(fixHanjaGlitch('최소 주문 金액 맞춤'), '최소 주문 금액 맞춤');
  assert.equal(fixHanjaGlitch('총 금額'), '총 금액');
  assert.equal(fixHanjaGlitch('金 한 돈'), '金 한 돈');
  assert.equal(fixHanjaGlitch('합계 700,000원'), '합계 700,000원');
  // 고객명·업체명·고유명사 보존
  assert.equal(fixHanjaGlitch('金영희 님, 견적 보내 드려요.'), '金영희 님, 견적 보내 드려요.');
  assert.equal(fixHanjaGlitch('金성상사 행사 견적이에요.'), '金성상사 행사 견적이에요.');
  assert.equal(fixHanjaGlitch('대金額 결제'), '대金額 결제');
  assert.equal(fixHanjaGlitch('행사명: 額자 전시회'), '행사명: 額자 전시회');
});
