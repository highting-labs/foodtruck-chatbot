// src/menu/menu-source.js
// ★ 메뉴·가격·출장비·기타비용의 원본 = 보드 견적 메뉴판(quote_menus) 하나.
//   홈페이지는 원가를 뺀 공개용 보기(site_menus)를 읽는다. 보드에서 가격을 고치면 빠른 견적·대화 상담이 같이 바뀐다.
//   연결이 안 될 때만 src/menu/menu-snapshot.json(마지막 사본)으로 동작한다 — 사이트가 멈추지 않게.

const SB_URL = process.env.SUPABASE_URL || 'https://vopoinbleggjqdbrxwpc.supabase.co';          // 운영 보드 DB
const SB_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_HDlbxhnF0l4okkeZXmg7wg_m_Krjqds'; // 공개용(publishable) 키 — 원래 공개해도 되는 키
const TTL_MS = 5 * 60 * 1000;   // 5분마다 새로 읽음
const { apiOn } = require('../consult/switch.js');   // 새 메뉴 함수(site_menus_read)는 스위치가 켜졌을 때만

// 메뉴판 분류 → 홈페이지 표시 이름 · 메뉴별 최소 인분
const CAT_INFO = {
  '커피음료':          { label: '커피·음료',           min: 50 },
  '간식류':            { label: '간식',               min: 50 },
  '디저트&베이커리':    { label: '디저트·베이커리',     min: 50 },
  '컵과일&아이스크림':  { label: '컵과일·아이스크림·빙수', min: 50 },
  '분식류':            { label: '분식',               min: 50 },
  '겨울간식':          { label: '겨울간식',            min: 50 },
  '식사-덮밥류':        { label: '식사 · 덮밥',         min: 100 },
  '식사-누들류':        { label: '식사 · 면',           min: 100 },
  '식사-기타 및 안주류': { label: '식사 · 기타·안주',    min: 100 },
  '뷔페':              { label: '출장뷔페',            min: 200 },
};
const FEE_CATS = ['출장비', '기타비용', '부대', '서비스'];
function catInfo(c) {
  if (CAT_INFO[c]) return CAT_INFO[c];
  return { label: String(c).replace(/&/g, '·'), min: /^식사/.test(c) ? 100 : 50 };
}

// 기타비용 줄 이름 → 계산에 쓰는 키
const FEE_KEYS = [
  ['gen', /발전기/], ['overHour', /시간추가/], ['print', /출력물/], ['sticker', /스티커 추가/],
  ['monitor', /모니터/], ['sector', /섹터/], ['booth', /실내부스/],
];

// 고객·AI가 흔히 쓰는 이름 → 메뉴판 이름 (띄어쓰기·괄호 차이는 따로 처리함)
const ALIAS = {
  '2종실속세트': '실속세트(커피음료 2종)', '실속세트': '실속세트(커피음료 2종)',
  '4종간편세트': '간편세트(커피음료 4종)', '간편세트': '간편세트(커피음료 4종)',
  '7종베이직세트': '베이직세트(커피음료 7종)', '베이직세트': '베이직세트(커피음료 7종)',
  '15종클래식세트': '클래식세트(커피음료 15종+)', '클래식세트': '클래식세트(커피음료 15종+)',
  // 분식 조합 별칭은 아래 BUNSIK에서 만듦(운영 이름 → 사본 옛 이름 순서)
  '어묵(2ea)': '어묵(2ea+국물)', '어묵': '어묵(2ea+국물)',
  '컵솜사탕': '컵 솜사탕', '솜사탕': '컵 솜사탕', '타코야끼': '타코야끼(10ea)', '뉴욕핫도그': '뉴욕식 핫도그',
  '닭강정(중간컵)': '컵 닭강정', '컵닭강정': '컵 닭강정', '중간컵닭강정': '컵 닭강정',
  '닭강정(큰컵)': '닭강정', '큰컵닭강정': '닭강정',   // 용기: 중간컵 520cc = 컵 닭강정, 큰컵 750cc = 식사용 닭강정(이슈 #185 — 7월 메뉴표의 중간컵 6000·큰컵 12000과 같은 항목)
  '고추장닭갈비덮밥': '닭갈비 덮밥', '고추장닭갈비': '닭갈비 덮밥', '소불고기': '소불고기덮밥',
  '스쿱아이스크림': '스쿱 아이스크림', '젤라또아이스크림': '젤라또 아이스크림', '아이스크림': '스쿱 아이스크림',
  '하': '뷔페 하', '우': '뷔페 우', '스': '뷔페 스',
  // 출장뷔페 신규 메뉴판(12-04): 메인 1개 구성 = 뷔페 하, 메인 2개 구성 = 뷔페 우(손님은 추천 구성표의 "1만원·1.5만원"으로 부름)
  '1만원뷔페': '뷔페 하', '뷔페1만원': '뷔페 하', '만원뷔페': '뷔페 하', '메인1개뷔페': '뷔페 하', '뷔페메인1개': '뷔페 하', '메인1찬뷔페': '뷔페 하',
  '1.5만원뷔페': '뷔페 우', '뷔페1.5만원': '뷔페 우', '만오천원뷔페': '뷔페 우', '메인2개뷔페': '뷔페 우', '뷔페메인2개': '뷔페 우', '메인2찬뷔페': '뷔페 우',
};
// 분식 세트(이슈 #238 긴급): 운영 보드 DB는 12-04부터 조합별 줄("떡튀 세트(떡볶이, 튀김4ea)"), 사본은 예전 묶음 줄("분식 2종(떡튀/떡순/떡어)").
// 별칭 하나에 후보를 순서대로 두고 메뉴판에 있는 첫 이름을 씀 → 운영·사본 어느 쪽이든 같은 가격(2종 6,000·3종 8,000·4종 10,000·어떡 3,000). 2종은 떡튀·떡순만 판매(떡어 제외, 12-14)
const BUNSIK = {
  떡튀: ['떡튀 세트(떡볶이, 튀김4ea)', '분식 2종(떡튀/떡순)'],
  떡순: ['떡순 세트(떡볶이, 순대)', '분식 2종(떡튀/떡순)'],
  떡튀순: ['떡튀순 세트(떡볶이, 튀김4ea, 순대)', '분식 3종(떡튀순/떡튀어/떡순어)'],
  떡튀어: ['떡튀어 세트(떡볶이, 튀김4ea, 어묵2ea)', '분식 3종(떡튀순/떡튀어/떡순어)'],
  떡순어: ['떡순어 세트(떡볶이, 순대, 어묵2ea)', '분식 3종(떡튀순/떡튀어/떡순어)'],
  떡튀순어: ['떡튀순어 세트(떡볶이, 튀김4ea, 순대, 어묵2ea)', '떡튀순어'],
  어떡: ['어떡 세트(어묵1ea, 물떡1ea)', '어떡(어묵1+물떡1)'],
};
for (const [k, names] of Object.entries(BUNSIK)) {
  const plus = k === '어떡' ? ['어묵1+물떡1', '어묵(어묵1+물떡1)', '어묵1물떡1'] : [[...k].join('+')];
  for (const a of [k, k + '세트', k + '분식', ...plus]) ALIAS[a] = names;
}
ALIAS['분식4종'] = BUNSIK.떡튀순어; ALIAS['분식4종세트'] = BUNSIK.떡튀순어;
const HIDDEN_EXTRAS = new Set(['고구마라떼']);   // 메뉴판 글에 이름도 싣지 않는 추가 요청 메뉴(norm 이름)
// 조합을 안 정한 "분식 2종·3종"은 하나를 고르지 않음 — 후보를 보여 주고 손님에게 확인(unknown_menu)
const BUNSIK_OPEN = { '분식2종': ['떡튀', '떡순'], '분식3종': ['떡튀순', '떡튀어', '떡순어'] };
const NOT_SOLD = /^떡어세트/;
// 사본(snapshot)의 예전 묶음 줄 이름에서 떡어를 뺀 표시 이름(가격·기본 메뉴 판정은 원래 이름 기준) — 모델·후보에 떡어가 보이지 않게
const LEGACY_NAME = { '분식 2종(떡튀/떡순/떡어)': '분식 2종(떡튀/떡순)' };
const norm = s => String(s || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
const { isBasic, isEaVariantOfBasic } = require('./basic-menu.js');

// 커피 세트 4건의 구성 — 사무실 기본 구성(2026-11-27). 보드 DB 비고는 예전 구성이라, 이 4건만 여기 것으로 안내한다(가격·이름은 보드 DB 그대로).
// 구성이 바뀌면 여기를 고친다. 모양은 "하절기: A / 동절기: B"(seasonNote가 지금 계절 것만 고름).
const SET_NOTES = {
  '실속세트(커피음료 2종)': '하절기: 아메리카노·복숭아아이스티 / 동절기: 아메리카노·유자차',
  '간편세트(커피음료 4종)': '하절기: 아메리카노·애플캐모마일·복숭아아이스티·레몬에이드 / 동절기: 아메리카노·애플캐모마일·유자차·핫초코',
  '베이직세트(커피음료 7종)': '하절기: 아메리카노·카페라떼·복숭아아이스티·레몬에이드·자몽에이드·청포도에이드·애플캐모마일 / 동절기: 아메리카노·카페라떼·복숭아아이스티·핫초코·유자차·얼그레이밀크티·애플캐모마일',
  '클래식세트(커피음료 15종+)': '하절기: 아메리카노·카페라떼·바닐라라떼·헤이즐넛라떼·헤이즐넛아메리카노·자몽허니블랙티·애플캐모마일·얼그레이밀크티·아샷추(아이스)·복숭아아이스티·레몬에이드·자몽에이드·청포도에이드·애플망고에이드·딸기라떼(아이스) / 동절기: 아메리카노·카페라떼·바닐라라떼·헤이즐넛라떼·헤이즐넛아메리카노·자몽허니블랙티·애플캐모마일·얼그레이밀크티·말차라떼·아샷추(아이스)·복숭아아이스티·딸기라떼(아이스)·유자차·캐모마일·핫초코',
};

let cache = null, cachedAt = 0;

function build(rows, source) {
  const menus = [], cats = [], travel = {}, fees = {}, feeNotes = {}, extras = [];
  const travelIds = {}, feeIds = {}, serviceIds = {};   // 견적 통합 개편: 보드 quote_menus id(site_menus에 id 칸이 있을 때만, 없으면 null — M0 C3)
  for (const r of rows) {
    if (FEE_CATS.includes(r.category)) {
      if (r.category === '출장비') { travel[r.name] = r.unit_price; travelIds[r.name] = r.id ?? null; }   // null = 별도 안내(제주 등)
      if (r.category === '서비스') serviceIds[r.name] = r.id ?? null;   // 무상 서비스 행(현수막 서비스 87 등) — 스냅샷 qid용, 계산에는 안 씀
      if (r.category === '기타비용') {
        const k = (FEE_KEYS.find(([, re]) => re.test(r.name)) || [])[0];
        if (k && fees[k] == null) { fees[k] = r.unit_price; feeNotes[k] = { name: r.name, spec: r.spec, note: r.note }; feeIds[k] = r.id ?? null; }
        // 최소 주문 금액 맞춤 줄(계산 키 아님): 스냅샷 qid·정규명만 씀(M0 C2, 보드 export 차단은 보드 몫)
        else if (!k && /최소\s*주문\s*금액\s*맞춤/.test(r.name) && feeIds.minFill == null) { feeIds.minFill = r.id ?? null; feeNotes.minFill = { name: r.name, spec: r.spec, note: r.note }; }
      }
      continue;
    }
    // 떡어 세트(떡볶이+어묵)는 판매 제외(12-14 확정) — 보드에 줄이 남아 있어도 메뉴·추가 요청 메뉴 어디에도 올리지 않음(없는 메뉴로 안내)
    if (NOT_SOLD.test(norm(r.name))) continue;
    // ask_staff = 요청 메뉴(단가 비공개, 보드 #93) — extras는 이름·분류만 쓰므로 단가 없이도 넣음. 기본 메뉴는 단가가 없으면 그대로 건너뜀
    if (r.type !== 'menu' || (r.unit_price == null && (r.price_status !== 'ask_staff' || isBasic(r.name)))) continue;
    // 기본 응대 메뉴(엑셀)에 없는 보드 메뉴 = 추가 요청 메뉴: 소개·견적에서 빼고 이름만 따로 둠(담당자 확인으로 넘김 — src/menu/basic-menu.js)
    if (!isBasic(r.name)) { extras.push({ name: r.name, cat: r.category }); continue; }
    const ci = catInfo(r.category);
    if (!cats.find(c => c.cat === r.category)) cats.push({ cat: r.category, label: ci.label, min: ci.min });
    menus.push({ id: r.id ?? null, name: LEGACY_NAME[r.name] || r.name, price: r.unit_price, cat: r.category, label: ci.label, min: ci.min, spec: r.spec || '인', note: SET_NOTES[r.name] || r.note || '', ...(r.pick_count !== undefined ? { pick_count: r.pick_count } : {}) });   // pick_count: 보드 구조화 칸이 생기면 그대로(없으면 칸 없음)
  }
  // 보드 판(version): site_menus_read가 모든 행에 같은 값으로 줌(가격·출장비·비용 행의 지문, GPT 최종 P1-1). 공개 뷰·사본에는 없음 → 새 경로 접수는 막음
  const boardVersion = (rows.find((r) => typeof r.version === 'string' && r.version) || {}).version;
  return { source, at: new Date().toISOString(), ...(boardVersion ? { version: boardVersion } : {}), menus, cats, travel, fees, feeNotes, extras, travelIds, feeIds, serviceIds };
}

// 추가 요청 메뉴 찾기: 이름이 같거나(띄어쓰기 무시) 괄호 앞 이름이 같은 것("팝콘" → "팝콘(소)")
function findExtra(data, name) {
  const n = norm(name); if (!n) return null;
  const base = (s) => norm(s).replace(/\(.*$/, '');
  // 괄호 앞 이름이 기본 메뉴와 겹치면("아츄" — 아츄(스쿱)·아츄(젤라또)) 괄호 앞 이름만으로는 추가 메뉴로 보지 않음
  const sharedBase = (data.menus || []).some((m) => base(m.name) === n);
  return (data.extras || []).find((m) => norm(m.name) === n) || (!sharedBase && (data.extras || []).find((m) => base(m.name) === n)) || null;
}

async function fetchLive() {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
  try {
    // 보드 id(qid)·서비스 분류는 공개 뷰가 아니라 열쇠 확인 함수(site_menus_read)로만 줌(#93 보안 유지, 보드 안 C).
    // 열쇠가 없거나 함수가 아직 없으면(배포 순서) 공개 뷰로 — 이때 id는 null(옛 경로는 id 없이도 동작)
    // 스위치(HOME_QUOTE_V2)가 꺼져 있으면 새 함수를 부르지 않고 예전과 똑같이 공개 뷰만 읽음(GPT 최종 검수 P1-5: 꺼짐 = 기존 동작 그대로)
    const key = process.env.CHAT_LOG_KEY;
    if (key && apiOn()) {
      const rr = await fetch(`${SB_URL}/rest/v1/rpc/site_menus_read`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ p_key: key }), signal: ctl.signal }).catch(() => null);
      const rows = rr && rr.ok ? await rr.json().catch(() => null) : null;
      if (Array.isArray(rows) && rows.length) return rows;
    }
    const r = await fetch(`${SB_URL}/rest/v1/site_menus?select=*&order=sort_order`, { headers: { apikey: SB_KEY }, signal: ctl.signal });
    if (!r.ok) throw new Error('메뉴판 응답 ' + r.status);
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) throw new Error('메뉴판이 비어 있음');
    return rows;
  } finally { clearTimeout(t); }
}

// 메뉴판 읽기 (5분 캐시 → 실패하면 직전 값 → 그것도 없으면 사본)
// fresh: 보드가 판이 바뀌었다고 접수를 거절(reprice)했을 때 캐시를 건너뛰고 다시 읽음
async function getMenuData({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cachedAt < TTL_MS) return cache;
  try {
    cache = build(await fetchLive(), 'live'); cachedAt = Date.now();
    // 스위치가 켜졌는데 판(version) 없이 공개 뷰로 대신 읽었으면(site_menus_read 일시 실패) 5분이 아니라 30초 뒤 다시 시도
    if (apiOn() && !cache.version) cachedAt = Date.now() - TTL_MS + 30000;
  } catch (e) {
    if (!cache) { const snap = require('./menu-snapshot.json'); cache = build(snap.rows || [], 'snapshot'); cachedAt = Date.now() - TTL_MS + 30000; }  // 30초 뒤 다시 시도
  }
  return cache;
}

// 메뉴 이름 찾기: 정확히 → 띄어쓰기·대소문자 무시 → 별칭 → 앞부분이 같은 게 하나뿐일 때
function findMenu(data, name) {
  const n = norm(name); if (!n) return null;
  const by = m => norm(m.name);
  let hit = data.menus.find(m => m.name === name) || data.menus.find(m => by(m) === n);
  if (hit) return hit;
  // 분식: "분식 2종(떡튀)"처럼 조합이 붙어 오면 그 조합으로, 조합 없이 "분식 2종·3종"만이면 고르지 않음
  const open = n.replace(/세트$/, '');
  if (BUNSIK_OPEN[open]) return null;
  const combo = /^분식[234]종/.test(n) && (n.match(/떡[튀순어]{1,3}/) || [])[0];
  if (combo) return findMenu(data, combo);
  const ak = Object.keys(ALIAS).find(k => norm(k) === n);
  if (ak) { for (const t of [].concat(ALIAS[ak])) { hit = data.menus.find(m => m.name === t); if (hit) return hit; } }
  const pre = data.menus.filter(m => by(m).startsWith(n) || n.startsWith(by(m).replace(/\(.*$/, '')) && by(m).replace(/\(.*$/, '').length >= 2);
  const uniq = [...new Map(pre.map(m => [m.name, m])).values()];
  return uniq.length === 1 ? uniq[0] : null;
}
function suggest(data, name, k = 5) {
  const n = norm(name);
  const open = BUNSIK_OPEN[n.replace(/세트$/, '')];   // "분식 2종" → 떡튀·떡순 중 메뉴판에 있는 이름
  if (open) return [...new Set(open.map((c) => (findMenu(data, c) || {}).name).filter(Boolean))];
  return data.menus.filter(m => { const b = norm(m.name); return b.includes(n) || n.includes(b.replace(/\(.*$/, '')) || [...n].filter(ch => b.includes(ch)).length >= Math.min(2, n.length); })
    .slice(0, k).map(m => m.name);
}

// 챗봇 시스템 프롬프트에 붙는 '현재 메뉴판' 글
// 메뉴판 비고에서 지금 계절 것만 — "하절기: A / 동절기: B" (5~9월 하절기, 한국 시간)
function seasonNote(note) {
  const t = String(note || '').trim(); if (!t) return '';
  const kst = new Date(Date.now() + 9 * 3600 * 1000), mo = kst.getUTCMonth() + 1, summer = mo >= 5 && mo <= 9;
  const s = t.match(/하절기\s*[:：]\s*([^/]+?)\s*(?:\/|$)/), w = t.match(/동절기\s*[:：]\s*([^/]+?)\s*(?:\/|$)/);
  if (s || w) return ((summer ? s : w) || s || w)[1].trim();
  return t;
}
function menuPromptText(data) {
  const won = v => Number(v).toLocaleString('ko-KR');
  const lines = ['# 현재 메뉴판 (보드 견적 메뉴판 기준 · 부가세 별도) — calculate_quote에는 아래 "메뉴 이름"을 그대로 넘기세요'];
  for (const c of data.cats) {
    const ms = data.menus.filter(m => m.cat === c.cat);
    lines.push(`[${c.label}] (내부 확인용: 메뉴별 최소 ${c.min}인분 — 손님에게 먼저 말하지 않음. 손님이 이보다 적게 주문하려 할 때만 도구 결과대로 안내)`);
    lines.push(ms.map(m => `${m.name} ${won(m.price)}${m.note ? ` (구성: ${seasonNote(m.note)})` : ''}`).join(', '));   // 계절 고른 구성만 → 봇이 계절 헷갈리지 않게
  }
  // 고구마라떼 단품(보드 ID219): 12-04 실무 정정으로 신규 공개·추천 제외 — 메뉴판 글에서 빼고, 손님이 먼저 물으면 계속 추가 요청 메뉴(담당자 확인)로
  // 기본 메뉴의 개수별 보드 줄(미니붕어빵 2ea 등)은 글에서 뺌 — "담당자 확인" 목록에 오르면 모델이 계산 도구를 안 부름(12-15 실제 모델 시험). 계산은 개수 비례 단가로
  const listed = (data.extras || []).filter((m) => !HIDDEN_EXTRAS.has(norm(m.name)) && !isEaVariantOfBasic(m.name));
  if (listed.length) {
    // 군고구마·생맥주: 최소 100인분부터 담당자 확인(12-16 사용자 확정). 금액이 없는 추가 요청 메뉴라 계산은 하지 않음
    const hundred = [...new Set(listed.map((m) => String(m.name).replace(/\s*\(.*$/, '')).filter((n) => /^(군고구마|생맥주)$/.test(n)))];
    lines.push(`\n# 추가 요청 메뉴 (기본 메뉴판 밖 — 담당자 확인)\n${listed.map((m) => m.name).join(', ')}\n먼저 소개하지 말고, 손님이 먼저 물을 때만: 금액은 말하지 말고 calculate_quote에도 넣지 말고 "추가 요청 메뉴라 담당자가 가능 여부와 금액을 확인해서 안내드려요"라고 답하세요. 접수할 때 submit_lead의 note에 "추가 요청 메뉴: (메뉴 이름)"을 적으세요.${hundred.length ? `\n${hundred.join('·')}는 최소 100인분부터예요(12-16 확정). 100인분보다 적게 물으면 "${hundred.join('·')}는 최소 100인분부터 가능하고, 가능 여부와 금액은 담당자가 확인해서 안내드려요"라고 답하세요(100인분 이상이어도 금액·가능 여부는 담당자 확인). 다른 메뉴의 수량(예: 커피 3,000잔)을 이 메뉴들의 인분으로 보지 마세요 — 손님이 이 메뉴의 인분을 따로 말하지 않았으면 "최소 100인분부터 가능하고, 몇 인분 필요하신지 알려 주시면 담당자가 가능 여부와 금액을 확인해 드려요"처럼 인분을 물으세요(v11).` : ''}`);
  }
  const tv = Object.entries(data.travel).map(([k, v]) => `${k} ${v == null ? '별도 안내' : won(v)}`).join(' / ');
  lines.push(`\n# 출장비 (차량 1대 기준)\n${tv}`);
  const F = data.fees, fn = k => (F[k] == null ? '문의' : won(F[k]) + '원');
  lines.push(`\n# 기타비용 (고객이 원할 때만 extras로 전달)\n자가발전기(전기 지원 불가 시) ${fn('gen')} · 초과 시간당 ${fn('overHour')} · 출력물(X배너·추가 현수막) 1개당 ${fn('print')} · 컵홀더 로고 스티커 1,000장당 ${fn('sticker')} · 섹터이동 1구역당 ${fn('sector')} · 모니터(영상재생) 1대당 ${fn('monitor')} · 실내부스(pop up 등) ${fn('booth')}`);
  return lines.join('\n');
}

module.exports = { getMenuData, findMenu, findExtra, suggest, menuPromptText, seasonNote, CAT_INFO };
