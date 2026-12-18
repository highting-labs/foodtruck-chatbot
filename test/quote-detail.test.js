const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
});
const handler = require('../api/chat.js');
const rows = require('../src/menu/menu-snapshot.json').rows;
const PHONE = '010-0000-0199';
const BASIC = '베이직세트(커피음료 7종)';
const MENU = (name, servings) => ({ name, servings });
const user = (content) => ({ role: 'user', content });
const bot = (content) => ({ role: 'assistant', content });
// 접수 없는 답이 끼면 장부의 '같은 말 재전송' 지문(last)은 버림(#254 GPT 재검수) — 상태 비교는 그 지문·봉인을 빼고 함
// 비교 질문 턴은 비교 견적 입력(cmp)을 따로 남김(#113 v10 TC-04) — 접수 상태 비교에서는 뺌
const sameState = (s) => { const { dseal, dlv, cmp, ...rest } = s || {}; return dlv ? { ...rest, dlv: { lead: dlv.lead, ever: dlv.ever } } : rest; };
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const calculate = (input = {}) => tool('calculate_quote', { items: [MENU(BASIC, 200)], region: '부산 중구', startTime: '14:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const won = (value) => Math.round(value).toLocaleString('ko-KR') + '원';

async function run(messages, script, state, { slackOK = true, sheetOK = true, boardOK = true, sessionId = 'test-184-details' } = {}) {
  const calls = { slack: [], sheet: [], board: [] };
  const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value, text: async () => JSON.stringify(value) });
  const original = global.fetch;
  const now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 3, 3);
  global.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith('https://api.anthropic.com/')) { assert.ok(script.length, '모델 응답 큐'); return json(script.shift()); }
    if (url.startsWith('https://sb.test/rest/v1/site_menus')) return json(rows);
    if (url.includes('/rpc/capacity_check')) return json({}, 503);
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}, boardOK ? 200 : 500); }
    if (url === 'https://slack.test/lead') { calls.slack.push(body.text); return json({}, slackOK ? 200 : 500); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}, sheetOK ? 200 : 500); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId, page: 'test' } }, res); }
  finally { global.fetch = original; Date.now = now; }
  assert.equal(res.code, 200);
  assert.equal(script.length, 0);
  const tools = calls.board.flatMap((body) => body.p_rows).find((row) => row.role === 'assistant')?.meta?.tools || [];
  return { ...res.body, calls, tools };
}

const initial = user(`부산 중구에서 베이직 커피 200잔, 12월 24일 14시, 전기 있어요. ${PHONE}`);

test('모델이 누락한 최초 명세와 메뉴·수량·지역 변경을 고객·Slack·보드·시트에 같은 계산으로 표시', async () => {
  const first = await run([initial], [calculate(), lead(), text('견적을 정리했어요.')]);
  const next = await run([initial, bot(first.reply), user('용인으로 바꾸고 베이직 대신 간편세트 300잔, 츄러스 200인분으로 바꿔 주세요')], [
    calculate({ items: [MENU('간편세트(커피음료 4종)', 300), MENU('츄러스(30cm)', 200)], region: '용인' }), lead({ isUpdate: true }), text('바꾸신 견적이에요.')], first.state);
  for (const r of [first, next]) {
    const q = r.tools.find((t) => t.name === 'calculate_quote');
    const slack = r.calls.slack[0];
    let index = -1;
    for (const item of q.items) {
      assert.ok(r.reply.indexOf(item.name) > index);
      index = r.reply.indexOf(item.name);
      for (const value of [item.name, String(item.servings), won(item.unitPrice), won(item.amount)]) {
        assert.ok(r.reply.includes(value), value);
        assert.ok(slack.includes(value), value);
        assert.ok(r.calls.sheet[0].quote.includes(value), value);
      }
    }
    assert.ok(r.reply.indexOf('출장비(') > index);
    assert.ok(r.reply.includes(q.regionGroup));
    assert.ok(r.reply.includes(won(q.costs.출장비)));
    assert.ok(slack.includes(q.regionGroup));
    assert.match(r.reply, /부가세 별도/);
    assert.doesNotMatch(r.reply, /부가세 포함/);
    assert.ok(slack.includes(`부가세 포함 ${won(q.subtotal * 1.1)}`));
    assert.ok(r.calls.sheet[0].menu.includes(q.items[0].name));
    assert.equal(r.calls.slack.length, 1);
  }
});

test('경기권 임시·현수막 무료와 유료 X배너, 계산 없는 추가 정보에도 직전 명세 유지', async () => {
  const start = user(`경기권 행사에서 베이직 330잔, 좌우 맞춤 현수막과 X배너 1개, 14시 시작, 발전기 부탁해요. ${PHONE}`);
  const first = await run([start], [calculate({ region: '경기권', items: [MENU(BASIC, 330)], sideBanners: ['좌', '우'], powerAvailable: false, extras: [{ name: 'X배너', qty: 1 }] }), lead(), text('예상 견적을 확인했어요.')]);
  assert.match(first.reply, /경기권\(임시\).*세부 지역/);
  assert.match(first.reply, /현수막[^\n]*무료\(0원\)/);
  assert.match(first.reply, /발전기[^\n]+원/);
  assert.match(first.reply, /X배너[^\n]+원/);
  const update = await run([start, bot(first.reply), user('세금계산서로 처리 부탁해요')], [lead({ isUpdate: true, payMethod: '세금계산서' }), text('결제 정보를 접수했어요.')], first.state);
  assert.equal(update.tools.filter((t) => t.name === 'calculate_quote').length, 0);
  assert.match(update.calls.slack[0], /직전 견적 기준/);
  assert.match(update.calls.slack[0], /현수막[^\n]*무료\(0원\)/);
  assert.match(update.calls.sheet[0].quote, /경기권\(임시\)/);
});

test('섬 출장비는 미포함으로 표시하고 카드 전에는 상세를 노출하지 않음', async () => {
  const island = await run([user(`제주 베이직 200잔, 12월 24일 14시 전기 있어요. ${PHONE}`)], [calculate({ region: '제주' }), lead(), text('**합계 700,000원**\n출장비(제주) — 0원')]);
  assert.match(island.reply, /출장비\(제주·섬지역권\).*별도 확인.*미포함/);
  assert.doesNotMatch(island.reply, /출장비[^\n]*— 0원/);
  const hidden = await run([user('부산 베이직 200잔, 12월 24일 14시 전기 있어요')], [calculate(), text('조건을 확인했어요.')]);
  assert.equal(hidden.card, 'ask');
  assert.doesNotMatch(hidden.reply, /합계|3,500원|300,000원/);
  assert.equal(hidden.calls.slack.length, 0);
});

test('기본 음료로 돌아오면 최신 단가와 기본 구성으로 이전 견적 줄을 교체', async () => {
  const menu = '간편세트(커피음료 4종)';
  const before = user(`간편세트 200잔 중 바닐라라떼로 바꿔 주세요. 부산 중구, 12월 24일 14시, 전기 있어요. ${PHONE}`);
  const first = await run([before], [calculate({ items: [MENU(menu, 200)] }), lead(), text('변경한 구성 기준 견적이에요.')]);
  const messages = [before, bot(first.reply), user('간편세트 기본 구성으로 돌아갈게요')];
  const reset = await run(messages, [calculate({ items: [MENU(menu, 200)] }), lead({ isUpdate: true }), text('- 간편세트 3,500원 × 200잔 — 700,000원\n└ 바닐라라떼\n**합계 1,000,000원**')], first.state);
  const actual = reset.tools.find((call) => call.name === 'calculate_quote');
  assert.equal(actual.items[0].unitPrice, rows.find((row) => row.name === menu).unit_price);
  assert.match(reset.reply, /└ 기본 구성:/);
  assert.doesNotMatch(reset.reply, /바닐라라떼|3,500원 × 200잔/);
  assert.ok(reset.reply.includes(`${won(actual.items[0].unitPrice)} × 200잔`));
  assert.ok(reset.calls.slack[0].includes(`${won(actual.items[0].unitPrice)} × 200잔`));
});

test('알림 실패 후 다시 보낼 때 직전 계산 명세를 유지하고 전달 완료 뒤 같은 접수는 중복 알림하지 않음', async () => {
  const failed = await run([initial], [calculate(), lead(), text('견적을 정리했어요.')], undefined, { slackOK: false });
  assert.match(failed.reply, /담당자가 확인 후 연락/);
  const messages = [initial, bot(failed.reply), initial];
  const retry = await run(messages, [lead(), text('접수 정보를 확인했어요.')], failed.state);
  assert.equal(retry.calls.slack.length, 1);
  assert.match(retry.calls.slack[0], /견적 명세\(직전 견적 기준\)/);
  assert.match(retry.calls.slack[0], /베이직세트[^\n]*× 200잔/);
  const duplicate = await run([...messages, bot(retry.reply), initial], [lead(), text('앞서 보낸 내용이에요.')], retry.state);
  assert.equal(duplicate.calls.slack.length, 0);
});

test('#220: 제공 개수 변경 → 배식 시간 변경 → 기본 제공 개수 복귀 → 인분 변경', async () => {
  const basic = '미니붕어빵(5ea)';
  const reduced = '미니붕어빵(3ea)';
  const messages = [];
  let state;
  const step = async (request, modelName, expectedName, price, quantity, subtotal, startTime, first = false) => {
    messages.push(user(request));
    const script = [calculate({ items: [MENU(modelName, quantity)], region: '용인', startTime })];
    if (first) script.push(lead());
    const range = startTime + '~' + (startTime === '14:00' ? '17:00' : '18:00');
    script.push(text(`배식 ${range}\n- 미니붕어빵(3ea) 2,100원 × 300인분 — 630,000원\n**합계 730,000원**`));
    const result = await run(messages, script, state);
    const q = result.tools.find((call) => call.name === 'calculate_quote');
    assert.equal(q.status, 'ok');
    assert.equal(q.subtotal, subtotal);
    assert.deepEqual([q.items[0].name, q.items[0].unitPrice, q.items[0].servings], [expectedName, price, quantity]);
    assert.ok(result.reply.includes(range));
    assert.ok(result.calls.slack[0]?.includes(range));
    assert.equal(result.calls.slack.length, 1);
    for (const detail of [result.reply, result.calls.slack[0], result.calls.sheet[0].quote]) {
      assert.ok(detail.includes(`${expectedName} ${won(price)} × ${quantity}인분`), detail);
      assert.ok(detail.includes(won(subtotal)), detail);
    }
    assert.equal(result.state.cond.items[0].name, expectedName);
    assert.equal(result.state.cond.items[0].unitPrice, price);
    assert.equal(result.state.cond.start, startTime);
    state = result.state;
    messages.push(bot(result.reply));
  };
  await step(`용인 미니붕어빵 300인분, 12월 24일 14시 시작, 전기 있어요. ${PHONE}`, basic, basic, 3500, 300, 1150000, '14:00', true);
  await step('미니붕어빵은 1인분에 3개씩으로 줄여 주세요.', basic, reduced, 2100, 300, 730000, '14:00');
  await step('시작 시간을 15시로 바꿔 주세요.', reduced, reduced, 2100, 300, 730000, '15:00');
  await step('미니붕어빵 기본 제공 개수로 다시 변경해 주세요.', reduced, basic, 3500, 300, 1150000, '15:00');
  await step('인분은 320인분으로 바꿀게요.', reduced, basic, 3500, 320, 1220000, '15:00');
});

test('#220: 인분 없는 제공 개수 단가 문의는 접수 또는 견적 상태를 바꾸지 않음', async () => {
  const priceOnly = await run([user('미니붕어빵 3개씩이면 단가 얼마예요?')], []);
  assert.match(priceOnly.reply, /미니붕어빵\(3ea\).*2,100원.*부가세 별도/);
  assert.equal(priceOnly.card, undefined);
  assert.equal(priceOnly.calls.slack.length + priceOnly.calls.sheet.length, 0);
  const messages = [user(`용인 미니붕어빵 300인분, 12월 24일 14시 시작, 전기 있어요. ${PHONE}`)];
  const quoted = await run(messages, [calculate({ items: [MENU('미니붕어빵(5ea)', 300)], region: '용인' }), lead(), text('견적이에요.')]);
  messages.push(bot(quoted.reply), user('미니붕어빵을 3ea로 하면 단가만 얼마인가요?'));
  const inquiry = await run(messages, [], quoted.state);
  assert.match(inquiry.reply, /미니붕어빵\(3ea\).*2,100원.*부가세 별도/);
  assert.doesNotMatch(inquiry.reply, /합계|최소 주문|출장비|접수/);
  assert.deepEqual(sameState(inquiry.state), sameState(quoted.state));
  assert.equal(inquiry.calls.sheet.length, 0);
  assert.equal(inquiry.calls.slack.length, 0);
  messages.push(bot(inquiry.reply), user('시작 시간을 15시로 바꿔 주세요.'));
  const changed = await run(messages, [calculate({ items: [MENU('미니붕어빵(5ea)', 300)], region: '용인', startTime: '15:00' }), text('시간을 확인했어요.')], inquiry.state);
  assert.equal(changed.state.cond.sub, 1150000);
});

test('#227 리뷰: 변경과 단가 질문을 함께 하면 조정·기본 복귀 견적을 다시 계산하고 전달', async () => {
  const menu = '미니붕어빵(5ea)';
  const request = (items = [MENU(menu, 300)]) => calculate({ items, region: '용인' });
  const messages = [user('용인 미니붕어빵 300인분, 12월 24일 14시 시작이고 전기 있어요. ' + PHONE)];
  let result = await run(messages, [request(), lead(), text('견적이에요.')]);
  const cases = [
    ['미니붕어빵 3개씩으로 바꾸고 단가 알려 주세요.', menu, '미니붕어빵(3ea)', 2100, 730000],
    ['미니붕어빵 기본 제공 개수로 되돌리고 단가도 알려 주세요.', '미니붕어빵(3ea)', menu, 3500, 1150000],
  ];
  for (const [message, modelMenu, appliedMenu, unitPrice, subtotal] of cases) {
    messages.push(bot(result.reply), user(message));
    result = await run(messages, [request([MENU(modelMenu, 300)]), text('변경하신 견적이에요.')], result.state);
    assert.equal(result.state.cond.sub, subtotal);
    assert.equal(result.calls.slack.length, 1);
    assert.equal(result.calls.sheet.length, 1);
    for (const body of [result.reply, result.calls.slack[0], result.calls.sheet[0].quote]) {
      assert.ok(body.includes(appliedMenu + ' ' + won(unitPrice) + ' × 300인분'));
      assert.ok(body.includes('합계 ' + won(subtotal)));
    }
  }
});

test('#227 리뷰: 가격 가정이 배식 시작 시각의 실제 변경을 덮지 않음', async () => {
  const first = user('용인 미니붕어빵 300인분을 3개씩 주세요. 12월 24일 14시 시작이고 전기 있어요. ' + PHONE);
  const items = [MENU('미니붕어빵(5ea)', 300)];
  const initial = await run([first], [calculate({ items, region: '용인' }), lead(), text('견적이에요.')]);
  const changed = await run([first, bot(initial.reply), user('배식은 16시 시작으로 바꿔 주세요. 미니붕어빵 4개씩이면 1인분 단가가 얼마예요?')],
    [calculate({ items, region: '용인', startTime: '16:00' }), lead({ isUpdate: true, changes: '배식 시작 14:00 → 16:00' }), text('배식 16:00~19:00 예정이에요.')], initial.state);
  assert.equal(changed.state.cond.start, '16:00');
  assert.equal(changed.state.cond.sub, initial.state.cond.sub);
  assert.equal(changed.state.cond.items[0].unitPrice, 2100);
  assert.match(changed.reply, /미니붕어빵\(4ea\) 1인분 단가는 \*\*2,800원/);
  assert.match(changed.reply, /16:00~19:00/);
  assert.match(changed.calls.slack[0], /16:00~19:00/);
  assert.match(changed.calls.sheet[0].datetime, /16:00~19:00/);
});

test('#227 리뷰: 가스 조건과 단가 가정을 함께 말하면 담당자에게 가스 변경을 전달', async () => {
  const first = user('용인 미니붕어빵 300인분을 3개씩 주세요. 12월 24일 14시 시작이고 전기 있어요. ' + PHONE);
  const items = [MENU('미니붕어빵(5ea)', 300)];
  const initial = await run([first], [calculate({ items, region: '용인' }), lead(), text('견적이에요.')]);
  const changed = await run([first, bot(initial.reply), user('행사장은 가스 사용 금지예요. 미니붕어빵 4개씩이면 1인분 단가가 얼마예요?')],
    [text('행사장 가스 조건을 확인했어요.')], initial.state);
  assert.equal(changed.state.snap.gas, 'no');
  assert.equal(changed.state.cond.sub, initial.state.cond.sub);
  assert.match(changed.reply, /미니붕어빵\(4ea\) 1인분 단가는 \*\*2,800원/);
  assert.match(changed.reply, /메뉴에 제한/);
  assert.equal(changed.calls.slack.length, 1);
  assert.match(changed.calls.slack[0], /가스 사용 불가/);
  assert.match(changed.calls.sheet[0].note, /가스 사용 불가/);
});

test('#227 리뷰: 단가만 묻는 턴에 실패한 기존 접수만 한 번 재전송', async () => {
  const first = user('용인 미니붕어빵 300인분, 12월 24일 14시 시작이고 전기 있어요. ' + PHONE);
  const items = [MENU('미니붕어빵(5ea)', 300)];
  const initial = await run([first], [calculate({ items, region: '용인' }), lead(), text('견적이에요.')], undefined, { slackOK: false });
  assert.match(initial.reply, /상담 접수 완료 — 담당자가 확인 후 연락드려요/);
  const question = user('미니붕어빵 3ea면 1인분 단가 얼마예요?');
  const messages = [first, bot(initial.reply), question];
  const retry = await run(messages, [], initial.state);
  assert.match(retry.reply, /미니붕어빵\(3ea\).*2,100원/);
  assert.equal(retry.calls.slack.length, 1);
  assert.equal(retry.calls.sheet.length, 1);
  assert.match(retry.calls.slack[0], /직전 견적 기준/);
  assert.match(retry.calls.slack[0], /미니붕어빵\(5ea\) 3,500원 × 300인분/);
  assert.equal(retry.state.cond.sub, initial.state.cond.sub);
  assert.equal(retry.state.cond.items[0].unitPrice, 3500);
  const lookup = await run([...messages, bot(retry.reply), question], [], retry.state);
  assert.deepEqual(lookup.state, retry.state);
  assert.equal(lookup.calls.slack.length + lookup.calls.sheet.length, 0);
});

const V9_MENU = '간편세트(커피음료 4종)';
const v9Coffee = (servings, sides = []) => calculate({ items: [MENU(V9_MENU, servings)], region: '용인', startTime: '12:00', sideBanners: sides });
const v9Start = user('용인에서 간편세트 커피 400잔, 12월 24일 12시 시작, 전기 있어요. 좌우 현수막은 기본 디자인으로 해 주세요. ' + PHONE);

test('통화 요청 시각과 날짜는 배식 일정이나 견적 상태를 바꾸지 않음', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply), user('내일 16시에 전화 주세요')];
  for (const tools of [[], [
    calculate({ items: [MENU(V9_MENU, 400)], region: '용인', startTime: '16:00', eventDate: '2026-12-04' }),
    lead({ eventDate: '2026-12-04', serveTime: '16:00~19:00', datetime: '내일 16시 배식', changes: '배식 시간 변경' }),
  ]]) {
    const next = await run(history, [...tools, text('배식 시간을 내일 16:00~19:00로 변경했어요.')], first.state);
    assert.match(next.reply, /배식 시간[은:]?\s*12:00~15:00/);
    assert.match(next.reply, /통화[^\n]*내일 16시/);
    assert.doesNotMatch(next.reply, /16:00~19:00|급건/);
    assert.deepEqual(next.state.cond, first.state.cond);
    assert.equal(next.state.snap.time, '12:00~15:00');
    assert.equal(next.state.snap.date, '2026-12-24');
    assert.equal(next.calls.slack.length, 1);
    assert.match(next.calls.slack[0], /날짜·시간: 2026-12-24 12:00~15:00/);
    assert.match(next.calls.slack[0], /통화 시간[^\n]*내일 16시/);
    assert.doesNotMatch(next.calls.slack[0], /배식 시간: .* →|내일 16시 배식|16:00~19:00/);
    assert.match(next.calls.sheet[0].datetime, /2026-12-24 12:00~15:00/);
    assert.match(next.calls.sheet[0].note, /통화 시간[^\n]*내일 16시/);
    const board = next.tools.find((t) => t.name === 'submit_lead');
    assert.equal(board.fields.consultation.time, '12:00~15:00');
    assert.match(board.fields.consultation.callTime, /내일 16시/);
  }
});

test('#113 v10 TC-03: "담당자에게 전화 받고 싶어요"도 통화 요청 — 배식 12~15 유지, 이어서 종료 17시 변경은 12~17·1,170,000', async () => {
  const start = user('용인에서 간편세트 커피 300잔, 12월 24일 12시~15시, 전기 가능해요. X배너 1개 추가해 주세요. ' + PHONE);
  const c300 = (input = {}) => calculate({ items: [MENU(V9_MENU, 300)], region: '용인', startTime: '12:00', extras: [{ name: 'X배너', qty: 1 }], ...input });
  const first = await run([start], [c300(), lead(), text('예상 견적이에요.')]);
  assert.equal(first.state.cond.sub, 1110000);
  const call = user('내일 오후 4시에 담당자에게 전화 받고 싶어요.');
  const h = [start, bot(first.reply), call];
  const a = await run(h, [c300({ startTime: '16:00', eventDate: '2026-12-04' }),
    lead({ eventDate: '2026-12-04', serveTime: '16:00~19:00', changes: '배식 시간 변경' }), text('배식 시간을 16:00~19:00로 변경했어요.')], first.state);
  assert.doesNotMatch(a.reply, /16:00~19:00|가까운 일정|급건/, '통화 날짜를 행사 급건으로 보지 않음');
  assert.equal(a.state.cond.range, '12:00~15:00');
  assert.equal(a.state.cond.sub, 1110000);
  assert.equal(a.state.snap.time, '12:00~15:00');
  assert.equal(a.calls.slack.length, 1);
  assert.match(a.calls.slack[0], /통화 시간[^\n]*오후 4시/);
  assert.doesNotMatch(a.calls.slack[0], /16:00~19:00|배식 시간: .* →/);
  assert.match(a.calls.slack[0], /날짜·시간: 2026-12-24 12:00~15:00/);
  assert.match(a.calls.sheet[0].datetime, /2026-12-24 12:00~15:00/);
  const boardA = a.tools.find((t) => t.name === 'submit_lead').fields.consultation;
  assert.equal(boardA.time, '12:00~15:00');
  assert.match(boardA.callTime, /오후 4시/);
  h.push(bot(a.reply), user('행사 배식 종료 시간은 오후 5시로 변경해 주세요.'));
  // 모델이 종료만 넣은 경우와, 앞 대화에 끌려 시작을 16시로 다시 넣은 경우(실무 실패 모양) 모두 시작 12시 유지
  for (const [calc, mark] of [[{ startTime: undefined, endTime: '17:00' }, { serveTime: '12:00~17:00' }], [{ startTime: '16:00', endTime: '17:00' }, { serveTime: '16:00~17:00' }]]) {
    const b = await run(h, [c300(calc), lead({ ...mark, changes: '배식 종료 17시' }), text('변경했어요.')], a.state);
    assert.equal(b.state.cond.range, '12:00~17:00', JSON.stringify(calc));
    assert.equal(b.state.cond.sub, 1170000);
    assert.match(b.reply, /1,170,000/);
    assert.doesNotMatch(b.reply, /16:00~17:00|1,110,000원\*\*/);
    assert.match(b.calls.slack[0], /12:00~15:00 → 12:00~17:00/);
    assert.match(b.calls.slack[0], /1,170,000/);
    assert.match(b.calls.sheet[0].datetime, /2026-12-24 12:00~17:00/);
    const boardB = b.tools.find((t) => t.name === 'submit_lead').fields;
    assert.equal(boardB.consultation.time, '12:00~17:00');
    assert.equal(boardB.computed.subtotal, 1170000);
  }
});

test('#113 v10 TC-04: "300잔으로 계산한 견적도 보여주세요"는 비교만(알림 0·400잔 유지), "이 견적으로 진행"이면 300잔으로 한 번 전달', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  assert.equal(first.state.cond.sub, 1420000);
  const h = [v9Start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(h, [v9Coffee(300), lead({ isUpdate: true, changes: '400잔 → 300잔' }), text('300잔 견적이에요.')], first.state);
  assert.match(cmp.reply, /1,090,000/);
  assert.equal(cmp.calls.slack.length + cmp.calls.sheet.length, 0, '비교 요청은 전달 안 함');
  assert.doesNotMatch(cmp.reply, /전달 완료/);
  assert.deepEqual(cmp.state.snap, first.state.snap, '전달된 견적(400잔)은 그대로');
  assert.ok(cmp.state.cmp && cmp.state.cmp.in.items[0].servings === 300 && cmp.state.cmp.seal, '비교 견적 입력은 봉인해 따로 남김');
  const alt = await run([v9Start, bot(first.reply), user('300잔 기준 견적도 한번 알려 주세요')], [v9Coffee(300), lead({ isUpdate: true }), text('300잔 견적이에요.')], first.state);
  assert.equal(alt.calls.slack.length + alt.calls.sheet.length, 0, '표현이 달라도 비교');
  h.push(bot(cmp.reply), user('이 견적으로 진행해 주세요.'));
  // 모델이 다시 계산·접수를 부른 경우, 계산 없이 접수만 부른 경우(GPT 재검수 P0), 글만 쓴 경우 모두 비교했던 300잔 견적을 실제 변경으로 한 번 전달
  for (const script of [[v9Coffee(300), lead({ isUpdate: true }), text('진행할게요.')], [lead({ isUpdate: true, note: '진행 의사' }), text('진행할게요.')], [text('네, 이 견적으로 진행할게요.')]]) {
    const go = await run(h, script, cmp.state);
    assert.equal(go.calls.slack.length, 1, '진행 의사는 한 번 전달');
    assert.match(go.calls.slack[0], /메뉴\/인분: [^\n]*300잔/, '직전 400잔 견적으로 전달하지 않음');
    assert.match(go.calls.slack[0], /\n견적: 1,090,000원/);
    assert.match(go.calls.slack[0], /300잔/);
    assert.match(go.calls.slack[0], /1,090,000/);
    assert.match(go.reply, /1,090,000/, '고객 답도 같은 견적');
    assert.ok(!go.state.cmp, '진행 뒤 비교 견적 입력은 지움');
    assert.equal(go.calls.sheet.length, 1);
    assert.equal(go.tools.find((t) => t.name === 'submit_lead').fields.computed.subtotal, 1090000);
    assert.notDeepEqual(go.state.snap, first.state.snap, '전달된 견적이 300잔으로 바뀜');
    const again = await run([...h, bot(go.reply), user('이 견적으로 진행해 주세요.')], [text('네.')], go.state);
    assert.equal(again.calls.slack.length + again.calls.sheet.length, 0, '같은 진행 요청 반복은 중복 전달 안 함');
  }
});

test('#113 v10 TC-04 비교 상태 신뢰: 옵션 유지·변조·비교 뒤 조건 변경은 이전 금액으로 진행 전달하지 않음', async () => {
  // 옵션(X배너)이 있는 접수에서 비교 → 계산 없이 접수만 → 비교 견적 그대로(옵션 포함) 고객·Slack·시트·보드 일치
  const start = user('용인에서 간편세트 커피 400잔, 12월 24일 12시~15시, 전기 가능해요. X배너 1개 추가해 주세요. ' + PHONE);
  const cx = (n) => calculate({ items: [MENU(V9_MENU, n)], region: '용인', startTime: '12:00', extras: [{ name: 'X배너', qty: 1 }] });
  const first = await run([start], [cx(400), lead(), text('예상 견적이에요.')]);
  const h = [start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(h, [cx(300), text('300잔 견적이에요.')], first.state);
  assert.match(cmp.reply, /1,110,000/);
  h.push(bot(cmp.reply), user('이 견적으로 진행해 주세요.'));
  const go = await run(h, [lead({ isUpdate: true }), text('진행할게요.')], cmp.state);
  assert.equal(go.calls.slack.length, 1);
  assert.match(go.calls.slack[0], /300잔/);
  assert.match(go.calls.slack[0], /X배너/);
  assert.match(go.calls.slack[0], /1,110,000/);
  assert.match(go.reply, /1,110,000/);
  assert.equal(go.calls.sheet.length, 1);
  assert.equal(go.tools.find((t) => t.name === 'submit_lead').fields.computed.subtotal, 1110000);
  // 화면이 비교 입력을 바꿔 보내면(봉인 불일치) 이전 금액으로 진행 전달하지 않고 확인 질문
  const forged = { ...cmp.state, cmp: { ...cmp.state.cmp, in: { ...cmp.state.cmp.in, items: [{ name: cmp.state.cmp.in.items[0].name, servings: 50 }] } } };
  for (const script of [[lead({ isUpdate: true }), text('진행할게요.')], [text('진행할게요.')]]) {
    const bad = await run(h, script, forged);
    assert.equal(bad.calls.slack.length + bad.calls.sheet.length, 0, '확인할 수 없는 비교 견적으로는 전달 안 함');
    assert.match(bad.reply, /메뉴와 수량을 한 번 더/);
  }
  // 비교 뒤 실제 조건 변경(배식 시간)으로 새 전달이 있으면 비교 입력은 버림 → 이후 진행 요청은 전달된 최신 견적 기준
  const h2 = [start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.'), bot(cmp.reply), user('배식 시간은 13시부터로 바꿔 주세요.')];
  const chg = await run(h2, [calculate({ items: [MENU(V9_MENU, 400)], region: '용인', startTime: '13:00', extras: [{ name: 'X배너', qty: 1 }] }), lead({ isUpdate: true, changes: '배식 13시' }), text('바꿨어요.')], cmp.state);
  assert.ok(!chg.state.cmp, '조건 변경 뒤 비교 입력 버림');
  const after = await run([...h2, bot(chg.reply), user('이 견적으로 진행해 주세요.')], [text('진행할게요.')], chg.state);
  for (const s of after.calls.slack) assert.doesNotMatch(s, /300잔/, '버린 비교 견적으로 전달하지 않음');
});

test('#113 v10 TC-04 보류 유지: 비교 견적을 확인 못 하면 계산 없는 진행 반복도 0건, 메뉴·수량을 말해 계산하면 1건', async () => {
  const { sealCompare } = require('../src/chat/state-trust.js');
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const ask = [v9Start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(ask, [v9Coffee(300), text('300잔 견적이에요.')], first.state);
  // 봉인은 맞지만 다시 계산이 실패하는 비교 입력(메뉴판에 없는 이름), 모양이 틀린 비교 입력(봉인 빠짐)
  const failing = { ...cmp.state, cmp: sealCompare({ ...cmp.state.cmp.in, items: [{ name: '없는메뉴세트', servings: 300 }] }, first.state.snap.quoteKey, 'test-184-details') };
  const malformed = { ...cmp.state, cmp: { in: cmp.state.cmp.in, base: cmp.state.cmp.base } };
  for (const [label, state] of [['재계산 실패', failing], ['봉인 빠짐', malformed]]) {
    const h = [...ask, bot(cmp.reply), user('이 견적으로 진행해 주세요.')];
    const hold = await run(h, [lead({ isUpdate: true }), text('진행할게요. 1,420,000원 견적으로 접수했어요.')], state);
    assert.equal(hold.calls.slack.length + hold.calls.sheet.length, 0, label);
    assert.match(hold.reply, /메뉴와 수량을 한 번 더/, label);
    assert.doesNotMatch(hold.reply, /1,420,000|접수했어요|전달 완료/, label + ': 이전 금액·접수 안내 없이 확인 질문만');
    h.push(bot(hold.reply), user('네, 이 견적으로 진행해 주세요.'));
    // 계산 없는 반복, 모델이 혼자 옛 400잔을 다시 계산·접수한 반복(GPT 최종 재검수), 도구 반복 한도로 끝난 경우 모두 0건·확인 질문만
    for (const script of [[text('진행할게요.')], [lead({ isUpdate: true }), text('진행할게요.')], [v9Coffee(400), lead({ isUpdate: true }), text('400잔 견적으로 진행했어요.')],
      [lead({ isUpdate: true }), v9Coffee(400), lead({ isUpdate: true }), v9Coffee(400), lead({ isUpdate: true })]]) {
      const again = await run(h, script, hold.state);
      assert.equal(again.calls.slack.length + again.calls.sheet.length, 0, label + ': 손님 확인 없는 반복 진행 0건');
      assert.match(again.reply, /메뉴와 수량을 한 번 더/, label);
      assert.doesNotMatch(again.reply, /접수는 됐어요|진행했어요|1,420,000|전달 완료/, label + ': 거짓 접수 안내 없음');
    }
    h.push(bot(hold.reply), user('간편세트 커피 300잔으로 진행해 주세요.'));
    // 손님은 300잔이라고 했는데 모델이 400잔으로 계산·접수, 또는 유효 계산 실패 → 0건(GPT 최종 검수)
    for (const script of [[v9Coffee(400), lead({ isUpdate: true }), text('진행할게요.')], [calculate({ items: [MENU('없는메뉴세트', 300)], region: '용인', startTime: '12:00' }), lead({ isUpdate: true }), text('진행할게요.')]]) {
      const wrong = await run(h, script, hold.state);
      assert.equal(wrong.calls.slack.length + wrong.calls.sheet.length, 0, label + ': 손님 수량과 다른 계산·실패 계산은 전달 안 함');
      assert.match(wrong.reply, /메뉴와 수량을 한 번 더/, label);
    }
    const go = await run(h, [v9Coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')], hold.state);
    assert.equal(go.calls.slack.length, 1, label + ': 메뉴·수량을 말해 계산하면 한 번 전달');
    assert.match(go.calls.slack[0], /메뉴\/인분: [^\n]*300잔/, label);
    assert.match(go.calls.slack[0], /\n견적: 1,090,000원/, label);
  }
});

test('#113 v10 TC-03 변형: 통화 요청 표현이 달라도 배식 일정·견적은 그대로, 통화 시간만 전달', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  for (const say of ['내일 오후 4시쯤 담당자와 통화 원해요.', '12월 9일 16시에 담당자 연락 부탁드려요.', '내일 오후 4시에 전화 받았으면 해요.']) {
    const r = await run([v9Start, bot(first.reply), user(say)], [v9Coffee(400, []), text('확인했어요.')], first.state);
    assert.deepEqual(r.state.cond, first.state.cond, say);
    assert.equal(r.state.snap.time, '12:00~15:00', say);
    assert.equal(r.state.snap.date, '2026-12-24', say);
    assert.doesNotMatch(r.reply, /가까운 일정|급건/, say);
    assert.equal(r.calls.slack.length, 1, say);
    assert.match(r.calls.slack[0], /통화 시간/, say);
    assert.doesNotMatch(r.calls.slack[0], /배식 시간: .* →/, say);
  }
});

test('배식 시작 변경과 통화 요청을 함께 받으면 각각의 시각을 전달', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const next = await run([v9Start, bot(first.reply), user('배식 시작을 13시로 변경해 주세요. 내일 16시에 전화 주세요.')], [
    calculate({ items: [MENU(V9_MENU, 400)], region: '용인', startTime: '16:00', eventDate: '2026-12-04' }),
    lead({ serveTime: '16:00~19:00', eventDate: '2026-12-04' }), text('배식은 16:00~19:00으로 요청하셨어요.'),
  ], first.state);
  assert.match(next.reply, /배식[^\n]*13:00~16:00/);
  assert.match(next.reply, /통화[^\n]*내일 16시/);
  assert.doesNotMatch(next.reply, /16:00~19:00/);
  assert.match(next.calls.slack[0], /배식 시간: 12:00~15:00 → 13:00~16:00/);
  assert.match(next.calls.slack[0], /통화 시간[^\n]*내일 16시/);
  assert.match(next.calls.sheet[0].datetime, /2026-12-24 13:00~16:00/);
  assert.match(next.calls.sheet[0].note, /통화 시간[^\n]*내일 16시/);
  const board = next.tools.find((t) => t.name === 'submit_lead').fields.consultation;
  assert.equal(board.time, '13:00~16:00');
  assert.match(board.callTime, /내일 16시/);
  assert.equal(next.state.cond.range, '13:00~16:00');
});

test('현수막 문구 변경은 요청 원문을 전달하고 실패한 채널만 재시도', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const request = user('좌측 현수막 문구를 “함께 만드는 축제!”로 변경해 주세요.');
  for (const failure of [{ slackOK: false }, { sheetOK: false }, { boardOK: false }]) {
    const history = [v9Start, bot(first.reply), request];
    const changed = await run(history, [text('변경을 확인했어요.')], first.state, failure);
    assert.equal(changed.calls.slack.length, 1);
    assert.equal(changed.calls.sheet.length, 1);
    assert.match(changed.calls.slack[0], /“함께 만드는 축제!”/);
    assert.match(changed.calls.sheet[0].note, /“함께 만드는 축제!”/);
    const board = changed.tools.find((t) => t.name === 'submit_lead');
    assert.match(board.fields.consultation.changes, /“함께 만드는 축제!”/);
    assert.equal(board.fields.computed.subtotal, first.state.cond.sub);
    assert.deepEqual(changed.state.cond, first.state.cond);
    if (failure.slackOK === false) {
      assert.match(changed.reply, /변경 요청 접수 완료/);
      assert.deepEqual(changed.state.snap, first.state.snap);
    }

    history.push(bot(changed.reply), user('앞서 요청한 변경의 전달을 다시 확인해 주세요.'));
    const retry = await run(history, [text('확인했어요.')], changed.state);
    assert.equal(retry.calls.slack.length, failure.slackOK === false ? 1 : 0);
    assert.equal(retry.calls.sheet.length, failure.sheetOK === false ? 1 : 0);
    const boardRetry = retry.tools.find((t) => t.name === 'submit_lead');
    if (failure.boardOK === false) {
      assert.match(boardRetry.fields.consultation.changes, /“함께 만드는 축제!”/);
    } else {
      assert.equal(boardRetry.duplicate, true);
      assert.ok(!boardRetry.fields);
      assert.match(retry.calls.slack[0] || retry.calls.sheet[0].note, /“함께 만드는 축제!”/);
    }
    assert.match(retry.reply, /변경 요청 전달 완료/);

    history.push(bot(retry.reply), user('현수막 문구를 “새로운 봄”으로 수정해 주세요.'));
    const other = await run(history, [lead({ changes: '현수막 변경' }), text('확인했어요.')], retry.state);
    assert.match(other.calls.slack[0], /“새로운 봄”/);
    assert.match(other.calls.sheet[0].note, /“새로운 봄”/);
    // A→B→A: 중간에 바뀐 뒤 처음 문구로 돌아온 건 새 변경 — 마지막 요청을 다시 전달(GPT 검수 #235)
    const back = await run([...history, bot(other.reply), request],
      [lead({ changes: '현수막 변경' }), text('확인했어요.')], other.state);
    assert.equal(back.calls.slack.length, 1);
    assert.equal(back.calls.sheet.length, 1);
    assert.match(back.calls.slack[0], /“함께 만드는 축제!”/);
    // 같은 요청을 바로 다시 보내면 중복 전달하지 않음
    const duplicate = await run([...history, bot(other.reply), request, bot(back.reply), request],
      [lead({ changes: '현수막 변경' }), text('확인했어요.')], back.state);
    assert.equal(duplicate.calls.slack.length + duplicate.calls.sheet.length, 0);
    assert.doesNotMatch(duplicate.reply, /✅/);
    assert.equal(duplicate.tools.find((t) => t.name === 'submit_lead').duplicate, true);
  }
});

test('#235 GPT 검수: 통화 희망 시간 A→B→A는 마지막 요청을 전달하고, 바로 같은 요청은 중복 전달 안 함', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const A = user('내일 오후 3시에 전화 주세요.'), B = user('내일 오후 5시에 전화 주세요.');
  const h = [v9Start, bot(first.reply), A];
  const a = await run(h, [text('확인했어요. 급하시면 대표번호 1877-6901로 연락 주세요.')], first.state);
  assert.equal(a.calls.slack.length, 1);
  // #247 통합: "전화 주세요"(담당자 회신 요청)는 대표번호 요청이 아님 — 모델이 붙인 대표번호는 빠지고 전달 상태는 유지
  assert.doesNotMatch(a.reply, /1877-6901/);
  assert.equal(a.state.followupReceipts.at(-1).alert, 'ok');
  h.push(bot(a.reply), B);
  const b = await run(h, [text('확인했어요.')], a.state);
  assert.equal(b.calls.slack.length, 1);
  assert.match(b.calls.slack[0], /5시/);
  h.push(bot(b.reply), A);
  const back = await run(h, [text('확인했어요.')], b.state);
  assert.equal(back.calls.slack.length, 1);
  assert.match(back.calls.slack[0], /3시/);
  h.push(bot(back.reply), A);
  const again = await run(h, [text('확인했어요.')], back.state);
  assert.equal(again.calls.slack.length + again.calls.sheet.length, 0);
});

test('#235 GPT 검수: 채널 상태는 성공·실패·설정 없음을 구분하고, 필수 채널 설정 누락은 복구 뒤 그 채널만 재시도', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const request = user('좌측 현수막 문구를 “함께 만드는 축제!”로 변경해 주세요.');
  const h = [v9Start, bot(first.reply), request];
  // 상담 기록(보드) 설정 없음: 성공으로 보지 않음
  const keep = process.env.CHAT_LOG_KEY;
  delete process.env.CHAT_LOG_KEY;
  let noBoard;
  try { noBoard = await run(h, [text('변경을 확인했어요.')], first.state); } finally { process.env.CHAT_LOG_KEY = keep; }
  const r1 = noBoard.state.followupReceipts.at(-1);
  assert.deepEqual([r1.alert, r1.sheet, r1.board], ['ok', 'ok', 'skip']);
  assert.equal(noBoard.calls.slack.length, 1);
  // 설정 복구 뒤 다음 턴: 알림·시트는 다시 보내지 않고 보드 기록만
  h.push(bot(noBoard.reply), user('앞서 요청한 변경의 전달을 다시 확인해 주세요.'));
  const fixed = await run(h, [text('확인했어요.')], noBoard.state);
  assert.equal(fixed.calls.slack.length + fixed.calls.sheet.length, 0);
  assert.match(fixed.tools.find((t) => t.name === 'submit_lead').fields.consultation.changes, /“함께 만드는 축제!”/);
  assert.equal(fixed.state.followupReceipts.at(-1).board, 'ok');
  // 시트 설정 없음(선택 채널): 'skip'으로 남기고 끝난 전달로 봄 — 다음 턴에 재전송 없음
  const keepSheet = process.env.SHEET_WEBHOOK_URL;
  delete process.env.SHEET_WEBHOOK_URL;
  let noSheet, after;
  try {
    const h2 = [v9Start, bot(first.reply), request];
    noSheet = await run(h2, [text('변경을 확인했어요.')], first.state);
    const r2 = noSheet.state.followupReceipts.at(-1);
    assert.deepEqual([r2.alert, r2.sheet, r2.board], ['ok', 'skip', 'ok']);
    h2.push(bot(noSheet.reply), user('네 알겠어요. 고마워요.'));
    after = await run(h2, [text('감사합니다.')], noSheet.state);
  } finally { process.env.SHEET_WEBHOOK_URL = keepSheet; }
  assert.equal(after.calls.slack.length, 0);
  // 알림 실패는 'fail'
  const failed = await run([v9Start, bot(first.reply), request], [text('변경을 확인했어요.')], first.state, { slackOK: false });
  assert.equal(failed.state.followupReceipts.at(-1).alert, 'fail');
});

test('#235 후속 GPT 검수: 전달 기록은 서버 봉인만 믿음 — 위조·변조·다른 세션·봉인 없음은 다시 전달, 응답 유실은 중복 가능(성공으로 꾸미지 않음)', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const A = user('내일 오후 3시에 전화 주세요.');
  const h = [v9Start, bot(first.reply), A];
  const a = await run(h, [text('확인했어요.')], first.state);
  assert.equal(a.calls.slack.length, 1);
  assert.ok(a.state.dseal, '서버가 전달 기록을 봉인해 돌려줌');
  const repeat = [...h, bot(a.reply), A];
  const sends = (r) => r.calls.slack.length + r.calls.sheet.length;
  // 서버가 봉인한 상태 그대로(다른 서버 인스턴스여도 같음 — 봉인은 저장소 없이 확인): 중복 전달 없음
  assert.equal(sends(await run(repeat, [text('확인했어요.')], a.state)), 0);
  // 화면이 만든 성공 표시(봉인 없음) — 이전 화면·직접 만든 값
  const { dseal, ...unsealed } = a.state;
  assert.equal((await run(repeat, [text('확인했어요.')], unsealed)).calls.slack.length, 1);
  // 실패 기록을 성공으로 바꿈
  const failed = await run(h, [text('확인했어요.')], first.state, { slackOK: false });
  assert.equal(failed.state.followupReceipts.at(-1).alert, 'fail');
  const flipped = { ...failed.state, followupReceipts: failed.state.followupReceipts.map((r) => ({ ...r, alert: 'ok' })) };
  assert.equal((await run([...h, bot(failed.reply), A], [text('확인했어요.')], flipped)).calls.slack.length, 1);
  // 실패한 채널만 재시도: 봉인된 실패 기록이면 알림만 다시(보드·시트는 앞서 성공)
  const retry = await run([...h, bot(failed.reply), A], [text('확인했어요.')], failed.state);
  assert.equal(retry.calls.slack.length, 1);
  assert.equal(retry.calls.sheet.length, 0);
  // 다른 세션의 봉인 상태를 가져와도 인정 안 함
  assert.equal((await run(repeat, [text('확인했어요.')], a.state, { sessionId: 'test-184-other' })).calls.slack.length, 1);
  // 응답 유실·새로고침: 새 봉인을 못 받아 앞 상태로 다시 보냄 → 다시 전달(공용 저장소 없음 — 중복 가능 한계)
  assert.equal((await run(repeat, [text('확인했어요.')], first.state)).calls.slack.length, 1);
});

test('#254 GPT 최종: 보드 저장 성공 + 알림 실패 → 재시도 성공은 장부에 전달로 남고 다음 턴 추가 전송 없음', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')], undefined, { slackOK: false });
  assert.equal(first.state.dlv.lead, 'stored', '첫 접수 알림 실패 → 저장만');
  const request = user('좌측 현수막 문구를 “함께 만드는 축제!”로 변경해 주세요.');
  const h = [v9Start, bot(first.reply), request];
  const failed = await run(h, [text('변경을 확인했어요.')], first.state, { slackOK: false });
  const r = failed.state.followupReceipts.at(-1);
  assert.deepEqual([r.alert, r.board], ['fail', 'ok']);
  h.push(bot(failed.reply), user('앞서 요청한 변경의 전달을 다시 확인해 주세요.'));
  const retry = await run(h, [text('확인했어요.')], failed.state);
  assert.equal(retry.calls.slack.length, 1, '알림만 다시');
  const t = retry.tools.find((x) => x.name === 'submit_lead');
  assert.equal(t.duplicate, true, '보드 중복 기록 방지 표시는 유지');
  assert.equal(t.delivery.alert, 'ok');
  assert.equal(retry.state.dlv.lead, 'sent', '실제 알림 재전송 성공은 장부에 전달');
  assert.equal(retry.state.dlv.ever, true);
  h.push(bot(retry.reply), user('네 알겠어요. 고마워요.'));
  const after = await run(h, [text('감사합니다.')], retry.state);
  assert.equal(after.calls.slack.length + after.calls.sheet.length, 0, '다음 턴 추가 전송 없음');
});

test('접수 뒤 취소 문의는 전달하지 않고 명시적 취소 요청은 한 번만 전달', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply)];
  for (const question of ['주차는 가능한가요?', '행사를 취소할 수 있나요?']) {
    const inquiry = await run([...history, user(question)], [lead({ isUpdate: true, changes: '행사 취소 요청' }), text('확인해 드릴게요.')], first.state);
    assert.equal(inquiry.calls.slack.length, 0, [question, inquiry.calls.slack[0]].filter(Boolean).join('\n'));
    assert.equal(inquiry.calls.sheet.length, 0);
  }
  const request = user('행사를 취소해 주세요.');
  const cancel = await run([...history, request], [lead({ isUpdate: true, changes: '행사 취소 요청' }), text('취소 요청을 담당자에게 전달했어요.')], first.state);
  assert.match(cancel.calls.slack[0], /취소해 주세요/);
  assert.match(cancel.calls.sheet[0].note, /취소해 주세요/);
  assert.match(cancel.tools.find((t) => t.name === 'submit_lead').fields.consultation.changes, /취소해 주세요/);
  assert.match(cancel.reply, /변경 요청 전달 완료/);
  const automatic = await run([...history, request], [text('확인했어요.')], first.state);
  assert.equal(automatic.calls.slack.length, 1);
  assert.match(automatic.calls.sheet[0].note, /취소해 주세요/);
  const repeat = await run([...history, request, bot(cancel.reply), user('행사 취소 부탁드립니다.')], [text('확인했어요.')], cancel.state);
  assert.equal(repeat.calls.slack.length, 0);
  assert.equal(repeat.calls.sheet.length, 0);
});

test('구조화할 수 없는 요청을 모델이 접수하면 손님 말을 Slack과 시트에 남김', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const next = await run([v9Start, bot(first.reply), user('차량 진입 전에 경비실에 들러 주세요.')], [
    lead({ isUpdate: true, changes: '경비실 방문 요청' }), text('확인했어요.'),
  ], first.state);
  assert.match(next.calls.slack[0], /경비실에 들러 주세요/);
  assert.match(next.calls.sheet[0].note, /경비실에 들러 주세요/);
});

test('종료 시각만 늦추면 기존 시작 시각과 견적 정책을 적용', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply), user('배식 종료 시간을 16시까지로 변경해 주세요.')];
  const expected = await run([user(v9Start.content.replace('12시 시작', '12시부터 16시까지'))], [
    calculate({ items: [MENU(V9_MENU, 400)], region: '용인', startTime: '12:00', endTime: '16:00', sideBanners: [] }), lead(), text('견적이에요.'),
  ]);
  assert.ok(expected.state.cond.costs.추가시간 > 0);
  for (const tools of [[], [calculate({ items: [MENU(V9_MENU, 400)], region: '용인', startTime: '16:00', sideBanners: [] })]]) {
    const next = await run(history, [...tools, lead({ isUpdate: true, serveTime: '12:00~16:00' }), text('변경 요청을 확인했어요.')], first.state);
    assert.equal(next.state.cond.range, '12:00~16:00');
    assert.equal(next.state.cond.costs.추가시간, expected.state.cond.costs.추가시간);
    assert.equal(next.state.cond.sub, expected.state.cond.sub);
    assert.match(next.calls.slack[0], /배식 시간: 12:00~15:00 → 12:00~16:00/);
    assert.match(next.calls.sheet[0].note, /배식 시간: 12:00~15:00 → 12:00~16:00/);
    assert.match(next.reply, /추가 시간/);
    assert.match(next.reply, /배식[^\n]*12:00~16:00/);
    const shorten = await run([...history, bot(next.reply), user('종료 시각을 15시로 앞당겨 주세요.')], [
      lead({ isUpdate: true }), text('변경 요청을 확인했어요.'),
    ], next.state);
    assert.equal(shorten.state.cond.range, '12:00~15:00');
    assert.equal(shorten.state.cond.costs.추가시간, undefined);
    assert.equal(shorten.state.cond.sub, first.state.cond.sub);
  }
});

test('v9: 제공 개수 변경을 거친 뒤 배식 전·후 범위를 서버가 명세에 기록', async () => {
  const first = user('용인 미니붕어빵 300인분, 12월 24일 12시 시작, 전기 있어요. ' + PHONE);
  const quote = (startTime) => calculate({ region: '용인', startTime, items: [MENU('미니붕어빵(5ea)', 300)] });
  const initial = await run([first], [quote('12:00'), lead(), text('견적이에요.')]);
  const history = [first, bot(initial.reply), user('미니붕어빵은 1인분당 3개씩으로 변경해 주세요.')];
  const portion = await run(history, [quote('12:00'), lead({ isUpdate: true }), text('수정한 견적이에요.')], initial.state);
  const changed = await run([...history, bot(portion.reply), user('배식 시작을 15시로 변경해 주세요.')],
    [quote('15:00'), lead({ isUpdate: true, changes: '배식 시간: 12:00~15:00 → 15:00~18:00' }), text('배식 15:00~18:00 예정이에요.')], portion.state);
  assert.match(changed.calls.slack[0], /바뀐 내용: 배식 시간: 12:00~15:00 → 15:00~18:00/);
  assert.match(changed.calls.sheet[0].note, /배식 시간: 12:00~15:00 → 15:00~18:00/);
  assert.match(changed.tools.find((t) => t.name === 'submit_lead').input.changes, /12:00~15:00 → 15:00~18:00/);
  assert.equal(changed.state.snap.time, '15:00~18:00');
  assert.equal(changed.state.cond.items[0].unitPrice, 2100);
});

test('v9: 142만 원 무료 현수막은 실제 선택만 좌측부터 알림에 반영', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply), user('좌측 맞춤 현수막을 추가하면 얼마예요?')];
  const info = await run(history, [v9Coffee(400, ['좌']), lead({ isUpdate: true, changes: '좌측 추가' }), text('추가 비용은 없어요.')], first.state);
  assert.equal(info.calls.slack.length, 0);
  assert.equal(info.calls.sheet.length, 0);
  assert.deepEqual(sameState(info.state), sameState(first.state));
  history.push(bot(info.reply), user('좌측 맞춤 현수막을 추가해 주세요.'));
  const left = await run(history, [v9Coffee(400, ['좌']), text('좌측 맞춤 견적이에요.')], info.state);
  assert.equal(left.calls.slack.length, 1);
  assert.equal(left.calls.sheet.length, 1);
  assert.match(left.calls.slack[0], /바뀐 내용: 현수막:[^\n]*좌측 따로 제작/);
  for (const detail of [left.reply, left.calls.slack[0], left.calls.sheet[0].quote]) {
    assert.match(detail, /현수막 따로 제작 1장[^\n]*무료\(0원\)/);
    assert.match(detail, /합계 1,420,000원/);
  }
  assert.equal(left.tools.find((t) => t.name === 'submit_lead').fields.computed.bannerFree, true);
  history.push(bot(left.reply), user('우측도 맞춤 현수막으로 추가해 주세요.'));
  const both = await run(history, [v9Coffee(400, ['좌', '우']), text('양쪽 맞춤 견적이에요.')], left.state);
  assert.equal(both.calls.slack.length, 1);
  assert.match(both.calls.slack[0], /현수막 따로 제작 2장[^\n]*무료\(0원\)/);
  const repeat = await run([...history, bot(both.reply), user('좌우 모두 맞춤 현수막으로 넣어 주세요.')],
    [v9Coffee(400, ['우', '좌']), lead({ isUpdate: true, changes: '좌우 맞춤으로 변경' }), text('확인했어요.')], both.state);
  assert.equal(repeat.calls.slack.length + repeat.calls.sheet.length, 0);
  const removed = await run([...history, bot(both.reply), user('좌우 맞춤 현수막은 모두 빼 주세요.')],
    [v9Coffee(400), text('기본 현수막으로 변경 요청을 확인했어요.')], both.state);
  assert.match(removed.calls.slack[0], /바뀐 내용: 현수막:[^\n]*좌·우 기본 디자인/);
  assert.match(removed.calls.sheet[0].note, /현수막:[^\n]*좌·우 기본 디자인/);
  assert.deepEqual(removed.tools.find((t) => t.name === 'submit_lead').fields.consultation.sides, []);
  assert.doesNotMatch(removed.reply, /현수막 따로 제작/);
  assert.match(removed.reply, /합계 1,420,000원/);
});

test('v9: 300잔 진행 의사는 한 번 전달하고 앞선 400→300 변경을 되풀이하지 않음', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply), user('커피를 300잔으로 줄여 주세요.')];
  const change = await run(history, [v9Coffee(300), lead({ isUpdate: true, changes: '커피 수량: 400잔 → 300잔' }), text('수정한 견적이에요.')], first.state);
  assert.match(change.calls.slack[0], /400잔 → 300잔/);
  assert.match(change.calls.sheet[0].note, /400잔 → 300잔/);
  const boardQuantity = change.tools.find((t) => t.name === 'submit_lead').fields.computed;
  assert.equal(boardQuantity.items[0].servings, 300);
  assert.match(change.reply, /× 300잔/);
  assert.ok(change.reply.includes(won(boardQuantity.subtotal)));
  history.push(bot(change.reply), user('간편세트 커피 300잔으로 진행해 주세요.'));
  const stale = lead({ isUpdate: true, changes: '커피 수량: 400잔 → 300잔', note: '수량: 400잔 → 300잔' });
  const proceed = await run(history, [stale, text('진행 요청을 확인했어요.')], change.state);
  assert.equal(proceed.calls.slack.length, 1);
  assert.match(proceed.calls.slack[0], /진행 의사/);
  assert.match(proceed.calls.sheet[0].note, /진행 의사/);
  assert.doesNotMatch([proceed.calls.slack[0], proceed.calls.sheet[0].note].join('\n'), /400잔\s*→\s*300잔|바뀐 내용/);
  const again = await run([...history, bot(proceed.reply), user('같은 300잔 조건으로 진행 부탁드려요.')], [stale, text('확인했어요.')], proceed.state);
  assert.equal(again.calls.slack.length + again.calls.sheet.length, 0);
  assert.doesNotMatch(again.reply, /✅/);
});

test('v9: 재계산 없이 이미 안내한 상세를 다시 표시할 때 공급가액·VAT·예상 견적 표기 유지', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const again = await run([v9Start, bot(first.reply), user('기존 견적을 다시 보여 주세요.')],
    [text('- 간편세트 400잔\n**합계 1,420,000원**')], first.state);
  assert.equal(again.tools.length, 0);
  assert.equal(again.calls.slack.length + again.calls.sheet.length, 0);
  assert.match(again.reply, /간편세트\(커피음료 4종\) 3,300원 × 400잔 — 1,320,000원/);
  assert.match(again.reply, /\*\*합계 1,420,000원\*\* \(공급가액 · 확정 전 예상 금액\)\n※ 부가세 별도\(10%\)예요\./);   // 12-16: 합계 줄에 부가세 표기 없음, 아래 줄에 안내
});

test('v9: 같은 금액의 변경 전송 실패 시 성공 상태를 유지하고 다음 턴에 한 번 재시도', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const history = [v9Start, bot(first.reply), user('왼쪽에 맞춤 현수막을 추가해 주세요.')];
  const failed = await run(history, [v9Coffee(400, ['좌']), text('현수막 변경을 확인했어요.')], first.state, { slackOK: false });
  assert.equal(failed.calls.slack.length, 1);
  assert.match(failed.reply, /변경 요청 접수 완료/);
  assert.doesNotMatch(failed.reply, /변경 요청 전달 완료/);
  assert.deepEqual(failed.state.snap, first.state.snap);
  history.push(bot(failed.reply), user('앞서 요청한 변경의 전달을 다시 확인해 주세요.'));
  const retry = await run(history, [text('확인했어요.')], failed.state);
  assert.equal(retry.calls.slack.length, 1);
  assert.match(retry.calls.slack[0], /현수막 따로 제작 1장[^\n]*무료\(0원\)/);
  assert.notDeepEqual(retry.state.snap, failed.state.snap);
  const repeat = await run([...history, bot(retry.reply), user('왼쪽 맞춤 현수막으로 해 주세요.')],
    [v9Coffee(400, ['좌']), lead({ isUpdate: true, changes: '현수막 변경' }), text('확인했어요.')], retry.state);
  assert.equal(repeat.calls.slack.length + repeat.calls.sheet.length, 0);
});

test('v9: 배식 종료를 직접 정한 뒤 제공 개수만 수정해도 전체 시간과 추가 시간료 유지', async () => {
  const first = user('용인 미니붕어빵 300인분, 12월 24일 12시부터 16시까지, 전기 있어요. ' + PHONE);
  const items = [MENU('미니붕어빵(5ea)', 300)];
  const quote = (input) => calculate({ items, region: '용인', startTime: '12:00', ...input });
  const initial = await run([first], [quote({ endTime: '16:00' }), lead(), text('견적이에요.')]);
  const next = await run([first, bot(initial.reply), user('1인분에 3개씩으로 바꿔 주세요.')], [quote({}), lead({ isUpdate: true }), text('수정한 견적이에요.')], initial.state);
  assert.equal(next.state.cond.range, '12:00~16:00');
  assert.equal(next.state.cond.costs.추가시간, initial.state.cond.costs.추가시간);
  assert.match(next.calls.slack[0], /날짜·시간:[^\n]*12:00~16:00/);
  assert.doesNotMatch(next.calls.slack[0], /배식 시간: .* → /);
});

test('v9: 같은 턴의 최종 계산이 최소 미달이면 앞선 가격을 담당자 견적에 싣지 않음', async () => {
  const start = user('미니붕어빵은 1인분에 3개씩 주세요. 용인에서 250인분, 12월 24일 12시, 전기 있어요. ' + PHONE);
  const quote = (n) => calculate({ items: [MENU('미니붕어빵(5ea)', n)], region: '용인', startTime: '12:00' });
  const turn = await run([start], [quote(300), quote(250), lead({ quote: '730,000원' }), text('250인분은 75,000원이 부족해요.')]);
  assert.match(turn.reply, /75,000원/);
  assert.doesNotMatch([turn.calls.slack[0], turn.calls.sheet[0].quote].join('\n'), /730,000원|× 300인분/);
  const logged = turn.tools.find((t) => t.name === 'submit_lead');
  assert.equal(logged.fields.computed.status, 'below_minimum');
});

test('#113 v10 TC-04b 재현: 비교 계산이 실패한 뒤 "이 견적으로 진행"은 확인 없이 이전 견적으로 진행 전달하지 않음', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const ask = [v9Start, bot(first.reply), user('프리미엄세트 300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(ask, [calculate({ items: [MENU('없는메뉴세트', 300)], region: '용인', startTime: '12:00' }), text('프리미엄세트는 메뉴판에서 확인이 필요해요. 어떤 메뉴를 말씀하신 건지 알려 주시겠어요?')], first.state);
  assert.equal(cmp.calls.slack.length + cmp.calls.sheet.length, 0, '실패한 비교는 전달 안 함');
  const h = [...ask, bot(cmp.reply), user('이 견적으로 진행해 주세요.')];
  for (const script of [[v9Coffee(400), lead({ isUpdate: true }), text('기존 400잔 견적으로 진행할게요.')], [lead({ isUpdate: true, note: '진행 의사' }), text('진행할게요.')], [text('네, 진행할게요.')]]) {
    const go = await run(h, script, cmp.state);
    assert.equal(go.calls.slack.length + go.calls.sheet.length, 0, '손님이 어느 견적인지 확인하기 전에는 진행 전달 0건: ' + (go.calls.slack[0] || '').slice(0, 300));
    assert.match(go.reply, /메뉴와 수량을 한 번 더/);
  }
  // 확인 질문 뒤 손님이 메뉴·수량을 말하고 그대로 계산되면 한 번 전달
  const hold = await run(h, [text('진행할게요.')], cmp.state);
  const h2 = [...h, bot(hold.reply), user('간편세트 커피 300잔으로 진행해 주세요.')];
  const ok = await run(h2, [v9Coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')], hold.state);
  assert.equal(ok.calls.slack.length, 1);
  assert.match(ok.calls.slack[0], /300잔/);
  assert.match(ok.calls.slack[0], /1,090,000/);
});

test('#113 v10 실제 수신 TC-04b 재현: 비교 요청에 모델이 계산 없이 되묻기만 한 뒤 "이 견적으로 진행"도 이전 견적으로 전달하지 않음', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const ask = [v9Start, bot(first.reply), user('300잔에 프리미엄세트 50잔도 섞어서 계산한 견적도 보여주세요.')];
  const cmp = await run(ask, [text('프리미엄세트는 메뉴판에 없는 이름이에요. 어떤 세트를 말씀하신 건지 알려 주시겠어요?')], first.state);
  assert.equal(cmp.calls.slack.length + cmp.calls.sheet.length, 0, '비교 질문 턴은 전달 안 함');
  const h = [...ask, bot(cmp.reply), user('이 견적으로 진행해 주세요.')];
  for (const script of [[v9Coffee(400), lead({ isUpdate: true }), text('기존 400잔 견적으로 진행할게요.')], [lead({ isUpdate: true, note: '진행 의사' }), text('진행할게요.')], [text('네, 진행할게요.')]]) {
    const go = await run(h, script, cmp.state);
    assert.equal(go.calls.slack.length + go.calls.sheet.length, 0, '계산 안 된 비교 뒤 진행 전달 0건: ' + (go.calls.slack[0] || '').slice(0, 300));
    assert.match(go.reply, /메뉴와 수량을 한 번 더/);
  }
  const hold = await run(h, [text('진행할게요.')], cmp.state);
  const h2 = [...h, bot(hold.reply), user('간편세트 커피 300잔으로 진행해 주세요.')];
  const ok = await run(h2, [v9Coffee(300), lead({ isUpdate: true }), text('300잔으로 진행할게요.')], hold.state);
  assert.equal(ok.calls.slack.length, 1);
  assert.match(ok.calls.slack[0], /300잔/);
  assert.match(ok.calls.slack[0], /1,090,000/);
});

test('12-16 사용자 확정: 손님 합계 줄에는 부가세 별도 표기 없음, 아래 줄에 한 번만 안내. 담당자 명세·간편견적 하단 안내는 그대로', () => {
  const { quoteSpec } = require('../src/notification/quote-spec.js');
  const { withQuoteDetails } = require('../src/chat/quote-reply.js');
  const q = { status: 'ok', items: [{ name: '베이직세트(커피음료 7종)', servings: 200, unitPrice: 3500, amount: 700000 }], costs: { 출장비: 100000 }, subtotal: 800000, region: '강남구', regionGroup: '서울·경기남부', trucks: 1, _input: {} };
  const cust = quoteSpec(q, { customer: true }).at(-1);
  assert.match(cust, /^\*\*합계 800,000원\*\* \(공급가액 · 확정 전 예상 금액\)\n※ 부가세 별도\(10%\)예요\.$/);
  assert.doesNotMatch(cust.split('\n')[0], /부가세|VAT/);
  assert.doesNotMatch(quoteSpec(q, { customer: true, english: true }).at(-1).split('\n')[0], /VAT/);
  assert.match(quoteSpec(q).at(-1), /합계 800,000원\(부가세 별도\) · 부가세 포함 880,000원/);   // 담당자용 그대로
  // 모델이 앞 답의 ※ 줄까지 베껴 써도 한 번만
  const out = withQuoteDetails('견적 드려요.\n**합계 800,000원** (공급가액 · 확정 전 예상 금액)\n※ 부가세 별도(10%)예요.\n\n진행하실까요?', [q], false, '');
  assert.equal(out.match(/※ 부가세 별도/g).length, 1);
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /<span class="lab">예상 금액<\/span>/);
  assert.match(html, /const note=`부가세 별도 \(세금계산서 발행 가능\)/);
});

test('12-16 #327 검수: 영문 여러 장소 예상 견적도 합계 줄에 VAT 표기 없이 아래 줄로', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'chat', 'multi-site-flow.js'), 'utf8');
  assert.doesNotMatch(src, /KRW\*\* \(VAT|KRW \(VAT excluded\)\*\*/);
  assert.match(src, /※ VAT \(10%\) is not included\./);
});

// 12-16 출시 전 수정(V2 연구 지적): 화면이 돌려준 직전 견적 금액 칸은 서버 봉인(cseal)이 맞을 때만 씀
const { sealChatState, openChatState } = require('../src/chat/state-trust.js');
const tamper = (state) => {
  const s = JSON.parse(JSON.stringify(state));
  const c = s.cond;
  c.items[0].unitPrice = 100; c.items[0].amount = 100 * c.items[0].servings;   // 모양·산술 검사는 통과하게 맞춤
  c.sub = c.items.reduce((a, i) => a + i.amount, 0) + Object.values(c.costs || {}).reduce((a, v) => a + v, 0);
  return s;
};

test('12-16 무결성: 서버가 준 직전 견적은 그대로 열리고, 단가·합계를 고치거나 다른 상담 id·봉인 없음이면 금액 칸만 버림(조건 칸은 유지)', () => {
  const cond = { power: 'yes', sides: ['좌'], start: '14:00', items: [{ name: '베이직세트(커피음료 7종)', unitPrice: 3500, servings: 200, amount: 700000 }], costs: { 출장비: 100000 }, sub: 800000, rg: '서울·경기남부', region: '강남구', trucks: 1 };
  const sealed = sealChatState({ type: 'catering', cond }, 'sid-a');
  assert.ok(sealed.cseal);
  assert.deepEqual(openChatState(sealed, 'sid-a').cond, cond);
  assert.equal(openChatState(sealed, 'sid-a').condUnverified, undefined);
  for (const bad of [tamper(sealed), { ...sealed, cseal: undefined }, sealed]) {
    const opened = openChatState(bad, bad === sealed ? 'sid-b' : 'sid-a');
    assert.equal(opened.cond.items, undefined); assert.equal(opened.cond.sub, undefined); assert.equal(opened.cond.costs, undefined);
    assert.equal(opened.cond.power, 'yes'); assert.deepEqual(opened.cond.sides, ['좌']); assert.equal(opened.cond.start, '14:00');
    assert.equal(opened.condUnverified, true);
    assert.equal(opened.cseal, undefined);
  }
  // 금액 칸이 없는 상태(조건만)는 봉인 없이도 그대로
  assert.deepEqual(openChatState({ cond: { power: 'no' } }, 'sid-a').cond, { power: 'no' });
});

test('12-16 무결성: 계산 없는 추가 정보 턴 — 정상 상태는 직전 견적 금액을 담당자 기록에 그대로, 조작된 상태는 조작 금액을 확정 금액으로 접수하지 않음', async () => {
  const first = await run([initial], [calculate(), lead(), text('견적을 정리했어요.')]);
  assert.ok(first.state.cseal, '응답 상태에 금액 봉인');
  const sub = first.state.cond.sub;
  const ask = user('이메일은 test@example.com 으로 보내 주세요');
  const honest = await run([initial, bot(first.reply), ask], [lead({ isUpdate: true, email: 'test@example.com' }), text('이메일로 보내 드릴게요.')], first.state);
  assert.equal(honest.calls.slack.length, 1);
  assert.match(honest.calls.slack[0], new RegExp(won(sub)));                   // 정상 재접수·추가 정보: 기존 금액 유지
  const forged = tamper(first.state);
  const bad = await run([initial, bot(first.reply), ask], [lead({ isUpdate: true, email: 'test@example.com' }), text('이메일로 보내 드릴게요.')], forged);
  const all = JSON.stringify([bad.calls.slack, bad.calls.sheet, bad.calls.board]);
  assert.ok(!all.includes(won(forged.cond.sub)), '조작 합계가 담당자 알림·시트·보드에 없음');
  assert.ok(!all.includes('100원 × 200'), '조작 단가 없음');
  assert.equal(bad.calls.slack.length, 1, '접수 자체는 그대로 전달(금액만 빠짐)');
});

test('12-16 무결성: 변경 요청(재계산 있음)·비교 견적은 이번 서버 계산으로 접수 — 조작된 직전 견적과 무관', async () => {
  const first = await run([initial], [calculate(), lead(), text('견적을 정리했어요.')]);
  const forged = tamper(first.state);
  const change = await run([initial, bot(first.reply), user('300잔으로 바꿔 주세요')],
    [calculate({ items: [MENU(BASIC, 300)] }), lead({ isUpdate: true, changes: '200잔 → 300잔' }), text('바꾼 견적이에요.')], forged);
  const q = change.tools.find((t) => t.name === 'calculate_quote');
  assert.match(change.calls.slack[0], new RegExp(won(q.subtotal)));
  assert.ok(!JSON.stringify(change.calls).includes(won(forged.cond.sub)));
  assert.ok(change.state.cseal, '새 서버 계산은 다시 봉인');
  const now = Date.now; Date.now = () => Date.UTC(2026, 11, 3, 3);   // run()과 같은 시각에서 열기(봉인 유효 기간 7일)
  try { assert.deepEqual(openChatState(change.state, 'test-184-details').cond.items.map((i) => i.servings), [300]); } finally { Date.now = now; }
});

test('v11 C: 한 턴에 두 구성을 비교한 뒤 "간편세트로 진행"이면 간편으로 전달(마지막 계산인 베이직이 아님), 이름이 없으면 확인 질문', async () => {
  const start = user('용인에서 간편세트 커피 300잔, 12월 24일 12시~15시, 전기 가능해요. ' + PHONE);
  const cs = (name) => calculate({ items: [MENU(name, 300)], region: '용인', startTime: '12:00' });
  const first = await run([start], [cs(V9_MENU), lead(), text('예상 견적이에요.')]);
  const h = [start, bot(first.reply), user('두 세트 비교해주세요.')];
  const cmp = await run(h, [cs(V9_MENU), cs('베이직세트(커피음료 7종)'), text('두 구성 비교예요.')], first.state);
  assert.match(cmp.reply, /1,090,000/); assert.match(cmp.reply, /1,150,000/);
  const go = await run([...h, bot(cmp.reply), user('간편세트로 진행할게요.')], [lead({ isUpdate: true }), text('진행할게요.')], cmp.state);
  assert.equal(go.calls.slack.length, 1);
  assert.match(go.calls.slack[0], /간편세트/);
  assert.doesNotMatch(go.calls.slack[0], /베이직세트/);
  assert.equal(go.tools.find((t) => t.name === 'submit_lead').fields.computed.subtotal, 1090000);
  const vague = await run([...h, bot(cmp.reply), user('그걸로 진행해 주세요.')], [lead({ isUpdate: true }), text('진행할게요.')], cmp.state);
  assert.equal(vague.calls.slack.length + vague.calls.sheet.length, 0, '어느 구성인지 모르면 전달하지 않음');
});
// G1 시험 본문(quote-detail.test.js 끝에 붙임)
test('G1(재검수 6차): 스위치 꺼짐 옛 경로 — 비교 봉인 뒤 "그 견적으로 진행해 주세요"(모델 계산 없음)는 봉인 300잔으로 전달, 모델이 봉인과 다른 400잔으로 계산하면 c5e892a 동작 그대로', async () => {
  const first = await run([v9Start], [v9Coffee(400), lead(), text('예상 견적이에요.')]);
  const h = [v9Start, bot(first.reply), user('300잔으로 계산한 견적도 보여주세요.')];
  const cmp = await run(h, [v9Coffee(300), lead({ isUpdate: true }), text('300잔 견적이에요.')], first.state);
  assert.ok(cmp.state.cmp && cmp.state.cmp.seal);
  for (const said of ['그 견적으로 진행해 주세요.']) {
    const go = await run([...h, bot(cmp.reply), user(said)], [text('네, 진행할게요.')], cmp.state);
    assert.equal(go.calls.slack.length, 1, said + ' — 봉인 견적으로 한 번 전달');
    assert.match(go.calls.slack[0], /메뉴\/인분: [^\n]*300잔/, said);
  }
  const other = await run([...h, bot(cmp.reply), user('이 견적으로 진행해 주세요.')], [v9Coffee(400), lead({ isUpdate: true }), text('진행할게요.')], cmp.state);
  assert.equal(other.calls.slack.length, 1, 'c5e892a: 모델 계산(400잔)으로 한 번 전달');
  assert.match(other.calls.slack[0], /메뉴\/인분: [^\n]*400잔/);
  assert.doesNotMatch(other.reply || '', /메뉴와 수량을 한 번 더/, '옛 경로는 확인 질문으로 바뀌지 않음');
});
