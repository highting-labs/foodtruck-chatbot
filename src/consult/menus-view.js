// src/consult/menus-view.js — GET /api/menus 응답(M0 §2-2·§2-3-1 3·4, 10장 C-8). 가격·최소 수량 숫자는 넣지 않음
// - id: 보드 quote_menus id(EA마다 다른 행). 가격·검증은 늘 개별 id
// - group: 같은 메뉴의 EA 변형 묶음 — 이름에서 "(Nea)"를 뺀 값. 화면 표시용으로만 씀(사용자 승인 12-17)
// - pick_count: 세트 음료 고르는 개수. M1 보드 칸 전까지 챗봇 규칙(이름의 "N종"), 15종+는 null
// - regions: 출장비 행 이름으로 만든 출장 지역 목록(금액 없음)
// - version: 메뉴·가격 판(가격 자체는 내보내지 않고 바뀌었는지만 알림 — 제출 때 price_changed 판정에 씀)
const crypto = require('crypto');

const EA = /\s*\(\s*\d+\s*ea\s*\)\s*$/i;
const groupOf = (name) => { const g = String(name).replace(EA, '').trim(); return g !== name ? g : null; };
function pickCount(name) {
  if (!/세트/.test(name)) return undefined;
  const m = String(name).match(/(\d+)\s*종(\+)?/);
  if (!m) return undefined;
  return m[2] ? null : Number(m[1]);
}

function menusVersion(data) {
  const rows = (data.menus || []).map((m) => [m.id, m.name, m.price]).concat(
    Object.entries(data.travel || {}).map(([k, v]) => ['t', k, v]),
    Object.entries(data.fees || {}).map(([k, v]) => ['f', k, v]));
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
}

function menusView(data) {
  const menus = (data.menus || []).map((m) => {
    const o = { id: m.id ?? null, name: m.name, cat: m.cat, unit: m.spec || '인' };
    const g = groupOf(m.name); if (g) o.group = g;
    const pc = pickCount(m.name); if (pc !== undefined) o.pick_count = pc;
    return o;
  });
  const ids = data.travelIds || {};
  const regions = Object.keys(data.travel || {}).map((label) => ({ key: ids[label] != null ? String(ids[label]) : label, label }));
  return { menus, regions, version: menusVersion(data) };
}

module.exports = { menusView, menusVersion, groupOf, pickCount };
