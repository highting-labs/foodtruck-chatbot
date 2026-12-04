const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  ANTHROPIC_API_KEY: 'test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'test', CHAT_LOG_KEY: 'test', RL_OFF: '1',
  LEAD_SMS_ENABLED: 'false', SLACK_WEBHOOK_LEAD: 'https://slack.test/lead', SHEET_WEBHOOK_URL: 'https://sheet.test/lead',
  SLACK_WEBHOOK_QUOTE: 'https://slack.test/quote',
});

const handler = require('../api/chat.js');
const snapshot = require('../src/menu/menu-snapshot.json');
const busanFee = 432123;   // 가상 보드 응답 값. 저장소 사본의 값과 다름을 검증한다.
const rows = snapshot.rows.filter((r) => r.name !== '강원도권').map((r) => {
  const fees = { '경상남도권': busanFee, '전라북도권': -1, '전라남도권': null, '제주·섬지역권': 567890 };
  return r.category === '출장비' && Object.hasOwn(fees, r.name) ? { ...r, unit_price: fees[r.name] } : r;
});
const modelText = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
const user = (content) => ({ role: 'user', content });
const won = (n) => n.toLocaleString('ko-KR') + '원';

async function run(t, messages, { state, script = [modelText('담당자에게 문의해 주세요.')] } = {}) {
  const calls = { model: [], logs: [], leads: [] };
  const json = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.startsWith('https://sb.test/rest/v1/site_menus?')) return json(rows);
    if (url === 'https://api.anthropic.com/v1/messages') {
      calls.model.push(body);
      assert.ok(script.length);
      const next = script.shift();
      return json(typeof next === 'function' ? next(body) : next);
    }
    if (url === 'https://sb.test/rest/v1/rpc/chat_log_add') { calls.logs.push(body); return json({}); }
    if (url === 'https://slack.test/lead' || url === 'https://sheet.test/lead') { calls.leads.push(body); return json({}); }
    throw new Error(`예상하지 않은 외부 호출: ${url}`);
  });
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  await handler({ method: 'POST', headers: {}, body: { messages, state, page: 'test', sessionId: 'test-travel-buffet' } }, res);
  assert.equal(res.code, 200);
  return { ...res.body, calls };
}

test('전국 출장비는 전 권역을 한 답에 표시하고 보드 금액이 유효한 경우에만 숫자를 안내', async (t) => {
  const r = await run(t, [user('전국 출장비를 권역별로 전부 알려 주세요')]);
  for (const row of snapshot.rows.filter((r) => r.category === '출장비')) {
    const line = r.reply.split('\n').find((l) => l.includes(row.name));
    assert.ok(line, row.name);
    const live = rows.find((x) => x.category === '출장비' && x.name === row.name);
    if (live?.unit_price >= 0 && live.unit_price !== null && !row.name.includes('제주')) assert.ok(line.includes(won(live.unit_price)), line);
    else { assert.match(line, /담당자.*확인/); assert.doesNotMatch(line, /\d+원/); }
  }
  assert.match(r.reply, /차량 1대/);
  assert.equal(r.calls.model.length, 0);
  assert.equal(r.calls.leads.length, 0);
});

test('부산과 지방 행사에는 해당 권역의 보드 금액만 안내', async (t) => {
  for (const [place, group] of [['부산 중구', '경상남도권'], ['울산', '경상남도권'], ['대구', '경상북도권']]) {
    await t.test(place, async (st) => {
      const r = await run(st, [user(`${place} 행사 출장비는 얼마인가요?`)]);
      assert.ok(r.reply.includes(group));
      assert.ok(r.reply.includes(won(rows.find((x) => x.name === group).unit_price)));
      assert.doesNotMatch(r.reply, /서울·경기남부|연락처|메뉴.*인분/);
      assert.equal(r.calls.model.length, 0);
    });
  }
});

test('제주·섬은 다른 권역 키워드와 섞여도 별도 확인, 금액이 비어 있는 내륙 권역도 별도 확인', async (t) => {
  for (const [message, group] of [['제주 출장비 알려 주세요', '제주·섬지역권'], ['목포 인근 섬 행사 출장비는요?', '제주·섬지역권'], ['강릉 출장비 얼마예요?', '강원도권']]) {
    await t.test(message, async (st) => {
      const r = await run(st, [user(message)]);
      assert.ok(r.reply.includes(group));
      assert.match(r.reply, /담당자.*확인/);
      assert.doesNotMatch(r.reply, /\d[\d,]*원/);
    });
  }
});

test('출장뷔페 구성 질문: 신규 메뉴판(12-04) 두 구성·밥·국·메인·반찬·추천 구성표를 한 번에, 가격은 보드 값, 예전 2만 원 구성 없음', async (t) => {
  const r = await run(t, [user('출장뷔페 구성과 고를 수 있는 메뉴를 한 번에 알려 주세요')]);
  for (const item of ['메인 1개', '메인 2개', '반찬 3개', '200인분 이상', '흑미', '백미', '잡곡밥',
    '미역국', '콩나물국', '장국', '순두부국', '우거지 된장국', '유부장국', '육개장', '뭇국',
    '닭갈비', '제육볶음', '돈까스', '찜닭(간장/양념)', '함박스테이크', '오삼불고기', '미니돈까스', '동그랑땡', '가라아게', '감자튀김(맛감자)', '간장불고기', '미니떡갈비',
    '김치', '어묵볶음', '콩나물무침', '멸치볶음', '무말랭이', '무생채', '계란말이', '양배추 샐러드', '오이무침', '오징어젓갈', '군만두', '짜장', '단무지',
    '메인 1개 1번', '메인 2개 4번']) assert.ok(r.reply.includes(item), item);
  assert.match(r.reply, /메인 1개 구성 10,000원 · 메인 2개 구성 15,000원/);   // 보드 메뉴판 "뷔페 하·우" 값
  assert.doesNotMatch(r.reply, /반찬 4개|메인 3개|제철과일|20,000원|\*\*스\*\*|김치콩나물국|돼지두루치기|담당자가 확인해 드려요\.$/);
  assert.doesNotMatch(r.reply, /연락처|몇 인분|\?/);
  assert.equal(r.calls.model.length, 0);
  assert.equal(r.calls.logs.length, 1);
});

test('출장뷔페 가격: 보드 메뉴판 값을 그대로(코드에 가격 없음), 메뉴판에 뷔페 줄이 없으면 담당자 확인', () => {
  const { cateringInfo } = require('../src/chat/catering-info.js');
  const changed = cateringInfo({ text: '출장뷔페 구성 알려 주세요', travel: {}, menus: [{ name: '뷔페 하', price: 11000 }, { name: '뷔페 우', price: 16000 }] });
  assert.match(changed.reply, /메인 1개 구성 11,000원 · 메인 2개 구성 16,000원/);
  const none = cateringInfo({ text: '출장뷔페 구성 알려 주세요', travel: {}, menus: [] });
  assert.match(none.reply, /출장뷔페 금액은 담당자가 확인해 드려요\./);
  assert.doesNotMatch(none.reply, /\d[\d,]*원/);
});

test('메뉴·수량을 명시한 견적은 기존 모델 도구 흐름으로 보냄', async (t) => {
  const quote = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: '부산', startTime: '14:00', powerAvailable: true };
  const result = { content: [{ type: 'tool_use', id: 'quote-test', name: 'calculate_quote', input: quote }], stop_reason: 'tool_use' };
  const r = await run(t, [user('부산에서 베이직세트 200잔 견적을 출장비 포함해서 내 주세요')], { script: [result, modelText('기존 견적 흐름을 이어갈게요.')] });
  assert.equal(r.calls.model.length, 2);
  assert.ok(r.calls.model[0].tools.some((tool) => tool.name === 'calculate_quote'));
  const logged = r.calls.logs[0].p_rows.find((row) => row.role === 'assistant');
  assert.equal(logged.meta.tools.find((tool) => tool.name === 'calculate_quote').costs.출장비, busanFee);
  assert.match(r.reply, /기존 견적 흐름/);
});

test('렌탈 상담 중 출장비를 물으면 기존 렌탈 도구와 안내를 유지', async (t) => {
  const r = await run(t, [user('부산 출장비는 얼마인가요?')], { state: { type: 'rental_event' }, script: [modelText('렌탈 출장비는 담당자가 확인해 드려요.')] });
  assert.equal(r.state.type, 'rental_event');
  assert.ok(r.calls.model[0].tools.some((tool) => tool.name === 'note_inquiry'));
  assert.match(r.reply, /렌탈 출장비는 담당자가 확인/);
  assert.ok(!r.reply.includes(won(busanFee)));
});

test('같은 행사 주소의 출장비 안내·계산·Slack 명세가 같은 권역과 값을 사용', async (t) => {
  for (const [place, group] of [['부산 중구', '경상남도권'], ['부산광역시중구', '경상남도권'], ['부산 강서구', '경상남도권'], ['인천 중구', '경기북부·외곽'],
    ['대구 중구', '경상북도권'], ['목포 인근 섬', '제주·섬지역권'], ['제주 서귀포', '제주·섬지역권'], ['강릉', '강원도권']]) {
    await t.test(place, async (st) => {
      const guide = await run(st, [user(`${place} 행사 출장비는 얼마예요?`)]);
      assert.ok(guide.reply.includes(group), guide.reply);
      const pending = group === '제주·섬지역권' || group === '강원도권';
      const fee = pending ? 0 : rows.find((row) => row.name === group).unit_price;
      const phone = '010-0000-0199';
      const calculate = { items: [{ name: '베이직세트(커피음료 7종)', servings: 200 }], region: place, startTime: '14:00', powerAvailable: true };
      const tool = (name, input) => ({ content: [{ type: 'tool_use', id: name, name, input }], stop_reason: 'tool_use' });
      const quote = await run(st, [user(`${place} 행사, 베이직세트 200잔 견적, 14시 시작, 전기 있어요. ${phone}`)], {
        script: [tool('calculate_quote', calculate), tool('submit_lead', { contactName: '미기재', phone, region: place }), (req) => {
          const results = req.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []);
          const value = JSON.parse(results.find((r) => r.type === 'tool_result' && r.tool_use_id === 'calculate_quote').content);
          assert.equal(value.regionGroup, group);
          assert.equal(value.costs.출장비, fee);
          assert.equal(Boolean(value.travelPending), pending);
          const modelFee = pending ? 0 : place === '부산 중구' ? rows.find((row) => row.name === '서울·경기남부').unit_price : fee;
          return modelText(`${value.summaryLine}\n출장비(${place}) — ${won(modelFee)}`);
        }],
      });
      const notice = quote.calls.leads.find((call) => call.text)?.text;
      assert.equal(quote.state.cond.rg, group);
      assert.ok(notice.includes(`출장비(${group})`), notice);
      if (pending) {
        assert.match(guide.reply, /별도 문의/);
        assert.match(quote.reply, /출장비.*별도/);
        assert.match(notice, /출장비\([^\n]+\): 별도 확인.*미포함/);
        assert.doesNotMatch(notice, /출장비\([^\n]+\): 0원/);
      } else {
        assert.ok(guide.reply.includes(won(fee)));
        assert.ok(quote.reply.includes(`출장비(${place}) — ${won(fee)}`));
        assert.ok(notice.includes(`출장비(${group}): ${won(fee)}`));
      }
    });
  }
});

test('두 번째 질문이 출장비 앞 또는 뒤에 있어도 모델 답과 출장비 안내가 함께 나옴', async (t) => {
  const printFee = rows.find((row) => row.category === '기타비용' && row.name.includes('출력물')).unit_price;
  for (const message of ['부산 출장비랑 X배너 가격도 알려주세요', 'X배너 가격이랑 부산 출장비 알려주세요', 'X배너 가격, 부산 출장비 알려주세요', '부산 출장비는요? X배너 가격도 궁금해요.']) {
    await t.test(message, async (st) => {
      const r = await run(st, [user(message)], { script: [modelText(`X배너는 1장당 ${won(printFee)}이에요.`)] });
      assert.equal(r.calls.model.length, 1);
      assert.match(r.reply, /X배너는 1장당/);
      assert.ok(r.reply.includes(`경상남도권** — ${won(busanFee)}`));
      assert.equal(r.calls.leads.length, 0);
    });
  }
});

test('중복되는 구 이름만 있으면 권역이나 금액을 추측하지 않음', async (t) => {
  const r = await run(t, [user('중구 출장비는 얼마예요?')]);
  assert.match(r.reply, /행사 지역의 시·군/);
  assert.doesNotMatch(r.reply, /\d[\d,]*원/);
});

test('도 이름과 시 이름이 함께 있으면 시의 전용 권역(천안·아산)을 씀 — 안내·계산 모두(리뷰 #166)', async (t) => {
  const { resolveRegion } = require('../src/quote/quote-engine.js');
  const travel = Object.fromEntries(rows.filter((r) => r.category === '출장비').map((r) => [r.name, r.unit_price]));
  for (const place of ['충남 천안시', '충청남도 아산시', '충남 천안시 서북구']) assert.equal(resolveRegion(travel, place), '천안·아산');
  for (const [place, group] of [['충남 홍성군', '충청도권'], ['충북 청주', '충청도권'], ['강원도 원주시', '강원도권'], ['충남', '충청도권']]) assert.equal(resolveRegion(travel, place), group);
  const r = await run(t, [user('충남 천안시 행사 출장비는 얼마인가요?')]);
  assert.ok(r.reply.includes('천안·아산'));
  assert.ok(r.reply.includes(won(rows.find((x) => x.name === '천안·아산').unit_price)));
  assert.doesNotMatch(r.reply, /충청도권/);
});

test('경기 광주는 서울·경기남부(12-02 확정), "광주"만·광주광역시는 전라남도권 — 안내·계산 같은 권역', async (t) => {
  const { resolveRegion } = require('../src/quote/quote-engine.js');
  const travel = Object.fromEntries(rows.filter((r) => r.category === '출장비').map((r) => [r.name, r.unit_price]));
  for (const place of ['경기 광주시', '경기도 광주시 오포읍', '경기광주', '광주시 오포읍', '곤지암']) assert.equal(resolveRegion(travel, place), '서울·경기남부');
  for (const place of ['광주', '광주광역시', '전남 광주']) assert.equal(resolveRegion(travel, place), '전라남도권');
  const r = await run(t, [user('경기도 광주시 행사 출장비는 얼마인가요?')]);
  assert.ok(r.reply.includes('서울·경기남부'));
  assert.doesNotMatch(r.reply, /전라남도권/);
});

// ── 6차 사용자 검수 P1-4: "출장비"라는 말이 빠진 후속 질문도 출장비 문맥 유지 ──
test('6차 P1-4: 전국 → 부산 중구 → 충남 천안시 → 경기 광주 오포읍 → "광주광역시는 얼마인가요?" — 출장비라는 말 없이도 같은 권역 판정으로 답함', async (t) => {
  const assistant = (content) => ({ role: 'assistant', content });
  const fee = (g) => { const v = rows.find((x) => x.name === g).unit_price; return v >= 0 && v !== null ? won(v) : null; };
  const msgs = [user('전국 출장비 알려 주세요')];
  const first = await run(t, msgs);
  msgs.push(assistant(first.reply));
  for (const [ask, group, not] of [['부산 중구는요?', '경상남도권'], ['충남 천안시는?', '천안·아산', '충청도권'], ['경기도 광주시 오포읍은 얼마예요?', '서울·경기남부', '전라남도권'], ['광주광역시는 얼마인가요?', '전라남도권', '서울·경기남부']]) {
    msgs.push(user(ask));
    const r = await run(t, msgs);
    assert.ok(r.reply.includes(group), `${ask} → ${r.reply}`);
    if (fee(group)) assert.ok(r.reply.includes(fee(group)), r.reply);
    if (not) assert.doesNotMatch(r.reply, new RegExp(not));
    assert.equal(r.calls.model.length, 0);   // 서버가 보드 출장비로 답함(모델이 문맥 없이 추측하지 않음)
    assert.equal(r.calls.leads.length, 0);
    msgs.push(assistant(r.reply));
  }
  // 실제 보드 사본 기준 금액: 광주광역시 = 전라남도권 300,000원
  const { cateringInfo } = require('../src/chat/catering-info.js');
  const real = Object.fromEntries(snapshot.rows.filter((r) => r.category === '출장비').map((r) => [r.name, r.unit_price]));
  assert.match(cateringInfo({ text: '광주광역시는 얼마인가요?', travel: real, prevBot: msgs[msgs.length - 3].content }).reply, /전라남도권\*\* — 300,000원/);
});

test('6차 P1-4 경계: 직전 답이 출장비 안내가 아니거나 견적 답이면, 또는 지역이 없거나 견적 요청이면 후속 출장비로 보지 않음', () => {
  const { cateringInfo } = require('../src/chat/catering-info.js');
  const travel = Object.fromEntries(rows.filter((r) => r.category === '출장비').map((r) => [r.name, r.unit_price]));
  const travelPrev = '**출장비(차량 1대 기준)**\n- **서울·경기남부** — 100,000원';
  assert.equal(cateringInfo({ text: '광주광역시는 얼마인가요?', travel, prevBot: '간편세트는 4종 음료예요.' }), null);
  assert.equal(cateringInfo({ text: '광주광역시는 얼마인가요?', travel, prevBot: '- 출장비(서울·경기남부) — 100,000원\n**합계 760,000원**' }), null);
  assert.equal(cateringInfo({ text: '감사합니다', travel, prevBot: travelPrev }), null);
  assert.equal(cateringInfo({ text: '광주광역시 간편세트 200잔 견적 내 주세요', travel, prevBot: travelPrev }), null);
  assert.equal(cateringInfo({ text: '광주는요?', travel, prevBot: travelPrev }).mixed, false);
});

test('6차 P2: 출장비와 다른 질문을 함께 받은 답 — 모델이 쓴 출장비 목록은 빼고 보드 출장비 표 한 번만', async (t) => {
  const own = '실내부스는 행사 1건당 1회 비용이에요.\n\n**출장비(차량 1대 기준)**\n- 서울·경기남부: 100,000원\n- 경상남도권: 300,000원\n- 제주·섬지역권: 별도 문의';
  const r = await run(t, [user('전국 출장비 알려 주시고 실내부스 가격도 궁금해요')], { script: [modelText(own)] });
  assert.equal(r.calls.model.length, 1);
  assert.match(r.reply, /실내부스는 행사 1건당 1회/);
  for (const g of ['서울·경기남부', '경상남도권', '제주·섬지역권', '전라남도권']) assert.equal(r.reply.split(g).length - 1, 1, `${g}: ${r.reply}`);
  assert.equal((r.reply.match(/출장비\(차량 1대 기준\)/g) || []).length, 1);
  // 테스터 #173-6 실제 모델 답: "지역별 출장비" 제목, 권역 이름을 줄여 씀("제주·섬지역"), "별도로 안내"
  const real = '실내부스는 행사 1건당 1회 비용이에요.\n\n**지역별 출장비 (차량 1대 기준)**\n- 서울·경기남부: 100,000원\n- 천안·아산: 120,000원\n- 제주·섬지역: 담당자가 별도로 안내해 드려요\n\n실내부스 외에 궁금한 점이 있으면 말씀해 주세요.';
  const r2 = await run(t, [user('전국 출장비 알려 주시고 실내부스 가격도 궁금해요')], { script: [modelText(real)] });
  assert.doesNotMatch(r2.reply, /지역별 출장비|제주·섬지역:|별도로 안내해/);
  assert.equal((r2.reply.match(/출장비\(차량 1대 기준\)/g) || []).length, 1);
  assert.match(r2.reply, /실내부스는 행사 1건당 1회/);
  assert.match(r2.reply, /궁금한 점이 있으면/);
});

test('12-02: explicit province survives missing model calculation and lead region', async (t) => {
  const phone = '010-0000-0199';
  const tool = (name,input) => ({content:[{type:'tool_use',id:name,name,input}],stop_reason:'tool_use'});
  const r = await run(t, [user('행사 지역은 경상남도이고 상세 주소는 미정입니다. 베이직세트 200잔, 14시 시작, 전기 있어요. '+phone)], {
    script:[tool('calculate_quote',{items:[{name:'베이직세트(커피음료 7종)',servings:200}],startTime:'14:00',powerAvailable:true}),
      tool('submit_lead',{contactName:'미기재',phone}),
      modelText('**합계 '+won(700000+busanFee)+'** (확정 전 예상 금액)')]
  });
  assert.equal(r.state.cond.rg,'경상남도권');
  assert.equal(r.state.cond.costs.출장비,busanFee);
  const notice = r.calls.leads.find(call=>call.text)?.text || '';
  assert.match(notice,/지역: 경상남도/);
  assert.ok(notice.includes('출장비(경상남도권): '+won(busanFee)),notice);
  assert.ok(r.reply.includes('출장비(경상남도) — '+won(busanFee)),r.reply);
});

test('12-03: gas restriction is independent of electrical fees, appears in Slack and sheet even when the model omits it', async(t)=>{
  const phone='010-0000-0199';
  const tool=(name,input)=>({content:[{type:'tool_use',id:name,name,input}],stop_reason:'tool_use'});
  const r=await run(t,[user('용인에서 베이직세트 200잔, 14시 시작, 전기 사용 가능해요. 가스 사용 불가능합니다. '+phone)],{
    script:[tool('calculate_quote',{items:[{name:'베이직세트(커피음료 7종)',servings:200}],region:'용인',startTime:'14:00',powerAvailable:true}),
      tool('submit_lead',{contactName:'미기재',phone,region:'용인'}),modelText('**합계 800,000원** (확정 전 예상 금액)')]
  });
  assert.match(r.reply,/전기로만 진행.*메뉴에 제한/);
  const slack=r.calls.leads.find(c=>c.text);
  const sheet=r.calls.leads.find(c=>c.note);
  assert.match(slack.text,/가스 사용 불가.*메뉴·장비/);
  assert.match(sheet.note,/가스 사용 불가/);
  assert.equal(r.state.cond.costs.자가발전기,undefined);
  assert.equal(r.state.snap.gas,'no');
  const r2=await run(t,[user('용인 베이직세트 200잔'),{role:'assistant',content:r.reply},user('가스 사용 가능해요. '+phone)],{state:r.state,script:[modelText('네, 확인했습니다.')]});
  assert.equal(r2.state.snap.gas,'yes');
  assert.match(r2.calls.leads.find(c=>c.text).text,/가스 사용 가능/);
});
