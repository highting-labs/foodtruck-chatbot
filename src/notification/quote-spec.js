// src/notification/quote-spec.js — 알림용 견적 줄·명세·변경 비교
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)
const { RULES } = require('../quote/quote-calc.js');
const { createHash } = require('node:crypto');

// 글 속 금액 → 숫자 목록 ("1,215,000~1,350,000원", "133만 1천 원")
function amounts(s) {
  const out = [];
  for (const m of String(s || '').matchAll(/(\d+(?:\.\d+)?)\s*만\s*(?:(\d)\s*천)?|\d{1,3}(?:,\d{3})+|\d{5,}/g)) {
    out.push(m[1] ? Math.round(Number(m[1]) * 10000 + (m[2] ? Number(m[2]) * 1000 : 0)) : Number(m[0].replace(/,/g, '')));
  }
  return out;
}

// 금액 숫자(1개=한 금액, 2개=범위) → 문자 견적 줄. withVat=false면 부가세 포함은 빼고 씀
function amountText(nums, withVat = true) {
  const won = (n) => Math.round(n).toLocaleString('ko-KR');
  const range = nums.length > 1, w = (xs) => (range ? '약 ' : '') + xs.map(won).join('~') + '원';
  return `${w(nums)} (부가세 별도${range ? ', 확정 전' : ''})` + (withVat ? ` · 부가세 포함 ${w(nums.map((n) => n + Math.round(n * RULES.VAT)))}` : '');
}

// 모델 quote에 금액·기본 말 말고 다른 말("하루치", "제주 출장비 별도 안내" 등)이 있으면 원문을 뒤에 붙임 — 계산 결과로 바꿔 쓸 때 사라지지 않게
function quoteExtra(modelQuote, allowed) {
  // 계산 결과에 없는 금액이 섞인 설명("1,000,000원 아님" 등)은 붙이지 않음 — 견적 줄에 엉뚱한 금액이 보이던 일(이슈 #113)
  if (allowed && amounts(modelQuote).some((n) => !allowed.includes(n))) return '';
  const rest = String(modelQuote || '').replace(/(\d+(?:\.\d+)?)\s*만\s*(?:\d\s*천)?|\d{1,3}(?:,\d{3})+|\d{5,}/g, '')
    .replace(/합계|약|원|부가세\s*(별도|포함)|출장비\s*포함|확정\s*전|Total|KRW|[~()·,./:\s-]/gi, '');
  return rest ? ` / 챗봇 안내: ${modelQuote}` : '';
}

// 문자 견적 줄. 순서: ① 이번 요청의 calculate_quote 결과(접수가 이번 답보다 먼저 실행돼 대화 기록엔 아직 없음)
// ② 손님에게 보여 준 "**합계 …**" 줄(계산기 summaryLine) 중 모델 quote와 금액이 같은 것 ③ 모델 quote 그대로(영어 등 합계 줄 없음)
// 같은 게 없으면(메뉴를 바꿨는데 최소 미달, A·B 비교 등) 둘 다 적고 확인 필요 표시 — 이때 맞지 않는 줄의 부가세 포함은 빼서 확정처럼 안 보이게
function quoteLine(modelQuote, botTexts, calcs = []) {
  const q = amounts(modelQuote);
  const same = (nums) => nums.length > 0 && nums.every((n) => q.includes(n));
  if (calcs.length) {
    const last = calcs[calcs.length - 1];
    if (last.status !== 'ok') return /^(below_minimum|below_min_servings)$/.test(last.status) ? '최소 금액 미달 · 수량 조정 상담 필요' : '현재 조건으로 견적 확인 필요';
    const nums = (c) => [c.subtotal];
    const pick = last;
    const allowed = [pick.subtotal, pick.total, pick.food, pick.foodValue, pick.vat, ...Object.values(pick.costs || {}), ...(pick.items || []).flatMap((x) => [x.amount, x.unitPrice])]
      .filter((n) => typeof n === 'number').flatMap((n) => [Math.round(n), Math.round(n * (1 + RULES.VAT))]);
    // 출장비가 들어간 계산인데 모델 설명이 "출장비 미포함"이면(앞 턴 설명을 그대로 씀) 붙이지 않음 — 3차 검수 재현
    if (!pick.travelPending && /출장비\s?(미포함|미반영|빠|없|제외|별도\s?확인)/.test(String(modelQuote || ''))) return amountText(nums(pick));
    return amountText(nums(pick)) + quoteExtra(modelQuote, allowed);
  }
  const sums = [];
  for (const t of botTexts) for (const l of String(t || '').split('\n')) if (/^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(l)) sums.push(amounts(l.replace(/\(.*$/, '')).slice(0, 2));
  // 계산기 결과도, 손님에게 보여 준 합계 줄도 없는데 모델이 금액을 적었으면 모델이 직접 계산한 금액 → 확인 표시(S25-e: 172인분 702,000원)
  if (!sums.filter((s) => s.length).length) return q.length ? `${modelQuote} (계산기 결과 없음 — 견적 확인 필요)` : (modelQuote || '');
  for (let i = sums.length - 1; i >= 0; i--) if (modelQuote && same(sums[i])) return amountText(sums[i]) + quoteExtra(modelQuote);
  const last = amountText(sums.filter((s) => s.length).pop(), false);
  return modelQuote ? `${modelQuote} / 대화 마지막 합계: ${last} (견적 확인 필요)` : `${last} (견적 확인 필요)`;
}

// 상담 리드를 담당자에게 문자로 발송 (ctx: 날짜 보정 표시, 손님에게 보여 준 챗봇 글)
// 정규화된 상담 상태(중복 판단용 — PR #126 코드 검수): 서버가 정리한 칸 값과, 문의·바뀐 내용은 글 대신 주제 낱말 묶음
// 연락 정보는 원문 대신 지문(상태가 화면에 남으므로)
const NOTE_TOPICS = ['할인', '결제', '카드', '세금계산서', '계산서', '영수증', '주차', '전화', '통화', '삭제', '비교', '예산', '이메일', '시간', '날짜', '장소', '주소', '메뉴', '음료', '현수막', '배너', '전기', '발전기', '인원', '수량', '취소', '추가', '변경', '차량', '대수', '방문객', '운영', '설비'];
function leadSnapshot({ p, lc, inqT, power, banner, xSaid, structured = false }) {
  const norm = (s) => String(s || '').replace(/\s+/g, '').slice(0, 200);
  const topicsOf = (s) => NOTE_TOPICS.filter((t) => String(s || '').includes(t)).join(',');
  const contactKey = [p.phone, p.email, p.contactName && p.contactName !== '미기재' && !/앞 접수와 같은 손님/.test(p.contactName) ? p.contactName : '', p.company, p.contactPerson, p.payMethod, p.callTime].map(norm).join('|');
  const slots = inqT && p.inquirySlots ? JSON.stringify(Object.keys(p.inquirySlots).sort().map((k) => [k, norm(p.inquirySlots[k])])) : '';
  return {
    type: inqT || 'catering',
    menu: lc ? quoteMenu(lc) : '',   // 계산 결과로만(모델 글 "베이직 200"은 비교하지 않음 — 없으면 직전 값)
    date: norm(p.eventDate), time: norm(p.serveTime),   // 날짜·배식 시간 따로(이번에 없는 쪽은 직전 값)
    place: norm(p.address || p.region),
    power: norm(power), banner: norm(banner), drink: norm(p.drinkChoice),
    total: lc ? String(lc.subtotal) : '',
    slots: slots ? require('crypto').createHash('sha1').update(slots).digest('hex').slice(0, 16) : '',
    contact: contactKey.replace(/\|/g, '') ? require('crypto').createHash('sha1').update(contactKey).digest('hex').slice(0, 16) : '',
    topics: [topicsOf(p.note), !structured && topicsOf(p.changes), (xSaid || []).join(',')].filter(Boolean).join('/'),
  };
}

const quoteMenu = (q) => (q.items || []).map((i) => i.name + '×' + i.servings).sort().join(',');
const bannerSelection = (sides) => Array.isArray(sides) ? ['좌', '우'].filter((side) => sides.includes(side)).join(',') || '기본' : '';
const quoteKey = (q) => q ? createHash('sha256').update(JSON.stringify([
  (q.items || []).map((i) => [i.name, i.servings, i.unitPrice, i.amount]).sort(),
  Object.entries(q.costs || {}).filter(([, cost]) => cost > 0).sort(), q.regionGroup || '', !!q.travelPending,
])).digest('hex').slice(0, 32) : '';
function snapshotQuoteChanged(snap, q) {
  if (!snap || snap.type !== 'catering' || !q) return false;
  const sides = bannerSelection(q._input?.sideBanners);
  return !!(
    (snap.total && Number(snap.total) !== q.subtotal)
    || (snap.menu && snap.menu !== quoteMenu(q))
    || (snap.quoteKey && snap.quoteKey !== quoteKey(q))
    || (sides && sides !== snap.sides && (snap.sides || sides !== '기본'))
  );
}
function snapshotQuoteDiff(before, current, sides) {
  const items = [...String(before.menu || '').matchAll(/(?:^|,)([^×]+)×(\d+)(?=,|$)/g)]
    .map((m) => ({ name: m[1], servings: Number(m[2]) }));
  const oldSides = !before.sides ? undefined : before.sides === '기본' ? [] : before.sides.split(',');
  return quoteDiff({ items: items.length ? items : current?.items, _input: { sideBanners: oldSides ?? (sides ? [] : undefined) } },
    { items: current?.items || items, _input: { sideBanners: sides } });
}

// 계산기 결과(또는 상태에 남긴 직전 유효 견적)를 담당자 알림용 명세 줄로 — 메뉴별 단가·수량·금액, 출장비, 옵션별 비용, 부가세 별도·포함(5차 검수 #113)
const DRINK_SET_ITEM = /커피음료|음료\s?\d+종|라떼|에이드|아메리카노/;
const itemUnit = (name, unit) => unit === '잔' || unit === '인분' ? unit : DRINK_SET_ITEM.test(String(name || '')) ? '잔' : '인분';
function quoteSpec(q, { customer = false, english = false } = {}) {
  const won = (n) => Math.round(Number(n) || 0).toLocaleString('ko-KR');
  const money = (n) => english ? `${won(n)} KRW` : `${won(n)}원`;
  const line = (label, value) => `- ${label}${customer ? ' — ' : ': '}${value}`;
  const c = q.costs || {}, ci = q._input || {}, ex = Array.isArray(ci.extras) ? ci.extras : [];
  const qtyOf = (re) => ex.filter((e) => re.test(String((e && e.name) || e))).reduce((s, e) => s + (Number(e.qty) || 1), 0);
  const L = (q.items || []).map((i) => {
    const unit = itemUnit(i.name, i.unit);
    return `- ${i.name} ${money(i.unitPrice)} × ${i.servings}${english ? (unit === '잔' ? ' cups' : ' servings') : unit} ${customer ? '—' : '='} ${money(i.amount)}`;
  });
  const travel = english ? 'Travel fee' : '출장비';
  const travelArea = customer && q.region && !q.travelPending && !q.travelEstimated ? q.region : q.regionGroup;
  const travelLabel = travelArea ? `${travel}${english ? ' ' : ''}(${travelArea}${q.trucks > 1 ? ` · ${q.trucks}대` : ''})` : travel;
  const group = customer && travelArea !== q.regionGroup && q.regionGroup ? ` (${q.regionGroup})` : '';
  const provisional = q.travelEstimated || q.regionGroup === '경기권(임시)';
  const travelValue = q.travelPending
    ? (english ? 'Excluded from the estimate; staff will confirm' : q.regionGroup ? '별도 확인(합계 미포함)' : '미포함(행사 지역 확인 전)')
    : money(c.출장비) + group + (provisional ? (english ? ' (subject to exact location)' : ' (세부 지역 확인 후 조정)') : '');
  L.push(line(travelLabel, travelValue));
  if (c.최소주문맞춤 > 0) L.push(line(english ? 'Minimum order adjustment' : '최소 주문 금액 맞춤', money(c.최소주문맞춤)));
  const sides = Array.isArray(ci.sideBanners) ? ci.sideBanners.length : 0;
  const banner = (english ? 'Custom side banners' : '좌·우 현수막 따로 제작') + (sides ? ` ${sides * (q.trucks || 1)}${english ? ' prints' : '장'}` : '');
  if (c.좌우현수막 > 0) L.push(line(banner, money(c.좌우현수막)));
  else if (sides && (q.bannerFree === true || (q.banners || []).some(b => /측/.test(b.f) && b.free))) L.push(line(banner, english ? 'Free (0 KRW)' : '무료(0원)'));
  if (c.자가발전기 > 0) L.push(line(english ? 'Generator rental' : '자가발전기 대여', money(c.자가발전기)));
  if (c.추가시간 > 0) L.push(line(english ? 'Additional serving time' : '추가 시간', money(c.추가시간)));
  const OPT = [['X배너', /x\s?배너|엑스\s?배너/i, '개'], ['스티커', /스티커/, '개'], ['섹터이동', /섹터/, '회'], ['모니터', /모니터/, '대'], ['실내부스', /부스|팝업|pop\s?up/i, '회']];
  for (const [k, re, u] of OPT) if (c[k] > 0) { const n = qtyOf(re); L.push(line(`${k}${n ? ` ${n}${u}` : ''}`, money(c[k]))); }
  const sub = Number(q.subtotal) || 0;
  // 12-16 사용자 확정: 손님에게 보이는 합계 줄에는 '부가세 별도'를 쓰지 않고(공급가액 = 예상 금액), 아래 줄에 부가세 별도 안내를 둠. 담당자용 줄은 기존 표기 그대로
  L.push(customer ? (english ? `**Total ${money(sub)}** (supply value; estimate)\n※ VAT (10%) is not included.` : `**합계 ${money(sub)}** (공급가액 · 확정 전 예상 금액)\n※ 부가세 별도(10%)예요.`)
    : `- 합계 ${money(sub)}(부가세 별도) · 부가세 포함 ${money(sub + Math.round(sub * RULES.VAT))}`);
  return L;
}
// 상태(cond)에 남긴 직전 유효 견적을 계산기 결과 모양으로 — 이번 턴에 계산이 없어도 명세·전기·현수막이 빠지지 않게
const condQuote = (pc) => (pc && Array.isArray(pc.items) && pc.items.length && pc.sub ? { items: pc.items, costs: pc.costs || {}, subtotal: pc.sub, region: pc.region, regionGroup: pc.rg || '', trucks: pc.trucks || 1, travelPending: !!pc.noRegion, bannerFree: pc.bannerFree === true,
  _input: { extras: pc.extras || [], sideBanners: pc.sides, powerAvailable: pc.power === 'yes' ? true : pc.power === 'no' ? false : undefined } } : null);
// 직전 유효 견적 → 이번 견적에서 실제로 바뀐 항목(메뉴·수량·옵션·현수막) — 자동 견적 변경 알림의 '바뀐 내용'(5차 검수 #113: 단위·항목 설명 없이 '추가 정보'로 감)
function quoteDiff(prev, now) {
  if (!prev || !now) return '';
  const out = [];
  const pm = new Map((prev.items || []).map((i) => [i.name, i.servings])), nm = new Map((now.items || []).map((i) => [i.name, i.servings]));
  for (const [n, s] of nm) { if (!pm.has(n)) out.push(`메뉴 추가: ${n} ${s}${itemUnit(n)}`); else if (pm.get(n) !== s) out.push(`${n}: ${pm.get(n)}${itemUnit(n)} → ${s}${itemUnit(n)}`); }
  for (const [n, s] of pm) if (!nm.has(n)) out.push(`메뉴 제외: ${n} ${s}${itemUnit(n)}`);
  const exq = (q) => { const m = new Map(); for (const e of ((q._input || {}).extras || [])) { const k = String((e && e.name) || e).replace(/\s/g, ''); if (/발전기/.test(k)) continue; m.set(k, (m.get(k) || 0) + (Number(e.qty) || 1)); } return m; };
  const pe = exq(prev), ne = exq(now);
  for (const [k, v] of ne) { if (!pe.has(k)) out.push(`${k} ${v}개 추가`); else if (pe.get(k) !== v) out.push(`${k}: ${pe.get(k)}개 → ${v}개`); }
  for (const [k, v] of pe) if (!ne.has(k)) out.push(`${k} ${v}개 제외`);
  const ps = (prev._input || {}).sideBanners, ns = (now._input || {}).sideBanners;
  const SL = (a) => (!a.length ? '좌·우 기본 디자인' : a.length === 1 ? `${a[0]}측 따로 제작` : '좌·우 따로 제작');
  if (Array.isArray(ps) && Array.isArray(ns) && [...ps].sort().join() !== [...ns].sort().join()) out.push(`현수막: ${SL(ps)} → ${SL(ns)}`);
  if (!!prev.travelPending !== !!now.travelPending || (prev.regionGroup && now.regionGroup && prev.regionGroup !== now.regionGroup)) {
    const travelStatus = (q) => q.travelPending ? (q.regionGroup ? `${q.regionGroup} 별도 확인` : '미포함(지역 확인 전)') : q.regionGroup || '-';
    out.push(`출장비: ${travelStatus(prev)} → ${travelStatus(now)}`);
  }
  return out.join(' / ');
}

module.exports = { amounts, amountText, quoteExtra, quoteLine, NOTE_TOPICS, leadSnapshot, DRINK_SET_ITEM, itemUnit, quoteSpec, condQuote, quoteDiff, quoteKey, bannerSelection, snapshotQuoteChanged, snapshotQuoteDiff };
