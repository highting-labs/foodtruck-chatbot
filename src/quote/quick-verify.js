// src/quote/quick-verify.js — 간편 견적(index.html) 서버 가격 검증(이슈 #248)
// 브라우저가 보낸 금액·문구는 믿지 않는다. 메뉴 이름·인분·행사 조건·옵션만 받아 검사하고,
// 서버 메뉴판(getMenuData) 가격과 공용 계산기(quote-calc.js — 화면·챗봇과 같은 규칙)로 다시 계산한다.
// Slack·시트·보드에는 여기서 만든 같은 명세와 검증 상태를 보낸다. 손님이 쓴 글은 "손님 입력(원문)"으로 따로 둔다.
const crypto = require('crypto');
const QuoteCalc = require('./quote-calc.js');

const won = (n) => Math.round(Number(n) || 0).toLocaleString('ko-KR') + '원';
const int = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const LOCS = ['확정', '미정', '허가필요'];
const MIN_QTY = 50;   // 화면과 같은 기본 하한(분류별 최소 인분이 더 크면 그 값)

// 검증 상태 → 담당자에게 보이는 한 줄
const VERIFY_LINE = {
  verified: '✅ 서버 계산 확인(화면 금액과 같음)',
  mismatch: '⚠️ 화면 금액과 서버 계산이 달라 서버 계산으로 전달 — 담당자 확인 필요',
  review: '⚠️ 서버 계산 예상 금액 — 확정 아님, 담당자 검토 필요',
  unverifiable: '⚠️ 서버 가격 검증 불가 — 금액 확정 아님, 담당자 확인 필요',
  consult: '유선 상담 요청(자동 견적 대상 아님)',
  legacy: '⚠️ 서버 가격 검증 안 된 요청(이전 화면) — 화면 금액은 참고용, 담당자 확인 필요',
};

/** 손님 화면이 보낸 quick 입력을 칸별로 검사. problems가 있으면 금액을 확정하지 않음 */
function readQuick(q, data) {
  const problems = [], contactProblems = [];   // 연락처 오류는 가격 검증과 따로 — 접수하지 않고 손님에게 다시 입력 요청
  const raw = q && typeof q === 'object' ? q : {};
  const contact = { name: str(raw.contact && raw.contact.name, 60), phone: str(raw.contact && raw.contact.phone, 20) };
  if (!contact.name) contactProblems.push('담당자/회사 없음');
  if (QuoteCalc.phoneProblem(contact.phone)) contactProblems.push('연락처 형식');   // 자릿수·같은 숫자 반복·연속 숫자(12-15 실무 요청)
  const kind = ['quote', 'extra'].includes(raw.kind) ? raw.kind : 'quote';
  const sid = /^quick-[\w-]{6,60}$/.test(String(raw.sid || '')) ? raw.sid : '';
  if (kind === 'extra') {
    const extra = { eventDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.eventDate || '')) ? raw.eventDate : '', payMethod: str(raw.payMethod, 20), address: str(raw.address, 200), email: str(raw.email, 120) };
    if (extra.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(extra.email)) problems.push('이메일 형식');
    return { kind, sid, contact, extra, problems, contactProblems };
  }
  const items = [];
  const list = Array.isArray(raw.items) ? raw.items : [];
  if (list.length > 10) problems.push('메뉴 줄 수');
  for (const it of list.slice(0, 10)) {
    const name = str(it && it.name, 80), qty = int(it && it.qty, 1, 100000);
    const m = data.menus.find((x) => x.name === name);
    if (!m) { problems.push(`메뉴판에 없는 메뉴: ${name || '(빈 이름)'}`); continue; }
    if (qty == null) { problems.push(`${name} 인분 형식`); continue; }
    const cat = data.cats.find((c) => c.cat === m.cat);
    const min = Math.max((cat && cat.min) || MIN_QTY, MIN_QTY);
    if (qty < min) problems.push(`${name} 최소 ${min}인분 미만`);
    items.push({ name: m.name, price: m.price, qty, cat: m.cat });
  }
  const region = str(raw.region, 40);
  if (region && !Object.prototype.hasOwnProperty.call(data.travel, region)) problems.push(`출장비 지역 없음: ${region}`);
  const loc = LOCS.includes(raw.loc) ? raw.loc : (problems.push('장소 상태'), '');
  const startH = int(raw.startH, 0, 24), endH = int(raw.endH, 0, 24);
  if (startH == null || endH == null) problems.push('배식 시간');
  const n = (v, hi, label) => { if (v == null || v === '' || v === 0) return 0; const x = int(v, 0, hi); if (x == null) problems.push(label); return x || 0; };
  const input = {
    items, region, loc, elecOk: raw.elecOk !== false, elecKnown: typeof raw.elecOk === 'boolean', startH: startH || 0, endH: endH || 0,
    sides: { 좌: raw.sides && raw.sides.좌 === true, 우: raw.sides && raw.sides.우 === true },
    xbannerQty: n(raw.xbannerQty, 50, 'X배너 수량'), stickerBundles: n(raw.stickerBundles, 50, '스티커 수량'),
    sectorQty: n(raw.sectorQty, 20, '섹터이동 수량'), monitorQty: n(raw.monitorQty, 20, '모니터 수량'),
    offMenu: str(raw.offMenu, 500),
  };
  const inquiry = str(raw.inquiry, 1000);
  const claimed = raw.claimedSubtotal == null ? null : Number(raw.claimedSubtotal);
  const rawItems = list.slice(0, 10).map((it) => `${str(it && it.name, 80)} ${str(it && it.qty, 10)}인분`);   // 검증 실패 때 담당자가 볼 손님 선택(원문)
  return { kind, sid, contact, input, inquiry, rawItems, claimed: Number.isFinite(claimed) ? claimed : null, problems, contactProblems };
}

// 메뉴판이 최신인지: 저장본(snapshot)이거나, 조회 실패로 5분 캐시보다 오래된 이전 값을 쓰면 최신 아님
const FRESH_MS = 6 * 60 * 1000;
function freshness(data, now = Date.now()) {
  if (data.commitBlocked) return { fresh: false, blocked: true, note: '메뉴판 최신 확인 필요 — 계약 읽기 실패(이전 값·사본 기준)' };   // 계약 경로에서만 붙는 표시(이슈 #238)
  if (data.source === 'snapshot') return { fresh: false, note: '메뉴판 DB 연결 실패 — 저장본 가격 기준' };
  const at = Date.parse(data.at || '');
  if (!Number.isFinite(at) || now - at > FRESH_MS) return { fresh: false, note: '메뉴판 최신 조회 실패 — 이전 조회 가격 기준' };
  return { fresh: true, note: '' };
}

/** 서버 계산과 검증 상태. status: verified | mismatch | review(예상·검토 필요) | unverifiable | consult | extra */
function verifyQuick(q, data, now = Date.now()) {
  const r = readQuick(q, data);
  const menu = { source: data.source, at: data.at || '', ...freshness(data, now) };
  if (r.kind === 'extra') return { ...r, status: r.problems.length ? 'unverifiable' : 'extra', menu };
  // 메뉴판 최신 값을 확인하지 못한 상태(계약 경로에서만, 기본 경로에는 없음): 오래된 가격으로 새 금액을 계산하지 않음 — 금액 미확정으로 담당자 확인(이슈 #238)
  if (data.commitBlocked) return { ...r, status: 'unverifiable', calc: null, menu };
  if (r.problems.length) return { ...r, status: 'unverifiable', calc: null, menu };
  const F = data.fees || {};
  const fee = (k) => (Number.isFinite(F[k]) && F[k] > 0 ? F[k] : 0);
  const calc = QuoteCalc.calc({ ...r.input, travel: data.travel }, { gen: fee('gen'), overHour: fee('overHour'), print: fee('print'), sticker: fee('sticker'), sector: fee('sector'), monitor: fee('monitor') });
  const travelUnknown = !!r.input.region && data.travel[r.input.region] == null;   // 제주·섬 등 별도 안내
  if (!r.input.items.length || !calc.eligible) return { ...r, status: 'consult', calc, travelUnknown, menu };
  // 확정 금액으로 둘 수 없는 이유 — 값을 만들지 않고 '검토 필요'로 넘김
  const i = r.input, review = [], need = [];
  if (!i.region) review.push('지역 미정 — 출장비 별도 확인');
  else if (travelUnknown) review.push('출장비 별도 안내 지역');
  if (!i.elecKnown) review.push('전기 사용 여부 미확인');
  if (!i.elecOk && !fee('gen')) need.push('자가발전기');
  if (calc.extraHours > 0 && !fee('overHour')) need.push('추가시간');
  if ((i.xbannerQty > 0 || i.sides.좌 || i.sides.우) && !fee('print')) need.push('출력물');
  if (i.stickerBundles > 0 && !fee('sticker')) need.push('스티커');
  if (i.sectorQty > 0 && !fee('sector')) need.push('섹터이동');
  if (i.monitorQty > 0 && !fee('monitor')) need.push('모니터');
  if (need.length) review.push('비용 미확인: ' + need.join('·'));
  if (!menu.fresh) review.push(menu.note);
  const same = r.claimed === calc.subtotal;
  return { ...r, status: review.length ? 'review' : same ? 'verified' : 'mismatch', review, claimedSame: same, calc, travelUnknown, menu };
}

// 같은 신청인지(재시도·연속 클릭) — 상담 번호(sid)와 '실제로 전달할 서버 명세 전체'(Slack 글·시트 줄·보드 기록:
// 검증 상태·사유·손님 원문·서버 계산 금액·단가 포함)로 만든 키. 내용이 하나라도 다르면 다른 키(GPT 재검수 #252)
// 메뉴판 조회 시각(menuAt)은 감사용 기록일 뿐 — 5분 캐시가 다시 조회돼 시각만 바뀐 같은 신청은 같은 키(가격·검증 상태가 바뀌면 명세가 달라져 다른 키)
function requestKey(v) {
  const rec = buildRecord(v, { retry: false });
  const board = rec.board && rec.board.quote ? { ...rec.board, quote: { ...rec.board.quote, menuAt: undefined } } : rec.board;
  return crypto.createHash('sha256').update(JSON.stringify([v.kind, v.sid, rec.text, rec.sheet, board])).digest('hex').slice(0, 32);
}

const hours = (v) => QuoteCalc.serveHours(v.input.startH, v.input.endH);
const timeText = (v) => (hours(v) > 0 ? `${v.input.startH}시~${v.input.endH < v.input.startH ? '다음 날 ' : ''}${v.input.endH}시` : '미정');

// 서버 명세 줄(Slack·시트·보드 공통)
function specLines(v) {
  const c = v.calc, i = v.input, out = [];
  c.items.forEach((m) => out.push(`- ${m.label} ${won(m.price)} × ${m.qty}인분: ${won(m.amount)}`));
  if (c.travel) out.push(`- 출장비(${i.region}, 차량 ${c.trucks}대 기준): ${won(c.travel)}`);   // 화면과 같은 표시
  else if (v.travelUnknown) out.push(`- 출장비(${i.region}): 담당자 별도 안내`);
  if (c.gen) out.push(`- 자가발전기: ${won(c.gen)}`);
  if (c.overFee) out.push(`- 추가시간 ${c.extraHours}시간: ${won(c.overFee)}`);
  if (c.xb) out.push(`- X배너 ${i.xbannerQty}개: ${won(c.xb)}`);
  if (c.stk) out.push(`- 원형스티커 ${i.stickerBundles * 1000}장: ${won(c.stk)} (제작 1주일 소요)`);
  if (c.sector) out.push(`- 섹터이동 ${i.sectorQty}구역: ${won(c.sector)}`);
  if (c.monitor) out.push(`- 모니터 ${i.monitorQty}대: ${won(c.monitor)}`);
  c.bannerRows.forEach((b) => out.push(`- ${b.f} 현수막${!b.free && b.qty > 1 ? ' ' + b.qty + '장' : ''}: ${b.free ? '서비스' : won(b.amount)}`));
  return out;
}

/** 담당자에게 보낼 글(Slack·문자)과 시트·보드 기록 — 모두 서버 값 */
function buildRecord(v, { retry = false } = {}) {
  const head = retry ? ' · 재전송(앞선 전송 일부 실패·확인 안 됨)' : '';
  const who = [`담당자/회사: ${v.contact.name}`, `연락처: ${v.contact.phone}`];
  const raw = [];   // 손님이 쓴 글 — 가격·접수 상태로 쓰지 않음
  if (v.kind === 'extra') {
    const e = v.extra;
    const lines = [`[푸드트럭 견적 신청 · 추가 정보${head}]`, ...who];
    if (e.eventDate) lines.push(`행사 날짜: ${e.eventDate}`);
    if (e.address) lines.push(`주소: ${e.address}`);
    if (e.email) lines.push(`이메일: ${e.email}`);
    if (e.payMethod) lines.push(`결제: ${e.payMethod}`);
    if (v.problems.length) lines.push('', `⚠️ 입력 확인 필요: ${v.problems.join(', ')}`);
    return { text: lines.join('\n'), sheet: { source: '선택형폼', contactName: v.contact.name, phone: v.contact.phone, region: '', menu: '', quote: '', datetime: e.eventDate, note: ['추가 정보', e.address, e.email, e.payMethod].filter(Boolean).join(' / ') },
      board: { lead: { contactName: v.contact.name, phone: v.contact.phone, eventDate: e.eventDate, address: e.address, email: e.email, payMethod: e.payMethod, isUpdate: true }, quote: null, reply: '간편 견적: 추가 정보' } };
  }
  const i = v.input || {};
  if (i.offMenu) raw.push(`메뉴판외 요청: ${i.offMenu}`);
  if (v.inquiry) raw.push(`문의사항: ${v.inquiry}`);
  const cond = [`지역: ${i.region || '미정'}${i.loc ? ' / 장소 ' + i.loc : ''}`, `배식시간: ${v.input ? timeText(v) : '미정'}`, `전기: ${i.elecOk === false ? '지원 불가 (자가발전기 사용)' : i.elecKnown === false ? '미확인' : '지원 가능'}`];
  const menuText = (v.calc ? v.calc.items.map((m) => `${m.label} ${m.qty}인분`) : []).join(', ');
  if (!v.calc && v.rawItems && v.rawItems.length) raw.unshift(`고른 메뉴: ${v.rawItems.join(', ')}`);
  let lines, amount = '', quote = null;
  if (v.status === 'verified' || v.status === 'mismatch') {
    amount = `${won(v.calc.subtotal)} (VAT별도)`;
    lines = [`[푸드트럭 견적 신청${head}]`, ...who, ...cond, '', '[견적 내역 — 서버 계산]', ...specLines(v), '', `■ 예상금액(VAT별도): ${won(v.calc.subtotal)}`];
    if (v.status === 'mismatch') lines.push(`(손님 화면 표시 금액: ${v.claimed == null ? '없음' : won(v.claimed)})`);
    if (v.calc.reasons.length || v.calc.large) lines.push('', '상담 필요: ' + [...v.calc.reasons, ...(v.calc.large ? ['큰 행사 — 담당자 확인'] : [])].join(' / '));
    const c = v.calc;
    quote = { mode: 'fixed', verify: v.status, menuSource: v.menu.source, menuAt: v.menu.at, subtotal: c.subtotal, claimedSubtotal: v.claimed, region: i.region,
      items: c.items.map((m) => ({ name: m.label, servings: m.qty, unitPrice: m.price, amount: m.amount })),
      costs: { 출장비: c.travel, 자가발전기: c.gen, 추가시간: c.overFee, X배너: c.xb, 스티커: c.stk, 섹터이동: c.sector, 모니터: c.monitor, 실내부스: 0, 좌우현수막: c.bannerCost || 0 },
      banners: c.bannerRows,
      input: { powerAvailable: i.elecOk !== false, serviceHours: hours(v), startTime: String(i.startH).padStart(2, '0') + ':00', sideBanners: ['좌', '우'].filter((k) => i.sides[k]), venueStatus: i.loc } };
  } else if (v.status === 'review') {
    // 예상 금액: 서버 계산값이지만 확정 아님 — 보드에 calculate_quote(확정 견적)로 남기지 않음. 세 채널 모두 같은 '검토 필요' 표시
    amount = `예상 ${won(v.calc.subtotal)} (VAT별도) — 확정 아님, 담당자 검토 필요`;
    lines = [`[푸드트럭 견적 신청(검토 필요)${head}]`, ...who, ...cond, '', '[예상 견적 — 서버 계산, 확정 아님]', ...specLines(v), '', `■ 예상금액(VAT별도, 확정 아님): ${won(v.calc.subtotal)}`];
    if (!v.claimedSame) lines.push(`(손님 화면 표시 금액: ${v.claimed == null ? '없음' : won(v.claimed)})`);
    lines.push('', '검토 필요: ' + v.review.join(' / '));
    if (v.calc.reasons.length || v.calc.large) lines.push('상담 필요: ' + [...v.calc.reasons, ...(v.calc.large ? ['큰 행사 — 담당자 확인'] : [])].join(' / '));
  } else {
    const unpriced = v.status === 'unverifiable' && v.menu && v.menu.blocked;   // 메뉴판 최신 확인 못 함 — 금액 미확정
    amount = v.status === 'consult' ? '유선 상담 필요' : unpriced ? '금액 미확정 — 메뉴판 최신 확인 필요' : '서버 검증 불가 — 담당자 확인';
    const why = v.status === 'consult'
      ? (i.items && i.items.length ? `최소 주문(음식값 ${won(QuoteCalc.RULES.MIN_FOOD)}, 부가세 별도) 미달` : '메뉴 미선택/맞춤 문의')
      : unpriced ? '메뉴판 최신 확인 필요 — 금액 미확정' : `입력 확인 필요: ${v.problems.join(', ')}`;
    lines = [`[푸드트럭 상담 요청${head}]`, ...who, ...cond];
    if (menuText) lines.push(`메뉴: ${menuText}${v.calc ? ` (음식값 ${won(v.calc.food)})` : ''}`);
    lines.push('', `※ ${why} — 유선 상담 필요`);
  }
  lines.splice(1, 0, `검증: ${VERIFY_LINE[v.status]}`);
  const staleNote = v.menu && !v.menu.fresh && v.status !== 'review' ? v.menu.note : '';   // review는 사유에 이미 들어감
  if (staleNote) lines.splice(2, 0, `⚠️ ${staleNote} — 담당자 확인 필요`);
  if (raw.length) lines.push('', '[손님 입력(원문) — 금액·접수 상태 아님]', ...raw);
  const note = [...raw, v.status === 'verified' ? '' : VERIFY_LINE[v.status], ...(v.review || []), staleNote].filter(Boolean).join(' / ');
  return {
    text: lines.join('\n'),
    sheet: { source: '선택형폼', contactName: v.contact.name, phone: v.contact.phone, region: i.region || '', menu: menuText, quote: amount, datetime: v.input ? timeText(v) : '', note },
    board: { lead: { contactName: v.contact.name, phone: v.contact.phone, region: i.region || '', venueStatus: i.loc || '', serveTime: v.input && hours(v) > 0 ? `${String(i.startH).padStart(2, '0')}:00~${String(i.endH).padStart(2, '0')}:00` : '', menu: menuText, quote: amount, note },
      quote, reply: quote ? `간편 견적 서버 계산 금액: ${amount}` : `간편 견적: ${amount}` },
  };
}

module.exports = { readQuick, verifyQuick, requestKey, buildRecord, VERIFY_LINE, FRESH_MS };
