// test/case-photos.test.js — 진행 사례 사진(이슈 #134 실내부스, #135 랩핑 차량)
// 바깥 서비스는 전부 가짜. 실제 알림·시트·보드에는 아무것도 가지 않는다. 연락처는 가짜 번호만.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test-key', RL_OFF: '1',
  SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_SENDER: '0212345678', ALERT_TO: '01000000000', LEAD_SMS_ENABLED: 'true',
  SHEET_WEBHOOK_URL: 'https://sheet.test/hook', SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});
delete process.env.SLACK_WEBHOOK_LEAD;
delete process.env.POPUP_MANAGERS; delete process.env.POPUP_BROCHURE_URL;
const handler = require('../api/chat.js');
const { WRAP_CASE_MARK, INDOOR_CASE_MARK, BRANDING_CASE_MARK, BRANDING_EX_MARK, STANBY_CASE_MARK } = require('../src/chat/case-photos.js');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
let tid = 0;
const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'c' + ++tid, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } });
async function run({ messages, script, state }) {
  const queue = [...script];
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const realFetch = global.fetch;
  let logged = null;
  global.fetch = async (url, opt = {}) => {
    const u = String(url), body = opt.body ? JSON.parse(opt.body) : null;
    if (u.startsWith('https://api.anthropic.com/')) { if (!queue.length) throw new Error('모델 답이 모자람'); return json(200, queue.shift()); }
    if (u.startsWith('https://api.solapi.com/')) return json(200, { statusCode: '2000' });
    if (u === 'https://sheet.test/hook') return json(200, {});
    if (u.includes('/rpc/chat_log_add')) { logged = (body.p_rows || []).find((r) => r.role === 'assistant'); return json(200, {}); }
    if (u.startsWith('https://slack.test/')) return json(200, {});
    if (u.startsWith('https://sb.test/')) return json(500, {});
    throw new Error('시험이 모르는 주소로 나감: ' + u);
  };
  const res = { body: null, status() { return this; }, json(o) { this.body = o; return this; } };
  try { await handler({ method: 'POST', body: Object.assign({ messages, sessionId: 'case-photo-0001', page: 'test' }, state ? { state } : {}), headers: {} }, res); }
  finally { global.fetch = realFetch; }
  return { reply: (res.body && res.body.reply) || '', meta: logged && logged.meta };
}
const U = (c) => ({ role: 'user', content: c }), A = (c) => ({ role: 'assistant', content: c });
const PHONE = '010-0000-0134';
const SET4 = '간편세트(커피음료 4종)';
const CALC = (extra = {}) => tool('calculate_quote', Object.assign({ items: [{ name: SET4, servings: 200 }], region: '강남구', eventDate: '2026-12-24', startTime: '14:00', powerAvailable: true }, extra));
const guides = (s) => (s.match(/\/images\/banners\/banner-guide-chat\.jpg/g) || []).length;
const imgs = (s, kind) => (s.match(new RegExp(`/images/cases/${kind}-\\d+-chat\\.jpg`, 'g')) || []).length;

test('#134: 실내부스가 들어간 첫 견적에 실내 사례 사진 2장이 한 번 붙고, 다음 답에는 다시 붙지 않음', async () => {
  const first = await run({ messages: [U(`12월 24일 강남구 회사 로비에서 실내 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.ok(first.reply.includes(INDOOR_CASE_MARK), first.reply);
  assert.equal(imgs(first.reply, 'indoor'), 2);
  assert.equal(first.meta.indoorCase, true);
  const again = await run({ messages: [U(`12월 24일 강남구 회사 로비에서 실내 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`), A(first.reply), U('시작은 15시로 바꿀게요')], state: { type: 'catering' },
    script: [CALC({ startTime: '15:00' }), text('**합계 910,000원** (확정 전 예상 금액)')] });
  assert.equal(imgs(again.reply, 'indoor'), 0, again.reply);
});

test('#134: 야외 행사 견적에는 실내 사례 사진이 없고, 모델이 사진 주소를 직접 써도 뺌', async () => {
  const r = await run({ messages: [U(`12월 24일 강남구 회사 앞마당 행사예요. 간편세트 200잔, 14시 시작, 전기 돼요. ${PHONE}`)], state: { type: 'catering' },
    script: [CALC(), tool('submit_lead', { contactName: '미기재', phone: PHONE }), text('**합계 760,000원** (확정 전 예상 금액)\n![실내](/images/cases/indoor-01-chat.jpg)')] });
  assert.equal(imgs(r.reply, 'indoor'), 0, r.reply);
  assert.ok(!r.reply.includes(INDOOR_CASE_MARK));
  assert.equal(r.meta.casePhotoStrip, true);
});

test('#134: 견적 전이라도 손님이 실내부스 사례 사진을 보여 달라고 하면 붙임', async () => {
  const r = await run({ messages: [U('실내부스로 하면 어떤 모습인지 사진 볼 수 있을까요?')], state: { type: 'catering' },
    script: [text('실내에서는 트럭은 밖에 두고 실내 부스로 운영해요.')] });
  assert.equal(imgs(r.reply, 'indoor'), 2, r.reply);
});

test('#135: 기업 렌탈 상담에서 랩핑을 처음 말하면 랩핑 사례 사진 2장(연락처 칸 안내보다 위), 영어 손님에게는 없음', async () => {
  const r = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?')], state: { type: 'rental_event' },
    script: [text('네, 랩핑을 원하시면 랩핑 비용이 따로 들어요. 행사 날짜와 장소를 알려 주시겠어요?')] });
  assert.ok(r.reply.includes(WRAP_CASE_MARK), r.reply);
  assert.equal(imgs(r.reply, 'wrap'), 2);
  const card = r.reply.indexOf('연락처(휴대폰');
  if (card >= 0) assert.ok(r.reply.indexOf(WRAP_CASE_MARK) < card);
  // 이미 보여 준 대화에서 랩핑 이야기만 이어 가면 다시 붙이지 않음, 사례를 보여 달라고 하면 다시
  const more = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?'), A(r.reply), U('랩핑은 2주 전에 말하면 되죠?')], state: { type: 'rental_event' },
    script: [text('네, 랩핑은 최소 2주 전에 연락 주시면 돼요.')] });
  assert.equal(imgs(more.reply, 'wrap'), 0, more.reply);
  const ask = await run({ messages: [U('저희 브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?'), A(r.reply), U('다른 사례 사진도 볼 수 있나요?')], state: { type: 'rental_event' },
    script: [text('블로그에서 더 많은 사례를 보실 수 있어요.')] });
  assert.equal(imgs(ask.reply, 'wrap'), 2, ask.reply);
  const en = await run({ messages: [U('We want to rent a food truck for our brand pop-up. Can you wrap the truck?')], state: { type: 'rental_event' },
    script: [text('Yes, wrapping is available at an extra cost.')] });
  assert.equal(imgs(en.reply, 'wrap'), 0, en.reply);
});

test('#257 GPT 검수 P6 + #268: 사진 유형 구분 — 브랜딩 위치·스탠바이미 사진 요청에 해당 사진 2장씩(랩핑 사례는 안 붙음), "사진"만으로는 안 붙임, 명시 요청·재요청·동시 요청은 그대로', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요. 성수동에서 12월 27일 하루예요.'), A('판매하실 제품과 필요한 설비를 알려 주시겠어요?')];
  const ask = (t, reply = '판매하실 제품을 알려 주시겠어요?') => run({ messages: [...open, U(t)], state: st, script: [text(reply)] });
  const loc = await ask('브랜딩 위치 사진 있어요?');
  assert.equal(imgs(loc.reply, 'wrap'), 0, loc.reply);
  assert.equal(imgs(loc.reply, 'branding'), 1, loc.reply); assert.equal(guides(loc.reply), 1, loc.reply);
  assert.ok(loc.reply.includes(BRANDING_CASE_MARK) && loc.reply.includes(BRANDING_EX_MARK));
  assert.ok(loc.reply.indexOf('banner-guide-chat') < loc.reply.indexOf('branding-01-chat'), '위치 안내가 먼저');
  assert.equal(loc.meta.brandingCase, true);
  assert.doesNotMatch(loc.reply, /아직 준비 중/);
  const sb = await ask('스탠바이미로 영상 튼 사진 볼 수 있어요?');
  assert.equal(imgs(sb.reply, 'wrap'), 0, sb.reply);
  assert.equal(imgs(sb.reply, 'standby'), 2, sb.reply);
  assert.ok(sb.reply.includes(STANBY_CASE_MARK));
  assert.equal(sb.meta.standbyCase, true);
  const bare = await ask('사진 있어요?');
  assert.equal(imgs(bare.reply, 'wrap') + imgs(bare.reply, 'branding') + imgs(bare.reply, 'standby'), 0, bare.reply);
  const wrapLoc = await ask('랩핑 위치 사진 있어요?');
  assert.equal(imgs(wrapLoc.reply, 'wrap'), 0, wrapLoc.reply);   // 위치를 묻는 말이면 랩핑 첫 언급이어도 사례를 위치 사진처럼 쓰지 않음
  assert.equal(imgs(wrapLoc.reply, 'branding'), 1, wrapLoc.reply); assert.equal(guides(wrapLoc.reply), 1, wrapLoc.reply);
  const wrap = await ask('랩핑 사례 사진 보여 주세요');
  assert.equal(imgs(wrap.reply, 'wrap'), 2, wrap.reply);
  assert.equal(imgs(wrap.reply, 'branding') + imgs(wrap.reply, 'standby'), 0, wrap.reply);
  const both = await ask('랩핑 사례랑 브랜딩 위치 사진, 스탠바이미 사진 다 보여 주세요');
  assert.equal(imgs(both.reply, 'wrap'), 2, both.reply);
  assert.equal(imgs(both.reply, 'branding'), 1, both.reply); assert.equal(guides(both.reply), 1, both.reply);
  assert.equal(imgs(both.reply, 'standby'), 2, both.reply);
  // 다시 물으면 또 붙임, 모델이 사진 주소를 직접 써도 뺌
  const again = await run({ messages: [...open, U('브랜딩 위치 사진 있어요?'), A(loc.reply), U('로고 위치 예시 한 번 더 보여 주세요')], state: st, script: [text('다시 보여 드릴게요.\n![예시](/images/cases/branding-01-chat.jpg)')] });
  assert.equal(imgs(again.reply, 'branding'), 1, again.reply); assert.equal(guides(again.reply), 1, again.reply);
});

test('#257 실제 모델 시험 B2: "로고 어디에 붙여요?"처럼 사진 말이 없어도 브랜딩 위치 질문이면 위치 안내+실제 예시, 서술·장소 질문은 0장', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요.'), A('판매하실 제품을 알려 주시겠어요?')];
  const ask = (t, reply = '판매하실 제품을 알려 주시겠어요?') => run({ messages: [...open, U(t)], state: st, script: [text(reply)] });
  for (const q of ['로고 어디에 붙여요?', '현수막은 어디에 들어가요?', '브랜딩 위치가 어떻게 되나요?']) {
    const r = await ask(q);
    assert.equal(imgs(r.reply, 'branding'), 1, q + ' → ' + r.reply);
    assert.equal(guides(r.reply), 1, q);
    assert.equal(imgs(r.reply, 'wrap'), 0, q);
  }
  for (const q of ['로고 위치는 좌측으로 해 주세요', '행사장 어디에 있어요?']) {
    const r = await ask(q);
    assert.equal(imgs(r.reply, 'branding') + guides(r.reply) + imgs(r.reply, 'wrap'), 0, q + ' → ' + r.reply);
  }
});

test('#257 실제 모델 시험 B3: "영상 모니터 설치한 모습"에 스탠바이미 사진이 붙고, 사진을 붙이지 않는 답에는 사진을 약속하는 문장이 남지 않음', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요.'), A('판매하실 제품을 알려 주시겠어요?')];
  const promise = '스탠바이미가 차량에 설치된 모습의 참고 사진을 함께 보내 드릴게요. 스탠바이미 설치 예시예요. 판매 제품을 알려 주시겠어요?';
  const r = await run({ messages: [...open, U('영상 모니터 설치한 모습')], state: st, script: [text(promise)] });
  assert.equal(imgs(r.reply, 'standby'), 2, r.reply);
  assert.doesNotMatch(r.reply, /함께 보내 드릴게요|설치 예시예요/);
  assert.match(r.reply, /판매 제품을 알려 주시겠어요/);
  // 사진이 붙지 않는 질문에 모델이 사진을 약속해도 서버가 그 문장을 뺌
  const none = await run({ messages: [...open, U('영상 모니터 설치 가능해요?')], state: st, script: [text('네, 가능해요. 설치 예시 사진을 함께 보내 드릴게요. 판매 제품을 알려 주시겠어요?')] });
  assert.equal(imgs(none.reply, 'standby') + imgs(none.reply, 'wrap'), 0, none.reply);
  assert.doesNotMatch(none.reply, /보내 드릴게요/);
  assert.match(none.reply, /판매 제품을 알려 주시겠어요/);
});

test('#257 실제 모델 시험 B5: 랩핑을 따로 나열하면 브랜딩 위치 말과 함께여도 랩핑·브랜딩·스탠바이미가 각각 한 번씩', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요.'), A('판매하실 제품을 알려 주시겠어요?')];
  for (const q of ['랩핑이랑 브랜딩 위치, 스탠바이미 사진 다 보여 주세요', '브랜딩 위치와 랩핑, 스탠바이미 사진 보여 주세요']) {
    const r = await run({ messages: [...open, U(q)], state: st, script: [text('보여 드릴게요.')] });
    assert.equal(imgs(r.reply, 'wrap'), 2, q + ' → ' + r.reply);
    assert.equal(imgs(r.reply, 'branding'), 1, q);
    assert.equal(guides(r.reply), 1, q);
    assert.equal(imgs(r.reply, 'standby'), 2, q);
  }
});

test('#257 재시험: 사진 약속 문장만 지우고 거절·안내 문장(부정어)은 남김, P6 답 첫 문장도 남음', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요.'), A('판매하실 제품을 알려 주시겠어요?')];
  const refusals = ['위치 사진은 따로 보내 드리기 어려워요.', '사진은 보여 드릴 수 없어요.', '지금은 행사 장소 위치 사진을 따로 보내 드릴 수 있는 자료가 없습니다.', '현장 사진은 담당 매니저가 확인한 뒤에도 미리 보내 드리지는 않아요.']
  for (const q of ['위치 사진 있어요?', '행사장 위치 사진']) {
    for (const refusal of refusals) {
      const r = await run({ messages: [...open, U(q)], state: st, script: [text(refusal + ' 대신 행사 장소의 정확한 주소를 알려 주시겠어요?')] });
      assert.ok(r.reply.includes(refusal), q + ' → ' + r.reply);
      assert.match(r.reply, /정확한 주소를 알려 주시겠어요/);
    }
  }
  // 약속 문장은 계속 지움
  const p = await run({ messages: [...open, U('영상 모니터 설치 가능해요?')], state: st, script: [text('네, 가능해요. 설치 예시 사진을 함께 보내 드릴게요. 스탠바이미 설치 예시예요. 판매 제품을 알려 주시겠어요?')] });
  assert.doesNotMatch(p.reply, /보내 드릴게요|설치 예시예요/);
  assert.match(p.reply, /네, 가능해요/);
});

test('#257 GPT 4문장 점검: "영상 촬영"·CCTV 모니터·사진 거절·실내 행사장 위치 질문에 엉뚱한 사진을 붙이지 않음', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요.'), A('판매하실 제품을 알려 주시겠어요?')];
  const ask = (t) => run({ messages: [...open, U(t)], state: st, script: [text('네, 알겠어요. 판매 제품을 알려 주시겠어요?')] });
  // 영상 '촬영' 사례: 스탠바이미도 랩핑도 아님(우리에게 그 사진이 없음). 유형 없는 "사례 보여 주세요"만 랩핑 사례
  const shoot = await ask('영상 촬영 사례 사진 보여 주세요');
  assert.equal(imgs(shoot.reply, 'standby'), 0, shoot.reply);
  assert.equal(imgs(shoot.reply, 'wrap') + imgs(shoot.reply, 'branding'), 0, shoot.reply);
  assert.equal(imgs((await ask('CCTV 설치 사례 보여 주세요')).reply, 'wrap'), 0);
  assert.equal(imgs((await ask('사례 보여 주세요')).reply, 'wrap'), 2);
  const cctv = await ask('CCTV 모니터 사진 있나요?');
  assert.equal(imgs(cctv.reply, 'standby') + imgs(cctv.reply, 'wrap') + imgs(cctv.reply, 'branding'), 0, cctv.reply);
  for (const q of ['스탠바이미 사진은 필요 없어요', '랩핑 사진은 괜찮아요', '브랜딩 위치 사진은 안 보여 줘도 돼요']) {
    const r = await ask(q);
    assert.equal(imgs(r.reply, 'standby') + imgs(r.reply, 'wrap') + imgs(r.reply, 'branding') + guides(r.reply), 0, q + ' → ' + r.reply);
  }
  // 케이터링: 실내 행사장 "위치" 질문에는 실내부스 사례를 붙이지 않음, 사례를 물으면 그대로 붙음
  const cat = (t) => run({ messages: [U(t)], state: { type: 'catering' }, script: [text('실내 행사 가능 여부는 담당자가 확인해요.')] });
  assert.equal(imgs((await cat('실내 행사장 위치 사진 있어요?')).reply, 'indoor'), 0);
  assert.equal(imgs((await cat('실내부스 사진은 괜찮아요')).reply, 'indoor'), 0);
  assert.equal(imgs((await cat('실내부스 사례 사진 보여 주세요')).reply, 'indoor'), 2);
});

test('#268: 브랜딩 위치 답에 모델이 위치 안내 그림을 직접 써도 한 번만, 케이터링 단독 질문에도 위치 그림 1번 + 실제 예시', async () => {
  const guide = '![푸드트럭 현수막 위치 안내](/images/banners/banner-guide-chat.jpg)';
  const r = await run({ messages: [U('브랜드 팝업 렌탈 문의예요.'), A('필요한 설비를 알려 주세요.'), U('현수막 위치 사진 보여 주세요')], state: { type: 'rental_event' },
    script: [text('위치는 이렇게 나가요.\n' + guide)] });
  assert.equal(guides(r.reply), 1, r.reply);
  assert.equal(imgs(r.reply, 'branding'), 1, r.reply);
  const cat = await run({ messages: [U('현수막 위치 사진 보여 주세요')], state: { type: 'catering' }, script: [text('위치는 이렇게 나가요.\n' + guide)] });
  assert.equal(imgs(cat.reply, 'branding'), 1, cat.reply);   // 렌탈 말 없이 단독으로 물어도 같은 사진(#257 GPT HOLD S3)
  assert.equal(guides(cat.reply), 1, cat.reply);
});

test('#257 P6 재확인: 장소 위치를 묻는 "위치 사진 있어요?"에는 랩핑·브랜딩·스탠바이미 사진을 아무것도 붙이지 않음', async () => {
  const st = { type: 'rental_event' };
  const open = [U('브랜드 팝업 행사로 푸드트럭 렌탈 문의드려요. 랩핑도 생각 중이에요.'), A('행사 날짜와 장소를 알려 주시겠어요?')];
  const none = (r) => imgs(r.reply, 'wrap') + imgs(r.reply, 'branding') + imgs(r.reply, 'standby');
  for (const q of ['위치 사진 있어요?', '행사장 위치 사진 있어요?', '주차 위치 사진 볼 수 있어요?', '자리 사진 있나요?']) {
    const r = await run({ messages: [...open, U(q)], state: st, script: [text('행사 장소를 알려 주시면 확인해서 안내드려요.')] });
    assert.equal(none(r), 0, q + ' → ' + r.reply);
    assert.ok(!r.meta.brandingCase && !r.meta.standbyCase, q);
  }
  // 위치를 말해도 사진을 묻는 게 아니면 붙이지 않음
  const say = await run({ messages: [...open, U('위치는 성수동이에요. 12월 27일이고요.')], state: st, script: [text('성수동 12월 27일로 적어 둘게요.')] });
  assert.equal(none(say), 0, say.reply);
});

test('#257 GPT 검수 P3: 사례 사진을 다시 붙일 때 "위에 있는 사진"처럼 실제 위치와 어긋나는 문장은 뺌, 중복 노출 방지는 그대로', async () => {
  const st = { type: 'rental_event' };
  const first = await run({ messages: [U('브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?')], state: st, script: [text('네, 랩핑은 비용이 따로 들어요.')] });
  const r = await run({ messages: [U('브랜드 팝업으로 푸드트럭 렌탈하고 싶어요. 랩핑도 가능한가요?'), A(first.reply), U('사례 다시 보여 주세요')], state: st,
    script: [text('랩핑 사례는 앞서 보내드린 랩핑 차량 사진도 위에 함께 있으니 참고해 주세요. 행사 날짜를 알려 주시겠어요?')] });
  assert.equal(imgs(r.reply, 'wrap'), 2, r.reply);
  assert.doesNotMatch(r.reply, /위에 함께 있으니/);
  assert.match(r.reply, /행사 날짜를 알려 주시겠어요/);
  const indoor = await run({ messages: [U('실내부스 사례 사진 다시 보여 주세요')], state: { type: 'catering' }, script: [text('위에 보내 드린 실내 사진을 참고해 주세요. 인원은 몇 분인가요?')] });
  assert.equal(imgs(indoor.reply, 'indoor'), 2, indoor.reply);
  assert.doesNotMatch(indoor.reply, /위에 보내 드린/);
});

test('사례 사진 파일: 채팅·확대용이 모두 있고, 파일 이름에 고객사 이름이 없고, 촬영 정보(EXIF)가 없음', () => {
  const dir = path.join(__dirname, '..', 'images', 'cases');
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['branding-01-chat.jpg', 'branding-01-zoom.jpg', 'indoor-01-chat.jpg', 'indoor-01-zoom.jpg', 'indoor-02-chat.jpg', 'indoor-02-zoom.jpg', 'standby-01-chat.jpg', 'standby-01-zoom.jpg', 'standby-02-chat.jpg', 'standby-02-zoom.jpg', 'wrap-01-chat.jpg', 'wrap-01-zoom.jpg', 'wrap-02-chat.jpg', 'wrap-02-zoom.jpg']);
  for (const f of files) {
    const b = fs.readFileSync(path.join(dir, f));
    assert.ok(!b.includes(Buffer.from('Exif')), f);
    assert.ok(b.length < 600 * 1024, f);
  }
});

// ── #257 GPT HOLD 후속(12-15): 공개 승인 목록, S2 분류, S3·S4 단독 질문, 사진과 글의 모순 ──
test('공개 승인 목록: images/cases에는 승인된 사진의 -chat·-zoom만 있고, 답에 붙는 사진도 모두 승인된 것', () => {
  const fs = require('fs'), path = require('path');
  const cp = require('../src/chat/case-photos.js');
  const files = fs.readdirSync(path.join(__dirname, '..', 'images', 'cases')).sort();
  const want = cp.APPROVED_PHOTOS.flatMap((n) => [`${n}-chat.jpg`, `${n}-zoom.jpg`]).sort();
  assert.deepEqual(files, want);
  const used = [cp.WRAP_CASE_BLOCK, cp.INDOOR_CASE_BLOCK, cp.BRANDING_CASE_BLOCK, cp.STANBY_CASE_BLOCK].join('\n').match(/\/images\/cases\/[\w-]+-chat\.jpg/g);
  for (const u of used) assert.ok(cp.APPROVED_PHOTOS.includes(u.replace(/^\/images\/cases\/|-chat\.jpg$/g, '')), u);
});

test('S2: 기업 렌탈 + 랩핑·브랜딩·스탠바이미 문의는 규칙으로 렌탈(분류 모델 거치지 않음), 제작·개조를 말하면 분류로 넘김(차량 제작 거절 정책 그대로)', () => {
  const { plan } = require('../src/inquiry/inquiry.js');
  for (const t of ['기업 렌탈로 차량 랩핑 사례 볼 수 있을까요?', '행사용으로 트럭 대여하고 브랜딩 하고 싶어요'])
    assert.equal(plan([t], null).keep, 'rental_event', t);   // 목적이 안 보이는 '스탠바이미 렌탈 가능해요?'는 아래 GPT 검수 후속 시험에서 목적 확인 흐름으로
  for (const t of ['랩핑 차량 제작해 주세요', '푸드트럭 개조하고 랩핑까지 하려고요', '랩핑된 중고 트럭 렌탈 말고 구매하고 싶어요'])
    assert.notEqual(plan([t], null).keep, 'rental_event', t);
  assert.equal(plan(['푸드트럭 대여해서 학생들에게 간식 제공'], null).keep, 'catering');
});

test('S3·S4: 렌탈 말 없이 단독으로 물어도 브랜딩 위치·스탠바이미 사진, 붙인 답의 "자료가 없어요"·"블로그" 문장은 뺌', async () => {
  const cat = { type: 'catering' };
  const s3 = await run({ messages: [U('현수막은 차 어디에 붙어요? 위치 예시 보여 주세요')], state: cat, script: [text('상단·좌측·우측에 붙어요. 사진은 지금 보여 드릴 자료가 없어요.')] });
  assert.equal(imgs(s3.reply, 'branding'), 1, s3.reply);
  assert.equal(guides(s3.reply), 1, s3.reply);
  assert.ok(!/자료가 없어요/.test(s3.reply), s3.reply);
  assert.ok(!/banner-ex/.test(s3.reply), s3.reply);   // 현수막 디자인 예시 4장은 함께 붙이지 않음
  const s4 = await run({ messages: [U('스탠바이미 모니터로 영상 송출한 모습 있어요?')], state: cat, script: [text('스탠바이미 영상 송출 사진은 지금 보여드릴 수 있는 자료가 없어요. 담당자가 안내드릴게요.')] });
  assert.equal(imgs(s4.reply, 'standby'), 2, s4.reply);
  assert.ok(!/자료가 없어요/.test(s4.reply), s4.reply);
  assert.ok(/담당자가 안내드릴게요/.test(s4.reply), s4.reply);
});

test('S3·S4 회귀: 케이터링에서도 장소 위치·영상 촬영·사진 거절·현수막 디자인 질문에는 브랜딩·스탠바이미 사진을 붙이지 않음', async () => {
  const cat = { type: 'catering' };
  for (const q of ['행사 장소는 강남구 빌딩 1층 로비예요. 트럭은 어디에 세우면 돼요?', '행사 영상 촬영 사례 있어요?', '현수막 위치 사진은 괜찮아요', '행사장 위치 사진 있어요?', 'CCTV 모니터 설치 모습 있어요?']) {
    const r = await run({ messages: [U(q)], state: cat, script: [text('확인해서 안내드릴게요.')] });
    assert.equal(imgs(r.reply, 'branding') + imgs(r.reply, 'standby') + imgs(r.reply, 'wrap'), 0, q + ' → ' + r.reply);
  }
  const d = await run({ messages: [U('현수막 디자인 예시 보여 주세요')], state: cat, script: [text('예시를 보여 드릴게요.')] });
  assert.equal(imgs(d.reply, 'branding'), 0, d.reply);
  assert.ok(/banner-ex/.test(d.reply), d.reply);   // 디자인 질문은 기존 현수막 예시 그대로
});

test('실내 사례 사진을 붙인 답에는 "사진 자료가 없어요" 문장을 남기지 않고, 블로그 링크 안내는 남김', async () => {
  const r = await run({ messages: [U('회사 로비 실내에서 커피 부스 가능한가요? 진행 사례 사진 있어요?')], state: { type: 'catering' },
    script: [text('네, 실내 로비 행사도 상담 가능해요. 지금은 보여 드릴 사진 자료가 없어요. 더 많은 사례는 블로그에서 보실 수 있어요.')] });
  assert.equal(imgs(r.reply, 'indoor'), 2, r.reply);
  assert.ok(!/사진 자료가 없어요/.test(r.reply), r.reply);
  assert.ok(/블로그/.test(r.reply), r.reply);
  assert.ok(/실내 로비 행사도 상담 가능해요/.test(r.reply), r.reply);
});

for (const { name, q, type, picture, count, body } of [
  { name: '스탠바이미 설치', q: '스탠바이미 설치 사진도 보여 주실 수 있나요?', type: 'rental_event', picture: /\/images\/cases\/standby-/g, count: 2,
    body: '스탠바이미 설치 사진은 보내 드릴 수 있는 자료에 없어요. 실제 행사 사진은 블로그에서 보실 수 있어요.' },
  { name: '차량 랩핑', q: '기업 행사 브랜딩 랩핑 사례 사진 있어요?', type: 'catering', picture: /\/images\/cases\/wrap-/g, count: 2,
    body: '랩핑 사진은 [푸드트럭하우스 블로그](https://blog.naver.com/qnehdtksjw)에서 확인하실 수 있어요.' },
  { name: '실내부스', q: '실내 행사 사진 볼 수 있어요?', type: 'catering', picture: /\/images\/cases\/indoor-/g, count: 2,
    body: '실내 행사 사진은 블로그에서 확인해 주세요.' },
  { name: '브랜딩 위치', q: '로고는 차량 어디에 붙어요? 위치 사진도 궁금해요.', type: 'rental_event', picture: /\/images\/cases\/branding-/g, count: 1,
    body: '로고 설치 위치 참고 사진은 지금 직접 보여 드리기 어려워요.' },
  { name: '현수막 디자인', q: '현수막 디자인 예시 사진 보여 주세요.', type: 'catering', picture: /\/images\/banners\/banner-ex-/g, count: 4,
    body: '현수막 디자인 예시 사진은 없어서 블로그에서 확인해 주세요.' },
]) {
  test(`v11 ${name} 사진 첨부 시 사진 미보유·블로그 대체 안내를 빼고 담당자 확인 안내는 남김`, async () => {
    const note = '설치 가능 여부는 담당자가 확인해요.';
    const r = await run({ messages: [U(q)], state: { type }, script: [text(`${body}\n\n${note}`)] });
    assert.equal((r.reply.match(picture) || []).length, count, r.reply);
    assert.doesNotMatch(r.reply, /자료에 없어요|블로그|보여 드리기 어려워요/, r.reply);
    assert.ok(r.reply.includes(note), r.reply);
  });
}

// ── GPT 최종 검수(57376f8) 후속: 분류 범위·미보유 문장 범위·위치 사진과 현수막 안내 분리 ──
test('WRAP_RENTAL_ASK: 기업·기관·행사 목적이 보일 때만 기업 렌탈, 개인 장사·창업·목적 불명·제작·매매는 규칙으로 정하지 않음', () => {
  const { plan } = require('../src/inquiry/inquiry.js');
  for (const t of ['기업 렌탈로 차량 랩핑 사례 볼 수 있을까요?', '행사용으로 트럭 대여하고 브랜딩 하고 싶어요', '저희 회사 팝업 행사에 스탠바이미 렌탈 되나요?', '학교 축제에 랩핑 트럭 대여 가능한가요?'])
    assert.equal(plan([t], null).keep, 'rental_event', t);
  for (const t of ['스탠바이미 렌탈 가능해요?', '개인 장사로 트럭 대여하고 랩핑하려고요', '창업 준비 중인데 브랜드 랩핑 트럭 대여 돼요?', '상시 판매용으로 랩핑 트럭 빌리고 싶어요', '랩핑 차량 제작해 주세요', '회사 행사로 랩핑 트럭 중고 구매'])
    assert.notEqual(plan([t], null).rule, 'popup_rental', t);
});

test('dropNoMaterial: 붙인 사진과 어긋나는 단순 미보유 문장만 빼고, 소개서·설치·디자인·비용·다른 종류 사진 안내는 남김', () => {
  const { dropNoMaterial } = require('../src/chat/case-photos.js');
  const S = '![s](/images/cases/standby-01-chat.jpg)', I = '![i](/images/cases/indoor-01-chat.jpg)';
  assert.equal(dropNoMaterial('스탠바이미 사진은 보여 드릴 자료가 없어요. 담당자가 안내드릴게요.', S), '담당자가 안내드릴게요.');
  assert.equal(dropNoMaterial('지금은 사진 자료가 없어요.', I), '');
  for (const keep of ['렌탈 소개서는 아직 없어요.', '랩핑 사진은 아직 없어요.', '실내 설치가 어려운 곳도 있어요.', '디자인 예시는 없어요.', '모니터는 1대당 30,000원이에요.', '실내 진행 가능 여부는 담당자가 확인해요.'])
    assert.equal(dropNoMaterial(keep, keep.includes('실내') ? I : S), keep, keep);
  assert.equal(dropNoMaterial('사진 자료가 없어요.', ''), '사진 자료가 없어요.');   // 사진을 안 붙인 답은 그대로
});

test('브랜딩 위치 사진과 현수막 안내 분리: 위치 사진을 붙여도 현수막 무료·추가 비용 안내는 남고, 디자인 예시 사진만 생략', async () => {
  const r = await run({ messages: [U('현수막은 차 어디에 붙어요? 위치 예시 보여 주세요')], state: { type: 'catering' }, script: [text('상단·좌측·우측에 붙어요.')] });
  assert.equal(imgs(r.reply, 'branding'), 1, r.reply);
  assert.equal(guides(r.reply), 1, r.reply);
  assert.ok(!/banner-ex/.test(r.reply), r.reply);
  assert.ok(r.meta.bannerGuide, '현수막 안내(무료·추가 비용) 유지: ' + r.reply);
  assert.ok(r.reply.indexOf('/images/cases/branding-01') > r.reply.indexOf('현수막'), '안내 글 뒤에 사진');
  // 위치 말이 없는 디자인 질문은 기존대로 안내 + 예시 사진
  const d = await run({ messages: [U('현수막 디자인 어떤 거 있어요?')], state: { type: 'catering' }, script: [text('기본 디자인이 있어요.')] });
  assert.ok(/banner-ex/.test(d.reply) && d.meta.bannerGuide, d.reply);
  assert.equal(imgs(d.reply, 'branding'), 0, d.reply);
});

test('12-16 통합 시험: 케이터링 상담에서 "기업 행사 브랜딩 랩핑 사례 사진 있어요?"에 랩핑 사례 사진(블로그 링크만 주지 않음), 랩핑을 묻지 않는 말엔 안 붙임', async () => {
  const cat = (t) => run({ messages: [U(t)], state: { type: 'catering' }, script: [text('브랜드 컬러 차량 사례는 [푸드트럭하우스 블로그](https://blog.naver.com/qnehdtksjw)에서 보실 수 있어요.')] });
  for (const q of ['기업 행사 브랜딩 랩핑 사례 사진 있어요?', '랩핑 차량 사진 볼 수 있어요?', '랩핑한 사례 보여 주세요']) {
    const r = await cat(q);
    assert.equal(imgs(r.reply, 'wrap'), 2, q + ' → ' + r.reply);
    assert.equal(r.meta.wrapCase, true, q);
  }
  for (const q of ['랩핑 위치 사진 있어요?', '랩핑은 필요 없어요', '커피 200잔 견적 주세요', '랩핑도 가능한가요?']) {
    assert.equal(imgs((await cat(q)).reply, 'wrap'), 0, q);   // 위치 질문·거절·무관·사진을 묻지 않는 말
  }
});

test('v11 독립 검수: 사진 없음 문장이라도 금액·옵션·설치·크기 정보가 같이 있으면 남김', () => {
  const { dropNoMaterial } = require('../src/chat/case-photos.js');
  assert.equal(dropNoMaterial('스탠바이미 사진은 없어요, 옵션은 3만원이에요.\n스탠바이미 사진은 아직 없어요.', '/images/cases/standby-1.jpg'), '스탠바이미 사진은 없어요, 옵션은 3만원이에요.');
  assert.match(dropNoMaterial('사례 사진은 없어서 설치 크기는 담당자가 확인해요.', '/images/cases/wrap-1.jpg'), /설치 크기/);
});
