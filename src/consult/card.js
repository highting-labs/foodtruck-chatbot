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
function quoteCard(q, { gate = 'ask', preview = true } = {}) {
  if (!q || !Array.isArray(q.lines) || !q.lines.length) return null;
  const open = gate === 'open';
  const data = { lines: gateLines(q.lines, open), preview: preview !== false };
  if (open) {
    data.subtotal = num(q.subtotal);
    data.vat = Number.isFinite(q.vat) ? q.vat : Number.isFinite(q.subtotal) ? Math.round(q.subtotal * 0.1) : null;
    data.total = Number.isFinite(q.total) ? q.total : data.subtotal != null && data.vat != null ? data.subtotal + data.vat : null;
  }
  if (q.verify) data.verify = text(q.verify, 20);
  return card('quote', gateTop(data, gate, num(q.subtotal)));
}

/** 비교 견적 카드. 접수 snapshot을 바꾸지 않음. options = [{label, lines, subtotal}] */
function compareCard(options, { gate = 'ask' } = {}) {
  const open = gate === 'open';
  const opts = (Array.isArray(options) ? options : []).filter((o) => o && Array.isArray(o.lines) && o.lines.length).slice(0, 4).map((o) => {
    const x = { label: text(o.label, 30), lines: gateLines(o.lines, open) };
    if (open) x.subtotal = num(o.subtotal);
    else if (gate === 'range' && Number.isFinite(o.subtotal) && o.subtotal > 0) x.approx = `대략 ${roughAmount({ subtotal: o.subtotal })[0] / 10000}만 원(확정 전)`;
    return x;
  });
  if (opts.length < 2) return null;
  const data = { options: opts };
  if (gate !== 'open' && gate !== 'range') data.gated = 'ask';
  return card('compare', data);
}

/** 저장 전 검사: v1 모양이 아니면 null(기록은 카드 없이 남김) */
function validCard(c) {
  if (!c || typeof c !== 'object' || !TYPES.includes(c.type) || c.v !== V || !c.data || typeof c.data !== 'object') return null;
  const s = JSON.stringify(c);
  if (s.length > 8000) return null;
  return c;
}

module.exports = { V, MENU_BOARDS, absSrc, photoCard, menuCard, bannerCard, quoteCard, compareCard, validCard };
