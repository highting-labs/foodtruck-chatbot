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
const tool = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: name, name, input }] });
const text = (value) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: value }] });
const calculate = (input = {}) => tool('calculate_quote', { items: [MENU(BASIC, 200)], region: '부산 중구', startTime: '14:00', eventDate: '2026-12-24', powerAvailable: true, ...input });
const lead = (input = {}) => tool('submit_lead', { contactName: '미기재', phone: PHONE, ...input });
const won = (value) => Math.round(value).toLocaleString('ko-KR') + '원';

async function run(messages, script, state, { slackOK = true } = {}) {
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
    if (url.includes('/rpc/chat_log_add')) { calls.board.push(body); return json({}); }
    if (url === 'https://slack.test/lead') { calls.slack.push(body.text); return json({}, slackOK ? 200 : 500); }
    if (url === 'https://sheet.test/lead') { calls.sheet.push(body); return json({}); }
    throw new Error('예상하지 않은 외부 호출: ' + url);
  };
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try { await handler({ method: 'POST', headers: {}, body: { messages, state, sessionId: 'test-184-details', page: 'test' } }, res); }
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
  assert.deepEqual(inquiry.state, quoted.state);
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
