// 독립 재검수 N2(12-18): 재계산·mismatch 턴의 금액 교체가 일반 견적 경로에만 있던 것 → 응답 공통 감싸기·상담 기록(logChat) 어디서든 같은 서버 문장
const test = require('node:test');
const assert = require('node:assert');
const { runTurn, caseMoneyReply } = require('../src/consult/chat-context.js');

test('N2: 상담 기록(logChat)은 어느 경로에서 불려도 재계산·mismatch 턴이면 모델 금액 대신 서버 문장, 그 밖 턴은 그대로', async () => {
  process.env.CHAT_LOG_KEY = 'test-key';
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opt) => { sent.push(JSON.parse(opt.body)); return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' }; };
  try {
    delete require.cache[require.resolve('../src/integrations/chat-log.js')];
    const { logChat } = require('../src/integrations/chat-log.js');
    const sid = 'sess-n2-0000000000000001';
    const cases = [
      [{ ok: true, status: 'proceeded', repriced: true, quote: {} }, /최신 가격으로 다시 계산/],
      [{ ok: true, status: 'changed', quote: { verify_state: 'mismatch' } }, /금액은 담당자가 확인해 안내/],
      [{ ok: true, status: 'created', quote: { verify_state: 'verified' } }, /총 1,234,000원/],
    ];
    for (const [out, want] of cases) {
      sent.length = 0;
      await runTurn({ out, turn: { clientKey: 'ck-n2' } }, () => logChat({ sessionId: sid, page: 'home', userText: '문의', reply: '총 1,234,000원으로 안내드려요.', meta: {} }));
      const rows = sent.flatMap((b) => b.p_rows || []);
      const answer = rows.find((r) => r.role === 'assistant');
      assert.ok(answer, JSON.stringify(sent));
      assert.match(answer.content, want);
    }
    // 응답 감싸기가 쓰는 같은 함수: 판정 없는 턴은 null(교체 안 함), 영어 손님은 영어 문장
    assert.equal(runTurn({ out: { ok: true, status: 'created', quote: {} } }, () => caseMoneyReply(false)), null);
    assert.match(runTurn({ out: { ok: true, status: 'proceeded', repriced: true } }, () => caseMoneyReply(true)), /re-calculated with the latest prices/);
    assert.equal(caseMoneyReply(false), null, '새 계약 턴 밖(옛 경로)은 교체 없음');
  } finally { global.fetch = realFetch; delete process.env.CHAT_LOG_KEY; }
});
