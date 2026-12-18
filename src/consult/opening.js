// src/consult/opening.js — 간편견적에서 AI 상담으로 넘어올 때의 첫 멘트·추천 버튼(사용자 결정 12-18)
// - 홈페이지가 아직 접수하지 않은 간편견적 내용(draft)을 보내면, 작성 정도에 따라 정해진 문구와 추천 버튼을 돌려줌(모델 호출 없음)
// - 같은 draft를 /api/chat 접수 전 턴에 같이 보내면 모델에 "이미 고른 내용" 메모로 줌 → 고른 것을 다시 묻지 않게
// - 개인정보(이름·연락처·이메일·상세 주소·장소 상태·자유 메모)는 받지 않음. 그런 칸이 오면 거부(not_allowed)
// - 메뉴 이름은 손님 글이 아니라 서버 메뉴판 id로 찾은 이름만 씀(없는 id는 버림). 금액은 넣지 않음(금액은 calculate_quote로만)
const { maskFreeText } = require('./snapshot.js');

const ALLOWED = ['kind', 'people', 'peopleExact', 'budget', 'items', 'date', 'start', 'end', 'region', 'elec'];
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' && v.length <= max ? maskFreeText(v.normalize('NFC').trim().replace(/\s+/g, ' ')) : '');
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRIVATE = ['name', 'phone', 'contact', 'email', 'address', 'loc', 'note', 'memo', 'inquiry', 'request', 'offMenu'];

/** draft 읽기 → { draft } | { fields }. 모르는 칸·개인정보 칸은 거부 */
function readDraft(raw, data = {}) {
  if (!object(raw)) return { fields: [{ field: 'draft', reason: 'invalid' }] };
  const fields = [];
  for (const k of Object.keys(raw)) {
    if (!ALLOWED.includes(k)) fields.push({ field: `draft.${k}`, reason: PRIVATE.includes(k) ? 'not_allowed' : 'unknown' });
  }
  if (fields.length) return { fields };
  const d = {};
  const kind = text(raw.kind, 30); if (kind) d.kind = kind;
  const people = text(raw.people == null ? '' : String(raw.people), 80); if (people) d.people = people;
  if (raw.peopleExact === true) d.peopleExact = true;
  const budget = text(raw.budget, 40); if (budget) d.budget = budget;
  if (raw.date === 'undecided') d.date = 'undecided';
  else if (typeof raw.date === 'string' && DATE.test(raw.date)) d.date = raw.date;
  if (CLOCK.test(raw.start)) d.start = raw.start;
  if (CLOCK.test(raw.end) && raw.end !== raw.start) d.end = raw.end;
  if (['yes', 'no'].includes(raw.elec)) d.elec = raw.elec;
  const region = typeof raw.region === 'string' ? raw.region.trim() : '';
  const label = region && Object.keys(data.travel || {}).find((l) => l === region
    || (data.travelIds && data.travelIds[l] != null && String(data.travelIds[l]) === region));
  if (label) d.region = label;
  const menus = Array.isArray(data.menus) ? data.menus : [];
  const items = [];
  for (const it of Array.isArray(raw.items) ? raw.items.slice(0, 10) : []) {
    if (!object(it) || !Number.isSafeInteger(it.id) || it.id <= 0) continue;
    const row = menus.find((m) => m.id === it.id && m.active !== false);
    if (!row || items.some((x) => x.id === row.id)) continue;
    const qty = Number.isSafeInteger(it.qty) && it.qty >= 1 && it.qty <= 100000 ? it.qty : null;
    const choices = Array.isArray(it.choices) ? it.choices.map((c) => text(c, 80)).filter(Boolean).slice(0, 10) : [];
    items.push({ id: row.id, name: String(row.name), ...(qty ? { qty, unit: String(row.spec || row.unit || '') } : {}), ...(choices.length ? { choices } : {}) });
  }
  if (items.length) d.items = items;
  return { draft: d };
}

/** 작성 정도: empty(아무것도) / kind(유형·인원만) / menu(메뉴까지) / ready(메뉴·날짜·지역까지 — 연락처만 남음) */
function stageOf(d) {
  if (!d || !Object.keys(d).length) return 'empty';
  if (!d.items) return 'kind';
  return d.date && d.region ? 'ready' : 'menu';
}

const menuText = (d) => (d.items || []).map((i) => `${i.name}${i.qty ? ` ${i.qty}${i.unit}` : ''}`).join(', ');
const dateText = (d) => (d.date === 'undecided' ? '날짜 미정' : d.date ? `${Number(d.date.slice(5, 7))}월 ${Number(d.date.slice(8, 10))}일` : '');
const peopleText = (d) => (d.people ? `${d.people}${/명|인/.test(d.people) ? '' : '명'}` : '');

const HELLO = '안녕하세요! 푸드트럭하우스 AI 견적 도우미예요 🚚';
const CHIPS = {
  empty: ['메뉴 추천해 주세요', '예산에 맞춰 구성해 주세요', '행사 진행은 어떻게 되나요?'],
  kind: ['메뉴 추천해 주세요', '인원에 맞는 수량이 궁금해요', '예산에 맞춰 구성해 주세요'],
  menu: ['이 구성으로 견적 볼게요', '다른 메뉴도 추천해 주세요', '수량은 얼마나가 적당할까요?'],
  ready: ['이 조건으로 견적 볼게요', '메뉴를 바꾸고 싶어요', '진행 절차가 궁금해요'],
  submitted: ['메뉴·수량을 바꾸고 싶어요', '날짜·시간을 바꾸고 싶어요', '진행 절차가 궁금해요'],
};

/** 첫 멘트·추천 버튼 — submitted면 접수 뒤 이어서 상담용 */
function opening(d, submitted = false) {
  const stage = submitted ? 'submitted' : stageOf(d);
  let reply;
  if (stage === 'submitted') reply = `${HELLO}\n접수하신 상담을 이어서 도와드릴게요. 바꾸고 싶은 내용이나 궁금한 점을 말씀해 주세요.`;
  else if (stage === 'empty') reply = `${HELLO}\n행사에 필요하신 메뉴나 인원, 지역을 알려주시면 견적을 안내해 드릴게요.`;
  else {
    const head = [d.kind, peopleText(d)].filter(Boolean).join(' · ');
    if (stage === 'kind') reply = `${HELLO}\n간편견적에서 고르신 ${head ? `${head} ` : ''}행사 기준으로 이어서 도와드릴게요. 어떤 메뉴를 생각하고 계세요?`;
    else if (stage === 'menu') reply = `${HELLO}\n간편견적에서 담으신 ${menuText(d)} 기준으로 이어서 도와드릴게요. 구성이나 수량을 바꾸고 싶으시거나 궁금한 점을 말씀해 주세요.`;
    else reply = `${HELLO}\n간편견적에서 고르신 ${menuText(d)}, ${[dateText(d), d.region].filter(Boolean).join(' ')} 기준으로 이어서 도와드릴게요. 견적을 확인해 보시고 바꿀 내용이 있으면 말씀해 주세요.`;
  }
  return { stage, reply, chips: CHIPS[stage].map((label) => ({ label })) };
}

/** 모델 메모: 접수 전 간편견적에서 고른 내용(금액 없음). 고른 건 다시 묻지 말고 빠진 것만 */
function draftNote(d) {
  if (stageOf(d) === 'empty') return '';
  const parts = [
    d.kind && `행사 유형 ${d.kind}`, d.people && `인원 ${peopleText(d)}${d.peopleExact ? '(정확)' : '(예상)'}`, d.budget && `예산 ${d.budget}`,
    d.items && `메뉴 ${d.items.map((i) => `${i.name}${i.qty ? ` ${i.qty}${i.unit}` : ''}${i.choices ? `(음료: ${i.choices.join(', ')})` : ''}`).join(' / ')}`,
    d.date && (d.date === 'undecided' ? '날짜 미정' : `날짜 ${d.date}`), d.start && d.end && `시간 ${d.start}~${d.end}`,
    d.region && `지역 ${d.region}`, d.elec && `전기 ${d.elec === 'yes' ? '사용 가능' : '사용 불가'}`,
  ].filter(Boolean);
  return `[봇에게] 이 손님은 간편견적에서 아래 내용을 고른 뒤 AI 상담으로 넘어왔어요(아직 접수 전). ${parts.join(' · ')}. `
    + '이미 고른 내용은 다시 묻지 말고 그대로 쓰세요. 빠진 조건만 물어보고, 금액은 calculate_quote로만 안내하세요.';
}

module.exports = { readDraft, stageOf, opening, draftNote };
