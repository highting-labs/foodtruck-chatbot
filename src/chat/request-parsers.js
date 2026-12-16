// src/chat/request-parsers.js — 손님 말에서 음료 구성·추가 메뉴 찾기, 음료 고르기 화면 데이터
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)
const { BASIC_MENU } = require('../menu/basic-menu.js');
const { CLASSIC_DRINKS } = require('../knowledge/knowledge.js');
const { hoursBetween, serveRange, RULES } = require('../quote/quote-calc.js');

// 메뉴판에 없는 가짓수의 커피 구성 요청(5종·6종 등)을 손님 글에서 찾음 — 견적은 가까운 세트로 임시 계산하므로, 손님이 실제로 원한 구성을 담당자 알림·기록에 빠짐없이 남기려고(이슈 #87)
// 반환: { count, names(음료 25종 중 손님 글에 나온 것), said(그 말이 나온 손님 글 그대로) } 또는 null
const STD_DRINK_COUNTS = [2, 4, 7, 15];
// 손님 희망 음료 목록(이슈 #87): 메뉴판 음료 목록과 따로, 손님 말을 차례대로 다시 읽어 최신 구성을 만듦
// - 메뉴판에 없는 음료(초코라떼·딸기라떼 등)도 손님 표현 그대로 보존(제공 가능 여부는 담당자 확인)
// - 여러 개를 한 번에 말하면 전체 재지정, "○○도 추가"는 추가, "○○ 빼고/빼 주세요"는 삭제, "○○ 대신 △△"·"○○를 △△로 바꿔"는 교체
// - 가격 기준만 바꾸는 말("베이직세트 가격 기준으로")은 목록을 바꾸지 않음
const DRINK_SUFFIX = /(라떼|티|차|에이드|아메리카노|커피|초코|스무디|주스|쥬스|모카|마끼아또|마끼야또|마키아토|코코아|에스프레소|프라페|쉐이크|셰이크|요거트|밀크티|캐모마일|아인슈페너|콜드브루|카푸치노|식혜|수정과|뱅쇼|레모네이드)$/;
const NOT_DRINK = /^(커피|음료|차|커피차|커피음료|세트|커피세트|티|녹차세트|분식|간식)$/;
const DRINK_SET = new Set(CLASSIC_DRINKS.map((d) => d.replace(/\(.*?\)/g, '')));
const PARTICLE = /(이랑|하고|까지|으로|에도|에서|이요|로|랑|와|과|도|를|을|는|은|이|가|만|요|고)$/;
function drinkTokens(t) {
  const out = [];
  for (let w of String(t || '').split(/[\s,，、·/()\[\]]+|그리고|및/)) {
    w = w.replace(/[.!?~"'“”‘’]/g, '').trim();
    for (let k = 0; k < 2 && w.length > 2 && !DRINK_SET.has(w) && !DRINK_SUFFIX.test(w); k++) w = w.replace(PARTICLE, '');
    if (!w || NOT_DRINK.test(w) || /세트$|\d/.test(w)) continue;
    if (DRINK_SET.has(w) || (w.length >= 3 && DRINK_SUFFIX.test(w)) || /^(녹차|홍차|식혜)$/.test(w)) { if (!out.includes(w)) out.push(w); }
  }
  return out;
}
// 메뉴판 세트의 기본 구성으로 돌아오는 말("베이직 7종 전체로 할게요", "기본 구성으로 해 주세요") — 비표준 희망 구성을 지움(5차 검수 #87)
const STD_SET_COUNT = { 실속: 2, 간편: 4, 베이직: 7, 클래식: 15 };
const DRINK_RESET = /(실속|간편|베이직|클래식)\s?(?:세트)?[^.?!\n]{0,15}?(?:기본|표준|원래|전체|전부|그대로|다\s?(?:넣|포함|해))|(?:기본|원래|표준)\s?(?:구성|음료|세트)\s?(?:으로|대로|그대로)|(\d{1,2})\s?종\s?(?:전체|전부|다|그대로|기본)/;
function drinkRequest(userTexts) {
  const texts = (userTexts || []).map((t) => String(t || ''));
  let count = 0, said = '', names = [], base = null, mods = [];   // base: 기본 구성으로 돌아온 세트, mods: 그 기본 구성에서 바꾼 것
  for (const t of texts) {
    const rs = t.match(DRINK_RESET);
    const resetSet = rs && !/빼|제외|대신|말고|바꿔|바꾸|변경|교체|추가|기준/.test(t) && (rs[1] || (rs[2] ? Object.keys(STD_SET_COUNT).find((k) => STD_SET_COUNT[k] === Number(rs[2])) : (count || names.length ? 'cur' : null)));   // "6종 다 넣어"처럼 비표준 가짓수는 복귀 아님
    if (resetSet) { base = resetSet === 'cur' ? base : resetSet; count = 0; names = []; mods = []; said = ''; continue; }
    const found = drinkTokens(t);
    // 기본 구성으로 돌아온 뒤 음료를 바꾸면 다시 희망 구성(기본 구성에서 바꾼 것만 기록 — 기본 구성 음료는 계절마다 달라 서버가 목록을 만들지 않음)
    if (base && !count && !names.length && found.length) {
      const sw = t.match(/(\S+?)\s?(?:대신(?:에)?|말고)\s?(\S+?)(?:으로|로)?(?:\s|$|[,.!?])/) || t.match(/(\S+?)(?:을|를)\s?(\S+?)(?:으로|로)\s?(?:바꿔|변경|교체)/);
      const a = sw ? drinkTokens(sw[1])[0] : null, b = sw ? drinkTokens(sw[2])[0] : null;
      if (a && b) { mods.push(`${a} → ${b}`); said = t; continue; }
      if (/빼\s?(고|주|줘|도|면)|빼요|제외|없이|빼서/.test(t)) { mods.push(...found.map((n) => `${n} 빼기`)); said = t; continue; }
      if (/추가|더\s?(넣|해)|넣어|포함/.test(t)) { mods.push(...found.map((n) => `${n} 추가`)); said = t; continue; }
    }
    // 이미 음료 요청이 있는 대화면 "6종으로 늘려 주세요"처럼 가짓수만 말해도 반영
    const hasCount = /음료|커피|세트|실속|간편|베이직|클래식|라떼|에이드|티\b|차\b|종류/.test(t) || found.length || (count || names.length);
    let countHere = false;   // 이 말에 가짓수가 들어 있는지 — 없으면 아래 삭제·추가·재지정 뒤 가짓수를 목록에 맞춤
    if (hasCount) for (const m of t.matchAll(/(\d{1,2})\s?(?:종|가지)/g)) { const n = Number(m[1]); if (n > 1 && n < 30 && !STD_DRINK_COUNTS.includes(n)) { count = n; said = t; countHere = true; } }
    if (!found.length) continue;
    // 손님이 가짓수 없이 목록만 줄이거나 늘리거나 다시 정하면 가짓수도 그 목록 수로(테스터 G10-112B·112D: "초코라떼는 빼 주세요" 뒤에도 '5종'·가짓수 확인 필요로 남음)
    const matched = count > 0 && names.length === count;
    const follow = () => { if (!countHere && count && (matched || !names.length)) count = names.length; };
    const swap = t.match(/(\S+?)\s?(?:대신(?:에)?|말고)\s?(\S+?)(?:으로|로)?(?:\s|$|[,.!?])/) || t.match(/(\S+?)(?:을|를)\s?(\S+?)(?:으로|로)\s?(?:바꿔|변경|교체)/);
    const swapFrom = swap ? drinkTokens(swap[1])[0] : null, swapTo = swap ? drinkTokens(swap[2])[0] : null;
    if (swapFrom && swapTo) { const i = names.indexOf(swapFrom); if (i >= 0) names[i] = swapTo; else if (!names.includes(swapTo)) names.push(swapTo); said = t; continue; }
    if (/빼\s?(고|주|줘|도|면)|빼요|제외|없이|빼서/.test(t)) { names = names.filter((n) => !found.includes(n)); follow(); said = t; continue; }
    if (/추가|더\s?(넣|해)|넣어|포함/.test(t) && names.length) { found.forEach((n) => { if (!names.includes(n)) names.push(n); }); follow(); said = t; continue; }
    if (found.length >= 2) { const had = names.length > 0; names = found; if (!countHere && count && had) count = names.length; said = t; continue; }   // 여러 개를 한 번에 말함 = 전체 재지정
    if (!names.length && count) { names = found; said = t; }
  }
  if (!count && base && mods.length) {   // 기본 구성에서 음료를 바꿈 — 가짓수는 기본 + 추가 − 빼기
    const n = STD_SET_COUNT[base] + mods.filter((m) => / 추가$/.test(m)).length - mods.filter((m) => / 빼기$/.test(m)).length;
    return { count: n, names: [], said, mismatch: false, base, mods };
  }
  if (!count) return null;
  // 손님이 말한 가짓수와 적은 음료 수가 다르면 임의로 채우거나 빼지 않고 그대로 두고 표시만(담당자 확인)
  return { count, names, said, mismatch: names.length > 0 && names.length !== count };
}

// 손님 말에 나온 추가 요청 메뉴(기본 메뉴판 밖) 이름들 — 접수 알림 표시용
// "꿀고구마라떼"(클래식 음료) 속 "고구마라떼"처럼 다른 말의 일부는 빼고, 기본 메뉴와 괄호 앞 이름이 같은 것("아츄(젤라또)")은 괄호 속 말도 같이 나와야 봄
function extrasSaid(extras, userTexts) {
  const out = [];
  const texts = (userTexts || []).map((t) => String(t || ''));
  for (const x of extras || []) {
    // 세트 음료와 이름이 같은 추가 메뉴(보드 '기타 메뉴'의 아메리카노 등)는 세트 음료 이야기로 봄 — "아메리카노 대신 카페라떼"가 추가 요청 메뉴로 잡히던 일(테스터 G24-1 #2)
    if (DRINK_SET.has(x.name.replace(/\s+/g, ''))) continue;
    const full = x.name.replace(/\s+/g, ''), base = full.replace(/\(.*$/, ''), inner = (full.match(/\(([^)]*)\)/) || [])[1];
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 메뉴 이름 글자 사이 띄어쓰기는 있어도 되고("떡어 세트"), 바로 앞은 한글이 아니어야 함(손님 글의 띄어쓰기 그대로 봄)
    const re = new RegExp('(?<![가-힣])' + [...base].map(esc).join('\\s?'));
    const sharedBase = BASIC_MENU.some((b) => b.replace(/\s+/g, '').replace(/\(.*$/, '') === base);   // 기본 메뉴(아츄(스쿱))와 괄호 앞 이름이 겹침
    // 출장뷔페 메인 1개·2개 구성(뷔페 하·우)은 12-04부터 기본 메뉴 — 기본 밖 뷔페(예전 2만 원 "스" 구성)를 말할 때만 추가 요청으로 표시
    // 금액 앞뒤에 숫자가 붙은 것("12만원", "200000원")은 다른 금액이라 제외(리뷰 #240 1번)
    const BUFFET_OUT = /(?<![\d,])(?:2\s?만\s?원|20,?000(?![\d,])\s?원?)[^.?!\n]{0,12}뷔페|뷔페[^.?!\n]{0,12}(?<![\d,])(?:2\s?만\s?원|20,?000(?![\d,]))|뷔페\s?스(?:\s?(?:로|구성|요|는|도|$)|[\s.?!,])|메인\s?3\s?개/;
    const hit = texts.some((t) => (x.cat === '뷔페' ? BUFFET_OUT.test(t) : re.test(t) && (!sharedBase || (inner && t.includes(inner)))));
    if (hit) out.push(x.cat === '뷔페' ? '출장뷔페(예전 2만 원 구성)' : x.name);
  }
  return [...new Set(out)];
}

// 커피 세트(2·4·7종) 견적에서 음료 구성을 묻는 답 → { kind:'drinks', count, defaults, options }
function drinkPicker(reply) {
  const t = String(reply || '');
  if (!/음료는 기본 구성|바꾸고 싶은 음료|원하시는 음료로|음료를 골라|음료 구성/.test(t) || !/\?|말씀해 주세요|정하셔도/.test(t)) return null;
  const m = t.match(/\(커피음료\s*(7)종\)[^\n]*\n\s*└\s*([^\n]+)/);   // 베이직(7종)만 — 2종은 변경 불가, 4종은 담당자 확인(사용자 결정 11-27)
  if (!m) return null;
  const count = Number(m[1]);
  const base = (x) => x.replace(/\(아이스\)/g, '').trim();
  const line = m[2].includes('기본') ? m[2].split(/기본[:：]?/).pop() : m[2];   // "15종 중 7가지 선택 (기본: …)" → 기본 뒤만
  const defaults = line.replace(/[()*]/g, ' ').split(/[·,/]/).map((x) => x.trim()).filter((x) => x && x.length <= 14)
    .map((x) => (base(x) === '아이스티' ? '복숭아아이스티' : x))   // 아이스티는 복숭아 하나뿐이라 합침(레몬 등이 생기면 따로 구분)
    .map((x) => CLASSIC_DRINKS.find((c) => base(c) === base(x)) || x);   // "아샷추" → 목록 이름 "아샷추(아이스)"
  const options = [...new Set([...defaults, ...CLASSIC_DRINKS])];
  return { kind: 'drinks', count, defaults: defaults.slice(0, count), options };
}

// 손님이 원한 우유 들어간 음료(12-02 실무 확정: 세트 기본 구성에 없는 우유 음료로 바꾸면 실속→간편, 간편→베이직 가격, 베이직·클래식은 운영 매니저 확인)
// 기본 구성에 있는지는 계산기가 세트 구성으로 봄. 여기서는 손님이 넣고 싶다고 한 우유 음료 이름만 모음 — 묻기만 한 말·빼 달라는 말은 넣지 않음
const MILK = /라떼|마끼아또|마끼야또|마키아토|모카|초코|밀크|우유|카푸치노|아인슈페너|쉐이크|셰이크|코코아/;
// 음식 맛을 말하는 "초코"·"슈크림" 등은 음료가 아님(이슈 #221: "초코붕어빵 있어요?"에 우유 음료 변경 안내·커피 메뉴판이 붙음).
// "초코붕어빵"·"초코 맛"·"붕어빵 초코도"처럼 음식과 붙은 맛 표현을 지우고 음료를 봄. "핫초코"·"초코라떼"는 그대로 음료
const FOOD_WORD = '붕어빵|호빵|츄러스|와플|쿠키|머핀|케이크|케익|크레페|도넛|도너츠|마카롱|타르트|파이|떡|빵';
const FOOD_FLAVOR = new RegExp(`(?<!핫\\s?)(?:초코|슈크림|우유|밀크|모카|크림|녹차|말차|딸기|고구마)\\s?(?:${FOOD_WORD}|맛(?!\\s?있))|(?:${FOOD_WORD})(?:은|는|도|이|가|에)?\\s?(?:초코|슈크림|녹차|말차|딸기|고구마)(?!\\s?(?:라떼|우유|음료|에이드))`, 'g');
const stripFoodFlavor = (t) => String(t || '').replace(FOOD_FLAVOR, ' ');
// 묻는 말 / 정한 말 — "카페라떼로 변경 가능한가요?"·"카페라떼 추가하면 얼마인가요?"처럼 바꾸다·추가 같은 말이 들어가도 묻기만 한 것은 변경이 아님(6차 검수 P1-1).
// 정한 말은 해 달라는 말("넣어 주세요"·"카페라떼로 할게요")만. milkWish·milkQuestion이 같은 기준을 씀
const MILK_ASK = /\?|있나요|있어요\?|되나요|돼요\?|가능한가요|가능해요\?|뭐가|어떤|가능할까요|될까요|할까요|얼마/;
const MILK_COMMIT = /(넣어|바꿔|변경해|추가해|교체해|해)\s?(주세요|줘|주시|주실|주셔|달라|드려)|(으로|로)\s?(할게|갈게|할래|하겠|해\s?주|해요|합시다|가요)|(넣을|바꿀|추가할|변경할|교체할)게|(넣|바꾸|추가하|변경하|교체하)겠/;
function milkWish(userTexts) {
  let out = [];
  const ASK = MILK_ASK, WANT = MILK_COMMIT;
  const DROP = /빼\s?(고|주|줘|도|면)|빼요|제외|없이|빼서/, DROP_CMD = /빼\s?(고|주|줘)|빼요|제외해\s?(주|줘)|제외하고|빼시고/;
  for (const t of (userTexts || []).map((x) => stripFoodFlavor(x))) {
    // 세트 기본 구성으로 돌아오면("기본 구성으로 해 주세요") 앞서 원한 우유 음료를 지움 — drinkRequest의 DRINK_RESET과 같은 기준(Codex 리뷰 #156)
    if (DRINK_RESET.test(t) && !/빼|제외|대신|말고|바꿔|바꾸|변경|교체|추가|기준/.test(t)) { out = []; continue; }
    // 문장별로 봄 — "바닐라라떼는 빼 주세요. 전기는 필요한가요?"처럼 다른 질문이 붙어도 빼기는 반영(Codex 리뷰 #160)
    for (const sn of t.split(/(?<=[.?!])\s+|\n+/)) {
    if (!drinkTokens(sn).some((d) => MILK.test(d))) continue;
    if (ASK.test(sn) && !WANT.test(sn) && !DROP_CMD.test(sn)) continue;   // 묻기만 함("아메리카노 대신 카페라떼도 되나요?" 포함 — Codex 리뷰 #156)
    // "카페라떼는 빼고 바닐라라떼 넣어 주세요"처럼 빼기와 넣기가 한 말에 있으면 마디별로(Codex 리뷰 #156)
    for (const c of sn.split(/(?<=빼고|빼시고|제외하고|없이)\s+/)) {
      if (ASK.test(c) && !WANT.test(c) && !DROP.test(c)) continue;   // "카페라떼는 빼고 바닐라라떼도 되나요?"의 뒷마디는 질문
      const found = drinkTokens(c).filter((d) => MILK.test(d));
      const swap = c.match(/(\S+?)\s?(?:대신(?:에)?|말고)\s?(\S+?)(?:으로|로)?(?:\s|$|[,.!?])/) || c.match(/(\S+?)(?:을|를|에서)\s?(\S+?)(?:으로|로)\s?(?:바꿔|변경|교체|해)/);   // "카페라떼에서 바닐라라떼로 교체"(6차 검수 P2)
      if (swap) {   // "A 대신 B" — B만 원함, A는 뺌
        const from = drinkTokens(swap[1])[0], to = drinkTokens(swap[2])[0];
        if (from) out = out.filter((d) => d !== from);
        if (to && MILK.test(to) && !out.includes(to)) out.push(to);
        continue;
      }
      if (!found.length) continue;
      if (DROP.test(c)) { out = out.filter((d) => !found.includes(d)); continue; }
      // 앞서 우유 음료를 원했는데 이번엔 다른 우유 음료 하나만 "○○로 바꿔(변경·교체) 주세요" — 앞 음료를 바꾸는 말("도"·추가면 더함)(6차 검수 P2: 카페라떼 → 바닐라라떼 교체 뒤 카페라떼가 남음)
      if (found.length === 1 && drinkTokens(c).length === 1 && /(으로|로)\s?(바꿔|바꾸|변경|교체)/.test(c) && !/추가|도\s/.test(c)) { out = [found[0]]; continue; }
      found.forEach((d) => { if (!out.includes(d)) out.push(d); });
    }
    }
  }
  return out;
}

// 우유 음료를 묻기만 한 말("라떼도 되나요?")(12-02 사용자 결정): 그 턴에는 변경 알림을 보내지 않고, 답에 추가 금액이 붙는 세트를 보여 줌.
// 손님이 그다음 말에서 바꾸겠다·말겠다를 하지 않으면(별말 없으면) 담당자에게 전달 — milkAskPending.now: 질문이 이번 말 / next: 질문 바로 다음 말(한 번만 전달)
const MILK_WORD = /[가-힣]*라떼|밀크티|우유|카페모카|모카|카푸치노|핫초코|초코/;
const MILK_WANT = MILK_COMMIT;
function milkQuestion(t) {
  t = stripFoodFlavor(t);
  if (milkWish([t]).length || /빼\s?(주|줘)|빼요|제외해\s?(주|줘)/.test(t)) return null;   // 바꾸거나 빼 달라고 정한 말은 질문이 아님(milkWish와 같은 기준)
  const s = t.split(/(?<=[.?!])\s+|\n+/).find((x) => MILK_WORD.test(x) && MILK_ASK.test(x) && !MILK_WANT.test(x));
  if (!s) return null;
  const ws = s.match(new RegExp(MILK_WORD.source, 'g'));
  return ws[ws.length - 1];
}
// 우유 음료를 묻는 마디를 뺀 나머지(같은 말에 날짜·인분 등 다른 변경이 있는지 볼 때 — 리뷰 #161: 숫자만 있으면 질문 차단을 건너뛰던 일)
function nonMilkPart(t) {
  return String(t || '').split(/(?<=[.?!,])\s+|\n+|(?<=고|며|는데|구요)\s+/).filter((c) => !MILK_WORD.test(stripFoodFlavor(c))).join(' ').trim();
}
function milkAskPending(userTexts) {
  const ts = (userTexts || []).map((x) => String(x || ''));
  let q = -1, word = null;
  ts.forEach((t, i) => { const w = milkQuestion(t); if (w) { q = i; word = w; } });
  if (q < 0) return null;
  const later = ts.slice(q + 1);
  // 질문 뒤에 우유 음료를 다시 말했거나(넣기·빼기·괜찮다) 기본 구성으로 정했으면 손님이 정한 것 — 전달하지 않음
  if (later.some((t) => MILK_WORD.test(stripFoodFlavor(t)) || DRINK_RESET.test(t))) return null;
  return { word, now: later.length === 0, next: later.length === 1 };
}

const TIME_MENTION = /배식|시간|시각|시작|종료|\d{1,2}\s*(?::\d{2}|시(?!간))/;
function timeFromRequest(text) {
  if (!TIME_MENTION.test(text)) return {};
  const clocks = [...text.matchAll(/(오전|오후)?\s*(\d{1,2})(?:\s*:\s*(\d{2})|\s*시(?!간)(?:\s*(\d{1,2})\s*분)?)/g)].map(([, period, h, m, minutes]) => {
    const hour = Number(h), min = Number(m || minutes || 0);
    return hour < 24 && min < 60 ? String(period ? hour % 12 + (period === '오후' ? 12 : 0) : hour).padStart(2, '0') + ':' + String(min).padStart(2, '0') : '';
  }).filter(Boolean);
  const hours = Number((text.match(/(\d+(?:\.\d+)?)\s*시간/) || [])[1]) || 0;
  const explicit = clocks.length > 1 && /부터|까지|[~～–-]/.test(text);
  if (explicit && hoursBetween(clocks.at(-2), clocks.at(-1))) return { value: clocks.at(-2) + '~' + clocks.at(-1) };
  const value = serveRange(clocks.at(-1), hours || RULES.BASE_HOURS);
  return value ? { value, defaulted: !hours } : {};
}

// 종료 시각만 바꾸는 말은 기존 시작 시각과 짝지어 견적과 접수에 같이 쓴다.
function endTimeChange(text, previousStart) {
  const clocks = [...text.matchAll(/(오전|오후)?\s*(\d{1,2})(?:\s*:\s*(\d{2})|\s*시(?!간)(?:\s*(\d{1,2})\s*분)?)/g)];
  if (!clocks.length || /부터|[~～–]|시작\s*(?:시간|시각|을|은)/.test(text)) return null;
  const clock = clocks.at(-1);
  const tail = text.slice(clock.index + clock[0].length);
  if (!/종료|끝\s*(?:시간|시각|나는|내는)|마감/.test(text) && !/^\s*까지/.test(tail)) return null;
  if (clocks.length > 1 && !/에서|→|->/.test(text)) return null;
  const [, period, h, m, minutes] = clock;
  const hour = Number(h), minute = Number(m || minutes || 0);
  if (hour >= 24 || minute >= 60) return null;
  const end = String(period ? hour % 12 + (period === '오후' ? 12 : 0) : hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  const hours = hoursBetween(previousStart, end);
  return hours ? { start: previousStart, end, hours, range: previousStart + '~' + end } : null;
}

// 봇이 바로 앞 답에서 음료 세트 목록(실속 2종·간편 4종…)을 보여 줬는데 손님이 "4", "4로", "2번"처럼 숫자만 답한 경우의 후보 세트
// (12-15 실무 대화: "커피3종" 뒤 세트 목록에 "4"라고 답하자 모델은 간편세트로 계산을 불렀지만 서버가 '세트 미선택'으로 막음).
// 손님 말은 고치지 않음 — 숫자가 시각·인원인지 세트인지는 모델이 맥락으로 정하고, 서버는 모델이 고른 세트가 이 후보와 같을 때만 손님 선택으로 인정(quote-tool.js)
// 후보: 숫자만이면 같은 가짓수의 세트(목록 "간편(4종)"에 "4"). 봇 목록에 "1. 2." 번호가 붙어 있으면 그 번호의 세트도 보고, 가짓수·번호가 서로 다른 세트를 가리키면 애매해 후보 없음(모델이 되묻게).
// "N번"은 번호(번호가 없으면 목록 순서)로만. 번호 없는 목록의 순서로는 읽지 않음(12-15 시험장: 글머리표 목록 "2"·3종 손님의 "3" 오인정)
const SET_LINE = /(실속|간편|베이직|클래식)\s?(?:세트)?\s?\(?\s?(?:커피\s?음료\s?)?(\d{1,2})\s?종/g;   // 간편세트(4종)·간편세트(커피음료 4종)·**간편(4종)**·간편 4종
function setPickCandidates(messages) {
  const ms = messages || [];
  for (let i = ms.length - 1; i >= 0; i--) {
    const m = ms[i];
    if (!m || m.role !== 'user') continue;
    const pick = String(m.content || '').trim().match(/^(\d{1,2})\s?(종|번|가지)?\s?(?:으로|로)?\s?(?:할게요|해\s?주세요|해주세요|요|이요|주세요)?\s?[.!~]*$/);
    if (!pick) continue;
    const prev = ms.slice(0, i).filter((x) => x && x.role === 'assistant').pop();
    const lines = prev ? String(prev.content).split('\n') : [];
    const setOf = (t) => { const x = [...String(t).matchAll(SET_LINE)][0]; return x ? { name: x[1], count: Number(x[2]) } : null; };
    const listed = lines.map(setOf).filter(Boolean).filter((s, k, a) => a.findIndex((o) => o.name === s.name) === k);
    const numbered = {};
    lines.forEach((t) => { const nm = t.match(/^\s*(?:\*\*)?(\d{1,2})\s?[.)]\s/); const st = nm && setOf(t); if (st) numbered[Number(nm[1])] = st; });
    const n = Number(pick[1]);
    const byCount = listed.find((s) => s.count === n);
    const byNo = numbered[n] || (pick[2] === '번' && !Object.keys(numbered).length ? listed[n - 1] : null);
    let out;
    if (pick[2] === '번') out = [byNo];
    else if (pick[2]) out = [byCount];   // "3종"·"3가지"는 가짓수만 — 번호로 읽지 않음(#317 검수)
    else if (byCount && byNo && byCount.name !== byNo.name) out = [];   // "2"가 2종(실속)인지 2번(간편)인지 모름
    else out = [byCount || byNo];
    out = out.filter(Boolean);
    if (!out.length) continue;
    return { index: i, sets: out };
  }
  return null;
}
module.exports = { setPickCandidates, stripFoodFlavor, milkQuestion,nonMilkPart, milkAskPending, milkWish, STD_DRINK_COUNTS, DRINK_SUFFIX, NOT_DRINK, DRINK_SET, PARTICLE, drinkTokens, STD_SET_COUNT, DRINK_RESET, drinkRequest, extrasSaid, drinkPicker, endTimeChange, TIME_MENTION, timeFromRequest };
