// src/consult/card.js — 대화 기록 카드 chat_logs.meta.card = {type, v, data} v1 (M0 §2-3-2, 10장 C-5 카드 보강)
// - 카드는 도구 결과(계산값·사진 목록·메뉴판 종류)로만 만든다. 답 글을 파싱하지 않고, 과거 기록의 카드를 추정해 만들지 않음(12-17 사용자 지시)
// - 이미지 src는 절대 HTTPS URL. 견적 앱의 공개 이미지 경로만 받음(그 밖의 경로는 버림)
// - 금액 관문(H-D21): open이 아니면 줄 price·amount와 subtotal·vat·total을 빼고 data 최상위에 gated:'ask' 또는 approx만
// - 화면은 v를 보고 그림. 모르는 type·v는 "표시할 수 없는 카드"(보드·홈페이지 몫)
const { roughAmount } = require('../chat/contact-card.js');

const V = 1;
const TYPES = ['photo', 'quote', 'compare', 'menu', 'banner'];
const MENU_BOARDS = { 'coffee-set': '커피세트', 'coffee-classic': '커피15종', snack: '간식', meal: '식사', winter: '겨울간식' };
// 견적 앱이 공개로 내보내는 이미지 경로(vercel.json rewrites·public 폴더)만
const PUBLIC_PATH = /^\/(?:images\/(?:cases|banners|menus|events|foods)\/[a-z0-9-]+\.(?:jpg|png)|menu-[a-z-]+-(?:chat|zoom)\.jpg|banner-(?:ex-t\d+-[a-z]+|guide)-(?:chat|zoom)\.jpg)$/;

function imageOrigin() {
  const o = String(process.env.CARD_IMAGE_ORIGIN || 'https://foodtruck-quote.vercel.app').trim().replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+$/i.test(o) ? o : 'https://foodtruck-quote.vercel.app';
}
/** 공개 경로 → 절대 HTTPS URL. 이미 같은 출처의 절대 주소면 경로만 다시 검사. 그 밖은 null */
function absSrc(src) {
  const s = String(src || '').trim();
  const origin = imageOrigin();
  const path = s.startsWith(origin + '/') ? s.slice(origin.length) : s;
  return PUBLIC_PATH.test(path) ? origin + path : null;
}
const text = (v, n = 80) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => (Number.isFinite(v) ? v : null);
const card = (type, data) => ({ type, v: V, data });

function photoCard(images) {
  const list = (Array.isArray(images) ? images : []).map((i) => ({ src: absSrc(i && i.src), alt: text(i && i.alt) })).filter((i) => i.src);
  return list.length ? card('photo', { images: list }) : null;
}

function menuCard(board) {
  if (!Object.prototype.hasOwnProperty.call(MENU_BOARDS, board)) return null;
  return card('menu', { board, label: MENU_BOARDS[board], src: absSrc(`/menu-${board}-chat.jpg`) });
}

function bannerCard({ examples, picked } = {}) {
  const ex = (Array.isArray(examples) ? examples : []).map((e) => ({ src: absSrc(e && e.src) })).filter((e) => e.src);
  if (!ex.length) return null;
  const data = { examples: ex };
  if (picked && typeof picked === 'object') data.picked = { left: picked.left === true, right: picked.right === true };
  return card('banner', data);
}

// 금액 관문: open = 전체, range = approx만, 그 밖(ask·모름) = 금액 없음
function gateLines(lines, open) {
  return (Array.isArray(lines) ? lines : []).map((l) => {
    const o = { qid: Number.isInteger(l && l.qid) ? l.qid : null, name: text(l && l.name), qty: num(l && l.qty), unit: text(l && l.unit, 10) };
    const picked = Array.isArray(l && l.choices) ? l.choices.map((c) => text(c, 30)).filter(Boolean).slice(0, 30) : [];
    if (picked.length) o.choices = picked;   // 고른 음료 구성(베이직 7종) — 금액 아님, 관문과 무관(홈페이지 계약 lines[].choices)
    if (open) { o.price = num(l.price ?? l.unit_price); o.amount = num(l.amount); }
    return o;
  });
}
function gateTop(data, gate, subtotal) {
  if (gate === 'range') { if (Number.isFinite(subtotal) && subtotal > 0) data.approx = `대략 ${roughAmount({ subtotal })[0] / 10000}만 원(확정 전)`; }
  else if (gate !== 'open') data.gated = 'ask';
  return data;
}

/** 견적 카드. q = snapshot 모양 {lines, subtotal, vat, total, verify?}. preview:true면 접수 견적이 아님 */
// 견적 상태: C2 snapshot quote_status(ok|review|consult). consult는 관문이 열려도 금액 없음(C2 publicView와 같게, GPT #343)
const statusOf = (q) => (['ok', 'review', 'consult'].includes(q && q.quote_status) ? q.quote_status : null);
function quoteCard(q, { gate = 'ask', preview = true } = {}) {
  if (!q || !Array.isArray(q.lines) || !q.lines.length) return null;
  const st = statusOf(q);
  const mismatch = (q.verify || q.verify_state) === 'mismatch';   // 보드 재검증 불일치: 금액 없이(GPT 최종 P1-3)
  if ((st === 'consult' || mismatch) && gate === 'open') gate = 'consult';
  const open = gate === 'open';
  const data = { lines: gateLines(q.lines, open), preview: preview !== false };
  if (st) data.quote_status = st;
  if (open) {
    data.subtotal = num(q.subtotal);
    data.vat = Number.isFinite(q.vat) ? q.vat : Number.isFinite(q.subtotal) ? Math.round(q.subtotal * 0.1) : null;
    data.total = Number.isFinite(q.total) ? q.total : data.subtotal != null && data.vat != null ? data.subtotal + data.vat : null;
  }
  // C2 snapshot은 verify_state를 씀 → 카드 data.verify로(같은 값)
  const verify = q.verify || q.verify_state;
  if (verify) data.verify = text(verify, 20);
  return card('quote', st === 'consult' || mismatch ? data : gateTop(data, gate, num(q.subtotal)));
}

/** 비교 견적 카드. 접수 snapshot을 바꾸지 않음. options = [{label, lines, subtotal}] */
function compareCard(options, { gate = 'ask' } = {}) {
  const open = gate === 'open';
  const opts = (Array.isArray(options) ? options : []).filter((o) => o && Array.isArray(o.lines) && o.lines.length).slice(0, 4).map((o) => {
    const consult = statusOf(o) === 'consult';   // 옵션마다 상태를 따로 봄
    const x = { label: text(o.label, 30), lines: gateLines(o.lines, open && !consult) };
    if (statusOf(o)) x.quote_status = statusOf(o);
    if (consult) return x;
    if (open) x.subtotal = num(o.subtotal);
    // range의 대략 금액은 옵션마다 options[i].approx(홈페이지 렌더러와 맞춘 위치)
    else if (gate === 'range' && Number.isFinite(o.subtotal) && o.subtotal > 0) x.approx = `대략 ${roughAmount({ subtotal: o.subtotal })[0] / 10000}만 원(확정 전)`;
    return x;
  });
  if (opts.length < 2) return null;
  const data = { options: opts };
  if (gate !== 'open' && gate !== 'range') data.gated = 'ask';
  return card('compare', data);
}

/** 저장 전 검사(신뢰 경계): 타입별 허용 칸만, 이미지 URL은 absSrc를 다시 통과, 관문이 닫힌 카드에 금액 칸 없음, UTF-8 8KB 이하.
 * 하나라도 어긋나면 null(기록은 카드 없이 남김) — 생성기 밖에서 만든 값도 여기서 걸러짐(GPT #343) */
const MONEY_KEYS = ['price', 'amount', 'subtotal', 'vat', 'total'];
const ALLOWED = {
  photo: ['images'], menu: ['board', 'label', 'src'], banner: ['examples', 'picked'],
  quote: ['lines', 'preview', 'quote_status', 'subtotal', 'vat', 'total', 'verify', 'gated', 'approx'],
  compare: ['options', 'gated'],
};
const LINE_KEYS = ['qid', 'name', 'qty', 'unit', 'price', 'amount', 'choices'];
const OPTION_KEYS = ['label', 'lines', 'quote_status', 'subtotal', 'approx'];
const only = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k));
const urlOk = (u) => typeof u === 'string' && absSrc(u) === u;
const hasMoney = (o) => MONEY_KEYS.some((k) => o && o[k] !== undefined);
function linesOk(lines, moneyAllowed) {
  return Array.isArray(lines) && lines.length <= 40 && lines.every((l) => only(l, LINE_KEYS) && (moneyAllowed || !hasMoney(l))
    && ['price', 'amount', 'qty'].every((k) => l[k] == null || Number.isFinite(l[k]))
    && (l.choices === undefined || (Array.isArray(l.choices) && l.choices.length <= 30 && l.choices.every((c) => typeof c === 'string' && c.length <= 30))));
}
function validCard(c) {
  if (!only(c, ['type', 'v', 'data']) || !TYPES.includes(c.type) || c.v !== V || !only(c.data, ALLOWED[c.type])) return null;
  const d = c.data;
  if (d.gated !== undefined && d.gated !== 'ask') return null;
  if (d.approx !== undefined && typeof d.approx !== 'string') return null;
  let ok;
  if (c.type === 'photo') ok = Array.isArray(d.images) && d.images.length > 0 && d.images.every((i) => only(i, ['src', 'alt']) && urlOk(i.src));
  else if (c.type === 'menu') ok = Object.prototype.hasOwnProperty.call(MENU_BOARDS, d.board) && urlOk(d.src);
  else if (c.type === 'banner') ok = Array.isArray(d.examples) && d.examples.length > 0 && d.examples.every((e) => only(e, ['src']) && urlOk(e.src))
    && (d.picked === undefined || only(d.picked, ['left', 'right']));
  else if (c.type === 'quote') {
    const money = !d.gated && d.approx === undefined && d.quote_status !== 'consult';
    ok = linesOk(d.lines, money) && (money || !hasMoney(d));
  } else {
    const money = !d.gated;
    ok = Array.isArray(d.options) && d.options.length >= 2 && d.options.every((o) => only(o, OPTION_KEYS)
      && linesOk(o.lines, money && o.quote_status !== 'consult' && o.approx === undefined) && ((money && o.quote_status !== 'consult') || !hasMoney(o)));
  }
  if (!ok) return null;
  return Buffer.byteLength(JSON.stringify(c), 'utf8') <= 8000 ? c : null;
}

module.exports = { V, MENU_BOARDS, absSrc, photoCard, menuCard, bannerCard, quoteCard, compareCard, validCard };
